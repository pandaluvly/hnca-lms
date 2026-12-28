import { basename } from "node:path";
import { readFile } from "node:fs/promises";
import type { IngestionEnvConfig } from "./env.js";
import {
  cleanupScratchDir,
  createVideoScratchDir,
  downloadYoutubeAudio,
  getAudioDurationSeconds,
  splitAudioIfNeeded,
} from "./youtube-audio.js";
import { WhisperClient } from "./whisper.client.js";
import type { TranscriptSegment } from "./video-chunker.js";

/**
 * Orchestrator trọn vẹn cho 1 lesson video: tải audio YouTube → cắt nếu
 * >25MB → gọi Whisper từng đoạn → CỘNG OFFSET thời gian đúng (`.ai/07.
 * SPEC-rag.md` §4 bước 3, cảnh báo "sai bước cộng offset sẽ làm lệch toàn
 * bộ `video_timestamp_seconds`") → trả về 1 mảng segment liên tục theo mốc
 * thời gian THẬT của toàn video.
 *
 * `video_provider = 'cloudflare_stream'`: NGOÀI PHẠM VI bản này — spec §4
 * ghi "cần kiểm tra thật, chưa xác nhận" cho path này. Throw rõ ràng thay vì
 * âm thầm bỏ qua, để orchestrator cấp cao (`run-ingestion.ts`) log warning
 * và tiếp tục lesson khác, không crash toàn bộ batch.
 */
export class VideoTranscriber {
  private readonly whisperClient: WhisperClient;

  constructor(
    private readonly env: Pick<
      IngestionEnvConfig,
      "YTDLP_BINARY" | "FFMPEG_BINARY" | "FFPROBE_BINARY" | "WHISPER_API_KEY" | "WHISPER_API_BASE_URL" | "INGESTION_SCRATCH_DIR"
    >,
  ) {
    this.whisperClient = new WhisperClient(env);
  }

  async transcribe(videoProvider: string, videoId: string): Promise<TranscriptSegment[]> {
    if (videoProvider !== "youtube") {
      throw new Error(
        `VideoTranscriber.transcribe: video_provider="${videoProvider}" chưa được hỗ trợ — ` +
          `SPEC-rag §4 ghi "cần kiểm tra thật, chưa xác nhận" cho cloudflare_stream. Bỏ qua lesson này, không crash batch.`,
      );
    }

    const scratchDir = await createVideoScratchDir(this.env.INGESTION_SCRATCH_DIR);
    try {
      const audioPath = await downloadYoutubeAudio(this.env, videoId, scratchDir);
      const chunkPaths = await splitAudioIfNeeded(this.env, audioPath, scratchDir);

      const allSegments: TranscriptSegment[] = [];
      let offsetSeconds = 0;
      for (const chunkPath of chunkPaths) {
        const buffer = await readFile(chunkPath);
        const segments = await this.whisperClient.transcribe(buffer, basename(chunkPath));
        for (const seg of segments) {
          allSegments.push({
            start: seg.start + offsetSeconds,
            end: seg.end + offsetSeconds,
            text: seg.text,
          });
        }
        // Offset đo THẬT bằng ffprobe trên chính đoạn vừa xử lý — KHÔNG dùng
        // hằng số cắt danh nghĩa (xem cảnh báo docstring `splitAudioIfNeeded`).
        const chunkDuration = await getAudioDurationSeconds(this.env, chunkPath);
        offsetSeconds += chunkDuration;
      }
      return allSegments;
    } finally {
      await cleanupScratchDir(scratchDir);
    }
  }
}
