import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { IngestionEnvConfig } from "./env.js";

const execFileAsync = promisify(execFile);

/** Giới hạn `whisper-1`: 25MB/request (`docs/spec/07. SPEC-rag.md` §4 "chi tiết thực thi" bước 3). */
const MAX_WHISPER_FILE_BYTES = 25 * 1024 * 1024;

/**
 * Cắt an toàn dưới ngưỡng lý thuyết "~52 phút/chunk với audio 64kbps" — chừa
 * biên (45 phút thay vì 52) cho overhead container/metadata MP3, tránh chunk
 * suýt soát 25MB bị Whisper từ chối vì lệch vài KB.
 */
const TARGET_CHUNK_SECONDS = 45 * 60;

type YoutubeAudioEnv = Pick<IngestionEnvConfig, "YTDLP_BINARY" | "FFMPEG_BINARY" | "FFPROBE_BINARY">;

/**
 * Tải audio từ YouTube về mp3 64kbps CBR (khớp giả định "≈52 phút/chunk" ở
 * §4 SPEC-rag) — `docs/spec/07. SPEC-rag.md` §4 "chi tiết thực thi" bước 1.
 *
 * ⚠️ Lưu ý pháp lý nhẹ đã ghi ở SPEC-rag §4 điểm 4: tải audio qua `yt-dlp` về
 * mặt kỹ thuật chạm ToS YouTube. Rủi ro thấp (nội dung khóa học tự sở hữu,
 * dùng nội bộ), nhưng KHÔNG phải "chắc chắn không sao" — Panda đã biết trước
 * khi chốt phương án này.
 */
export async function downloadYoutubeAudio(
  env: YoutubeAudioEnv,
  videoId: string,
  outDir: string,
): Promise<string> {
  const outputTemplate = join(outDir, "audio.%(ext)s");
  await execFileAsync(env.YTDLP_BINARY, [
    "-x",
    "--audio-format",
    "mp3",
    "--postprocessor-args",
    "ffmpeg:-b:a 64k",
    "-o",
    outputTemplate,
    `https://www.youtube.com/watch?v=${videoId}`,
  ]);
  return join(outDir, "audio.mp3");
}

/**
 * Cắt file nếu vượt 25MB (`docs/spec/07. SPEC-rag.md` §4 bước 3) — `ffmpeg -f
 * segment -c copy` (không re-encode, nhanh + không mất chất lượng), cắt tại
 * keyframe boundary GẦN `segmentTime` nhất (không chính xác tuyệt đối —
 * ĐÂY LÀ LÝ DO offset thời gian PHẢI đo lại bằng `ffprobe` thật sau khi cắt,
 * KHÔNG dùng `TARGET_CHUNK_SECONDS` làm offset danh nghĩa — sai bước này làm
 * lệch toàn bộ `video_timestamp_seconds` sau đoạn đầu tiên, đúng cảnh báo
 * SPEC-rag).
 */
export async function splitAudioIfNeeded(env: YoutubeAudioEnv, audioPath: string, outDir: string): Promise<string[]> {
  const fileStat = await stat(audioPath);
  if (fileStat.size <= MAX_WHISPER_FILE_BYTES) return [audioPath];

  const pattern = join(outDir, "chunk_%03d.mp3");
  await execFileAsync(env.FFMPEG_BINARY, [
    "-i",
    audioPath,
    "-f",
    "segment",
    "-segment_time",
    String(TARGET_CHUNK_SECONDS),
    "-c",
    "copy",
    pattern,
  ]);

  const files = (await readdir(outDir))
    .filter((f) => f.startsWith("chunk_") && f.endsWith(".mp3"))
    .sort();
  if (files.length === 0) {
    throw new Error(`splitAudioIfNeeded: ffmpeg segment produced 0 chunks for "${audioPath}"`);
  }
  return files.map((f) => join(outDir, f));
}

/** Thời lượng THẬT của 1 file audio (giây) — dùng để cộng offset chính xác giữa các đoạn đã cắt. */
export async function getAudioDurationSeconds(env: YoutubeAudioEnv, filePath: string): Promise<number> {
  const { stdout } = await execFileAsync(env.FFPROBE_BINARY, [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "csv=p=0",
    filePath,
  ]);
  const seconds = Number.parseFloat(stdout.trim());
  if (Number.isNaN(seconds)) {
    throw new Error(`getAudioDurationSeconds: ffprobe returned non-numeric duration for "${filePath}": "${stdout}"`);
  }
  return seconds;
}

/** Thư mục scratch dùng 1 lần cho 1 video — dọn sạch qua `finally` ở caller. */
export async function createVideoScratchDir(baseScratchDir: string): Promise<string> {
  return mkdtemp(join(baseScratchDir, "yt-"));
}

export async function cleanupScratchDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}
