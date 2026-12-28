import type { CSSProperties } from "react";
import { maBiaHopLe, mauBia, nhomLabel, type MauBia } from "@/lib/tai-lieu";
import { cn } from "@/lib/utils";

/** Toạ độ và cỡ chữ lấy từ khung 1200×675 (540:5772); đổi sang `cqw` để bìa co theo bề rộng ô chứa nó. */
const KHUNG = 1200;
const cq = (n: number): string => `${Number(((n * 100) / KHUNG).toFixed(4))}cqw`;

const LOP_NEN: Readonly<Record<MauBia, string>> = {
  2: "bg-category-2",
  3: "bg-category-3",
  4: "bg-category-4",
  5: "bg-category-5",
  6: "bg-category-6",
  7: "bg-category-7",
  8: "bg-category-8",
};

const CHU_TIEU_DE = { ngan: 76, vua: 60, dai: 52 } as const;
const NGAN_TOI_DA = 45;
const VUA_TOI_DA = 90;
/** Bài dài nhất (cỡ 52, bốn dòng) đặt tiêu đề cao hơn 10 để còn chỗ trước vạch chân (548:5790). */
const DINH_TIEU_DE = { thuong: 230, dai: 220 } as const;

/** Mã bài chìm: chữ trắng (token) độ mờ 14%. */
const MAU_MA_CHIM = "color-mix(in srgb, var(--color-text-on-scrim) 14%, transparent)";

const HE_CHU_TIEU_DE: CSSProperties = { fontFamily: "var(--font-family-heading)", lineHeight: 1.3 };

function kieuTieuDe(soKyTu: number): CSSProperties {
  const dai = soKyTu > VUA_TOI_DA;
  const co = soKyTu <= NGAN_TOI_DA ? CHU_TIEU_DE.ngan : dai ? CHU_TIEU_DE.dai : CHU_TIEU_DE.vua;
  return { ...HE_CHU_TIEU_DE, left: cq(80), top: cq(dai ? DINH_TIEU_DE.dai : DINH_TIEU_DE.thuong), width: cq(760), fontSize: cq(co) };
}

/** Mã 1–2 ký tự: cỡ 420; từ 3 ký tự: cỡ 300. Neo mép phải cách 56, tràn nhẹ mép dưới, không tràn mép phải. */
function kieuMaChim(ma: string): CSSProperties {
  const ngan = Array.from(ma).length <= 2;
  return { ...HE_CHU_TIEU_DE, color: MAU_MA_CHIM, lineHeight: 1, right: cq(56), top: cq(ngan ? 325 : 435), fontSize: cq(ngan ? 420 : 300) };
}

/**
 * Bìa tự dựng cho bài chưa có ảnh bìa (`.ai/DC-thu-vien-pr5a-web-doc.md` H6, phương án A, frame 540:5772): nền màu nhóm,
 * nhãn nhóm, tiêu đề, vạch + dòng chân, mã bài chìm. Dựng bằng HTML/CSS tại chỗ, không có ảnh nào được sinh hay lưu.
 * `aria-hidden` vì tiêu đề thật đã nằm cạnh ở dòng bài.
 *
 * Theo bề rộng của chính ô (container query): từ 480 bản đủ; 320–479 bỏ nhãn nhóm, ô vuông, vạch và dòng chân; dưới 320
 * bản gọn gồm ô vuông trắng và mã bài.
 */
export function BiaBaiTuDung({ tieuDe, nhom, ma }: { tieuDe: string; nhom: string | null; ma?: string | null }) {
  const maBai = maBiaHopLe(ma);
  const nhan = nhomLabel(nhom)?.toLocaleUpperCase("vi-VN") ?? null;
  return (
    <div
      data-slot="bia-tu-dung"
      data-mau={mauBia(nhom)}
      aria-hidden="true"
      className={cn("@container absolute inset-0 overflow-hidden text-text-on-scrim", LOP_NEN[mauBia(nhom)])}
    >
      <div data-slot="bia-day-du" className="absolute inset-0 hidden @min-[320px]:block">
        {maBai === null ? null : (
          <span data-slot="bia-ma-chim" className="absolute whitespace-nowrap font-bold" style={kieuMaChim(maBai)}>
            {maBai}
          </span>
        )}
        <p data-slot="bia-tieu-de" className="absolute line-clamp-4 break-words font-bold" style={kieuTieuDe(Array.from(tieuDe).length)}>
          {tieuDe}
        </p>
        <div data-slot="bia-chi-tu-480" className="hidden @min-[480px]:block">
          {nhan === null ? null : (
            <>
              <span data-slot="bia-o-vuong" className="absolute bg-text-on-scrim" style={{ left: cq(80), top: cq(80), width: cq(14), height: cq(14), borderRadius: cq(2) }} />
              <span
                data-slot="bia-nhan"
                className="absolute truncate font-semibold"
                style={{ fontFamily: "var(--font-family-heading)", left: cq(108), top: cq(74), maxWidth: cq(1012), fontSize: cq(24), lineHeight: 1.25, letterSpacing: "0.08em" }}
              >
                {nhan}
              </span>
            </>
          )}
          <span data-slot="bia-vach" className="absolute bg-text-on-scrim" style={{ left: cq(80), top: cq(560), width: cq(64), height: cq(4) }} />
          <span
            data-slot="bia-chan"
            className="absolute whitespace-nowrap font-medium"
            style={{ fontFamily: "var(--font-family-body)", left: cq(80), top: cq(584), fontSize: cq(24), lineHeight: 1.2 }}
          >
            Hưng Nghiệp Cùng AI · Tài liệu
          </span>
        </div>
      </div>
      <div data-slot="bia-gon" className="absolute inset-0 @min-[320px]:hidden">
        <span data-slot="bia-o-vuong" className="absolute bg-text-on-scrim" style={{ left: cq(94), top: cq(94), width: cq(60), height: cq(60), borderRadius: cq(8) }} />
        {maBai === null ? null : (
          <span data-slot="bia-ma" className="absolute whitespace-nowrap font-bold" style={{ fontFamily: "var(--font-family-heading)", lineHeight: 1, left: cq(94), top: cq(296), fontSize: cq(312) }}>
            {maBai}
          </span>
        )}
      </div>
    </div>
  );
}
