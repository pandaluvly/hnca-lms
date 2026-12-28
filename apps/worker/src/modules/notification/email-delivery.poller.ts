import type { Pool } from "pg";
import type { Logger } from "pino";
import { surveyFormForCourseSlug } from "@hnca/shared";
import { POLLER_DEFAULTS, RETRY_MATRIX } from "../../config/constants.js";
import { emitOutboxEvent } from "../../db/outbox-writer.js";
import type { ExternalEffectPollerConfig } from "../../runtime/poller.js";
import { jobsClaimedTotal, jobsCompletedTotal, jobsDeadLetterTotal, jobsFailedTotal } from "../../shared/metrics.js";
import { MailSendError, type MailMessage, type MailSendErrorKind, type MailSender } from "../mail/mail-sender.js";
import { buildEnrollmentAccessEmail, buildNotificationEmail, buildSessionReminderEmail, buildSessionStaffReminderEmail, buildThankYouEmail, buildZaloLinkEmail, buildChungNhanEmail, buildHocBuScheduledEmail, buildHocBuCancelledEmail, type SessionStaffReminderData } from "../mail/notification-template.js";
import * as repository from "./email-delivery.repository.js";
import type { EmailDeliveryClaimedItem } from "./email-delivery.types.js";

const POLLER_LABEL = "email_delivery";

export interface EmailDeliveryPollerDeps {
  pool: Pool;
  sender: MailSender;
  logger: Logger;
  setPollerHealthy: (ok: boolean) => void;
  webBaseUrl?: string;
  zaloBotChatUrl: string;
  zaloBotQrUrl?: string;
  supportPhone?: string;
}

export function renderEmailMessage(item: EmailDeliveryClaimedItem, deps: Pick<EmailDeliveryPollerDeps, "webBaseUrl" | "zaloBotChatUrl" | "zaloBotQrUrl" | "supportPhone" | "logger">) {
  if (item.notification_type === "session_staff_reminder") {
    if (deps.webBaseUrl === undefined) throw new MailSendError("config_missing");
    return buildSessionStaffReminderEmail(item.notification_data_json as SessionStaffReminderData, deps.webBaseUrl);
  }
  if (item.notification_type === "session_reminder") {
    if (deps.webBaseUrl === undefined) throw new MailSendError("config_missing");
    const data = item.notification_data_json as {
      session_id: string;
      cohort_id?: string | null;
      session_date: string;
      duration_minutes: number;
      lesson_title: string;
      session_number: number;
      total_sessions: number;
      cohort_title: string;
      registered_email: string;
      ho_ten: string;
      danh_xung: "anh" | "chi" | null;
      zalo_group_invite_url: string | null;
      is_rescheduled: boolean;
      hoc_bu_id?: string | null;
      cohort_goc_id?: string | null;
      join_url?: string | null;
      zoom_meeting_id?: string | null;
      zoom_passcode?: string | null;
    };
    return buildSessionReminderEmail({
      sessionId: data.session_id,
      cohortId: data.cohort_id ?? undefined,
      sessionDate: data.session_date,
      durationMinutes: data.duration_minutes,
      lessonTitle: data.lesson_title,
      sessionNumber: data.session_number,
      totalSessions: data.total_sessions,
      cohortTitle: data.cohort_title,
      registeredEmail: data.registered_email,
      hoTen: data.ho_ten,
      danhXung: data.danh_xung,
      zaloGroupInviteUrl: data.zalo_group_invite_url,
      isRescheduled: data.is_rescheduled,
      hocBu: data.hoc_bu_id != null && data.cohort_goc_id != null ? { cohortGocId: data.cohort_goc_id } : undefined,
      joinUrl: data.join_url ?? null,
      zoomMeetingId: data.zoom_meeting_id ?? null,
      zoomPasscode: data.zoom_passcode ?? null,
      webBaseUrl: deps.webBaseUrl,
    });
  }
  if (item.notification_type === "enrollment_access" || item.notification_type === "enrollment_link_reminder") {
    const data = item.notification_data_json as { cohortTitle: string; courseTitle?: string; hoTen?: string; danhXung?: "anh" | "chi" | null; registeredEmail: string; sessions: Array<{ title: string; start_time: string }>; zaloGroupInviteUrl: string | null };
    if (data.zaloGroupInviteUrl === null) {
      deps.logger.warn({ delivery_id: item.id, notification_id: item.notification_id, reason: "missing_zalo_group" }, "thư vào học thiếu link nhóm Zalo lớp");
    }
    return buildEnrollmentAccessEmail({
      ...data,
      variant: item.notification_type === "enrollment_link_reminder" ? "link_reminder" : "access",
      webBaseUrl: deps.webBaseUrl,
      zaloBotChatUrl: deps.zaloBotChatUrl,
      zaloBotQrUrl: deps.zaloBotQrUrl,
      supportPhone: deps.supportPhone,
    });
  }
  if (item.notification_type === "zalo_link_created") {
    return buildZaloLinkEmail({
      zaloDisplayName: (item.notification_data_json as { zalo_display_name: string }).zalo_display_name,
      unlinkUrl: (item.notification_data_json as { unlink_url: string }).unlink_url,
      linkedAt: new Date((item.notification_data_json as { linked_at: string }).linked_at),
      danhXung: (item.notification_data_json as { danh_xung?: "anh" | "chi" | null }).danh_xung,
      webBaseUrl: deps.webBaseUrl,
    });
  }
  return buildNotificationEmail({ title: item.title, body: item.body, webBaseUrl: deps.webBaseUrl });
}

