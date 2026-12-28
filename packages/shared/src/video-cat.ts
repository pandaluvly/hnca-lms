// Cắt đầu/cuối video buổi học (`.ai/DR-cat-dau-cuoi-video-buoi-hoc.md`): phần thuần (không I/O) dùng chung giữa worker
// (đọc lời thoại đầu/cuối gửi AI, xét "mốc rõ") và API (dời phụ đề lúc đọc theo khung đã cắt).
//
// Mốc tính bằng GIÂY trên dòng thời gian của chính file MP4 gốc. Khung cắt `[tuGiay, denGiay)` là khung ffmpeg THỰC SỰ
// cắt ra (đọc lại từ file ra), không phải mốc người duyệt yêu cầu: `-c copy` cắt theo keyframe nên lệch vài giây.

export interface VttCue {
  readonly startSec: number;
  readonly endSec: number;
  /** Các dòng chữ của cue, giữ nguyên thẻ (`<v Tên>`…) để dựng lại VTT không mất tên người nói. */
  readonly lines: readonly string[];
}

/** `MM:SS.mmm` hoặc `H+:MM:SS.mmm` ⇒ giây. Dạng khác ⇒ `null`. */
export function parseVttTimestamp(value: string): number | null {
  const match = /^(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})$/.exec(value);
  if (!match) return null;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (minutes > 59 || seconds > 59) return null;
  return Number(match[1] ?? "0") * 3600 + minutes * 60 + seconds + Number(match[4]) / 1000;
}

/** Giây ⇒ `HH:MM:SS.mmm` (làm tròn tới phần nghìn giây). */
export function formatVttTimestamp(totalSec: number): string {
  const ms = Math.max(0, Math.round(totalSec * 1000));
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  const millis = ms % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

/** Các cue của một VTT, theo thứ tự trong file. Khối `NOTE`/`STYLE`/`REGION`, cue sai mốc hoặc không có chữ bị bỏ. */
export function parseVttCues(vtt: string): VttCue[] {
  const blocks = vtt
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n/);
  const cues: VttCue[] = [];
  for (const block of blocks) {
    const lines = block.split("\n");
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex === -1) continue;
    const first = lines[0]?.trim() ?? "";
    if (/^(NOTE|STYLE|REGION)\b/.test(first)) continue;
    const match = /^\s*(\S+)\s+-->\s+(\S+)/.exec(lines[timingIndex]!);
    if (!match) continue;
    const startSec = parseVttTimestamp(match[1]!);
    const endSec = parseVttTimestamp(match[2]!);
    if (startSec === null || endSec === null || endSec < startSec) continue;
    const text = lines.slice(timingIndex + 1).filter((line) => line.trim() !== "");
    if (text.length === 0) continue;
    cues.push({ startSec, endSec, lines: text });
  }
  return cues;
}

/** Khung giữ lại của một file: `[tuGiay, denGiay)`; `denGiay = null` = tới hết file. */
export interface KhungCat {
  readonly tuGiay: number;
  readonly denGiay: number | null;
}

/**
 * Dời VTT theo khung đã cắt: cue nằm HẲN ngoài khung bị bỏ (kể cả chạm đúng mép), cue vắt qua mép bị kẹp về mép, rồi mọi
 * mốc trừ `tuGiay` để khớp file đã cắt (bắt đầu từ 0). Chữ của cue giữ nguyên.
 */
export function clipVtt(vtt: string, khung: KhungCat): string {
  const out: string[] = ["WEBVTT", ""];
  for (const cue of parseVttCues(vtt)) {
    if (cue.endSec <= khung.tuGiay) continue;
    if (khung.denGiay !== null && cue.startSec >= khung.denGiay) continue;
    const start = Math.max(cue.startSec, khung.tuGiay) - khung.tuGiay;
    const end = (khung.denGiay === null ? cue.endSec : Math.min(cue.endSec, khung.denGiay)) - khung.tuGiay;
    out.push(`${formatVttTimestamp(start)} --> ${formatVttTimestamp(end)}`, ...cue.lines, "");
  }
  return out.join("\n");
}

/** Mốc (giây trên file gốc) của chương sau khi cắt đầu: trước mốc cắt thì về 0. Phần cắt cuối không đổi mốc chương. */
export function dichGiayChuong(startSec: number, tuGiay: number): number {
  return Math.max(0, Math.round(startSec - tuGiay));
}

/** Bỏ thẻ trong chữ cue (giọng, lớp, mốc giờ) để đưa cho AI đọc. */
export function chuTronCue(cue: VttCue): string {
  return cue.lines
    .map((line) =>
      line
        .replace(/<v(?:\.[^\s>]*)?(?:\s[^>]*)?>/g, "")
        .replace(/<\/v>/g, "")
        .replace(/<\/?c(?:\.[^>]*)?>/g, "")
        .replace(/<\d+:\d{2}(?::\d{2})?\.\d{3}>/g, "")
        .trim(),
    )
    .filter((line) => line !== "")
    .join(" ");
}

/** Lời thoại trong `[tuGiay, denGiay)` dạng một dòng mỗi cue `[giây] chữ`, cho AI tìm mốc. */
export function loiThoaiTrongKhung(cues: readonly VttCue[], tuGiay: number, denGiay: number): string {
  return cues
    .filter((cue) => cue.endSec > tuGiay && cue.startSec < denGiay)
    .map((cue) => `[${Math.floor(cue.startSec)}] ${chuTronCue(cue)}`)
    .join("\n");
}

