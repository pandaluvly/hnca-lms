import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";
import type { RepositoryContext } from "../../common/database/base.repository";
import type {
  CreateOrRefreshPendingRequestInput,
  CreateZaloLinkInput,
  StudentPhoneCandidate,
} from "./zalo-link.types";

/**
 * `he_thong.zalo_links` / `he_thong.zalo_link_requests` — KHÔNG có model trong
 * `apps/api/prisma/schema.prisma` (T1a, migration 019/020, không đụng schema.prisma; DC-zalo-T1b
 * giữ nguyên quyết định đó — `Phạm vi được sửa` không liệt file này). Mọi truy vấn ở đây đi qua
 * `$queryRaw`/`$executeRaw`, cùng pattern `UsersRepository` cho `telegram_link_tokens`/chuẩn hoá
 * email.
 */
@Injectable()
export class ZaloLinkRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findActiveLinkByZaloUserId(
    zaloUserId: string,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint; userId: bigint } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint; user_id: bigint }>>`
      SELECT id, user_id
      FROM he_thong.zalo_links
      WHERE zalo_user_id = ${zaloUserId} AND unlinked_at IS NULL
    `;
    const row = rows[0];
    return row ? { id: row.id, userId: row.user_id } : null;
  }

  async findActiveLinkByUserId(
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint }>>`
      SELECT id
      FROM he_thong.zalo_links
      WHERE user_id = ${userId} AND unlinked_at IS NULL
    `;
    const row = rows[0];
    return row ? { id: row.id } : null;
  }

  /**
   * `sdt_khai` (đầu vào Zalo, KHÔNG phải cột DB) chuẩn hoá bằng ĐÚNG biểu thức SQL của migration
   * 020 (`CASE ... regexp_replace ...`) rồi so với `nguoi_dung.sdt_chuan` (cột sinh, cũng dùng
   * chính biểu thức đó) — một bản sao TypeScript của regex này sẽ lệch dần theo thời gian
   * (DC-zalo-T1b §Quyết định thiết kế mục 2). CỐ Ý KHÔNG `LIMIT 1`: §Nghiệm thu dòng 3 đòi trả
   * TOÀN BỘ ứng viên để Service tự đếm — index bộ phận của `020` khiến >1 ứng viên không dựng
   * được trên DB thật, nhưng code quyết định vẫn phải tự đóng ca đó, không dựa vào DB.
   */
  async findStudentCandidatesByPhone(
    sdtKhai: string,
    ctx: RepositoryContext = {},
  ): Promise<StudentPhoneCandidate[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint }>>`
      SELECT nd.id
      FROM he_thong.nguoi_dung nd
      JOIN he_thong.user_roles ur ON ur.user_id = nd.id AND ur.role = 'student'
      WHERE nd.sdt_chuan = (
        CASE
          WHEN NULLIF(regexp_replace(${sdtKhai}, '[^0-9]', '', 'g'), '') IS NULL THEN NULL
          WHEN regexp_replace(${sdtKhai}, '[^0-9]', '', 'g') ~ '^84[0-9]{9}$'
            THEN '0' || substr(regexp_replace(${sdtKhai}, '[^0-9]', '', 'g'), 3)
          ELSE regexp_replace(${sdtKhai}, '[^0-9]', '', 'g')
        END
      )
    `;
    return rows.map((row) => ({ id: row.id }));
  }

  /**
   * Giới hạn số lần một `zalo_user_id` được gửi SĐT hợp lệ: đếm + ghi trong MỘT transaction, tuần
   * tự hoá theo `zalo_user_id` bằng advisory xact lock (đếm rồi ghi không có lock thì hai request
   * đồng thời cùng thấy 4 và cùng ghi lần thứ 5, thứ 6). Trả `true` khi lần này được phép (đã ghi
   * một dòng), `false` khi đã đủ `maxAttempts` trong 24 giờ gần nhất (không ghi gì).
   */
  async tryRecordPhoneAttempt(zaloUserId: string, maxAttempts: number): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`zalo_link_phone_attempts:${zaloUserId}`}, 0))`;
      const rows = await tx.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n
        FROM he_thong.zalo_link_phone_attempts
        WHERE zalo_user_id = ${zaloUserId} AND attempted_at > now() - interval '24 hours'
      `;
      if ((rows[0]?.n ?? 0) >= maxAttempts) return false;
      await tx.$executeRaw`
        INSERT INTO he_thong.zalo_link_phone_attempts (zalo_user_id) VALUES (${zaloUserId})
      `;
      return true;
    });
  }

  /**
   * INSERT trần — có thể ném vi phạm unique (`uq_zalo_links_active_zalo_user_id` hoặc
   * `uq_zalo_links_active_user_id`, migration 019/021). Caller (`ZaloLinkService`) là nơi quyết
   * định nghiệp vụ khi bắt lỗi này (`zalo-link-conflict-error.ts`), Repository không nuốt.
   */
  async createLink(
    input: CreateZaloLinkInput,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint; linkedAt: Date }> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint; linked_at: Date }>>`
      INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via)
      VALUES (${input.userId}, ${input.zaloUserId}, ${input.linkedVia})
      RETURNING id, linked_at
    `;
    const row = rows[0];
    if (!row) {
      throw new Error("createLink: INSERT không trả về row — không nên xảy ra.");
    }
    return { id: row.id, linkedAt: row.linked_at };
  }

  /**
   * Một `zalo_user_id` chỉ có tối đa một request `pending` (unique bộ phận, migration 021) — hỏi
   * lại nhiều lần (SĐT khác, hoặc cùng SĐT) CẬP NHẬT dòng đang chờ thay vì đẻ thêm dòng, nên
   * KHÔNG bao giờ tự ném vi phạm unique của chính nó.
   */
  async createOrRefreshPendingRequest(
    input: CreateOrRefreshPendingRequestInput,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint }> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO he_thong.zalo_link_requests (zalo_user_id, sdt_khai, status)
      VALUES (${input.zaloUserId}, ${input.sdtKhai}, 'pending')
      ON CONFLICT (zalo_user_id) WHERE status = 'pending'
      DO UPDATE SET sdt_khai = EXCLUDED.sdt_khai
      RETURNING id
    `;
    const row = rows[0];
    if (!row) {
      throw new Error("createOrRefreshPendingRequest: INSERT/UPDATE không trả về row — không nên xảy ra.");
    }
    return { id: row.id };
  }

  /**
   * CAS gỡ mềm MỘT liên kết theo `id` — DC-zalo-T1b §"Quyết định thiết kế" mục 4: "dùng một lần
   * không cần cột mới", chỗ khoá thật nằm ở `WHERE unlinked_at IS NULL` (nguyên tử). Trả `0` khi
   * `id` không tồn tại HOẶC đã gỡ từ trước — caller (`ZaloLinkService.unlinkByToken`/
   * `staffUnlinkById`) không phân biệt hai lý do đó (đồng nhất với token sai/hết hạn cho đường
   * công khai). `unlinkSelf` (`DELETE /v1/me/zalo-link`) KHÔNG gọi hàm này — dùng
   * `unlinkActiveForUser` (theo `user_id`, không theo `id`) vì actor không biết `id` liên kết
   * của mình.
   */
  async unlinkByIdIfActive(linkId: bigint, ctx: RepositoryContext = {}): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.$executeRaw`
      UPDATE he_thong.zalo_links SET unlinked_at = now() WHERE id = ${linkId} AND unlinked_at IS NULL
    `;
    return result;
  }

  /** `GET /v1/me/zalo-link` — liên kết đang hoạt động (nếu có) của CHÍNH actor. */
  async findActiveLinkForUser(
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint; zaloUserId: string; linkedAt: Date; linkedVia: string } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{ id: bigint; zalo_user_id: string; linked_at: Date; linked_via: string }>
    >`
      SELECT id, zalo_user_id, linked_at, linked_via
      FROM he_thong.zalo_links
      WHERE user_id = ${userId} AND unlinked_at IS NULL
    `;
    const row = rows[0];
    return row ? { id: row.id, zaloUserId: row.zalo_user_id, linkedAt: row.linked_at, linkedVia: row.linked_via } : null;
  }

  /**
   * `DELETE /v1/me/zalo-link` — CAS gỡ mềm theo `user_id` (KHÔNG theo `id`, không tham số nào
   * trỏ được sang liên kết của người khác — §Nghiệm thu "gỡ liên kết người khác ⇒ không thể").
   */
  async unlinkActiveForUser(userId: bigint, ctx: RepositoryContext = {}): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.$executeRaw`
      UPDATE he_thong.zalo_links SET unlinked_at = now() WHERE user_id = ${userId} AND unlinked_at IS NULL
    `;
    return result;
  }

  /** `GET /v1/admin/zalo-link-requests?status=` — danh sách ca lạ cho staff xử lý. */
  async findRequestsByStatus(
    status: string,
    ctx: RepositoryContext = {},
  ): Promise<Array<{ id: bigint; zaloUserId: string; sdtKhai: string; createdAt: Date; zaloDisplayNameSuggestion: string | null }>> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{ id: bigint; zalo_user_id: string; sdt_khai: string; created_at: Date; zalo_display_name_suggestion: string | null }>
    >`
      SELECT request.id, request.zalo_user_id, request.sdt_khai, request.created_at,
        display_name.display_name AS zalo_display_name_suggestion
      FROM he_thong.zalo_link_requests AS request
      LEFT JOIN he_thong.zalo_display_names AS display_name
        ON display_name.zalo_user_id = request.zalo_user_id
      WHERE request.status = ${status}
      ORDER BY request.created_at ASC
    `;
    return rows.map((row) => ({
      id: row.id,
      zaloUserId: row.zalo_user_id,
      sdtKhai: row.sdt_khai,
      createdAt: row.created_at,
      zaloDisplayNameSuggestion: row.zalo_display_name_suggestion,
    }));
  }

  /**
   * `POST .../approve` — xác nhận `userId` staff gõ tay TỒN TẠI và có vai `student`, CÙNG tiêu
   * chí `findStudentCandidatesByPhone` (join `user_roles` role='student'). `EXISTS` trả `false`
   * cho cả hai ca "id không tồn tại" lẫn "tồn tại nhưng không phải student" — cùng một quyết định
   * (mã học viên staff gõ sai), không cần phân biệt lý do.
   */
  async isTargetStudent(userId: bigint, ctx: RepositoryContext = {}): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ exists: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM he_thong.user_roles WHERE user_id = ${userId} AND role = 'student'
      ) AS exists
    `;
    return rows[0]?.exists ?? false;
  }

  /**
   * CAS chuyển trạng thái MỘT request — chỉ chuyển được nếu ĐANG `pending` (`WHERE status =
   * 'pending'`), y hệt cách các CAS khác trong codebase khoá "state transition" bằng chính câu
   * UPDATE (không SELECT rồi UPDATE tách rời). Trả `null` khi request không tồn tại hoặc đã
   * resolved trước đó — caller dịch thành `409 ZALO_LINK_REQUEST_NOT_PENDING`.
   */
  async resolveRequestIfPending(
    requestId: bigint,
    newStatus: "approved" | "rejected",
    resolvedBy: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ zaloUserId: string } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ zalo_user_id: string }>>`
      UPDATE he_thong.zalo_link_requests
      SET status = ${newStatus}, resolved_at = now(), resolved_by = ${resolvedBy}
      WHERE id = ${requestId} AND status = 'pending'
      RETURNING zalo_user_id
    `;
    const row = rows[0];
    return row ? { zaloUserId: row.zalo_user_id } : null;
  }
}
