"use client";

import Link from "next/link";
import { Check } from "lucide-react";
import { Dropdown } from "@/components/ui/dropdown";
import { NHOM_LOC } from "@/lib/tai-lieu";
import { cn } from "@/lib/utils";

const CHIP = "inline-flex min-h-11 items-center gap-1 rounded-[var(--radius-pill)] border px-3 py-2 no-underline transition-colors duration-[var(--motion-duration-fast)] ease-standard";

/** Địa chỉ danh sách đã lọc: `?nhom=` giữ nhóm trong URL, "Tất cả" là `/tai-lieu` trần. */
export function hrefNhom(nhom: string | null): string {
  return nhom === null ? "/tai-lieu" : `/tai-lieu?nhom=${encodeURIComponent(nhom)}`;
}

/**
 * Lọc theo nhóm (frame `Lọc theo nhóm` 531:7721 và ô chọn 531:7939): chip từ 1024, ô chọn dưới 1024 (khung 768 `531:8056` vẽ ô chọn). Chip là liên kết có `aria-current`,
 * mục đang chọn có dấu check và chữ đậm hơn (không chỉ đổi màu).
 */
export function LocNhom({ nhom, onChon }: { nhom: string | null; onChon: (nhom: string | null) => void }) {
  return (
    <>
      <div className="lg:hidden">
        <label htmlFor="tai-lieu-nhom" className="mb-2 block kieu-label text-text-primary">Nhóm bài</label>
        <Dropdown
          id="tai-lieu-nhom"
          value={nhom ?? ""}
          options={[{ value: "", label: "Tất cả nhóm" }, ...NHOM_LOC.map((n) => ({ value: n.slug, label: n.label }))]}
          onChange={(v) => onChon(v === "" ? null : v)}
          controlClassName="min-h-[var(--hnca-control-md)]"
        />
      </div>
      <nav aria-label="Lọc theo nhóm bài" className="hidden lg:block">
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
          <li>
            <Link href={hrefNhom(null)} aria-current={nhom === null ? "page" : undefined} className={cn(CHIP, nhom === null ? "border-primary bg-primary-fill text-primary kieu-body-strong" : "border-border bg-card text-foreground kieu-body-admin hover:bg-primary-fill")}>
              {nhom === null ? <Check aria-hidden="true" strokeWidth={1.8} className="size-4" /> : null}
              Tất cả
            </Link>
          </li>
          {NHOM_LOC.map((n) => {
            const dangChon = n.slug === nhom;
            return (
              <li key={n.slug}>
                <Link href={hrefNhom(n.slug)} aria-current={dangChon ? "page" : undefined} className={cn(CHIP, dangChon ? "border-primary bg-primary-fill text-primary kieu-body-strong" : "border-border bg-card text-foreground kieu-body-admin hover:bg-primary-fill")}>
                  {dangChon ? <Check aria-hidden="true" strokeWidth={1.8} className="size-4" /> : null}
                  {n.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}
