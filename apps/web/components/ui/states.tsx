"use client";

import type { ReactNode } from "react";
import { AlertCircle, CheckCircle2, Lock } from "lucide-react";
import { useSignOut } from "@/lib/use-sign-out";
import { cn } from "@/lib/utils";
import { Skeleton } from "./skeleton";

/**
 * Bốn trạng thái không-vui (`SPEC-web-ui §6`) — phần bắt buộc, không phải tô điểm.
 * Gom vào một chỗ để mọi màn hình xử lý GIỐNG NHAU, thay vì mỗi màn tự chế.
 */

/**
 * Đang tải — skeleton nói trước hình dạng nội dung, không phải spinner vô nghĩa.
 * `hn-hien-tre` giữ nó vô hình trong `--motion-duration-slow` đầu: tải nhanh hơn ngưỡng thì người dùng
 * không thấy khối xám chớp lên rồi biến mất.
 */
export function LoadingState() {
  return (
    <div className="hn-hien-tre space-y-3" aria-busy="true" aria-live="polite">
      <span className="sr-only">Đang tải…</span>
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-[180px] w-full rounded-[var(--radius-lg)]" />
      <Skeleton className="h-4 w-24" />
    </div>
  );
}

export function MyCohortsLoadingState() {
  return (
    <div className="hn-hien-tre space-y-4" aria-busy="true" aria-live="polite">
      <span className="sr-only">Đang tải lớp của tôi…</span>
      <Skeleton className="h-7 w-44" />
      <Skeleton className="h-4 w-64" />
      <div className="space-y-3">
        <Skeleton className="h-28 w-full rounded-[var(--radius-lg)]" />
        <Skeleton className="h-28 w-full rounded-[var(--radius-lg)]" />
      </div>
    </div>
  );
}

export function CohortHomeLoadingState() {
  return (
    <div className="hn-hien-tre space-y-5" aria-busy="true" aria-live="polite">
      <span className="sr-only">Đang tải trang lớp…</span>
      <Skeleton className="h-20 w-full rounded-[var(--radius-lg)]" />
      <Skeleton className="h-7 w-2/3" />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(220px,1fr)]">
        <Skeleton className="h-52 w-full rounded-[var(--radius-lg)]" />
        <Skeleton className="h-40 w-full rounded-[var(--radius-lg)]" />
      </div>
    </div>
  );
}

export function StaffSessionsLoadingState() {
  return (
    <div className="hn-hien-tre space-y-4" aria-busy="true" aria-live="polite">
      <span className="sr-only">Đang tải buổi học…</span>
      <Skeleton className="h-8 w-3/4" />
      <Skeleton className="h-4 w-32" />
      <div className="space-y-0 rounded-[var(--radius-lg)] border p-3">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full border-t pt-3" />
        <Skeleton className="h-16 w-full border-t pt-3" />
      </div>
    </div>
  );
}

/**
 * `<main>` của nhánh đã có dữ liệu: mờ vào bằng `hn-vao-khoi` khi thay `LoadingState`.
 * Là component riêng (khác `<main>` thường của nhánh loading) để React dựng phần tử mới và
 * animation chạy đúng lúc dữ liệu về, không phải lúc đổi route.
 */
export function ReadyMain({ className, ...props }: React.HTMLAttributes<HTMLElement>) {
  return <main className={cn("hn-vao-khoi", className)} {...props} />;
}

/**
 * Rỗng thật (`SPEC-giao-dien-phase1 §3.6`): khối căn trái nền `--color-surface-page` đặt trong thẻ, không để người dùng đứng
 * im — có hành động thì kèm hành động.
 */
export function EmptyState({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="hn-hien-len rounded-[var(--radius)] bg-background p-4 text-left">
      <p className="kieu-than-strong text-foreground">{title}</p>
      {description === undefined ? null : <p className="kieu-body-admin mt-1 max-w-[42ch] text-text-secondary">{description}</p>}
      {action ? <div className="mt-3 flex justify-start">{action}</div> : null}
    </div>
  );
}

/**
 * Thành công sau một thao tác lớn (nộp bài, điểm danh…) — cùng khuôn với `EmptyState`/`ErrorState`:
 * nói ĐÃ XONG GÌ, kèm hành động kế tiếp nếu có. `role="status"` để trình đọc màn hình thông báo
 * mà không ngắt lời đang đọc. Thông báo ngắn nằm giữa trang thì dùng `InlineAlert tone="success"`.
 */
