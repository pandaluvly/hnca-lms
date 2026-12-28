"use client";

/**
 * Gợi ý trên một buổi sắp tới của lớp: học viên các lớp khác cùng khoá đang nợ buổi cùng thứ tự bài mà chưa có
 * lịch học bù, mỗi người một nút "Xếp học bù" (hỏi xác nhận bằng hộp thoại). Đang tải ⇒ báo đang tải; tải lỗi ⇒ báo lỗi kèm nút
 * thử lại; tải xong mà không có ai nợ ⇒ không vẽ gì.
 */

import { useRef, useState } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ApiError, xepHocBu } from "@/lib/api";
import { HOC_BU_ASSIGN_CONFLICT, HOC_BU_ASSIGN_ERROR, HOC_BU_GOI_Y_ERROR, HOC_BU_GOI_Y_LOADING } from "@/lib/messages";
import type { HocBuGoiY } from "@/lib/schemas";

type HocVien = HocBuGoiY["hoc_vien"][number];

export type GoiYTrangThai = "dang_tai" | "loi" | "xong";

export function SessionHocBuHint({
  hint,
  onChanged,
  trangThai = "xong",
  onRetry,
}: {
  hint: HocBuGoiY | undefined;
  onChanged: () => void;
  trangThai?: GoiYTrangThai;
  onRetry?: () => void;
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  if (trangThai === "dang_tai") return <p role="status" className="mt-2 kieu-body-admin text-muted-foreground">{HOC_BU_GOI_Y_LOADING}</p>;
  if (trangThai === "loi") {
    return (
      <InlineAlert tone="danger" className="mt-2">
        <div className="flex flex-wrap items-center gap-2">
          <span>{HOC_BU_GOI_Y_ERROR}</span>
          {onRetry === undefined ? null : <Button type="button" variant="secondary" size="sm" onClick={onRetry}>Tải lại gợi ý</Button>}
        </div>
      </InlineAlert>
    );
  }
  if (hint === undefined || hint.so_hoc_vien === 0) return null;

  async function xep(hocVien: HocVien) {
    if (inFlight.current || hint === undefined) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await xepHocBu(hocVien.lop_id, { enrollment_id: hocVien.enrollment_id, buoi_goc_id: hocVien.buoi_goc_id, buoi_bu_id: hint.buoi_id });
      setConfirming(null);
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? HOC_BU_ASSIGN_CONFLICT : HOC_BU_ASSIGN_ERROR);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const khoaHocVien = (hocVien: HocVien) => `${hocVien.enrollment_id}:${hocVien.buoi_goc_id}`;
  const dangChon = confirming === null ? undefined : hint.hoc_vien.find((hocVien) => khoaHocVien(hocVien) === confirming);

  return (
    <div className="mt-2 rounded-[var(--radius)] border p-3">
      <p className="kieu-body-admin font-medium">{`${hint.so_hoc_vien} học viên lớp trước cần học bù buổi này`}</p>
      <ul className="mt-2 space-y-2">
        {hint.hoc_vien.map((hocVien) => {
          const key = khoaHocVien(hocVien);
          return (
            <li key={key} className="kieu-body-admin">
              <span>{`${hocVien.ho_ten} (${hocVien.ten_lop})`}</span>
              <Button type="button" variant="secondary" size="sm" className="ml-2" onClick={() => { setError(null); setConfirming(key); }}>
                {`Xếp học bù ${hocVien.ho_ten}`}
              </Button>
            </li>
          );
        })}
      </ul>
      <Dialog
        open={dangChon !== undefined}
        busy={busy}
        onClose={() => { setConfirming(null); setError(null); }}
        title={dangChon === undefined ? "" : `Xếp ${dangChon.ho_ten} học bù buổi này?`}
        description="Học viên sẽ nhận email báo lịch."
        confirm={{ label: "Xác nhận xếp", onClick: () => { if (dangChon !== undefined) void xep(dangChon); }, loading: busy, loadingText: "Đang xếp…" }}
      >
        {error === null ? null : <InlineAlert tone="danger">{error}</InlineAlert>}
      </Dialog>
    </div>
  );
}
