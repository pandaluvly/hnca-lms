/**
 * Mốc "buổi tự mở lúc mấy giờ" — dẫn xuất ở client, từ hằng số DÙNG CHUNG.
 *
 * ⚠️ **CẤM chép cứng số 60.** `apps/worker` (job `session_release`) và `apps/web`
 * deploy ĐỘC LẬP: mỗi bên giữ một bản sao thì đổi mốc ở một bên là màn hình hứa
 * một giờ còn hệ thống mở ở giờ khác, và **không test nào đỏ**. Đó đúng là cái nợ
 * `packages/shared/src/session-timing.ts` được dựng ra để đóng — đừng dựng lại nó.
 * Nghiệm thu S-12 đo bằng cách ĐỔI hằng số và bắt dòng chữ phải đổi theo.
 */

import { SESSION_RELEASE_LEAD_MINUTES } from "@hnca/shared";
import type { StaffCohortSession } from "./schemas";

/** ISO của thời điểm cron sẽ mở buổi = `session_date − SESSION_RELEASE_LEAD_MINUTES`. */
export function autoOpenAt(sessionDateIso: string): string {
  return new Date(
    new Date(sessionDateIso).getTime() - SESSION_RELEASE_LEAD_MINUTES * 60_000,
  ).toISOString();
}

const TIEU_DE_DA_CO_SO = /^\s*(buổi|bài)\s*\d+/iu;

/**
 * Tiêu đề một dòng buổi/bài ở màn staff: `lesson.title` thường đã mở đầu bằng "Buổi N"/"Bài N", khi đó
 * giữ nguyên; chưa có thì thêm tiền tố `Buổi N · ` hoặc `Bài N · ` theo `order_index`.
 */
export function tieuDeBuoi(kind: "Buổi" | "Bài", orderIndex: number, title: string): string {
  return TIEU_DE_DA_CO_SO.test(title.normalize("NFC")) ? title : `${kind} ${orderIndex} · ${title}`;
}

/** Các buổi chưa huỷ — tập buổi mà phân công nhân sự (thiếu người, "Lưu và áp") tính trên đó. */
export function buoiChuaHuy(sessions: readonly StaffCohortSession[]): StaffCohortSession[] {
  return sessions.filter((s) => s.status !== "cancelled");
}

/**
 * Câu của khối "Thiếu nhân sự" ở đầu danh sách buổi, đếm trên các buổi chưa huỷ (kể cả buổi đã qua); buổi huỷ không tính
 * vào tử số lẫn tổng. Không buổi nào thiếu (hoặc mọi buổi đều huỷ) ⇒ `null` (không có khối). Cờ `missingLead`/`missingAssistant` do API tính — client không tự suy ra từ `staffing.lead`.
 *
 * - Mọi buổi thiếu cùng một thứ ⇒ "Cả 9 buổi chưa có Giảng viên chính và Trợ giảng."
 * - Chỉ một số buổi thiếu ⇒ "3 trong 9 buổi chưa có Trợ giảng."
 * - Hai vai thiếu ở hai tập buổi khác nhau ⇒ đếm riêng từng vai.
 */
export function cauThieuNhanSu(allSessions: readonly StaffCohortSession[]): string | null {
  const sessions = buoiChuaHuy(allSessions);
  const tong = sessions.length;
  const thieuChinh = sessions.filter((s) => s.staffing.missingLead).length;
  const thieuTro = sessions.filter((s) => s.staffing.missingAssistant).length;
  const thieu = sessions.filter((s) => s.staffing.missingLead || s.staffing.missingAssistant).length;
  if (thieu === 0) return null;

  const chu = thieu === tong ? (tong === 1 ? "Buổi học này" : `Cả ${tong} buổi`) : `${thieu} trong ${tong} buổi`;
  if (thieuChinh === thieu && thieuTro === thieu) return `${chu} chưa có Giảng viên chính và Trợ giảng.`;
  if (thieuChinh === thieu && thieuTro === 0) return `${chu} chưa có Giảng viên chính.`;
  if (thieuTro === thieu && thieuChinh === 0) return `${chu} chưa có Trợ giảng.`;
  return `${thieuChinh} buổi chưa có Giảng viên chính, ${thieuTro} buổi chưa có Trợ giảng.`;
}
