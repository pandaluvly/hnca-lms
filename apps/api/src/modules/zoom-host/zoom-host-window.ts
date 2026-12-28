import { ZOOM_HOST_OPEN_BEFORE_MINUTES } from "@hnca/shared";

/** Giảng viên mở được phòng sớm hơn giờ buổi chừng này (phút); cùng hằng số với tin nhắc người đứng lớp. */
export { ZOOM_HOST_OPEN_BEFORE_MINUTES };

export interface ZoomHostWindow {
  readonly opensAt: Date;
  readonly closesAt: Date;
}

/** Khung `[giờ buổi − 30′, giờ buổi + thời lượng]`, kín cả hai đầu. */
export function zoomHostWindow(sessionDate: Date, durationMinutes: number): ZoomHostWindow {
  return {
    opensAt: new Date(sessionDate.getTime() - ZOOM_HOST_OPEN_BEFORE_MINUTES * 60_000),
    closesAt: new Date(sessionDate.getTime() + durationMinutes * 60_000),
  };
}

export function isInsideZoomHostWindow(window: ZoomHostWindow, now: Date): boolean {
  const t = now.getTime();
  return t >= window.opensAt.getTime() && t <= window.closesAt.getTime();
}
