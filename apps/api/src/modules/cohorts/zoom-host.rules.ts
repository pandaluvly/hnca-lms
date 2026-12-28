import { HncaException } from "../../common/exceptions/hnca.exception";

/** Khoảng đệm hai đầu một buổi Zoom: một host không dạy hai buổi cách nhau dưới mức này. */
export const ZOOM_HOST_BUFFER_MINUTES = 15;

/** Buổi Zoom đang chiếm host trong khoảng giờ được hỏi. */
export interface ZoomConflictRecord {
  sessionId: bigint;
  cohortCode: string;
  sessionDate: Date;
}

export interface ZoomTimeWindow {
  startAt: Date;
  durationMinutes: number;
}

/** Hai buổi chồng nhau khi khoảng [bắt đầu, kết thúc] của buổi này, nới `ZOOM_HOST_BUFFER_MINUTES` mỗi đầu, cắt khoảng buổi kia. */
export function zoomWindowsConflict(a: ZoomTimeWindow, b: ZoomTimeWindow): boolean {
  const bufferMs = ZOOM_HOST_BUFFER_MINUTES * 60_000;
  const aStart = a.startAt.getTime() - bufferMs;
  const aEnd = a.startAt.getTime() + a.durationMinutes * 60_000 + bufferMs;
  const bStart = b.startAt.getTime();
  const bEnd = b.startAt.getTime() + b.durationMinutes * 60_000;
  return bStart < aEnd && bEnd > aStart;
}

function formatVietnamTime(date: Date): string {
  const parts = new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")} ${get("hour")}:${get("minute")}`;
}

export function zoomLicenseConflict(conflict: ZoomConflictRecord): HncaException {
  return new HncaException({
    code: "ZOOM_LICENSE_CONFLICT",
    message: `Trùng giờ với buổi ${conflict.cohortCode} lúc ${formatVietnamTime(conflict.sessionDate)} — cần thêm license Zoom.`,
    details: { conflicting_session_id: conflict.sessionId.toString() },
  });
}

export function zoomLicenseConflictWithinRequest(): HncaException {
  return new HncaException({
    code: "ZOOM_LICENSE_CONFLICT",
    message: "Trùng giờ với một buổi khác trong cùng yêu cầu — cần thêm license Zoom.",
  });
}
