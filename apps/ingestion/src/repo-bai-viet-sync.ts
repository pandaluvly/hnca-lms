import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { BaiDoiAnh, IngestionDb } from "./db.js";
import type { RepoImageStore } from "./r2-image-store.js";
import type { RepoArticle, RepoDirSnapshot } from "./repo-sync.js";

export type BaiVietSyncDb = Pick<IngestionDb, "dongBoBaiDoi" | "goBaiDoiVang">;

/** Link ảnh trong bài đội: `](hinh/<ID>-<n>.svg)`, cùng mẫu với `db/thu-vien-nhap-bai-doi.mjs`. */
const IMAGE_LINK = /\]\(hinh\/([A-Z0-9]+-[0-9]+\.svg)\)/g;
const IMAGE_MIME = "image/svg+xml";
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_KEY_PREFIX = "thu-vien/anh-doi/";
/** Tệp `T0-` là hồ sơ nội bộ của kho, không phải bài đọc: không thành bài đội. */
const NOT_ARTICLE_PREFIX = "T0-";

export interface BaiVietSyncResult {
  created: number;
  updated: number;
  unchanged: number;
  /** Bài đội vừa chuyển `go` vì tệp đã biến mất. */
  removed: number;
  /** Ảnh vừa ghi lên R2 / ảnh đã có sẵn trên R2. */
  imagesUploaded: number;
  imagesPresent: number;
  /** Mỗi mục chỉ có enum cố định, tên tệp và mã lỗi (SQLSTATE hoặc tên lỗi) — không bao giờ có nội dung bài. */
  errors: string[];
}

function errorCode(err: unknown): string {
  const code = err instanceof Error ? (err as { code?: unknown }).code : undefined;
  if (typeof code === "string" && code !== "") return code;
  return err instanceof Error ? err.name : "non_error";
}

/** Thân bài đội: phần sau dòng `# ` đầu tiên, bỏ dòng trống đầu (cùng cách `db/thu-vien-nhap-bai-doi.mjs`). */
export function extractBaiBody(noiDung: string): string {
  const lines = noiDung.replace(/\r\n/g, "\n").split("\n");
  const first = lines.findIndex((line) => line.startsWith("# "));
  return lines
    .slice(first + 1)
    .join("\n")
    .replace(/^\n+/, "");
}

