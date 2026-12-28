"use client";

/**
 * Một bình luận trong luồng (frame 456:3632, 570:6584): ảnh chữ cái, tên (kèm "· Tác giả" ở bình luận của tác giả bài), giờ tương đối
 * (rê hiện ngày giờ đủ) kèm nhãn chỉnh sửa, chữ, rồi "Trả lời", và "Sửa" / "Xoá" theo quyền API trả (`cua_toi`, `xoa_duoc`). Sửa tại chỗ bằng ô
 * chữ; trả lời mở ô ngay dưới bình luận được bấm. Bình luận đã xoá mà còn trả lời là chỗ giữ "Bình luận đã xoá": không tên, không nút.
 */

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ngayGioDay, thoiGianTuongDoi, type BinhLuan } from "@/lib/tai-lieu-tuong-tac";
import { AvatarChu } from "./AvatarChu";

export function BinhLuanMuc({
  binhLuan,
  laTraLoi,
  dangSua,
  oTraLoi,
  oSua,
  onTraLoi,
  onSua,
  onXoa,
}: {
  readonly binhLuan: BinhLuan;
  readonly laTraLoi: boolean;
  readonly dangSua: boolean;
  /** Ô trả lời mở dưới bình luận này. */
  readonly oTraLoi: ReactNode;
  /** Ô sửa thay chữ của bình luận này (có khi `dangSua`). */
  readonly oSua: ReactNode;
  readonly onTraLoi: () => void;
  readonly onSua: () => void;
  readonly onXoa: () => void;
}) {
  const nguoi = binhLuan.nguoi_viet;
  if (binhLuan.da_xoa || nguoi === null) {
    return (
      <div className="flex items-center gap-3 py-2">
        <span aria-hidden="true" className="size-10 shrink-0 rounded-full bg-surface-sunken" />
        <p className="m-0 kieu-body text-text-secondary">Bình luận đã xoá</p>
      </div>
    );
  }
  const tuongDoi = thoiGianTuongDoi(binhLuan.tao_luc, new Date());
  return (
    <div className="flex gap-3">
      <AvatarChu hoTen={nguoi.ho_ten} kichCo={laTraLoi ? "sm" : "md"} className={laTraLoi ? "mt-0.5" : undefined} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="m-0 flex flex-wrap items-baseline gap-x-2 kieu-caption text-text-tertiary">
          <span className="kieu-body-strong text-foreground">
            {nguoi.ho_ten}
            {nguoi.la_tac_gia_bai ? " · Tác giả" : ""}
          </span>
          <time dateTime={binhLuan.tao_luc} title={ngayGioDay(binhLuan.tao_luc)}>
            {tuongDoi}
          </time>
          {binhLuan.da_sua ? <span title="Bình luận đã được sửa">· đã sửa</span> : null}
        </p>
        {dangSua ? (
          oSua
        ) : (
          <p className="m-0 whitespace-pre-wrap break-words kieu-body text-foreground">{binhLuan.noi_dung}</p>
        )}
        {dangSua ? null : (
          <div className="-ml-3 flex flex-wrap items-center">
            <Button variant="ghost" aria-label={`Trả lời bình luận của ${nguoi.ho_ten}`} onClick={onTraLoi}>
              Trả lời
            </Button>
            {binhLuan.cua_toi ? (
              <Button variant="ghost" aria-label="Sửa bình luận của mình" onClick={onSua}>
                Sửa
              </Button>
            ) : null}
            {binhLuan.xoa_duoc ? (
              <Button
                variant="ghost"
                aria-label={binhLuan.cua_toi ? "Xoá bình luận của mình" : `Xoá bình luận của ${nguoi.ho_ten}`}
                onClick={onXoa}
                className="text-danger-ink hover:bg-danger-fill"
              >
                Xoá
              </Button>
            ) : null}
          </div>
        )}
        {oTraLoi}
      </div>
    </div>
  );
}
