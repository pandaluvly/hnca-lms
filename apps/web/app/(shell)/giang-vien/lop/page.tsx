"use client";

import { StaffCohortsScreen } from "@/components/staff/StaffCohortsScreen";
import { FORBIDDEN_STAFF_DANH_SACH } from "@/lib/messages";

export default function GiangVienCohortsPage() {
  return <StaffCohortsScreen
    title="Lớp tôi dạy"
    basePath="/giang-vien"
    emptyTitle="Anh/chị chưa được phân công lớp nào"
    emptyDescription="Khi quản trị viên gán anh/chị vào một lớp, lớp đó sẽ hiện ở đây."
    forbiddenMessage={FORBIDDEN_STAFF_DANH_SACH}
  />;
}
