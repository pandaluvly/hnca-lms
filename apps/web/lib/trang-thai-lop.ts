/**
 * Trạng thái lớp live và số buổi đã học theo GIỜ THẬT của máy, cho màn học viên. API đã trả trạng thái suy từ giờ lúc
 * tải; màn mở lâu thì đồng hồ đi tiếp, nên màn tính lại từ danh sách buổi đang có cùng công thức dùng chung
 * (`@hnca/shared`), để buổi vừa kết thúc chuyển sang "đã học" mà không cần tải lại.
 */

import { effectiveCohortStatus, sessionHasEnded, sessionTimeFlags, type CohortSessionCounts } from "@hnca/shared";
import { isSelfPaced } from "./delivery-mode";
import type { CohortSession } from "./schemas";

/**
 * Định nghĩa duy nhất của "buổi đã kết thúc" ở màn học viên: không huỷ và đã qua `end_time` theo đồng hồ `now`. Lịch
 * học, JIT, trang chi tiết buổi, thẻ "Buổi đã học gần nhất" và các bộ đếm đều cùng một luật thời gian này.
 */
export function buoiDaKetThuc(session: { status: string; end_time: string }, now: Date): boolean {
  return sessionHasEnded({ status: session.status, endTime: session.end_time }, now);
}

function daKetThuc(session: CohortSession, now: Date): boolean {
  return buoiDaKetThuc(session, now);
}

function daBatDau(session: CohortSession, now: Date): boolean {
  return session.status === "live" || daKetThuc(session, now) || sessionTimeFlags({ sessionDate: session.session_date, endTime: session.end_time }, now).started;
}

/** Đếm buổi không bị huỷ của lớp theo giờ `now`. */
export function demBuoiTheoGio(sessions: readonly CohortSession[], now: Date): CohortSessionCounts {
  const conHieuLuc = sessions.filter((session) => session.status !== "cancelled");
  return {
    total: conHieuLuc.length,
    started: conHieuLuc.filter((session) => daBatDau(session, now)).length,
    ended: conHieuLuc.filter((session) => daKetThuc(session, now)).length,
  };
}

/** Trạng thái lớp cho nhãn: lớp tự học giữ nguyên cột (không có buổi theo lịch). */
export function trangThaiLopTheoGio(
  cohort: { status: string; delivery_mode: string },
  sessions: readonly CohortSession[],
  now: Date,
): string {
  return isSelfPaced(cohort) ? cohort.status : effectiveCohortStatus(cohort.status, demBuoiTheoGio(sessions, now));
}

/** "Đã học x/y" của lớp live: không dưới tiến độ API trả, không dưới số buổi đã diễn ra, không quá tổng số bài. */
export function soBuoiDaHoc(progress: { lessons_completed: number; lessons_total: number }, sessions: readonly CohortSession[], now: Date): number {
  return Math.min(Math.max(progress.lessons_completed, demBuoiTheoGio(sessions, now).ended), progress.lessons_total);
}

/** Buổi đã diễn ra gần nhất (không tính buổi huỷ), hoặc `null` khi chưa có buổi nào xong. */
export function buoiDaHocGanNhat(sessions: readonly CohortSession[], now: Date): CohortSession | null {
  const xong = sessions.filter((session) => session.status !== "cancelled" && daKetThuc(session, now));
  return xong.reduce<CohortSession | null>(
    (best, session) => (best === null || new Date(session.end_time).getTime() > new Date(best.end_time).getTime() ? session : best),
    null,
  );
}
