"use client";

/**
 * Ô viết bình luận dùng cho ba việc: viết mới, trả lời, sửa tại chỗ (frame 570:6584 mục 1–6).
 *
 * Luật chữ: dưới 4.500 ký tự gợi ý "Tối đa 5.000 ký tự."; từ 4.500 gợi ý thành bộ đếm; quá 5.000 thì lỗi dưới ô và nút gửi
 * không gọi API; trống thì lỗi dưới ô khi bấm gửi. Server từ chối: alert danger đầu khối (chữ đã gõ còn nguyên); quá trần 60
 * bình luận/giờ (429): alert warning dưới ô, không có "Thử lại". Gửi xong ô tự xoá chữ (viết mới) hoặc đóng (trả lời, sửa).
 */

import { useState, type KeyboardEvent } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { ApiError } from "@/lib/api";
import { BINH_LUAN_BAT_DAU_DEM, BINH_LUAN_TOI_DA, demKyTu, laQuaTranBinhLuan, soCoDauCham } from "@/lib/tai-lieu-tuong-tac";

type LoiGui = "loi" | "qua-tran" | null;

function loiODo(chu: string, daThuGui: boolean): string | null {
  const n = demKyTu(chu.trim());
  if (n > BINH_LUAN_TOI_DA) return `${soCoDauCham(n)}/${soCoDauCham(BINH_LUAN_TOI_DA)} ký tự. Bớt ${soCoDauCham(n - BINH_LUAN_TOI_DA)} ký tự rồi gửi.`;
  if (n === 0 && daThuGui) return "Anh/chị chưa viết gì.";
  return null;
}

export function OVietBinhLuan({
  nhan,
  nhanGui,
  nhanLoiGui,
  giaTriBanDau = "",
  goiY = "Anh/chị nghĩ gì về bài này?",
  tuFocus = false,
  onGui,
  onHuy,
  onChuaDangNhap,
}: {
  /** Nhãn của ô ("Viết bình luận", "Sửa bình luận"). */
  readonly nhan: string;
  /** Chữ nút gửi ("Gửi bình luận", "Gửi trả lời", "Lưu"). */
  readonly nhanGui: string;
  /** Tiêu đề alert khi server từ chối ("Chưa gửi được bình luận", "Chưa lưu được bình luận"). */
  readonly nhanLoiGui: string;
  readonly giaTriBanDau?: string;
  readonly goiY?: string;
  readonly tuFocus?: boolean;
  /** Ném lỗi khi API từ chối; trả về bình thường khi đã gửi xong. */
  readonly onGui: (noiDung: string) => Promise<void>;
  /** Có ⇒ có nút "Huỷ" và Escape trong ô cũng huỷ (ô sửa, ô trả lời). */
  readonly onHuy?: () => void;
  readonly onChuaDangNhap: () => void;
}) {
  const [chu, setChu] = useState(giaTriBanDau);
  const [dangGui, setDangGui] = useState(false);
  const [daThuGui, setDaThuGui] = useState(false);
  const [loiGui, setLoiGui] = useState<LoiGui>(null);

  const n = demKyTu(chu.trim());
  const loiO = loiODo(chu, daThuGui);
  const goiYDuoi = n >= BINH_LUAN_BAT_DAU_DEM ? `${soCoDauCham(n)}/${soCoDauCham(BINH_LUAN_TOI_DA)} ký tự.` : `Tối đa ${soCoDauCham(BINH_LUAN_TOI_DA)} ký tự.`;

  async function gui(): Promise<void> {
    if (dangGui) return;
    setDaThuGui(true);
    if (loiODo(chu, true) !== null) return;
    setDangGui(true);
    setLoiGui(null);
    try {
      await onGui(chu.trim());
      setChu("");
      setDaThuGui(false);
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") onChuaDangNhap();
      else setLoiGui(laQuaTranBinhLuan(err) ? "qua-tran" : "loi");
    } finally {
      setDangGui(false);
    }
  }

  function phim(e: KeyboardEvent<HTMLTextAreaElement>): void {
    if (e.key === "Escape" && onHuy !== undefined && !dangGui) {
      e.stopPropagation();
      onHuy();
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {loiGui === "loi" ? (
        <InlineAlert tone="danger" title={nhanLoiGui}>
          Kiểm mạng rồi bấm {nhanGui} lần nữa. Chữ anh/chị gõ vẫn còn.
        </InlineAlert>
      ) : null}
      <Textarea
        label={nhan}
        value={chu}
        placeholder={goiY}
        readOnly={dangGui}
        // eslint-disable-next-line jsx-a11y/no-autofocus -- ô trả lời/sửa vừa được người dùng mở, focus vào ô là việc họ muốn làm tiếp
        autoFocus={tuFocus}
        hint={goiYDuoi}
        error={loiO}
        onChange={(e) => setChu(e.target.value)}
        onKeyDown={phim}
      />
      {loiGui === "qua-tran" ? (
        <InlineAlert tone="warning" title="Anh/chị gửi nhiều bình luận quá">
          Mỗi người gửi tối đa 60 bình luận trong một giờ. Thử lại sau ít phút.
        </InlineAlert>
      ) : null}
      <div className="flex items-center justify-end gap-3">
        {onHuy === undefined ? null : (
          <Button variant="ghost" disabled={dangGui} onClick={onHuy}>
            Huỷ
          </Button>
        )}
        <Button variant="primary" loading={dangGui} loadingText="Đang gửi…" onClick={() => void gui()}>
          {nhanGui}
        </Button>
      </div>
    </div>
  );
}
