import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { IngestionDb } from "./db.js";

/** Tên tệp bài trong thư mục `KHO_REPO_DIR` (khớp mẫu của `lop_hoc.kho_repo_them`). */
export const REPO_ARTICLE_PATTERN = /^[A-Z][0-9]+[A-Z]?-.*\.md$/;
const TITLE_MAX_CHARS = 200;

export type RepoSyncDb = Pick<
  IngestionDb,
  "withRepoSyncLock" | "findLiveRepoDocuments" | "addRepoDocument" | "retireRepoDocument"
>;

export interface RepoArticle {
  repoPath: string;
  title: string;
  noiDung: string;
  sha256: string;
}

export interface RepoSyncResult {
  /** Khoá advisory đang do tiến trình khác giữ: bước đồng bộ bị bỏ qua lượt này (không tính lỗi). */
  skipped: boolean;
  /** Bài chưa từng có dòng sống, vừa thêm. */
  added: number;
  /** Bài đã có dòng sống nhưng nội dung đổi, vừa thêm dòng ứng với nội dung mới (dòng sống kia chỉ xoá mềm sau khi dòng này nạp xong). */
  replaced: number;
  /** Bài bị bỏ khỏi thư mục, vừa xoá mềm. */
  removed: number;
  unchanged: number;
  /** Mỗi mục chỉ có enum cố định, tên tệp và mã lỗi Postgres — không bao giờ có nội dung bài. */
  errors: string[];
  /**
   * `repo_path` → sha256 của bản hiện tại trong thư mục (chỉ bài đọc được và có tiêu đề).
   * `null` khi không dùng được thư mục: không thêm, không xoá, không gỡ dòng nào.
   */
  current: ReadonlyMap<string, string> | null;
  /** Ảnh chụp thư mục mà lượt này dùng; bước đồng bộ bài đội dùng lại đúng ảnh chụp này. `null` khi không đọc được thư mục. */
  snapshot: RepoDirSnapshot | null;
}

export interface RepoRetireResult {
  retired: number;
  errors: string[];
}

function errorCode(err: unknown): string {
  const code = err instanceof Error ? (err as { code?: unknown }).code : undefined;
  if (typeof code === "string" && code !== "") return code;
  return err instanceof Error ? err.name : "non_error";
}

/** Dòng `# ` đầu tiên, cắt ở 200 ký tự; `null` khi không có hoặc rỗng. */
export function extractRepoTitle(noiDung: string): string | null {
  const heading = noiDung.split("\n").find((line) => line.startsWith("# "));
  if (heading === undefined) return null;
  const title = [...heading.slice(2).trim()].slice(0, TITLE_MAX_CHARS).join("");
  return title === "" ? null : title;
}

export interface RepoDirSnapshot {
  /** Mọi tên tệp khớp mẫu, kể cả bài lỗi: bài lỗi không bị coi là "đã bỏ khỏi thư mục". */
  presentPaths: Set<string>;
  articles: RepoArticle[];
}

/**
 * Đọc thư mục bài. `null` (kèm lỗi ghi vào `errors`) khi không đọc được thư mục hoặc không có bài nào khớp mẫu.
 * Bài lỗi riêng (không đọc được, không có tiêu đề) ghi lỗi và bị bỏ khỏi `articles`, nhưng vẫn nằm trong `presentPaths`.
 */
export async function readRepoDir(dir: string, errors: string[]): Promise<RepoDirSnapshot | null> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    errors.push(`repo_sync dir_unreadable code=${errorCode(err)}`);
    return null;
  }
  const matched = names.filter((name) => REPO_ARTICLE_PATTERN.test(name)).sort();
  if (matched.length === 0) {
    errors.push("repo_sync dir_empty");
    return null;
  }
  const articles: RepoArticle[] = [];
  for (const name of matched) {
    let noiDung: string;
    try {
      noiDung = await readFile(join(dir, name), "utf8");
    } catch (err) {
      errors.push(`repo_sync file_unreadable file=${name} code=${errorCode(err)}`);
      continue;
    }
    const title = extractRepoTitle(noiDung);
    if (title === null) {
      errors.push(`repo_sync no_heading file=${name}`);
      continue;
    }
    articles.push({
      repoPath: name,
      title,
      noiDung,
      sha256: createHash("sha256").update(noiDung, "utf8").digest("hex"),
    });
  }
  return { presentPaths: new Set(matched), articles };
}

