import { ngayDang } from "@/lib/tai-lieu";
import { AvatarChu } from "./AvatarChu";

/**
 * "[chữ cái] Tên · 26/11/2026" — dòng tác giả của dòng bài và bài ghim (frame 531:7742). `anChuCaiDuoiLg`: bài ghim dưới 1024 chỉ ghi
 * tên và ngày (khung 531:7939, 531:8056).
 */
export function DongTacGia({ hoTen, dangLuc, anChuCaiDuoiLg = false }: { hoTen: string; dangLuc: string; anChuCaiDuoiLg?: boolean }) {
  return (
    <p className="flex min-w-0 items-center gap-2 kieu-caption text-text-primary">
      <AvatarChu hoTen={hoTen} className={anChuCaiDuoiLg ? "max-lg:hidden" : undefined} />
      <span className="min-w-0 truncate">{hoTen}</span>
      <span aria-hidden="true" className="text-text-tertiary">·</span>
      <time dateTime={dangLuc} className="shrink-0 text-text-tertiary">{ngayDang(dangLuc)}</time>
    </p>
  );
}
