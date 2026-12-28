// Job chép bản ghi Zoom — DB thật (nhận việc, ghi kết quả, báo staff), `ZoomClient` THẬT với `fetch` giả (kiểm URL, token,
// luồng tải) và `S3Client` THẬT với `send` giả (kiểm multipart của @aws-sdk/lib-storage đếm phần). Job chạy bằng
// role `hnca_worker_user` khi có `TEST_HNCA_WORKER_USER_URL` để quyền ghi trong test là quyền thật của production.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import "dotenv/config";
import { S3Client } from "@aws-sdk/client-s3";
import { ZoomClient } from "@hnca/zoom-client";
import { Pool } from "pg";
import type { Logger } from "pino";
import { ZOOM_RECORDING_COPY_JOB } from "../../config/constants.js";
import { startZoomRecordingCopyCron } from "./zoom-recording-copy.cron.js";
import { claimNextFile, recordingObjectKey } from "./zoom-recording-copy.repository.js";
import { alertOverdueFiles, copyDueRecordingFiles, uuidFromString, type ZoomRecordingCopyDeps } from "./zoom-recording-copy.service.js";
import { createRecordingObjectStore } from "./zoom-recording-copy.store.js";

const connectionString = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*(?:\?|$)/i.test(connectionString)) throw new Error("zoom-recording-copy integration requires DATABASE_URL for a test database");
const pool = new Pool({ connectionString });
const jobPool = new Pool({ connectionString: process.env.TEST_HNCA_WORKER_USER_URL ?? connectionString });
const racePool = new Pool({ connectionString: process.env.TEST_HNCA_WORKER_USER_URL ?? connectionString });

const MB = 1024 * 1024;
const DL_TOKEN = "DL-TOKEN-SECRET-VALUE";
const marker = `zc_${randomUUID().slice(0, 8)}`;
let seq = 0;
const nextId = (label: string): string => `${marker}-${label}-${++seq}`;

interface LogSink {
  entries: string[];
}
function sinkLogger(sink: LogSink): Logger {
  const push = (...args: unknown[]): void => void sink.entries.push(JSON.stringify(args));
  return { info: push, warn: push, error: push, debug: () => undefined } as unknown as Logger;
}

// ---------------------------------------------------------------------------
// Zoom giả: danh sách bản ghi + tải file theo luồng sinh dần
// ---------------------------------------------------------------------------

interface FakeFile {
  id: string;
  type: string;
  size: number;
  recordingType?: string;
  start?: string;
  /** Tải file chậm mỗi khối (ms) để hai worker chồng nhau. */
  delayMs?: number;
  /** `Content-Length` khai khác `size` (ca Zoom khai sai). */
  declaredLength?: number;
}

interface FakeZoom {
  meetings: Map<string, FakeFile[] | number>;
  listCalls: string[];
  listPaths: string[];
  downloads: Map<string, number>;
  produced: Map<string, number>;
  tokenCalls: number;
  fetchFn: typeof fetch;
}

function fakeZoom(): FakeZoom {
  const zoom: FakeZoom = { meetings: new Map(), listCalls: [], listPaths: [], downloads: new Map(), produced: new Map(), tokenCalls: 0, fetchFn: undefined as never };
  const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  zoom.fetchFn = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "zoom.us") {
      zoom.tokenCalls += 1;
      return json(200, { access_token: "s2s-token", expires_in: 3600 });
    }
    const list = /^\/v2\/meetings\/(.+)\/recordings$/.exec(url.pathname);
    if (url.hostname === "api.zoom.us" && list) {
      zoom.listPaths.push(list[1]!);
      // Zoom giải mã MỘT lần để định tuyến: còn dấu / thì không tới được tài nguyên; sau đó giải mã tiếp ra uuid thật.
      const once = decodeURIComponent(list[1]!);
      if (once.includes("/")) return json(404, { code: 3301 });
      const uuid = decodeURIComponent(once);
      zoom.listCalls.push(uuid);
      const meeting = zoom.meetings.get(uuid);
      if (meeting === undefined) return json(404, { code: 3301 });
      if (typeof meeting === "number") return json(meeting, { code: meeting });
      return json(200, {
        download_access_token: DL_TOKEN,
        recording_files: meeting.map((file) => ({
          id: file.id,
          file_type: file.type,
          file_size: file.size,
          recording_type: file.recordingType,
          recording_start: file.start,
          download_url: `https://us06web.zoom.us/rec/download/${file.id}`,
        })),
      });
    }
    const download = /^\/rec\/download\/(.+)$/.exec(url.pathname);
    if (url.hostname === "us06web.zoom.us" && download) {
      if (url.searchParams.get("access_token") !== DL_TOKEN) return new Response("no", { status: 401 });
      const fileId = download[1]!;
      const file = [...zoom.meetings.values()].flatMap((m) => (typeof m === "number" ? [] : m)).find((f) => f.id === fileId);
      if (!file) return new Response("gone", { status: 404 });
      zoom.downloads.set(fileId, (zoom.downloads.get(fileId) ?? 0) + 1);
      let produced = 0;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (file.delayMs) await new Promise((resolve) => setTimeout(resolve, file.delayMs));
          if (produced >= file.size) return controller.close();
          const chunk = Math.min(MB, file.size - produced);
          produced += chunk;
          zoom.produced.set(fileId, produced);
          controller.enqueue(Buffer.alloc(chunk, 1));
        },
      });
      const response = new Response(body, { status: 200, headers: { "content-length": String(file.declaredLength ?? file.size) } });
      // Sao chép cả file vào RAM là điều job cấm: mọi đường đọc trọn body đều ném.
      for (const method of ["arrayBuffer", "blob", "text", "json", "formData"] as const) {
        Object.defineProperty(response, method, {
          value: () => {
            throw new Error(`tải trọn file bằng ${method}()`);
          },
        });
      }
      return response;
    }
    return new Response("unexpected", { status: 500 });
  };
  return zoom;
}

// ---------------------------------------------------------------------------
// R2 giả: S3Client thật, `send` giả — lib-storage thật chạy phía trên
// ---------------------------------------------------------------------------

interface FakeR2 {
  client: S3Client;
  objects: Map<string, number>;
  contentTypes: Map<string, string>;
  heads: number;
  writes: number;
  uploadParts: number[];
  creates: number;
  puts: number;
  /** Số byte HEAD báo thiếu so với thật (ca object ghi dở). */
  headShortBy: number;
}

function fakeR2(): FakeR2 {
  const state: FakeR2 = {
    client: new S3Client({ region: "auto", endpoint: "https://r2.invalid", credentials: { accessKeyId: "a", secretAccessKey: "b" } }),
    objects: new Map(),
    contentTypes: new Map(),
    heads: 0,
    writes: 0,
    uploadParts: [],
    creates: 0,
    puts: 0,
    headShortBy: 0,
  };
  const pendingParts = new Map<string, { size: number; contentType: string }>();
  const sizeOf = (body: unknown): number => (body instanceof Uint8Array ? body.byteLength : Buffer.byteLength(String(body)));
  state.client.send = (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
    const input = command.input;
    switch (command.constructor.name) {
      case "HeadObjectCommand": {
        state.heads += 1;
        const size = state.objects.get(String(input.Key));
        if (size === undefined) throw Object.assign(new Error("NotFound"), { name: "NotFound", $metadata: { httpStatusCode: 404 } });
        return { ContentLength: size - state.headShortBy };
      }
      case "PutObjectCommand": {
        state.writes += 1;
        state.puts += 1;
        state.objects.set(String(input.Key), sizeOf(input.Body));
        state.contentTypes.set(String(input.Key), String(input.ContentType));
        return { ETag: '"put"' };
      }
      case "CreateMultipartUploadCommand": {
        state.writes += 1;
        state.creates += 1;
        pendingParts.set(String(input.Key), { size: 0, contentType: String(input.ContentType) });
        return { UploadId: `upload-${state.creates}` };
      }
      case "UploadPartCommand": {
        state.writes += 1;
        const bytes = sizeOf(input.Body);
        state.uploadParts.push(bytes);
        pendingParts.get(String(input.Key))!.size += bytes;
        return { ETag: `"part-${input.PartNumber}"` };
      }
      case "CompleteMultipartUploadCommand": {
        state.writes += 1;
        const pending = pendingParts.get(String(input.Key))!;
        state.objects.set(String(input.Key), pending.size);
        state.contentTypes.set(String(input.Key), pending.contentType);
        return { ETag: '"complete"', Location: "https://r2.invalid/x", Key: input.Key, Bucket: input.Bucket };
      }
      case "AbortMultipartUploadCommand":
        pendingParts.delete(String(input.Key));
        return {};
      default:
        throw new Error(`lệnh R2 không mong đợi: ${command.constructor.name}`);
    }
  }) as never;
  return state;
}