/** Câu hỏi mẫu đầu tiên trong mục Hỏi Bé Thông; dữ liệu không hợp lệ thì để trang đọc dùng câu chung. */
export function extractHoiBeThongPrompt(noiDung: string): string | null {
  const lines = noiDung.replace(/\r\n/g, "\n").split("\n");
  const section = lines.findIndex((line) => line.trimEnd() === "## Hỏi Bé Thông khi bị kẹt");
  if (section === -1) return null;
  for (const line of lines.slice(section + 1)) {
    if (/^#{1,2}\s/.test(line)) break;
    const bullet = /^-\s+(.+?)\s*$/.exec(line);
    if (!bullet) continue;
    const prompt = bullet[1]!.replace(/^“/, "").replace(/”$/, "").trim();
    return [...prompt].length >= 1 && [...prompt].length <= 300 ? prompt : null;
  }
  return null;
}

/** Mọi tên tệp ảnh được bài trỏ tới, không trùng, theo thứ tự xuất hiện. */
export function imageNamesOf(body: string): string[] {
  return [...new Set([...body.matchAll(IMAGE_LINK)].map((m) => m[1]!))];
}

class ImageError extends Error {
  constructor(
    readonly reason: "missing" | "too_big" | "empty" | "r2_failed",
    options?: ErrorOptions,
  ) {
    super(reason, options);
    this.name = "ImageError";
  }
}

/**
 * Đưa ảnh của một bài lên R2 theo khoá nội dung và trả thân bài đã thay chỗ giữ `anh-repo:<sha256>`.
 * Mỗi ảnh: HEAD trước, chưa có mới PUT.
 */
async function prepareImages(
  body: string,
  imageDir: string,
  images: RepoImageStore,
  counters: Pick<BaiVietSyncResult, "imagesUploaded" | "imagesPresent">,
): Promise<{ body: string; anh: BaiDoiAnh[] }> {
  const anh = new Map<string, BaiDoiAnh>();
  const shaOf = new Map<string, string>();
  for (const name of imageNamesOf(body)) {
    let bytes: Buffer;
    try {
      if ((await stat(join(imageDir, name))).size > IMAGE_MAX_BYTES) throw new ImageError("too_big");
      bytes = await readFile(join(imageDir, name));
    } catch (err) {
      throw err instanceof ImageError ? err : new ImageError("missing", { cause: err });
    }
    if (bytes.length === 0) throw new ImageError("empty");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const key = `${IMAGE_KEY_PREFIX}${sha256}.svg`;
    try {
      if (await images.exists(key)) {
        counters.imagesPresent += 1;
      } else {
        await images.put(key, bytes, IMAGE_MIME);
        counters.imagesUploaded += 1;
      }
    } catch (err) {
      throw new ImageError("r2_failed", { cause: err });
    }
    anh.set(sha256, { sha256, r2_key: key, mime: IMAGE_MIME, size_bytes: bytes.length });
    shaOf.set(name, sha256);
  }
  const replaced = body.replace(IMAGE_LINK, (_whole, name: string) => `](anh-repo:${shaOf.get(name)!})`);
  return { body: replaced, anh: [...anh.values()] };
}

function imageFailureText(err: unknown): string {
  if (err instanceof ImageError) {
    const cause = err.cause === undefined ? "" : ` cause=${errorCode(err.cause)}`;
    return `${err.reason}${cause}`;
  }
  return errorCode(err);
}

async function syncOne(
  db: BaiVietSyncDb,
  images: RepoImageStore,
  imageDir: string,
  article: RepoArticle,
  result: BaiVietSyncResult,
): Promise<void> {
  const file = article.repoPath;
  let prepared: { body: string; anh: BaiDoiAnh[] };
  try {
    prepared = await prepareImages(extractBaiBody(article.noiDung), imageDir, images, result);
  } catch (err) {
    result.errors.push(`repo_bai_sync image_failed file=${file} code=${imageFailureText(err)}`);
    return;
  }
  try {
    const outcome = await db.dongBoBaiDoi(file, article.title, prepared.body, prepared.anh, extractHoiBeThongPrompt(article.noiDung));
    if (outcome === "tao") result.created += 1;
    else if (outcome === "cap_nhat") result.updated += 1;
    else result.unchanged += 1;
  } catch (err) {
    result.errors.push(`repo_bai_sync sync_failed file=${file} code=${errorCode(err)}`);
  }
}

/**
 * Đồng bộ bài đội từ thư mục repo vào `lop_hoc.bai_viet` (`.ai/DC-thu-vien-pr2-viet-duyet.md` H16–H18), dùng đúng ảnh chụp
 * thư mục của bước kho; nơi gọi (`runKnowledgePhase`) chỉ gọi khi bước kho đã giữ được khoá advisory của đồng bộ repo. Hàm này
 * không tự lấy khoá: hàm SQL khoá từng dòng bài, slug unique chặn tạo trùng, ảnh ghi theo khoá nội dung nên PUT lặp vô hại. Mọi ghi DB đi qua `thu_vien_repo_dong_bo` và `thu_vien_repo_go_vang`. Lỗi một bài chỉ ghi
 * enum + tên tệp, không chặn bài khác. Không có ảnh chụp (thư mục hỏng) ⇒ không làm gì, kể cả không gỡ bài.
 */
export async function syncBaiVietFromRepo(
  db: BaiVietSyncDb,
  images: RepoImageStore,
  dir: string,
  snapshot: RepoDirSnapshot | null,
): Promise<BaiVietSyncResult> {
  const result: BaiVietSyncResult = {
    created: 0,
    updated: 0,
    unchanged: 0,
    removed: 0,
    imagesUploaded: 0,
    imagesPresent: 0,
    errors: [],
  };
  if (snapshot === null) return result;
  const imageDir = join(dir, "hinh");
  const articles = snapshot.articles.filter((article) => !article.repoPath.startsWith(NOT_ARTICLE_PREFIX));
  const present = [...snapshot.presentPaths].filter((name) => !name.startsWith(NOT_ARTICLE_PREFIX));
  for (const article of articles) await syncOne(db, images, imageDir, article, result);
  if (present.length === 0) return result;
  try {
    result.removed = (await db.goBaiDoiVang(present)).length;
  } catch (err) {
    result.errors.push(`repo_bai_sync remove_failed code=${errorCode(err)}`);
  }
  return result;
}
