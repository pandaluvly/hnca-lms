"use client";

/**
 * Khung chữ chạy theo video (T9b): mỗi cue một dòng — mốc, tên người nói, chữ. Dòng đang phát sáng; bấm dòng thì
 * tua video tới đó. Tự cuộn dòng đang phát vào giữa khung, trừ `TAM_DUNG_TU_CUON_MS` sau lần người xem tự cuộn.
 */

import { useEffect, useRef } from "react";
import { PHU_DE_VUNG_LABEL } from "@/lib/messages";
import { formatCueTime, type VttCue } from "@/lib/vtt";

/** Sau khi người xem tự cuộn khung, khung đứng yên chừng này rồi mới lại tự cuộn theo video. */
export const TAM_DUNG_TU_CUON_MS = 5_000;

function canDongVaoGiua(khung: HTMLElement, dong: HTMLElement): void {
  khung.scrollTop = Math.max(0, dong.offsetTop - (khung.clientHeight - dong.offsetHeight) / 2);
}

export function SessionTranscriptPanel({
  cues,
  activeIndex,
  onSeek,
}: {
  readonly cues: readonly VttCue[];
  /** Chỉ số cue đang phát; -1 = chưa tới cue nào. */
  readonly activeIndex: number;
  readonly onSeek: (cue: VttCue) => void;
}) {
  const khungRef = useRef<HTMLDivElement>(null);
  const dongRef = useRef<(HTMLLIElement | null)[]>([]);
  const dangTamDungRef = useRef(false);
  const hetTamDungRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRef = useRef(activeIndex);

  useEffect(() => {
    activeRef.current = activeIndex;
    const khung = khungRef.current;
    const dong = dongRef.current[activeIndex];
    if (dangTamDungRef.current || khung === null || !dong) return;
    canDongVaoGiua(khung, dong);
  }, [activeIndex]);

  useEffect(
    () => () => {
      if (hetTamDungRef.current !== null) clearTimeout(hetTamDungRef.current);
    },
    [],
  );

  /** Gọi từ thao tác của chính người xem (lăn chuột, vuốt, kéo thanh cuộn) — cuộn do code đặt không đi qua đây. */
  function nguoiXemTuCuon(): void {
    dangTamDungRef.current = true;
    if (hetTamDungRef.current !== null) clearTimeout(hetTamDungRef.current);
    hetTamDungRef.current = setTimeout(() => {
      hetTamDungRef.current = null;
      dangTamDungRef.current = false;
      const khung = khungRef.current;
      const dong = dongRef.current[activeRef.current];
      if (khung !== null && dong) canDongVaoGiua(khung, dong);
    }, TAM_DUNG_TU_CUON_MS);
  }

  return (
    <div
      ref={khungRef}
      role="region"
      aria-label={PHU_DE_VUNG_LABEL}
      onWheel={nguoiXemTuCuon}
      onTouchMove={nguoiXemTuCuon}
      onPointerDown={(e) => {
        // Chạm vào thanh cuộn: sự kiện đích là chính khung, không phải một dòng bên trong.
        if (e.target === e.currentTarget) nguoiXemTuCuon();
      }}
      className="relative max-h-60 overflow-y-auto overscroll-contain rounded-[var(--radius-lg)] border border-border md:max-h-80"
    >
      <ul>
        {cues.map((cue, i) => {
          const dangPhat = i === activeIndex;
          return (
            <li
              key={`${cue.start}-${i}`}
              ref={(el) => {
                dongRef.current[i] = el;
              }}
            >
              <button
                type="button"
                aria-current={dangPhat ? "true" : undefined}
                onClick={() => onSeek(cue)}
                className={`flex min-h-11 w-full items-start gap-2 px-3 py-2 text-left kieu-body-admin ${
                  dangPhat ? "bg-primary/10 text-foreground" : "text-muted-foreground"
                }`}
              >
                <span className="shrink-0 tabular-nums text-primary">{formatCueTime(cue.start)}</span>
                <span className="min-w-0">
                  {cue.speaker !== null ? <span className="font-medium text-foreground">{cue.speaker}: </span> : null}
                  {cue.text}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
