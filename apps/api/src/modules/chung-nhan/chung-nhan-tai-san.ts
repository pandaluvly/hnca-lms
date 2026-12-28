import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Injectable, Logger } from "@nestjs/common";
import { z } from "zod";
import { R2Client } from "../storage/r2.client";
import type { ChungNhanChuKy, ChungNhanTaiSan } from "./chung-nhan.pdf";

/**
 * Vùng R2 giữ ảnh riêng của nơi cấp chứng nhận (nền, chữ ký người ký). Ảnh này không nằm trong repo; code chỉ đọc
 * vùng này, không ghi, không xoá. Cách đặt ảnh lên: `apps/api/assets/chung-nhan/README.md`.
 */
export const CHUNG_NHAN_TAI_SAN_PREFIX = "chung-nhan/tai-san/";
export const CHUNG_NHAN_TAI_SAN_MANIFEST = `${CHUNG_NHAN_TAI_SAN_PREFIX}tai-san.json`;

const NEN_MAU_FILE = join(__dirname, "..", "..", "..", "assets", "chung-nhan", "nen-mau.jpg");

/** Đường dẫn tương đối trong vùng tài sản: không rỗng, không bắt đầu bằng `/`, không có đoạn `..`. */
const relativeFile = (extension: RegExp) =>
  z
    .string()
    .min(1)
    .refine((file) => !file.startsWith("/") && !file.split("/").includes(".."), "đường dẫn phải nằm trong vùng tài sản")
    .refine((file) => extension.test(file), "sai đuôi file");

const manifestSchema = z.object({
  nen: relativeFile(/\.jpe?g$/i),
  chu_ky: z.record(
    z.string().regex(/^[1-9][0-9]*$/, "khoá là he_thong.nguoi_dung.id"),
    z.object({ ho_ten: z.string().trim().min(1), file: relativeFile(/\.png$/i) }),
  ),
});

export type ChungNhanTaiSanManifest = z.infer<typeof manifestSchema>;

/** Đọc `tai-san.json`; sai dạng ⇒ ném lỗi nêu trường sai (không nêu nội dung file). */
export function parseTaiSanManifest(bytes: Uint8Array): ChungNhanTaiSanManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    throw new Error("chung-nhan: tai-san.json không phải JSON");
  }
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join(".") || "(gốc)").join(", ");
    throw new Error(`chung-nhan: tai-san.json sai dạng ở ${fields}`);
  }
  return parsed.data;
}

/** Tài sản mẫu trong repo: nền có chữ MAU, không chữ ký (ô ký chỉ có họ tên và chức danh). */
export function taiSanMau(): ChungNhanTaiSan {
  return { nen: readFileSync(NEN_MAU_FILE), chuKy: new Map() };
}

/**
 * Nạp nền và chữ ký cho một lượt cấp chứng nhận.
 * - R2 không có `tai-san.json` ⇒ tài sản mẫu, kèm một dòng cảnh báo trong log.
 * - Có `tai-san.json` ⇒ mọi file nó nêu phải có trên R2; thiếu file hay manifest sai dạng ⇒ ném lỗi, không cấp
 *   chứng nhận nào thay vì cấp bản thiếu chữ ký.
 */
@Injectable()
export class ChungNhanTaiSanService {
  private readonly logger = new Logger(ChungNhanTaiSanService.name);

  constructor(private readonly r2: R2Client) {}

  async load(): Promise<ChungNhanTaiSan> {
    const manifestBytes = await this.r2.getObjectOrNull(CHUNG_NHAN_TAI_SAN_MANIFEST);
    if (manifestBytes === null) {
      this.logger.warn(`chung-nhan: R2 không có ${CHUNG_NHAN_TAI_SAN_MANIFEST}, dùng nền mẫu và không chữ ký`);
      return taiSanMau();
    }
    const manifest = parseTaiSanManifest(manifestBytes);
    const nen = await this.required(manifest.nen);
    const chuKy = new Map<string, ChungNhanChuKy>();
    for (const [nguoiDungId, entry] of Object.entries(manifest.chu_ky)) {
      chuKy.set(nguoiDungId, { ho_ten: entry.ho_ten, png: await this.required(entry.file) });
    }
    return { nen, chuKy };
  }

  private async required(file: string): Promise<Uint8Array> {
    const bytes = await this.r2.getObjectOrNull(`${CHUNG_NHAN_TAI_SAN_PREFIX}${file}`);
    if (bytes === null) throw new Error(`chung-nhan: tai-san.json nêu ${file} nhưng R2 không có file đó`);
    return bytes;
  }
}
