"use client";

import type { ReactNode } from "react";
import { ButtonLink, Button } from "@/components/ui/button";
import { getSessionHostState } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { useAsync } from "@/lib/use-async";
import { staffWebJoinPath } from "@/lib/zoom-join";

/** Trang dạy là trang tĩnh có COOP/COEP riêng; phải vào bằng full page load, nên là `<a href>` thường. */
export function teachingPageHref(sessionId: number): string {
  return `/zoom/day.html?buoi=${encodeURIComponent(String(sessionId))}`;
}

/**
 * "Bắt đầu dạy" cho một buổi Zoom do LMS tạo. Chỉ hiện khi API nói người này phụ trách buổi và buổi có phòng;
 * trước giờ mở thì tắt kèm giờ mở, sau giờ kết thúc thì ẩn. Mọi lỗi (kể cả 403) ⇒ không hiện gì.
 * Chỉ giảng viên chính (và admin) làm host. Trợ giảng và kỹ thuật viên (`mode = "participant"`) thấy "Vào phòng hỗ trợ":
 * vào như người tham gia, giảng viên chính nâng họ làm đồng chủ trì.
 * `fallback` (nếu có) hiện khi API trả lời xong mà người này không có nút để bấm (lỗi, không phụ trách buổi, buổi
 * không có phòng Zoom do LMS tạo); trong lúc đang hỏi API thì không hiện gì.
 */
export function StartTeachingButton({
  sessionId,
  now,
  timeZone,
  fallback = null,
}: {
  sessionId: number;
  now: Date;
  timeZone: string;
  fallback?: ReactNode;
}) {
  const state = useAsync(`host-state:${sessionId}`, () => getSessionHostState(sessionId));
  if (state.status === "loading") return null;
  if (state.status !== "ready" || !state.data.enabled) return <>{fallback}</>;
  const { opensAt, closesAt, mode } = state.data;
  const label = mode === "host" ? "Bắt đầu dạy" : "Vào phòng hỗ trợ";
  const href = mode === "host" ? teachingPageHref(sessionId) : staffWebJoinPath(sessionId);
  if (now.getTime() > new Date(closesAt).getTime()) return null;
  if (now.getTime() < new Date(opensAt).getTime()) {
    return (
      <div className="mt-3">
        {/* `aria-disabled`: nút vẫn nhận focus để trình đọc màn hình đọc được lý do ngay dưới; bấm không làm gì. */}
        <Button size="lg" className="w-full sm:w-auto" aria-disabled="true" aria-describedby={`phong-chua-mo-${sessionId}`}>{label}</Button>
        <p id={`phong-chua-mo-${sessionId}`} className="mt-1 kieu-body-admin text-muted-foreground">Phòng mở lúc {formatTime(opensAt, timeZone)}.</p>
      </div>
    );
  }
  return <ButtonLink href={href} size="lg" className="mt-3 w-full sm:w-auto">{label}</ButtonLink>;
}
