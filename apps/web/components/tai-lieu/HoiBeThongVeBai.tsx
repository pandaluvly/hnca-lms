"use client";

/**
 * Ô "Hỏi Bé Thông về bài này" cuối trang đọc và bảng Bé Thông mở từ ô đó (`.ai/DC-thu-vien-pr5b-hoi-be-thong.md` H2–H4;
 * Figma 494:5136, 499:5162, 551:5779; 1024–1279: 560:6064, 560:6097).
 *
 * Một bảng, hai dạng theo bề rộng:
 *  - từ 1280: ngăn phải cạnh bài, vùng `complementary`, không lớp phủ, không khoá cuộn, không bẫy focus;
 *  - dưới 1280: toàn màn (`dialog`), thu được xuống thanh nổi để đọc lại bài.
 * Thu nhỏ chỉ ẩn bảng, không gỡ khỏi cây: cuộc trò chuyện, chữ đang gõ và câu đang chờ trả lời còn nguyên. Chỉ nút X (và
 * Escape trong ngăn) mới đóng hẳn.
 *
 * Thuộc tính `data-be-thong` (`mo` | `thu`) là chỗ khung trang đọc để chừa chỗ: `AppShell` chừa lề phải từ 1280, trang đọc
 * chừa đệm dưới khi thu và ẩn mục lục.
 */

import { useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { MessageCircle } from "lucide-react";
import { AssistantPanel } from "@/components/assistant/AssistantPanel";
import { Button } from "@/components/ui/button";
import { duocHoiBeThong } from "@/lib/be-thong";
import { cachGoiTuMe } from "@/lib/cach-goi";
import { cauHoiVeBai, type BaiDangHoi } from "@/lib/hoi-be-thong";
import { MOTION_BASE_MS } from "@/lib/motion";
import { laHocVien } from "@/lib/roles";
import { ShellSessionContext } from "@/lib/shell-session";
import { useModalBehavior } from "@/lib/use-modal-behavior";
import { useTuXl } from "@/lib/use-tu-xl";
import { cn } from "@/lib/utils";

const KHONG_GOI_Y_NHANH = [] as const;

export function HoiBeThongVeBai({ slug, tieuDe, goiY }: BaiDangHoi & { readonly goiY: string | null | undefined }) {
  const me = useContext(ShellSessionContext)?.me ?? null;
  const tuXl = useTuXl();
  const [trangThai, setTrangThai] = useState<"dong" | "mo" | "thu">("dong");
  // Bảng đã đóng còn ở lại thêm một `--motion-duration-base` để chạy animation ra.
  const [dangDong, setDangDong] = useState(false);
  const [lanMo, setLanMo] = useState(0);
  const [caoTopbar, setCaoTopbar] = useState(0);
  const nutMo = useRef<HTMLButtonElement>(null);
  const bang = useRef<HTMLDivElement>(null);
  const thanhNoi = useRef<HTMLButtonElement>(null);
  const henGo = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canFocus = useRef<"o-hoi" | "thanh-noi" | null>(null);

  const boHenGo = () => {
    if (henGo.current !== null) clearTimeout(henGo.current);
    henGo.current = null;
  };
  useEffect(() => boHenGo, []);

  const focusOHoi = () => bang.current?.querySelector("textarea")?.focus();

  const mo = () => {
    if (trangThai === "mo") {
      focusOHoi();
      return;
    }
    canFocus.current = "o-hoi";
    if (trangThai === "dong") {
      boHenGo();
      setDangDong(false);
      setLanMo((n) => n + 1);
    }
    setTrangThai("mo");
  };
  const thuNho = () => {
    canFocus.current = "thanh-noi";
    setTrangThai("thu");
  };
  const dong = () => {
    setTrangThai("dong");
    setDangDong(true);
    boHenGo();
    henGo.current = setTimeout(() => setDangDong(false), MOTION_BASE_MS);
    queueMicrotask(() => nutMo.current?.focus());
  };

  const toanMan = !tuXl && trangThai === "mo";
  // Dưới 1280: Tab xoay vòng, khoá cuộn nền; Escape thu xuống thanh nổi (không mất cuộc trò chuyện).
  useModalBehavior({ active: toanMan, containerRef: bang, onEscape: thuNho, restoreFocus: false });

  // Khai SAU `useModalBehavior`: lúc mở lại từ thanh nổi, focus vào ô hỏi chứ không phải nút đầu tiên của bảng.
  useEffect(() => {
    const dich = canFocus.current;
    canFocus.current = null;
    if (dich === "thanh-noi") thanhNoi.current?.focus();
    else if (dich === "o-hoi") focusOHoi();
  }, [trangThai, lanMo]);

  // Ngăn phải bắt đầu ngay dưới topbar, mà topbar không cao cố định. Topbar là `header` đầu tiên của trang.
  const dangVe = trangThai !== "dong" || dangDong;
  useLayoutEffect(() => {
    if (!dangVe) return;
    const topbar = document.querySelector("header");
    if (topbar === null) return;
    const doCao = () => setCaoTopbar(topbar.getBoundingClientRect().height);
    doCao();
    if (typeof ResizeObserver !== "function") return;
    const theoDoi = new ResizeObserver(doCao);
    theoDoi.observe(topbar);
    return () => theoDoi.disconnect();
  }, [dangVe]);

  if (!duocHoiBeThong(me)) return null;

  const cau = cauHoiVeBai(goiY, cachGoiTuMe(me));
  const an = dangDong || (trangThai === "thu" && !tuXl);
  const phimTrongNgan = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
    event.preventDefault();
    dong();
  };

  return (
    <>
      <section aria-labelledby="hoi-be-thong-ve-bai" className="mt-5 flex flex-col gap-2 rounded-[var(--radius-lg)] bg-primary-fill p-4 lg:gap-3 lg:border lg:bg-card lg:p-5">
        <h2 id="hoi-be-thong-ve-bai" className="m-0 kieu-title-sm text-foreground">Hỏi Bé Thông về bài này</h2>
        <p className="m-0 kieu-body text-text-secondary">{cau}</p>
        <Button ref={nutMo} variant="secondary" className="w-full md:w-auto md:self-start" onClick={mo}>
          <MessageCircle aria-hidden="true" strokeWidth={1.8} />
          Hỏi Bé Thông
        </Button>
      </section>
      {dangVe ? (
        <div
          ref={bang}
          role={tuXl ? "complementary" : "dialog"}
          aria-modal={tuXl ? undefined : true}
          aria-label="Bé Thông"
          tabIndex={-1}
          data-be-thong={trangThai === "dong" ? undefined : trangThai}
          aria-hidden={an ? true : undefined}
          inert={an}
          onKeyDown={tuXl ? phimTrongNgan : undefined}
          style={{ "--hnca-topbar-do": `${caoTopbar}px` } as CSSProperties}
          className={cn(
            dangDong ? "hn-panel-ra" : "hn-panel-vao",
            "fixed inset-0 z-[var(--z-modal)] flex flex-col overflow-hidden bg-card pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] max-xl:h-[100dvh]",
            "xl:top-[var(--hnca-topbar-do)] xl:left-auto xl:z-[var(--z-sticky)] xl:w-[var(--hnca-ngan-be-thong)] xl:border-l xl:pt-0",
            trangThai === "thu" && "max-xl:invisible",
          )}
        >
          <div className="mx-auto flex h-full min-h-0 w-full max-w-[calc(var(--hnca-khung-tablet)+var(--space-8))] flex-col xl:max-w-none">
            <AssistantPanel
              key={lanMo}
              mobile
              quickActions={KHONG_GOI_Y_NHANH}
              cachGoi={cachGoiTuMe(me)}
              workspace={me === null || laHocVien(me.roles) ? "hoc_vien" : "staff"}
              bai={{ slug, tieuDe }}
              cauDienSan={cau}
              onCollapse={thuNho}
              onClose={dong}
            />
          </div>
        </div>
      ) : null}
      {trangThai === "thu" ? (
        <button
          ref={thanhNoi}
          type="button"
          onClick={mo}
          className="hn-hien-len fixed inset-x-4 bottom-[calc(var(--bottom-nav-height)+env(safe-area-inset-bottom)+var(--space-2))] z-[var(--z-sticky)] mx-auto flex min-h-[var(--hnca-thanh-be-thong)] max-w-[var(--hnca-khung-tablet)] items-center gap-3 rounded-[var(--radius)] border border-border-control bg-card px-3 py-2 text-left shadow-elevation-2 lg:bottom-[calc(env(safe-area-inset-bottom)+var(--space-4))] lg:left-[calc(var(--spacing)*58+var(--space-4))] xl:hidden"
        >
          <MessageCircle aria-hidden="true" strokeWidth={1.8} className="size-5 shrink-0" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="kieu-body-strong text-foreground">Bé Thông</span>
            <span className="truncate kieu-caption text-text-secondary">Đang hỏi về: {tieuDe}</span>
          </span>
          <span className="kieu-label text-primary-ink">Mở</span>
        </button>
      ) : null}
    </>
  );
}
