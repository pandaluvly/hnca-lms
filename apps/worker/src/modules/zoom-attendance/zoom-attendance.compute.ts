// Tính điểm danh từ các khoảng có mặt: hợp các khoảng chồng nhau, cắt trong cửa sổ tính của buổi, rồi xếp present / late /
// absent. Hàm thuần — không DB, không đồng hồ.
//
// Quy tắc (Panda chốt 08/10, `.ai/DC-zoom-buoc-1.md` QĐ4; cửa sổ theo giờ học trên lịch: `.ai/DC-zoom-t5-diem-danh.md`):
//   - Cửa sổ tính = giao của giờ học trên lịch [session_date, session_date + duration_minutes] với phòng thực
//     [actual_started_at, actual_ended_at] (`attendanceWindowOf`): phòng mở sớm hay đóng muộn không kéo dài cửa sổ; host vào
//     muộn hoặc kết thúc sớm thì cửa sổ co theo phòng thực. Giao rỗng (phòng nằm hoàn toàn ngoài lịch) hoặc lịch không dùng
//     được ⇒ dùng nguyên cửa sổ phòng thực. Phần khoảng nằm ngoài cửa sổ không tính.
//   - Có mặt đủ khi tổng thời gian hợp ≥ presentPercent % thời lượng cửa sổ (so bằng số nguyên, không số thực).
//   - `late` khi có mặt đủ NHƯNG lần vào đầu cách mốc bắt đầu của cửa sổ QUÁ lateAfterMs (đúng bằng ngưỡng vẫn là `present`).
//   - Dưới ngưỡng ⇒ `absent` (vẫn lưu số phút đã ở trong cửa sổ).
//   - Khoảng chưa có giờ rời (`leaveMs = null`) kéo tới hết cửa sổ: meeting kết thúc là mọi người rời phòng.

export type ComputedAttendanceStatus = "present" | "late" | "absent";

export interface PresenceInterval {
  readonly joinMs: number;
  /** `null` = chưa có giờ rời. */
  readonly leaveMs: number | null;
}

export interface AttendanceWindow {
  readonly startMs: number;
  readonly endMs: number;
}

export interface AttendanceThresholds {
  /** Phần trăm tối thiểu của thời lượng cửa sổ tính để có mặt (nguyên, 1..100). */
  readonly presentPercent: number;
  /** Lần vào đầu muộn hơn mốc bắt đầu của cửa sổ tính quá ngần này (ms) thì `late`. */
  readonly lateAfterMs: number;
}

export interface ComputedAttendance {
  readonly status: ComputedAttendanceStatus;
  /** Số phút (làm tròn xuống) trong phòng, đã hợp và cắt trong cửa sổ. */
  readonly minutes: number;
  /** Tổng ms đã hợp và cắt trong cửa sổ. */
  readonly coveredMs: number;
}

/** Cửa sổ dùng được: hai mốc hữu hạn và độ dài > 0. */
export function isUsableWindow(window: AttendanceWindow): boolean {
  return Number.isFinite(window.startMs) && Number.isFinite(window.endMs) && window.endMs > window.startMs;
}

/**
 * Cửa sổ tính của buổi: giao của phòng thực `room` với giờ học trên lịch `scheduled` — bắt đầu = mốc muộn hơn trong hai mốc bắt
 * đầu, kết thúc = mốc sớm hơn trong hai mốc kết thúc. Giao không dùng được (phòng nằm hoàn toàn ngoài lịch, chỉ chạm mép lịch,
 * hoặc lịch thiếu mốc) ⇒ trả nguyên `room`. Người gọi bảo đảm `room` dùng được.
 */
export function attendanceWindowOf(room: AttendanceWindow, scheduled: AttendanceWindow): AttendanceWindow {
  const overlap = { startMs: Math.max(room.startMs, scheduled.startMs), endMs: Math.min(room.endMs, scheduled.endMs) };
  return isUsableWindow(overlap) ? overlap : room;
}

/**
 * Hợp các khoảng chồng nhau rồi cắt trong cửa sổ. Trả các đoạn rời nhau theo thứ tự, mỗi đoạn dài > 0, kèm mốc vào đầu
 * (đã cắt) — `undefined` khi không có khoảng nào chạm cửa sổ.
 */
export function mergeIntervals(
  intervals: readonly PresenceInterval[],
  window: AttendanceWindow,
): { segments: ReadonlyArray<readonly [number, number]>; firstJoinMs: number | undefined } {
  const clipped: Array<[number, number]> = [];
  for (const interval of intervals) {
    if (!Number.isFinite(interval.joinMs)) continue;
    const leave = interval.leaveMs === null || !Number.isFinite(interval.leaveMs) ? window.endMs : interval.leaveMs;
    const from = Math.max(interval.joinMs, window.startMs);
    const to = Math.min(leave, window.endMs);
    if (to > from) clipped.push([from, to]);
  }
  clipped.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const segments: Array<[number, number]> = [];
  for (const [from, to] of clipped) {
    const last = segments[segments.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else segments.push([from, to]);
  }
  return { segments, firstJoinMs: segments[0]?.[0] };
}

export function computeAttendance(
  intervals: readonly PresenceInterval[],
  window: AttendanceWindow,
  thresholds: AttendanceThresholds,
): ComputedAttendance {
  if (!isUsableWindow(window)) throw new RangeError("zoom attendance: cửa sổ buổi không dùng được");
  const { segments, firstJoinMs } = mergeIntervals(intervals, window);
  let coveredMs = 0;
  for (const [from, to] of segments) coveredMs += to - from;
  const minutes = Math.floor(coveredMs / 60_000);
  const windowMs = window.endMs - window.startMs;
  // coveredMs / windowMs ≥ percent / 100 ⇔ coveredMs × 100 ≥ percent × windowMs (số nguyên, không sai số thực).
  const attended = coveredMs * 100 >= thresholds.presentPercent * windowMs;
  if (!attended || firstJoinMs === undefined) return { status: "absent", minutes, coveredMs };
  const late = firstJoinMs - window.startMs > thresholds.lateAfterMs;
  return { status: late ? "late" : "present", minutes, coveredMs };
}
