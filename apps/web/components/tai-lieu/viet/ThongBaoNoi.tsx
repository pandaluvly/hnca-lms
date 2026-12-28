"use client";

/**
 * Thông báo nổi cuối màn (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H7, luật phản hồi `ui-patterns-chung.md` §2): nền đảo, phân biệt bằng icon và chữ.
 * Thành công tự tắt sau 4 giây; lỗi không tự tắt, có "Thử lại" (khi có việc để thử lại) và "Đóng".
 */

import { useEffect } from "react";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface NoiDungThongBao {
  readonly kieu: "thanh-cong" | "loi";
  readonly chu: string;
  readonly thuLai?: () => void;
}

const THOI_GIAN_TU_TAT_MS = 4000;

export function ThongBaoNoi({ thongBao, onDong }: { readonly thongBao: NoiDungThongBao | null; readonly onDong: () => void }) {
  const tuTat = thongBao?.kieu === "thanh-cong";
  useEffect(() => {
    if (!tuTat) return;
    const hen = window.setTimeout(onDong, THOI_GIAN_TU_TAT_MS);
    return () => window.clearTimeout(hen);
  }, [tuTat, thongBao, onDong]);

  if (thongBao === null) return null;
  const loi = thongBao.kieu === "loi";
  const Icon = loi ? AlertCircle : CheckCircle2;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[var(--z-toast)] flex justify-center p-4">
      <div
        role={loi ? "alert" : "status"}
        className="pointer-events-auto flex w-full max-w-[var(--hnca-khung-tablet)] items-center gap-3 rounded-[var(--radius)] bg-surface-inverse px-4 py-3 text-text-on-inverse shadow-elevation-2"
      >
        <Icon aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.8} />
        <p className="m-0 min-w-0 flex-1 kieu-body-admin">{thongBao.chu}</p>
        {loi && thongBao.thuLai !== undefined ? (
          <Button variant="ghost" onClick={thongBao.thuLai} className="text-primary-on-inverse hover:bg-transparent">Thử lại</Button>
        ) : null}
        {loi ? <Button variant="ghost" onClick={onDong} className="text-primary-on-inverse hover:bg-transparent">Đóng</Button> : null}
      </div>
    </div>
  );
}
