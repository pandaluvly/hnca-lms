"use client";

import { useEffect, useId, useState } from "react";
import { formatFullDate, formatTime, GIO_VIET_NAM } from "@/lib/format";
import { useRouter } from "next/navigation";
import { MeFailed } from "@/components/shell/MeFailed";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { PageHeader } from "@/components/ui/page-header";
import { addZaloStaffGroup, ApiError, getZaloStaffGroups, removeZaloStaffGroup } from "@/lib/api";
import { FORBIDDEN_QUAN_TRI } from "@/lib/messages";
import { laQuanTri } from "@/lib/roles";
import { useShellSession } from "@/lib/shell-session";
import type { ZaloStaffGroup } from "@/lib/schemas";
import { useAsync } from "@/lib/use-async";
import { KHUNG_HEP } from "@/lib/page-width";

const WARNING = "Mọi thành viên nhóm này đọc được họ tên, SĐT, email học viên của mọi lớp. Chỉ đặt cho nhóm chỉ có đội ngũ.";

function shortChatId(chatId: string): string {
  if (chatId.length <= 14) return chatId;
  return `${chatId.slice(0, 8)}…${chatId.slice(-4)}`;
}

function statusLabel(status: ZaloStaffGroup["status"]): string {
  if (status === "staff") return "Nội bộ";
  if (status === "unassigned") return "Chưa gắn";
  return `Nhóm lớp ${status.slice("cohort:".length)}`;
}

function GroupRow({ group, onChanged }: { group: ZaloStaffGroup; onChanged: () => void }) {
  const [action, setAction] = useState<"add" | "remove" | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isClassGroup = group.status.startsWith("cohort:");
  const lyDoTatId = useId();

  async function confirm(): Promise<void> {
    if (action === null || saving) return;
    setSaving(true);
    setError(null);
    try {
      if (action === "add") await addZaloStaffGroup(group.chat_id);
      else await removeZaloStaffGroup(group.chat_id);
      setAction(null);
      onChanged();
    } catch (err) {
      if (err instanceof ApiError && err.code === "ZALO_GROUP_ASSIGNMENT_CONFLICT") {
        setError("Nhóm này vừa được gắn theo một phạm vi khác — tải lại danh sách.");
      } else {
        setError("Lỗi từ hệ thống, chưa lưu được — thử lại.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <li>
     <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="kieu-body-admin font-medium text-foreground" title={group.chat_id}>Nhóm Zalo: {shortChatId(group.chat_id)}</p>
          <p className="mt-0.5 tabular-nums kieu-caption text-muted-foreground">Lần cuối có tin: {formatTime(group.last_seen, GIO_VIET_NAM)} · {formatFullDate(group.last_seen, GIO_VIET_NAM)}</p>
          <p className="mt-0.5 kieu-caption text-muted-foreground">Người gửi gần đây: {group.recent_sender_names.length === 0 ? "Chưa có" : group.recent_sender_names.join(", ")}</p>
          <p className="mt-1 kieu-body-admin text-foreground">Trạng thái: {statusLabel(group.status)}</p>
        </div>
        {group.status === "staff" ? (
          <Button size="sm" variant="secondary" onClick={() => { setError(null); setAction("remove"); }} disabled={saving}>Gỡ</Button>
        ) : (
          <Button size="sm" variant="secondary" onClick={() => { setError(null); setAction("add"); }} disabled={saving} aria-disabled={isClassGroup ? "true" : undefined} aria-describedby={isClassGroup ? lyDoTatId : undefined}>Đặt làm nhóm nội bộ</Button>
        )}
      </div>
      {isClassGroup ? <p id={lyDoTatId} className="mt-2 kieu-caption text-muted-foreground">Nhóm lớp không thể đặt làm nhóm nội bộ.</p> : null}
      <Dialog
        open={action !== null}
        tone="risk"
        busy={saving}
        onClose={() => { setAction(null); setError(null); }}
        title={action === "add" ? "Đặt làm nhóm nội bộ?" : "Gỡ nhóm nội bộ này?"}
        description={action === "add" ? WARNING : "Bé Thông sẽ không còn trả lời trong nhóm sau khi gỡ."}
        confirm={{ label: action === "add" ? "Xác nhận đặt" : "Xác nhận gỡ", onClick: () => void confirm(), loading: saving, loadingText: "Đang lưu…" }}
      >
        {error !== null ? <InlineAlert tone="danger">{error}</InlineAlert> : null}
      </Dialog>
     </Card>
    </li>
  );
}

export default function QuanTriNhomZaloPage() {
  const router = useRouter();
  const session = useShellSession();
  const { me } = session;
  const state = useAsync(`quan-tri-nhom-zalo:${me === null ? "chua-co-me" : "co-me"}`, async () => {
    if (me === null) throw session.error ?? new Error("Không tải được thông tin tài khoản.");
    if (!laQuanTri(me.roles)) throw new ApiError(403, "forbidden", FORBIDDEN_QUAN_TRI);
    try {
      return { groups: await getZaloStaffGroups() };
    } catch (err) {
      if (err instanceof ApiError && (err.kind === "unauthorized" || err.kind === "forbidden")) throw err;
      throw new ApiError(err instanceof ApiError ? err.status : 0, "server", "Lỗi từ hệ thống, chưa tải được danh sách nhóm — thử lại.");
    }
  });

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  if (me === null) return <MeFailed />;
  if (state.status === "loading") return <main className={`${KHUNG_HEP} py-4`}><LoadingState /></main>;
  if (state.status === "error") {
    return <main className={`${KHUNG_HEP} py-4`}>{state.forbidden ? <ForbiddenState message={state.message} /> : <ErrorState message={state.message} onRetry={state.reload} />}</main>;
  }

  return (
    <ReadyMain className={`${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`}>
      <PageHeader
        back={{ href: "/quan-tri/he-thong", label: "Hệ thống" }}
        eyebrow="Quản trị"
        title="Nhóm Zalo"
        subtitle="Chỉ các nhóm Bé Thông đã thấy mới xuất hiện ở đây."
      />
      {state.data.groups.length === 0 ? (
        <Card className="p-5">
          <EmptyState title="Chưa có nhóm Zalo nào được Bé Thông ghi nhận." />
        </Card>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-5 p-0">
          {state.data.groups.map((group) => <GroupRow key={group.chat_id} group={group} onChanged={state.reload} />)}
        </ul>
      )}
    </ReadyMain>
  );
}
