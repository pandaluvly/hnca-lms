// notification_fanout handler — PLAN-worker-phase2.md §0.1/§0.4/§0.6/§0.8.
// Gọi từ `outbox.poller.ts`'s `performExternalEffect`, ĐÃ Ở TRONG transaction
// (dedupe INSERT của chính handler này vừa COMMIT-pending trong CÙNG
// transaction — xem `insertConsumerProcessedEvent` ở `outbox.repository.ts`).
//
// CỐ Ý KHÔNG gọi `assertLeaseHeld()`/`renewLease()` (`runtime/lease.ts`) ở
// đây — §0.1: ranh giới đúng đắn cho exactly-once effect là UNIQUE constraint
// `consumer_processed_events(consumer_name, event_id)`, không phải lease của
// `outbox_events`. Cả hai hàm đó giữ ROW LOCK tới hết transaction (không chỉ
// lúc chạy câu lệnh), sẽ chặn cron `outbox_lease_reclaim` (không SKIP LOCKED)
// suốt thời gian fan-out — xem lập luận đầy đủ ở PLAN §0.1, đã PASS review
// độc lập vòng 4 (Fleet review_diff, engine=claude/opus, job bab24f6db113).

import type { PoolClient } from "pg";
import type { Logger } from "pino";
import { DEFAULT_NOTIFICATION_PREFERENCE, isInQuietHours, isUrgentNotificationType } from "@hnca/core";
import type { Env } from "../../config/env.js";
import { apDungXungHo, type DanhXung } from "../mail/xung-ho.js";
import { buildSessionReminderInAppBody, buildSessionStaffReminderInApp, sessionReminderSubject, type SessionStaffReminderData } from "../mail/notification-template.js";
import type { OutboxClaimedItem } from "../outbox/outbox.types.js";
import {
  computeNextQuietHoursEnd,
  fetchLocalTime,
  fetchDanhXung,
  fetchPreferences,
  insertDelivery,
  insertNotification,
  resolveSubmissionReviewedTarget,
  resolveEnrollmentAccessTarget,
  resolveSessionReminderTarget,
  resolveSessionStaffReminderTarget,
  resolveThankYouTarget,
  resolveChungNhanTarget,
  resolveHocBuTarget,
  resolveEnrollmentWithdrawnTarget,
  isLinkReminderSkippable,
  resolveTargetUserIds,
  gopHoacTaoThongBaoBinhLuan,
} from "./notification-fanout.repository.js";

interface FanoutContent {
  title: string;
  body: string;
  dataJson?: unknown;
}

interface FanoutHandlerConfig {
  notificationType: string;
  /** `danhXung` của người nhận: câu mẫu xưng "anh"/"chị" theo đó, chưa chọn thì "anh/chị". */
  buildContent(payloadJson: unknown, danhXung: DanhXung, webBaseUrl?: string, userId?: number): FanoutContent;
}

