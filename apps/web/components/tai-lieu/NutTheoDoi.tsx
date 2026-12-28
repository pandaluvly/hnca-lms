"use client";

/**
 * Nút "Theo dõi" / "Đang theo dõi" của một tác giả (frame 494:5077, 458:3558). Đổi sau khi API trả lời (không lạc quan: số người
 * theo dõi đi theo kết quả server); lỗi ⇒ toast lỗi có "Thử lại". Chữ và icon đổi theo trạng thái, `aria-pressed` báo cho trình đọc.
 */

import { useRef, useState } from "react";
import { Check, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
import { boTheoDoiTacGia, theoDoiTacGia, type TheoDoiKetQua } from "@/lib/tai-lieu-tuong-tac";
import type { NoiDungThongBao } from "./viet/ThongBaoNoi";

export function NutTheoDoi({
  tacGiaId,
  tenTacGia,
  daTheoDoiBanDau,
  onDoi,
  onThongBao,
  onChuaDangNhap,
}: {
  readonly tacGiaId: string;
  readonly tenTacGia: string;
  readonly daTheoDoiBanDau: boolean;
  /** Báo kết quả server sau mỗi lần đổi thành công (trang tác giả cập nhật số người theo dõi). */
  readonly onDoi?: (ketQua: TheoDoiKetQua) => void;
  readonly onThongBao: (thongBao: NoiDungThongBao) => void;
  readonly onChuaDangNhap: () => void;
}) {
  const [daTheoDoi, setDaTheoDoi] = useState(daTheoDoiBanDau);
  const [dangGui, setDangGui] = useState(false);
  const khoa = useRef(false);

  async function doi(): Promise<void> {
    if (khoa.current) return;
    khoa.current = true;
    setDangGui(true);
    const muonTheoDoi = !daTheoDoi;
    try {
      const ketQua = await (muonTheoDoi ? theoDoiTacGia(tacGiaId) : boTheoDoiTacGia(tacGiaId));
      setDaTheoDoi(ketQua.da_theo_doi);
      onDoi?.(ketQua);
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") {
        onChuaDangNhap();
      } else {
        onThongBao({ kieu: "loi", chu: muonTheoDoi ? `Chưa theo dõi được ${tenTacGia}.` : `Chưa bỏ theo dõi được ${tenTacGia}.`, thuLai: () => void doi() });
      }
    } finally {
      khoa.current = false;
      setDangGui(false);
    }
  }

  const Icon = daTheoDoi ? Check : UserPlus;
  return (
    <Button
      variant="secondary"
      aria-pressed={daTheoDoi}
      aria-label={daTheoDoi ? `Đang theo dõi ${tenTacGia}` : `Theo dõi ${tenTacGia}`}
      disabled={dangGui}
      onClick={() => void doi()}
    >
      <Icon aria-hidden="true" strokeWidth={1.8} />
      {daTheoDoi ? "Đang theo dõi" : "Theo dõi"}
    </Button>
  );
}
