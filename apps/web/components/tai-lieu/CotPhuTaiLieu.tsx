import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { ThuVienTongQuan } from "@/lib/schemas";
import { NHOM_LOC, nhomLabel } from "@/lib/tai-lieu";
import { cn } from "@/lib/utils";
import { AvatarChu } from "./AvatarChu";
import { hrefNhom } from "./LocNhom";

/**
 * Cột phụ của danh sách (frame `Cột phụ (340)` 531:7808): "Tác giả nổi bật" (tên và số bài, không nút Theo dõi) và "Nhóm bài"
 * kèm số bài, mỗi nhóm là liên kết lọc theo `?nhom=` (chỉ nhóm lọc được ở bản đọc, như chip). Chỉ hiện từ `xl`: dưới đó không có chỗ cho cột 340 cạnh dòng bài.
 */
export function CotPhuTaiLieu({ tongQuan, nhomDangChon }: { tongQuan: ThuVienTongQuan; nhomDangChon: string | null }) {
  const nhom = tongQuan.nhom.filter((n) => NHOM_LOC.some((l) => l.slug === n.nhom));
  const coNhom = nhom.length > 0;
  const coTacGia = tongQuan.tac_gia_noi_bat.length > 0;
  if (!coNhom && !coTacGia) return null;
  return (
    <aside aria-label="Thông tin danh sách tài liệu" className="hidden flex-col gap-5 xl:flex">
      {coTacGia ? (
        <Card className="flex flex-col gap-3 p-5">
          <h2 className="kieu-body-strong text-foreground">Tác giả nổi bật</h2>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {tongQuan.tac_gia_noi_bat.map((t) => (
              <li key={t.id} className="flex items-center gap-3">
                <AvatarChu hoTen={t.ho_ten} kichCo="md" className="bg-primary-fill text-primary" />
                <div className="flex min-w-0 flex-col">
                  <span className="truncate kieu-body-strong text-foreground">{t.ho_ten}</span>
                  <span className="kieu-caption text-text-secondary">{t.so_bai} bài</span>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {coNhom ? (
        <Card className="flex flex-col p-5">
          <h2 className="kieu-body-strong text-foreground">Nhóm bài</h2>
          <ul className="m-0 flex list-none flex-col p-0">
            {nhom.map((n) => {
              const dangChon = n.nhom === nhomDangChon;
              return (
                <li key={n.nhom}>
                  <Link
                    href={hrefNhom(n.nhom)}
                    aria-current={dangChon ? "page" : undefined}
                    className={cn("flex min-h-11 items-center gap-2 py-3 no-underline hover:bg-primary-fill", dangChon ? "text-primary kieu-body-strong" : "text-foreground kieu-body-admin")}
                  >
                    <span className="min-w-0 flex-1">{nhomLabel(n.nhom) ?? n.nhom}</span>
                    <span className="kieu-caption text-text-tertiary">{n.so_bai}</span>
                    <ChevronRight aria-hidden="true" strokeWidth={1.8} className="size-4 shrink-0" />
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}
    </aside>
  );
}

/** Khung xương của cột phụ khi đang tải (frame 531:8290). */
export function CotPhuDangTai() {
  return (
    <div className="hidden xl:block" aria-hidden="true">
      <Card className="flex flex-col gap-3 p-5">
        <Skeleton className="h-5 w-1/2" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </Card>
    </div>
  );
}
