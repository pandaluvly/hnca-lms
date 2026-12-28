import { HncaException } from "../../common/exceptions/hnca.exception";
import ExcelJS from "exceljs";
import { Unzip, UnzipInflate } from "fflate";
import mammoth from "mammoth";
import pdf from "pdf-parse";

export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_TEXT_MAX_CHARS = 20_000;
export const ZIP_MAX_ENTRIES = 1_000;
export const ZIP_MAX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;

type AttachmentMime =
  | "image/jpeg" | "image/png" | "image/webp" | "application/pdf"
  | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" | "text/plain" | "text/csv";

export interface AssistantAttachmentInput { bytes: Uint8Array; fileName: string; }
export interface PreparedAssistantAttachment {
  bytes: Uint8Array;
  fileName: string;
  mime: AttachmentMime;
  extension: "jpg" | "png" | "webp" | "pdf" | "docx" | "xlsx" | "txt" | "csv";
  kind: "image" | "document";
  extractedText?: string;
  scannedPdf: boolean;
}

function unsupported(): never { throw new HncaException({ code: "ASSISTANT_ATTACHMENT_UNSUPPORTED", message: "Unsupported assistant attachment." }); }
function tooLarge(): never { throw new HncaException({ code: "ASSISTANT_ATTACHMENT_TOO_LARGE", message: "Assistant attachment too large." }); }
function starts(bytes: Uint8Array, magic: number[]): boolean { return bytes.length >= magic.length && magic.every((value, index) => bytes[index] === value); }
function text(bytes: Uint8Array): string | null { if (bytes.includes(0)) return null; try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; } }
function capped(value: string): string { const chars = Array.from(value); return chars.length <= ATTACHMENT_TEXT_MAX_CHARS ? value : `${chars.slice(0, ATTACHMENT_TEXT_MAX_CHARS).join("")}\n(đã cắt bớt)`; }
function name(input: string): string { return (input.replace(/[\\/\0]/g, "_").trim() || "tep").slice(0, 255); }
function webp(bytes: Uint8Array): boolean { return bytes.length >= 12 && new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF" && new TextDecoder().decode(bytes.slice(8, 12)) === "WEBP"; }
function zip(bytes: Uint8Array): boolean { return starts(bytes, [0x50, 0x4b, 0x03, 0x04]) || starts(bytes, [0x50, 0x4b, 0x05, 0x06]); }

interface ZipInspection { names: Set<string>; entryCount: number; totalUncompressedBytes: number; }

/** Reads only central-directory metadata.  Never inflate an untrusted OOXML member before caps. */
function inspectZip(bytes: Uint8Array): ZipInspection | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const names = new Set<string>();
  let entryCount = 0;
  let totalUncompressedBytes = 0;
  for (let offset = 0; offset + 46 <= bytes.length; ) {
    if (view.getUint32(offset, true) !== 0x02014b50) { offset += 1; continue; }
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const next = offset + 46 + nameLength + extraLength + commentLength;
    if (next > bytes.length || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) return null;
    entryCount += 1;
    totalUncompressedBytes += uncompressedSize;
    if (entryCount > ZIP_MAX_ENTRIES || totalUncompressedBytes > ZIP_MAX_UNCOMPRESSED_BYTES) tooLarge();
    try { names.add(new TextDecoder("utf-8", { fatal: true }).decode(bytes.slice(offset + 46, offset + 46 + nameLength))); }
    catch { return null; }
    offset = next;
  }
  return entryCount > 0 ? { names, entryCount, totalUncompressedBytes } : null;
}

/**
 * Central-directory fields are attacker-controlled. Stream every OOXML member once before a
 * parser sees it, stopping at the same aggregate ceiling when the actual inflated bytes disagree.
 */
