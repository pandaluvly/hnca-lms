import { Injectable } from "@nestjs/common";
import { cachGoi } from "@hnca/assistant";
import { ConfigService } from "@nestjs/config";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import type { EnvConfig } from "../../common/config/env.schema";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { zaloLinkConflictColumn } from "./zalo-link-conflict-error";
import { ZaloLinkRepository } from "./zalo-link.repository";
import { ZaloUnlinkTokenService } from "./zalo-unlink-token";
import type { MyZaloLink, ZaloBotLinkResponse, ZaloLinkRequestSummary, ZaloLinkResolution } from "./zalo-link.types";
import { deriveTenGoi } from "../assistant/assistant-learner";
import { doiTienTo0084 } from "../../common/utils/sdt.util";

/**
 * `<HNCA_WEB_BASE_URL>/huy-lien-ket-zalo?t=<token>` — trỏ tới trang công khai
 * `apps/web/app/huy-lien-ket-zalo`. `HNCA_WEB_BASE_URL` là origin của `apps/web` (khác
 * `BETTER_AUTH_URL` — origin auth của `hnca-api`, mục đích khác), bắt buộc trong `envSchema`:
 * app không boot được nếu thiếu.
 */
function buildUnlinkUrl(webBaseUrl: string, token: string): string {
  const base = webBaseUrl.endsWith("/") ? webBaseUrl.slice(0, -1) : webBaseUrl;
  return `${base}/huy-lien-ket-zalo?t=${encodeURIComponent(token)}`;
}

/** Số lần tối đa một `zalo_user_id` gửi SĐT hợp lệ qua bot trong 24 giờ. */
export const ZALO_LINK_PHONE_ATTEMPTS_PER_DAY = 5;

/**
 * Chuẩn hoá SĐT bot gửi lên: `0084` + 9 số đổi thành `0` + 9 số (`doiTienTo0084`), bỏ mọi ký tự
 * không phải chữ số, `84` + 9 số đổi thành `0` + 9 số
 * (cùng luật với cột `nguoi_dung.sdt_chuan`). `null` khi kết quả không phải số nội địa 10–11
 * chữ số bắt đầu bằng `0`.
 */
export function normalizeZaloPhone(raw: string): string | null {
  const digits = doiTienTo0084(raw).replace(/[^0-9]/g, "");
  const normalized = /^84[0-9]{9}$/.test(digits) ? `0${digits.slice(2)}` : digits;
  return /^0[0-9]{9,10}$/.test(normalized) ? normalized : null;
}

/**
 * Application Facade của `ZaloLinkModule` — mọi quyết định nghiệp vụ (ghép/gỡ/duyệt liên kết
 * Zalo) nằm ở đây, bốn controller của module (`zalo-link-public`/`zalo-link-me`/
 * `zalo-link-admin`) chỉ chuyển tiếp HTTP sang các hàm public bên dưới.
 */