/** Mỗi đầu bỏ quá chừng này giây là "không rõ": phải người duyệt (hướng Panda chốt 15/12/2026). */
export const CAT_TOI_DA_MOI_DAU_GIAY = 15 * 60;
/** Lời thoại gửi AI: chừng này giây đầu và chừng này giây cuối của file. */
export const CUA_SO_LOI_THOAI_GIAY = 20 * 60;
/** Phần còn lại sau khi cắt ngắn hơn chừng này ⇒ không rõ (mốc gần như chắc chắn sai). */
export const THOI_LUONG_CON_LAI_TOI_THIEU_GIAY = 30 * 60;

export type MucChacChan = "cao" | "trung_binh" | "thap";

/** Một mốc AI đề xuất. `giay = null` = không tìm thấy câu mở lớp / câu chào cuối. */
export interface MocDeXuat {
  readonly giay: number | null;
  readonly chacChan: MucChacChan;
}

/** Lý do một đề xuất "không rõ"; mã cố định, đi thẳng vào DB và tin nhắn (không có chữ tự do). */
export type LyDoKhongRo =
  | "nhieu_doan_ghi"
  | "khong_thay_moc_dau"
  | "khong_thay_moc_cuoi"
  | "ai_khong_chac_dau"
  | "ai_khong_chac_cuoi"
  | "cat_dau_qua_dai"
  | "cat_cuoi_qua_dai"
  | "moc_sai_thu_tu"
  | "con_lai_qua_ngan"
  | "khong_co_loi_thoai"
  | "ai_loi"
  | "che_do_luon_hoi";

/** Câu nói cho người duyệt ứng với từng lý do (tin Zalo, trang quản trị). Khớp CHECK `chk_zoom_video_cat_ly_do` (081). */
export const LY_DO_KHONG_RO_CHU: Readonly<Record<LyDoKhongRo, string>> = {
  nhieu_doan_ghi: "buổi có nhiều đoạn ghi",
  khong_thay_moc_dau: "chưa tìm thấy câu mở lớp",
  khong_thay_moc_cuoi: "chưa tìm thấy câu chào cuối buổi",
  ai_khong_chac_dau: "chưa chắc mốc bắt đầu",
  ai_khong_chac_cuoi: "chưa chắc mốc kết thúc",
  cat_dau_qua_dai: "phần bỏ ở đầu dài hơn 15 phút",
  cat_cuoi_qua_dai: "phần bỏ ở cuối dài hơn 15 phút",
  moc_sai_thu_tu: "mốc kết thúc đứng trước mốc bắt đầu",
  con_lai_qua_ngan: "phần giữ lại ngắn hơn 30 phút",
  khong_co_loi_thoai: "Zoom không có lời thoại của buổi này",
  ai_loi: "không tìm được mốc tự động",
  che_do_luon_hoi: "đang bật chế độ luôn hỏi",
};

/** Mã lý do hợp lệ (để kiểm dữ liệu đọc từ DB / AI). */
export function laLyDoKhongRo(value: string): value is LyDoKhongRo {
  return Object.prototype.hasOwnProperty.call(LY_DO_KHONG_RO_CHU, value);
}

/** Giây ⇒ `HH:MM:SS` (làm tròn xuống), dùng trong tin nhắn và trang quản trị. */
export function giayRaGioPhutGiay(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, "0")).join(":");
}

/**
 * Xét đề xuất có "rõ" không. Rõ = MỌI điều kiện đều qua: một đoạn ghi, thấy cả hai mốc, AI chắc chắn `cao` ở cả hai, mỗi
 * đầu bỏ ≤ 15 phút, mốc đầu trước mốc cuối và phần giữ lại ≥ 30 phút. Trả danh sách lý do không rõ (rỗng = rõ).
 */
export function xetMocRo(input: {
  readonly soDoanGhi: number;
  readonly thoiLuongGiay: number;
  readonly dau: MocDeXuat;
  readonly cuoi: MocDeXuat;
}): LyDoKhongRo[] {
  const lyDo: LyDoKhongRo[] = [];
  if (input.soDoanGhi !== 1) lyDo.push("nhieu_doan_ghi");
  if (input.dau.giay === null) lyDo.push("khong_thay_moc_dau");
  else if (input.dau.chacChan !== "cao") lyDo.push("ai_khong_chac_dau");
  if (input.cuoi.giay === null) lyDo.push("khong_thay_moc_cuoi");
  else if (input.cuoi.chacChan !== "cao") lyDo.push("ai_khong_chac_cuoi");
  if (input.dau.giay !== null && input.dau.giay > CAT_TOI_DA_MOI_DAU_GIAY) lyDo.push("cat_dau_qua_dai");
  if (input.cuoi.giay !== null && input.thoiLuongGiay - input.cuoi.giay > CAT_TOI_DA_MOI_DAU_GIAY) lyDo.push("cat_cuoi_qua_dai");
  if (input.dau.giay !== null && input.cuoi.giay !== null) {
    if (input.dau.giay >= input.cuoi.giay) lyDo.push("moc_sai_thu_tu");
    else if (input.cuoi.giay - input.dau.giay < THOI_LUONG_CON_LAI_TOI_THIEU_GIAY) lyDo.push("con_lai_qua_ngan");
  }
  return lyDo;
}
