import Link from "next/link";
import { Pin } from "lucide-react";
import { nhomLabel } from "@/lib/tai-lieu";
import type { ThuVienBaiItem } from "@/lib/schemas";
import { AnhBia } from "./AnhBia";
import { DongTacGia } from "./DongTacGia";
import { SoTuongTac } from "./SoTuongTac";

const LIEN_KET_BAI = "block rounded-[var(--radius-lg)] no-underline text-foreground";

/**
 * Bài ghim lớn đầu trang (frame 531:7733, 531:7939, 531:8056): 1440 ảnh trên chữ dưới; 768 ảnh bên trái; 390 ảnh trên, không phụ đề.
 * Cả thẻ là MỘT liên kết tới bài.
 */
export function BaiGhim({ bai }: { bai: ThuVienBaiItem }) {
  const nhom = nhomLabel(bai.nhom);
  return (
    <li className="list-none">
      <Link
        href={`/tai-lieu/${bai.slug}`}
        className={`${LIEN_KET_BAI} flex flex-col overflow-hidden border border-border bg-card md:flex-row md:gap-5 md:p-4 lg:flex-col lg:gap-0 lg:p-0`}
      >
        <AnhBia url={bai.anh_bia_url} tieuDe={bai.tieu_de} nhom={bai.nhom} ma={bai.ma_bai} className="md:w-[var(--hnca-anh-ghim-tablet)] md:shrink-0 md:rounded-[var(--radius)] lg:w-full lg:rounded-none" />
        <div className="flex min-w-0 flex-col gap-2 p-4 md:p-0 lg:p-5">
          <p className="flex items-center gap-1 kieu-caption text-primary lg:text-text-secondary">
            <Pin aria-hidden="true" strokeWidth={1.8} className="size-4 shrink-0" />
            <span className="lg:hidden">Ghim{nhom === null ? "" : ` · ${nhom}`}</span>
            <span className="hidden uppercase lg:inline">Bài ghim{nhom === null ? "" : ` · ${nhom}`}</span>
          </p>
          <h2 className="kieu-title-sm text-foreground lg:kieu-headline">{bai.tieu_de}</h2>
          {bai.phu_de === null ? null : <p className="hidden kieu-body text-text-secondary lg:block">{bai.phu_de}</p>}
          <DongTacGia hoTen={bai.tac_gia.ho_ten} dangLuc={bai.dang_luc} anChuCaiDuoiLg />
        </div>
      </Link>
    </li>
  );
}

/**
 * Một dòng bài trong danh sách (frame `Bài · …` 531:7754): nhóm, tiêu đề, phụ đề, tác giả; ảnh bìa nhỏ bên phải từ 768.
 * `hienSo` thêm số thích và số bình luận cạnh dòng tác giả (tab Đang theo dõi, frame 467:3958).
 */
export function DongBai({ bai, hienSo = false }: { bai: ThuVienBaiItem; hienSo?: boolean }) {
  const nhom = nhomLabel(bai.nhom);
  return (
    <li className="list-none border-b border-border-separator last:border-b-0">
      <Link href={`/tai-lieu/${bai.slug}`} className="flex gap-5 py-5 no-underline text-foreground md:p-5">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {nhom === null ? null : <p className="kieu-caption uppercase text-text-secondary">{nhom}</p>}
          <h2 className="kieu-title-sm text-foreground">{bai.tieu_de}</h2>
          {bai.phu_de === null ? null : <p className="kieu-body text-text-secondary">{bai.phu_de}</p>}
          {hienSo ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <DongTacGia hoTen={bai.tac_gia.ho_ten} dangLuc={bai.dang_luc} />
              <SoTuongTac soThich={bai.so_thich} soBinhLuan={bai.so_binh_luan} />
            </div>
          ) : (
            <DongTacGia hoTen={bai.tac_gia.ho_ten} dangLuc={bai.dang_luc} />
          )}
        </div>
        <AnhBia url={bai.anh_bia_url} tieuDe={bai.tieu_de} nhom={bai.nhom} ma={bai.ma_bai} className="hidden shrink-0 self-start rounded-[var(--radius)] md:block md:w-[var(--hnca-anh-dong-tablet)] lg:w-[var(--hnca-anh-dong)]" />
      </Link>
    </li>
  );
}
