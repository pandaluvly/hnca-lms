"use client";

/**
 * `/giang-vien/[cohortId]` — lịch buổi, **CHỈ ĐỌC** (`SPEC-web-ui-staff §5.2`); mỗi buổi là một link tới
 * `/giang-vien/[cohortId]/buoi/[sessionId]`.
 *
 * Nút [Mở buổi ngay] không nằm ở khu giảng viên: Panda chốt §2 Q3 — mở buổi *"không phải việc của giảng viên"*.
 */

import { use } from "react";
import { CohortKnowledgeDocuments } from "@/components/staff/KnowledgeDocumentsSection";
import { StaffSessionsScreen } from "@/components/staff/StaffSessionsScreen";
import { ZaloLinkStatusSection } from "@/components/staff/ZaloLinkStatusSection";
import { FORBIDDEN_GIANG_VIEN, FORBIDDEN_STAFF_DANH_SACH } from "@/lib/messages";

export default function GiangVienCohortPage({ params }: { params: Promise<{ cohortId: string }> }) {
  const { cohortId } = use(params);
  return (
    <StaffSessionsScreen
      cohortId={cohortId}
      basePath="/giang-vien"
      selfPacedLayout
      backHref="/giang-vien/lop"
      backLabel="Lớp tôi dạy"
      // Hai câu cho hai NGUỒN 403 khác nhau: R-39 chặn vì không có phân công ở
      // lớp này; R-16 chặn vì tài khoản thiếu vai staff. Nói gộp là nói sai lý do.
      forbiddenMessage={FORBIDDEN_GIANG_VIEN}
      forbiddenRoleMessage={FORBIDDEN_STAFF_DANH_SACH}
      studentHref={`/giang-vien/${encodeURIComponent(cohortId)}/hoc-vien`}
      documents={<CohortKnowledgeDocuments cohortId={cohortId} includeCourse={false} />}
      zaloLinkStatus={<ZaloLinkStatusSection cohortId={cohortId} />}
    />
  );
}
