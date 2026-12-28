"use client";

/**
 * Phần cuối trang đọc (frame 494:5077, 469:4506): hàng "Thích · n", "Bình luận · n" (cuộn tới khối bình luận), "Chép link"; rồi ô hỏi Bé Thông
 * và khối bình luận. Số bình luận ở nút và ở tiêu đề khối là một giá trị, đi theo lượt gửi/xoá của khối.
 */

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { MessageCircle } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import type { ThuVienBaiDetail } from "@/lib/schemas";
import { soCoDauCham } from "@/lib/tai-lieu-tuong-tac";
import { ChepLink } from "./ChepLink";
import { HoiBeThongVeBai } from "./HoiBeThongVeBai";
import { KhoiBinhLuan } from "./KhoiBinhLuan";
import { NutThich } from "./NutThich";
import type { NoiDungThongBao } from "./viet/ThongBaoNoi";

export function TuongTacBai({ bai, onThongBao }: { readonly bai: ThuVienBaiDetail; readonly onThongBao: (thongBao: NoiDungThongBao) => void }) {
  const router = useRouter();
  const [soBinhLuan, setSoBinhLuan] = useState(bai.so_binh_luan);
  const doiSo = useCallback((delta: number) => setSoBinhLuan((n) => Math.max(0, n + delta)), []);
  const veDangNhap = useCallback(() => router.replace("/dang-nhap"), [router]);
  return (
    <>
      <div className="mt-5 flex flex-wrap items-center gap-2 border-y border-border-separator py-3">
        <NutThich baiId={bai.id} daThichBanDau={bai.da_thich} soBanDau={bai.so_thich} onThongBao={onThongBao} onChuaDangNhap={veDangNhap} />
        <ButtonLink href="#binh-luan" variant="ghost">
          <MessageCircle aria-hidden="true" strokeWidth={1.8} />
          Bình luận · {soCoDauCham(soBinhLuan)}
        </ButtonLink>
        <div className="flex-1" />
        <ChepLink />
      </div>
      <HoiBeThongVeBai slug={bai.slug} tieuDe={bai.tieu_de} goiY={bai.goi_y_hoi_be_thong} />
      <KhoiBinhLuan baiId={bai.id} soBinhLuan={soBinhLuan} onDoiSo={doiSo} onChuaDangNhap={veDangNhap} />
    </>
  );
}