// ---------------------------------------------------------------------------
// Dữ liệu DB
// ---------------------------------------------------------------------------

interface Fixture {
  courseId: string;
  versionId: string;
  cohortId: string;
  adminId: string;
  plainUserId: string;
  sessionIds: string[];
}
let fx: Fixture;
const videoIds: string[] = [];

async function newSession(): Promise<string> {
  const order = fx.sessionIds.length + 1;
  const lesson = await pool.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [fx.versionId, order, `Buổi ${order}`]);
  const session = await pool.query<{ id: string }>(
    "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid) VALUES ($1, $2, '2035-10-08T12:00:00Z', 120, $3) RETURNING id",
    [fx.cohortId, lesson.rows[0]!.id, `${nextId("s")}@test.invalid`],
  );
  fx.sessionIds.push(session.rows[0]!.id);
  return session.rows[0]!.id;
}

interface FileSeed {
  sessionId: string;
  uuid: string;
  fileId: string;
  type?: string;
  status?: string;
  fileSize?: number | null;
  nextAttemptSql?: string;
  updatedAgoSql?: string;
  firstFailedAgoSql?: string;
  attempts?: number;
  errorCode?: string;
  staffAlerted?: boolean;
}

async function insertFile(seed: FileSeed): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.zoom_recording_files
       (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, file_size, attempts, last_error_code,
        next_attempt_at, first_failed_at, updated_at, staff_alerted_at, r2_key, copied_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8,
             ${seed.nextAttemptSql ?? "NULL"}, ${seed.firstFailedAgoSql ?? "NULL"}, ${seed.updatedAgoSql ?? "now()"},
             ${seed.staffAlerted ? "now()" : "NULL"},
             CASE WHEN $5 = 'copied' THEN 'zoom-recordings/x/y/z/' || $3 ELSE NULL END,
             CASE WHEN $5 = 'copied' THEN now() ELSE NULL END)
     RETURNING id::text`,
    [seed.sessionId, seed.uuid, seed.fileId, seed.type ?? "MP4", seed.status ?? "pending", seed.fileSize ?? null, seed.attempts ?? 0, seed.errorCode ?? null],
  );
  return rows[0]!.id;
}

interface FileRow {
  status: string;
  r2_key: string | null;
  attempts: number;
  last_error_code: string | null;
  first_failed_at: Date | null;
  next_attempt_at: Date | null;
  file_size: string | null;
  recording_type: string | null;
  recording_start: Date | null;
  staff_alerted_at: Date | null;
  copied_at: Date | null;
}
async function fileRow(id: string): Promise<FileRow> {
  return (
    await pool.query<FileRow>(
      `SELECT status, r2_key, attempts, last_error_code, first_failed_at, next_attempt_at, file_size::text, recording_type,
              recording_start, staff_alerted_at, copied_at FROM lop_hoc.zoom_recording_files WHERE id = $1`,
      [id],
    )
  ).rows[0]!;
}
async function sessionRecordingKey(sessionId: string): Promise<string | null> {
  return (await pool.query<{ recording_r2_key: string | null }>("SELECT recording_r2_key FROM lop_hoc.cohort_sessions WHERE id = $1", [sessionId])).rows[0]!.recording_r2_key;
}

before(async () => {
  const course = await pool.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Zoom copy') RETURNING id", [`${marker}-course`]);
  const version = await pool.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $2) RETURNING id", [course.rows[0]!.id, `${marker}-v1`]);
  const cohort = await pool.query<{ id: string }>("INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, zoom_auto) VALUES ($1, $2, $3, 'Lớp chép bản ghi', '2035-10-01', TRUE) RETURNING id", [course.rows[0]!.id, version.rows[0]!.id, `${marker}-C`]);
  const admin = await pool.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Admin học vụ') RETURNING id", [`${marker}.admin@example.invalid`]);
  const plain = await pool.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Học viên') RETURNING id", [`${marker}.hv@example.invalid`]);
  await pool.query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, 'academic_admin'), ($2, 'student')", [admin.rows[0]!.id, plain.rows[0]!.id]);
  fx = { courseId: course.rows[0]!.id, versionId: version.rows[0]!.id, cohortId: cohort.rows[0]!.id, adminId: admin.rows[0]!.id, plainUserId: plain.rows[0]!.id, sessionIds: [] };

  const foreign = await pool.query<{ n: string }>(
    `SELECT ((SELECT count(*) FROM lop_hoc.zoom_recording_files
               WHERE status IN ('pending', 'copying') OR (status = 'failed' AND next_attempt_at <= now()))
           + (SELECT count(*) FROM lop_hoc.zoom_recording_rieng
               WHERE status IN ('pending', 'copying') OR (status = 'failed' AND next_attempt_at <= now())))::text AS n`,
  );
  assert.equal(foreign.rows[0]!.n, "0", "DB test còn dòng chép đang chờ của test khác — job sẽ nhận nhầm; dọn trước khi chạy");
});

after(async () => {
  await pool.query("DELETE FROM he_thong.notifications WHERE user_id = ANY($1::bigint[])", [[fx.adminId, fx.plainUserId]]);
  await pool.query("DELETE FROM lop_hoc.zoom_recording_files WHERE cohort_session_id = ANY($1::bigint[]) OR bai_viet_id = ANY($2::bigint[])", [fx.sessionIds, videoIds]);
  // Nhịp cron chạy cả bước quét lại danh sách Zoom, có thể đã xếp file riêng cho lượt họp của test này.
  await pool.query("DELETE FROM lop_hoc.zoom_recording_rieng WHERE cohort_session_id = ANY($1::bigint[]) OR bai_viet_id = ANY($2::bigint[])", [fx.sessionIds, videoIds]);
  await pool.query("DELETE FROM lop_hoc.bai_viet_video WHERE bai_viet_id = ANY($1::bigint[])", [videoIds]);
  await pool.query("DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [videoIds]);
  await pool.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [fx.sessionIds]);
  await pool.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [[fx.adminId, fx.plainUserId]]);
  await pool.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [fx.cohortId]);
  await pool.query("DELETE FROM lop_hoc.lessons WHERE curriculum_version_id = $1", [fx.versionId]);
  await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [fx.versionId]);
  await pool.query("DELETE FROM lop_hoc.courses WHERE id = $1", [fx.courseId]);
  await pool.end();
  await jobPool.end();
  await racePool.end();
});

interface Harness {
  zoom: FakeZoom;
  r2: FakeR2;
  logs: LogSink;
  deps: ZoomRecordingCopyDeps;
}

function harness(overrides: Partial<ZoomRecordingCopyDeps> = {}, runPool: Pool = jobPool): Harness {
  const zoom = fakeZoom();
  const r2 = fakeR2();
  const logs: LogSink = { entries: [] };
  const client = new ZoomClient({ accountId: "acc", clientId: "cid", clientSecret: "secret", fetchFn: zoom.fetchFn });
  const deps: ZoomRecordingCopyDeps = {
    pool: runPool,
    zoom: client,
    store: createRecordingObjectStore(r2.client, "bucket", { partSizeBytes: ZOOM_RECORDING_COPY_JOB.partSizeBytes, queueSize: ZOOM_RECORDING_COPY_JOB.queueSize }),
    logger: sinkLogger(logs),
    retry: ZOOM_RECORDING_COPY_JOB.retry,
    reclaimAfterMs: ZOOM_RECORDING_COPY_JOB.reclaimAfterMs,
    copyTimeoutMs: ZOOM_RECORDING_COPY_JOB.copyTimeoutMs,
    maxFilesPerTick: 10,
    ...overrides,
  };
  return { zoom, r2, logs, deps };
}

const keyFor = (sessionId: string, uuid: string, fileId: string, type = "MP4"): string => {
  const key = recordingObjectKey({ cohortId: fx.cohortId, cohortSessionId: sessionId, baiVietId: null, meetingUuid: uuid, zoomFileId: fileId, fileType: type });
  assert.ok(key);
  return key;
};

// ---------------------------------------------------------------------------
// Chép thật
// ---------------------------------------------------------------------------

test("MP4 ~40 MB: luồng đẩy multipart ≥ 3 phần mỗi phần ≤ 16 MB, HEAD khớp, ghi copied + khoá R2 cố định + recording_r2_key; không đọc trọn file", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const fileId = nextId("mp4");
  const size = 40 * MB + 123;
  const id = await insertFile({ sessionId, uuid, fileId });
  const h = harness();
  h.zoom.meetings.set(uuid, [{ id: fileId, type: "MP4", size, recordingType: "shared_screen_with_speaker_view", start: "2035-10-08T12:01:02Z" }]);

  const summary = await copyDueRecordingFiles(h.deps);

  assert.deepEqual([summary.copied, summary.alreadyOnR2, summary.failed], [1, 0, 0]);
  assert.ok(h.r2.uploadParts.length >= 3, `chỉ ${h.r2.uploadParts.length} phần`);
  assert.ok(h.r2.uploadParts.every((bytes) => bytes <= 16 * MB), "phần vượt 16 MB");
  assert.equal(h.r2.uploadParts.reduce((a, b) => a + b, 0), size);
  assert.equal(h.r2.puts, 0);
  const key = keyFor(sessionId, uuid, fileId);
  assert.match(key, new RegExp(`^zoom-recordings/${fx.cohortId}/${sessionId}/[0-9a-f]{16}/${fileId}\\.mp4$`));
  assert.equal(h.r2.objects.get(key), size);
  assert.equal(h.r2.contentTypes.get(key), "video/mp4");
  const row = await fileRow(id);
  assert.deepEqual([row.status, row.r2_key, row.attempts, row.last_error_code, row.first_failed_at, row.next_attempt_at], ["copied", key, 0, null, null, null]);
  assert.equal(row.file_size, String(size));
  assert.equal(row.recording_type, "shared_screen_with_speaker_view");
  assert.equal(row.recording_start?.toISOString(), "2035-10-08T12:01:02.000Z");
  assert.ok(row.copied_at);
  assert.equal(await sessionRecordingKey(sessionId), key);
  assert.equal(h.zoom.downloads.get(fileId), 1);
});

test("khoá R2: M4A, TRANSCRIPT và CC đi cùng khuôn với đuôi .m4a/.vtt và Content-Type riêng; M4A không đổi recording_r2_key", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const ids = { m4a: nextId("m4a"), vtt: nextId("vtt"), cc: nextId("cc") };
  await insertFile({ sessionId, uuid, fileId: ids.m4a, type: "M4A" });
  await insertFile({ sessionId, uuid, fileId: ids.vtt, type: "TRANSCRIPT" });
  await insertFile({ sessionId, uuid, fileId: ids.cc, type: "CC" });
  const h = harness();
  h.zoom.meetings.set(uuid, [
    { id: ids.m4a, type: "M4A", size: 3 * MB, recordingType: "audio_only" },
    { id: ids.vtt, type: "TRANSCRIPT", size: 2048, recordingType: "audio_transcript" },
    { id: ids.cc, type: "CC", size: 1024, recordingType: "closed_caption" },
  ]);

  await copyDueRecordingFiles(h.deps);

  const m4a = keyFor(sessionId, uuid, ids.m4a, "M4A");
  const vtt = keyFor(sessionId, uuid, ids.vtt, "TRANSCRIPT");
  const cc = keyFor(sessionId, uuid, ids.cc, "CC");
  assert.ok(m4a.endsWith(".m4a") && vtt.endsWith(".vtt") && cc.endsWith(".vtt"));
  assert.equal(h.r2.contentTypes.get(m4a), "audio/mp4");
  assert.equal(h.r2.contentTypes.get(vtt), "text/vtt");
  assert.equal(h.r2.contentTypes.get(cc), "text/vtt");
  assert.equal(await sessionRecordingKey(sessionId), null, "chỉ MP4 mới đặt recording_r2_key");
});

test("uuid bắt đầu bằng / và chứa // ⇒ URL gọi Zoom mã hoá HAI lần (Zoom giả trả 404 nếu mã hoá một lần)", async () => {
  const sessionId = await newSession();
  const uuid = `/${nextId("a")}==//${nextId("b")}`;
  const fileId = nextId("mp4");
  const id = await insertFile({ sessionId, uuid, fileId });
  const h = harness();
  h.zoom.meetings.set(uuid, [{ id: fileId, type: "MP4", size: 2 * MB, recordingType: "speaker_view" }]);

  await copyDueRecordingFiles(h.deps);

  assert.equal((await fileRow(id)).status, "copied");
  assert.equal(h.zoom.listPaths.length, 1);
  assert.ok(h.zoom.listPaths[0]!.startsWith("%252F"), `chuỗi URL Zoom nhận: ${h.zoom.listPaths[0]}`);
  assert.ok(h.zoom.listPaths[0]!.includes("%252F%252F"), "dấu // cũng phải được mã hoá hai lần");
  assert.ok(!/[^%]\/[^%]/.test(h.zoom.listPaths[0]!), "không còn dấu / trần trong đoạn uuid");
});