function assertZipInflatesWithinCap(bytes: Uint8Array): void {
  let entryCount = 0;
  let totalUncompressedBytes = 0;
  let invalid = false;
  let overLimit = false;
  const unzip = new Unzip((file) => {
    entryCount += 1;
    if (entryCount > ZIP_MAX_ENTRIES) { overLimit = true; file.terminate(); return; }
    file.ondata = (error, chunk) => {
      if (error) { invalid = true; return; }
      totalUncompressedBytes += chunk.length;
      if (totalUncompressedBytes > ZIP_MAX_UNCOMPRESSED_BYTES) { overLimit = true; file.terminate(); }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  try {
    // Feed bounded chunks: fflate can then stop inflating as soon as the aggregate reaches cap.
    for (let offset = 0; offset < bytes.length && !invalid && !overLimit; offset += 64 * 1024) {
      const end = Math.min(offset + 64 * 1024, bytes.length);
      unzip.push(bytes.slice(offset, end), end === bytes.length);
    }
  } catch {
    invalid = true;
  }
  if (overLimit) tooLarge();
  if (invalid) unsupported();
}

export async function prepareAssistantAttachment(input: AssistantAttachmentInput): Promise<PreparedAssistantAttachment> {
  const fileName = name(input.fileName);
  const bytes = input.bytes;
  const image = starts(bytes, [0xff, 0xd8, 0xff]) ? ["image/jpeg", "jpg"] as const
    : starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ? ["image/png", "png"] as const
      : webp(bytes) ? ["image/webp", "webp"] as const : undefined;
  if (image) { if (bytes.length > IMAGE_MAX_BYTES) tooLarge(); return { bytes, fileName, mime: image[0], extension: image[1], kind: "image", scannedPdf: false }; }
  const pdfFile = starts(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]);
  if (bytes.length > DOCUMENT_MAX_BYTES) tooLarge();
  const zipInfo = zip(bytes) ? inspectZip(bytes) : undefined;
  const docx = zipInfo?.names.has("word/document.xml") ?? false;
  const xlsx = zipInfo?.names.has("xl/workbook.xml") ?? false;
  const plain = text(bytes);
  if (zip(bytes) && (!zipInfo || (!docx && !xlsx))) unsupported();
  if (zipInfo && (docx || xlsx)) assertZipInflatesWithinCap(bytes);
  if (!pdfFile && !docx && !xlsx && plain === null) unsupported();
  if (pdfFile) {
    let parsed: { text: string };
    try { parsed = await pdf(Buffer.from(bytes)); } catch { return unsupported(); }
    const extracted = capped(parsed.text.trim());
    return { bytes, fileName, mime: "application/pdf", extension: "pdf", kind: "document", extractedText: extracted, scannedPdf: extracted.replace(/\s/g, "").length < 20 };
  }
  if (docx) {
    try {
      return { bytes, fileName, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", extension: "docx", kind: "document", extractedText: capped((await mammoth.extractRawText({ buffer: Buffer.from(Uint8Array.from(bytes)) })).value), scannedPdf: false };
    } catch {
      return unsupported();
    }
  }
  if (xlsx) {
    try {
      const workbook = new ExcelJS.Workbook();
      await (workbook.xlsx.load as unknown as (data: unknown) => Promise<unknown>)(Buffer.from(Uint8Array.from(bytes)));
      const extracted = workbook.worksheets.map((sheet) => sheet.getSheetValues().slice(1).map((row) => Array.isArray(row) ? row.slice(1).map(String).join("\t") : "").join("\n")).join("\n\n");
      return { bytes, fileName, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", extension: "xlsx", kind: "document", extractedText: capped(extracted), scannedPdf: false };
    } catch {
      return unsupported();
    }
  }
  const extension = /\.csv$/i.test(fileName) ? "csv" as const : "txt" as const;
  return { bytes, fileName, mime: extension === "csv" ? "text/csv" : "text/plain", extension, kind: "document", extractedText: capped(plain!), scannedPdf: false };
}

export function toModelContent(attachment: PreparedAssistantAttachment, caption: string): Array<{ type: "text"; text: string } | { type: "image"; image: Uint8Array; mediaType: string }> {
  if (attachment.kind === "image") return [{ type: "text", text: caption }, { type: "image", image: attachment.bytes, mediaType: attachment.mime }];
  return [{ type: "text", text: `${caption ? `${caption}\n` : ""}[Tệp: ${attachment.fileName}]\n${attachment.extractedText ?? ""}` }];
}

export async function fetchZaloPhoto(url: string, fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return unsupported(); }
  if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(".zdn.vn")) return unsupported();
  let response: Response;
  try { response = await fetchImpl(parsed, { redirect: "error", signal: AbortSignal.timeout(10_000) }); }
  catch { throw new HncaException({ code: "ASSISTANT_UPSTREAM_ERROR", message: "Zalo photo fetch failed." }); }
  if (!response.ok || !response.body) throw new HncaException({ code: "ASSISTANT_UPSTREAM_ERROR", message: "Zalo photo fetch failed." });
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let total = 0;
  try { for (;;) { const { done, value } = await reader.read(); if (done) break; if (!value) continue; total += value.length; if (total > IMAGE_MAX_BYTES) tooLarge(); chunks.push(value); } } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}
