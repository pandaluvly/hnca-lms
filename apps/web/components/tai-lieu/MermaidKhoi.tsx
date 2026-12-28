"use client";

import { useEffect, useId, useState } from "react";

const FONT_SO_DO = "Arial, Helvetica, sans-serif";

function kichThuoc(svg: string): { w: number; h: number } | null {
  const m = /viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/.exec(svg);
  if (m === null) return null;
  const w = Math.round(Number(m[1]));
  const h = Math.round(Number(m[2]));
  return w > 0 && h > 0 ? { w, h } : null;
}

/**
 * Sơ đồ mermaid trong bài, tải thư viện CHỈ khi bài có khối ```mermaid (`import()` động nên bài thường không kéo theo nó).
 * Mermaid chạy `securityLevel: "strict"` và kết quả đưa vào `<img>` bằng data URL — ảnh SVG không chạy script nào dù nguồn có gì.
 * Chữ trong sơ đồ dùng font hệ thống: ảnh SVG nằm trong `<img>` không thấy font tải của trang, nên đo bằng font nào thì vẽ bằng đúng font đó.
 * Mermaid đo sơ đồ trong một vùng tạm `.hn-vung-so-do` đã tắt transition/animation: khi người dùng bật giảm chuyển động, quy tắc toàn cục
 * (0,01ms) làm nó đo lúc các nút chưa vào vị trí và cắt sơ đồ.
 * Kích thước ảnh lấy từ `viewBox` (SVG của mermaid chỉ ghi `width="100%"`). Chưa vẽ xong hoặc mã lỗi ⇒ hiện mã nguồn sơ đồ.
 */
export function MermaidKhoi({ code }: { code: string }) {
  const id = `mmd${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [svg, setSvg] = useState<{ src: string; w: number; h: number } | null>(null);
  const [loi, setLoi] = useState(false);

  useEffect(() => {
    let huy = false;
    setSvg(null);
    setLoi(false);
    import("mermaid")
      .then(async ({ default: mermaid }) => {
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", htmlLabels: false, flowchart: { htmlLabels: false }, theme: "neutral", fontFamily: FONT_SO_DO });
        const vung = document.createElement("div");
        vung.className = "hn-vung-so-do fixed -left-full top-0 w-screen";
        vung.setAttribute("aria-hidden", "true");
        document.body.appendChild(vung);
        try {
          const ketQua = await mermaid.render(id, code, vung);
          const kt = kichThuoc(ketQua.svg);
          if (kt === null) throw new Error("svg không có viewBox");
          if (!huy) setSvg({ src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(ketQua.svg)}`, ...kt });
        } finally {
          vung.remove();
        }
      })
      .catch(() => {
        if (!huy) setLoi(true);
      });
    return () => {
      huy = true;
    };
  }, [code, id]);

  if (svg !== null) {
    return (
      <figure className="m-0 overflow-x-auto rounded-[var(--radius)] border border-border-separator bg-card p-4">
        <img alt="Sơ đồ trong bài" src={svg.src} width={svg.w} height={svg.h} className="mx-auto block h-auto max-w-full" />
      </figure>
    );
  }
  return (
    <figure className="m-0">
      <figcaption className="mb-2 kieu-caption text-text-secondary">{loi ? "Chưa vẽ được sơ đồ, mã nguồn sơ đồ:" : "Đang vẽ sơ đồ…"}</figcaption>
      <pre className="m-0 overflow-x-auto rounded-[var(--radius)] bg-surface-sunken p-4 kieu-body-admin text-foreground"><code>{code}</code></pre>
    </figure>
  );
}
