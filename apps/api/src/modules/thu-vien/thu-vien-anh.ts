/**
 * Ảnh trong thân bài (`.ai/DC-thu-vien-pr2-viet-duyet.md` H10): loại cho phép, đuôi tệp trong khoá R2 và kiểm chữ ký tệp
 * (magic bytes) trên phần đầu đã đọc từ R2.
 */

export const ANH_MIME_DUOI = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
} as const;
export type AnhMime = keyof typeof ANH_MIME_DUOI;

export const ANH_DUOI_MIME: Readonly<Record<string, AnhMime>> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
};

/** Cỡ tối đa một ảnh: khớp CHECK `chk_bai_viet_anh_size` (5 MiB). */
export const ANH_TOI_DA_BYTE = 5 * 1024 * 1024;
/** Số byte đầu đọc để kiểm chữ ký. */
export const ANH_DOC_DAU_BYTE = 512;
/** Khoá `anh_id` do server cấp: `<uuid>.<đuôi>`. */
export const ANH_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|svg)$/;

export function laMimeAnhHopLe(mime: string): mime is AnhMime {
  return Object.prototype.hasOwnProperty.call(ANH_MIME_DUOI, mime);
}

/** Khoá R2 của ảnh bài: client PUT thẳng vào đây (URL ký sống `ANH_PUT_TTL_GIAY`), server kiểm ở bước `xong`. */
export function anhKhoa(baiId: bigint, anhId: string): string {
  return `thu-vien/anh/${baiId.toString()}/${anhId}`;
}

/** URL ký PUT ảnh sống 5 phút (DC H10), ngắn hơn TTL chung của route upload. */
export const ANH_PUT_TTL_GIAY = 300;

const startsWith = (bytes: Uint8Array, mau: readonly number[], vitri = 0): boolean =>
  bytes.length >= vitri + mau.length && mau.every((b, i) => bytes[vitri + i] === b);

const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

/** `true` khi phần đầu tệp đúng chữ ký của `mime`. SVG: văn bản bắt đầu bằng `<svg` hoặc `<?xml` và có thẻ `<svg`. */
export function khopChuKyAnh(dau: Uint8Array, mime: AnhMime): boolean {
  switch (mime) {
    case "image/jpeg":
      return startsWith(dau, [0xff, 0xd8, 0xff]);
    case "image/png":
      return startsWith(dau, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/gif":
      return startsWith(dau, ascii("GIF87a")) || startsWith(dau, ascii("GIF89a"));
    case "image/webp":
      return startsWith(dau, ascii("RIFF")) && startsWith(dau, ascii("WEBP"), 8);
    case "image/svg+xml": {
      const chu = new TextDecoder("utf-8", { fatal: false }).decode(dau).replace(/^\ufeff/, "").trimStart().toLowerCase();
      return (chu.startsWith("<svg") || chu.startsWith("<?xml")) && chu.includes("<svg");
    }
  }
}
