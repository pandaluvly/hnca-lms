import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";
import type { RepositoryContext } from "../../common/database/base.repository";

/** Cột `muc_dich` (migration 047): câu hỏi Bé Thông hay một lượt "AI đọc giúp". Cùng tập với CHECK ở DDL. */
export const ASSISTANT_USAGE_MUC_DICH = ["hoi_dap", "doc_bai"] as const;
export type AssistantUsageMucDich = (typeof ASSISTANT_USAGE_MUC_DICH)[number];

export interface FinalizeUsageInput {
  steps: number;
  inputTokens: number;
  outputTokens: number;
  costUsdMicros: bigint;
  outcome: "ok" | "step_limit" | "upstream_error";
}

/**
 * `he_thong.assistant_usage` (migration 018, contract §3). Repository CHỈ thao tác dữ liệu —
 * quyết định "chặn hay cho qua" nằm ở `AssistantService`, cùng phân tầng
 * `SubmissionsRepository.lockAssignmentSubmissionDraft` (khoá) tách khỏi
 * `SubmissionsService.putMyAssignmentDraft` (so `attempts_seen`, quyết định).
 */
@Injectable()
export class AssistantUsageRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Họ tên và danh xưng của người hỏi, để prompt xưng hô đúng. `null` khi không có row. */
  async findLearnerProfile(
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ hoTen: string; danhXung: string | null } | null> {
    const client = ctx.tx ?? this.prisma;
    return client.nguoiDung.findUnique({ where: { id: userId }, select: { hoTen: true, danhXung: true } });
  }

  /**
   * `pg_advisory_xact_lock` HAI khoá 32-bit — key1 = `hashtext('assistant_usage')` CỐ ĐỊNH
   * (namespace riêng của feature này), key2 = `hashtext(userId)`. Dùng dạng hai-khoá (không
   * phải một-khoá `pg_advisory_xact_lock(bigint)`) để KHÔNG đụng độ với hai không gian khoá
   * khác đã có trong repo: `apps/worker` dùng overload MỘT khoá bigint cho cron
   * (`pg_try_advisory_lock`/`pg_advisory_unlock`), và `SubmissionsRepository
   * .lockAssignmentSubmissionDraft` dùng overload HAI khoá với domain
   * `(enrollment_id, assignment_id)` — thêm hằng số domain `'assistant_usage'` làm key1 giữ
   * namespace của feature này tách biệt khỏi domain đó dù cùng dùng overload hai-khoá.
   * Tự giải phóng khi transaction commit/rollback (xact-scoped) — không cần unlock tay.
   */
  async lockUserForUsage(userId: bigint, ctx: RepositoryContext = {}): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext('assistant_usage'), hashtext(${userId.toString()}))
    `;
  }

  /** Số lượt của MỘT user trong MỘT ngày VN, mọi `muc_dich` (Bé Thông và "AI đọc giúp" chung trần) — caller đã giữ khoá `lockUserForUsage` trước. */
  async countUsageForUserDay(
    userId: bigint,
    usageDay: Date,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    return client.assistantUsage.count({ where: { userId, usageDay } });
  }

  /** Số câu (mọi người dùng, mọi `muc_dich`) kết thúc `upstream_error` từ mốc `since` — cho `GET /health/assistant`. */
  async countUpstreamErrorsSince(since: Date): Promise<number> {
    return this.prisma.assistantUsage.count({ where: { outcome: "upstream_error", createdAt: { gte: since } } });
  }

  /**
   * Tổng chi phí TOÀN HỆ THỐNG trong MỘT ngày VN (mọi user) — dùng cho trần $10/ngày (contract
   * §3). KHÔNG khoá theo user (trần này chấp nhận vượt tối đa bằng số request song song —
   * "trần thảm hoạ, không phải hoá đơn", contract §3).
   */
  async sumSystemCostForDay(usageDay: Date, ctx: RepositoryContext = {}): Promise<bigint> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.assistantUsage.aggregate({
      where: { usageDay },
      _sum: { costUsdMicros: true },
    });
    return result._sum.costUsdMicros ?? 0n;
  }

  /**
   * Ghi dòng "giữ chỗ" TRƯỚC khi gọi LLM (contract §3) — steps/tokens/cost = 0, `outcome: 'ok'`
   * tạm thời. `AssistantService.finalizeUsage` cập nhật giá trị thật ngay sau khi model trả về
   * (hoặc ném lỗi). Giữ chỗ TRONG cùng transaction với `lockUserForUsage`/`countUsageForUserDay`
   * — đây là bước làm cho trần 30 câu ĐÚNG dưới đua tranh (acceptance row 4).
   *
   * Tiến trình chết NGAY SAU khi dòng này commit nhưng TRƯỚC khi `finalizeUsage` chạy (crash,
   * OOM-kill, deploy giữa chừng) để lại đúng dòng "giữ chỗ" này — `outcome: 'ok'`, cost 0, không
   * phân biệt được với một câu trả lời thật miễn phí. Dòng đó VẪN tính vào trần 30 câu/ngày của
   * người dùng (đúng ý contract §3: chấp nhận sai số này), chỉ không đóng góp gì vào tổng chi phí
   * hệ thống.
   */
  async insertPendingUsage(
    userId: bigint,
    usageDay: Date,
    ctx: RepositoryContext = {},
    mucDich: AssistantUsageMucDich = "hoi_dap",
  ): Promise<bigint> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.assistantUsage.create({
      data: {
        userId,
        usageDay,
        steps: 0,
        inputTokens: 0,
        outputTokens: 0,
        costUsdMicros: 0n,
        outcome: "ok",
        mucDich,
      },
      select: { id: true },
    });
    return row.id;
  }

  /** Cập nhật dòng giữ chỗ với kết quả thật — gọi NGOÀI transaction đã khoá (LLM có thể mất 30s). */
  async finalizeUsage(
    id: bigint,
    data: FinalizeUsageInput,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.assistantUsage.update({
      where: { id },
      data: {
        steps: data.steps,
        inputTokens: data.inputTokens,
        outputTokens: data.outputTokens,
        costUsdMicros: data.costUsdMicros,
        outcome: data.outcome,
      },
    });
  }
}