// ---------------------------------------------------------------------------
// Idempotent (nghiệm thu 11)
// ---------------------------------------------------------------------------

test("chạy job lần hai trên file đã copied ⇒ 0 lời gọi Zoom, 0 lời gọi R2 (kể cả HEAD)", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const fileId = nextId("mp4");
  await insertFile({ sessionId, uuid, fileId });
  const first = harness();
  first.zoom.meetings.set(uuid, [{ id: fileId, type: "MP4", size: 5 * MB, recordingType: "speaker_view" }]);
  await copyDueRecordingFiles(first.deps);
  assert.equal(first.zoom.downloads.get(fileId), 1);

  const second = harness();
  second.zoom.meetings.set(uuid, [{ id: fileId, type: "MP4", size: 5 * MB, recordingType: "speaker_view" }]);
  const summary = await copyDueRecordingFiles(second.deps);

  assert.deepEqual([summary.copied, summary.alreadyOnR2, summary.failed], [0, 0, 0]);
  assert.deepEqual([second.zoom.tokenCalls, second.zoom.listCalls.length, second.zoom.downloads.size], [0, 0, 0]);
  assert.deepEqual([second.r2.heads, second.r2.writes], [0, 0]);
});

test("đã có trên R2 đúng kích thước mà DB chưa ghi (chết sau khi đẩy): không tải lại, không ghi R2, không gọi Zoom, đánh copied", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const fileId = nextId("mp4");
  const id = await insertFile({ sessionId, uuid, fileId, status: "copying", fileSize: 7 * MB, updatedAgoSql: "now() - interval '4 hours'" });
  const h = harness();
  h.r2.objects.set(keyFor(sessionId, uuid, fileId), 7 * MB);

  const summary = await copyDueRecordingFiles(h.deps);

  assert.deepEqual([summary.copied, summary.alreadyOnR2, summary.failed], [0, 1, 0]);
  assert.equal(h.zoom.tokenCalls + h.zoom.listCalls.length + h.zoom.downloads.size, 0);
  assert.equal(h.r2.writes, 0);
  const row = await fileRow(id);
  assert.equal(row.status, "copied");
  assert.equal(row.r2_key, keyFor(sessionId, uuid, fileId));
  assert.equal(await sessionRecordingKey(sessionId), keyFor(sessionId, uuid, fileId));
});

test("đã có trên R2 đúng kích thước nhưng DB chưa biết kích thước: hỏi Zoom danh sách (1 lần) rồi KHÔNG tải, KHÔNG ghi R2", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const fileId = nextId("mp4");
  const id = await insertFile({ sessionId, uuid, fileId });
  const h = harness();
  h.zoom.meetings.set(uuid, [{ id: fileId, type: "MP4", size: 4 * MB, recordingType: "speaker_view" }]);
  h.r2.objects.set(keyFor(sessionId, uuid, fileId), 4 * MB);

  const summary = await copyDueRecordingFiles(h.deps);

  assert.deepEqual([summary.copied, summary.alreadyOnR2], [0, 1]);
  assert.equal(h.zoom.listCalls.length, 1);
  assert.equal(h.zoom.downloads.size, 0);
  assert.equal(h.r2.writes, 0);
  assert.equal((await fileRow(id)).status, "copied");
});

test("object cũ trên R2 sai kích thước ⇒ tải lại và ghi đè (không coi là đã chép)", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const fileId = nextId("mp4");
  const id = await insertFile({ sessionId, uuid, fileId, fileSize: 4 * MB });
  const h = harness();
  h.zoom.meetings.set(uuid, [{ id: fileId, type: "MP4", size: 4 * MB, recordingType: "speaker_view" }]);
  h.r2.objects.set(keyFor(sessionId, uuid, fileId), 1234);

  await copyDueRecordingFiles(h.deps);

  assert.equal(h.zoom.downloads.get(fileId), 1);
  assert.equal(h.r2.objects.get(keyFor(sessionId, uuid, fileId)), 4 * MB);
  assert.equal((await fileRow(id)).status, "copied");
});

