import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { IngestionEnvConfig } from "./env.js";

const execFileAsync = promisify(execFile);

/**
 * Chuẩn hoá `template_file` (PDF/Word/Excel) về PDF trước khi trích text —
 * `docs/spec/07. SPEC-rag.md` §13 Q3 ĐÃ QUYẾT 2026-08-21: "chuẩn hoá MỌI nguồn
 * template_file về PDF trước khi chunk (LibreOffice headless, offline trong
 * ingestion worker), rồi xử lý y hệt slide_pdf".
 *
 * `soffice --headless --convert-to pdf` — chạy trong thư mục scratch riêng
 * mỗi lần gọi (tránh 2 lần gọi song song ghi đè file tạm cùng tên, LibreOffice
 * headless không an toàn cho concurrent invocation cùng profile).
 *
 * Known caveat (đã ghi ở SPEC-rag §13 Q3): chunk theo "trang" cho nguồn Excel
 * phụ thuộc print area đã set — chấp nhận được, không chặn.
 */
export class TemplateNormalizer {
  constructor(
    private readonly env: Pick<IngestionEnvConfig, "SOFFICE_BINARY" | "INGESTION_SCRATCH_DIR">,
  ) {}

  /**
   * @param fileBuffer nội dung file gốc (docx/xlsx/pdf/...).
   * @param originalFileName dùng để suy ra extension cho LibreOffice — BẮT
   * BUỘC vì `soffice` chọn import filter theo đuôi file, không theo nội dung.
   */
  async normalizeToPdf(fileBuffer: Buffer, originalFileName: string): Promise<Buffer> {
    const extension = originalFileName.split(".").pop()?.toLowerCase();
    if (extension === "pdf") {
      // Đã là PDF sẵn — không cần LibreOffice, tránh vòng qua soffice thừa.
      return fileBuffer;
    }

    await mkdir(this.env.INGESTION_SCRATCH_DIR, { recursive: true });
    const scratchDir = await mkdtemp(join(this.env.INGESTION_SCRATCH_DIR, "soffice-"));
    try {
      const inputPath = join(scratchDir, `input.${extension ?? "bin"}`);
      await writeFile(inputPath, fileBuffer);

      try {
        await execFileAsync(this.env.SOFFICE_BINARY, [
          "--headless",
          "--convert-to",
          "pdf",
          "--outdir",
          scratchDir,
          inputPath,
        ]);
      } catch (err) {
        throw new Error(
          `TemplateNormalizer.normalizeToPdf: soffice convert failed for "${originalFileName}" — ` +
            `${err instanceof Error ? err.message : String(err)}. Kiểm tra LibreOffice đã cài (binary "${this.env.SOFFICE_BINARY}").`,
        );
      }

      const outputPath = join(scratchDir, "input.pdf");
      return await readFile(outputPath);
    } finally {
      await rm(scratchDir, { recursive: true, force: true });
    }
  }
}

/** Tạo sẵn thư mục scratch gốc nếu chưa có — gọi 1 lần lúc khởi động CLI. */
export async function ensureScratchDir(scratchDir: string): Promise<void> {
  await mkdir(scratchDir, { recursive: true });
}
