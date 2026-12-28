"use client";

import { useEffect, useState } from "react";
import { MonitorPlay, Video } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { providerSuffix } from "@/lib/format";
import { cn } from "@/lib/utils";
import { planJoin } from "@/lib/zoom-join";

/**
 * Nút vào phòng học của một buổi online, chọn theo thiết bị (`.ai/DC-zoom-t6-vao-hoc-web.md`):
 *  - link riêng của registrant Zoom + máy tính: "Vào học trên web" là nút chính, "Mở bằng app Zoom" là nút phụ;
 *  - link riêng + điện thoại: app Zoom là nút chính, "Vào học trên trình duyệt" là nút phụ;
 *  - link riêng + trình duyệt trong Zalo: không có nút web, thay bằng câu hướng dẫn mở trình duyệt, vẫn có nút app;
 *  - link khác (nhập tay, Meet, Teams) hoặc chưa biết thiết bị: một nút như trước.
 * Nút web là `<a>` thường, không phải `next/link`: trang SDK cần cách ly COOP/COEP, chỉ có ở lần tải trang đầu tiên.
 * Hai nút xếp dọc trên màn hẹp (mỗi nút đủ rộng, chữ xuống dòng trong nút) và ngang từ `sm`, cách nhau `gap-2`; `className` áp lên CẢ hai nút nên không được
 * dùng nó để bỏ padding ngang (nút sát nhau, chữ chạm mép nút).
 * `userAgent` truyền vào chỉ để test; chạy thật thì đọc `navigator.userAgent` sau khi trang đã vẽ.
 */
export function ZoomJoinActions({
  sessionId,
  meetingUrl,
  meetingProvider,
  appLabel,
  size = "lg",
  appVariant = "primary",
  className,
  userAgent,
}: {
  readonly sessionId: number;
  readonly meetingUrl: string;
  readonly meetingProvider: string | null;
  /** Nhãn nút vào phòng khi chỉ có một nút (nhãn cũ của từng màn). */
  readonly appLabel: string;
  readonly size?: "lg" | "md" | "sm";
  readonly appVariant?: "primary" | "ghost";
  readonly className?: string;
  readonly userAgent?: string;
}) {
  const [detected, setDetected] = useState("");
  useEffect(() => {
    setDetected(navigator.userAgent);
  }, []);
  const plan = planJoin({ sessionId, meetingUrl, meetingProvider, userAgent: userAgent ?? detected });

  if (plan.webHref === null && !plan.showZaloGuide) {
    // Nút ghost nằm trong cột chữ: bù đúng phần đệm ngang để chữ của nút thẳng lề với chữ phía trên.
    const leGhost = appVariant === "ghost" ? (size === "sm" ? "-ml-3" : size === "md" ? "-ml-4" : "") : "";
    return (
      <ButtonLink href={meetingUrl} target="_blank" rel="noopener noreferrer" size={size} variant={appVariant} className={cn(leGhost, className)}>
        <Video aria-hidden="true" />
        {appLabel}
      </ButtonLink>
    );
  }

  const appButton = (variant: "primary" | "secondary") => (
    <ButtonLink href={meetingUrl} target="_blank" rel="noopener noreferrer" size={size} variant={variant} className={className}>
      <Video aria-hidden="true" />
      Mở bằng app Zoom{providerSuffix(null)}
    </ButtonLink>
  );

  if (plan.showZaloGuide) {
    return (
      <div className="flex flex-col gap-2">
        <p className="kieu-body-admin text-muted-foreground">
          Zalo không mở được phòng học trên web. Bấm dấu ba chấm ở góc màn hình, chọn Mở bằng trình duyệt, rồi vào lại trang này để học trên web, hoặc mở thẳng bằng app Zoom:
        </p>
        <div>{appButton("primary")}</div>
      </div>
    );
  }

  const webLabel = plan.primary === "web" ? "Vào học trên web" : "Vào học trên trình duyệt";
  const webButton = (variant: "primary" | "secondary") => (
    <ButtonLink href={plan.webHref!} size={size} variant={variant} className={className}>
      <MonitorPlay aria-hidden="true" />
      {webLabel}
    </ButtonLink>
  );
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-start">
      {plan.primary === "web" ? (
        <>
          {webButton("primary")}
          {appButton("secondary")}
        </>
      ) : (
        <>
          {appButton("primary")}
          {webButton("secondary")}
        </>
      )}
    </div>
  );
}
