"use client";

/**
 * Một dòng của "Bài của tôi" (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H12, H13): nhãn, tiêu đề, dòng phụ, lý do cần sửa, hành động.
 * Nháp: từ 640px nút Ghost "Xoá nháp" đứng ngay trước "Viết tiếp"; dưới 640px "Xoá nháp" nằm trong menu "⋮" của dòng.
 * Từ 640px hành động đứng bên phải dòng (Figma 458:3783).
 */

import { AlertTriangle, MoreVertical, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { dongPhuBai, lyDoCanSua, nhanTrangThaiBai } from "@/lib/bai-cua-toi";
import type { BaiCuaToiDong } from "@/lib/tai-lieu-viet";
import { SoTuongTac } from "../SoTuongTac";
import { MenuThaoTac } from "./MenuThaoTac";

function MenuDong({ tieuDe, onXoa }: { readonly tieuDe: string; readonly onXoa: () => void }) {
  return (
    <MenuThaoTac
      className="relative sm:hidden"
      nhanNut={`Thêm hành động cho bài ${tieuDe}`}
      nhanMenu="Hành động"
      bieuTuongNut={<MoreVertical aria-hidden="true" strokeWidth={1.8} className="size-4" />}
      lopMauNut="text-text-secondary"
      muc={[{ nhan: "Xoá nháp", icon: Trash2, onChon: onXoa, kieu: "danger" }]}
    />
  );
}

/** Bài đã đăng hiện số thích và bình luận lấy từ chính dòng (frame 458:3783); bài chưa đăng không hiện hai số. */
export function DongBaiCuaToi({ bai, onXoaNhap }: { readonly bai: BaiCuaToiDong; readonly onXoaNhap: (bai: BaiCuaToiDong) => void }) {
  const nhan = nhanTrangThaiBai(bai);
  const lyDo = lyDoCanSua(bai);
  const hrefViet = `/tai-lieu/viet/${encodeURIComponent(bai.id)}`;
  const hrefDoc = `/tai-lieu/${encodeURIComponent(bai.slug)}`;
  const coNhap = bai.trang_thai === "nhap" && !bai.la_bai_doi;
  const hanhDong = [
    bai.trang_thai === "tu_choi" && !bai.la_bai_doi ? <ButtonLink key="sua" href={hrefViet} variant="primary" size="md">Sửa và gửi lại</ButtonLink> : null,
    coNhap ? <Button key="xoa" variant="ghost" aria-label={`Xoá nháp “${bai.tieu_de}”`} onClick={() => onXoaNhap(bai)} className="hidden sm:inline-flex">Xoá nháp</Button> : null,
    coNhap ? <ButtonLink key="viet" href={hrefViet} variant="secondary">Viết tiếp</ButtonLink> : null,
    bai.trang_thai === "cho_duyet" ? <ButtonLink key="xem" href={hrefViet} variant="ghost">Xem bài</ButtonLink> : null,
    bai.trang_thai === "da_dang" ? <ButtonLink key="doc" href={hrefDoc} variant="ghost">Xem bài</ButtonLink> : null,
    bai.trang_thai === "da_dang" && !bai.la_bai_doi ? <ButtonLink key="sua-bai" href={hrefViet} variant="secondary">Sửa bài</ButtonLink> : null,
  ].filter((n) => n !== null);
  return (
    <li data-trang-thai={bai.trang_thai} className="list-none border-b border-border-separator p-5 last:border-b-0">
      {/* Từ 640px hành động nằm bên phải, canh giữa dọc với khối chữ; lý do cần sửa trải hết bề rộng ở hàng dưới.
          Dưới 640px hành động xuống cuối dòng, sau lý do. */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-3 sm:items-center">
        <div className="col-start-1 row-start-1 flex min-w-0 flex-col gap-2">
          <div>
            <Badge badge={nhan} />
          </div>
          <h2 className="m-0 kieu-title-sm text-foreground">{bai.tieu_de}</h2>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="m-0 kieu-body-admin text-text-secondary">{dongPhuBai(bai)}</p>
            {bai.trang_thai === "da_dang" && bai.so_thich !== undefined && bai.so_binh_luan !== undefined ? <SoTuongTac soThich={bai.so_thich} soBinhLuan={bai.so_binh_luan} /> : null}
          </div>
          {bai.trang_thai === "go" && bai.ly_do_go !== null ? <p className="m-0 kieu-body-admin text-text-secondary">Lý do gỡ: {bai.ly_do_go}</p> : null}
        </div>
        {hanhDong.length === 0 ? null : (
          <div
            className={`col-span-2 flex flex-wrap items-center gap-2 sm:col-span-1 sm:col-start-2 sm:row-start-1 sm:flex-nowrap ${
              lyDo === null ? "row-start-2" : "row-start-3"
            }`}
          >
            {hanhDong}
          </div>
        )}
        {coNhap ? (
          <div className="col-start-2 row-start-1 self-start sm:hidden">
            <MenuDong tieuDe={bai.tieu_de} onXoa={() => onXoaNhap(bai)} />
          </div>
        ) : null}
        {lyDo === null ? null : (
          <div className="col-span-2 row-start-2 flex items-start gap-2 rounded-[var(--radius)] bg-danger-fill px-4 py-3 text-danger-ink">
            <AlertTriangle aria-hidden="true" strokeWidth={1.8} className="mt-0.5 size-4 shrink-0" />
            <div className="kieu-body-admin">
              <p className="m-0 font-semibold">{lyDo.tieuDe}</p>
              <p className="m-0 mt-1 whitespace-pre-line">{lyDo.noiDung}</p>
            </div>
          </div>
        )}
      </div>
    </li>
  );
}
