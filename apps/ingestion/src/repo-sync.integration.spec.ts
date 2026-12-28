import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import type { QdrantClient } from "@qdrant/js-client-rest";
import { IngestionDb, REPO_SYNC_LOCK_NAME } from "./db.js";
import { GeminiEmbeddingError } from "./gemini-embedding.client.js";
import { QdrantWriter } from "./qdrant-writer.js";
import type { IngestKnowledgeDocumentDeps } from "./ingest-knowledge-document.js";
import { runKnowledgePhase, type KnowledgePhaseSummary } from "./knowledge-phase.js";
import { syncRepoKnowledge } from "./repo-sync.js";

// Chạy trên Postgres thật (DB test đã chạy `db/run-migrations.mjs`), kết nối ingestion bằng ĐÚNG role
// `hnca_ingestion_user` (SET ROLE qua tham số `options` của kết nối). Qdrant và embedding là bản giả.
// THROW (không skip) khi thiếu DATABASE_URL hoặc DATABASE_URL không rõ ràng là DB test.
const ADMIN_URL = process.env.DATABASE_URL;
if (!ADMIN_URL) {
  throw new Error("repo-sync.integration.spec.ts cần DATABASE_URL của DB test đã chạy migration (đến 076).");
}
const dbName = /\/([^/?]+)(\?.*)?$/.exec(ADMIN_URL)?.[1];
if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
  throw new Error(`repo-sync.integration.spec.ts: DATABASE_URL ("${dbName ?? "?"}") không rõ ràng là DB test — từ chối chạy.`);
}

const INGESTION_ROLE = "hnca_ingestion_user";
const GRANT_LOCK_KEY = 7_250_924_001; // cùng khoá với tests/invariants/lib/db-grant-lock.mjs
/** Spec bài đội giữ khoá này khi DB có bài đội; áp lại 076 chỉ sau khi lấy được nó, rồi nhả ngay. Luôn lấy TRƯỚC `GRANT_LOCK_KEY`. */
const BAI_DOI_LOCK_KEY = 7_250_924_002;
const MIGRATIONS = new URL("../../../db/migrations/", import.meta.url);
const TABLE = "lop_hoc.knowledge_documents";

function ingestionUrl(): string {
  const url = new URL(ADMIN_URL!);
  url.searchParams.set("options", `-c role=${INGESTION_ROLE}`);
  return url.toString();
}

function newDb(): IngestionDb {
  return new IngestionDb({ INGESTION_DATABASE_URL: ingestionUrl() });
}

interface RowSnapshot {
  id: string;
  nguon: string;
  repo_path: string | null;
  content_sha256: string | null;
  ingest_status: string;
  deleted: boolean;
}

const admin = new pg.Client({ connectionString: ADMIN_URL });
let uploadUserId: string;
let uploadDocId: string;
let workDir: string;

async function repoRows(): Promise<RowSnapshot[]> {
  const { rows } = await admin.query<RowSnapshot>(
    `SELECT id::text, nguon, repo_path, content_sha256, ingest_status, deleted_at IS NOT NULL AS deleted
       FROM ${TABLE} WHERE nguon = 'repo' ORDER BY id`,
  );
  return rows;
}

async function liveRepoRows(path?: string): Promise<RowSnapshot[]> {
  return (await repoRows()).filter((r) => !r.deleted && (path === undefined || r.repo_path === path));
}

async function uploadSnapshot(): Promise<string> {
  const { rows } = await admin.query(`SELECT * FROM ${TABLE} WHERE id = $1`, [uploadDocId]);
  return JSON.stringify(rows[0]);
}

function article(heading: string, body: string): string {
  return `# ${heading}\n\n${body}\n`;
}

async function writeFiles(dir: string, files: Record<string, string>): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content, "utf8");
}

function freshSummary(): KnowledgePhaseSummary {
  return {
    knowledgeDocumentsIngested: 0,
    knowledgeDocumentsFailed: 0,
    embeddingCallsSaved: 0,
    embeddingCallsMade: 0,
    repoAdded: 0,
    repoReplaced: 0,
    repoRemoved: 0,
    repoRetired: 0,
    repoSyncSkipped: 0,
    baiVietCreated: 0,
    baiVietUpdated: 0,
    baiVietRemoved: 0,
    baiVietImagesUploaded: 0,
    baiVietImagesPresent: 0,
    errors: [],
  };
}