// §0.6 — 4 event (3 gốc Phase 2 + `submission.created` thêm 2026-08-27, xem
// KNOWN_ISSUES.md; `order.paid` KHÔNG có handler ở đây, chưa có payload
// thật §0.3). Template tĩnh tiếng Việt — Forbidden #15: KHÔNG đưa nội dung
// chi tiết (nhận xét bài tập, câu trả lời...) vào title/body, chỉ trạng
// thái chung + id để client tự deep-link.
const FANOUT_HANDLERS: Record<string, FanoutHandlerConfig> = {
  "enrollment.created": {
    notificationType: "enrollment_access",
    buildContent: (_payloadJson, danhXung) => ({
      title: "Thông tin vào học",
      body: apDungXungHo("Thông tin vào học của anh/chị đã sẵn sàng.", danhXung),
    }),
  },
  // Thêm 2026-08-27 — báo mentor có bài nộp mới cần chấm. `resolveTargetUserIds`
  // trả về TOÀN BỘ mentor của cohort (không phải 1 người) — mỗi mentor nhận 1
  // notification riêng, đúng vòng lặp `for (const userId of userIds)` bên dưới.
  "enrollment.link_reminder_requested": {
    notificationType: "enrollment_link_reminder",
    buildContent: (_payloadJson, danhXung) => ({
      title: "Nhắc: nhắn Bé Thông để nhận lịch học",
      body: apDungXungHo("Anh/chị chưa nhắn Bé Thông trên Zalo. Mở email để xem hướng dẫn.", danhXung),
    }),
  },
  "session.reminder_due": {
    notificationType: "session_reminder",
    buildContent: (payloadJson, _danhXung) => {
      const payload = payloadJson as {
        session_number: number;
        session_date: string;
        is_rescheduled: boolean;
        session_id: string;
        join_url?: string | null;
        zoom_meeting_id?: string | null;
        zoom_passcode?: string | null;
      };
      return {
        title: sessionReminderSubject({ sessionNumber: payload.session_number, sessionDate: payload.session_date, isRescheduled: payload.is_rescheduled }),
        body: buildSessionReminderInAppBody({
          sessionNumber: payload.session_number,
          sessionDate: payload.session_date,
          joinUrl: payload.join_url,
          zoomMeetingId: payload.zoom_meeting_id,
          zoomPasscode: payload.zoom_passcode,
        }),
        dataJson: payload,
      };
    },
  },
  "session.staff_reminder_due": {
    notificationType: "session_staff_reminder",
    buildContent: (payloadJson, _danhXung, webBaseUrl) => {
      const content = buildSessionStaffReminderInApp(payloadJson as SessionStaffReminderData, webBaseUrl);
      return { ...content, dataJson: payloadJson };
    },
  },
  "cohort.thank_you_due": {
    notificationType: "cohort_thank_you",
    buildContent: (_payloadJson, danhXung) => ({
      title: apDungXungHo("Cảm ơn anh/chị đã học cùng Hưng Nghiệp Cùng AI", danhXung),
      body: "Email cảm ơn sau khoá đã sẵn sàng.",
    }),
  },
  "chung_nhan.issued": {
    notificationType: "chung_nhan_issued",
    buildContent: (payloadJson, danhXung) => {
      const payload = payloadJson as { chung_nhan_id: string; cohort_id: string; user_id: string };
      return {
        title: "Chứng nhận hoàn thành khoá học",
        body: apDungXungHo("Chứng nhận hoàn thành của anh/chị đã sẵn sàng — email kèm tệp PDF đã được gửi.", danhXung),
        dataJson: { chung_nhan_id: payload.chung_nhan_id, cohort_id: payload.cohort_id, user_id: payload.user_id },
      };
    },
  },
  "hoc_bu.scheduled": {
    notificationType: "hoc_bu_scheduled",
    buildContent: (payloadJson, danhXung) => {
      const payload = payloadJson as { hoc_bu_id: string; cohort_id: string; user_id: string };
      return {
        title: "Lịch học bù đã được xếp",
        body: apDungXungHo("Đội ngũ đã xếp lịch học bù cho anh/chị — mở email hoặc ứng dụng để xem giờ học.", danhXung),
        dataJson: { hoc_bu_id: payload.hoc_bu_id, cohort_id: payload.cohort_id, user_id: payload.user_id },
      };
    },
  },
  "hoc_bu.cancelled": {
    notificationType: "hoc_bu_cancelled",
    buildContent: (payloadJson, danhXung) => {
      const payload = payloadJson as { hoc_bu_id: string; cohort_id: string; user_id: string };
      return {
        title: "Lịch học bù đã được huỷ",
        body: apDungXungHo("Lịch học bù của anh/chị đã được huỷ. Đội ngũ sẽ báo lịch mới khi có.", danhXung),
        dataJson: { hoc_bu_id: payload.hoc_bu_id, cohort_id: payload.cohort_id, user_id: payload.user_id },
      };
    },
  },
  "enrollment.withdrawn": {
    notificationType: "enrollment_withdrawn",
    buildContent: (payloadJson, danhXung) => {
      const payload = payloadJson as { enrollment_id: string; cohort_id: string; user_id: string; cohort_code: string };
      return {
        title: "Đã rút khỏi lớp học",
        body: `${apDungXungHo("Anh/chị đã được rút khỏi lớp", danhXung)} ${payload.cohort_code}. Cần hỗ trợ, nhắn Bé Thông hoặc đội ngũ.`,
        dataJson: { enrollment_id: payload.enrollment_id, cohort_id: payload.cohort_id, user_id: payload.user_id },
      };
    },
  },
  // Mục Tài liệu (`.ai/DC-thu-vien-pr3-tuong-tac.md` N1, N5): CHỈ kênh web (không bao giờ email, xem `khongGuiEmail` bên dưới). Chữ của người
  // dùng (tiêu đề bài, lý do, tên) ghép SAU `apDungXungHo`, để "anh/chị" nằm trong tiêu đề không bị đổi thành danh xưng.
  "thu_vien.bai.duyet": {
    notificationType: "thu_vien_bai_duyet",
    buildContent: (payloadJson) => {
      const payload = payloadJson as { bai_id: string; slug: string; tieu_de: string; la_ban_sua?: boolean };
      return {
        title: payload.la_ban_sua === true ? "Bản sửa đã được duyệt" : "Bài đã được đăng",
        body: payload.la_ban_sua === true ? `Bản sửa của bài “${payload.tieu_de}” đã được duyệt.` : `Bài “${payload.tieu_de}” đã được đăng.`,
        dataJson: { bai_id: payload.bai_id, slug: payload.slug },
      };
    },
  },
  "thu_vien.bai.tu_choi": {
    notificationType: "thu_vien_bai_can_sua",
    buildContent: (payloadJson) => {
      const payload = payloadJson as { bai_id: string; slug: string; tieu_de: string; ly_do: string };
      return {
        title: "Bài cần sửa",
        body: `Bài “${payload.tieu_de}” cần sửa: ${payload.ly_do}`,
        dataJson: { bai_id: payload.bai_id, slug: payload.slug },
      };
    },
  },
  "thu_vien.bai.go": {
    notificationType: "thu_vien_bai_go",
    buildContent: (payloadJson) => {
      const payload = payloadJson as { bai_id: string; slug: string; tieu_de: string; ly_do: string };
      return {
        title: "Bài đã bị gỡ",
        body: `Bài “${payload.tieu_de}” đã bị gỡ: ${payload.ly_do}`,
        dataJson: { bai_id: payload.bai_id, slug: payload.slug },
      };
    },
  },
  "thu_vien.bai.moi": {
    notificationType: "thu_vien_bai_moi",
    buildContent: (payloadJson) => {
      const payload = payloadJson as { bai_id: string; slug: string; tieu_de: string; ten_tac_gia: string };
      return {
        title: "Bài mới trong Tài liệu",
        body: `${payload.ten_tac_gia} vừa đăng “${payload.tieu_de}”.`,
        dataJson: { bai_id: payload.bai_id, slug: payload.slug },
      };
    },
  },
  // Người viết bình luận gốc (`chu_binh_luan_goc_id`) nhận câu "trả lời bình luận của anh/chị"; tác giả bài nhận câu "bình luận ở bài".
  // Thông báo cùng bài gộp ở `gopHoacTaoThongBaoBinhLuan`; `so_binh_luan` và `bat_dau_luc` do hàm đó đặt.
  "thu_vien.binh_luan.moi": {
    notificationType: "thu_vien_binh_luan",
    buildContent: (payloadJson, danhXung, _webBaseUrl, userId) => {
      const payload = payloadJson as { bai_id: string; slug: string; tieu_de: string; ten_nguoi_viet: string; chu_binh_luan_goc_id: string | null };
      const traLoiChoToi = userId !== undefined && payload.chu_binh_luan_goc_id === String(userId);
      return {
        title: "Bình luận mới",
        body: traLoiChoToi
          ? `${payload.ten_nguoi_viet} ${apDungXungHo("trả lời bình luận của anh/chị ở bài", danhXung)} “${payload.tieu_de}”.`
          : `${payload.ten_nguoi_viet} bình luận ở bài “${payload.tieu_de}”.`,
        dataJson: { bai_id: payload.bai_id, slug: payload.slug },
      };
    },
  },
  "submission.created": {
    notificationType: "submission_created",
    buildContent: (payloadJson, _danhXung) => {
      const payload = payloadJson as { submission_id: string };
      return {
        title: "Có bài nộp mới cần chấm",
        body: "Một học viên vừa nộp bài — mở ứng dụng để xem và chấm bài.",
        dataJson: { submission_id: payload.submission_id },
      };
    },
  },
  // D14 (PLAN-web-hoc-vien-C.md task 5) — cohort_id/cohort_session_id được
  // `runNotificationFanoutHandler` gộp sẵn vào payload TRƯỚC khi gọi
  // buildContent (xem resolveSubmissionReviewedTarget), CHỈ khi tìm được
  // buổi khớp. Không tìm được (dữ liệu lệch) -> hai field vắng mặt -> dataJson
  // chỉ còn submission_id, KHÔNG làm hỏng fanout.
  "submission.reviewed": {
    notificationType: "submission_reviewed",
    buildContent: (payloadJson, danhXung) => {
      const payload = payloadJson as { submission_id: number; cohort_id?: number; cohort_session_id?: number };
      return {
        title: "Bài tập đã được chấm",
        body: apDungXungHo("Bài tập của anh/chị đã được chấm — mở ứng dụng để xem chi tiết.", danhXung),
        dataJson:
          payload.cohort_id !== undefined && payload.cohort_session_id !== undefined
            ? { submission_id: payload.submission_id, cohort_id: payload.cohort_id, cohort_session_id: payload.cohort_session_id }
            : { submission_id: payload.submission_id },
      };
    },
  },
  "escalation.answered": {
    notificationType: "escalation_answered",
    buildContent: (payloadJson, danhXung) => {
      const payload = payloadJson as { ticket_id: number };
      return {
        title: apDungXungHo("Câu hỏi của anh/chị đã được trả lời", danhXung),
        body: apDungXungHo("Mentor đã trả lời câu hỏi hỗ trợ của anh/chị — mở ứng dụng để xem chi tiết.", danhXung),
        dataJson: { ticket_id: payload.ticket_id },
      };
    },
  },
  "session.rescheduled": {
    notificationType: "session_rescheduled",
    buildContent: (payloadJson, danhXung) => {
      const payload = payloadJson as { cohort_session_id: number; cohort_id: number };
      return {
        title: "Buổi học đã đổi lịch",
        body: apDungXungHo("Một buổi học trong khoá của anh/chị vừa được dời lịch — mở ứng dụng để xem chi tiết.", danhXung),
        dataJson: { cohort_session_id: payload.cohort_session_id, cohort_id: payload.cohort_id },
      };
    },
  },
  // D16 (PLAN-web-hoc-vien-F-offline.md task 2) — phát khi staff sửa địa điểm
  // buổi (`PUT /v1/cohort-sessions/:id/location`, task 1). Payload shape khớp
  // đúng session.rescheduled ({cohort_id, cohort_session_id}) — resolveTargetUserIds
  // dùng LẠI case session.rescheduled (fall-through, notification-fanout.repository.ts).
  "session.location_changed": {
    notificationType: "session_location_changed",
    buildContent: (payloadJson, danhXung) => {
      const payload = payloadJson as { cohort_session_id: number; cohort_id: number };
      return {
        title: "Địa điểm buổi học đã thay đổi",
        body: apDungXungHo("Địa điểm của một buổi học trong khoá của anh/chị vừa được cập nhật — mở ứng dụng để xem chi tiết.", danhXung),
        dataJson: { cohort_session_id: payload.cohort_session_id, cohort_id: payload.cohort_id },
      };
    },
  },
  "escalation.assigned": {
    notificationType: "escalation_assigned",
    buildContent: (payloadJson, danhXung) => {
      const payload = payloadJson as { ticket_id: string | number };
      return {
        title: apDungXungHo("Anh/chị được giao một phiếu hỗ trợ", danhXung),
        body: apDungXungHo("Anh/chị vừa được phân công xử lý một phiếu hỗ trợ — mở ứng dụng để xem chi tiết.", danhXung),
        dataJson: { ticket_id: payload.ticket_id },
      };
    },
  },
  // DC-zalo-T1b Task 2 — thư an ninh bắt buộc, KHÔNG phải thông báo tuỳ chọn (§0.6-tương-đương
  // riêng cho email nằm ở `runNotificationFanoutHandler`, biến `forceEmail`). `zalo_display_name`
  // KHÔNG escape ở đây (mail template tự escape khi build HTML, `dataJson` là dữ liệu THÔ để cả
  // web lẫn email tự quyết định cách hiển thị).
  "zalo.link.created": {
    notificationType: "zalo_link_created",
    buildContent: (payloadJson, danhXung) => {
      const payload = payloadJson as { zalo_display_name: string; unlink_url: string; linked_at: string };
      return {
        title: "Tài khoản Zalo vừa được liên kết",
        body: `Tài khoản Zalo tên "${payload.zalo_display_name}" ${apDungXungHo("vừa liên kết với tài khoản của anh/chị. Không phải anh/chị? Mở email để huỷ liên kết.", danhXung)}`,
        dataJson: { zalo_display_name: payload.zalo_display_name, unlink_url: payload.unlink_url, linked_at: payload.linked_at },
      };
    },
  },
};

