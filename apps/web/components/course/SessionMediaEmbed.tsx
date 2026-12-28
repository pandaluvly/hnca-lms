"use client";

/**
 * MỘT component nhúng dùng chung cho `video` VÀ `recording` (DR-web-hoc-vien-v1 D3 mục 1–4,
 * Plan B Task 2 Direction) — cả hai field mang cùng hình `{provider, video_id}`, nên cùng một cách
 * phát cho cả hai nguồn.
 *
 * Bốn thứ D3 đòi, đúng bốn dòng dưới đây:
 *  1. `video_id` không rời server qua bất cứ đường nào khác `GET /v1/me/cohort-sessions/:id` —
 *     component này chỉ NHẬN nó qua prop, không tự lưu, không đẩy lên URL/`localStorage` (mục 4).
 *  2. Nhúng `youtube-nocookie.com/embed/<id>?rel=0&modestbranding=1`, KHÔNG autoplay, KHÔNG link
 *     "Mở trên YouTube" tự vẽ.
 *  3. Watermark động — tên + 4 số cuối SĐT học viên (`lib/watermark-text.ts`), mờ, đổi vị trí định kỳ. Răn đe, không phải khoá (DR D3 nói
 *     rõ: YouTube unlisted KHÔNG chặn tải được).
 *  4. (Không lưu id vào localStorage/URL — nằm ở nơi GỌI component này, không ở đây.)
 */

import { useEffect, useRef } from "react";
import { reportLessonVideoProgress } from "@/lib/api";
import { SessionWatermark } from "./SessionWatermark";

/** Contract T2: không gửi dày hơn một heartbeat mỗi 15 giây khi player đang phát. */
export const VIDEO_PROGRESS_INTERVAL_MS = 15_000;

type YoutubePlayer = {
  getCurrentTime(): number;
  getDuration(): number;
  destroy(): void;
};

type YoutubePlayerConstructor = new (
  element: HTMLIFrameElement,
  options: { events: { onStateChange: (event: { data: number }) => void } },
) => YoutubePlayer;

declare global {
  interface Window {
    YT?: { Player: YoutubePlayerConstructor };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let youtubeApiPromise: Promise<{ Player: YoutubePlayerConstructor }> | null = null;

function loadYoutubeApi(): Promise<{ Player: YoutubePlayerConstructor }> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (youtubeApiPromise) return youtubeApiPromise;

  youtubeApiPromise = new Promise((resolve, reject) => {
    const previousReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previousReady?.();
      if (window.YT?.Player) resolve(window.YT);
      else reject(new Error("YouTube IFrame API loaded without Player."));
    };
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.async = true;
    script.onerror = () => reject(new Error("Could not load YouTube IFrame API."));
    document.head.appendChild(script);
  });
  return youtubeApiPromise;
}

/** Convert player telemetry to the finite integer domain accepted by the strict API DTO. */
export function toLessonVideoProgress(positionSeconds: number, durationSeconds: number) {
  if (!Number.isFinite(positionSeconds) || !Number.isFinite(durationSeconds) || positionSeconds < 0 || durationSeconds <= 0) {
    return null;
  }
  return {
    video_position_sec: Math.floor(positionSeconds),
    video_percent: Math.min(100, Math.max(0, Math.floor((positionSeconds / durationSeconds) * 100))),
  };
}

export function SessionVideoEmbed({
  media,
  title,
  watermarkText,
  cohortId,
  lessonId,
}: {
  readonly media: { readonly provider: string; readonly video_id: string };
  /** Tên buổi/bài — dùng làm `title` của iframe (a11y, Direction Task 2). */
  readonly title: string;
  /** Chữ chìm của học viên đang xem: tên + 4 số cuối SĐT (`buildWatermarkText`, DR D3 mục 3). */
  readonly watermarkText: string;
  /** Cohort của trang đang xem — API dùng nó để chọn đúng enrollment. */
  readonly cohortId: number;
  /** Chỉ video gắn bài học mới phát heartbeat về progress endpoint. */
  readonly lessonId?: number;
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (lessonId === undefined || iframeRef.current === null) return;
    let disposed = false;
    let player: YoutubePlayer | null = null;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let trailingFlush: ReturnType<typeof setTimeout> | null = null;
    let lastSentAtMs: number | null = null;

    const report = (progress: NonNullable<ReturnType<typeof toLessonVideoProgress>>) => {
      if (trailingFlush !== null) {
        clearTimeout(trailingFlush);
        trailingFlush = null;
      }
      lastSentAtMs = Date.now();
      void reportLessonVideoProgress(cohortId, lessonId, progress).catch(() => undefined);
    };

    const currentProgress = () => {
      if (player === null) return null;
      return toLessonVideoProgress(player.getCurrentTime(), player.getDuration());
    };

    const sendProgress = (flush = false) => {
      if (disposed) return;
      const progress = currentProgress();
      if (!progress) return;
      const elapsedMs = lastSentAtMs === null ? VIDEO_PROGRESS_INTERVAL_MS : Date.now() - lastSentAtMs;
      if (elapsedMs >= VIDEO_PROGRESS_INTERVAL_MS) {
        report(progress);
        return;
      }
      if (flush && trailingFlush === null) {
        trailingFlush = setTimeout(() => {
          trailingFlush = null;
          sendProgress();
        }, VIDEO_PROGRESS_INTERVAL_MS - elapsedMs);
      }
    };
    const stopHeartbeat = () => {
      if (heartbeat !== null) clearInterval(heartbeat);
      heartbeat = null;
    };

    void loadYoutubeApi()
      .then((YT) => {
        if (disposed || iframeRef.current === null) return;
        player = new YT.Player(iframeRef.current, {
          events: {
            onStateChange: ({ data }) => {
              if (data === 1) {
                sendProgress();
                if (heartbeat === null) heartbeat = setInterval(sendProgress, VIDEO_PROGRESS_INTERVAL_MS);
              } else {
                stopHeartbeat();
                sendProgress(true);
              }
            },
          },
        });
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      stopHeartbeat();
      if (trailingFlush !== null) {
        clearTimeout(trailingFlush);
        trailingFlush = null;
      }
      const progress = currentProgress();
      if (progress) report(progress);
      player?.destroy();
      player = null;
    };
  }, [cohortId, lessonId]);

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-[var(--radius-lg)] bg-secondary">
      <iframe
        ref={iframeRef}
        title={title}
        src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(media.video_id)}?rel=0&modestbranding=1&enablejsapi=1`}
        allow="accelerometer; encrypted-media; gyroscope; picture-in-picture"
        allowFullScreen
        className="absolute inset-0 h-full w-full border-0"
      />
      <SessionWatermark text={watermarkText} />
    </div>
  );
}
