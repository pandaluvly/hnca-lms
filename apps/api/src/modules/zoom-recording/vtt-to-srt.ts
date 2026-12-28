/**
 * Đổi phụ đề WebVTT sang SubRip (SRT): bỏ dòng `WEBVTT` và các khối `NOTE`/`STYLE`/`REGION`, mốc giờ luôn đủ
 * `HH:MM:SS,mmm` (dấu phẩy trước phần nghìn giây), bỏ cue setting sau mốc kết thúc, bỏ thẻ giọng/lớp/mốc giờ trong
 * chữ, đánh số cue lại từ 1. Cue không có chữ bị bỏ.
 */
export function vttToSrt(vtt: string): string {
  const blocks = vtt
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n/);
  const cues: string[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").filter((line, index, all) => !(index === all.length - 1 && line.trim() === ""));
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex === -1) continue;
    const first = lines[0]?.trim() ?? "";
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/.test(first) && timingIndex !== 0) continue;
    const timing = parseTiming(lines[timingIndex]!);
    if (timing === null) continue;
    const text = lines
      .slice(timingIndex + 1)
      .map(stripCueTags)
      .filter((line) => line.trim() !== "");
    if (text.length === 0) continue;
    cues.push(`${cues.length + 1}\n${timing.start} --> ${timing.end}\n${text.join("\n")}\n`);
  }
  return cues.join("\n");
}

function parseTiming(line: string): { start: string; end: string } | null {
  const match = /^\s*(\S+)\s+-->\s+(\S+)/.exec(line);
  if (!match) return null;
  const start = toSrtTimestamp(match[1]!);
  const end = toSrtTimestamp(match[2]!);
  return start === null || end === null ? null : { start, end };
}

/** `MM:SS.mmm` hoặc `H+:MM:SS.mmm` ⇒ `HH:MM:SS,mmm`. Dạng khác ⇒ `null`. */
function toSrtTimestamp(value: string): string | null {
  const match = /^(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})$/.exec(value);
  if (!match) return null;
  const hours = (match[1] ?? "0").padStart(2, "0");
  return `${hours}:${match[2]}:${match[3]},${match[4]}`;
}

function stripCueTags(line: string): string {
  return line
    .replace(/<v(?:\.[^\s>]*)?(?:\s[^>]*)?>/g, "")
    .replace(/<\/v>/g, "")
    .replace(/<c(?:\.[^>]*)?>/g, "")
    .replace(/<\/c>/g, "")
    .replace(/<\d+:\d{2}(?::\d{2})?\.\d{3}>/g, "");
}