@Injectable()
export class ZaloLinkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: ZaloLinkRepository,
    private readonly outbox: OutboxWriterService,
    private readonly unlinkToken: ZaloUnlinkTokenService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  /**
   * DC-zalo-T1b §"Quyết định thiết kế" mục 2 — quyết định TRONG MỘT transaction:
   *
   *  0. `zaloUserId` đã có liên kết hoạt động (kể cả với chính học viên vừa tìm được ở bước 2)
   *     ⇒ `already_linked`, idempotent, không ghi gì.
   *  1. Tìm ứng viên theo `sdtKhai` chuẩn hoá, vai `student` — 0 ứng viên ⇒ `pending/no_match`;
   *     >1 ứng viên ⇒ `pending/multiple_match` (không dựng được trên DB thật nhờ unique `020`,
   *     nhưng code vẫn phải tự đóng ca này — §Nghiệm thu dòng 3).
   *  2. Ứng viên đã có Zalo khác đang hoạt động ⇒ `pending/already_linked_other`.
   *  3. INSERT `zalo_links` + emit `zalo.link.created` CÙNG transaction — emit lỗi thì
   *     transaction rollback, không có ghép nào thiếu email (§Nghiệm thu "Ghép luôn có email").
   *
   * Bước 2 là kiểm-rồi-ghi (không khoá được race), nên bước 3 vẫn có thể ném vi phạm unique nếu
   * một request khác vừa ghép đúng học viên này hoặc đúng `zaloUserId` này trong lúc câu INSERT
   * đang bay — Postgres coi cả transaction là ABORTED sau lỗi đó, nên KHÔNG catch bên trong
   * `$transaction`: để nó rollback hết (Prisma tự làm), rồi phân loại NGOÀI transaction và ghi
   * `zalo_link_requests` bằng một transaction MỚI (memory `mot-cau-ghi-khong-co-nghia-la-an-toan`
   * — đây là lớp khoá thật, bước 2 chỉ là đường tắt tránh ghi thừa ở ca không race).
   */
  async resolveByPhone(
    zaloUserId: string,
    sdtKhai: string,
    zaloDisplayName: string,
    correlationId?: string,
  ): Promise<ZaloLinkResolution> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await this.repo.findActiveLinkByZaloUserId(zaloUserId, { tx });
        if (existing) return { status: "already_linked" };

        const candidates = await this.repo.findStudentCandidatesByPhone(sdtKhai, { tx });
        if (candidates.length === 0) {
          const req = await this.repo.createOrRefreshPendingRequest({ zaloUserId, sdtKhai }, { tx });
          return { status: "pending", reason: "no_match", requestId: req.id };
        }
        if (candidates.length > 1) {
          const req = await this.repo.createOrRefreshPendingRequest({ zaloUserId, sdtKhai }, { tx });
          return { status: "pending", reason: "multiple_match", requestId: req.id };
        }

        const candidateUserId = candidates[0]!.id;
        const candidateLink = await this.repo.findActiveLinkByUserId(candidateUserId, { tx });
        if (candidateLink) {
          const req = await this.repo.createOrRefreshPendingRequest({ zaloUserId, sdtKhai }, { tx });
          return { status: "pending", reason: "already_linked_other", requestId: req.id };
        }

        const link = await this.repo.createLink(
          { userId: candidateUserId, zaloUserId, linkedVia: "auto_phone" },
          { tx },
        );
        await this.emitLinkCreated(tx, link.id, candidateUserId, zaloDisplayName, "auto_phone", link.linkedAt, correlationId);

        return { status: "linked", linkId: link.id, userId: candidateUserId };
      });
    } catch (err) {
      const conflict = zaloLinkConflictColumn(err);
      if (conflict === "zalo_user_id") return { status: "already_linked" };
      if (conflict === "user_id") {
        const req = await this.repo.createOrRefreshPendingRequest({ zaloUserId, sdtKhai });
        return { status: "pending", reason: "already_linked_other", requestId: req.id };
      }
      throw err;
    }
  }

  /**
   * Đường liên kết của bot Zalo (chat riêng): SĐT sai định dạng ⇒ `invalid_phone` và KHÔNG ghi
   * lần thử nào; SĐT hợp lệ ⇒ cổng giới hạn 5 lần/24 giờ/`zalo_user_id` (`tryRecordPhoneAttempt`,
   * commit xong mới sang bước ghép), quá hạn mức ⇒ `pending` mà không chạm `resolveByPhone`.
   * Mọi ca lạ (không khớp / khớp nhiều / học viên đã có Zalo khác / quá hạn mức) trả CÙNG
   * `pending` — bot không dò được SĐT nào có trong hệ thống. `linked` CHỈ khi lần gọi này tạo
   * liên kết; `already_linked` (Zalo này đã gắn với một tài khoản, nhưng route hỏi đáp vẫn từ chối
   * vì tài khoản không đủ điều kiện) trả `ineligible`. Kết quả đó chỉ phụ thuộc `zalo_user_id` của
   * người gửi, không phụ thuộc SĐT đã gửi.
   */
  async linkByPhoneFromBot(
    zaloUserId: string,
    sdt: string,
    zaloDisplayName: string,
    correlationId?: string,
  ): Promise<ZaloBotLinkResponse> {
    const normalized = normalizeZaloPhone(sdt);
    if (normalized === null) return { result: "invalid_phone" };

    const allowed = await this.repo.tryRecordPhoneAttempt(zaloUserId, ZALO_LINK_PHONE_ATTEMPTS_PER_DAY);
    if (!allowed) return { result: "pending" };

    const resolution = await this.resolveByPhone(zaloUserId, normalized, zaloDisplayName, correlationId);
    if (resolution.status === "pending") return { result: "pending" };
    if (resolution.status !== "linked") return { result: "ineligible" };
    const profile = await this.prisma.nguoiDung.findUnique({ where: { id: resolution.userId }, select: { hoTen: true, danhXung: true } });
    return { result: "linked", cach_goi: cachGoi(profile?.danhXung, deriveTenGoi(profile?.hoTen)) };
  }

  /**
   * Ký token hủy + emit `zalo.link.created` — dùng chung bởi `resolveByPhone` (tự ghép) và
   * `staffApproveRequest` (Task 3, duyệt ca lạ), CÙNG một payload/thư báo chính chủ cho cả hai
   * đường ghi (DC-zalo-T1b §"Quyết định thiết kế" mục 6: "Approve đi qua CÙNG đường ghi với tự
   * ghép... cùng emit email"). `HNCA_WEB_BASE_URL` bắt buộc trong `envSchema` — app không boot
   * được nếu thiếu, nên không cần tự kiểm `undefined` ở đây (cùng pattern `BotServiceKeyGuard`
   * đọc `BOT_SERVICE_SECRET` qua `ConfigService<EnvConfig, true>`).
   */
  private async emitLinkCreated(
    tx: PrismaTransactionClient,
    linkId: bigint,
    userId: bigint,
    zaloDisplayName: string,
    linkedVia: "auto_phone" | "staff",
    linkedAt: Date,
    correlationId?: string,
  ): Promise<void> {
    const webBaseUrl = this.config.get("HNCA_WEB_BASE_URL", { infer: true });
    const token = this.unlinkToken.sign(linkId);

    await this.outbox.emit(tx, {
      eventType: "zalo.link.created",
      aggregateId: linkId,
      payload: {
        link_id: linkId.toString(),
        user_id: userId.toString(),
        zalo_display_name: zaloDisplayName,
        linked_via: linkedVia,
        unlink_url: buildUnlinkUrl(webBaseUrl, token),
        linked_at: linkedAt.toISOString(),
      },
      correlationId,
    });
  }

  /**
   * `POST /v1/zalo-links/unlink-by-token` (Task 2, `@Public()`) — người bấm nút trong email,
   * KHÔNG có phiên đăng nhập. DC-zalo-T1b §"Quyết định thiết kế" mục 4: chữ ký sai / hết hạn /
   * đã gỡ / `id` lạ ĐỀU cùng một kết quả — không có nhánh nào ở đây tiết lộ LÝ DO khác nhau
   * (không thành máy dò). `verify()` gộp "sai chữ ký"/"hết hạn"/"định dạng lạ" thành `null`;
   * `unlinkByIdIfActive` gộp tiếp "id lạ"/"đã gỡ từ trước" thành `affected === 0` — cả hai nhánh
   * ném CÙNG một `HncaException`.
   */
  async unlinkByToken(token: string): Promise<void> {
    const verified = this.unlinkToken.verify(token);
    if (!verified) {
      throw new HncaException({
        code: "INVALID_OR_EXPIRED_TOKEN",
        message: "Token không hợp lệ hoặc đã hết hạn.",
      });
    }

    const affected = await this.repo.unlinkByIdIfActive(verified.linkId);
    if (affected === 0) {
      throw new HncaException({
        code: "INVALID_OR_EXPIRED_TOKEN",
        message: "Token không hợp lệ hoặc đã hết hạn.",
      });
    }
  }

  /** `true` khi `zaloUserId` đang có liên kết hoạt động (`unlinked_at IS NULL`); không xét vai hay trạng thái tài khoản. */
  async hasActiveLink(zaloUserId: string): Promise<boolean> {
    return (await this.repo.findActiveLinkByZaloUserId(zaloUserId)) !== null;
  }

  /** `GET /v1/me/zalo-link` (Task 3) — `null` khi chưa liên kết, KHÔNG phải lỗi. */
  async getMyActiveLink(userId: bigint): Promise<MyZaloLink | null> {
    const link = await this.repo.findActiveLinkForUser(userId);
    return link ? { zaloUserId: link.zaloUserId, linkedAt: link.linkedAt, linkedVia: link.linkedVia } : null;
  }

  /**
   * `DELETE /v1/me/zalo-link` (Task 3) — actor CHỈ gỡ được liên kết của CHÍNH mình (`userId` luôn
   * đến từ session, không có tham số `id` nào trên route này trỏ sang người khác được).
   */
  async unlinkSelf(userId: bigint): Promise<void> {
    const affected = await this.repo.unlinkActiveForUser(userId);
    if (affected === 0) {
      throw new HncaException({
        code: "ZALO_LINK_NOT_FOUND",
        message: "Anh/chị chưa liên kết tài khoản Zalo nào.",
      });
    }
  }

  /** `GET /v1/admin/zalo-link-requests?status=` (Task 3) — mặc định `pending`. */
  async listRequestsByStatus(status: "pending" | "approved" | "rejected"): Promise<ZaloLinkRequestSummary[]> {
    return this.repo.findRequestsByStatus(status);
  }

  /**
   * `POST /v1/admin/zalo-link-requests/:id/approve` (Task 3) — CAS chuyển request sang
   * `approved` TRƯỚC (trong CÙNG transaction) rồi mới xác nhận target/INSERT `zalo_links` + emit;
   * CAS thất bại (request không còn `pending`) ⇒ `409 ZALO_LINK_REQUEST_NOT_PENDING`, không chạm
   * gì thêm. `targetUserId` staff gõ tay KHÔNG có bảo đảm gì từ phía client — phải tự xác nhận
   * tồn tại + có vai `student` (cùng tiêu chí `resolveByPhone`) TRƯỚC KHI insert, nếu không một id
   * lạ ném FK 23503 không được `zaloLinkConflictColumn` nhận ra ⇒ rơi xuống `throw err` cuối cùng
   * (500), còn một id hợp lệ nhưng KHÔNG phải student (vd một tài khoản mentor/admin) sẽ âm thầm
   * ghép Zalo cho tài khoản đó — ném ở đây làm CẢ transaction rollback, request quay VỀ `pending`
   * (cùng cơ chế CAS-thất-bại ở trên, không cần dòng ghi riêng).
   *
   * Race "hai approve đồng thời cùng zalo_user_id khác target user" (§Nghiệm thu): cả hai request
   * CAS trên CÙNG `requestId` — chỉ một cái thắng CAS trạng thái ngay từ bước đầu, cái thua nhận
   * `409` trước khi chạm `zalo_links`. Race "target user đã có Zalo khác" / "zalo_user_id đã bị
   * ghép ở nơi khác trong lúc này" vẫn có thể trượt vào INSERT — bắt bằng `zaloLinkConflictColumn`
   * y hệt `resolveByPhone`, nhưng ở ĐÂY trả lỗi rõ ràng (`409 ZALO_ALREADY_LINKED`) thay vì tự
   * suy diễn lại thành `pending` — request đã ĐANG được staff xử lý, không phải ca tự động nữa;
   * transaction rollback đưa request VỀ LẠI `pending` để staff thử lại.
   */
  async staffApproveRequest(
    requestId: bigint,
    actorUserId: bigint,
    targetUserId: bigint,
    zaloDisplayName: string,
    correlationId?: string,
  ): Promise<{ linkId: bigint }> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const resolved = await this.repo.resolveRequestIfPending(requestId, "approved", actorUserId, { tx });
        if (!resolved) {
          throw new HncaException({
            code: "ZALO_LINK_REQUEST_NOT_PENDING",
            message: "Yêu cầu này không còn ở trạng thái chờ xử lý.",
          });
        }

        const isTargetStudent = await this.repo.isTargetStudent(targetUserId, { tx });
        if (!isTargetStudent) {
          throw new HncaException({
            code: "ZALO_TARGET_NOT_STUDENT",
            message: "Mã học viên không tồn tại hoặc không có vai student.",
          });
        }

        const link = await this.repo.createLink(
          { userId: targetUserId, zaloUserId: resolved.zaloUserId, linkedVia: "staff" },
          { tx },
        );
        await this.emitLinkCreated(tx, link.id, targetUserId, zaloDisplayName, "staff", link.linkedAt, correlationId);

        return { linkId: link.id };
      });
    } catch (err) {
      if (err instanceof HncaException) throw err;
      const conflict = zaloLinkConflictColumn(err);
      if (conflict) {
        throw new HncaException({
          code: "ZALO_ALREADY_LINKED",
          message: "Học viên này hoặc tài khoản Zalo này đã có liên kết đang hoạt động.",
        });
      }
      throw err;
    }
  }

  /** `POST /v1/admin/zalo-link-requests/:id/reject` (Task 3). */
  async staffRejectRequest(requestId: bigint, actorUserId: bigint): Promise<void> {
    const resolved = await this.repo.resolveRequestIfPending(requestId, "rejected", actorUserId);
    if (!resolved) {
      throw new HncaException({
        code: "ZALO_LINK_REQUEST_NOT_PENDING",
        message: "Yêu cầu này không còn ở trạng thái chờ xử lý.",
      });
    }
  }

  /** `POST /v1/admin/zalo-links/:id/unlink` (Task 3) — staff gỡ một liên kết bất kỳ theo `id`. */
  async staffUnlinkById(linkId: bigint): Promise<void> {
    const affected = await this.repo.unlinkByIdIfActive(linkId);
    if (affected === 0) {
      throw new HncaException({
        code: "ZALO_LINK_NOT_FOUND",
        message: "Không tìm thấy liên kết Zalo đang hoạt động với id này.",
      });
    }
  }
}