/** Nội dung chứa chuỗi này thì embedding giả ném lỗi; `null` ⇒ không lỗi. */
let embedFailsFor: string | null = null;
let embedError: () => Error = () => new Error("embedding giả: lỗi");
let observeEmbedding: ((text: string) => Promise<void>) | undefined;
let r2Calls = 0;
const upsertedDocIds = new Set<number>();

function makeDeps(): IngestKnowledgeDocumentDeps {
  const client = {
    collectionExists: async () => ({ exists: true }),
    scroll: async () => ({ points: [] }),
    delete: async () => undefined,
    upsert: async (_collection: string, body: { points: Array<{ payload: Record<string, unknown> }> }) => {
      for (const p of body.points) upsertedDocIds.add(Number(p.payload.knowledge_document_id));
    },
  } as unknown as QdrantClient;
  return {
    r2: {
      downloadBuffer: async () => {
        r2Calls += 1;
        throw new Error("R2 không được gọi trong spec này");
      },
    },
    normalizer: {
      normalizeToPdf: async () => {
        throw new Error("tệp chữ không đi qua LibreOffice");
      },
    },
    embeddingClient: {
      embedDocument: async (text: string) => {
        if (observeEmbedding) await observeEmbedding(text);
        if (embedFailsFor !== null && text.includes(embedFailsFor)) throw embedError();
        return [0.1, 0.2, 0.3];
      },
    },
    qdrant: new QdrantWriter(client),
  };
}

async function runPhase(dir: string, db: IngestionDb): Promise<KnowledgePhaseSummary> {
  const summary = freshSummary();
  await runKnowledgePhase(db, makeDeps(), dir, summary);
  return summary;
}