export async function renderThankYouEmail(item: EmailDeliveryClaimedItem, deps: Pick<EmailDeliveryPollerDeps, "pool" | "webBaseUrl">) {
  if (deps.webBaseUrl === undefined) throw new MailSendError("config_missing");
  const data = item.notification_data_json as { cohort_id: string; user_id: string };
  const context = await repository.findThankYouDeliveryContext(deps.pool, { cohortId: data.cohort_id, userId: data.user_id });
  if (context === null) throw new MailSendError("rejected");
  const course = await deps.pool.query<{ slug: string }>(
    "SELECT course.slug FROM lop_hoc.cohorts cohort JOIN lop_hoc.courses course ON course.id = cohort.course_id WHERE cohort.id = $1",
    [data.cohort_id],
  );
  if (!course.rows[0]) throw new MailSendError("rejected");
  return buildThankYouEmail({ ...context, surveyAvailable: surveyFormForCourseSlug(course.rows[0].slug) !== null, webBaseUrl: deps.webBaseUrl });
}

/** Thư chứng nhận kèm PDF đã lưu; không có chứng nhận hiệu lực thì từ chối, thư không đi. */
export async function renderChungNhanEmail(item: EmailDeliveryClaimedItem, deps: Pick<EmailDeliveryPollerDeps, "pool" | "webBaseUrl">): Promise<Omit<MailMessage, "to">> {
  if (deps.webBaseUrl === undefined) throw new MailSendError("config_missing");
  const data = item.notification_data_json as { chung_nhan_id: string; user_id: string };
  const context = await repository.findChungNhanDeliveryContext(deps.pool, { chungNhanId: data.chung_nhan_id, userId: data.user_id });
  if (context === null) throw new MailSendError("rejected");
  return {
    ...buildChungNhanEmail({
      hoTen: context.hoTen,
      danhXung: context.danhXung,
      tenKhoa: context.tenKhoa,
      tenLop: context.tenLop,
      soBuoi: context.soBuoi,
      ngayBatDau: context.ngayBatDau,
      ngayKetThuc: context.ngayKetThuc,
      ma: context.ma,
      webBaseUrl: deps.webBaseUrl,
    }),
    attachments: [{ name: `chung-nhan-${context.ma}.pdf`, contentBase64: context.pdf.toString("base64") }],
  };
}

/** Thư xếp / huỷ học bù; dòng học bù không còn ở trạng thái tương ứng thì từ chối, thư không đi. */
export async function renderHocBuEmail(item: EmailDeliveryClaimedItem, deps: Pick<EmailDeliveryPollerDeps, "pool" | "webBaseUrl">): Promise<Omit<MailMessage, "to">> {
  if (deps.webBaseUrl === undefined) throw new MailSendError("config_missing");
  const data = item.notification_data_json as { hoc_bu_id: string; user_id: string };
  const scheduled = item.notification_type === "hoc_bu_scheduled";
  const context = await repository.findHocBuDeliveryContext(deps.pool, { hocBuId: data.hoc_bu_id, userId: data.user_id, trangThai: scheduled ? "da_xep" : "da_huy" });
  if (context === null) throw new MailSendError("rejected");
  const input = { ...context, webBaseUrl: deps.webBaseUrl };
  return scheduled ? buildHocBuScheduledEmail(input) : buildHocBuCancelledEmail(input);
}

