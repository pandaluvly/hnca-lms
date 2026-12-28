import type { IngestionEnvConfig } from "./env.js";
import type { TranscriptSegment } from "./video-chunker.js";

interface WhisperVerboseJsonSegment {
  start: number;
  end: number;
  text: string;
}

interface WhisperVerboseJsonResponse {
  text?: string;
  segments?: WhisperVerboseJsonSegment[];
}

/**
 * `docs/spec/07. SPEC-rag.md` §13 Q2 ĐÃ QUYẾT 2026-08-22: Whisper API (`whisper-1`),
 * KHÔNG dùng PhoWhisper local. `response_format: "verbose_json"` — BẮT BUỘC
 * để lấy `segments[].start/end` (timestamp), không phải chỉ `text` gộp —
 * cần cho `video_timestamp_seconds` (§3 Qdrant payload schema) và citation
 * `[Bài X: ... - Phút MM:SS]` (`SPEC-bot.md` §9.3).
 *
 * Dùng `fetch`/`FormData`/`Blob` global (Node 22, đã có sẵn — cùng chủ đích
 * tối giản dependency như `apps/api/.../gemini-embedding.client.ts`).
 * KHÔNG tự set header `Content-Type` — `fetch` tự sinh boundary multipart
 * đúng khi `body` là `FormData`; set tay sẽ làm hỏng boundary.
 */
export class WhisperClient {
  constructor(
    private readonly env: Pick<IngestionEnvConfig, "WHISPER_API_KEY" | "WHISPER_API_BASE_URL">,
  ) {}

  async transcribe(audioBuffer: Buffer, fileName: string): Promise<TranscriptSegment[]> {
    const form = new FormData();
    form.append("model", "whisper-1");
    form.append("response_format", "verbose_json");
    // `Buffer` khai `ArrayBufferLike` (gồm cả `SharedArrayBuffer`) làm buffer
    // gốc, nhưng `BlobPart` chỉ nhận view có `ArrayBuffer` thật — TS2322.
    // `Uint8Array.from(audioBuffer)` COPY dữ liệu sang 1 `Uint8Array` mới
    // backing bằng `ArrayBuffer` thật, khớp type `BlobPart`. (Bắt lúc chạy
    // `pnpm typecheck` thật trên Mac — sandbox không cài được deps nên
    // không thấy lỗi này trước đó.)
    form.append("file", new Blob([Uint8Array.from(audioBuffer)], { type: "audio/mpeg" }), fileName);

    let response: Response;
    try {
      response = await fetch(`${this.env.WHISPER_API_BASE_URL}/audio/transcriptions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.env.WHISPER_API_KEY}` },
        body: form,
      });
    } catch (err) {
      throw new Error(
        `WhisperClient.transcribe: network error for "${fileName}" — ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!response.ok) {
      // KHÔNG log response body — có thể chứa chi tiết lỗi nội bộ provider,
      // cùng nguyên tắc Zero Sensitive Logging đã áp dụng ở `apps/api`.
      throw new Error(`WhisperClient.transcribe: HTTP ${response.status} for "${fileName}"`);
    }

    const body = (await response.json()) as WhisperVerboseJsonResponse;
    if (!body.segments || body.segments.length === 0) {
      throw new Error(`WhisperClient.transcribe: response missing "segments" for "${fileName}"`);
    }
    return body.segments.map((seg) => ({ start: seg.start, end: seg.end, text: seg.text }));
  }
}