export function SuccessState({
  title,
  description,
  action,
  className,
}: {
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div role="status" className={cn("hn-hien-len rounded-[var(--radius)] bg-success-fill p-4", className)}>
      <p className="kieu-than-strong flex items-center gap-2 text-success-ink">
        <CheckCircle2 aria-hidden="true" className="size-4 shrink-0" />
        {title}
      </p>
      {description === undefined ? null : <div className="kieu-body-admin mt-1 break-words text-foreground">{description}</div>}
      {action ? <div className="mt-3 flex justify-start">{action}</div> : null}
    </div>
  );
}

/**
 * Lỗi — nói ĐƯỢC GÌ và LÀM GÌ TIẾP, không đổ stack ra màn hình.
 * `role="alert"` để trình đọc màn hình thông báo ngay.
 */
export function ErrorState({ title = "Không tải được dữ liệu", message, onRetry }: { title?: string; message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="hn-hien-len rounded-[var(--radius)] bg-danger-fill p-4">
      <p className="kieu-than flex items-center gap-2 font-medium text-danger-ink">
        <AlertCircle aria-hidden="true" className="size-4" />
        {title}
      </p>
      <p className="kieu-body-admin mt-1.5 text-text-secondary">{message}</p>
      {onRetry ? (
        <button type="button" onClick={onRetry} className="mt-3 inline-flex min-h-11 min-w-11 items-center justify-center kieu-body-admin font-medium text-primary underline">
          Thử lại
        </button>
      ) : null}
    </div>
  );
}

/**
 * 403 — phiên hợp lệ, nhưng tài khoản thiếu role route yêu cầu (`RbacGuard`).
 *
 * VÌ SAO TÁCH KHỎI `ErrorState`: hai thứ khác hẳn nhau về *việc người dùng làm
 * tiếp*. Lỗi mạng/máy chủ thì "Thử lại" là hành động đúng. 403 thì **không** —
 * cùng tài khoản đó bấm lại vẫn 403, nên nút Thử lại là lời hứa suông và màn
 * hình thành ngõ cụt. Ca thật 2026-09-08: tài khoản `super_admin` mở web, thấy
 * "API trả 403." kèm nút Thử lại bấm mãi không được.
 *
 * Lối thoát ở đây là ĐỔI TÀI KHOẢN, nên hành động phải là đăng xuất — dùng lại
 * đúng `signOut` của `AppShell` (D9, trước đó là `AppHeader`), không tự gọi
 * endpoint auth lần thứ hai.
 */
export function ForbiddenState({
  message,
  title = "Tài khoản này chưa vào được",
  children,
}: {
  message: string;
  /** Tiêu đề thay cho câu mặc định, khi trang biết rõ vì sao tài khoản bị chặn. */
  title?: string;
  /** Lối đi đúng vai (vd link về khu của vai), hiện trên nút đăng xuất. */
  children?: ReactNode;
}) {
  const { signOutNow, pending, error } = useSignOut();
  return (
    <div role="alert" className="hn-hien-len rounded-[var(--radius)] bg-secondary p-4">
      <p className="kieu-than flex items-center gap-2 font-medium">
        <Lock aria-hidden="true" className="size-4" />
        {title}
      </p>
      <p className="kieu-body-admin mt-1.5 text-text-secondary">{message}</p>
      {children ?? null}
      <button
        type="button"
        onClick={signOutNow}
        disabled={pending}
        className="mt-3 inline-flex min-h-11 min-w-11 items-center justify-center kieu-body-admin font-medium text-primary underline disabled:text-text-on-disabled"
      >
        {pending ? "Đang đăng xuất…" : "Đăng xuất để đổi tài khoản"}
      </button>
      {/* Đăng xuất hỏng thì PHẢI nói ra: đây là lối thoát duy nhất của màn này,
          im lặng ở đây nghĩa là người dùng kẹt lại mà không hiểu vì sao. */}
      {error !== null ? <p className="kieu-body-admin mt-2 text-danger-ink">{error}</p> : null}
    </div>
  );
}
