import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEnrollmentAccessEmail, buildNotificationEmail, buildZaloLinkEmail } from "../mail/notification-template.js";
import type { EmailDeliveryClaimedItem } from "./email-delivery.types.js";
import { classifyError } from "../../runtime/retry.js";
import { MailSendError, type MailSendErrorKind } from "../mail/mail-sender.js";
import { renderEmailMessage } from "./email-delivery.poller.js";

const deps = { webBaseUrl: "https://app.hungnghiepcungai.test", zaloBotChatUrl: "https://zalo.me/1000000000000000000", logger: { warn: () => undefined } } as never;
const base: EmailDeliveryClaimedItem = { id: 1, notification_id: 2, attempts: 0, max_attempts: 5, recipient: "hocvien@example.test", title: "Thông báo", body: "Nội dung", notification_type: "other", notification_data_json: {}, notification_created_at: new Date("2026-10-08T00:00:00Z"), correlation_id: null };

test("email poller keeps every existing template branch byte-for-byte unchanged", () => {
  const generic = renderEmailMessage(base, deps);
  assert.deepEqual(generic, buildNotificationEmail({ title: base.title, body: base.body, webBaseUrl: "https://app.hungnghiepcungai.test" }));
  const enrollmentData = { cohortTitle: "CB-K02", registeredEmail: "hocvien@example.test", sessions: [], zaloGroupInviteUrl: "https://zalo.me/g/a" };
  const enrollment = { ...base, notification_type: "enrollment_access", notification_data_json: enrollmentData };
  assert.deepEqual(renderEmailMessage(enrollment, deps), buildEnrollmentAccessEmail({ ...enrollmentData, variant: "access", webBaseUrl: "https://app.hungnghiepcungai.test", zaloBotChatUrl: "https://zalo.me/1000000000000000000" }));
  assert.match(renderEmailMessage(enrollment, { ...(deps as object), supportPhone: "0900000000" } as never).text, /Zalo 0900000000\./);
  const linkReminder = { ...base, notification_type: "enrollment_link_reminder", notification_data_json: enrollmentData };
  assert.deepEqual(renderEmailMessage(linkReminder, deps), buildEnrollmentAccessEmail({ ...enrollmentData, variant: "link_reminder", webBaseUrl: "https://app.hungnghiepcungai.test", zaloBotChatUrl: "https://zalo.me/1000000000000000000" }));
  const zalo = { ...base, notification_type: "zalo_link_created", notification_data_json: { zalo_display_name: "Lan", unlink_url: "https://app.hungnghiepcungai.test/unlink", linked_at: "2026-10-08T00:00:00.000Z", danh_xung: "chi" } };
  assert.deepEqual(renderEmailMessage(zalo, deps), buildZaloLinkEmail({ zaloDisplayName: "Lan", unlinkUrl: "https://app.hungnghiepcungai.test/unlink", linkedAt: new Date("2026-10-08T00:00:00.000Z"), danhXung: "chi", webBaseUrl: "https://app.hungnghiepcungai.test" }));
});

test("runtime phân loại từng MailSendErrorKind: thiếu cấu hình, quota, tạm thời thử lại; từ chối và xác thực dừng ngay", () => {
  const expected: Record<MailSendErrorKind, "retryable" | "terminal"> = {
    config_missing: "retryable",
    quota: "retryable",
    transient: "retryable",
    rejected: "terminal",
    auth: "terminal",
  };
  for (const [kind, errorClass] of Object.entries(expected) as Array<[MailSendErrorKind, "retryable" | "terminal"]>) {
    assert.equal(classifyError(new MailSendError(kind)), errorClass, kind);
  }
});

test("thư cần webBaseUrl mà thiếu thì renderEmailMessage ném config_missing", () => {
  const reminder = { ...base, notification_type: "session_reminder" };
  assert.throws(
    () => renderEmailMessage(reminder, { webBaseUrl: undefined, zaloBotChatUrl: "https://zalo.me/1000000000000000000", logger: { warn: () => undefined } } as never),
    (error: unknown) => error instanceof MailSendError && error.kind === "config_missing",
  );
});
