import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";
import type { RepositoryContext } from "../../common/database/base.repository";
import { ASSISTANT_CONTEXT_MAX_TURNS, ASSISTANT_CONTEXT_WINDOW_MS } from "./assistant.constants";
import type { AssistantStoredTurn, AssistantStream } from "./assistant.types";

export type AssistantTurnChannel = "web" | "zalo" | "zalo_group" | "zalo_staff_group" | "web_staff";
/** Luồng một-người: `rieng` (học viên, web + Zalo riêng) và `giang_vien` (workspace giảng viên trên web). */
export type PersonalPhamVi = "rieng" | "giang_vien";
export type PrivateAssistantTurnChannel = Exclude<AssistantTurnChannel, "zalo_staff_group">;

export interface AppendTurnPairInput {
  /** Người hỏi. Với luồng `nhom` chỉ lượt `hoc_vien` mang id này. */
  askerUserId: bigint;
  kenh: AssistantTurnChannel;
  question: string;
  reply: string;
  attachment?: {
    tepKey: string;
    tepMime: string;
    tepTen: string;
  };
  phienId?: string;
  now: Date;
}

export interface PrivateAttachmentRow {
  id: bigint;
  tepKey: string;
  tepMime: string;
  tepTen: string;
  createdAt: Date;
}

function streamWhere(stream: AssistantStream): Prisma.AssistantTurnWhereInput {
  return stream.phamVi === "rieng" || stream.phamVi === "giang_vien"
    ? { phamVi: stream.phamVi, userId: stream.userId }
    : stream.phamVi === "nhom"
      ? { phamVi: "nhom", cohortId: stream.cohortId, nguoiHoiId: stream.nguoiHoiId }
      : { phamVi: "noi_bo", zaloChatId: stream.zaloChatId, nguoiHoiId: stream.nguoiHoiId };
}

export interface SessionSummaryRow {
  phienId: string;
  startedAt: Date;
  lastAt: Date;
  /** Nội dung câu hỏi đầu tiên của phiên; `""` nếu phiên không còn lượt học viên nào. */
  firstQuestion: string;
}

export interface SessionTurnRow {
  vai: AssistantStoredTurn["vai"];
  noiDung: string;
  kenh: PrivateAssistantTurnChannel;
  tepKey: string | null;
  tepMime: string | null;
  tepTen: string | null;
  createdAt: Date;
}

function streamLockKey(stream: AssistantStream): string {
  return stream.phamVi === "rieng" || stream.phamVi === "giang_vien"
    ? `${stream.phamVi}:${stream.userId}`
    : stream.phamVi === "nhom"
      ? `nhom:${stream.cohortId}:${stream.nguoiHoiId}`
      : `noi_bo:${stream.zaloChatId}:${stream.nguoiHoiId}`;
}

/**
 * `he_thong.assistant_turns`. Chỉ thao tác dữ liệu; quyết định dựng `messages` và trần ký tự nằm ở
 * `buildContextMessages`. Luồng nhóm luôn lọc thêm `nguoi_hoi_id`, nên lượt của người khác không vào
 * lịch sử đang gửi cho model.
 */
