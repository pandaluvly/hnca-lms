import type { KnowledgeDocumentFormat } from "./knowledge-documents.types";

/** Ảnh có header nhận ra được; ảnh khác (BMP, TIFF…) chứa byte NUL nên bị luật chữ bên dưới chặn. */
const IMAGE_SIGNATURES: readonly number[][] = [
  [0x89, 0x50, 0x4e, 0x47], // PNG
  [0xff, 0xd8, 0xff], // JPEG
  [0x47, 0x49, 0x46, 0x38, 0x37, 0x61], // GIF87a
  [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], // GIF89a
  [0x49, 0x49, 0x2a, 0x00], // TIFF LE
  [0x4d, 0x4d, 0x00, 0x2a], // TIFF BE
];

function startsWith(bytes: Uint8Array, sig: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + sig.length) return false;
  return sig.every((b, i) => bytes[offset + i] === b);
}

function isImage(bytes: Uint8Array): boolean {
  if (IMAGE_SIGNATURES.some((sig) => startsWith(bytes, sig))) return true;
  // RIFF....WEBP
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return true;
  // ....ftypavif / ftypheic
  if (startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)) return true;
  return false;
}

/**
 * Số byte ở cuối `bytes` là tiền tố HỢP LỆ (chưa đủ) của một ký tự UTF-8: lead byte đúng, các byte
 * tiếp đúng dải (kể cả ràng buộc byte thứ hai của E0/ED/F0/F4). 0 nếu cuối không dở, -1 nếu phần
 * dở ở cuối không phải tiền tố hợp lệ.
 */
function incompleteUtf8Tail(bytes: Uint8Array): number {
  for (let back = 1; back <= Math.min(3, bytes.length); back += 1) {
    const lead = bytes[bytes.length - back]!;
    if (lead >= 0x80 && lead <= 0xbf) continue; // byte tiếp, lùi tiếp tìm lead
    let need: number;
    if (lead < 0x80) return 0;
    else if (lead >= 0xc2 && lead <= 0xdf) need = 2;
    else if (lead >= 0xe0 && lead <= 0xef) need = 3;
    else if (lead >= 0xf0 && lead <= 0xf4) need = 4;
    else return -1;
    if (back >= need) return 0; // ký tự đủ byte, để decoder kiểm
    if (back >= 2) {
      const second = bytes[bytes.length - back + 1]!;
      const lo = lead === 0xe0 ? 0xa0 : lead === 0xf0 ? 0x90 : 0x80;
      const hi = lead === 0xed ? 0x9f : lead === 0xf4 ? 0x8f : 0xbf;
      if (second < lo || second > hi) return -1;
    }
    return back;
  }
  return 0; // toàn byte tiếp: decoder sẽ báo lỗi
}

/**
 * Chữ UTF-8 hợp lệ, không có byte NUL. `complete` = đã đọc HẾT tệp: khi đó mọi byte phải hợp lệ.
 * Chưa hết tệp thì chỉ được bỏ đúng một ký tự dở ở cuối nếu nó là tiền tố hợp lệ.
 */
function isPlainText(bytes: Uint8Array, complete: boolean): boolean {
  if (bytes.length === 0) return false;
  if (bytes.includes(0)) return false;
  let body = bytes;
  if (!complete) {
    const tail = incompleteUtf8Tail(bytes);
    if (tail < 0) return false;
    body = bytes.subarray(0, bytes.length - tail);
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(body);
    return true;
  } catch {
    return false;
  }
}

/**
 * Tài liệu dạng markup (SVG/HTML/XML/bất kỳ thẻ nào): sau BOM + khoảng trắng, bỏ lặp mọi comment
 * `<!-- … -->`, khai báo `<!…>` và `<?…?>` ở đầu; ký tự có nghĩa đầu tiên là `<` + chữ cái ⇒ markup.
 * Comment/khai báo chưa đóng trong phần đã đọc cũng coi là markup.
 */
export function startsWithMarkup(text: string): boolean {
  let rest = text.replace(/^\uFEFF/, "");
  for (;;) {
    rest = rest.replace(/^\s+/, "");
    let end: number;
    if (rest.startsWith("<!--")) {
      end = rest.indexOf("-->", 4);
      if (end < 0) return true;
      rest = rest.slice(end + 3);
    } else if (rest.startsWith("<?")) {
      end = rest.indexOf("?>", 2);
      if (end < 0) return true;
      rest = rest.slice(end + 2);
    } else if (rest.startsWith("<!")) {
      end = rest.indexOf(">", 2);
      if (end < 0) return true;
      rest = rest.slice(end + 1);
    } else {
      return /^<[A-Za-z]/.test(rest);
    }
  }
}

/**
 * Nội dung THẬT của tệp (vài KB đầu) có khớp định dạng đã khai theo đuôi không (H6). Ảnh luôn bị
 * từ chối, kể cả khi đổi đuôi thành `.txt`.
 */