describe("đồng bộ bài nguồn repo vào kho kiến thức (DB thật, role hnca_ingestion_user)", () => {
  let db: IngestionDb;
  let dir: string;
  let uploadBefore: string;

  before(async () => {
    await admin.connect();
    await admin.query("SELECT pg_advisory_lock($1)", [BAI_DOI_LOCK_KEY]);
    await admin.query("SELECT pg_advisory_lock($1)", [GRANT_LOCK_KEY]);
    try {
      await admin.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${INGESTION_ROLE}') THEN CREATE ROLE ${INGESTION_ROLE}; END IF;
      END $$`);
      // 075 đặt lại `chk_kd_nguon` chỉ có upload và repo; 076 mở lại nhánh bài viết nên phải áp sau 075.
      for (const file of ["031_knowledge_documents.sql", "075_knowledge_documents_nguon_repo.sql", "076_thu_vien_viet_bai.sql"]) {
        await admin.query(await readFile(new URL(file, MIGRATIONS), "utf8"));
      }
    } finally {
      await admin.query("SELECT pg_advisory_unlock($1)", [GRANT_LOCK_KEY]);
      await admin.query("SELECT pg_advisory_unlock($1)", [BAI_DOI_LOCK_KEY]);
    }

    const marker = `repo-sync-${Date.now()}`;
    const user = await admin.query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id::text",
      [`${marker}@example.test`, marker],
    );
    uploadUserId = user.rows[0]!.id;
    workDir = await mkdtemp(join(tmpdir(), "kho-repo-sync-"));
  });

  after(async () => {
    await admin.query(`DELETE FROM ${TABLE} WHERE nguon = 'repo' OR uploaded_by = $1`, [uploadUserId]);
    await admin.query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [uploadUserId]);
    await admin.end();
    await rm(workDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await admin.query(`DELETE FROM ${TABLE} WHERE nguon = 'repo' OR uploaded_by = $1`, [uploadUserId]);
    const upload = await admin.query<{ id: string }>(
      `INSERT INTO ${TABLE} (scope, title, storage_key, mime_type, file_size_bytes, uploaded_by, ingest_status, ingested_at)
       VALUES ('global', 'Bài tải tay', 'kd/repo-sync-spec.pdf', 'application/pdf', 1024, $1, 'ingested', now())
       RETURNING id::text`,
      [uploadUserId],
    );
    uploadDocId = upload.rows[0]!.id;
    uploadBefore = await uploadSnapshot();
    db = newDb();
    dir = await mkdtemp(join(workDir, "dir-"));
    observeEmbedding = undefined;
    embedFailsFor = null;
    embedError = () => new Error("embedding giả: lỗi");
    r2Calls = 0;
    upsertedDocIds.clear();
  });

  afterEach(async () => {
    await db.close();
    assert.equal(await uploadSnapshot(), uploadBefore, "dòng upload có sẵn không được đổi");
    assert.equal(r2Calls, 0, "bài nguồn repo không bao giờ đọc R2");
  });

  it("kết nối ingestion chạy bằng role hnca_ingestion_user và không INSERT/xoá mềm trực tiếp được", async () => {
    const pool = new pg.Pool({ connectionString: ingestionUrl() });
    try {
      const who = await pool.query<{ current_user: string }>("SELECT current_user");
      assert.equal(who.rows[0]!.current_user, INGESTION_ROLE);
      await assert.rejects(
        pool.query(
          `INSERT INTO ${TABLE} (scope, title, mime_type, file_size_bytes, nguon, repo_path, content_sha256, noi_dung)
           VALUES ('global', 'x', 'text/markdown', 1, 'repo', 'G1-x.md', repeat('a', 64), 'x')`,
        ),
        (err: { code?: string }) => err.code === "42501",
      );
      await assert.rejects(
        pool.query(`UPDATE ${TABLE} SET deleted_at = now() WHERE id = $1`, [uploadDocId]),
        (err: { code?: string }) => err.code === "42501",
      );
    } finally {
      await pool.end();
    }
  });

  it("3 bài ⇒ 3 dòng repo ingested; tệp không phải bài bị bỏ qua; chạy lại không đổi gì", async () => {
    await writeFiles(dir, {
      "A1-bai-mot.md": article("Bài một", "Nội dung bài một."),
      "B2-bai-hai.md": article("Bài hai", "Nội dung bài hai."),
      "C3A-bai-ba.md": article("Bài ba", "Nội dung bài ba."),
      "00-QUY-CHUAN.md": article("Quy chuẩn", "Không phải bài."),
      "_nhap.md": article("Nháp", "Không phải bài."),
      "xem-thu.html": "<html></html>",
    });

    const first = await runPhase(dir, db);

    assert.deepEqual(first.errors, []);
    assert.equal(first.repoAdded, 3);
    const rows = await liveRepoRows();
    assert.deepEqual(rows.map((r) => r.repo_path), ["A1-bai-mot.md", "B2-bai-hai.md", "C3A-bai-ba.md"]);
    assert.ok(rows.every((r) => r.ingest_status === "ingested"), "cả 3 phải đã nạp");
    assert.deepEqual([...upsertedDocIds].sort(), rows.map((r) => Number(r.id)).sort());
    const { rows: noiDung } = await admin.query<{ title: string; noi_dung: string }>(
      `SELECT title, noi_dung FROM ${TABLE} WHERE repo_path = 'B2-bai-hai.md'`,
    );
    assert.equal(noiDung[0]!.title, "Bài hai");
    assert.equal(noiDung[0]!.noi_dung, article("Bài hai", "Nội dung bài hai."));

    const second = await runPhase(dir, db);
    assert.equal(second.repoAdded + second.repoReplaced + second.repoRemoved + second.repoRetired, 0);
    assert.deepEqual((await repoRows()).map((r) => r.id), rows.map((r) => r.id), "không sinh dòng mới");
  });

  it("sửa 1 bài ⇒ bản mới, bản cũ còn sống suốt lúc bản mới nạp và chỉ xoá mềm sau khi bản mới ingested", async () => {
    await writeFiles(dir, {
      "A1-bai-mot.md": article("Bài một", "Bản đầu."),
      "B2-bai-hai.md": article("Bài hai", "Giữ nguyên."),
    });
    await runPhase(dir, db);
    const [oldA] = await liveRepoRows("A1-bai-mot.md");

    await writeFiles(dir, { "A1-bai-mot.md": article("Bài một", "Bản đã sửa.") });
    const oldLiveDuringIngest: boolean[] = [];
    observeEmbedding = async (text) => {
      if (!text.includes("Bản đã sửa")) return;
      const { rows } = await admin.query<{ deleted_at: Date | null }>(`SELECT deleted_at FROM ${TABLE} WHERE id = $1`, [oldA!.id]);
      oldLiveDuringIngest.push(rows[0]!.deleted_at === null);
    };
    const summary = await runPhase(dir, db);

    assert.deepEqual(summary.errors, []);
    assert.equal(summary.repoReplaced, 1);
    assert.equal(summary.repoRetired, 1);
    assert.deepEqual(oldLiveDuringIngest, [true], "bản cũ phải còn sống lúc bản mới đang nạp");
    const live = await liveRepoRows("A1-bai-mot.md");
    assert.equal(live.length, 1);
    assert.notEqual(live[0]!.id, oldA!.id);
    assert.equal(live[0]!.ingest_status, "ingested");
    const oldNow = (await repoRows()).find((r) => r.id === oldA!.id);
    assert.equal(oldNow!.deleted, true, "bản cũ phải được xoá mềm");
    assert.equal((await liveRepoRows("B2-bai-hai.md")).length, 1, "bài không đổi giữ nguyên");
  });

  it("bản mới nạp lỗi ⇒ bản cũ còn sống; lượt sau nạp được bản mới thì mới gỡ bản cũ", async () => {
    await writeFiles(dir, { "A1-bai-mot.md": article("Bài một", "Bản đầu.") });
    await runPhase(dir, db);
    const [oldA] = await liveRepoRows("A1-bai-mot.md");

    await writeFiles(dir, { "A1-bai-mot.md": article("Bài một", "Bản mới nạp hỏng.") });
    embedFailsFor = "Bản mới nạp hỏng";
    const failed = await runPhase(dir, db);

    assert.equal(failed.errors.length, 1);
    assert.equal(failed.repoRetired, 0, "bản mới chưa nạp được thì không gỡ bản cũ");
    assert.ok(!failed.errors.join("\n").includes("Bản mới nạp hỏng"), "log lỗi không được mang nội dung bài");
    const afterFail = await liveRepoRows("A1-bai-mot.md");
    assert.equal(afterFail.length, 2, "bản cũ và bản mới cùng sống");
    assert.equal(afterFail.find((r) => r.id === oldA!.id)!.ingest_status, "ingested");
    assert.equal(afterFail.find((r) => r.id !== oldA!.id)!.ingest_status, "failed");

    embedFailsFor = null;
    const retried = await runPhase(dir, db);
    assert.deepEqual(retried.errors, []);
    assert.equal(retried.repoRetired, 1);
    const live = await liveRepoRows("A1-bai-mot.md");
    assert.equal(live.length, 1);
    assert.equal(live[0]!.ingest_status, "ingested");
    assert.notEqual(live[0]!.id, oldA!.id);
  });

  it("bỏ 1 bài khỏi thư mục ⇒ dòng của nó bị xoá mềm, bài khác giữ nguyên", async () => {
    await writeFiles(dir, {
      "A1-bai-mot.md": article("Bài một", "Một."),
      "B2-bai-hai.md": article("Bài hai", "Hai."),
    });
    await runPhase(dir, db);

    await rm(join(dir, "A1-bai-mot.md"));
    const summary = await runPhase(dir, db);

    assert.deepEqual(summary.errors, []);
    assert.equal(summary.repoRemoved, 1);
    assert.deepEqual((await liveRepoRows()).map((r) => r.repo_path), ["B2-bai-hai.md"]);
  });

  it("thư mục rỗng (không có bài nào khớp mẫu) ⇒ lỗi lượt, không dòng nào đổi", async () => {
    await writeFiles(dir, { "A1-bai-mot.md": article("Bài một", "Một."), "B2-bai-hai.md": article("Bài hai", "Hai.") });
    await runPhase(dir, db);
    const before = JSON.stringify(await repoRows());

    const emptyDir = join(workDir, "rong");
    await writeFiles(emptyDir, { "00-QUY-CHUAN.md": article("Quy chuẩn", "Không phải bài."), "_nhap.md": "x" });
    const summary = await runPhase(emptyDir, db);

    assert.deepEqual(summary.errors, ["repo_sync dir_empty"]);
    assert.equal(summary.repoRemoved, 0);
    assert.equal(JSON.stringify(await repoRows()), before, "không dòng repo nào được đổi");
  });

  it("thư mục không tồn tại ⇒ lỗi lượt, không dòng nào đổi", async () => {
    await writeFiles(dir, { "A1-bai-mot.md": article("Bài một", "Một.") });
    await runPhase(dir, db);
    const before = JSON.stringify(await repoRows());

    const summary = await runPhase(join(workDir, "khong-co-thu-muc-nay"), db);

    assert.equal(summary.errors.length, 1);
    assert.match(summary.errors[0]!, /^repo_sync dir_unreadable code=ENOENT$/);
    assert.equal(JSON.stringify(await repoRows()), before);
  });

  it("bài không có dòng '# ' ⇒ lỗi riêng bài đó, bản đang sống của nó không bị xoá, bài khác vẫn đồng bộ", async () => {
    await writeFiles(dir, { "A1-bai-mot.md": article("Bài một", "Một."), "B2-bai-hai.md": article("Bài hai", "Hai.") });
    await runPhase(dir, db);

    await writeFiles(dir, {
      "A1-bai-mot.md": "Không có tiêu đề cấp một.\n",
      "B2-bai-hai.md": article("Bài hai", "Hai đã sửa."),
    });
    const summary = await runPhase(dir, db);

    assert.deepEqual(summary.errors, ["repo_sync no_heading file=A1-bai-mot.md"]);
    assert.equal((await liveRepoRows("A1-bai-mot.md")).length, 1, "bản đang sống của bài lỗi phải còn nguyên");
    const b = await liveRepoRows("B2-bai-hai.md");
    assert.equal(b.length, 1);
    assert.equal(summary.repoReplaced, 1);
  });

  it("bài nguồn repo nạp lỗi ⇒ log có tên lỗi, mã, mã HTTP và lỗi gốc, không có thông điệp", async () => {
    await writeFiles(dir, { "A1-bai-mot.md": article("Bài một", "Nội dung bí mật.") });
    embedFailsFor = "Nội dung bí mật";
    embedError = () => {
      const cause = Object.assign(new Error("gốc: Nội dung bí mật"), { code: "ECONNRESET" });
      const err = new GeminiEmbeddingError("Gemini: Nội dung bí mật", "http_429", { cause });
      return Object.assign(err, { status: 429 });
    };
    const summary = await runPhase(dir, db);

    assert.equal(summary.errors.length, 1);
    assert.match(
      summary.errors[0]!,
      /^knowledge_document id=\d+: GeminiEmbeddingError code=http_429 status=429 cause=\(Error code=ECONNRESET\)$/,
    );
  });

  it("khoá đồng bộ đang do kết nối khác giữ ⇒ bỏ qua đồng bộ, không dòng nào đổi, không tính lỗi", async () => {
    await writeFiles(dir, { "A1-bai-mot.md": article("Bài một", "Một.") });
    const holder = new pg.Client({ connectionString: ADMIN_URL });
    await holder.connect();
    try {
      await holder.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [REPO_SYNC_LOCK_NAME]);
      const summary = await runPhase(dir, db);
      assert.equal(summary.repoSyncSkipped, 1);
      assert.deepEqual(summary.errors, []);
      assert.deepEqual(await repoRows(), []);
    } finally {
      await holder.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [REPO_SYNC_LOCK_NAME]);
      await holder.end();
    }
  });

  it("dòng repo đã ingested đặt lại pending ⇒ lượt sau xoá chunk cũ và nạp lại bằng bộ cắt markdown (section_title là tên mục)", async () => {
    type Point = { id: string; payload: Record<string, unknown> };
    const store: Point[] = [];
    const docIdOf = (filter: { must?: Array<{ key: string; match: { value: unknown } }> }) =>
      Number(filter.must?.find((c) => c.key === "knowledge_document_id")?.match.value);
    const client = {
      collectionExists: async () => ({ exists: true }),
      scroll: async (_c: string, body: { filter: { must?: Array<{ key: string; match: { value: unknown } }> } }) => ({
        points: store
          .filter((p) => p.payload.knowledge_document_id === docIdOf(body.filter))
          .map((p) => ({ id: p.id, payload: p.payload, vector: [0.1, 0.2, 0.3] })),
      }),
      delete: async (_c: string, body: { filter: { must?: Array<{ key: string; match: { value: unknown } }> } }) => {
        const id = docIdOf(body.filter);
        for (let i = store.length - 1; i >= 0; i -= 1) if (store[i]!.payload.knowledge_document_id === id) store.splice(i, 1);
      },
      upsert: async (_c: string, body: { points: Point[] }) => {
        store.push(...body.points);
      },
    } as unknown as QdrantClient;
    const deps: IngestKnowledgeDocumentDeps = { ...makeDeps(), qdrant: new QdrantWriter(client) };
    const words = (label: string) => Array.from({ length: 90 }, (_, i) => `${label}${i}`).join(" ");
    const body = `# Bài mục\n\nMở đầu.\n\n## Mục Alpha\n\n${words("alpha")}\n\n## Mục Beta\n\n${words("beta")}\n`;
    await writeFiles(dir, { "A1-bai-muc.md": body });

    await runKnowledgePhase(db, deps, dir, freshSummary());
    const [row] = await liveRepoRows("A1-bai-muc.md");
    assert.equal(row!.ingest_status, "ingested");
    const docId = Number(row!.id);
    const sectionsOf = () => store.filter((p) => p.payload.knowledge_document_id === docId).map((p) => p.payload.section_title);

    // Trạng thái của bài đã nạp bằng bộ cắt cũ: mọi đoạn mang tên bài làm section_title, nội dung khác bộ cắt mới.
    store.length = 0;
    store.push({
      id: "old-1",
      payload: {
        knowledge_document_id: docId,
        source: "knowledge_document",
        section_title: "Bài mục",
        content_chunk: "đoạn cũ cắt theo trang",
        content_hash: "hash-cu",
      },
    });
    await admin.query(`UPDATE ${TABLE} SET ingest_status = 'pending', ingested_at = NULL WHERE id = $1`, [row!.id]);

    const summary = freshSummary();
    await runKnowledgePhase(db, deps, dir, summary);

    assert.deepEqual(summary.errors, []);
    assert.equal(summary.knowledgeDocumentsIngested, 1);
    assert.equal((await liveRepoRows("A1-bai-muc.md"))[0]!.ingest_status, "ingested");
    assert.ok(!store.some((p) => p.id === "old-1"), "chunk cũ phải bị xoá");
    assert.deepEqual(sectionsOf().sort(), ["Bài mục", "Mục Alpha", "Mục Beta"], "mỗi mục `##` một đoạn, section_title là tên mục");
  });

  it("hai lượt đồng bộ chạy song song ⇒ mỗi bài đúng một dòng sống", async () => {
    const files: Record<string, string> = {};
    for (let i = 1; i <= 12; i += 1) files[`D${i}-bai-${i}.md`] = article(`Bài ${i}`, `Nội dung bài ${i}.`);
    await writeFiles(dir, files);
    const dbB = newDb();
    try {
      const [a, b] = await Promise.all([syncRepoKnowledge(db, dir), syncRepoKnowledge(dbB, dir)]);

      const live = await liveRepoRows();
      assert.equal(live.length, 12, "đúng 12 dòng sống, không bài nào bị thêm hai lần");
      assert.equal(new Set(live.map((r) => r.repo_path)).size, 12, "mỗi repo_path đúng một dòng sống");
      assert.deepEqual([...a.errors, ...b.errors], []);
      assert.equal(a.added + b.added, 12, "khoá advisory: bên vào sau thấy bài đã có, không đếm là thêm");
    } finally {
      await dbB.close();
    }
  });
});
