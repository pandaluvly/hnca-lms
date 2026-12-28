/**
 * Chunking cho video transcript (`docs/spec/07. SPEC-rag.md` §4 mục 2): "Chunk theo
 * cửa sổ thời gian cố định (PROPOSED: 90 giây/chunk, overlap 15 giây)". Spec
 * ưu tiên semantic chunking nếu transcript có dấu câu, fallback cửa sổ cố
 * định — bản này triển khai fallback cửa sổ cố định (luôn đúng, không phụ
 * thuộc chất lượng dấu câu của Whisper output).
 */

export interface TranscriptSegment {
  /** Giây, từ Whisper `verbose_json.segments[].start`. */
  start: number;
  end: number;
  text: string;
}

export interface VideoChunk {
  /** Mốc bắt đầu cửa sổ — dùng cho `video_timestamp_seconds` (§3 Qdrant payload schema). */
  startSeconds: number;
  content: string;
}

export interface VideoWindowOptions {
  windowSeconds: number;
  overlapSeconds: number;
}

export const DEFAULT_VIDEO_WINDOW: VideoWindowOptions = {
  windowSeconds: 90,
  overlapSeconds: 15,
};

/**
 * Cửa sổ trượt: cửa sổ i phủ `[i*step, i*step + windowSeconds)` với
 * `step = windowSeconds - overlapSeconds`. Một segment nằm ở biên có thể
 * thuộc CẢ 2 cửa sổ liền kề — đó CHÍNH LÀ cơ chế overlap (không cần logic
 * "lùi lại rồi lặp segment" phức tạp, overlap tự nhiên phát sinh từ việc 2
 * cửa sổ chồng lấn thời gian).
 */
export function chunkVideoSegments(
  segments: TranscriptSegment[],
  options: VideoWindowOptions = DEFAULT_VIDEO_WINDOW,
): VideoChunk[] {
  if (segments.length === 0) return [];
  const step = options.windowSeconds - options.overlapSeconds;
  if (step <= 0) {
    throw new Error(
      `chunkVideoSegments: overlapSeconds (${options.overlapSeconds}) must be < windowSeconds (${options.windowSeconds})`,
    );
  }

  const lastEnd = Math.max(...segments.map((s) => s.end));
  const chunks: VideoChunk[] = [];

  for (let windowStart = 0; windowStart < lastEnd; windowStart += step) {
    const windowEnd = windowStart + options.windowSeconds;
    const covering = segments.filter((s) => s.start < windowEnd && s.end > windowStart);
    if (covering.length === 0) continue;
    const content = covering
      .map((s) => s.text.trim())
      .filter((t) => t.length > 0)
      .join(" ");
    if (content.length === 0) continue;
    chunks.push({ startSeconds: Math.floor(windowStart), content });
  }

  return chunks;
}
