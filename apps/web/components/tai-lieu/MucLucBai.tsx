"use client";

import { useEffect, useState } from "react";
import type { MucLuc } from "@/lib/tai-lieu";
import { cn } from "@/lib/utils";

/**
 * "Trong bài này" (frame `Mục lục` 494:5276): hiện từ 1280, dính khi cuộn. Ngăn Bé Thông đang mở thì chỉ còn đủ chỗ từ 1920. Mục đang đọc là tiêu đề `##` gần đầu màn nhất đã
 * cuộn qua; dấu hiệu là vạch trái dày + chữ đậm + màu nhấn (không chỉ màu).
 */
export function MucLucBai({ muc }: { muc: readonly MucLuc[] }) {
  const [dangDoc, setDangDoc] = useState<string | null>(muc[0]?.id ?? null);

  useEffect(() => {
    if (muc.length === 0 || typeof IntersectionObserver !== "function") return;
    const phanTu = muc.map((m) => document.getElementById(m.id)).filter((e): e is HTMLElement => e !== null);
    const hienThi = new Set<string>();
    const quanSat = new IntersectionObserver(
      (cacLan) => {
        for (const lan of cacLan) {
          if (lan.isIntersecting) hienThi.add(lan.target.id);
          else hienThi.delete(lan.target.id);
        }
        const dau = muc.find((m) => hienThi.has(m.id));
        if (dau !== undefined) setDangDoc(dau.id);
      },
      { rootMargin: "0px 0px -70% 0px" },
    );
    phanTu.forEach((e) => quanSat.observe(e));
    return () => quanSat.disconnect();
  }, [muc]);

  if (muc.length === 0) return null;
  return (
    <nav aria-label="Trong bài này" className="sticky top-24 hidden w-[var(--hnca-muc-luc)] shrink-0 flex-col gap-1 pt-24 xl:flex group-has-[[data-be-thong]]/doc:hidden wide:group-has-[[data-be-thong]]/doc:flex">
      <p className="m-0 kieu-label-sm uppercase font-semibold text-text-tertiary">Trong bài này</p>
      <ul className="m-0 mt-2 flex list-none flex-col p-0">
        {muc.map((m) => {
          const dang = m.id === dangDoc;
          return (
            <li key={m.id}>
              <a
                href={`#${m.id}`}
                aria-current={dang ? "location" : undefined}
                className={cn(
                  "block py-2 pl-3.5 no-underline kieu-label",
                  dang ? "border-l-3 border-primary font-semibold text-primary-ink" : "border-l border-border-separator font-normal text-text-secondary hover:text-foreground",
                )}
              >
                {m.tieu_de}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
