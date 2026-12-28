"use client";

/**
 * Ô ảnh bìa của trình soạn (`.ai/DC-thu-vien-anh-bia.md` W1–W4, frame 569:6499 và 569:6623): chưa có ảnh, đang tải, đã có ảnh, tải lỗi,
 * tệp không hợp lệ, khoá. Ô không gọi API: chọn tệp thì nhờ `taiLen`, bỏ ảnh thì nhờ `bo`. Lỗi hiện ngay tại ô, không toast.
 */

import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { AlertCircle, ImageIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isAbortError } from "@/lib/api";
import { lyDoAnhBiaKhongHopLe } from "@/lib/tai-lieu-viet";

export interface AnhBiaDat {
  readonly id: string;
  readonly url: string;
}

export interface TuyChonDatAnhBia {
  readonly signal: AbortSignal;
  readonly onTienDo: (phanTram: number) => void;
}

/** `chua-du-dieu-kien` ⇒ chưa gọi API nào; `chu` là câu hiện ở ô. */
export type KetQuaDatAnhBia = { readonly loai: "xong"; readonly anh: AnhBiaDat } | { readonly loai: "chua-du-dieu-kien"; readonly chu: string };

const CHU_THEM = "Thêm ảnh bìa (16:9, jpg/png/webp, tối đa 5 MB)";
const CHU_LOI_TAI = "Chưa tải được ảnh mới. Kiểm mạng rồi thử lại.";
const CHU_LOI_BO = "Chưa bỏ được ảnh bìa. Kiểm mạng rồi thử lại.";
const CHU_KHOA = "Ảnh bìa của bài đã đăng do người duyệt đổi. Nhờ người duyệt đổi.";
const MIME_CHON = "image/jpeg,image/png,image/webp";

type Pha =
  | { readonly k: "yen" }
  | { readonly k: "tai"; readonly phanTram: number }
  | { readonly k: "bo" }
  | { readonly k: "loi-tai"; readonly tep: File }
  | { readonly k: "loi-bo" }
  | { readonly k: "loi-tep"; readonly chu: string };

const KHUNG_ANH = "relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-[var(--radius-lg)] bg-surface-sunken";
const KHUNG_DANG_KE = "flex min-h-[var(--hnca-control-lg)] w-full items-center justify-center gap-2 rounded-[var(--radius-lg)] border border-dashed px-4 py-5 kieu-body-admin";

function DongLoi({ chu }: { readonly chu: string }) {
  return (
    <p role="alert" className="m-0 flex items-start gap-2 kieu-body-admin text-danger-ink">
      <AlertCircle aria-hidden="true" strokeWidth={1.8} className="mt-0.5 size-4 shrink-0" />
      <span>{chu}</span>
    </p>
  );
}

