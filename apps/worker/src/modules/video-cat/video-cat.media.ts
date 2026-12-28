// Gọi ffprobe/ffmpeg để đo và cắt MP4. Chỉ `-c copy` (không mã hoá lại): video 3 giờ mã hoá lại quá nặng cho VPS.
// Cắt `-c copy` chỉ bắt đầu được ở keyframe, nên mốc đầu thật là keyframe gần nhất KHÔNG SAU mốc duyệt; khung thực tế
// được đo lại từ file ra để dời phụ đề, không lấy mốc người duyệt yêu cầu.
//
// Lỗi ném `MediaError` với mã ngắn cố định; không bao giờ đưa stderr của ffmpeg (có thể chứa URL ký) vào mã hay log.

import { spawn } from "node:child_process";

export class MediaError extends Error {
  constructor(readonly code: string) {
    super(`video cat media: ${code}`);
    this.name = "MediaError";
  }
}

export interface KetQuaCat {
  /** Giây trên file gốc nơi file ra bắt đầu (keyframe). */
  readonly tuGiay: number;
  /** Độ dài file ra, đo lại bằng ffprobe. */
  readonly thoiLuongGiay: number;
}

export interface MediaTools {
  /** Độ dài (giây) của file hoặc URL. */
  probeDuration(input: string, signal: AbortSignal): Promise<number>;
  /** Cắt `input` từ keyframe ≤ `tuGiay` tới `denGiay` (null = hết file) sang `output`. */
  cut(input: string, output: string, khung: { tuGiay: number; denGiay: number | null }, signal: AbortSignal): Promise<KetQuaCat>;
}

interface RunResult {
  readonly code: number | null;
  readonly stdout: string;
}

function run(command: string, args: readonly string[], signal: AbortSignal): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"], signal });
    } catch {
      reject(new MediaError(`${command}_missing`));
      return;
    }
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < 1_000_000) stdout += chunk;
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") reject(new MediaError(`${command}_missing`));
      else if (error.name === "AbortError") reject(new MediaError(`${command}_timeout`));
      else reject(new MediaError(`${command}_spawn_failed`));
    });
    child.on("close", (code) => resolve({ code, stdout }));
  });
}

function parseSeconds(text: string): number | null {
  const value = Number.parseFloat(text.trim());
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export const ffmpegTools: MediaTools = {
  async probeDuration(input, signal) {
    const result = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", input], signal);
    const seconds = result.code === 0 ? parseSeconds(result.stdout) : null;
    if (seconds === null) throw new MediaError("ffprobe_failed");
    return seconds;
  },

  async cut(input, output, khung, signal) {
    const tuGiay = await keyframeAtOrBefore(input, khung.tuGiay, signal);
    const args = ["-nostdin", "-y", "-v", "error"];
    if (tuGiay > 0) args.push("-ss", tuGiay.toFixed(3));
    args.push("-i", input);
    if (khung.denGiay !== null) args.push("-t", Math.max(0.001, khung.denGiay - tuGiay).toFixed(3));
    args.push("-map", "0:v?", "-map", "0:a?", "-c", "copy", "-avoid_negative_ts", "make_zero", "-movflags", "+faststart", output);
    const result = await run("ffmpeg", args, signal);
    if (result.code !== 0) throw new MediaError("ffmpeg_failed");
    const thoiLuongGiay = await this.probeDuration(output, signal);
    if (thoiLuongGiay <= 0) throw new MediaError("ffmpeg_empty_output");
    return { tuGiay, thoiLuongGiay };
  },
};

/**
 * Keyframe video lớn nhất ≤ `seconds`, tìm trong 30 giây trước mốc. Không thấy (hoặc mốc = 0) ⇒ trả chính mốc: ffmpeg
 * sẽ tự lùi về keyframe trước đó, và độ lệch được đo lại ở bước sau.
 */
async function keyframeAtOrBefore(input: string, seconds: number, signal: AbortSignal): Promise<number> {
  if (seconds <= 0) return 0;
  const from = Math.max(0, seconds - 30);
  const result = await run(
    "ffprobe",
    ["-v", "error", "-select_streams", "v:0", "-skip_frame", "nokey", "-show_entries", "frame=pts_time", "-of", "csv=p=0",
      "-read_intervals", `${from.toFixed(3)}%${(seconds + 0.001).toFixed(3)}`, input],
    signal,
  );
  if (result.code !== 0) throw new MediaError("ffprobe_failed");
  let best: number | null = null;
  for (const line of result.stdout.split("\n")) {
    const value = parseSeconds(line.split(",")[0] ?? "");
    if (value !== null && value <= seconds + 0.0005 && (best === null || value > best)) best = value;
  }
  return best ?? seconds;
}
