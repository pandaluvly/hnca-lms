"use client";

/**
 * `/quan-tri/[cohortId]` — lịch buổi (mỗi buổi là một link tới `/quan-tri/[cohortId]/buoi/[sessionId]`), thẻ Nhân sự
 * và Cài đặt của lớp (`SPEC-giao-dien-phase1 §7.3`).
 *
 * Giống `/giang-vien/[cohortId]` ở thân trang; khác: **cổng vai** (§5.2 mục 0) và hai thẻ riêng Nhân sự, Cài đặt.
 */

import { use, useCallback, useEffect, useState } from "react";
import { CohortStaffingSection } from "@/components/staff/CohortStaffingSection";
import { CohortKnowledgeDocuments } from "@/components/staff/KnowledgeDocumentsSection";
import { StaffSessionsScreen } from "@/components/staff/StaffSessionsScreen";
import { SectionCard } from "@/components/ui/section-card";
import { ZaloGroupInviteForm } from "@/components/staff/ZaloGroupInviteForm";
import { CohortHoiBeThongToggle } from "@/components/staff/CohortHoiBeThongToggle";
import { ChungNhanAdminSection } from "@/components/chung-nhan/ChungNhanAdminSection";
import { HocBuSection } from "@/components/hoc-bu/HocBuSection";
import { RutGhiDanhSection } from "@/components/rut-ghi-danh/RutGhiDanhSection";
import { SanSangKhaiGiang } from "@/components/staff/SanSangKhaiGiang";
import { ZaloLinkStatusSection } from "@/components/staff/ZaloLinkStatusSection";
import { FORBIDDEN_GIANG_VIEN, FORBIDDEN_QUAN_TRI, FORBIDDEN_STAFF_DANH_SACH } from "@/lib/messages";
import { getCohortStaffRoster } from "@/lib/api";
import type { CohortStaffRoster } from "@/lib/schemas";

export default function QuanTriCohortPage({ params }: { params: Promise<{ cohortId: string }> }) {
  const { cohortId } = use(params);
  const [roster, setRoster] = useState<CohortStaffRoster[] | null>(null);
  const reloadRoster = useCallback(() => {
    void getCohortStaffRoster(cohortId).then(setRoster).catch(() => setRoster([]));
  }, [cohortId]);
  useEffect(() => { reloadRoster(); }, [reloadRoster]);
  const [chungNhanLanTai, setChungNhanLanTai] = useState(0);
  return (
    <StaffSessionsScreen
      cohortId={cohortId}
      basePath="/quan-tri"
      backHref="/quan-tri/lop"
      backLabel="Lớp"
      forbiddenMessage={FORBIDDEN_GIANG_VIEN}
      forbiddenRoleMessage={FORBIDDEN_STAFF_DANH_SACH}
      adminGateMessage={FORBIDDEN_QUAN_TRI}
      documents={<CohortKnowledgeDocuments cohortId={cohortId} includeCourse={true} />}
      zaloLinkStatus={<ZaloLinkStatusSection cohortId={cohortId} canSendReminders />}
      sanSang={<SanSangKhaiGiang cohortId={cohortId} />}
      chungNhan={(
        <>
          <ChungNhanAdminSection cohortId={cohortId} lanTai={chungNhanLanTai} />
          <HocBuSection cohortId={cohortId} onChanged={() => setChungNhanLanTai((n) => n + 1)} />
          <RutGhiDanhSection cohortId={cohortId} />
        </>
      )}
      nhanSu={({ sessions, timeZone, now, reload }) => (
        <CohortStaffingSection
          cohortId={cohortId}
          roster={roster}
          canEdit={true}
          sessions={sessions}
          timeZone={timeZone}
          now={now}
          onChanged={() => { reloadRoster(); reload(); }}
        />
      )}
      caiDat={({ cohort, reload }) => (
        <SectionCard title="Cài đặt lớp">
          <div className="flex flex-col gap-4 [&>section]:mt-0">
            <ZaloGroupInviteForm cohortId={cohort.id} initialUrl={cohort.zalo_group_invite_url ?? null} reload={reload} />
            {cohort.cho_phep_hoi_be_thong === undefined ? null : (
              <CohortHoiBeThongToggle cohortId={cohort.id} value={cohort.cho_phep_hoi_be_thong} reload={reload} />
            )}
          </div>
        </SectionCard>
      )}
    />
  );
}