test("hai worker (hai pool thật) nhận việc cùng lúc ⇒ mỗi file đúng MỘT lần tải", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const files = Array.from({ length: 6 }, (_, i) => ({ id: nextId(`f${i}`), type: "MP4", size: 3 * MB, recordingType: "speaker_view", delayMs: 15 }));
  const ids: string[] = [];
  for (const file of files) ids.push(await insertFile({ sessionId, uuid, fileId: file.id }));
  const a = harness({}, jobPool);
  const b = harness({}, racePool);
  // Hai worker dùng chung MỘT Zoom giả và MỘT R2 giả để đếm tổng số lần tải.
  b.deps = { ...b.deps, zoom: new ZoomClient({ accountId: "acc", clientId: "cid", clientSecret: "secret", fetchFn: a.zoom.fetchFn }), store: a.deps.store };
  a.zoom.meetings.set(uuid, files);

  const [sa, sb] = await Promise.all([copyDueRecordingFiles(a.deps), copyDueRecordingFiles(b.deps)]);

  assert.equal(sa.copied + sb.copied, files.length);
  assert.equal(sa.failed + sb.failed, 0);
  assert.ok(sa.copied > 0 && sb.copied > 0, `một worker làm hết (${sa.copied}/${sb.copied}) — hai worker không thật sự chồng nhau`);
  for (const file of files) assert.equal(a.zoom.downloads.get(file.id), 1, `file ${file.id} bị tải ${a.zoom.downloads.get(file.id)} lần`);
  for (const id of ids) assert.equal((await fileRow(id)).status, "copied");
});

test("nhận việc không chờ nhau: giao dịch nhận việc đang mở giữ dòng thứ nhất thì giao dịch thứ hai nhận dòng khác ngay", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const ids = [await insertFile({ sessionId, uuid, fileId: nextId("lock") }), await insertFile({ sessionId, uuid, fileId: nextId("lock") })];
  const first = await jobPool.connect();
  const second = await racePool.connect();
  try {
    await first.query("BEGIN");
    const claimedFirst = await claimNextFile(first, { reclaimAfterMs: 3 * 3_600_000 });
    await second.query("BEGIN");
    await second.query("SET LOCAL lock_timeout = '2s'");
    const claimedSecond = await claimNextFile(second, { reclaimAfterMs: 3 * 3_600_000 });
    assert.ok(claimedFirst && claimedSecond, "mỗi giao dịch phải nhận được một dòng");
    assert.notEqual(claimedFirst.id, claimedSecond.id);
    assert.deepEqual([claimedFirst.id, claimedSecond.id].sort(), [...ids].sort());
  } finally {
    await first.query("ROLLBACK").catch(() => undefined);
    await second.query("ROLLBACK").catch(() => undefined);
    first.release();
    second.release();
    await pool.query("DELETE FROM lop_hoc.zoom_recording_files WHERE id = ANY($1::bigint[])", [ids]);
  }
});

// ---------------------------------------------------------------------------
// Lỗi và thử lại
// ---------------------------------------------------------------------------

test("kích thước R2 lệch sau khi đẩy ⇒ failed + r2_size_mismatch + next_attempt_at trong tương lai + first_failed_at; không ghi r2_key", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const fileId = nextId("mp4");
  const id = await insertFile({ sessionId, uuid, fileId });
  const h = harness();
  h.r2.headShortBy = 1;
  h.zoom.meetings.set(uuid, [{ id: fileId, type: "MP4", size: 6 * MB, recordingType: "speaker_view" }]);

  const summary = await copyDueRecordingFiles(h.deps);

  assert.deepEqual([summary.copied, summary.failed], [0, 1]);
  const row = await fileRow(id);
  assert.equal(row.status, "failed");
  assert.equal(row.last_error_code, "r2_size_mismatch");
  assert.equal(row.attempts, 1);
  assert.equal(row.r2_key, null);
  assert.ok(row.first_failed_at);
  assert.ok(row.next_attempt_at && row.next_attempt_at.getTime() > Date.now());
  assert.ok(row.next_attempt_at.getTime() < Date.now() + 3_600_000 * 1.21, "backoff không vượt trần 1 giờ (+jitter)");
  assert.equal(await sessionRecordingKey(sessionId), null);
});

test("Zoom khai Content-Length khác file_size ⇒ failed zoom_size_mismatch, không ghi R2", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const fileId = nextId("mp4");
  const id = await insertFile({ sessionId, uuid, fileId });
  const h = harness();
  h.zoom.meetings.set(uuid, [{ id: fileId, type: "MP4", size: 3 * MB, declaredLength: 3 * MB - 5 }]);

  await copyDueRecordingFiles(h.deps);

  assert.equal((await fileRow(id)).last_error_code, "zoom_size_mismatch");
  assert.equal(h.r2.writes, 0);
});

test("Zoom 404 (bản ghi đã xoá) ⇒ failed + zoom_gone + next_attempt_at rỗng; chạy lại không nhận nữa, không gọi Zoom", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const id = await insertFile({ sessionId, uuid, fileId: nextId("mp4") });
  const h = harness();
  h.zoom.meetings.set(uuid, 404);

  await copyDueRecordingFiles(h.deps);

  const row = await fileRow(id);
  assert.deepEqual([row.status, row.last_error_code, row.next_attempt_at, row.attempts], ["failed", "zoom_gone", null, 1]);
  assert.ok(row.first_failed_at);
  const calls = h.zoom.listCalls.length;
  const again = await copyDueRecordingFiles(h.deps);
  assert.deepEqual([again.copied, again.failed], [0, 0]);
  assert.equal(h.zoom.listCalls.length, calls, "lỗi cuối không được nhận lại");
  assert.equal((await fileRow(id)).attempts, 1);
});

test("file không có trong danh sách Zoom ⇒ failed zoom_file_missing có giờ thử lại (thử lại được)", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const id = await insertFile({ sessionId, uuid, fileId: nextId("mp4") });
  const h = harness();
  h.zoom.meetings.set(uuid, [{ id: nextId("other"), type: "MP4", size: MB }]);

  await copyDueRecordingFiles(h.deps);

  const row = await fileRow(id);
  assert.deepEqual([row.status, row.last_error_code], ["failed", "zoom_file_missing"]);
  assert.ok(row.next_attempt_at && row.next_attempt_at.getTime() > Date.now());
});

test("Zoom 403 (thiếu scope) ⇒ mã ngắn terminal:http_403, chờ trọn trần backoff; 429 dừng nhịp và để file sau nguyên trạng", async () => {
  const sessionId = await newSession();
  const forbidden = nextId("uuid-403");
  const limited = nextId("uuid-429");
  const idForbidden = await insertFile({ sessionId, uuid: forbidden, fileId: nextId("a") });
  const idLimited = await insertFile({ sessionId, uuid: limited, fileId: nextId("b") });
  const idLater = await insertFile({ sessionId, uuid: nextId("uuid-later"), fileId: nextId("c") });
  const h = harness();
  h.zoom.meetings.set(forbidden, 403);
  h.zoom.meetings.set(limited, 429);

  const summary = await copyDueRecordingFiles(h.deps);

  const rowForbidden = await fileRow(idForbidden);
  assert.equal(rowForbidden.last_error_code, "terminal:zoom_403");
  assert.ok(rowForbidden.next_attempt_at && rowForbidden.next_attempt_at.getTime() > Date.now() + 3_000_000);
  assert.equal((await fileRow(idLimited)).status, "failed");
  assert.ok(summary.pausedUntil, "429 phải đặt pausedUntil");
  assert.equal((await fileRow(idLater)).status, "pending", "nhịp dừng sau 429, file sau không bị đụng");
});

test("dòng failed tới giờ thử lại được nhận và chép xong thì xoá dấu vết lỗi; chưa tới giờ thì không nhận", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const dueId = await insertFile({ sessionId, uuid, fileId: nextId("due"), status: "failed", attempts: 2, errorCode: "r2_size_mismatch", nextAttemptSql: "now() - interval '1 minute'", firstFailedAgoSql: "now() - interval '3 hours'" });
  const notYetId = await insertFile({ sessionId, uuid, fileId: nextId("later"), status: "failed", attempts: 1, errorCode: "r2_size_mismatch", nextAttemptSql: "now() + interval '30 minutes'", firstFailedAgoSql: "now() - interval '1 hours'" });
  const dueFile = (await pool.query<{ zoom_file_id: string }>("SELECT zoom_file_id FROM lop_hoc.zoom_recording_files WHERE id = $1", [dueId])).rows[0]!.zoom_file_id;
  const h = harness();
  h.zoom.meetings.set(uuid, [{ id: dueFile, type: "MP4", size: 2 * MB, recordingType: "speaker_view" }]);

  await copyDueRecordingFiles(h.deps);

  const due = await fileRow(dueId);
  assert.deepEqual([due.status, due.last_error_code, due.first_failed_at, due.next_attempt_at, due.attempts], ["copied", null, null, null, 2]);
  const notYet = await fileRow(notYetId);
  assert.deepEqual([notYet.status, notYet.attempts], ["failed", 1]);
});

