"use client";

import { ErrorState } from "@/components/ui/states";
import { useShellSession } from "@/lib/shell-session";
import { KHUNG_HEP } from "@/lib/page-width";

/** Trang cần `me` mà `/v1/me` hỏng: lỗi hiện trong shell, thử lại tải lại `me`. */
export function MeFailed() {
  const { error, reload } = useShellSession();
  return (
    <main className={`${KHUNG_HEP} py-4`}>
      <ErrorState message={error?.message ?? "Không tải được thông tin tài khoản."} onRetry={reload} />
    </main>
  );
}
