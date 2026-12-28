"use client";

/**
 * `/quan-tri` — Tổng quan của quản trị (`SPEC-giao-dien-phase1 §7.2`). Chỉ AA/SA; chưa xác minh được vai quản trị ⇒
 * cùng màn danh sách lớp của `/quan-tri/lop`, nơi cổng vai §5.2 mục 0 tự xử lý.
 */

import { AdminOverview } from "@/components/staff/AdminOverview";
import { StaffCohortsScreen } from "@/components/staff/StaffCohortsScreen";
import { PageHeader } from "@/components/ui/page-header";
import { ReadyMain } from "@/components/ui/states";
import { FORBIDDEN_QUAN_TRI, FORBIDDEN_STAFF_DANH_SACH } from "@/lib/messages";
import { laQuanTri } from "@/lib/roles";
import { useShellSession } from "@/lib/shell-session";
import { KHUNG_HEP } from "@/lib/page-width";

export default function QuanTriPage() {
  const { me } = useShellSession();
  if (me === null || !laQuanTri(me.roles)) {
    return (
      <StaffCohortsScreen
        eyebrow="Quản trị"
        title="Lớp"
        basePath="/quan-tri"
        // Admin thấy RỖNG nghĩa là hệ thống chưa có lớp nào — khác hẳn ý nghĩa của
        // màn rỗng bên `/giang-vien` ("chưa được phân công").
        emptyTitle="Chưa có lớp nào trong hệ thống"
        emptyDescription="Lớp được tạo qua API; màn khai sinh lớp trên web chưa làm."
        forbiddenMessage={FORBIDDEN_STAFF_DANH_SACH}
        adminGateMessage={FORBIDDEN_QUAN_TRI}
      />
    );
  }
  return (
    <ReadyMain className={`${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`}>
      <PageHeader eyebrow="Quản trị" title="Tổng quan" />
      <AdminOverview />
    </ReadyMain>
  );
}
