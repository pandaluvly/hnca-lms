// Nội dung nhắc người đứng lớp (giảng viên chính, trợ giảng, kỹ thuật viên) trước giờ buổi học.
//
// MỘT nguồn cho thư, thông báo trong app và tin Zalo riêng. Tệp này KHÔNG import gì để sao nguyên văn được sang
// `apps/zalo-bot/src/session-staff-reminder-text.ts` (bot Zalo không kéo `@hnca/shared`);
// `apps/zalo-bot/src/session-staff-reminder-text.spec.ts` đòi hai tệp giống từng byte.

export type SessionStaffRole = "lead" | "assistant" | "technician";

/** Giảng viên chính mở được phòng Zoom sớm hơn giờ buổi chừng này (phút); cũng là mốc ghi trong tin nhắc. */
export const ZOOM_HOST_OPEN_BEFORE_MINUTES = 30;

export interface SessionStaffReminderInput {
  role: SessionStaffRole;
  hoTen: string;
  danhXung: "anh" | "chi" | null;
  sessionId: string;
  sessionDate: Date;
  timeZone: string;
  cohortCode: string;
  sessionNumber: number;
  totalSessions: number;
  lessonTitle: string;
  isRescheduled: boolean;
  /** Gốc URL của web (không dấu `/` cuối cũng được); rỗng ⇒ link trang dạy chỉ còn đường dẫn. */
  webBaseUrl: string;
  /** Chỉ khác `null` khi buổi là Zoom và đã có Meeting ID. */
  zoomMeetingId: string | null;
  zoomPasscode: string | null;
  locationName: string | null;
  locationAddress: string | null;
  leadName: string | null;
  assistantName: string | null;
  technicianName: string | null;
}

function xungHo(danhXung: "anh" | "chi" | null): string {
  return danhXung === "anh" ? "anh" : danhXung === "chi" ? "chị" : "anh/chị";
}

function tenGoi(hoTen: string): string {
  const words = hoTen
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .split(/\s+/)
    .filter((word) => word !== "");
  return words.at(-1) ?? "";
}

function clockTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("vi-VN", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
}

/** Meeting ID dạng Zoom hiển thị: 11 số ⇒ 3-4-4, 10 số ⇒ 3-3-4, 9 số ⇒ 3-3-3; giá trị khác giữ nguyên. */
function formatMeetingId(value: string): string {
  const digits = value.replace(/[\s-]/g, "");
  if (!/^\d+$/.test(digits)) return value.trim();
  const sizes: Record<number, number[]> = { 11: [3, 4, 4], 10: [3, 3, 4], 9: [3, 3, 3] };
  const groups = sizes[digits.length];
  if (groups === undefined) return digits;
  const parts: string[] = [];
  let at = 0;
  for (const size of groups) {
    parts.push(digits.slice(at, at + size));
    at += size;
  }
  return parts.join(" ");
}

function cleanText(value: string | null): string | null {
  if (value === null) return null;
  const cleaned = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim();
  return cleaned === "" ? null : cleaned;
}

function webUrl(webBaseUrl: string, path: string): string {
  return `${webBaseUrl.replace(/\/+$/, "")}${path}`;
}

/** Tiêu đề thư / thông báo: giờ bắt đầu theo múi giờ của lớp. */
export function sessionStaffReminderSubject(input: Pick<SessionStaffReminderInput, "sessionNumber" | "sessionDate" | "timeZone" | "isRescheduled">): string {
  const prefix = input.isRescheduled ? "Đổi giờ" : "Nhắc lịch đứng lớp";
  return `${prefix}: Buổi ${input.sessionNumber} bắt đầu lúc ${clockTime(input.sessionDate, input.timeZone)} hôm nay`;
}

/** Các đoạn nội dung (văn bản thường, chưa escape); thư dựng mỗi đoạn một `<p>`, Zalo nối bằng xuống dòng. */
export function sessionStaffReminderParagraphs(input: SessionStaffReminderInput): string[] {
  const xung = xungHo(input.danhXung);
  const ten = tenGoi(input.hoTen);
  const greeting = ten === "" ? `Chào ${xung}` : `Chào ${xung} ${ten}`;
  const start = clockTime(input.sessionDate, input.timeZone);
  const opens = clockTime(new Date(input.sessionDate.getTime() - ZOOM_HOST_OPEN_BEFORE_MINUTES * 60_000), input.timeZone);
  const lesson = `lớp ${input.cohortCode} buổi ${input.sessionNumber}/${input.totalSessions} "${input.lessonTitle}"`;
  const meetingId = cleanText(input.zoomMeetingId);
  const passcode = cleanText(input.zoomPasscode);
  const place = [cleanText(input.locationName), cleanText(input.locationAddress)].filter((part): part is string => part !== null).join(", ");
  const lead = cleanText(input.leadName);
  const assistant = cleanText(input.assistantName);
  const technician = cleanText(input.technicianName);
  const out: string[] = [];
  if (input.isRescheduled) out.push("Lưu ý: buổi học đã đổi giờ.");

  if (input.role === "lead") {
    out.push(`${greeting}, hôm nay ${start} ${xung} đứng lớp chính ${lesson}.`);
    if (place !== "") out.push(`Địa điểm: ${place}.`);
    if (meetingId !== null) {
      out.push(`Từ ${opens} ${xung} bấm link này để mở phòng Zoom làm chủ phòng: ${webUrl(input.webBaseUrl, `/zoom/day.html?buoi=${encodeURIComponent(input.sessionId)}`)}`);
      out.push(`Nếu link lỗi: vào ${webUrl(input.webBaseUrl, "/giang-vien")} bấm Bắt đầu dạy.`);
      out.push("Phòng chờ đang bật: bấm Admit để cho học viên vào.");
      out.push(`Khi trợ giảng/kỹ thuật vào, ${xung} gán đồng chủ trì: Participants → tên → More → Make co-host.`);
    }
    const crew = [assistant === null ? null : `Trợ giảng: ${assistant}`, technician === null ? null : `Kỹ thuật: ${technician}`].filter((part): part is string => part !== null);
    if (crew.length > 0) out.push(`Cùng đứng lớp: ${crew.join("; ")}.`);
    return out;
  }

  const roleName = input.role === "assistant" ? "trợ giảng" : "kỹ thuật viên";
  out.push(`${greeting}, hôm nay ${start} ${xung} là ${roleName} ${lesson}${lead === null ? "" : `, giảng viên chính ${lead}`}.`);
  if (place !== "") out.push(`Địa điểm: ${place}.`);
  if (meetingId !== null) {
    const idDigits = meetingId.replace(/[\s-]/g, "");
    out.push(
      `Vào phòng Zoom: https://zoom.us/j/${idDigits} (Meeting ID ${formatMeetingId(meetingId)}${passcode === null ? "" : ` · Passcode ${passcode}`}) — điền tên và email để vào, rồi nhờ giảng viên chính gán đồng chủ trì.`,
    );
    if (input.role === "technician") out.push(`${xung.charAt(0).toUpperCase()}${xung.slice(1)} trông phòng chờ và bấm Admit cho học viên.`);
  }
  return out;
}