export function matchesKnowledgeFormat(
  bytes: Uint8Array,
  format: KnowledgeDocumentFormat,
  opts: { complete: boolean } = { complete: false },
): boolean {
  if (isImage(bytes)) return false;
  switch (format) {
    case "pdf":
      return startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
    case "docx":
      return startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]); // PK\x03\x04 (OOXML là zip)
    case "txt":
    case "md":
      return isPlainText(bytes, opts.complete) && !startsWithMarkup(new TextDecoder("utf-8").decode(bytes));
  }
}

/** Đuôi tệp ⇒ định dạng nhận được; `null` cho mọi đuôi khác (kể cả ảnh). */
export function formatFromFileName(fileName: string): KnowledgeDocumentFormat | null {
  const match = /\.([A-Za-z0-9]+)$/.exec(fileName.trim());
  const ext = match?.[1]?.toLowerCase();
  if (ext === "pdf" || ext === "docx" || ext === "txt" || ext === "md") return ext;
  if (ext === "markdown") return "md";
  return null;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_ENTRY_SIGNATURE = 0x02014b50;
/** EOCD 22 byte + comment tối đa 65535 byte. */
export const ZIP_TAIL_BYTES = 22 + 0xffff;

function u16(b: Uint8Array, i: number): number {
  return b[i]! | (b[i + 1]! << 8);
}
function u32(b: Uint8Array, i: number): number {
  return (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;
}

/**
 * Tìm End Of Central Directory trong `tail` (các byte CUỐI của tệp cỡ `fileSize`). Kiểm central
 * directory nằm trọn trong tệp và kết thúc trước EOCD. `null` nếu không thấy, lệch biên, hoặc ZIP64.
 */
export function findZipCentralDirectory(
  tail: Uint8Array,
  fileSize: number,
): { offset: number; size: number; entries: number } | null {
  const tailStart = fileSize - tail.length;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (u32(tail, i) !== EOCD_SIGNATURE) continue;
    const commentLen = u16(tail, i + 20);
    if (i + 22 + commentLen !== tail.length) continue; // EOCD thật kết thúc đúng ở cuối tệp
    // Một volume duy nhất: đĩa hiện tại = 0, đĩa chứa CD = 0, số mục trên đĩa = tổng số mục.
    if (u16(tail, i + 4) !== 0 || u16(tail, i + 6) !== 0) return null;
    if (u16(tail, i + 8) !== u16(tail, i + 10)) return null;
    const entries = u16(tail, i + 10);
    const size = u32(tail, i + 12);
    const offset = u32(tail, i + 16);
    if (entries === 0xffff || size === 0xffffffff || offset === 0xffffffff) return null;
    if (entries === 0 || size === 0) return null;
    if (offset + size > tailStart + i) return null;
    return { offset, size, entries };
  }
  return null;
}

/**
 * Tên ĐÚNG `entries` mục của central directory `cd` (đọc trọn). Mỗi mục phải có chữ ký đúng, độ dài
 * tên/extra/comment không vượt vùng, và các mục phủ kín `cd`. Lệch bất kỳ ⇒ `null`.
 */
export function zipEntryNames(cd: Uint8Array, entries: number): string[] | null {
  const names: string[] = [];
  let i = 0;
  for (let n = 0; n < entries; n += 1) {
    if (i + 46 > cd.length) return null;
    if (u32(cd, i) !== CENTRAL_ENTRY_SIGNATURE) return null;
    const nameLen = u16(cd, i + 28);
    const extraLen = u16(cd, i + 30);
    const commentLen = u16(cd, i + 32);
    const next = i + 46 + nameLen + extraLen + commentLen;
    if (nameLen === 0 || next > cd.length) return null;
    // ZIP64 (sentinel trong mục, hoặc extra field id 0x0001) không nhận.
    if (u32(cd, i + 20) === 0xffffffff || u32(cd, i + 24) === 0xffffffff || u32(cd, i + 42) === 0xffffffff) return null;
    // Chỉ nhận ZIP một volume: mọi mục phải bắt đầu ở disk 0 (0xffff là sentinel ZIP64).
    if (u16(cd, i + 34) !== 0) return null;
    const extraEnd = i + 46 + nameLen + extraLen;
    for (let x = i + 46 + nameLen; x < extraEnd; ) {
      if (x + 4 > extraEnd) return null;
      if (u16(cd, x) === 0x0001) return null;
      x += 4 + u16(cd, x + 2);
      if (x > extraEnd) return null;
    }
    names.push(new TextDecoder("utf-8").decode(cd.subarray(i + 46, i + 46 + nameLen)));
    i = next;
  }
  return i === cd.length ? names : null;
}

/** DOCX = ZIP có cả `[Content_Types].xml` và `word/document.xml` (XLSX/PPTX/ZIP thường không có). */
export function isDocxEntryList(names: readonly string[]): boolean {
  return names.includes("[Content_Types].xml") && names.includes("word/document.xml");
}