@Injectable()
export class AssistantTurnsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private async lockStream(tx: Prisma.TransactionClient, stream: AssistantStream): Promise<void> {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext('assistant_turns'), hashtext(${streamLockKey(stream)}))
    `;
  }

  /**
   * Các lượt của phiên hiện tại còn trong cửa sổ 24 giờ, cũ → mới, tối đa `ASSISTANT_CONTEXT_MAX_TURNS`
   * lượt mới nhất. Phiên hiện tại là phiên của lượt cuối cùng trong luồng; lượt cuối cũ hơn 24 giờ
   * ⇒ không lượt nào nằm trong cửa sổ ⇒ mảng rỗng.
   */
  async findCurrentSessionTurns(
    stream: AssistantStream,
    now: Date,
    ctx: RepositoryContext = {},
  ): Promise<AssistantStoredTurn[]> {
    const client = ctx.tx ?? this.prisma;
    const phienId = await this.findCurrentSessionId(stream, now, ctx);
    if (!phienId) return [];
    const cutoff = new Date(now.getTime() - ASSISTANT_CONTEXT_WINDOW_MS);

    const rows = await client.assistantTurn.findMany({
      where: { ...streamWhere(stream), phienId, createdAt: { gt: cutoff } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: ASSISTANT_CONTEXT_MAX_TURNS,
      select: { vai: true, noiDung: true, tepKey: true, tepMime: true, tepTen: true },
    });
    return rows.reverse().map((row) => ({
      vai: row.vai as AssistantStoredTurn["vai"],
      noiDung: row.noiDung,
      tepKey: row.tepKey,
      tepMime: row.tepMime,
      tepTen: row.tepTen,
    }));
  }

  /** UUID của phiên còn hiệu lực trong cửa sổ ngữ cảnh, nếu có. */
  async findCurrentSessionId(stream: AssistantStream, now: Date, ctx: RepositoryContext = {}): Promise<string | undefined> {
    const client = ctx.tx ?? this.prisma;
    const latest = await client.assistantTurn.findFirst({
      where: streamWhere(stream),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { phienId: true, createdAt: true },
    });
    return latest && latest.createdAt > new Date(now.getTime() - ASSISTANT_CONTEXT_WINDOW_MS) ? latest.phienId : undefined;
  }

  /** Tệp mới nhất của phiên hiện tại, không bị cắt theo cửa sổ 20 lượt context. */
  async findLatestSessionAttachment(stream: AssistantStream, now: Date, ctx: RepositoryContext = {}): Promise<AssistantStoredTurn | undefined> {
    const client = ctx.tx ?? this.prisma;
    const phienId = await this.findCurrentSessionId(stream, now, ctx);
    if (!phienId) return undefined;
    const row = await client.assistantTurn.findFirst({
      where: {
        ...streamWhere(stream),
        phienId,
        vai: "hoc_vien",
        tepKey: { not: null },
        tepMime: { not: null },
        tepTen: { not: null },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { vai: true, noiDung: true, tepKey: true, tepMime: true, tepTen: true },
    });
    return row ? {
      vai: row.vai as AssistantStoredTurn["vai"],
      noiDung: row.noiDung,
      tepKey: row.tepKey,
      tepMime: row.tepMime,
      tepTen: row.tepTen,
    } : undefined;
  }

  /**
   * Tệp đính kèm học viên gửi qua Zalo riêng (`kenh = 'zalo'`, luồng `rieng` của CHÍNH học viên), tạo sau `since`. `ids`
   * cụ thể ⇒ chỉ trả các id trong đó; không truyền ⇒ mọi tệp từ `since`, mới nhất trước. Lượt web,
   * lượt của nhóm và của người khác không bao giờ khớp.
   */
  async findPrivateAttachments(
    userId: bigint,
    filter: { ids?: readonly bigint[]; since?: Date; take?: number },
    ctx: RepositoryContext = {},
  ): Promise<PrivateAttachmentRow[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.assistantTurn.findMany({
      where: {
        phamVi: "rieng",
        userId,
        kenh: "zalo",
        vai: "hoc_vien",
        tepKey: { not: null },
        ...(filter.ids ? { id: { in: [...filter.ids] } } : {}),
        ...(filter.since ? { createdAt: { gt: filter.since } } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      ...(filter.take !== undefined ? { take: filter.take } : {}),
      select: { id: true, tepKey: true, tepMime: true, tepTen: true, createdAt: true },
    });
    return rows.flatMap((row) =>
      row.tepKey && row.tepMime && row.tepTen
        ? [{ id: row.id, tepKey: row.tepKey, tepMime: row.tepMime, tepTen: row.tepTen, createdAt: row.createdAt }]
        : [],
    );
  }

  /** Chốt UUID phiên dưới khoá advisory, trước I/O ngoài Postgres như upload R2. */
  async resolveSessionId(stream: AssistantStream, now: Date): Promise<string> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockStream(tx, stream);
      const latest = await tx.assistantTurn.findFirst({
        where: streamWhere(stream),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { phienId: true, createdAt: true },
      });
      return latest && latest.createdAt > new Date(now.getTime() - ASSISTANT_CONTEXT_WINDOW_MS) ? latest.phienId : randomUUID();
    });
  }

  /**
   * Ghi cặp hỏi/đáp trong MỘT transaction có khoá advisory theo luồng. `input.phienId` đã được
   * chốt trước upload R2 và luôn thắng phiên vừa xuất hiện trong khoảng upload, để key R2 và lượt
   * học viên không thể lệch nhau.
   */
  async appendPair(stream: AssistantStream, input: AppendTurnPairInput): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockStream(tx, stream);
      const cutoff = new Date(input.now.getTime() - ASSISTANT_CONTEXT_WINDOW_MS);
      const latest = await tx.assistantTurn.findFirst({
        where: streamWhere(stream),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { phienId: true, createdAt: true },
      });
      const phienId = input.phienId ?? (latest && latest.createdAt > cutoff ? latest.phienId : randomUUID());

      const common = {
        phamVi: stream.phamVi,
        cohortId: stream.phamVi === "nhom" ? stream.cohortId : null,
        zaloChatId: stream.phamVi === "noi_bo" ? stream.zaloChatId : null,
        nguoiHoiId: stream.phamVi === "nhom" || stream.phamVi === "noi_bo" ? stream.nguoiHoiId : null,
        phienId,
        kenh: input.kenh,
        createdAt: input.now,
      };
      await tx.assistantTurn.createMany({
        data: [
          {
            ...common,
            userId: input.askerUserId,
            vai: "hoc_vien",
            noiDung: input.question,
            tepKey: input.attachment?.tepKey ?? null,
            tepMime: input.attachment?.tepMime ?? null,
            tepTen: input.attachment?.tepTen ?? null,
          },
          {
            ...common,
            userId: stream.phamVi === "rieng" || stream.phamVi === "giang_vien" ? input.askerUserId : null,
            vai: "be_thong",
            noiDung: input.reply,
            tepKey: null,
            tepMime: null,
            tepTen: null,
          },
        ],
      });
      if (input.attachment) {
        await tx.assistantAttachmentDeleteOutbox.deleteMany({ where: { tepKey: input.attachment.tepKey } });
      }
    });
  }

  /** Các phiên của luồng một-người `phamVi` của `userId`, mới nhất trước. Không bao giờ trả lượt của nhóm hay của luồng kia. */
  async listPrivateSessions(userId: bigint, limit: number, ctx: RepositoryContext = {}, phamVi: PersonalPhamVi = "rieng"): Promise<SessionSummaryRow[]> {
    const client = ctx.tx ?? this.prisma;
    const where = { phamVi, userId } as const;
    const groups = await client.assistantTurn.groupBy({
      by: ["phienId"],
      where,
      _min: { createdAt: true },
      _max: { createdAt: true },
      orderBy: { _max: { createdAt: "desc" } },
      take: limit,
    });
    if (groups.length === 0) return [];

    const firstQuestions = await client.assistantTurn.findMany({
      where: { ...where, vai: "hoc_vien", phienId: { in: groups.map((g) => g.phienId) } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      distinct: ["phienId"],
      select: { phienId: true, noiDung: true },
    });
    const firstByPhien = new Map(firstQuestions.map((row) => [row.phienId, row.noiDung]));

    return groups.flatMap((g) =>
      g._min.createdAt && g._max.createdAt
        ? [
            {
              phienId: g.phienId,
              startedAt: g._min.createdAt,
              lastAt: g._max.createdAt,
              firstQuestion: firstByPhien.get(g.phienId) ?? "",
            },
          ]
        : [],
    );
  }

  /** Các lượt của MỘT phiên thuộc luồng một-người `phamVi` của `userId`, cũ → mới. Phiên của người khác, của nhóm hay của luồng kia ⇒ rỗng. */
  async findPrivateSessionTurns(userId: bigint, phienId: string, ctx: RepositoryContext = {}, phamVi: PersonalPhamVi = "rieng"): Promise<SessionTurnRow[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.assistantTurn.findMany({
      where: { phamVi, userId, phienId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { vai: true, noiDung: true, kenh: true, tepKey: true, tepMime: true, tepTen: true, createdAt: true },
    });
    return rows.map((row) => ({
      vai: row.vai as SessionTurnRow["vai"],
      noiDung: row.noiDung,
      kenh: row.kenh as PrivateAssistantTurnChannel,
      tepKey: row.tepKey,
      tepMime: row.tepMime,
      tepTen: row.tepTen,
      createdAt: row.createdAt,
    }));
  }

  /**
   * Xoá một phiên của luồng một-người `phamVi`, dưới cùng khoá advisory với `appendPair` để một lượt ghi đang chạy
   * không nối thêm vào phiên đang bị xoá. Cùng transaction ghi key tệp vào outbox trước khi commit
   * xoá turn, để object R2 vẫn có đường retry nếu delete sau commit thất bại. Trả các key của phiên;
   * `null` khi phiên không tồn tại hoặc không thuộc luồng `phamVi` của người này.
   */
  async deletePrivateSession(userId: bigint, phienId: string, phamVi: PersonalPhamVi = "rieng"): Promise<string[] | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext('assistant_turns'), hashtext(${streamLockKey({ phamVi, userId })}))
      `;
      const rows = await tx.assistantTurn.findMany({
        where: { phamVi, userId, phienId },
        orderBy: { id: "asc" },
        select: { tepKey: true },
      });
      if (rows.length === 0) return null;
      const keys = rows.flatMap((row) => (row.tepKey ? [row.tepKey] : []));
      if (keys.length > 0) {
        await tx.assistantAttachmentDeleteOutbox.createMany({
          data: keys.map((tepKey) => ({ tepKey })),
          skipDuplicates: true,
        });
      }
      await tx.assistantTurn.deleteMany({ where: { phamVi, userId, phienId } });
      return keys;
    });
  }

  async removeAttachmentDeleteOutboxKeys(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.prisma.assistantAttachmentDeleteOutbox.deleteMany({ where: { tepKey: { in: [...keys] } } });
  }

  async enqueueAttachmentDeleteOutboxKey(tepKey: string): Promise<void> {
    // API role chỉ có INSERT + SELECT(tep_key), không được đọc created_at. `create()` emits a
    // full-row RETURNING and would therefore roll the insert back on that least-privilege role.
    await this.prisma.assistantAttachmentDeleteOutbox.createMany({ data: { tepKey }, skipDuplicates: true });
  }
}
