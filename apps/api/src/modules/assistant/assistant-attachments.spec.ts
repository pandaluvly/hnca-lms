import { ReadableStream } from "node:stream/web";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import ExcelJS from "exceljs";
import { zipSync } from "fflate";
import { ATTACHMENT_TEXT_MAX_CHARS, DOCUMENT_MAX_BYTES, IMAGE_MAX_BYTES, ZIP_MAX_UNCOMPRESSED_BYTES, fetchZaloPhoto, prepareAssistantAttachment } from "./assistant-attachments";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const pdf = new TextEncoder().encode("%PDF-1.7\nhello");


describe("assistant attachments", () => {
  it("ảnh HEIC/HEIF (bài nộp của học viên) bị báo UNSUPPORTED để AI bỏ qua; JPEG vẫn đọc được", async () => {
    const box = (brand: string) => new Uint8Array([0, 0, 0, 0x18, ...new TextEncoder().encode(`ftyp${brand}`), 0, 0, 0, 0, ...new TextEncoder().encode("mif1heic")]);
    for (const brand of ["heic", "heif", "mif1"]) {
      await expect(prepareAssistantAttachment({ fileName: "IMG_0001.HEIC", bytes: box(brand) })).rejects.toMatchObject({ code: "ASSISTANT_ATTACHMENT_UNSUPPORTED" });
    }
    await expect(prepareAssistantAttachment({ fileName: "anh.jpg", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]) })).resolves.toMatchObject({ kind: "image", mime: "image/jpeg" });
  });

  it("rejects extension spoofing: png name with ZIP/PDF bytes and txt name with PDF bytes", async () => {
    await expect(prepareAssistantAttachment({ fileName: "looks.png", bytes: new Uint8Array([0x50, 0x4b, 3, 4, 0]) })).rejects.toMatchObject({ code: "ASSISTANT_ATTACHMENT_UNSUPPORTED" });
    await expect(prepareAssistantAttachment({ fileName: "looks.txt", bytes: pdf })).rejects.toMatchObject({ code: "ASSISTANT_ATTACHMENT_UNSUPPORTED" });
  });

  it("enforces image and document limits after magic-byte classification", async () => {
    await expect(prepareAssistantAttachment({ fileName: "big.png", bytes: new Uint8Array(IMAGE_MAX_BYTES + 1).fill(0).map((v, i) => png[i] ?? v) })).rejects.toMatchObject({ code: "ASSISTANT_ATTACHMENT_TOO_LARGE" });
    await expect(prepareAssistantAttachment({ fileName: "big.txt", bytes: new Uint8Array(DOCUMENT_MAX_BYTES + 1).fill(65) })).rejects.toMatchObject({ code: "ASSISTANT_ATTACHMENT_TOO_LARGE" });
  });

  it("allows only an HTTPS dot-boundary zdn.vn host and never follows redirects", async () => {
    const fetcher = jest.fn();
    await expect(fetchZaloPhoto("https://zdn.vn.evil.com/a", fetcher)).rejects.toMatchObject({ code: "ASSISTANT_ATTACHMENT_UNSUPPORTED" });
    await expect(fetchZaloPhoto("http://photo.zdn.vn/a", fetcher)).rejects.toMatchObject({ code: "ASSISTANT_ATTACHMENT_UNSUPPORTED" });
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(png); controller.close(); } });
    fetcher.mockResolvedValue(new Response(body, { status: 302, headers: { location: "https://evil.test/a" } }));
    await expect(fetchZaloPhoto("https://photo.zdn.vn/a", fetcher)).rejects.toMatchObject({ code: "ASSISTANT_UPSTREAM_ERROR" });
    expect(fetcher.mock.calls.at(-1)?.[1]).toMatchObject({ redirect: "error" });
  });

  it("stops a streamed ZDN image as soon as the cumulative body exceeds the image cap", async () => {
    const fetcher = jest.fn().mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(png);
        controller.enqueue(new Uint8Array(IMAGE_MAX_BYTES));
        controller.close();
      },
    })));

    await expect(fetchZaloPhoto("https://photo.zdn.vn/too-large", fetcher)).rejects.toMatchObject({ code: "ASSISTANT_ATTACHMENT_TOO_LARGE" });
  });

  it("does not log a ZDN URL or response content on rejected fetch paths", async () => {
    const url = "https://photo.zdn.vn/secret-url-token";
    const content = "secret-image-content";
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await expect(fetchZaloPhoto(url, jest.fn().mockRejectedValue(new Error(content)))).rejects.toMatchObject({ code: "ASSISTANT_UPSTREAM_ERROR" });
      const emitted = JSON.stringify([...errorSpy.mock.calls, ...warnSpy.mock.calls]);
      expect(emitted).not.toContain(url);
      expect(emitted).not.toContain(content);
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it("extracts exact known text from real PDF, DOCX and XLSX fixtures, and marks low-text PDF scanned", async () => {
    const pdfWithText = await readFile(path.join(path.dirname(require.resolve("pdf-parse")), "test/data/01-valid.pdf"));
    const scannedPdf = await readFile(path.join(path.dirname(require.resolve("pdf-parse")), "test/data/05-versions-space.pdf"));
    const docxFixture = await readFile(path.join(path.dirname(require.resolve("mammoth")), "../test/test-data/single-paragraph.docx"));
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("Dữ liệu").getCell("A1").value = "XLSX fixture text";
    const xlsxFixture = new Uint8Array(await workbook.xlsx.writeBuffer());

    await expect(prepareAssistantAttachment({ fileName: "real.pdf", bytes: pdfWithText })).resolves.toMatchObject({ kind: "document", extension: "pdf", scannedPdf: false, extractedText: expect.stringContaining("Trace-based Just-in-Time Type Specialization for Dynamic") });
    await expect(prepareAssistantAttachment({ fileName: "real.docx", bytes: docxFixture })).resolves.toMatchObject({ kind: "document", extension: "docx", extractedText: "Walking on imported air\n\n" });
    await expect(prepareAssistantAttachment({ fileName: "real.xlsx", bytes: xlsxFixture })).resolves.toMatchObject({ kind: "document", extension: "xlsx", extractedText: expect.stringContaining("XLSX fixture text") });

    await expect(prepareAssistantAttachment({ fileName: "scanned.pdf", bytes: scannedPdf })).resolves.toMatchObject({ kind: "document", extension: "pdf", scannedPdf: true, extractedText: "Dadfrtfjh,mgf  \nv.0.01" });

    await expect(prepareAssistantAttachment({ fileName: "long.txt", bytes: new TextEncoder().encode("a".repeat(ATTACHMENT_TEXT_MAX_CHARS + 1)) })).resolves.toMatchObject({ extractedText: expect.stringMatching(/\n\(đã cắt bớt\)$/) });
    // Đọc thật một PDF ~1 MB bằng pdf.js cùng DOCX và XLSX: ~0,5 s trên máy rảnh, vượt 5 s mặc định khi CI chạy song song.
  }, 30_000);

  it("rejects an OOXML central directory whose declared uncompressed total exceeds the cap before extraction", async () => {
    const fileName = new TextEncoder().encode("word/document.xml");
    const bytes = new Uint8Array(30 + 46 + fileName.length);
    bytes.set([0x50, 0x4b, 0x03, 0x04], 0);
    const view = new DataView(bytes.buffer);
    const central = 30;
    view.setUint32(central, 0x02014b50, true);
    view.setUint32(central + 20, 1, true);
    view.setUint32(central + 24, ZIP_MAX_UNCOMPRESSED_BYTES + 1, true);
    view.setUint16(central + 28, fileName.length, true);
    bytes.set(fileName, central + 46);

    await expect(prepareAssistantAttachment({ fileName: "bomb.docx", bytes })).rejects.toMatchObject({ code: "ASSISTANT_ATTACHMENT_TOO_LARGE" });
  });

  it("rejects actual decompressed OOXML bytes even when a forged central directory claims they are tiny", async () => {
    const bytes = zipSync({ "word/document.xml": new Uint8Array(ZIP_MAX_UNCOMPRESSED_BYTES + 1).fill(65) }, { level: 9 });
    let central = -1;
    for (let i = 0; i + 4 <= bytes.length; i += 1) if (new DataView(bytes.buffer, bytes.byteOffset + i, 4).getUint32(0, true) === 0x02014b50) { central = i; break; }
    expect(central).toBeGreaterThanOrEqual(0);
    new DataView(bytes.buffer, bytes.byteOffset + central).setUint32(24, 1, true);

    await expect(prepareAssistantAttachment({ fileName: "forged.docx", bytes })).rejects.toMatchObject({ code: "ASSISTANT_ATTACHMENT_TOO_LARGE" });
  });

  it("maps corrupt OOXML extraction failures to the contracted unsupported-file error", async () => {
    const malformedDocx = zipSync({ "word/document.xml": new TextEncoder().encode("not xml") });
    const malformedXlsx = zipSync({ "xl/workbook.xml": new TextEncoder().encode("not xml") });

    await expect(prepareAssistantAttachment({ fileName: "broken.docx", bytes: malformedDocx })).rejects.toMatchObject({ code: "ASSISTANT_ATTACHMENT_UNSUPPORTED" });
    await expect(prepareAssistantAttachment({ fileName: "broken.xlsx", bytes: malformedXlsx })).rejects.toMatchObject({ code: "ASSISTANT_ATTACHMENT_UNSUPPORTED" });
  });
});
