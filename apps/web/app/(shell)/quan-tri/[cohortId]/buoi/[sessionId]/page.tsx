"use client";

/**
 * `/quan-tri/[cohortId]/buoi/[sessionId]` — trang một buổi cho quản trị (`SPEC-giao-dien-phase1 §9 mục 1`).
 *
 * Giống `/giang-vien/[cohortId]/buoi/[sessionId]` ở thân trang; khác: cổng vai (§5.2 mục 0), nút [Mở buổi ngay],
 * form chọn nhân sự của buổi, gợi ý học bù, thẻ Video cho học viên và thẻ Điểm danh.
 */

import { use, useCallback, useEffect, useState } from "react";
import { SessionHocBuHint, type GoiYTrangThai } from "@/components/hoc-bu/SessionHocBuHint";
import { ReleaseSessionButton } from "@/components/staff/ReleaseSessionButton";
import { SessionDiemDanh } from "@/components/staff/SessionDiemDanh";
import { SessionStaffingForm } from "@/components/staff/SessionStaffingForm";
import { SessionVideoCat } from "@/components/staff/SessionVideoCat";
import { StaffSessionPage } from "@/components/staff/StaffSessionPage";
import { getCohortStaffRoster, getHocBuGoiY } from "@/lib/api";
import { FORBIDDEN_GIANG_VIEN, FORBIDDEN_QUAN_TRI, FORBIDDEN_STAFF_DANH_SACH } from "@/lib/messages";
import type { CohortStaffRoster, HocBuGoiY } from "@/lib/schemas";

export default function QuanTriSessionPage({ params }: { params: Promise<{ cohortId: string; sessionId: string }> }) {
  const { cohortId, sessionId } = use(params);
  const [roster, setRoster] = useState<CohortStaffRoster[] | null>(null);
  const reloadRoster = useCallback(() => {
    void getCohortStaffRoster(cohortId).then(setRoster).catch(() => setRoster([]));
  }, [cohortId]);
  useEffect(() => { reloadRoster(); }, [reloadRoster]);
  const [goiY, setGoiY] = useState<HocBuGoiY[]>([]);
  const [goiYTrangThai, setGoiYTrangThai] = useState<GoiYTrangThai>("dang_tai");
  const reloadGoiY = useCallback(() => {
    setGoiYTrangThai("dang_tai");
    void getHocBuGoiY(cohortId)
      .then((items) => { setGoiY(items); setGoiYTrangThai("xong"); })
      .catch(() => { setGoiY([]); setGoiYTrangThai("loi"); });
  }, [cohortId]);
  useEffect(() => { reloadGoiY(); }, [reloadGoiY]);
  return (
    <StaffSessionPage
      cohortId={cohortId}
      sessionId={sessionId}
      basePath="/quan-tri"
      forbiddenMessage={FORBIDDEN_GIANG_VIEN}
      forbiddenRoleMessage={FORBIDDEN_STAFF_DANH_SACH}
      adminGateMessage={FORBIDDEN_QUAN_TRI}
      // Trang giữ kết quả lệnh mở buổi (`baoKetQua`): nút bị gỡ khỏi cây khi `is_released` thành true.
      renderAction={({ session, cohortLabel, reload, baoKetQua }) => (
        <ReleaseSessionButton session={session} cohortLabel={cohortLabel} reload={reload} baoKetQua={baoKetQua} />
      )}
      renderStaffing={({ session, reload }) => (
        <SessionStaffingForm
          cohortId={cohortId}
          session={session}
          roster={roster}
          canEdit={true}
          onChanged={() => { reloadRoster(); reload(); }}
        />
      )}
      renderVideoCat={({ session, timeZone }) => <SessionVideoCat key={session.id} sessionId={session.id} timeZone={timeZone} />}
      renderDiemDanh={({ session, cohortCode, timeZone }) => (
        <SessionDiemDanh sessionId={String(session.id)} cohortCode={cohortCode} timeZone={timeZone} huy={session.status === "cancelled"} />
      )}
      renderBaiTap={({ session, reload }) => (
        <>
          <SessionHocBuHint
            hint={goiY.find((item) => item.buoi_id === String(session.id))}
            trangThai={goiYTrangThai}
            onRetry={reloadGoiY}
            onChanged={() => { reloadGoiY(); reload(); }}
          />
        </>
      )}
    />
  );
}