export async function runNotificationFanoutHandler(
  client: PoolClient,
  item: OutboxClaimedItem,
  env: Pick<Env, "NOTIFICATION_FANOUT_MIN_OCCURRED_AT" | "HNCA_WEB_BASE_URL">,
  logger: Logger,
): Promise<void> {
  // §0.4 (D3) — guard backlog lịch sử. Dedupe của handler này ĐÃ COMMIT-pending
  // trước khi hàm này được gọi (xem outbox.poller.ts) — event_id này KHÔNG
  // bao giờ được xét lại, NHƯNG không tạo notifications/deliveries nào.
  if (item.occurred_at < env.NOTIFICATION_FANOUT_MIN_OCCURRED_AT) {
    logger.info(
      { event_id: item.event_id, event_type: item.event_type, occurred_at: item.occurred_at },
      "notification_fanout: bỏ qua event cũ hơn NOTIFICATION_FANOUT_MIN_OCCURRED_AT (backlog cutover, §0.4)",
    );
    return;
  }

  const config = FANOUT_HANDLERS[item.event_type];
  if (!config) {
    // Không nên xảy ra — OUTBOX_HANDLER_REGISTRY (constants.ts) chỉ gán
    // NOTIFICATION_FANOUT cho các event_type có mặt ở FANOUT_HANDLERS.
    throw new Error(`notification_fanout: thiếu FANOUT_HANDLERS cho event_type=${item.event_type}`);
  }

  let userIds = await resolveTargetUserIds(client, item.event_type, item.payload_json);

  // D14 — tính MỘT LẦN trước vòng lặp user (không phụ thuộc người nhận, tránh
  // N query trùng lặp khi fan-out nhiều user). `resolveSubmissionReviewedTarget`
  // trả `null` khi dữ liệu lệch (không tìm được buổi khớp) — payloadForContent
  // giữ nguyên payload gốc, buildContent tự bỏ hai id khi vắng mặt.
  let payloadForContent: unknown = item.payload_json;
  let enrollmentEmailDedupeKey: string | undefined;
  if (item.event_type === "enrollment.created") {
    const { enrollment_id, reopened, activated_at } = item.payload_json as {
      enrollment_id: string;
      reopened?: boolean;
      activated_at?: string;
    };
    const target = await resolveEnrollmentAccessTarget(client, enrollment_id);
    if (target === null) return;
    userIds = [target.userId];
    payloadForContent = target;
    // Ghi danh MỞ LẠI giữ nguyên id nên khoá `enrollment:<id>:email` đã dùng ở lần vào học trước;
    // thêm mốc kích hoạt để lần mở lại này vẫn có một email vào học riêng. Event cũ (không có
    // `reopened`) giữ khoá cũ.
    enrollmentEmailDedupeKey =
      reopened === true
        ? `enrollment:${target.enrollmentId}:email:reopened:${activated_at ?? item.event_id}`
        : `enrollment:${target.enrollmentId}:email`;
  }
  if (item.event_type === "enrollment.link_reminder_requested") {
    // Mỗi học viên tối đa một email nhắc mỗi ngày giờ VN: dedupe key theo `reminder_date` của lượt
    // bấm (unique `notification_deliveries.dedupe_key`). Học viên đã nhắn Bé Thông sau lúc bấm, đã
    // rời lớp, hoặc đã có email nhắc hôm đó ⇒ không tạo gì.
    const { enrollment_id, reminder_date } = item.payload_json as { enrollment_id: string; reminder_date: string };
    const target = await resolveEnrollmentAccessTarget(client, enrollment_id);
    if (target === null) return;
    enrollmentEmailDedupeKey = `enrollment:${target.enrollmentId}:link-reminder:${reminder_date}`;
    if (await isLinkReminderSkippable(client, target.userId, enrollmentEmailDedupeKey)) return;
    userIds = [target.userId];
    payloadForContent = target;
  }
  let sessionReminderDedupeKey: string | undefined;
  if (item.event_type === "session.reminder_due") {
    const payload = item.payload_json as {
      enrollment_id: string;
      user_id: string;
      session_id: string;
      session_date: string;
      reminder_dedupe_key: string;
      hoc_bu_id?: string | null;
    };
    const target = await resolveSessionReminderTarget(client, {
      enrollmentId: payload.enrollment_id,
      userId: payload.user_id,
      sessionId: payload.session_id,
      sessionDate: payload.session_date,
      hocBuId: payload.hoc_bu_id,
    });
    if (target === null) return;
    userIds = [target.userId];
    payloadForContent = payload;
    sessionReminderDedupeKey = payload.reminder_dedupe_key;
  }
  if (item.event_type === "session.staff_reminder_due") {
    const payload = item.payload_json as { user_id: string; session_id: string; session_date: string; reminder_dedupe_key: string };
    const target = await resolveSessionStaffReminderTarget(client, {
      userId: payload.user_id,
      sessionId: payload.session_id,
      sessionDate: payload.session_date,
    });
    if (target === null) return;
    userIds = [target.userId];
    payloadForContent = payload;
    sessionReminderDedupeKey = payload.reminder_dedupe_key;
  }
  let thankYouDedupeKey: string | undefined;
  if (item.event_type === "cohort.thank_you_due") {
    const payload = item.payload_json as {
      cohort_id: string;
      enrollment_id: string;
      user_id: string;
      thank_you_dedupe_key: string;
    };
    const target = await resolveThankYouTarget(client, {
      cohortId: payload.cohort_id,
      enrollmentId: payload.enrollment_id,
      userId: payload.user_id,
    });
    if (target === null) return;
    userIds = [target.userId];
    payloadForContent = payload;
    thankYouDedupeKey = payload.thank_you_dedupe_key;
  }
  let chungNhanDedupeKey: string | undefined;
  if (item.event_type === "chung_nhan.issued") {
    const payload = item.payload_json as { chung_nhan_id: string; cohort_id: string; user_id: string };
    const target = await resolveChungNhanTarget(client, { chungNhanId: payload.chung_nhan_id, userId: payload.user_id });
    if (target === null) return;
    userIds = [target.userId];
    payloadForContent = payload;
    chungNhanDedupeKey = `chung_nhan:${payload.chung_nhan_id}`;
  }
  let hocBuDedupeKey: string | undefined;
  if (item.event_type === "hoc_bu.scheduled" || item.event_type === "hoc_bu.cancelled") {
    const payload = item.payload_json as { hoc_bu_id: string; cohort_id: string; user_id: string };
    const scheduled = item.event_type === "hoc_bu.scheduled";
    const target = await resolveHocBuTarget(client, { hocBuId: payload.hoc_bu_id, userId: payload.user_id, trangThai: scheduled ? "da_xep" : "da_huy" });
    if (target === null) return;
    userIds = [target.userId];
    payloadForContent = payload;
    hocBuDedupeKey = `hoc_bu:${payload.hoc_bu_id}:${scheduled ? "scheduled" : "cancelled"}`;
  }
  let enrollmentWithdrawnDedupeKey: string | undefined;
  if (item.event_type === "enrollment.withdrawn") {
    // Ghi danh có thể rút → mở lại → rút lần nữa với cùng id: khoá theo event để mỗi lần rút có một email riêng.
    const payload = item.payload_json as { enrollment_id: string; cohort_id: string; user_id: string };
    const target = await resolveEnrollmentWithdrawnTarget(client, { enrollmentId: payload.enrollment_id, userId: payload.user_id, cohortId: payload.cohort_id });
    if (target === null) return;
    userIds = [target.userId];
    payloadForContent = { ...payload, cohort_code: target.cohortCode };
    enrollmentWithdrawnDedupeKey = `enrollment:${payload.enrollment_id}:email:withdrawn:${item.event_id}`;
  }
  if (item.event_type === "submission.reviewed" && userIds.length > 0) {
    const payload = item.payload_json as { submission_id: number };
    const target = await resolveSubmissionReviewedTarget(client, payload.submission_id);
    payloadForContent = target ? { ...payload, cohort_id: target.cohortId, cohort_session_id: target.cohortSessionId } : payload;
  }

  // §0.6 — cache theo TIMEZONE (không phải theo user): session.rescheduled có
  // thể fan-out nhiều user, nhưng HNCA hiện tại mọi user cùng default
  // 'Asia/Ho_Chi_Minh' nên cache thực tế thường chỉ có 1 entry — viết tổng
  // quát đúng ngay từ đầu cho trường hợp khác timezone trong tương lai.
  const localTimeCache = new Map<string, string>();

  // DC-zalo-T1b Task 2 — email báo chính chủ là thư AN NINH, không phải thông báo tuỳ chọn: BẮT
  // BUỘC có delivery `email` bất kể `notification_preferences.email_enabled` (mặc định FALSE,
  // `packages/core/src/notification-policy.ts`). `wantsEmail` (không phải nhánh `if` lồng thêm)
  // để cổng ngoài `pref.web_enabled || wantsEmail` KHÔNG bỏ sót ca cả hai cờ preference đều FALSE.
  const forceEmail = item.event_type === "zalo.link.created" || item.event_type === "enrollment.created" || item.event_type === "enrollment.link_reminder_requested" || item.event_type === "session.reminder_due" || item.event_type === "session.staff_reminder_due" || item.event_type === "cohort.thank_you_due" || item.event_type === "chung_nhan.issued" || item.event_type === "hoc_bu.scheduled" || item.event_type === "hoc_bu.cancelled" || item.event_type === "enrollment.withdrawn";

  // Thông báo Tài liệu chỉ đi kênh web trong app (`.ai/DC-thu-vien-pr3-tuong-tac.md` N4), kể cả khi người nhận bật `email_enabled`.
  const khongGuiEmail = item.event_type.startsWith("thu_vien.");

  const danhXungTheoUser = userIds.length > 0 ? await fetchDanhXung(client, userIds) : new Map<number, "anh" | "chi" | null>();
  for (const userId of userIds) {
    const pref = (await fetchPreferences(client, userId, config.notificationType)) ?? DEFAULT_NOTIFICATION_PREFERENCE;
    const danhXung = danhXungTheoUser.get(Number(userId)) ?? null;
    const content = config.buildContent(payloadForContent, danhXung, env.HNCA_WEB_BASE_URL, userId);
    const dataJson =
      enrollmentEmailDedupeKey !== undefined || sessionReminderDedupeKey !== undefined || thankYouDedupeKey !== undefined
        ? payloadForContent
        : item.event_type === "zalo.link.created"
          ? { ...(content.dataJson as Record<string, unknown>), danh_xung: danhXung }
          : content.dataJson;
    const { title, body } = content;
    const wantsEmail = (pref.email_enabled || forceEmail) && !khongGuiEmail;

    // §0.8 — sổ cái LUÔN tạo, ĐỘC LẬP với web_enabled.
    let notificationId: number;
    if (item.event_type === "thu_vien.binh_luan.moi") {
      const payload = payloadForContent as { bai_id: string; tieu_de: string };
      const ketQua = await gopHoacTaoThongBaoBinhLuan(client, {
        userId,
        sourceEventId: item.event_id,
        baiId: payload.bai_id,
        tieuDe: payload.tieu_de,
        title,
        body,
        dataJson: (dataJson ?? {}) as Record<string, unknown>,
      });
      // Đã gộp vào thông báo có sẵn (đã có delivery web của nó) ⇒ không tạo delivery thứ hai.
      if (ketQua.gop) continue;
      notificationId = ketQua.id;
    } else {
      notificationId = await insertNotification(client, {
        userId,
        sourceEventId: item.event_id,
        type: config.notificationType,
        title,
        body,
        dataJson,
      });
    }

    if (pref.web_enabled || wantsEmail) {
      if (!localTimeCache.has(pref.timezone)) {
        localTimeCache.set(pref.timezone, await fetchLocalTime(client, pref.timezone));
      }
      const nowInTz = localTimeCache.get(pref.timezone)!;
      const inQuietHours = isInQuietHours(pref, nowInTz) && !isUrgentNotificationType(config.notificationType);
      const nextRetryAt = inQuietHours ? await computeNextQuietHoursEnd(client, pref.timezone, pref.quiet_hours_end) : undefined;

      if (pref.web_enabled) {
        await insertDelivery(client, { notificationId, channel: "web", dedupeTarget: String(userId), nextRetryAt });
      }
      if (wantsEmail) {
        await insertDelivery(client, {
          notificationId,
          channel: "email",
          dedupeTarget: String(userId),
          dedupeKey: enrollmentEmailDedupeKey ?? sessionReminderDedupeKey ?? thankYouDedupeKey ?? chungNhanDedupeKey ?? hocBuDedupeKey ?? enrollmentWithdrawnDedupeKey,
          nextRetryAt,
        });
      }
    }
  }
}
