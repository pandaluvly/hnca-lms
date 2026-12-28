// File RIÊNG của bản ghi Zoom: tiếng từng người, timeline, chat, tóm tắt AI. Chỉ nhân sự được tải; học viên không bao giờ
// thấy, nghe hay tải. Bảng `lop_hoc.zoom_recording_rieng` giữ chúng tách khỏi `zoom_recording_files` (bảng của trình phát
// học viên và nút tải), và khoá R2 của chúng luôn nằm trong thư mục `rieng/` của chủ: buổi học
// (`zoom-recordings/<lớp>/<buổi>/<băm>/rieng/…`) hoặc bài video Tài liệu (`zoom-recordings/thu-vien/<băm>/rieng/…`). Các hàm dưới
// đây là nơi DUY NHẤT quyết một khoá có phải file riêng hay không và file riêng đi vào thư mục nào.

export const RIENG_LOAI = ["tieng_rieng", "timeline", "chat", "summary", "summary_buoc_tiep"] as const;
export type RiengLoai = (typeof RIENG_LOAI)[number];

/**
 * Đoạn khoá R2 đánh dấu thư mục file riêng: `zoom-recordings/<lớp>/<buổi>/<băm>/rieng/<thư mục loại>/<id>.<đuôi>` (buổi học) hoặc
 * `zoom-recordings/thu-vien/<băm>/rieng/<thư mục loại>/<id>.<đuôi>` (bài video).
 */
export const RIENG_KEY_SEGMENT = "/rieng/";

const FOLDER: Readonly<Record<RiengLoai, string>> = {
  tieng_rieng: "tieng-rieng",
  timeline: "timeline",
  chat: "chat",
  summary: "summary",
  summary_buoc_tiep: "summary-buoc-tiep",
};

const DEFAULT_EXTENSION: Readonly<Record<RiengLoai, string>> = {
  tieng_rieng: "m4a",
  timeline: "json",
  chat: "txt",
  summary: "json",
  summary_buoc_tiep: "json",
};

const CONTENT_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  m4a: "audio/mp4",
  json: "application/json",
  txt: "text/plain; charset=utf-8",
  vtt: "text/vtt; charset=utf-8",
  csv: "text/csv; charset=utf-8",
};

/** Độ dài tối đa của `ten_hien_thi` (khớp CHECK của bảng `lop_hoc.zoom_recording_rieng`). */
export const RIENG_TEN_HIEN_THI_MAX = 200;

/**
 * Tên người lấy từ `file_name` của một file tiếng riêng Zoom. Zoom đặt tên dạng `Audio only - <tên>` hoặc
 * `Audio only (Shared Content) - <tên>`; hàm bỏ phần đầu đó để còn đúng tên hiển thị trong buổi họp, dùng để hiện cho nhân
 * sự và để so với họ tên nhân sự. Chuỗi rỗng, sai kiểu, hoặc chỉ có phần đầu ⇒ `null`.
 */
export function riengTenHienThi(fileName: unknown): string | null {
  if (typeof fileName !== "string") return null;
  const ten = fileName.trim().replace(/^Audio only(?: \([^)]*\))? -(?:\s+|$)/i, "").trim();
  return ten === "" ? null : Array.from(ten).slice(0, RIENG_TEN_HIEN_THI_MAX).join("");
}

/** Khoá R2 này nằm trong thư mục file riêng. Người chọn MP4/M4A cho học viên hay nút tải chung KHÔNG được dùng khoá như vậy. */
export function isRiengKey(r2Key: string): boolean {
  return r2Key.includes(RIENG_KEY_SEGMENT);
}

export function isRiengLoai(value: string): value is RiengLoai {
  return (RIENG_LOAI as readonly string[]).includes(value);
}

/**
 * Loại file riêng của một file trong `recording_files` của Zoom; `null` nếu không phải file riêng (MP4/M4A/TRANSCRIPT/CC vẫn ở
 * bảng cũ). `SUMMARY` có hai bản: `recording_type` `summary_next_steps` là các bước tiếp theo, còn lại là tóm tắt.
 */
export function riengLoaiOfRecordingFile(fileType: string, recordingType: string | null | undefined): RiengLoai | null {
  switch (fileType.toUpperCase()) {
    case "TIMELINE":
      return "timeline";
    case "CHAT":
      return "chat";
    case "SUMMARY":
      return recordingType === "summary_next_steps" ? "summary_buoc_tiep" : "summary";
    default:
      return null;
  }
}

/** Đuôi file Zoom khai nếu an toàn dựng khoá (chữ thường/số, ≤ 8 ký tự), không thì đuôi mặc định của loại. */
export function riengExtension(loai: RiengLoai, zoomExtension: string | null | undefined): string {
  const cleaned = zoomExtension?.toLowerCase().replace(/^\./, "");
  return cleaned !== undefined && /^[a-z0-9]{1,8}$/.test(cleaned) ? cleaned : DEFAULT_EXTENSION[loai];
}

export function riengContentType(extension: string): string {
  return CONTENT_TYPE_BY_EXTENSION[extension] ?? "application/octet-stream";
}

/**
 * Chủ của một file riêng: buổi học (`cohortId` + `cohortSessionId`) hoặc bài video của mục Tài liệu (`thuVien`). File của bài
 * video nằm dưới `zoom-recordings/thu-vien/<băm>/`, cùng thư mục với bản ghi chung của bài.
 */
export type RiengChu =
  | { readonly cohortId: string; readonly cohortSessionId: string; readonly thuVien?: undefined }
  | { readonly thuVien: true };

/**
 * Khoá R2 cố định theo file; lượt chép nào của cùng file cũng ra cùng khoá. `null` nếu `zoomFileId` không dùng được để dựng
 * khoá an toàn. `uuidHash` là 16 ký tự đầu của sha256 hex `meeting_uuid`, cùng thư mục với bản ghi chung của lượt họp.
 * Buổi học: `zoom-recordings/<lớp>/<buổi>/<băm>/rieng/…`; bài video: `zoom-recordings/thu-vien/<băm>/rieng/…`.
 */
export function riengObjectKey(
  input: RiengChu & {
    readonly uuidHash: string;
    readonly loai: RiengLoai;
    readonly zoomFileId: string;
    readonly extension: string;
  },
): string | null {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.zoomFileId)) return null;
  if (!/^[0-9a-f]{16}$/.test(input.uuidHash) || !/^[a-z0-9]{1,8}$/.test(input.extension)) return null;
  let thuMuc: string;
  if (input.thuVien === true) {
    thuMuc = "thu-vien";
  } else {
    if (!/^[0-9]{1,20}$/.test(input.cohortId) || !/^[0-9]{1,20}$/.test(input.cohortSessionId)) return null;
    thuMuc = `${input.cohortId}/${input.cohortSessionId}`;
  }
  return `zoom-recordings/${thuMuc}/${input.uuidHash}${RIENG_KEY_SEGMENT}${FOLDER[input.loai]}/${input.zoomFileId}.${input.extension}`;
}

/** Tên thư mục của loại trong khoá R2 (`tieng-rieng`, `summary-buoc-tiep`...). */
export function riengFolderOf(loai: RiengLoai): string {
  return FOLDER[loai];
}

/** Ngược lại `riengFolderOf`: `null` nếu thư mục không phải của loại nào. */
export function riengLoaiOfFolder(folder: string): RiengLoai | null {
  const found = RIENG_LOAI.find((loai) => FOLDER[loai] === folder);
  return found ?? null;
}
