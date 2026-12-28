"use client";

/** `/quan-tri/lop` — danh sách mọi lớp (`SPEC-web-ui-staff §5.1`, `SPEC-giao-dien-phase1 §7.1`). Chỉ AA/SA; cổng vai §5.2 mục 0 nằm trong `StaffCohortsScreen`. */

import { StaffCohortsScreen } from "@/components/staff/StaffCohortsScreen";
import { FORBIDDEN_QUAN_TRI, FORBIDDEN_STAFF_DANH_SACH } from "@/lib/messages";

export default function QuanTriLopPage() {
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