/**
 * Đồng bộ thư mục bài với các dòng `nguon='repo'` còn sống (`.ai/DC-kho-tu-nap-tu-repo.md` D4):
 * thêm dòng cho bài mới hoặc bài đổi nội dung, xoá mềm bài bị bỏ khỏi thư mục. KHÔNG xoá mềm dòng sống khác của bài đổi
 * nội dung — việc đó chỉ làm sau khi dòng ứng với nội dung mới nạp xong (`retireSupersededRepoVersions`).
 *
 * Thư mục không đọc được, hoặc không có bài nào: ghi lỗi và không đổi gì trong DB (thiếu thư mục do build hỏng
 * không được hiểu là "xoá hết bài"). Chỉ một tiến trình đồng bộ một lúc (khoá advisory); không lấy được khoá ⇒ bỏ qua.
 */
export async function syncRepoKnowledge(db: RepoSyncDb, dir: string): Promise<RepoSyncResult> {
  const result: RepoSyncResult = { skipped: false, added: 0, replaced: 0, removed: 0, unchanged: 0, errors: [], current: null, snapshot: null };
  const snapshot = await readRepoDir(dir, result.errors);
  if (snapshot === null) return result;
  result.snapshot = snapshot;
  result.current = new Map(snapshot.articles.map((article) => [article.repoPath, article.sha256]));

  try {
    const locked = await db.withRepoSyncLock(async () => {
      const live = await db.findLiveRepoDocuments();
      const liveByPath = new Map<string, typeof live>();
      for (const row of live) {
        const rows = liveByPath.get(row.repoPath) ?? [];
        rows.push(row);
        liveByPath.set(row.repoPath, rows);
      }

      for (const article of snapshot.articles) {
        const rows = liveByPath.get(article.repoPath) ?? [];
        if (rows.some((row) => row.contentSha256 === article.sha256)) {
          result.unchanged += 1;
          continue;
        }
        try {
          await db.addRepoDocument(article.repoPath, article.title, article.noiDung);
          if (rows.length > 0) result.replaced += 1;
          else result.added += 1;
        } catch (err) {
          result.errors.push(`repo_sync add_failed file=${article.repoPath} code=${errorCode(err)}`);
        }
      }

      for (const [repoPath, rows] of liveByPath) {
        if (snapshot.presentPaths.has(repoPath)) continue;
        try {
          for (const row of rows) await db.retireRepoDocument(row.id);
          result.removed += 1;
        } catch (err) {
          result.errors.push(`repo_sync remove_failed file=${repoPath} code=${errorCode(err)}`);
        }
      }
    });
    if (!locked.locked) result.skipped = true;
  } catch (err) {
    result.errors.push(`repo_sync sync_failed code=${errorCode(err)}`);
  }
  return result;
}

/**
 * Sau vòng nạp: với mỗi bài, nếu dòng ứng với nội dung hiện tại trong thư mục đã `ingested` thì xoá mềm các dòng sống
 * khác của bài đó. Dòng ứng với nội dung hiện tại chưa `ingested` (đang `pending` hoặc `failed`) ⇒ giữ nguyên các dòng
 * sống khác để Bé Thông không thiếu bài; vòng nạp của lượt sau thử lại dòng đó.
 */
export async function retireSupersededRepoVersions(
  db: Pick<RepoSyncDb, "findLiveRepoDocuments" | "retireRepoDocument">,
  current: ReadonlyMap<string, string>,
): Promise<RepoRetireResult> {
  const result: RepoRetireResult = { retired: 0, errors: [] };
  let live;
  try {
    live = await db.findLiveRepoDocuments();
  } catch (err) {
    result.errors.push(`repo_sync retire_failed code=${errorCode(err)}`);
    return result;
  }
  for (const [repoPath, sha256] of current) {
    const rows = live.filter((row) => row.repoPath === repoPath);
    const ready = rows.find((row) => row.contentSha256 === sha256 && row.ingestStatus === "ingested");
    if (!ready) continue;
    for (const row of rows) {
      if (row.id === ready.id) continue;
      try {
        if (await db.retireRepoDocument(row.id)) result.retired += 1;
      } catch (err) {
        result.errors.push(`repo_sync retire_failed file=${repoPath} code=${errorCode(err)}`);
      }
    }
  }
  return result;
}
