"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { LoadingState } from "@/components/ui/states";
import { ApiError, getMe } from "@/lib/api";
import { cohortIdFromPathname } from "@/lib/nav";
import { loginHref } from "@/lib/return-path";
import type { MeProfile } from "@/lib/schemas";
import { ShellSessionContext, type ShellSession } from "@/lib/shell-session";
import { useAsync } from "@/lib/use-async";
import { AppShell } from "./AppShell";

type MeResult = { readonly me: MeProfile } | { readonly me: null; readonly error: Error };

/** 401 ném ra để layout đưa về `/dang-nhap?next=…`; lỗi khác đi tiếp như dữ liệu để trang tự chọn nghiêm ngặt hay dung sai. */
async function loadMe(): Promise<MeResult> {
  try {
    return { me: await getMe() };
  } catch (error) {
    if (error instanceof ApiError && error.kind === "unauthorized") throw error;
    return { me: null, error: error instanceof Error ? error : new Error(String(error)) };
  }
}

/**
 * Khung dùng chung cho mọi trang sau đăng nhập. Nằm trên `page` nên đổi trang không dựng lại
 * topbar và nav; `me` tải một lần ở đây.
 */
export function ShellLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname() ?? "/";
  const meState = useAsync("shell-me", loadMe);
  const [reported, setReported] = useState<{ readonly cohortId: string; readonly mode: string; readonly soLop: number } | null>(null);
  const reportCohortDeliveryMode = useCallback((cohortId: string, mode: string, soLop?: number) => {
    setReported((current) => {
      const lop = soLop ?? (current?.cohortId === cohortId ? current.soLop : 0);
      return current?.cohortId === cohortId && current.mode === mode && current.soLop === lop ? current : { cohortId, mode, soLop: lop };
    });
  }, []);
  const reload = meState.reload;

  useEffect(() => {
    // Mang theo trang đang mở (kể cả query) để đăng nhập xong quay lại đúng chỗ.
    if (meState.status === "error" && meState.unauthorized) {
      router.replace(loginHref(`${window.location.pathname}${window.location.search}`));
    }
  }, [meState, router]);

  const result = meState.status === "ready" ? meState.data : null;
  const session = useMemo<ShellSession | null>(
    () =>
      result === null
        ? null
        : { me: result.me, error: "error" in result ? result.error : null, reload, reportCohortDeliveryMode },
    [result, reload, reportCohortDeliveryMode],
  );

  if (session === null) {
    // `loading`, hoặc 401 đang chuyển về `/dang-nhap`. Lỗi khác 401 của `useAsync` không xảy ra vì `loadMe` đã nuốt.
    return (
      <main className="mx-auto max-w-[var(--hnca-khung-dt)] p-4 sm:max-w-[640px] sm:px-6 lg:max-w-[768px]">
        <LoadingState />
      </main>
    );
  }

  const reportedHere = reported !== null && reported.cohortId === cohortIdFromPathname(pathname) ? reported : null;
  const cohortDeliveryMode = reportedHere?.mode ?? null;
  return (
    <ShellSessionContext.Provider value={session}>
      <AppShell hoTen={session.me?.ho_ten ?? null} roles={session.me?.roles ?? []} cohortDeliveryMode={cohortDeliveryMode} soLopHocVien={reportedHere?.soLop ?? 0} coQuyenThuVien={session.me?.co_quyen_thu_vien ?? false}>
        {children}
      </AppShell>
    </ShellSessionContext.Provider>
  );
}
