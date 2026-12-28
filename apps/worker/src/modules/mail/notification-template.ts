import { LINK_CHINH_SACH_GHI_HINH, sessionStaffReminderParagraphs, sessionStaffReminderSubject, type SessionStaffRole } from "@hnca/shared";
import type { MailMessage } from "./mail-sender.js";
import { apDungXungHo, xungHo, type DanhXung } from "./xung-ho.js";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function brandLogo(webBaseUrl: string | undefined): string {
  if (webBaseUrl === undefined) return "";
  try {
    const src = new URL("/brand/email-logo.png", webBaseUrl).toString();
    return `<img src="${escapeHtml(src)}" width="160" alt="Hưng Nghiệp Cùng AI">`;
  } catch {
    return "";
  }
}

export function buildNotificationEmail(input: { title: string; body: string; webBaseUrl?: string }): Pick<MailMessage, "subject" | "html" | "text"> {
  return {
    subject: input.title,
    html: `${brandLogo(input.webBaseUrl)}<h1>${escapeHtml(input.title)}</h1><p>${escapeHtml(input.body).replace(/\n/g, "<br>")}</p>`,
    text: `${input.title}\n\n${input.body}`,
  };
}

export interface SessionReminderEmailInput {
  sessionId: string;
  /** Lớp chứa buổi (đích của link với học viên của chính lớp). Vắng ⇒ link ngắn `/buoi/<mã buổi>`, trang web tự tìm lớp. */
  cohortId?: string;
  sessionDate: string;
  durationMinutes: number;
  lessonTitle: string;
  sessionNumber: number;
  totalSessions: number;
  cohortTitle: string;
  registeredEmail: string;
  hoTen: string;
  danhXung: DanhXung;
  zaloGroupInviteUrl: string | null;
  isRescheduled: boolean;
  /** Có mặt khi người nhận học bù buổi này từ lớp gốc `cohortGocId`: thêm dòng "Buổi học bù" và link buổi qua lớp gốc. */
  hocBu?: { cohortGocId: string };
  /** Link vào lớp riêng của người nhận (không chia sẻ); `null` ⇒ thư chỉ có link trang buổi học. Chỉ nhận `https:`. */
  joinUrl?: string | null;
  /** Meeting ID Zoom và passcode dự phòng khi link không mở được; vắng ID ⇒ không có dòng dự phòng, vắng passcode ⇒ chỉ in ID. */
  zoomMeetingId?: string | null;
  zoomPasscode?: string | null;
  webBaseUrl: string;
}

/** Meeting ID dạng Zoom hiển thị: 11 số ⇒ 3-4-4, 10 số ⇒ 3-3-4, 9 số ⇒ 3-3-3; giá trị khác giữ nguyên. */
export function formatZoomMeetingId(value: string): string {
  const trimmed = value.trim();
  const digits = trimmed.replace(/[\s-]/g, "");
  if (!/^\d+$/.test(digits)) return trimmed;
  const groups: Record<number, number[]> = { 11: [3, 4, 4], 10: [3, 3, 4], 9: [3, 3, 3] };
  const sizes = groups[digits.length];
  if (sizes === undefined) return digits;
  const parts: string[] = [];
  let at = 0;
  for (const size of sizes) {
    parts.push(digits.slice(at, at + size));
    at += size;
  }
  return parts.join(" ");
}

