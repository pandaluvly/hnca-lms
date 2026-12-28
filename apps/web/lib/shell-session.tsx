"use client";

import { createContext, useContext, useEffect } from "react";
import type { MeProfile } from "./schemas";

/**
 * Phiên đăng nhập mà layout `app/(shell)/layout.tsx` tải MỘT lần và chia cho mọi trang trong shell.
 *
 * `me === null` nghĩa là `/v1/me` hỏng (khác 401 — 401 đã đưa người dùng về `/dang-nhap` trước khi
 * trang nào được dựng), kèm `error` là lỗi gốc. Trang nào cần `me` để hoạt động thì tự hiện lỗi
 * (`MeFailed`); trang chỉ cần `me` cho tên và nav thì vẫn chạy với `me === null`.
 */
export type ShellSession = {
  readonly me: MeProfile | null;
  readonly error: Error | null;
  /** Tải lại `me` mà không dỡ các trang đang mở khi đã có dữ liệu. */
  readonly reload: () => void;
  /** `soLop`: số lớp của học viên, kèm theo khi trang đã có danh sách lớp. */
  readonly reportCohortDeliveryMode: (cohortId: string, mode: string, soLop?: number) => void;
};

export const ShellSessionContext = createContext<ShellSession | null>(null);

export function useShellSession(): ShellSession {
  const session = useContext(ShellSessionContext);
  if (session === null) throw new Error("useShellSession phải được gọi dưới layout của shell (app/(shell)/layout.tsx)");
  return session;
}

/**
 * Trang lớp báo `delivery_mode` để nhãn nav "Lịch học"/"Bài học" đúng ngay trên shell dùng chung, và
 * số lớp của học viên để nav có lối về "Lớp của tôi" khi học từ 2 lớp trở lên.
 */
export function useReportCohortDeliveryMode(cohortId: string, mode: string | null, soLop?: number | null): void {
  const { reportCohortDeliveryMode } = useShellSession();
  useEffect(() => {
    if (mode !== null) reportCohortDeliveryMode(cohortId, mode, soLop ?? undefined);
  }, [cohortId, mode, soLop, reportCohortDeliveryMode]);
}

/** `me` dưới dạng kết quả `allSettled`, cho các màn staff đang xếp thứ tự ưu tiên lỗi theo ba/bốn kết quả. */
export function meAsSettled(session: ShellSession, strict: boolean): PromiseSettledResult<MeProfile | null> {
  if (session.me !== null) return { status: "fulfilled", value: session.me };
  if (strict) return { status: "rejected", reason: session.error ?? new Error("Không tải được thông tin tài khoản.") };
  return { status: "fulfilled", value: null };
}