export function createEmailDeliveryPollerConfig(deps: EmailDeliveryPollerDeps): ExternalEffectPollerConfig<EmailDeliveryClaimedItem> {
  const failureCodes = new Map<number, MailSendErrorKind>();

  return {
    hasExternalEffect: true,
    consumerName: POLLER_LABEL,
    pollIntervalMs: POLLER_DEFAULTS.notification_delivery.pollIntervalMs,
    batchSize: POLLER_DEFAULTS.notification_delivery.batchSize,
    leaseTtlSec: POLLER_DEFAULTS.notification_delivery.leaseTtlSec,
    retryPolicyFor(item) {
      return { ...RETRY_MATRIX.notification_delivery, maxAttempts: item.max_attempts };
    },
    async claim(client, batchSize, leaseToken, leaseTtlSec) {
      const items = await repository.claim(client, batchSize, leaseToken, leaseTtlSec);
      jobsClaimedTotal.inc({ poller: POLLER_LABEL }, items.length);
      return items;
    },
    async performExternalEffect(item) {
      try {
        if (item.recipient === null) throw new MailSendError("rejected");
        if (item.notification_type === "session_reminder") {
          const data = item.notification_data_json as { session_id: string; session_date: string; user_id: string; hoc_bu_id?: string | null };
          if (!await repository.isSessionReminderDeliverable(deps.pool, { sessionId: data.session_id, sessionDate: data.session_date, userId: data.user_id, hocBuId: data.hoc_bu_id })) {
            throw new MailSendError("rejected");
          }
        }
        if (item.notification_type === "session_staff_reminder") {
          const data = item.notification_data_json as { session_id: string; session_date: string; user_id: string };
          if (!await repository.isSessionStaffReminderDeliverable(deps.pool, { sessionId: data.session_id, sessionDate: data.session_date, userId: data.user_id })) {
            throw new MailSendError("rejected");
          }
        }
        if (item.notification_type === "enrollment_withdrawn") {
          const data = item.notification_data_json as { enrollment_id: string; user_id: string };
          if (!await repository.isEnrollmentWithdrawnDeliverable(deps.pool, { enrollmentId: data.enrollment_id, userId: data.user_id })) {
            throw new MailSendError("rejected");
          }
        }
        // Mẫu thư RIÊNG cho `zalo_link_created` (nút hủy), mọi loại khác dùng mẫu chung. `linked_at`
        // đọc từ `data_json` (giờ ghép THẬT, mang theo suốt payload outbox -> notification) —
        // KHÔNG dùng `notification_created_at` (giờ fanout ghi sổ, trễ hơn giờ ghép thật khi có
        // backlog outbox/worker).
        const message = item.notification_type === "cohort_thank_you"
          ? await renderThankYouEmail(item, deps)
          : item.notification_type === "chung_nhan_issued"
            ? await renderChungNhanEmail(item, deps)
            : item.notification_type === "hoc_bu_scheduled" || item.notification_type === "hoc_bu_cancelled"
              ? await renderHocBuEmail(item, deps)
              : renderEmailMessage(item, deps);
        await deps.sender.send({ to: item.recipient, ...message });
      } catch (error) {
        const mailError = error instanceof MailSendError ? error : new MailSendError("transient");
        failureCodes.set(item.id, mailError.kind);
        throw mailError;
      }
    },
    async recordEffectResult(item, tx, leaseToken, result) {
      const errorCode = failureCodes.get(item.id);
      failureCodes.delete(item.id);
      const rowCount = result.ok
        ? await repository.settleSuccess(item, tx, leaseToken)
        : await repository.settleFailure(item, tx, leaseToken, result.outcome, errorCode ?? "transient");
      if (rowCount === 0) {
        deps.logger.warn({ delivery_id: item.id, notification_id: item.notification_id, error_code: errorCode }, "gửi thư: mất fence khi ghi kết quả");
        return;
      }
      if (result.ok) {
        await emitOutboxEvent(tx, {
          eventType: "notification.delivered",
          aggregateType: "notification",
          aggregateId: item.notification_id,
          payload: { notification_id: item.notification_id, channel: "email" },
        });
        jobsCompletedTotal.inc({ poller: POLLER_LABEL, consumer: POLLER_LABEL });
        return;
      }
      deps.logger.warn(
        {
          delivery_id: item.id,
          notification_id: item.notification_id,
          notification_type: item.notification_type,
          error_code: errorCode ?? "transient",
          dead_letter: result.outcome.deadLetter,
        },
        "email_delivery gửi thất bại",
      );
      jobsFailedTotal.inc({ poller: POLLER_LABEL, consumer: POLLER_LABEL, error_class: result.outcome.deadLetter ? "dead_letter" : "retry_scheduled" });
      if (result.outcome.deadLetter) {
        jobsDeadLetterTotal.inc({ poller: POLLER_LABEL, consumer: POLLER_LABEL });
        await emitOutboxEvent(tx, {
          eventType: "notification.failed",
          aggregateType: "notification",
          aggregateId: item.notification_id,
          payload: { notification_id: item.notification_id, channel: "email" },
        });
      }
    },
    releaseLease: repository.releaseLease,
    onLoopError(error) {
      deps.logger.error({ error }, "gửi thư: poller loop dừng do lỗi hạ tầng");
      deps.setPollerHealthy(false);
    },
  };
}