export function OAnhBia({
  anh,
  khoa,
  trucTuyen,
  taiLen,
  bo,
}: {
  /** Ảnh bìa đang đặt theo server, hoặc `null`. */
  readonly anh: AnhBiaDat | null;
  /** Học viên mở bài đã đăng: không đổi được. */
  readonly khoa: boolean;
  readonly trucTuyen: boolean;
  readonly taiLen: (tep: File, tuy: TuyChonDatAnhBia) => Promise<KetQuaDatAnhBia>;
  readonly bo: () => Promise<void>;
}) {
  const [pha, setPha] = useState<Pha>({ k: "yen" });
  const [anhLoi, setAnhLoi] = useState<string | null>(null);
  const [keoVao, setKeoVao] = useState(false);
  const oChonRef = useRef<HTMLInputElement>(null);
  const huyRef = useRef<AbortController | null>(null);
  const maId = useId();

  useEffect(() => () => huyRef.current?.abort(), []);

  async function tai(tep: File) {
    const lyDo = lyDoAnhBiaKhongHopLe(tep);
    if (lyDo !== null) {
      setPha({ k: "loi-tep", chu: lyDo });
      return;
    }
    const dk = new AbortController();
    huyRef.current = dk;
    setPha({ k: "tai", phanTram: 0 });
    try {
      const kq = await taiLen(tep, { signal: dk.signal, onTienDo: (phanTram) => setPha((p) => (p.k === "tai" ? { k: "tai", phanTram } : p)) });
      if (dk.signal.aborted) {
        setPha({ k: "yen" });
        return;
      }
      setPha(kq.loai === "xong" ? { k: "yen" } : { k: "loi-tep", chu: kq.chu });
    } catch (err) {
      if (dk.signal.aborted || isAbortError(err)) {
        setPha({ k: "yen" });
        return;
      }
      setPha({ k: "loi-tai", tep });
    } finally {
      if (huyRef.current === dk) huyRef.current = null;
    }
  }

  async function boAnh() {
    setPha({ k: "bo" });
    try {
      await bo();
      setPha({ k: "yen" });
    } catch {
      setPha({ k: "loi-bo" });
    }
  }

  function chonTep(tep: File | undefined) {
    if (tep !== undefined && trucTuyen) void tai(tep);
  }

  function khiTha(e: DragEvent<HTMLElement>) {
    e.preventDefault();
    setKeoVao(false);
    chonTep(e.dataTransfer.files[0]);
  }

  const batDuoc = !khoa && trucTuyen && pha.k !== "bo";

  if (khoa) {
    return (
      <section aria-label="Ảnh bìa" className="flex flex-col gap-2">
        {anh !== null && anhLoi !== anh.url ? (
          <div className={KHUNG_ANH}>
            <img src={anh.url} alt="Ảnh bìa của bài" onError={() => setAnhLoi(anh.url)} className="absolute inset-0 size-full object-cover" />
          </div>
        ) : (
          <div className={KHUNG_ANH}>
            <ImageIcon aria-hidden="true" strokeWidth={1.8} className="size-5 text-text-on-disabled" />
          </div>
        )}
        <p className="m-0 kieu-body-admin text-text-secondary">{CHU_KHOA}</p>
      </section>
    );
  }

  const oChon = (
    <input
      ref={oChonRef}
      type="file"
      data-anh-bia=""
      aria-label="Chọn ảnh bìa"
      accept={MIME_CHON}
      className="sr-only"
      tabIndex={-1}
      onChange={(e) => {
        const tep = e.target.files?.[0];
        e.target.value = "";
        chonTep(tep);
      }}
    />
  );

  if (pha.k === "tai") {
    return (
      <section aria-label="Ảnh bìa" className="flex flex-col gap-3 rounded-[var(--radius-lg)] border border-border bg-card p-5">
        <div className="flex items-center gap-3">
          <ImageIcon aria-hidden="true" strokeWidth={1.8} className="size-5 shrink-0 text-text-secondary" />
          <p role="status" className="m-0 min-w-0 flex-1 kieu-body-admin text-foreground">
            Đang tải ảnh bìa<span aria-hidden="true">… {pha.phanTram}%</span>
            <span className="sr-only">, đã tải {Math.floor(pha.phanTram / 25) * 25}%</span>
          </p>
          <Button variant="ghost" onClick={() => huyRef.current?.abort()}>
            Huỷ
          </Button>
        </div>
        <div
          role="progressbar"
          aria-label="Tiến độ tải ảnh bìa"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pha.phanTram}
          className="h-1.5 w-full overflow-hidden rounded-full bg-surface-sunken"
        >
          <div className="h-full bg-primary" style={{ width: `${pha.phanTram}%` }} />
        </div>
      </section>
    );
  }

  const loiTep = pha.k === "loi-tep" ? pha.chu : null;

  return (
    <section aria-label="Ảnh bìa" className="flex flex-col gap-3">
      {oChon}
      {anh === null ? (
        <button
          type="button"
          disabled={!batDuoc}
          aria-describedby={loiTep === null ? undefined : maId}
          onClick={() => oChonRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            if (batDuoc) setKeoVao(true);
          }}
          onDragLeave={() => setKeoVao(false)}
          onDrop={(e) => (batDuoc ? khiTha(e) : e.preventDefault())}
          className={`${KHUNG_DANG_KE} ${
            batDuoc ? (loiTep === null ? "border-border-control text-text-secondary" : "border-danger-ink text-text-secondary") : "cursor-not-allowed border-border-disabled text-text-on-disabled"
          } ${keoVao ? "bg-primary-fill" : ""}`}
        >
          <ImageIcon aria-hidden="true" strokeWidth={1.8} className="size-5 shrink-0" />
          <span className="text-balance">{CHU_THEM}</span>
        </button>
      ) : (
        <div className={KHUNG_ANH}>
          {anhLoi === anh.url ? (
            <ImageIcon aria-hidden="true" strokeWidth={1.8} className="size-5 text-text-secondary" />
          ) : (
            <img src={anh.url} alt="Ảnh bìa của bài" onError={() => setAnhLoi(anh.url)} className="absolute inset-0 size-full object-cover" />
          )}
        </div>
      )}
      {loiTep === null ? null : <div id={maId}><DongLoi chu={loiTep} /></div>}
      {pha.k === "loi-tai" ? <DongLoi chu={CHU_LOI_TAI} /> : null}
      {pha.k === "loi-bo" ? <DongLoi chu={CHU_LOI_BO} /> : null}
      {pha.k === "loi-tai" ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Button variant="secondary" disabled={!trucTuyen} className="max-sm:w-full" onClick={() => void tai(pha.tep)}>
            Thử lại
          </Button>
          <Button variant="ghost" className="max-sm:w-full" onClick={() => setPha({ k: "yen" })}>
            Bỏ qua
          </Button>
        </div>
      ) : null}
      {anh !== null && pha.k !== "loi-tai" ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Button variant="secondary" disabled={!batDuoc} className="max-sm:w-full" onClick={() => oChonRef.current?.click()}>
            Đổi ảnh
          </Button>
          <Button variant="ghost" disabled={!batDuoc} loading={pha.k === "bo" ? true : undefined} loadingText="Đang bỏ…" className="max-sm:w-full" onClick={() => void boAnh()}>
            Bỏ ảnh bìa
          </Button>
        </div>
      ) : null}
    </section>
  );
}