test("copying bị bỏ dở quá 3 giờ được nhận lại; copying mới 1 giờ thì không", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const staleFile = nextId("stale");
  const freshFile = nextId("fresh");
  const stale = await insertFile({ sessionId, uuid, fileId: staleFile, status: "copying", updatedAgoSql: "now() - interval '3 hours 1 minute'" });
  const fresh = await insertFile({ sessionId, uuid, fileId: freshFile, status: "copying", updatedAgoSql: "now() - interval '1 hour'" });
  const h = harness();
  h.zoom.meetings.set(uuid, [{ id: staleFile, type: "MP4", size: MB, recordingType: "speaker_view" }, { id: freshFile, type: "MP4", size: MB }]);

  await copyDueRecordingFiles(h.deps);

  assert.equal((await fileRow(stale)).status, "copied");
  assert.equal((await fileRow(fresh)).status, "copying");
  assert.equal(h.zoom.downloads.get(freshFile), undefined);
});

test("lượt chép vượt copyTimeoutMs bị huỷ ⇒ failed copy_timeout, không để dòng kẹt copying", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const fileId = nextId("slow");
  const id = await insertFile({ sessionId, uuid, fileId });
  const h = harness({ copyTimeoutMs: 80 });
  h.zoom.meetings.set(uuid, [{ id: fileId, type: "MP4", size: 30 * MB, delayMs: 40 }]);

  const summary = await copyDueRecordingFiles(h.deps);

  assert.equal(summary.failed, 1);
  const row = await fileRow(id);
  assert.deepEqual([row.status, row.last_error_code], ["failed", "copy_timeout"]);
  assert.equal(h.r2.objects.has(keyFor(sessionId, uuid, fileId)), false, "lượt huỷ không để object dở");
});

test("log không chứa token tải, URL tải, access_token hay tên file", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const fileId = nextId("mp4");
  await insertFile({ sessionId, uuid, fileId });
  const h = harness();
  h.zoom.meetings.set(uuid, [{ id: fileId, type: "MP4", size: 3 * MB, declaredLength: 1 }]);

  await copyDueRecordingFiles(h.deps);

  const logged = h.logs.entries.join("\n");
  assert.ok(logged.includes("zoom_size_mismatch"), "ca này phải có log lỗi để kiểm");
  for (const secret of [DL_TOKEN, "access_token", "us06web.zoom.us", "rec/download", uuid]) assert.ok(!logged.includes(secret), `log lộ ${secret}`);
});

// ---------------------------------------------------------------------------
// Ưu tiên MP4 và nhiều phần
// ---------------------------------------------------------------------------

test("ba MP4 khác recording_type ⇒ recording_r2_key = loại ưu tiên dù được chép trước hay sau", async () => {
  for (const order of [["best", "mid", "low"], ["low", "mid", "best"]] as const) {
    const sessionId = await newSession();
    const uuid = nextId("uuid");
    const spec = {
      best: { id: nextId("best"), recordingType: "shared_screen_with_speaker_view" },
      mid: { id: nextId("mid"), recordingType: "speaker_view" },
      low: { id: nextId("low"), recordingType: "gallery_view" },
    };
    for (const name of order) await insertFile({ sessionId, uuid, fileId: spec[name].id });
    const h = harness();
    h.zoom.meetings.set(uuid, order.map((name) => ({ id: spec[name].id, type: "MP4", size: MB, recordingType: spec[name].recordingType, start: "2035-10-08T12:00:00Z" })));

    await copyDueRecordingFiles(h.deps);

    assert.equal(await sessionRecordingKey(sessionId), keyFor(sessionId, uuid, spec.best.id), `thứ tự chép ${order.join(",")}`);
  }
});

test("hai meeting_uuid ⇒ recording_r2_key là bản của phần có recording_start sớm hơn, không phụ thuộc thứ tự chép", async () => {
  const sessionId = await newSession();
  const early = { uuid: nextId("early"), file: nextId("fe") };
  const late = { uuid: nextId("late"), file: nextId("fl") };
  await insertFile({ sessionId, uuid: late.uuid, fileId: late.file });
  await insertFile({ sessionId, uuid: early.uuid, fileId: early.file });
  const h = harness();
  h.zoom.meetings.set(late.uuid, [{ id: late.file, type: "MP4", size: MB, recordingType: "shared_screen_with_speaker_view", start: "2035-10-08T14:00:00Z" }]);
  h.zoom.meetings.set(early.uuid, [{ id: early.file, type: "MP4", size: MB, recordingType: "gallery_view", start: "2035-10-08T12:00:00Z" }]);

  await copyDueRecordingFiles(h.deps);

  assert.equal(await sessionRecordingKey(sessionId), keyFor(sessionId, early.uuid, early.file));
});

// ---------------------------------------------------------------------------
// Cảnh báo staff + Kuma (nghiệm thu 12)
// ---------------------------------------------------------------------------

/** Xoá dòng lỗi quá 24 giờ do test trước để lại: mỗi test cảnh báo/Kuma tự đo từ trạng thái sạch. */
async function dropOverdueRows(): Promise<void> {
  await pool.query("DELETE FROM lop_hoc.zoom_recording_files WHERE cohort_session_id = ANY($1::bigint[]) AND first_failed_at <= now() - interval '24 hours'", [fx.sessionIds]);
}

async function notificationsFor(rowId: string, userId: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM he_thong.notifications WHERE user_id = $1 AND source_event_id = $2::uuid", [userId, uuidFromString(`zoom-recording-copy-overdue:${rowId}`)]);
  return Number(rows[0]!.n);
}

test("lỗi liên tiếp quá 24 giờ ⇒ đúng 1 thông báo cho admin học vụ, chạy lại vẫn 1; 23h59′ ⇒ 0; học viên không nhận", async () => {
  await dropOverdueRows();
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const far = { next: "now() + interval '1 hour'" };
  const overdue = await insertFile({ sessionId, uuid, fileId: nextId("over"), status: "failed", attempts: 5, errorCode: "r2_size_mismatch", nextAttemptSql: far.next, firstFailedAgoSql: "now() - interval '24 hours 1 minute'" });
  const justUnder = await insertFile({ sessionId, uuid, fileId: nextId("under"), status: "failed", attempts: 5, errorCode: "r2_size_mismatch", nextAttemptSql: far.next, firstFailedAgoSql: "now() - interval '23 hours 59 minutes'" });
  const copied = await insertFile({ sessionId, uuid, fileId: nextId("done"), status: "copied" });
  await pool.query("UPDATE lop_hoc.zoom_recording_files SET first_failed_at = now() - interval '48 hours' WHERE id = $1", [copied]);

  const first = await alertOverdueFiles(jobPool, { alertAfterMs: ZOOM_RECORDING_COPY_JOB.alertAfterMs });
  assert.equal(first.noRecipients, false);
  assert.equal(first.alerted >= 1, true);

  const rows = await pool.query<{ id: string; zoom_file_id: string; staff_alerted_at: Date | null }>("SELECT id::text, zoom_file_id, staff_alerted_at FROM lop_hoc.zoom_recording_files WHERE id = ANY($1::bigint[])", [[overdue, justUnder, copied]]);
  const byId = new Map(rows.rows.map((r) => [r.id, r]));
  assert.ok(byId.get(overdue)!.staff_alerted_at);
  assert.equal(byId.get(justUnder)!.staff_alerted_at, null);
  assert.equal(byId.get(copied)!.staff_alerted_at, null);
  assert.equal(await notificationsFor(overdue, fx.adminId), 1);
  assert.equal(await notificationsFor(justUnder, fx.adminId), 0);
  assert.equal(await notificationsFor(overdue, fx.plainUserId), 0);

  const second = await alertOverdueFiles(jobPool, { alertAfterMs: ZOOM_RECORDING_COPY_JOB.alertAfterMs });
  assert.equal(second.alerted, 0);
  assert.equal(await notificationsFor(overdue, fx.adminId), 1, "chạy lại không báo thêm");

  const { rows: [note] } = await pool.query<{ title: string; body: string; type: string; data_json: { days_left: number } }>(
    "SELECT title, body, type, data_json FROM he_thong.notifications WHERE user_id = $1 AND source_event_id = $2::uuid",
    [fx.adminId, uuidFromString(`zoom-recording-copy-overdue:${overdue}`)],
  );
  assert.equal(note!.type, "zoom.recording_copy_overdue");
  assert.match(note!.body, /Lớp chép bản ghi/);
  assert.match(note!.body, /khoảng \d+ ngày/);
  assert.ok(note!.data_json.days_left >= 0 && note!.data_json.days_left <= 30);
  assert.ok(!note!.body.includes(byId.get(overdue)!.zoom_file_id), "thông báo không nêu id file Zoom");
});

