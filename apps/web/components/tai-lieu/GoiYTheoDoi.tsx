"use client";

/**
 * Gợi ý theo dõi tác giả ở tab Đang theo dõi: khối "Gợi ý theo dõi thêm" cạnh danh sách khi đã có bài (frame 467:3958) và danh sách
 * "Gợi ý theo dõi" khi tab còn trống (frame 471:4830). Mỗi dòng: chữ tắt, tên (liên kết sang trang tác giả), "n bài · n người theo dõi", nút Theo dõi.
 */

import Link from "next/link";
import { Card } from "@/components/ui/card";
import type { ThuVienTongQuan } from "@/lib/schemas";
import { AvatarChu } from "./AvatarChu";
import { NutTheoDoi } from "./NutTheoDoi";
import type { NoiDungThongBao } from "./viet/ThongBaoNoi";

type TacGiaGoiY = ThuVienTongQuan["tac_gia_noi_bat"][number];

interface HanhDong {
  readonly onThongBao: (thongBao: NoiDungThongBao) => void;
  readonly onChuaDangNhap: () => void;
}

function DongGoiY({ tacGia, onThongBao, onChuaDangNhap }: HanhDong & { readonly tacGia: TacGiaGoiY }) {
  return (
    <li className="flex items-center gap-3">
      <AvatarChu hoTen={tacGia.ho_ten} kichCo="md" />
      <div className="flex min-w-0 flex-1 flex-col">
        <Link href={`/tai-lieu/tac-gia/${encodeURIComponent(tacGia.id)}`} className="kieu-body-strong text-foreground no-underline hover:underline">{tacGia.ho_ten}</Link>
        <span className="kieu-caption text-text-secondary">{tacGia.so_bai} bài · {tacGia.so_nguoi_theo_doi} người theo dõi</span>
      </div>
      <NutTheoDoi tacGiaId={tacGia.id} tenTacGia={tacGia.ho_ten} daTheoDoiBanDau={false} onThongBao={onThongBao} onChuaDangNhap={onChuaDangNhap} />
    </li>
  );
}

/** Khối cạnh danh sách (từ 1024px nằm cột phải, dưới đó nằm dưới danh sách). `tacGia` đã lọc bỏ chính mình và người đã theo dõi. */
export function GoiYTheoDoiThem({ tacGia, onThongBao, onChuaDangNhap }: HanhDong & { readonly tacGia: readonly TacGiaGoiY[] }) {
  return (
    <section aria-labelledby="goi-y-theo-doi-them">
      <Card className="flex flex-col gap-3 p-5">
        <h2 id="goi-y-theo-doi-them" className="m-0 kieu-body-strong text-foreground">Gợi ý theo dõi thêm</h2>
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {tacGia.map((t) => <DongGoiY key={t.id} tacGia={t} onThongBao={onThongBao} onChuaDangNhap={onChuaDangNhap} />)}
        </ul>
      </Card>
    </section>
  );
}

/** Danh sách dưới câu "Anh/chị chưa theo dõi ai" khi tab còn trống. */
export function GoiYTheoDoiTrong({ tacGia, onThongBao, onChuaDangNhap }: HanhDong & { readonly tacGia: readonly TacGiaGoiY[] }) {
  return (
    <section aria-labelledby="goi-y-theo-doi" className="flex flex-col gap-3">
      <h2 id="goi-y-theo-doi" className="m-0 kieu-body-strong text-foreground">Gợi ý theo dõi</h2>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {tacGia.map((t) => <DongGoiY key={t.id} tacGia={t} onThongBao={onThongBao} onChuaDangNhap={onChuaDangNhap} />)}
      </ul>
    </section>
  );
}
