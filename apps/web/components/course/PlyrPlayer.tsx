"use client";

/**
 * Lớp mỏng quanh Plyr cho `<video>` bản ghi: nạp Plyr bằng `import()` động (chỉ trang buổi học tải), cấu hình điều
 * khiển, và hai hành vi Plyr không có sẵn — chạm đúp ±30 s và chặn chạm đúp bật toàn màn hình.
 *
 * Plyr không chạy được trong jsdom nên `SessionRecordingVideo` nhận `loadPlyr` từ ngoài; spec tiêm một lớp giả để bắt
 * constructor và options. Nạp Plyr lỗi (mất mạng giữa chừng, chunk hỏng) thì `<video controls>` gốc vẫn phát được.
 *
 * Plyr bọc `<video>` bằng `div.plyr` ngay trong DOM. React không biết phần bọc đó, nên phần tử bọc ngoài `<video>` phải
 * được React gỡ nguyên khối (đặt `key` ở phần tử bọc, không ở `<video>`).
 */

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type Plyr from "plyr";

/** Bước tua của nút lùi/tới, phím mũi tên và chạm đúp. */
export const BUOC_TUA_GIAY = 30;

/** Hai lần chạm cách nhau dưới ngưỡng này (ms) là chạm đúp. */
export const NGUONG_CHAM_DUP_MS = 300;

const TOC_DO = [0.75, 1, 1.25, 1.5, 2] as const;

/** Nhãn tiếng Việt cho chữ Plyr tự in ra (chỉ các khoá điều khiển đang dùng). `{seektime}` do Plyr thay. */
const NHAN_VI = {
  play: "Phát",
  pause: "Tạm dừng",
  rewind: "Lùi {seektime} giây",
  fastForward: "Tới {seektime} giây",
  seek: "Tua",
  seekLabel: "{currentTime} trên {duration}",
  played: "Đã phát",
  buffered: "Đã tải",
  currentTime: "Thời điểm hiện tại",
  duration: "Thời lượng",
  mute: "Tắt tiếng",
  unmute: "Bật tiếng",
  enableCaptions: "Bật phụ đề",
  disableCaptions: "Tắt phụ đề",
  enterFullscreen: "Toàn màn hình",
  exitFullscreen: "Thoát toàn màn hình",
  frameTitle: "Trình phát {title}",
  captions: "Phụ đề",
  settings: "Cài đặt",
  pip: "Hình nhỏ",
  menuBack: "Quay lại menu trước",
  speed: "Tốc độ",
  normal: "Bình thường",
  disabled: "Tắt",
  enabled: "Bật",
} as const;

const PLYR_OPTIONS: Plyr.Options = {
  controls: ["play", "rewind", "fast-forward", "progress", "current-time", "mute", "captions", "settings", "pip", "fullscreen"],
  settings: ["speed"],
  speed: { selected: 1, options: [...TOC_DO] },
  seekTime: BUOC_TUA_GIAY,
  // Chỉ bật/tắt phụ đề: không có menu kiểu chữ. `update` để Plyr nhận `<track>` gắn sau khi trình phát đã dựng (chữ chạy theo
  // video tải xong muộn hơn trình phát).
  captions: { active: true, language: "vi", update: true },
  keyboard: { focused: true, global: false },
  fullscreen: { enabled: true, iosNative: true },
  i18n: NHAN_VI,
  // Chạm đúp do `useDoubleTapSeek` xử lý: nhả `dblclick` về mặc định của Plyr là bật toàn màn hình. Chỉ chặn `dblclick`
  // — cùng khoá `fullscreen` này cũng gắn cho nút toàn màn hình, nút đó phải chạy bình thường.
  listeners: {
    fullscreen: (event) => (event.type === "dblclick" ? (false as unknown as void) : undefined),
  },
};

/** Phần của thể hiện Plyr mà lớp này dùng. */
export interface PlyrInstance {
  destroy(): void;
  readonly elements: { readonly container: HTMLElement | null };
}

export type PlyrConstructor = new (media: HTMLVideoElement, options: Plyr.Options) => PlyrInstance;
export type LoadPlyr = () => Promise<PlyrConstructor>;

export const napPlyr: LoadPlyr = async () => (await import("plyr")).default as unknown as PlyrConstructor;

/**
 * Dựng Plyr trên `<video>` đang gắn trong `videoRef` và trả phần tử `div.plyr` khi đã dựng xong (`null` khi chưa dựng,
 * hoặc nạp lỗi). `khoa` đổi ⇒ dựng lại trên `<video>` mới.
 */
export function usePlyr(videoRef: RefObject<HTMLVideoElement | null>, load: LoadPlyr, khoa: unknown): HTMLElement | null {
  const [vung, setVung] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (video === null) return;
    let huy = false;
    let player: PlyrInstance | null = null;
    load()
      .then((Ctor) => {
        if (huy) return;
        player = new Ctor(video, PLYR_OPTIONS);
        setVung(player.elements.container);
      })
      .catch(() => undefined);
    return () => {
      huy = true;
      setVung(null);
      try {
        player?.destroy();
      } catch {
        // Phần tử đã bị React gỡ trước khi Plyr kịp trả `<video>` về chỗ cũ: không còn gì để dọn.
      }
    };
  }, [videoRef, load, khoa]);

  return vung;
}

/** Chạm trúng nút/menu của chính Plyr thì không phải chạm lên hình. */
const DIEU_KHIEN = "button, input, .plyr__controls, .plyr__menu";

/**
 * Chạm đúp nửa trái ⇒ lùi `BUOC_TUA_GIAY`, nửa phải ⇒ tới `BUOC_TUA_GIAY`. Gắn `onPointerUp` vào phần tử bọc ngoài
 * trình phát; chạm đơn không làm gì (Plyr tự xử lý hiện/ẩn điều khiển và phát/dừng).
 */
export function useDoubleTapSeek(videoRef: RefObject<HTMLVideoElement | null>) {
  const lanChamTruocRef = useRef<number | null>(null);

  return function onPointerUp(event: ReactPointerEvent<HTMLElement>): void {
    const video = videoRef.current;
    if (video === null) return;
    if (event.target instanceof Element && event.target.closest(DIEU_KHIEN) !== null) {
      lanChamTruocRef.current = null;
      return;
    }
    const bayGio = Date.now();
    const truoc = lanChamTruocRef.current;
    if (truoc === null || bayGio - truoc >= NGUONG_CHAM_DUP_MS) {
      lanChamTruocRef.current = bayGio;
      return;
    }
    lanChamTruocRef.current = null;
    const khung = event.currentTarget.getBoundingClientRect();
    const nuaTrai = event.clientX - khung.left < khung.width / 2;
    const moi = video.currentTime + (nuaTrai ? -BUOC_TUA_GIAY : BUOC_TUA_GIAY);
    const tran = Number.isFinite(video.duration) ? video.duration : Infinity;
    video.currentTime = Math.min(tran, Math.max(0, moi));
  };
}
