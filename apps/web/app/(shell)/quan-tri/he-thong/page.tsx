"use client";

/**
 * `/quan-tri/he-thong` — trang gom của mục "Hệ thống" (`SPEC-giao-dien-phase1 §7.1`, `§9` mục 2): link tới nhóm
 * Zalo và lượt dùng Bé Thông, kèm hai khối dời nguyên từ hàng thẻ cũ của `/quan-tri` — Khoá học và Kiến thức chung.
 */

import { MeFailed } from "@/components/shell/MeFailed";
import { AdminCoursesCatalog } from "@/components/staff/AdminCoursesCatalog";
import { GlobalKnowledgeDocuments } from "@/components/staff/KnowledgeDocumentsSection";
import { TheLienKet } from "@/components/staff/TheLienKet";
import { PageHeader } from "@/components/ui/page-header";
import { ForbiddenState, ReadyMain } from "@/components/ui/states";
import { FORBIDDEN_QUAN_TRI } from "@/lib/messages";
import { laQuanTri } from "@/lib/roles";
import { useShellSession } from "@/lib/shell-session";
import { KHUNG_HEP } from "@/lib/page-width";

const MAIN = `${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`;

export default function QuanTriHeThongPage() {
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
      <PageHeader eyebrow="Quản trị" title="Hệ thống" />
      <TheLienKet href="/quan-tri/nhom-zalo" title="Nhóm Zalo" description="Nhóm Zalo Bé Thông đã thấy; đặt làm nhóm nội bộ hoặc gỡ." />
      <TheLienKet href="/quan-tri/usage-agy" title="Lượt dùng Bé Thông" description="Số câu Bé Thông gửi mỗi ngày so với giới hạn." />
      <AdminCoursesCatalog />
      <GlobalKnowledgeDocuments />
    </ReadyMain>
  );
}
