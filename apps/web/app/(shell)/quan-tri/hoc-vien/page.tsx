"use client";

/**
 * `/quan-tri/hoc-vien` — trang gom của mục "Học viên" (`SPEC-giao-dien-phase1 §7.1`, `§9` mục 2): link tới các trang
 * con, mỗi thẻ kèm số việc đang chờ từ R-52 `GET /v1/admin/learner-hub-counts` (cùng luật với danh sách ở trang đích).
 * Đang tải ⇒ chip "Đang tải…" giữ chỗ; lỗi ⇒ chip "Chưa tải được số", thẻ vẫn bấm được. "Học viên chưa có lớp"
 * (`/quan-tri/hoc-vien/chua-co-lop`) cũng có lối vào ở khối Cần chú ý của Tổng quan.
 */

import { MeFailed } from "@/components/shell/MeFailed";
import { TheLienKet } from "@/components/staff/TheLienKet";
import { PageHeader } from "@/components/ui/page-header";
import { ForbiddenState, ReadyMain } from "@/components/ui/states";
import { getLearnerHubCounts } from "@/lib/api";
import { FORBIDDEN_QUAN_TRI } from "@/lib/messages";
import { laQuanTri } from "@/lib/roles";
import { useShellSession } from "@/lib/shell-session";
import { learnerHubCountBadge, type LearnerHubCountKind, type StatusBadge } from "@/lib/status";
import { useAsync } from "@/lib/use-async";
import { KHUNG_HEP } from "@/lib/page-width";
import type { LearnerHubCounts } from "@/lib/schemas";

const MAIN = `${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`;

const DANG_TAI: StatusBadge = { label: "Đang tải…", tone: "neutral" };
const LOI_DEM: StatusBadge = { label: "Chưa tải được số", tone: "neutral" };

/** Ba thẻ dẫn sang từng việc; một lời gọi đếm cho cả ba. */
function CacThe() {
  const state = useAsync("quan-tri-hoc-vien-dem", getLearnerHubCounts);
  const badge = (kind: LearnerHubCountKind, pick: (counts: LearnerHubCounts) => number): StatusBadge =>
    state.status === "loading" ? DANG_TAI : state.status === "error" ? LOI_DEM : learnerHubCountBadge(kind, pick(state.data));
  return (
    <>
      <TheLienKet
        href="/quan-tri/don-website"
        title="Đơn website"
        description="Đơn đã thanh toán trên website đối tác, cần xử lý hoặc đã xử lý."
        badge={badge("don_website", (counts) => counts.website_orders_needs_review)}
      />
      <TheLienKet
        href="/quan-tri/hoc-vien/chua-co-lop"
        title="Học viên chưa có lớp"
        description="Gán lớp cho học viên không có ghi danh đang học."
        badge={badge("chua_co_lop", (counts) => counts.learners_without_class)}
      />
      <TheLienKet
        href="/quan-tri/zalo"
        title="Liên kết Zalo"
        description="Yêu cầu liên kết Zalo với tài khoản học đang chờ duyệt."
        badge={badge("zalo", (counts) => counts.zalo_link_requests_pending)}
      />
    </>
  );
}

export default function QuanTriHocVienPage() {
  const { me } = useShellSession();
  if (me === null) return <MeFailed />;
  if (!laQuanTri(me.roles)) {
    return (
      <main className={`${KHUNG_HEP} py-4`}>
        <ForbiddenState message={FORBIDDEN_QUAN_TRI} />
      </main>
    );
  }
  return (
    <ReadyMain className={MAIN}>
      <PageHeader eyebrow="Quản trị" title="Học viên" />
      <CacThe />
    </ReadyMain>
  );
}
