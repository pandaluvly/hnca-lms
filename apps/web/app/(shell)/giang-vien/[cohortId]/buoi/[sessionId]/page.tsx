"use client";

/**
 * `/giang-vien/[cohortId]/buoi/[sessionId]` — trang một buổi cho giảng viên.
 *
 * KHÔNG truyền `renderAction`, `renderStaffing`, `renderBaiTap` ⇒ không có nút [Mở buổi ngay], nhân sự chỉ xem,
 * không có gợi ý học bù. Đó là sự thật CẤU TRÚC, không phải một cờ `if` ai đó lật nhầm: các phần đó chỉ tồn tại ở
 * nhánh nào cắm chúng vào (`/quan-tri/[cohortId]/buoi/[sessionId]`). Mở buổi "không phải việc của giảng viên".
 *
 * Hạn nộp và ô bắt buộc do `StaffSessionPage` vẽ cho cả hai khu.
 */

import { use } from "react";
import { StaffSessionPage } from "@/components/staff/StaffSessionPage";
import { FORBIDDEN_GIANG_VIEN, FORBIDDEN_STAFF_DANH_SACH } from "@/lib/messages";

export default function GiangVienSessionPage({ params }: { params: Promise<{ cohortId: string; sessionId: string }> }) {
  const { cohortId, sessionId } = use(params);
  return (
    <StaffSessionPage
      cohortId={cohortId}
      sessionId={sessionId}
      basePath="/giang-vien"
      selfPacedLayout
      forbiddenMessage={FORBIDDEN_GIANG_VIEN}
      forbiddenRoleMessage={FORBIDDEN_STAFF_DANH_SACH}
    />
  );
}
