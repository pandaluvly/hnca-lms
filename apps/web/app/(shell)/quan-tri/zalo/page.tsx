"use client";

/**
 * `/quan-tri/zalo` — DC-zalo-T1b §"Quyết định thiết kế" mục 6. Cổng vai `academic_admin`/
 * `super_admin` (khớp `/quan-tri/*`, `lib/roles.ts::laQuanTri`) — `me` từ `ShellLayout` phải có
 * (`MeFailed` khi `/v1/me` hỏng) vì trang này CÓ cổng vai, cùng lý do `StaffCohortsScreen`: đọc `me`
 * hỏng thành "không có vai" sẽ báo sai lý do.
 *
 * Tên hiển thị từ Zalo được đề xuất để staff kiểm tra và vẫn có thể sửa trước khi duyệt.
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { MeFailed } from "@/components/shell/MeFailed";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { PageHeader } from "@/components/ui/page-header";
import {
  ApiError,
  approveZaloLinkRequest,
  getZaloLinkRequests,
  rejectZaloLinkRequest,
} from "@/lib/api";
import type { ZaloLinkRequest } from "@/lib/schemas";
import {
  FORBIDDEN_QUAN_TRI,
  ZALO_ADMIN_APPROVE_ALREADY_LINKED,
  ZALO_ADMIN_APPROVE_GENERIC_ERROR,
  ZALO_ADMIN_APPROVE_NOT_PENDING,
  ZALO_ADMIN_LIST_ERROR,
  ZALO_ADMIN_REJECT_GENERIC_ERROR,
} from "@/lib/messages";
import { laQuanTri } from "@/lib/roles";
import { useShellSession } from "@/lib/shell-session";
import { useAsync } from "@/lib/use-async";
import { KHUNG_HEP } from "@/lib/page-width";

function ApproveForm({ request, onDone }: { request: ZaloLinkRequest; onDone: () => void }) {
  const [userId, setUserId] = useState("");
  const [zaloDisplayName, setZaloDisplayName] = useState(request.zalo_display_name_suggestion ?? "");
  const [dangGui, setDangGui] = useState(false);
  const [loi, setLoi] = useState<string | null>(null);

  async function duyet(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (dangGui) return;
    const idSo = Number(userId);
    if (!Number.isInteger(idSo) || idSo <= 0) {
      setLoi("Mã học viên phải là số nguyên dương.");
      return;
    }
    if (zaloDisplayName.trim() === "") {
      setLoi("Cần nhập tên hiển thị Zalo.");
      return;
    }
    setDangGui(true);
    setLoi(null);
    try {
      await approveZaloLinkRequest(request.id, { userId: idSo, zaloDisplayName: zaloDisplayName.trim() });
      onDone();
    } catch (err) {
      if (err instanceof ApiError && err.code === "ZALO_LINK_REQUEST_NOT_PENDING") {
        setLoi(ZALO_ADMIN_APPROVE_NOT_PENDING);
        return;
      }
      if (err instanceof ApiError && err.code === "ZALO_ALREADY_LINKED") {
        setLoi(ZALO_ADMIN_APPROVE_ALREADY_LINKED);
        return;
      }
      setLoi(ZALO_ADMIN_APPROVE_GENERIC_ERROR);
    } finally {
      setDangGui(false);
    }
  }

  return (
    <form onSubmit={(e) => void duyet(e)} className="mt-2 flex flex-col gap-3 rounded-[var(--radius)] border p-3">
      <Input
        label="Mã học viên (user id)"
        type="number"
        min={1}
        value={userId}
        onChange={(e) => setUserId(e.target.value)}
        disabled={dangGui}
      />
      <Input
        label="Tên hiển thị Zalo (để nêu trong thư báo chính chủ)"
        type="text"
        required
        value={zaloDisplayName}
        onChange={(e) => setZaloDisplayName(e.target.value)}
        disabled={dangGui}
      />
      {loi !== null ? <InlineAlert tone="danger">{loi}</InlineAlert> : null}
      <div>
        <Button type="submit" size="sm" loading={dangGui} loadingText="Đang duyệt…">
          Duyệt
        </Button>
      </div>
    </form>
  );
}

function RequestRow({ request, onChanged }: { request: ZaloLinkRequest; onChanged: () => void }) {
  const [dangMoDuyet, setDangMoDuyet] = useState(false);
  const [dangTuChoi, setDangTuChoi] = useState(false);
  const [loiTuChoi, setLoiTuChoi] = useState<string | null>(null);

  async function tuChoi() {
    if (dangTuChoi) return;
    setDangTuChoi(true);
    setLoiTuChoi(null);
    try {
      await rejectZaloLinkRequest(request.id);
      onChanged();
    } catch (err) {
      if (err instanceof ApiError && err.code === "ZALO_LINK_REQUEST_NOT_PENDING") {
        setLoiTuChoi(ZALO_ADMIN_APPROVE_NOT_PENDING);
        return;
      }
      setLoiTuChoi(ZALO_ADMIN_REJECT_GENERIC_ERROR);
    } finally {
      setDangTuChoi(false);
    }
  }

  return (
    <li>
     <Card className="p-4">
      <p className="kieu-body-admin font-medium text-foreground">Zalo: {request.zalo_user_id}</p>
      <p className="mt-0.5 kieu-body-admin text-muted-foreground">SĐT đã khai: {request.sdt_khai}</p>
      <p className="mt-0.5 kieu-caption text-muted-foreground">
        {new Date(request.created_at).toLocaleString("vi-VN")}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={() => setDangMoDuyet((v) => !v)}>
          {dangMoDuyet ? "Ẩn form duyệt" : "Duyệt…"}
        </Button>
        <Button type="button" size="sm" variant="secondary" loading={dangTuChoi} loadingText="Đang từ chối…" onClick={() => void tuChoi()}>
          Từ chối
        </Button>
      </div>
      {loiTuChoi !== null ? <InlineAlert tone="danger" className="mt-2">{loiTuChoi}</InlineAlert> : null}
      {dangMoDuyet ? <ApproveForm request={request} onDone={onChanged} /> : null}
     </Card>
    </li>
  );
}

export default function QuanTriZaloPage() {
  const router = useRouter();
  const session = useShellSession();
  const { me } = session;
  // Khoá theo việc đã có `me` hay chưa: `/v1/me` hỏng rồi tải lại được thì trang tự tải danh sách.
  const state = useAsync(`quan-tri-zalo:${me === null ? "chua-co-me" : "co-me"}`, async () => {
    if (me === null) throw session.error ?? new Error("Không tải được thông tin tài khoản.");
    if (!laQuanTri(me.roles)) throw new ApiError(403, "forbidden", FORBIDDEN_QUAN_TRI);
    let requests;
    try {
      requests = await getZaloLinkRequests();
    } catch (err) {
      if (err instanceof ApiError && (err.kind === "unauthorized" || err.kind === "forbidden")) throw err;
      throw new ApiError(err instanceof ApiError ? err.status : 0, "server", ZALO_ADMIN_LIST_ERROR);
    }
    return { requests };
  });

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  if (me === null) return <MeFailed />;
  if (state.status === "loading") {
    return (
      <main className={`${KHUNG_HEP} py-4`}>
        <LoadingState />
      </main>
    );
  }
  if (state.status === "error") {
    return (
      <main className={`${KHUNG_HEP} py-4`}>
        {state.forbidden ? <ForbiddenState message={state.message} /> : <ErrorState message={state.message} onRetry={state.reload} />}
      </main>
    );
  }

  const { requests } = state.data;

  return (
    <ReadyMain className={`${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`}>
      <PageHeader back={{ href: "/quan-tri/hoc-vien", label: "Học viên" }} eyebrow="Quản trị" title="Liên kết Zalo" />

      {requests.length === 0 ? (
        <Card className="p-5">
          <EmptyState title="Không có yêu cầu nào đang chờ xử lý." />
        </Card>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-5 p-0">
          {requests.map((r) => (
            <RequestRow key={r.id} request={r} onChanged={state.reload} />
          ))}
        </ul>
      )}
    </ReadyMain>
  
  );
}