/** Trả URL đã chuẩn hoá nếu là `https:`; mọi giá trị khác (rỗng, sai cú pháp, scheme khác) ⇒ `null`. */
function httpsUrlOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function sessionTime(date: Date): string {
  return new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

/** Dòng đường vào dự phòng: vắng Meeting ID ⇒ `null` (kể cả khi có passcode); vắng passcode ⇒ chỉ in ID. */
function zoomFallbackLine(meetingId: string | null | undefined, passcode: string | null | undefined): string | null {
  if (meetingId === null || meetingId === undefined || meetingId.trim() === "") return null;
  const passcodeText = passcode === null || passcode === undefined || passcode.trim() === "" ? null : passcode.trim();
  return `Nếu link không mở được: mở app Zoom → Join → nhập Meeting ID: ${formatZoomMeetingId(meetingId)}${passcodeText === null ? "" : ` · Passcode: ${passcodeText}`}`;
}

export interface SessionReminderInAppInput {
  sessionNumber: number;
  sessionDate: string;
  joinUrl?: string | null;
  zoomMeetingId?: string | null;
  zoomPasscode?: string | null;
}

/**
 * Nội dung thông báo trong app của nhắc học: câu giờ học, rồi (khi có) link riêng của người nhận và dòng dự phòng
 * Meeting ID/Passcode, cùng quy tắc với thư. Link chỉ nhận `https:`.
 */
export function buildSessionReminderInAppBody(input: SessionReminderInAppInput): string {
  const parts = [`Buổi ${input.sessionNumber} bắt đầu lúc ${sessionTime(new Date(input.sessionDate))} hôm nay.`];
  const joinUrl = httpsUrlOrNull(input.joinUrl);
  if (joinUrl !== null) parts.push(`Link Zoom riêng của anh/chị: ${joinUrl} (vui lòng không chia sẻ).`);
  const fallback = zoomFallbackLine(input.zoomMeetingId, input.zoomPasscode);
  if (fallback !== null) parts.push(`${fallback}`);
  return parts.join(" ");
}

export function sessionReminderSubject(input: Pick<SessionReminderEmailInput, "sessionNumber" | "sessionDate" | "isRescheduled">): string {
  const prefix = input.isRescheduled ? "Đổi giờ: " : "Nhắc lịch: ";
  return `${prefix}Buổi ${input.sessionNumber} bắt đầu lúc ${sessionTime(new Date(input.sessionDate))} hôm nay`;
}

export function buildSessionReminderEmail(input: SessionReminderEmailInput): Pick<MailMessage, "subject" | "html" | "text"> {
  const xung = xungHo(input.danhXung);
  const tenGoi = input.hoTen.trim().split(/\s+/).at(-1) ?? "";
  const greeting = tenGoi === "" ? `Chào ${xung},` : `Chào ${xung} ${tenGoi},`;
  const startsAt = new Date(input.sessionDate);
  const startTime = sessionTime(startsAt);
  const endTime = sessionTime(new Date(startsAt.getTime() + input.durationMinutes * 60_000));
  const linkCohortId = input.hocBu === undefined ? input.cohortId : input.hocBu.cohortGocId;
  const sessionPath = linkCohortId === undefined ? `/buoi/${input.sessionId}` : `/lop-cua-toi/${linkCohortId}/buoi/${input.sessionId}`;
  const sessionUrl = new URL(sessionPath, input.webBaseUrl).toString();
  const heading = input.hocBu === undefined ? "" : "Buổi học bù\n\n";
  const change = `${heading}${input.isRescheduled ? "Lưu ý: buổi học đã đổi giờ.\n\n" : ""}`;
  const joinUrl = httpsUrlOrNull(input.joinUrl);
  const fallbackText = zoomFallbackLine(input.zoomMeetingId, input.zoomPasscode);
  const joinLabel = `Link vào lớp của ${xung} (link riêng, vui lòng không chia sẻ)`;
  const groupText = input.zaloGroupInviteUrl === null
    ? ""
    : "\n\nTrong khoá Cơ bản, trợ lý Bé Thông sẽ nhắc lịch và cập nhật thông báo của lớp trong nhóm Zalo.\n\nNếu chưa vào nhóm: Vào nhóm Zalo lớp\n" + input.zaloGroupInviteUrl;
  const text =
    `${change}${greeting}\n\nHôm nay mình tiếp tục ${input.lessonTitle} — buổi ${input.sessionNumber}/${input.totalSessions} của lớp ${input.cohortTitle}.\n\n` +
    `Buổi học bắt đầu lúc ${startTime} và kết thúc lúc ${endTime}.\n\nVào lớp học\n${sessionUrl}\n\n` +
    (joinUrl === null ? "" : `${joinLabel}:\n${joinUrl}\n\n`) +
    (fallbackText === null ? "" : `${fallbackText}\n\n`) +
    `Để vào học thuận lợi, ${xung} nên:\n\n- Đăng nhập hệ thống học bằng Gmail đã đăng ký: ${input.registeredEmail}.\n- Vào lớp sớm khoảng 5–10 phút để kiểm tra âm thanh và đường truyền.\n- Nên dùng máy tính để vừa theo dõi hướng dẫn vừa thực hành.\n- Chuẩn bị sẵn một công việc hoặc tình huống thực tế mà ${xung} muốn thử làm với AI.\n\n` +
    `Không cần tìm một bài toán quá lớn. Một việc đang làm lặp lại, mất thời gian hoặc có kết quả chưa như ý là đủ để bắt đầu.${groupText}\n\nHẹn gặp ${xung} hôm nay.\n\nĐội ngũ Hưng Nghiệp Cùng AI`;
  const html =
    `${brandLogo(input.webBaseUrl)}<p>${input.hocBu === undefined ? "" : "<strong>Buổi học bù</strong><br><br>"}${escapeHtml(change.replace(heading, "")).replace(/\n/g, "<br>")}${escapeHtml(greeting)}</p>` +
    `<p>Hôm nay mình tiếp tục <strong>${escapeHtml(input.lessonTitle)}</strong> — buổi ${input.sessionNumber}/${input.totalSessions} của lớp ${escapeHtml(input.cohortTitle)}.</p>` +
    `<p>Buổi học bắt đầu lúc <strong>${startTime}</strong> và kết thúc lúc <strong>${endTime}</strong>.</p>` +
    emailButton(sessionUrl, "Vào lớp học", "#1b2a4a") +
    (joinUrl === null ? "" : `<p>${escapeHtml(joinLabel)}:<br><a href="${escapeHtml(joinUrl)}">${escapeHtml(joinUrl)}</a></p>`) +
    (fallbackText === null ? "" : `<p>${escapeHtml(fallbackText)}</p>`) +
    `<p>Để vào học thuận lợi, ${escapeHtml(xung)} nên:</p><ul><li>Đăng nhập hệ thống học bằng Gmail đã đăng ký: <strong>${escapeHtml(input.registeredEmail)}</strong>.</li><li>Vào lớp sớm khoảng 5–10 phút để kiểm tra âm thanh và đường truyền.</li><li>Nên dùng máy tính để vừa theo dõi hướng dẫn vừa thực hành.</li><li>Chuẩn bị sẵn một công việc hoặc tình huống thực tế mà ${escapeHtml(xung)} muốn thử làm với AI.</li></ul>` +
    `<p>Không cần tìm một bài toán quá lớn. Một việc đang làm lặp lại, mất thời gian hoặc có kết quả chưa như ý là đủ để bắt đầu.</p>` +
    (input.zaloGroupInviteUrl === null ? "" : `<p>Trong khoá Cơ bản, trợ lý <strong>Bé Thông</strong> sẽ nhắc lịch và cập nhật thông báo của lớp trong nhóm Zalo.</p><p>Nếu chưa vào nhóm:</p>${emailButton(input.zaloGroupInviteUrl, "Vào nhóm Zalo lớp", "#2563eb")}`) +
    `<p>Hẹn gặp ${escapeHtml(xung)} hôm nay.</p><p>Đội ngũ Hưng Nghiệp Cùng AI</p>`;
  return { subject: sessionReminderSubject(input), html, text };
}

/** Payload của `session.staff_reminder_due` (đã nằm trong `notifications.data_json`). */
export interface SessionStaffReminderData {
  session_id: string;
  session_date: string;
  session_number: number;
  total_sessions: number;
  cohort_code: string;
  timezone: string;
  lesson_title: string;
  role: SessionStaffRole;
  ho_ten: string;
  danh_xung: "anh" | "chi" | null;
  zoom_meeting_id: string | null;
  zoom_passcode: string | null;
  location_name: string | null;
  location_address: string | null;
  lead_name: string | null;
  assistant_name: string | null;
  technician_name: string | null;
  is_rescheduled: boolean;
}

function staffReminderInput(data: SessionStaffReminderData, webBaseUrl: string | undefined) {
  return {
    role: data.role,
    hoTen: data.ho_ten,
    danhXung: data.danh_xung,
    sessionId: data.session_id,
    sessionDate: new Date(data.session_date),
    timeZone: data.timezone,
    cohortCode: data.cohort_code,
    sessionNumber: data.session_number,
    totalSessions: data.total_sessions,
    lessonTitle: data.lesson_title,
    isRescheduled: data.is_rescheduled,
    webBaseUrl: webBaseUrl ?? "",
    zoomMeetingId: data.zoom_meeting_id,
    zoomPasscode: data.zoom_passcode,
    locationName: data.location_name,
    locationAddress: data.location_address,
    leadName: data.lead_name,
    assistantName: data.assistant_name,
    technicianName: data.technician_name,
  };
}

/** Tiêu đề + nội dung thông báo trong app của nhắc người đứng lớp (cùng câu chữ với thư và Zalo). */
export function buildSessionStaffReminderInApp(data: SessionStaffReminderData, webBaseUrl: string | undefined): { title: string; body: string } {
  const input = staffReminderInput(data, webBaseUrl);
  return { title: sessionStaffReminderSubject(input), body: sessionStaffReminderParagraphs(input).join("\n") };
}

export function buildSessionStaffReminderEmail(data: SessionStaffReminderData, webBaseUrl: string): Pick<MailMessage, "subject" | "html" | "text"> {
  const input = staffReminderInput(data, webBaseUrl);
  const paragraphs = sessionStaffReminderParagraphs(input);
  return {
    subject: sessionStaffReminderSubject(input),
    text: `${paragraphs.join("\n\n")}\n\nĐội ngũ Hưng Nghiệp Cùng AI`,
    html: `${brandLogo(webBaseUrl)}${paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("")}<p>Đội ngũ Hưng Nghiệp Cùng AI</p>`,
  };
}

export interface ThankYouEmailInput {
  cohortId: string;
  courseTitle: string;
  cohortTitle: string;
  hoTen: string;
  danhXung: DanhXung;
  totalSessions: number;
  assignmentDeadline: Date | null;
  zaloGroupInviteUrl: string | null;
  dongYNhanTin: boolean;
  surveyAvailable: boolean;
  hasSubmittedSurvey: boolean;
  webBaseUrl: string;
}

function formatVietnamDate(date: Date): string {
  return new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

export function buildThankYouEmail(input: ThankYouEmailInput): Pick<MailMessage, "subject" | "html" | "text"> {
  const xung = xungHo(input.danhXung);
  const tenGoi = input.hoTen.trim().split(/\s+/).at(-1) ?? "";
  const greeting = tenGoi === "" ? `Chào ${xung},` : `Chào ${xung} ${tenGoi},`;
  const subject = `Cảm ơn ${xung} đã dành ${input.totalSessions} buổi học cùng Hưng Nghiệp Cùng AI`;
  const cohortUrl = new URL(`/lop-cua-toi/${input.cohortId}`, input.webBaseUrl).toString();
  const surveyUrl = input.surveyAvailable ? new URL(`/lop-cua-toi/${input.cohortId}/khao-sat`, input.webBaseUrl).toString() : null;
  const homeworkText = input.assignmentDeadline === null ? "" : `\n- **Bài tập thực hành:** có thể tiếp tục hoàn thiện đến hết ngày ${formatVietnamDate(input.assignmentDeadline)}.`;
  const groupText = input.zaloGroupInviteUrl === null ? "" : "\n- **Nhóm Zalo lớp:** Nhóm Zalo lớp vẫn mở để trao đổi và chia sẻ cách áp dụng.";
  const surveyText = !input.surveyAvailable
    ? ""
    : input.hasSubmittedSurvey
      ? "Cảm ơn anh/chị đã gửi góp ý."
      : `Nếu có 2 phút, đội ngũ rất mong nhận được góp ý của ${xung}. Những phản hồi này sẽ được dùng để chỉnh chương trình cho các lớp sau.\n\nGóp ý về khoá học\n${surveyUrl}`;
  const upsellText = !input.dongYNhanTin
    ? ""
    : `\n\n${input.courseTitle} dừng ở việc chọn đúng việc, giao việc cho AI, tạo trợ lý đầu tiên và kiểm tra kết quả.\n\nNếu sau này ${xung} muốn đi tiếp sang tự động hoá quy trình, xây trợ lý chuyên sâu cho từng bộ phận hoặc tự xây ứng dụng bằng AI, đội ngũ sẽ gửi thông tin về lộ trình tiếp theo khi chương trình mở đăng ký.\n\nKhông cần quyết định ngay. Trước mắt, hãy thử làm tốt một việc cụ thể từ những gì mình vừa học.`;
  const text =
    `${greeting}\n\nLớp ${input.cohortTitle} đã kết thúc tối qua.\n\nCảm ơn ${xung} đã dành ${input.totalSessions} buổi tối để học và thực hành cùng Hưng Nghiệp Cùng AI.\n\n` +
    `Điều đội ngũ mong nhất sau khoá học không phải là ${xung} nhớ hết mọi thứ đã học, mà là chọn được một việc cụ thể để bắt đầu làm khác đi với AI.\n\n` +
    `Nếu chưa làm, trong 72 giờ tới ${xung} có thể thử quay lại bài tập cuối khoá và tự trả lời ba câu:\n\nMình muốn cải thiện việc gì?\nAI sẽ hỗ trợ phần nào?\nAi sẽ kiểm tra kết quả trước khi sử dụng?\n\n` +
    `Chỉ cần bắt đầu từ một việc nhỏ.\n\nSau khoá học, ${xung} vẫn có thể sử dụng:\n\n- Tài liệu học và bản ghi các buổi học: ${cohortUrl}${homeworkText}${groupText}\n\n${surveyText}${upsellText}\n\n` +
    `Chúc ${xung} sớm biến phần thực hành trong lớp thành một cách làm thực sự hữu ích trong công việc.\n\nĐội ngũ Hưng Nghiệp Cùng AI`;
  const homeworkHtml = input.assignmentDeadline === null ? "" : `<li><strong>Bài tập thực hành:</strong> có thể tiếp tục hoàn thiện đến hết ngày ${escapeHtml(formatVietnamDate(input.assignmentDeadline))}.</li>`;
  const groupHtml = input.zaloGroupInviteUrl === null ? "" : "<li><strong>Nhóm Zalo lớp:</strong> Nhóm Zalo lớp vẫn mở để trao đổi và chia sẻ cách áp dụng.</li>";
  const surveyHtml = !input.surveyAvailable
    ? ""
    : input.hasSubmittedSurvey
      ? "<p>Cảm ơn anh/chị đã gửi góp ý.</p>"
      : `<p>Nếu có 2 phút, đội ngũ rất mong nhận được góp ý của ${escapeHtml(xung)}. Những phản hồi này sẽ được dùng để chỉnh chương trình cho các lớp sau.</p>${emailButton(surveyUrl!, "Góp ý về khoá học", "#1b2a4a")}`;
  const upsellHtml = !input.dongYNhanTin
    ? ""
    : `<p>${escapeHtml(input.courseTitle)} dừng ở việc chọn đúng việc, giao việc cho AI, tạo trợ lý đầu tiên và kiểm tra kết quả.</p><p>Nếu sau này ${escapeHtml(xung)} muốn đi tiếp sang <strong>tự động hoá quy trình, xây trợ lý chuyên sâu cho từng bộ phận hoặc tự xây ứng dụng bằng AI</strong>, đội ngũ sẽ gửi thông tin về lộ trình tiếp theo khi chương trình mở đăng ký.</p><p>Không cần quyết định ngay. Trước mắt, hãy thử làm tốt <strong>một việc cụ thể</strong> từ những gì mình vừa học.</p>`;
  const html =
    `${brandLogo(input.webBaseUrl)}<p>${escapeHtml(greeting)}</p><p>Lớp <strong>${escapeHtml(input.cohortTitle)}</strong> đã kết thúc tối qua.</p>` +
    `<p>Cảm ơn ${escapeHtml(xung)} đã dành ${input.totalSessions} buổi tối để học và thực hành cùng Hưng Nghiệp Cùng AI.</p>` +
    `<p>Điều đội ngũ mong nhất sau khoá học không phải là ${escapeHtml(xung)} nhớ hết mọi thứ đã học, mà là <strong>chọn được một việc cụ thể để bắt đầu làm khác đi với AI</strong>.</p>` +
    `<p>Nếu chưa làm, trong 72 giờ tới ${escapeHtml(xung)} có thể thử quay lại bài tập cuối khoá và tự trả lời ba câu:</p><p><strong>Mình muốn cải thiện việc gì?<br>AI sẽ hỗ trợ phần nào?<br>Ai sẽ kiểm tra kết quả trước khi sử dụng?</strong></p><p>Chỉ cần bắt đầu từ một việc nhỏ.</p>` +
    `<p>Sau khoá học, ${escapeHtml(xung)} vẫn có thể sử dụng:</p><ul><li><strong>Tài liệu học và bản ghi các buổi học</strong> tại:</li></ul>${emailButton(cohortUrl, "Mở lớp trong hệ thống", "#1b2a4a")}<ul>${homeworkHtml}${groupHtml}</ul>${surveyHtml}${upsellHtml}<p>Chúc ${escapeHtml(xung)} sớm biến phần thực hành trong lớp thành một cách làm thực sự hữu ích trong công việc.</p><p>Đội ngũ Hưng Nghiệp Cùng AI</p>`;
  return { subject, html, text };
}

export interface ChungNhanEmailInput {
  hoTen: string;
  danhXung: DanhXung;
  tenKhoa: string;
  tenLop: string;
  soBuoi: number;
  /** `YYYY-MM-DD` (ngày lịch giờ VN, từ bản chụp lúc cấp). */
  ngayBatDau: string;
  ngayKetThuc: string;
  ma: string;
  webBaseUrl: string;
}

const SO_BUOI_BANG_CHU = ["", "Một", "Hai", "Ba", "Bốn", "Năm", "Sáu", "Bảy", "Tám", "Chín", "Mười", "Mười một", "Mười hai"];

/** 1–12 viết bằng chữ, viết hoa chữ đầu (đứng đầu câu); lớn hơn thì giữ chữ số. */
export function soBuoiDauCau(soBuoi: number): string {
  return SO_BUOI_BANG_CHU[soBuoi] || String(soBuoi);
}

function isoToVietnamDate(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

export function buildChungNhanEmail(input: ChungNhanEmailInput): Pick<MailMessage, "subject" | "html" | "text"> {
  const xung = xungHo(input.danhXung);
  const xungDauCau = `${xung.charAt(0).toUpperCase()}${xung.slice(1)}`;
  const tenGoi = input.hoTen.trim().split(/\s+/).at(-1) ?? "";
  const greeting = tenGoi === "" ? `Chào ${xung},` : `Chào ${xung} ${tenGoi},`;
  const subject = `Chứng nhận hoàn thành — ${input.tenKhoa}`;
  const link = new URL(`/chung-nhan/${input.ma}`, input.webBaseUrl).toString();
  const tuNgay = isoToVietnamDate(input.ngayBatDau);
  const denNgay = isoToVietnamDate(input.ngayKetThuc);
  const buoi = `${soBuoiDauCau(input.soBuoi)} buổi học đã kết thúc`;
  const text =
    `${greeting}\n\nChúc mừng ${xung} đã hoàn thành ${input.tenKhoa} — lớp ${input.tenLop}, diễn ra từ ${tuNgay} đến ${denNgay}.\n\n` +
    `Chứng nhận hoàn thành của ${xung} được đính kèm trong email này dưới dạng PDF.\n\n${xungDauCau} cũng có thể xem và tải lại chứng nhận tại:\n\n${link}\n\n` +
    `${buoi}, nhưng phần quan trọng nhất bắt đầu từ đây: chọn một việc thật trong công việc và tiếp tục thử, kiểm tra, điều chỉnh cách dùng AI cho đến khi nó thực sự hữu ích với mình.\n\n` +
    `Nếu muốn lưu lại dấu mốc này, ${xung} có thể chia sẻ chứng nhận trên Facebook hoặc LinkedIn.\n\n` +
    `Chúc ${xung} tiếp tục áp dụng tốt những gì đã thực hành trong khoá học.\n\nĐội ngũ Hưng Nghiệp Cùng AI`;
  const html =
    `${brandLogo(input.webBaseUrl)}<p>${escapeHtml(greeting)}</p>` +
    `<p>Chúc mừng ${escapeHtml(xung)} đã hoàn thành <strong>${escapeHtml(input.tenKhoa)}</strong> — lớp ${escapeHtml(input.tenLop)}, diễn ra từ ${tuNgay} đến ${denNgay}.</p>` +
    `<p>Chứng nhận hoàn thành của ${escapeHtml(xung)} được đính kèm trong email này dưới dạng PDF.</p>` +
    `<p>${escapeHtml(xungDauCau)} cũng có thể xem và tải lại chứng nhận tại:</p><p><strong><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></strong></p>` +
    `<p>${buoi}, nhưng phần quan trọng nhất bắt đầu từ đây: chọn một việc thật trong công việc và tiếp tục thử, kiểm tra, điều chỉnh cách dùng AI cho đến khi nó thực sự hữu ích với mình.</p>` +
    `<p>Nếu muốn lưu lại dấu mốc này, ${escapeHtml(xung)} có thể chia sẻ chứng nhận trên Facebook hoặc LinkedIn.</p>` +
    `<p>Chúc ${escapeHtml(xung)} tiếp tục áp dụng tốt những gì đã thực hành trong khoá học.</p><p>Đội ngũ Hưng Nghiệp Cùng AI</p>`;
  return { subject, html, text };
}

export interface HocBuEmailInput {
  hoTen: string;
  danhXung: DanhXung;
  /** Tên bài học của buổi vắng. */
  tenBuoi: string;
  /** Số thứ tự buổi vắng trong lớp gốc (không tính buổi huỷ). */
  soThuTu: number;
  lopGoc: string;
  lopBu: string;
  /** Giờ bắt đầu buổi học bù. */
  sessionDate: string;
  /** `id` buổi học bù — đích của nút "Xem buổi học". */
  buoiBuId: string;
  cohortGocId: string;
  webBaseUrl: string;
}

function hocBuGioNgay(sessionDate: string): string {
  const date = new Date(sessionDate);
  return `${sessionTime(date)} ngày ${formatVietnamDate(date)}`;
}

function hocBuGreeting(input: Pick<HocBuEmailInput, "danhXung" | "hoTen">): { xung: string; greeting: string } {
  const xung = xungHo(input.danhXung);
  const tenGoi = input.hoTen.trim().split(/\s+/).at(-1) ?? "";
  return { xung, greeting: tenGoi === "" ? `Chào ${xung},` : `Chào ${xung} ${tenGoi},` };
}

/** Email báo đã xếp học bù một buổi vắng sang lớp khác. */
export function buildHocBuScheduledEmail(input: HocBuEmailInput): Pick<MailMessage, "subject" | "html" | "text"> {
  const { xung, greeting } = hocBuGreeting(input);
  const subject = `Lịch học bù: Buổi ${input.soThuTu} — ${input.tenBuoi}`;
  const gio = hocBuGioNgay(input.sessionDate);
  const link = new URL(`/lop-cua-toi/${input.cohortGocId}/buoi/${input.buoiBuId}`, input.webBaseUrl).toString();
  const diemDanh = `Khi vào học, ${xung} điểm danh như buổi thường để được tính đủ buổi. Hoàn thành học bù và bài tập bắt buộc, ${xung} sẽ được cấp chứng nhận hoàn thành khoá học.`;
  const text =
    `${greeting}\n\nĐội ngũ đã xếp cho ${xung} học bù ${input.tenBuoi} (buổi ${input.soThuTu} của lớp ${input.lopGoc}) cùng lớp ${input.lopBu}, vào ${gio}.\n\n` +
    `Xem buổi học\n${link}\n\n${diemDanh}\n\nĐội ngũ Hưng Nghiệp Cùng AI`;
  const html =
    `${brandLogo(input.webBaseUrl)}<p>${escapeHtml(greeting)}</p>` +
    `<p>Đội ngũ đã xếp cho ${escapeHtml(xung)} học bù <strong>${escapeHtml(input.tenBuoi)}</strong> (buổi ${input.soThuTu} của lớp ${escapeHtml(input.lopGoc)}) cùng lớp ${escapeHtml(input.lopBu)}, vào <strong>${escapeHtml(gio)}</strong>.</p>` +
    `${emailButton(link, "Xem buổi học", "#1b2a4a")}<p>${escapeHtml(diemDanh)}</p><p>Đội ngũ Hưng Nghiệp Cùng AI</p>`;
  return { subject, html, text };
}

/** Email báo huỷ lịch học bù đã xếp. */
export function buildHocBuCancelledEmail(input: HocBuEmailInput): Pick<MailMessage, "subject" | "html" | "text"> {
  const { greeting } = hocBuGreeting(input);
  const subject = `Huỷ lịch học bù buổi ${input.soThuTu}`;
  const gio = hocBuGioNgay(input.sessionDate);
  const text = `${greeting}\n\nLịch học bù ${input.tenBuoi} vào ${gio} đã được huỷ. Đội ngũ sẽ báo lịch mới khi có.\n\nĐội ngũ Hưng Nghiệp Cùng AI`;
  const html =
    `${brandLogo(input.webBaseUrl)}<p>${escapeHtml(greeting)}</p>` +
    `<p>Lịch học bù <strong>${escapeHtml(input.tenBuoi)}</strong> vào <strong>${escapeHtml(gio)}</strong> đã được huỷ. Đội ngũ sẽ báo lịch mới khi có.</p><p>Đội ngũ Hưng Nghiệp Cùng AI</p>`;
  return { subject, html, text };
}

function formatVietnamDateTime(date: Date): string {
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    dateStyle: "short",
    timeStyle: "short",
  }).format(date);
}

export function buildZaloLinkEmail(input: {
  zaloDisplayName: string;
  unlinkUrl: string;
  linkedAt: Date;
  webBaseUrl?: string;
  /** Danh xưng người nhận; chưa có ⇒ "anh/chị". Chỉ áp vào câu mẫu, không áp vào tên Zalo. */
  danhXung?: DanhXung;
}): Pick<MailMessage, "subject" | "html" | "text"> {
  const xung = apDungXungHo("anh/chị", input.danhXung);
  const subject = `Tài khoản Zalo vừa được liên kết với tài khoản của ${xung}`;
  const when = formatVietnamDateTime(input.linkedAt);
  const safeName = escapeHtml(input.zaloDisplayName);
  const safeUrl = escapeHtml(input.unlinkUrl);

  const html =
    brandLogo(input.webBaseUrl) +
    `<h1>${subject}</h1>` +
    `<p>Tài khoản Zalo tên <strong>${safeName}</strong> vừa liên kết với tài khoản của ${xung} lúc ${when} (giờ Việt Nam).</p>` +
    `<p>Nếu đây không phải ${xung}, bấm nút dưới đây để huỷ liên kết ngay:</p>` +
    `<p><a href="${safeUrl}" style="display:inline-block;padding:10px 16px;background:#dc2626;color:#ffffff;text-decoration:none;border-radius:6px;">Không phải tôi — huỷ liên kết</a></p>` +
    `<p>Nếu nút không bấm được, dán đường dẫn sau vào trình duyệt:<br>${safeUrl}</p>`;

  const text =
    `${subject}\n\n` +
    `Tài khoản Zalo tên "${input.zaloDisplayName}" vừa liên kết với tài khoản của ${xung} lúc ${when} (giờ Việt Nam).\n\n` +
    `Không phải ${xung}? Huỷ liên kết: ${input.unlinkUrl}`;

  return { subject, html, text };
}

function webOrigin(webBaseUrl: string | undefined): { href: string; host: string } | null {
  if (webBaseUrl === undefined) return null;
  try {
    const url = new URL(webBaseUrl);
    return { href: url.origin, host: url.host };
  } catch {
    return null;
  }
}

function emailButton(href: string, label: string, background: string): string {
  return `<p><a href="${escapeHtml(href)}" style="display:inline-block;padding:10px 16px;background:${background};color:#ffffff;text-decoration:none;border-radius:6px;">${escapeHtml(label)}</a></p>`;
}

export interface EnrollmentAccessEmailInput {
  cohortTitle: string;
  /** Tên khoá; vắng (thư xếp hàng trước khi có trường này) ⇒ câu mở đầu chỉ nêu tên lớp. */
  courseTitle?: string;
  /** Họ tên đầy đủ; câu chào dùng chữ cuối (tên gọi). Vắng ⇒ chào không kèm tên. */
  hoTen?: string;
  /** Danh xưng học viên chọn trong hồ sơ; `null`/vắng ⇒ "anh/chị". */
  danhXung?: "anh" | "chi" | null;
  registeredEmail: string;
  sessions: Array<{ title: string; start_time: string }>;
  zaloGroupInviteUrl: string | null;
  zaloBotChatUrl: string;
  zaloBotQrUrl?: string;
  /** Số Zalo hỗ trợ; vắng ⇒ câu hỗ trợ chỉ nêu email. */
  supportPhone?: string;
  webBaseUrl?: string;
  /** `link_reminder` = email nhắc học viên chưa nhắn Bé Thông: cùng thân thư, khác tiêu đề. */
  variant?: "access" | "link_reminder";
}

const SUPPORT_EMAIL = "support@hungnghiepcungai.com";

/** "19:00 thứ Sáu, 16/10/2026" theo giờ Việt Nam. */
function formatSessionTime(date: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("vi-VN", {
      timeZone: "Asia/Ho_Chi_Minh",
      weekday: "long",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  const weekday = parts.weekday.replace(/^thứ /i, "thứ ").replace(/^chủ nhật$/i, "Chủ nhật");
  const thu = weekday.startsWith("thứ ") ? `thứ ${weekday.slice(4, 5).toUpperCase()}${weekday.slice(5)}` : weekday;
  return `${parts.hour}:${parts.minute} ${thu}, ${parts.day}/${parts.month}/${parts.year}`;
}

/**
 * Email vào học: lời chào, lịch buổi, rồi ba bước theo thứ tự — (1) đăng nhập app bằng đúng Gmail,
 * (2) nhắn Bé Thông kèm SĐT đã đăng ký, (3) vào nhóm Zalo lớp — và kênh hỗ trợ. Bước 3 bị bỏ hẳn
 * khi lớp không có link nhóm. Xưng "anh"/"chị" theo danh xưng, chưa có thì "anh/chị".
 * `html` và `text` mang cùng nội dung.
 */
export function buildEnrollmentAccessEmail(input: EnrollmentAccessEmailInput): Pick<MailMessage, "subject" | "html" | "text"> {
  const xung = xungHo(input.danhXung);
  const Xung = `${xung.charAt(0).toUpperCase()}${xung.slice(1)}`;
  const tenGoi = input.hoTen?.trim().split(/\s+/).at(-1) ?? "";
  const subject = input.variant === "link_reminder"
    ? `Nhắc: ${xung} chưa nhắn Bé Thông — lớp ${input.cohortTitle}`
    : `Chào mừng ${xung} đến với lớp ${input.cohortTitle} — 3 bước để sẵn sàng vào học`;

  const greeting = tenGoi === "" ? `Chào ${xung},` : `Chào ${xung} ${tenGoi},`;
  const soBuoi = input.sessions.length;
  const dangKy = input.courseTitle === undefined ? `lớp ${input.cohortTitle}` : `${input.courseTitle} — lớp ${input.cohortTitle}`;
  const dongHanh = soBuoi > 0 ? ` trong ${soBuoi} buổi học sắp tới` : "";
  const intro = `Cảm ơn ${xung} đã đăng ký ${dangKy}. Đội ngũ Hưng Nghiệp Cùng AI rất vui được đồng hành cùng ${xung}${dongHanh}.`;
  const introHtml = input.courseTitle === undefined
    ? `Cảm ơn ${xung} đã đăng ký lớp <strong>${escapeHtml(input.cohortTitle)}</strong>. Đội ngũ Hưng Nghiệp Cùng AI rất vui được đồng hành cùng ${xung}${dongHanh}.`
    : `Cảm ơn ${xung} đã đăng ký <strong>${escapeHtml(input.courseTitle)}</strong> — lớp <strong>${escapeHtml(input.cohortTitle)}</strong>. Đội ngũ Hưng Nghiệp Cùng AI rất vui được đồng hành cùng ${xung}${dongHanh}.`;

  const sessionLines = input.sessions.map((session, index) => ({
    html: `<li>Buổi ${index + 1} — ${escapeHtml(session.title)}: ${escapeHtml(formatSessionTime(new Date(session.start_time)))}</li>`,
    text: `- Buổi ${index + 1} — ${session.title}: ${formatSessionTime(new Date(session.start_time))}`,
  }));
  const scheduleHtml = soBuoi === 0
    ? "<p>Lịch học sẽ được cập nhật trong hệ thống học.</p>"
    : `<p><strong>Lịch học (giờ Việt Nam):</strong></p><ul>${sessionLines.map((line) => line.html).join("")}</ul>`;
  const scheduleText = soBuoi === 0
    ? "Lịch học sẽ được cập nhật trong hệ thống học."
    : `Lịch học (giờ Việt Nam):\n${sessionLines.map((line) => line.text).join("\n")}`;

  const lead = `Trước buổi đầu tiên, ${xung} dành vài phút làm 3 bước sau để vào học thuận lợi:`;

  const origin = webOrigin(input.webBaseUrl);
  const appHtml = origin === null ? "hệ thống học Hưng Nghiệp Cùng AI" : `<strong><a href="${escapeHtml(origin.href)}">${escapeHtml(origin.host)}</a></strong>`;
  const appText = origin === null ? "hệ thống học Hưng Nghiệp Cùng AI" : origin.href;
  const safeEmail = escapeHtml(input.registeredEmail);
  const step1Tail = `Đây là nơi ${xung} vào lớp, xem lại bài học và nộp bài thực hành.`;
  const step1Html = `<h2>Bước 1. Đăng nhập hệ thống học</h2><p>Mở ${appHtml}, bấm “Đăng nhập với Google” và chọn đúng Gmail đã đăng ký: <strong>${safeEmail}</strong>.</p><p>${step1Tail}</p>${origin === null ? "" : emailButton(origin.href, "Mở hệ thống học", "#1b2a4a")}`;
  const step1Text = `Bước 1. Đăng nhập hệ thống học\nMở ${appText}, bấm “Đăng nhập với Google” và chọn đúng Gmail đã đăng ký: ${input.registeredEmail}.\n${step1Tail}`;

  const step2A = `Bé Thông là trợ lý của lớp. Bé Thông sẽ nhắc lịch trước mỗi buổi học và gửi thông báo của lớp cho ${xung}.`;
  const step2B = `${Xung} chỉ cần nhắn Bé Thông và gửi số điện thoại đã dùng khi đăng ký để xác nhận tài khoản.`;
  const qrHtml = input.zaloBotQrUrl === undefined ? "" : `<p><img src="${escapeHtml(input.zaloBotQrUrl)}" width="180" alt="Mã QR nhắn Bé Thông trên Zalo"></p>`;
  const step2Html = `<h2>Bước 2. Nhắn Bé Thông trên Zalo</h2><p>${step2A}</p><p>${escapeHtml(step2B).replace("số điện thoại đã dùng khi đăng ký", "<strong>số điện thoại đã dùng khi đăng ký</strong>")}</p>${emailButton(input.zaloBotChatUrl, "Nhắn Bé Thông", "#0068ff")}${qrHtml}`;
  const step2Text = `Bước 2. Nhắn Bé Thông trên Zalo\n${step2A}\n${step2B}\nNhắn Bé Thông: ${input.zaloBotChatUrl}`;

  const step3Body = "Nhóm lớp là nơi giảng viên và ban tổ chức thông báo, chia sẻ tài liệu và trao đổi trong suốt khoá học.";
  const step3Html = input.zaloGroupInviteUrl === null ? "" : `<h2>Bước 3. Vào nhóm Zalo của lớp</h2><p>${step3Body}</p>${emailButton(input.zaloGroupInviteUrl, "Vào nhóm Zalo lớp", "#2563eb")}`;
  const step3Text = input.zaloGroupInviteUrl === null ? "" : `\n\nBước 3. Vào nhóm Zalo của lớp\n${step3Body}\nVào nhóm Zalo lớp: ${input.zaloGroupInviteUrl}`;

  const tip = `Để buổi đầu hiệu quả, ${xung} nên dùng máy tính và chuẩn bị sẵn một công việc thực tế muốn thử làm với AI.`;
  const ghiHinh = "Các buổi học trực tuyến được ghi hình và ghi âm để học viên xem lại, và được lưu lâu dài. Khung chat và tiếng riêng của từng người trong buổi cũng được lưu lâu dài, nhưng chỉ giảng viên được phân công lớp và quản trị học vụ được truy cập. Tiếng trong buổi được chuyển thành chữ làm phụ đề, có dùng dịch vụ AI bên ngoài. Hưng Nghiệp Cùng AI có thể cắt phần giảng của giảng viên để đăng lên mạng; đoạn nào có hình, tiếng hoặc tên của học viên thì sẽ hỏi học viên đó trước khi đăng.";
  const chinhSachUrl = origin === null ? null : new URL(LINK_CHINH_SACH_GHI_HINH, origin.href).href;
  const ghiHinhText = chinhSachUrl === null ? `${ghiHinh} Chi tiết ở trang Chính sách quyền riêng tư trong hệ thống học.` : `${ghiHinh} Chi tiết: Chính sách quyền riêng tư — ${chinhSachUrl}`;
  const ghiHinhHtml = chinhSachUrl === null
    ? `${ghiHinh} Chi tiết ở trang Chính sách quyền riêng tư trong hệ thống học.`
    : `${ghiHinh} Chi tiết: <a href="${escapeHtml(chinhSachUrl)}">Chính sách quyền riêng tư</a>`;
  const support = `Nếu ${xung} kẹt ở bước nào, hãy liên hệ đội ngũ qua email ${SUPPORT_EMAIL}${input.supportPhone === undefined ? "" : ` hoặc Zalo ${input.supportPhone}`}.`;
  const supportHtml = `Nếu ${xung} kẹt ở bước nào, hãy liên hệ đội ngũ qua email <strong>${SUPPORT_EMAIL}</strong>${input.supportPhone === undefined ? "" : ` hoặc Zalo <strong>${escapeHtml(input.supportPhone)}</strong>`}.`;
  const closing = `Hẹn gặp ${xung} ở buổi học đầu tiên.`;
  const signature = "Đội ngũ Hưng Nghiệp Cùng AI";

  return {
    subject,
    html:
      `${brandLogo(input.webBaseUrl)}<p>${escapeHtml(greeting)}</p><p>${introHtml}</p>${scheduleHtml}<p>${lead}</p>` +
      `${step1Html}${step2Html}${step3Html}<p>${tip}</p><p>${ghiHinhHtml}</p><p>${supportHtml}</p><p>${closing}</p><p>${signature}</p>`,
    text:
      `${greeting}\n\n${intro}\n\n${scheduleText}\n\n${lead}\n\n${step1Text}\n\n${step2Text}${step3Text}` +
      `\n\n${tip}\n\n${ghiHinhText}\n\n${support}\n\n${closing}\n\n${signature}`,
  };
}