test("Kuma: down khi còn file lỗi quá 24 giờ, up khi hết", async () => {
  await dropOverdueRows();
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const id = await insertFile({ sessionId, uuid, fileId: nextId("over"), status: "failed", attempts: 9, errorCode: "r2_size_mismatch", nextAttemptSql: "now() + interval '1 hour'", firstFailedAgoSql: "now() - interval '25 hours'", staffAlerted: true });
  const pushes: Array<{ status: string; msg: string }> = [];
  const h = harness();
  const handle = startZoomRecordingCopyCron(
    { ...ZOOM_RECORDING_COPY_JOB, intervalMs: 40 },
    { pool: jobPool, logger: sinkLogger({ entries: [] }), zoom: h.deps.zoom, store: h.deps.store, push: async (status, msg) => void pushes.push({ status, msg }) },
  );
  const waitFor = async (predicate: () => boolean): Promise<void> => {
    for (let i = 0; i < 200 && !predicate(); i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(predicate(), `không thấy nhịp mong đợi; đã đẩy: ${JSON.stringify(pushes.slice(-3))}`);
  };
  try {
    await waitFor(() => pushes.some((p) => p.status === "down" && /overdue=1\b/.test(p.msg)));
    assert.ok(pushes.every((p) => !/https?:|token/i.test(p.msg)), "msg Kuma chỉ chứa số/chữ cố định");

    await pool.query("UPDATE lop_hoc.zoom_recording_files SET status = 'copied', r2_key = 'zoom-recordings/x', copied_at = now(), first_failed_at = NULL WHERE id = $1", [id]);
    const before = pushes.length;
    await waitFor(() => pushes.slice(before).some((p) => p.status === "up" && /overdue=0\b/.test(p.msg)));
  } finally {
    handle.stop();
  }
});

test("khoá R2 cố định: cùng file cho cùng khoá, khác uuid/id thì khác; id file lạ không dựng được khoá", () => {
  const base = { cohortId: "7", cohortSessionId: "9", baiVietId: null, meetingUuid: "abc==", zoomFileId: "f-1", fileType: "MP4" };
  assert.equal(recordingObjectKey(base), recordingObjectKey({ ...base }));
  assert.notEqual(recordingObjectKey(base), recordingObjectKey({ ...base, meetingUuid: "abd==" }));
  assert.notEqual(recordingObjectKey(base), recordingObjectKey({ ...base, zoomFileId: "f-2" }));
  assert.match(recordingObjectKey(base)!, /^zoom-recordings\/7\/9\/[0-9a-f]{16}\/f-1\.mp4$/);
  assert.equal(recordingObjectKey({ ...base, zoomFileId: "../evil" }), null);
  assert.equal(recordingObjectKey({ ...base, fileType: "CHAT" }), null);
});

async function waitUntil(predicate: () => boolean | Promise<boolean>, what: string): Promise<void> {
  let ok = false;
  for (let i = 0; i < 300 && !ok; i += 1) {
    ok = await predicate();
    if (!ok) await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(ok, `quá hạn chờ: ${what}`);
}

const jobLockHolders = async (): Promise<number> =>
  Number((await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = $1 AND granted", [ZOOM_RECORDING_COPY_JOB.lockId])).rows[0]!.n);

test("Kuma khi bận: lock đang bị giữ ⇒ mỗi nhịp vẫn đẩy up/busy, không chép gì; nhả lock ⇒ chép và đẩy nhịp thường", async () => {
  await waitUntil(async () => (await jobLockHolders()) === 0, "lock job được trả (tick còn dở của test trước)");
  await dropOverdueRows();
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const fileId = nextId("busy");
  const id = await insertFile({ sessionId, uuid, fileId });
  const pushes: Array<{ status: string; msg: string }> = [];
  const h = harness();
  h.zoom.meetings.set(uuid, [{ id: fileId, type: "MP4", size: 2 * MB, recordingType: "speaker_view" }]);
  const holder = await pool.connect();
  let handle: ReturnType<typeof startZoomRecordingCopyCron> | undefined;
  try {
    await holder.query("SELECT pg_advisory_lock($1)", [ZOOM_RECORDING_COPY_JOB.lockId]);
    handle = startZoomRecordingCopyCron(
      { ...ZOOM_RECORDING_COPY_JOB, intervalMs: 40 },
      { pool: jobPool, logger: sinkLogger({ entries: [] }), zoom: h.deps.zoom, store: h.deps.store, push: async (status, msg) => void pushes.push({ status, msg }) },
    );
    await waitUntil(() => pushes.filter((p) => p.status === "up" && p.msg === "busy").length >= 2, "hai nhịp busy liên tiếp");
    assert.ok(pushes.every((p) => p.status === "up" && p.msg === "busy"), `chỉ được đẩy busy khi lock bị giữ: ${JSON.stringify(pushes)}`);
    assert.deepEqual([h.zoom.tokenCalls, h.zoom.listCalls.length, h.zoom.downloads.size], [0, 0, 0]);
    assert.equal((await fileRow(id)).status, "pending");

    await holder.query("SELECT pg_advisory_unlock($1)", [ZOOM_RECORDING_COPY_JOB.lockId]);
    await waitUntil(async () => (await fileRow(id)).status === "copied", "file được chép sau khi nhả lock");
    await waitUntil(() => pushes.some((p) => /^copied=\d+ /.test(p.msg)), "nhịp thường sau khi nhả lock");
  } finally {
    handle?.stop();
    await holder.query("SELECT pg_advisory_unlock_all()").catch(() => undefined);
    holder.release();
    await waitUntil(async () => (await jobLockHolders()) === 0, "tick cuối trả lock");
  }
});

/**
 * Pool bọc để test giữ một nhịp lại ở `pool.connect()` (trước khi nó giữ advisory lock) cho tới khi gọi `release()`.
 * `lockResults` ghi kết quả `pg_try_advisory_lock` của lock job; `connected` mở khi nhịp lấy được kết nối đầu tiên.
 */
function gatedJobPool() {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const lockResults: boolean[] = [];
  const gated = new Proxy(jobPool, {
    get(target, prop, receiver) {
      if (prop !== "connect") return Reflect.get(target, prop, receiver) as unknown;
      return async () => {
        await gate;
        const client = await target.connect();
        const originalQuery = client.query;
        const query = client.query.bind(client) as (...args: unknown[]) => Promise<{ rows: Array<{ locked?: boolean }> }>;
        (client as unknown as { query: typeof query }).query = async (...args: unknown[]) => {
          const result = await query(...args);
          if (typeof args[0] === "string" && args[0].includes("pg_try_advisory_lock") && (args[1] as unknown[] | undefined)?.[0] === ZOOM_RECORDING_COPY_JOB.lockId) lockResults.push(result.rows[0]?.locked === true);
          return result;
        };
        const release = client.release.bind(client);
        client.release = (err?: Error | boolean) => {
          // Pool tái dùng đúng đối tượng client: trả lại nguyên trạng để lần mượn sau không bị ghi nhầm.
          (client as unknown as { query: unknown }).query = originalQuery;
          client.release = release;
          release(err);
        };
        return client;
      };
    },
  });
  return { pool: gated as Pool, release: open, lockResults };
}

test("cron: stop() đến khi nhịp còn chờ kết nối ⇒ giữ được lock rồi vẫn không ghi DB, không gọi Zoom, không đẩy Kuma; đối chứng không stop ⇒ chép và đẩy", async () => {
  await waitUntil(async () => (await jobLockHolders()) === 0, "lock job được trả (tick còn dở của test trước)");
  await dropOverdueRows();
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const stoppedFileId = nextId("stopped");
  const stoppedId = await insertFile({ sessionId, uuid, fileId: stoppedFileId });
  const handles: Array<{ stop(): void }> = [];
  try {
    // Ca chính: stop() trong lúc nhịp còn chờ kết nối, rồi mới thả.
    const held = gatedJobPool();
    const pushes: Array<{ status: string; msg: string }> = [];
    const h = harness();
    h.zoom.meetings.set(uuid, [{ id: stoppedFileId, type: "MP4", size: 2 * MB, recordingType: "speaker_view" }]);
    const handle = startZoomRecordingCopyCron(
      { ...ZOOM_RECORDING_COPY_JOB, intervalMs: 3_600_000 },
      { pool: held.pool, logger: sinkLogger({ entries: [] }), zoom: h.deps.zoom, store: h.deps.store, push: async (status, msg) => void pushes.push({ status, msg }) },
    );
    handles.push(handle);
    handle.stop();
    held.release();
    await waitUntil(() => held.lockResults.length > 0, "nhịp thử lấy advisory lock");
    await waitUntil(async () => (await jobLockHolders()) === 0, "nhịp trả lock");
    assert.deepEqual(held.lockResults, [true], "nhịp phải thật sự giữ được lock (không phải gặp lock bận)");
    assert.deepEqual([h.zoom.tokenCalls, h.zoom.listCalls.length, h.zoom.downloads.size], [0, 0, 0], "đã stop ⇒ không gọi Zoom");
    assert.deepEqual([h.r2.heads, h.r2.writes], [0, 0], "đã stop ⇒ không đụng R2");
    assert.equal((await fileRow(stoppedId)).status, "pending", "đã stop ⇒ không nhận việc");
    assert.deepEqual(pushes, [], "đã stop ⇒ không đẩy Kuma, cũng không đẩy busy");

    // Đối chứng: cùng đường, không stop ⇒ chắc chắn nhận việc, gọi Zoom và đẩy Kuma.
    const control = gatedJobPool();
    const controlPushes: Array<{ status: string; msg: string }> = [];
    const controlHarness = harness();
    controlHarness.zoom.meetings.set(uuid, [{ id: stoppedFileId, type: "MP4", size: 2 * MB, recordingType: "speaker_view" }]);
    handles.push(
      startZoomRecordingCopyCron(
        { ...ZOOM_RECORDING_COPY_JOB, intervalMs: 3_600_000 },
        { pool: control.pool, logger: sinkLogger({ entries: [] }), zoom: controlHarness.deps.zoom, store: controlHarness.deps.store, push: async (status, msg) => void controlPushes.push({ status, msg }) },
      ),
    );
    control.release();
    await waitUntil(async () => (await fileRow(stoppedId)).status === "copied", "đối chứng: nhịp không bị stop phải chép file");
    await waitUntil(() => controlPushes.length > 0, "đối chứng: nhịp không bị stop phải đẩy Kuma");
    assert.deepEqual(control.lockResults, [true]);
    assert.equal(controlHarness.zoom.downloads.get(stoppedFileId), 1);
  } finally {
    for (const handle of handles) handle.stop();
  }
});

test("cron: stop() rồi nhịp mới gặp lock đang bị giữ ⇒ không đẩy busy (đã dừng thì im lặng)", async () => {
  await waitUntil(async () => (await jobLockHolders()) === 0, "lock job được trả (tick còn dở của test trước)");
  const held = gatedJobPool();
  const pushes: Array<{ status: string; msg: string }> = [];
  const h = harness();
  const holder = await pool.connect();
  try {
    await holder.query("SELECT pg_advisory_lock($1)", [ZOOM_RECORDING_COPY_JOB.lockId]);
    const handle = startZoomRecordingCopyCron(
      { ...ZOOM_RECORDING_COPY_JOB, intervalMs: 3_600_000 },
      { pool: held.pool, logger: sinkLogger({ entries: [] }), zoom: h.deps.zoom, store: h.deps.store, push: async (status, msg) => void pushes.push({ status, msg }) },
    );
    handle.stop();
    held.release();
    await waitUntil(() => held.lockResults.length > 0, "nhịp thử lấy advisory lock");
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(held.lockResults, [false], "lock phải đang bị người khác giữ");
    assert.deepEqual(pushes, [], "đã stop ⇒ không đẩy kể cả busy");
  } finally {
    await holder.query("SELECT pg_advisory_unlock_all()").catch(() => undefined);
    holder.release();
  }
});

// ---------------------------------------------------------------------------
// Bài video (migration 073): dòng chép gắn `bai_viet_id`, không gắn buổi học
// ---------------------------------------------------------------------------

interface VideoSeed {
  uuid?: string;
  /** Mỗi phần tử một dòng `zoom_recording_files` của bài. */
  files: Array<{ fileId: string; type?: string; status?: string; fileSize?: number | null; firstFailedAgoSql?: string }>;
  ngayGhiAgoSql?: string;
  xuLy?: string;
}

async function newVideo(seed: VideoSeed): Promise<{ baiId: string; uuid: string; fileRowIds: string[] }> {
  const uuid = seed.uuid ?? nextId("vuuid");
  const bai = await pool.query<{ id: string }>(
    "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, loai) VALUES ($1, $2, 'Video mentor thử', '', 'video') RETURNING id::text",
    [`${marker.replace(/_/g, "-")}-v-${++seq}`, fx.adminId],
  );
  const baiId = bai.rows[0]!.id;
  videoIds.push(baiId);
  await pool.query(
    `INSERT INTO lop_hoc.bai_viet_video (bai_viet_id, nguon, meeting_uuid, ngay_ghi, xu_ly, da_bao_ghi_hinh)
     VALUES ($1, 'zoom', $2, ${seed.ngayGhiAgoSql ?? "now() - interval '1 hour'"}, $3, true)`,
    [baiId, uuid, seed.xuLy ?? "cho_chep"],
  );
  const fileRowIds: string[] = [];
  for (const f of seed.files) {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO lop_hoc.zoom_recording_files
         (bai_viet_id, meeting_uuid, zoom_file_id, file_type, status, file_size, first_failed_at, r2_key, copied_at, next_attempt_at)
       VALUES ($1, $2, $3, $4, $5, $6, ${f.firstFailedAgoSql ?? "NULL"},
               CASE WHEN $5 = 'copied' THEN 'zoom-recordings/thu-vien/x/' || $3 ELSE NULL END,
               CASE WHEN $5 = 'copied' THEN now() ELSE NULL END,
               CASE WHEN $5 = 'failed' THEN now() + interval '1 hour' ELSE NULL END)
       RETURNING id::text`,
      [baiId, uuid, f.fileId, f.type ?? "MP4", f.status ?? "pending", f.fileSize ?? null],
    );
    fileRowIds.push(rows[0]!.id);
  }
  return { baiId, uuid, fileRowIds };
}

async function videoRow(baiId: string): Promise<{ xu_ly: string; loi_ma: string | null }> {
  return (await pool.query<{ xu_ly: string; loi_ma: string | null }>("SELECT xu_ly, loi_ma FROM lop_hoc.bai_viet_video WHERE bai_viet_id = $1", [baiId])).rows[0]!;
}

const videoKey = (uuid: string, fileId: string, type = "MP4"): string => {
  const key = recordingObjectKey({ cohortId: null, cohortSessionId: null, baiVietId: "1", meetingUuid: uuid, zoomFileId: fileId, fileType: type });
  assert.ok(key);
  return key;
};

test("video: khoá R2 theo mẫu thu-vien/<băm uuid 16 ký tự>/<zoom_file_id>.<đuôi>; không phụ thuộc id bài; không dựng được khi thiếu cả bài lẫn buổi", () => {
  const key = videoKey("Dqu2DOoQSTCo9TR6XwIyKg==", "abc123");
  assert.equal(key, "zoom-recordings/thu-vien/b6b05fcbb24fce2e/abc123.mp4");
  assert.equal(videoKey("Dqu2DOoQSTCo9TR6XwIyKg==", "abc123", "M4A"), "zoom-recordings/thu-vien/b6b05fcbb24fce2e/abc123.m4a");
  assert.equal(recordingObjectKey({ cohortId: null, cohortSessionId: null, baiVietId: null, meetingUuid: "u", zoomFileId: "f", fileType: "MP4" }), null);
});

test("video: nhận việc trả dòng của bài (cohortId/cohortSessionId rỗng) và đặt bài sang dang_chep; dòng không bị bỏ rơi ở copying", async () => {
  const { baiId, fileRowIds } = await newVideo({ files: [{ fileId: nextId("vmp4") }] });
  const client = await jobPool.connect();
  try {
    await client.query("BEGIN");
    const file = await claimNextFile(client, { reclaimAfterMs: ZOOM_RECORDING_COPY_JOB.reclaimAfterMs });
    await client.query("COMMIT");
    assert.ok(file, "claimNextFile phải nhận được dòng video");
    assert.equal(file.id, fileRowIds[0]);
    assert.deepEqual([file.baiVietId, file.cohortId, file.cohortSessionId], [baiId, null, null]);
  } finally {
    client.release();
  }
  assert.equal((await fileRow(fileRowIds[0]!)).status, "copying");
  assert.deepEqual(await videoRow(baiId), { xu_ly: "dang_chep", loi_ma: null });
  await pool.query("UPDATE lop_hoc.zoom_recording_files SET status = 'copied', r2_key = 'k/x' WHERE id = $1", [fileRowIds[0]]);
});

test("video: chép MP4 + M4A thật ⇒ khoá thu-vien, bài da_chep chỉ khi MỌI MP4 xong; cohort_sessions không bị đụng", async () => {
  const uuid = nextId("vuuid");
  const mp4a = nextId("vmp4a");
  const mp4b = nextId("vmp4b");
  const m4a = nextId("vm4a");
  const { baiId, fileRowIds } = await newVideo({ uuid, files: [{ fileId: mp4a }, { fileId: mp4b }, { fileId: m4a, type: "M4A" }] });
  const before = await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM lop_hoc.cohort_sessions WHERE recording_r2_key IS NOT NULL AND id = ANY($1::bigint[])", [fx.sessionIds]);
  const h = harness({ maxFilesPerTick: 1 });
  h.zoom.meetings.set(uuid, [
    { id: mp4a, type: "MP4", size: 2 * MB, recordingType: "shared_screen_with_speaker_view" },
    { id: mp4b, type: "MP4", size: 2 * MB, recordingType: "gallery_view" },
    { id: m4a, type: "M4A", size: MB, recordingType: "audio_only" },
  ]);

  await copyDueRecordingFiles(h.deps);
  assert.equal((await fileRow(fileRowIds[0]!)).status, "copied");
  assert.equal((await videoRow(baiId)).xu_ly, "dang_chep", "còn MP4 chưa chép ⇒ chưa da_chep");
  await copyDueRecordingFiles(h.deps);
  assert.equal((await videoRow(baiId)).xu_ly, "da_chep", "cả hai MP4 đã chép ⇒ da_chep, dù M4A chưa");
  await copyDueRecordingFiles(h.deps);

  assert.deepEqual(await videoRow(baiId), { xu_ly: "da_chep", loi_ma: null });
  assert.equal(h.r2.objects.get(videoKey(uuid, mp4a)), 2 * MB);
  assert.equal(h.r2.objects.get(videoKey(uuid, mp4b)), 2 * MB);
  assert.equal(h.r2.objects.get(videoKey(uuid, m4a, "M4A")), MB);
  const rows = await pool.query<{ r2_key: string }>("SELECT r2_key FROM lop_hoc.zoom_recording_files WHERE bai_viet_id = $1", [baiId]);
  assert.ok(rows.rows.every((r) => r.r2_key.startsWith("zoom-recordings/thu-vien/")));
  const after = await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM lop_hoc.cohort_sessions WHERE recording_r2_key IS NOT NULL AND id = ANY($1::bigint[])", [fx.sessionIds]);
  assert.equal(after.rows[0]!.n, before.rows[0]!.n, "video không đặt recording_r2_key của buổi nào");
});

test("video: object đã có trên R2 đúng kích thước (bản chép tay 02/12) ⇒ da_chep, không gọi Zoom, không ghi R2", async () => {
  const uuid = nextId("vuuid");
  const fileId = nextId("vmp4");
  const size = 3 * MB;
  const { baiId } = await newVideo({ uuid, files: [{ fileId, fileSize: size }] });
  const h = harness();
  h.r2.objects.set(videoKey(uuid, fileId), size);

  const summary = await copyDueRecordingFiles(h.deps);

  assert.deepEqual([summary.copied, summary.alreadyOnR2, summary.failed], [0, 1, 0]);
  assert.deepEqual(h.zoom.listCalls, []);
  assert.equal(h.r2.writes, 0);
  assert.deepEqual(await videoRow(baiId), { xu_ly: "da_chep", loi_ma: null });
});

test("video: MP4 lỗi ⇒ bài loi + mã; lượt nhận kế tiếp đặt lại dang_chep, chép xong ⇒ da_chep và xoá mã lỗi", async () => {
  const uuid = nextId("vuuid");
  const fileId = nextId("vmp4");
  const { baiId, fileRowIds } = await newVideo({ uuid, files: [{ fileId }] });
  const h = harness();
  h.zoom.meetings.set(uuid, [{ id: fileId, type: "MP4", size: 2 * MB, declaredLength: 2 * MB + 1 }]);

  await copyDueRecordingFiles(h.deps);
  assert.deepEqual(await videoRow(baiId), { xu_ly: "loi", loi_ma: "zoom_size_mismatch" });

  await pool.query("UPDATE lop_hoc.zoom_recording_files SET next_attempt_at = now() - interval '1 minute' WHERE id = $1", [fileRowIds[0]]);
  h.zoom.meetings.set(uuid, [{ id: fileId, type: "MP4", size: 2 * MB }]);
  await copyDueRecordingFiles(h.deps);
  assert.deepEqual(await videoRow(baiId), { xu_ly: "da_chep", loi_ma: null });
});

test("video: bài đã da_chep không lùi về loi khi một MP4 khác của bài lỗi; lỗi của M4A không đụng trạng thái bài", async () => {
  const uuid = nextId("vuuid");
  const mp4Done = nextId("vmp4a");
  const mp4Late = nextId("vmp4b");
  const m4a = nextId("vm4a");
  const { baiId, fileRowIds } = await newVideo({
    uuid,
    xuLy: "da_chep",
    files: [{ fileId: mp4Done, status: "copied" }, { fileId: mp4Late }, { fileId: m4a, type: "M4A" }],
  });
  const h = harness();
  h.zoom.meetings.set(uuid, [
    { id: mp4Late, type: "MP4", size: 2 * MB, declaredLength: 2 * MB + 1 },
    { id: m4a, type: "M4A", size: MB, declaredLength: MB + 5 },
  ]);

  await copyDueRecordingFiles(h.deps);

  assert.equal((await fileRow(fileRowIds[1]!)).status, "failed");
  assert.equal((await fileRow(fileRowIds[2]!)).status, "failed");
  assert.deepEqual(await videoRow(baiId), { xu_ly: "da_chep", loi_ma: null });
});

test("video: báo staff khi chép lỗi quá 24 giờ HOẶC bản ghi sắp hết hạn Zoom (≥ 27 ngày) mà chưa da_chep; bài mới ghi, đã da_chep thì không; mỗi file một lần", async () => {
  const sapHet = await newVideo({ ngayGhiAgoSql: "now() - interval '28 days'", files: [{ fileId: nextId("vmp4") }] });
  const loiLau = await newVideo({ ngayGhiAgoSql: "now() - interval '2 days'", files: [{ fileId: nextId("vmp4"), status: "failed", firstFailedAgoSql: "now() - interval '25 hours'" }] });
  const moi = await newVideo({ ngayGhiAgoSql: "now() - interval '2 days'", files: [{ fileId: nextId("vmp4") }] });
  const daChep = await newVideo({ ngayGhiAgoSql: "now() - interval '29 days'", xuLy: "da_chep", files: [{ fileId: nextId("vmp4"), status: "copied" }] });

  const first = await alertOverdueFiles(jobPool, { alertAfterMs: ZOOM_RECORDING_COPY_JOB.alertAfterMs });
  assert.equal(first.noRecipients, false);
  assert.equal(await notificationsFor(sapHet.fileRowIds[0]!, fx.adminId), 1);
  assert.equal(await notificationsFor(loiLau.fileRowIds[0]!, fx.adminId), 1);
  assert.equal(await notificationsFor(moi.fileRowIds[0]!, fx.adminId), 0);
  assert.equal(await notificationsFor(daChep.fileRowIds[0]!, fx.adminId), 0);
  assert.equal(await notificationsFor(sapHet.fileRowIds[0]!, fx.plainUserId), 0);

  const { rows: [note] } = await pool.query<{ title: string; body: string; data_json: { bai_viet_id: number; days_left: number } }>(
    "SELECT title, body, data_json FROM he_thong.notifications WHERE user_id = $1 AND source_event_id = $2::uuid",
    [fx.adminId, uuidFromString(`zoom-recording-copy-overdue:${sapHet.fileRowIds[0]}`)],
  );
  assert.match(note!.title, /video/i);
  assert.equal(note!.data_json.bai_viet_id, Number(sapHet.baiId));
  assert.ok(note!.data_json.days_left >= 1 && note!.data_json.days_left <= 2, `days_left tính từ ngày ghi: ${note!.data_json.days_left}`);

  const second = await alertOverdueFiles(jobPool, { alertAfterMs: ZOOM_RECORDING_COPY_JOB.alertAfterMs });
  assert.equal(second.alerted, 0);
  await pool.query("DELETE FROM lop_hoc.zoom_recording_files WHERE bai_viet_id = ANY($1::bigint[])", [[sapHet.baiId, loiLau.baiId, moi.baiId, daChep.baiId]]);
});
