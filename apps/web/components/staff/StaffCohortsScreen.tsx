"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { PageHeader } from "@/components/ui/page-header";
import { ApiError, getStaffCohorts } from "@/lib/api";
import { laQuanTri } from "@/lib/roles";
import { demLopTheoTrangThai } from "@/lib/staff-cohort-order";
import { meAsSettled, useShellSession } from "@/lib/shell-session";
import { useAsync } from "@/lib/use-async";
import { StaffCohortList } from "./StaffCohortList";
import { KHUNG_HEP } from "@/lib/page-width";

/**
 * Màn danh sách lớp của staff — khung dùng chung cho `/giang-vien` và `/quan-tri`.
 *
 * `me` lấy từ `ShellLayout` (§4.1a: vào thẳng bằng bookmark phải chạy — layout tự tải `me`,
 * không trông vào state của màn trước).
 */
export function StaffCohortsScreen({
  eyebrow,
  title,
  basePath,
  emptyTitle,
  emptyDescription,
  forbiddenMessage,
  adminGateMessage,
}: {
  /** Dòng nhỏ trên tiêu đề của Thẻ đầu trang (vd "Quản trị"). */
  eyebrow?: string;
  /** Tiêu đề Thẻ đầu trang; phụ đề là số lớp theo trạng thái. */
  title: string;
  basePath: "/giang-vien" | "/quan-tri";
  emptyTitle: string;
  emptyDescription: string;
  forbiddenMessage: string;
  /** Cổng vai (§5.2 mục 0) — chỉ nhánh `/quan-tri` truyền. Xem `StaffSessionsScreen`. */
  adminGateMessage?: string;
}) {
  const router = useRouter();
  const session = useShellSession();
  // Khoá theo việc đã có `me` hay chưa: `/v1/me` hỏng rồi tải lại được thì màn tự tải lại.
  const state = useAsync(`staff-cohorts:${basePath}:${session.me === null ? "chua-co-me" : "co-me"}`, async () => {
    // `allSettled` + chọn lỗi tuần tự, cùng lý do như màn chi tiết: `Promise.all`
    // reject theo cái hỏng TRƯỚC, nên ca `/v1/me` 401 + R-16 403 sẽ là ĐUA TIMING
    // giữa mục 1 và mục 2. Xác suất thấp (hết phiên thì thường cả hai cùng 401),
    // nhưng để hai màn của cùng một nhánh xử khác nhau là mời lỗi quay lại.
    //
    // `me` do `ShellLayout` tải. Không có cổng vai: `/v1/me` hỏng (khác 401) KHÔNG được
    // làm hỏng cả màn — nó chỉ cấp tên cho header (§5.2 mục 5). CÓ cổng vai: `me`
    // hỏng là màn lỗi. Xem lý do đầy đủ ở `StaffSessionsScreen` (S-30).
    const [cohortsKq] = await Promise.allSettled([getStaffCohorts()]);
    const meKq = meAsSettled(session, adminGateMessage !== undefined);

    // MỤC 1 — 401 thắng mọi nhánh khác.
    for (const kq of [meKq, cohortsKq]) {
      if (kq.status === "rejected" && kq.reason instanceof ApiError && kq.reason.kind === "unauthorized")
        throw kq.reason;
    }
    // MỤC 5 rồi MỤC 0 — cổng vai chạy TRƯỚC khi xét R-16. `/v1/me` hỏng ở nhánh
    // có cổng vai ⇒ màn lỗi, KHÔNG suy ra 403 (S-30).
    if (adminGateMessage !== undefined) {
      if (meKq.status === "rejected") throw meKq.reason;
      const me = meKq.status === "fulfilled" ? meKq.value : null;
      if (me === null || !laQuanTri(me.roles)) throw new ApiError(403, "forbidden", adminGateMessage);
    }

    // MỤC 2 — R-16 403 ⇒ thiếu vai staff. Câu chữ do màn hình chọn (§6.2).
    if (cohortsKq.status === "rejected") {
      if (cohortsKq.reason instanceof ApiError && cohortsKq.reason.kind === "forbidden")
        throw new ApiError(403, "forbidden", forbiddenMessage);
      throw cohortsKq.reason;
    }
    return { cohorts: cohortsKq.value };
  });

  // `/v1/me` hỏng ở màn có cổng vai: thử lại phải tải lại cả `me`.
  const retry = () => {
    if (session.me === null) session.reload();
    state.reload();
  };

  useEffect(() => {
    // 401 THẮNG mọi nhánh khác (§5.2 luật ưu tiên mục 1).
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  if (state.status === "loading")
    return (
      <main className={`${KHUNG_HEP} py-4`}>
        <LoadingState />
      </main>
    );

  if (state.status === "error")
    return (
      <main className={`${KHUNG_HEP} py-4`}>
        {state.forbidden ? (
          // KHÔNG có nút "Thử lại": cùng tài khoản bấm lại vẫn 403 (§6.2).
          <ForbiddenState message={state.message} />
        ) : (
          <ErrorState message={state.message} onRetry={retry} />
        )}
      </main>
    );

  const { cohorts } = state.data;

  return (
    <ReadyMain className={`${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`}>
      <PageHeader eyebrow={eyebrow} title={title} subtitle={demLopTheoTrangThai(cohorts)} />
      <StaffCohortList
        cohorts={cohorts}
        basePath={basePath}
        emptyTitle={emptyTitle}
        emptyDescription={emptyDescription}
      />
    </ReadyMain>
  );
}
