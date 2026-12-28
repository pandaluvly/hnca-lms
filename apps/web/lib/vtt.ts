/**
 * Đọc WebVTT của transcript buổi học (`GET /v1/me/cohort-sessions/:id/transcript`) thành danh sách cue cho khung chữ
 * chạy theo video. Hàm thuần, không đụng DOM — để canh bằng test bảng.
 *
 * Chỉ hiểu phần dịch vụ transcript ghi ra: mốc `HH:MM:SS.mmm` hoặc `MM:SS.mmm`, tên người nói trong `<v Tên>`, chữ
 * nhiều dòng. Khối `NOTE`/`STYLE`/`REGION`, tuỳ chọn sau mốc cuối và thẻ định dạng (`<c>`, `<i>`, mốc nội dòng) bị bỏ.
 */

/** Một cue: mốc tính bằng giây từ đầu bản ghi của phần đó. */
export interface VttCue {
  readonly start: number;
  readonly end: number;
  /** Tên trong `<v Tên>`; `null` khi cue không gắn người nói. */
  readonly speaker: string | null;
  readonly text: string;
}

const TIMESTAMP = String.raw`(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})`;
const TIMING_LINE = new RegExp(String.raw`^\s*${TIMESTAMP}\s*-->\s*${TIMESTAMP}`);
const VOICE_TAG = /<v(?:\.[^\s>]*)*\s+([^>]*)>/;
const ANY_TAG = /<[^>]*>/g;

const ENTITIES: Readonly<Record<string, string>> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&nbsp;": " ", "&lrm;": "", "&rlm;": "" };

function toSeconds(h: string | undefined, m: string | undefined, s: string | undefined, ms: string | undefined): number {
  return Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
}

function decodeEntities(raw: string): string {
  return raw.replace(/&(?:amp|lt|gt|nbsp|lrm|rlm);/g, (e) => ENTITIES[e] ?? e);
}

function cleanText(raw: string): string {
  return decodeEntities(raw.replace(ANY_TAG, "")).replace(/\s+/g, " ").trim();
}

export function parseVtt(source: string): VttCue[] {
  // BOM đầu file không cần cắt riêng: nó nằm trong khối tiêu đề (bị bỏ) hoặc được `^\s*` của TIMING_LINE nuốt.
  const normalized = source.replace(/\r\n?/g, "\n");
  const cues: VttCue[] = [];
  for (const block of normalized.split(/\n{2,}/)) {
    const lines = block.split("\n");
    const timingAt = lines.findIndex((l) => l.includes("-->"));
    if (timingAt < 0) continue;
    const timing = TIMING_LINE.exec(lines[timingAt] ?? "");
    if (timing === null) continue;
    const start = toSeconds(timing[1], timing[2], timing[3], timing[4]);
    const end = toSeconds(timing[5], timing[6], timing[7], timing[8]);

    const body = lines.slice(timingAt + 1).join("\n");
    const speaker = VOICE_TAG.exec(body)?.[1]?.trim() ?? "";
    const text = cleanText(body.replace(VOICE_TAG, ""));
    if (text === "") continue;
    cues.push({ start, end, speaker: speaker === "" ? null : decodeEntities(speaker), text });
  }
  return cues.sort((a, b) => a.start - b.start);
}

/**
 * Chỉ số cue đang phát tại giây `t`: cue cuối cùng có `start <= t`. Giữa hai cue vẫn giữ cue trước (dòng sáng không tắt
 * rồi bật lại trong khoảng lặng); trước cue đầu tiên trả -1. `cues` phải theo thứ tự `start` tăng dần.
 */
export function activeCueIndex(cues: readonly VttCue[], t: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((cues[mid] as VttCue).start <= t) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** `75.4` → `"01:15"`: phút không giới hạn ở 59 (buổi học dài hơn một giờ vẫn là `mm:ss`). */
export function formatCueTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mm = Math.floor(total / 60);
  const ss = total % 60;
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}
