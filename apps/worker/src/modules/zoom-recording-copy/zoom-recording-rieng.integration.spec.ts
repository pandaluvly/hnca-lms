// Chép FILE RIÊNG của bản ghi Zoom (tiếng từng người, timeline, chat, tóm tắt AI) — DB thật dưới role `hnca_worker_user`,
// `ZoomClient` THẬT với `fetch` giả, `S3Client` THẬT với `send` giả. Trọng tâm: file riêng chỉ đi vào `…/rieng/…` và bảng
// `zoom_recording_rieng`; không bao giờ đụng `zoom_recording_files` hay `cohort_sessions.recording_r2_key` (đường học viên đọc).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import "dotenv/config";
import { S3Client } from "@aws-sdk/client-s3";
import { ZoomClient } from "@hnca/zoom-client";
import { Pool } from "pg";
import type { Logger } from "pino";
import { ZOOM_RECORDING_COPY_JOB } from "../../config/constants.js";
import { claimNextWork } from "./zoom-recording-copy.service.js";
import { countCopyHealth } from "./zoom-recording-copy.repository.js";
import { alertOverdueFiles, copyDueRecordingFiles, type ZoomRecordingCopyDeps } from "./zoom-recording-copy.service.js";
import { createRecordingObjectStore } from "./zoom-recording-copy.store.js";
import { riengKeyOf } from "./zoom-recording-rieng.repository.js";

const connectionString = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*(?:\?|$)/i.test(connectionString)) throw new Error("zoom-recording-rieng integration requires DATABASE_URL for a test database");
const pool = new Pool({ connectionString });
const jobPool = new Pool({ connectionString: process.env.TEST_HNCA_WORKER_USER_URL ?? connectionString });

const DL_TOKEN = "DL-TOKEN-SECRET-VALUE";
const marker = `zr_${randomUUID().slice(0, 8)}`;
let seq = 0;
const nextId = (label: string): string => `${marker}-${label}-${++seq}`;

// ---------------------------------------------------------------------------
// Zoom giả
// ---------------------------------------------------------------------------

interface FakeRieng {
  id: string;
  /** `file_size` Zoom liệt kê. */
  size: number;
  ext?: string;
  name?: string;
  recordingType?: string;
  /** Byte Zoom thật sự trả khi tải; mặc định `size` byte. */
  body?: Buffer | string;
  /** `Content-Length` khi tải: mặc định bằng số byte của body; `null` = không gửi header. */
  contentLength?: number | null;
}

/** Một JSON hợp lệ dài đúng `bytes` byte. */
function jsonBody(bytes: number): string {
  const head = '{"overall_summary":"';
  const tail = '"}';
  return head + "a".repeat(bytes - head.length - tail.length) + tail;
}
interface FakeMeeting {
  files: FakeRieng[];
  participantAudio: FakeRieng[];
}

function fakeZoom(): { meetings: Map<string, FakeMeeting | number>; downloads: Map<string, number>; fetchFn: typeof fetch } {
  const meetings = new Map<string, FakeMeeting | number>();
  const downloads = new Map<string, number>();
  const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchFn: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "zoom.us") return json(200, { access_token: "s2s-token", expires_in: 3600 });
    const list = /^\/v2\/meetings\/(.+)\/recordings$/.exec(url.pathname);
    if (url.hostname === "api.zoom.us" && list) {
      const uuid = decodeURIComponent(decodeURIComponent(list[1]!));
      const meeting = meetings.get(uuid);
      if (meeting === undefined) return json(404, { code: 3301 });
      if (typeof meeting === "number") return json(meeting, { code: meeting });
      const entry = (file: FakeRieng, kind: string) => ({
        id: file.id,
        file_type: kind,
        file_extension: file.ext,
        file_name: file.name,
        file_size: file.size,
        recording_type: file.recordingType,
        recording_start: "2035-10-08T12:00:00Z",
        recording_end: "2035-10-08T13:00:00Z",
        download_url: `https://us06web.zoom.us/rec/download/${file.id}`,
      });
      return json(200, {
        download_access_token: DL_TOKEN,
        recording_files: meeting.files.map((file) => entry(file, "TIMELINE")),
        participant_audio_files: meeting.participantAudio.map((file) => entry(file, "M4A")),
      });
    }
    const download = /^\/rec\/download\/(.+)$/.exec(url.pathname);
    if (url.hostname === "us06web.zoom.us" && download) {
      if (url.searchParams.get("access_token") !== DL_TOKEN) return new Response("no", { status: 401 });
      const fileId = download[1]!;
      const file = [...meetings.values()].flatMap((m) => (typeof m === "number" ? [] : [...m.files, ...m.participantAudio])).find((f) => f.id === fileId);
      if (!file) return new Response("gone", { status: 404 });
      downloads.set(fileId, (downloads.get(fileId) ?? 0) + 1);
      const body = typeof file.body === "string" ? Buffer.from(file.body) : (file.body ?? Buffer.alloc(file.size, 7));
      const length = file.contentLength === undefined ? body.byteLength : file.contentLength;
      return new Response(new Uint8Array(body), { status: 200, headers: length === null ? {} : { "content-length": String(length) } });
    }
    return new Response("unexpected", { status: 500 });
  };
  return { meetings, downloads, fetchFn };
}

// ---------------------------------------------------------------------------
// R2 giả
// ---------------------------------------------------------------------------

function fakeR2(): { client: S3Client; objects: Map<string, number>; contentTypes: Map<string, string>; shortWrites: Set<string> } {
  /** Khoá trong đây: R2 giả lưu thiếu một byte so với body được đẩy. */
  const shortWrites = new Set<string>();
  const client = new S3Client({ region: "auto", endpoint: "https://r2.invalid", credentials: { accessKeyId: "a", secretAccessKey: "b" } });
  const objects = new Map<string, number>();
  const contentTypes = new Map<string, string>();
  const pending = new Map<string, { size: number; contentType: string }>();
  const sizeOf = (body: unknown): number => (body instanceof Uint8Array ? body.byteLength : Buffer.byteLength(String(body)));
  client.send = (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
    const input = command.input;
    const key = String(input.Key);
    switch (command.constructor.name) {
      case "HeadObjectCommand": {
        const size = objects.get(key);
        if (size === undefined) throw Object.assign(new Error("NotFound"), { name: "NotFound", $metadata: { httpStatusCode: 404 } });
        return { ContentLength: size };
      }
      case "PutObjectCommand":
        objects.set(key, sizeOf(input.Body) - (shortWrites.has(key) ? 1 : 0));
        contentTypes.set(key, String(input.ContentType));
        return { ETag: '"put"' };
      case "CreateMultipartUploadCommand":
        pending.set(key, { size: 0, contentType: String(input.ContentType) });
        return { UploadId: "upload" };
      case "UploadPartCommand":
        pending.get(key)!.size += sizeOf(input.Body);
        return { ETag: `"part-${input.PartNumber}"` };
      case "CompleteMultipartUploadCommand": {
        const entry = pending.get(key)!;
        objects.set(key, entry.size);
        contentTypes.set(key, entry.contentType);
        return { ETag: '"complete"', Location: "https://r2.invalid/x", Key: key, Bucket: input.Bucket };
      }
      case "AbortMultipartUploadCommand":
        pending.delete(key);
        return {};
      default:
        throw new Error(`lệnh R2 không mong đợi: ${command.constructor.name}`);
    }
  }) as never;
  return { client, objects, contentTypes, shortWrites };
}

// ---------------------------------------------------------------------------
// Dữ liệu DB
// ---------------------------------------------------------------------------

interface Fixture {
  courseId: string;
  versionId: string;
  cohortId: string;
  adminId: string;
  leadId: string;
  assistantId: string;
  twinAId: string;
  twinBId: string;
  sessionIds: string[];
}
let fx: Fixture;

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

interface RiengSeed {
  sessionId: string;
  uuid: string;
  fileId: string;
  loai?: string;
  status?: string;
  name?: string | null;
  ext?: string | null;
  fileSize?: number | null;
  firstFailedAgoSql?: string;
  nextAttemptSql?: string;
  attempts?: number;
  staffAlerted?: boolean;
}
async function insertRieng(seed: RiengSeed): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.zoom_recording_rieng
       (cohort_session_id, meeting_uuid, zoom_file_id, loai, status, ten_hien_thi, file_extension, file_size, attempts,
        first_failed_at, next_attempt_at, staff_alerted_at, r2_key, copied_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, ${seed.firstFailedAgoSql ?? "NULL"}, ${seed.nextAttemptSql ?? "NULL"}, ${seed.staffAlerted ? "now()" : "NULL"},
             CASE WHEN $5 = 'copied' THEN 'zoom-recordings/1/2/0123456789abcdef/rieng/chat/' || $3 || '.txt' ELSE NULL END,
             CASE WHEN $5 = 'copied' THEN now() ELSE NULL END)
     RETURNING id::text`,
    [seed.sessionId, seed.uuid, seed.fileId, seed.loai ?? "tieng_rieng", seed.status ?? "pending", seed.name ?? null, seed.ext ?? null, seed.fileSize ?? null, seed.attempts ?? 0],
  );
  return rows[0]!.id;
}

interface RiengRow {
  status: string;
  r2_key: string | null;
  loai: string;
  ten_hien_thi: string | null;
  nhan_su_user_id: string | null;
  file_extension: string | null;
  file_size: string | null;
  recording_type: string | null;
  recording_end: Date | null;
  attempts: number;
  last_error_code: string | null;
  next_attempt_at: Date | null;
  staff_alerted_at: Date | null;
}
async function riengRow(id: string): Promise<RiengRow> {
  return (
    await pool.query<RiengRow>(
      `SELECT status, r2_key, loai, ten_hien_thi, nhan_su_user_id::text, file_extension, file_size::text, recording_type, recording_end,
              attempts, last_error_code, next_attempt_at, staff_alerted_at FROM lop_hoc.zoom_recording_rieng WHERE id = $1`,
      [id],
    )
  ).rows[0]!;
}

before(async () => {
  const course = await pool.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Zoom rieng') RETURNING id", [`${marker}-course`]);
  const version = await pool.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $2) RETURNING id", [course.rows[0]!.id, `${marker}-v1`]);
  const cohort = await pool.query<{ id: string }>("INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, zoom_auto) VALUES ($1, $2, $3, 'Lớp file riêng', '2035-10-01', TRUE) RETURNING id", [course.rows[0]!.id, version.rows[0]!.id, `${marker}-C`]);
  const user = async (name: string, label: string): Promise<string> =>
    (await pool.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${marker}.${label}@example.invalid`, name])).rows[0]!.id;
  const admin = await user("Admin học vụ", "admin");
  const lead = await user("Nguyễn Văn Giảng", "lead");
  const assistant = await user("Trần Thị Trợ", "assistant");
  const twinA = await user("Lê Song Sinh", "twina");
  const twinB = await user("Lê Song Sinh", "twinb");
  await pool.query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, 'academic_admin')", [admin]);
  fx = { courseId: course.rows[0]!.id, versionId: version.rows[0]!.id, cohortId: cohort.rows[0]!.id, adminId: admin, leadId: lead, assistantId: assistant, twinAId: twinA, twinBId: twinB, sessionIds: [] };

  const foreign = await pool.query<{ n: string }>(
    `SELECT ((SELECT count(*) FROM lop_hoc.zoom_recording_files WHERE status IN ('pending', 'copying') OR (status = 'failed' AND next_attempt_at <= now()))
          + (SELECT count(*) FROM lop_hoc.zoom_recording_rieng WHERE status IN ('pending', 'copying') OR (status = 'failed' AND next_attempt_at <= now())))::text AS n`,
  );
  assert.equal(String(foreign.rows[0]!.n), "0", "DB test còn dòng chép đang chờ của test khác — job sẽ nhận nhầm; dọn trước khi chạy");
});

after(async () => {
  const users = [fx.adminId, fx.leadId, fx.assistantId, fx.twinAId, fx.twinBId];
  await pool.query("DELETE FROM he_thong.notifications WHERE user_id = ANY($1::bigint[])", [users]);
  await pool.query("DELETE FROM lop_hoc.zoom_recording_rieng WHERE cohort_session_id = ANY($1::bigint[])", [fx.sessionIds]);
  await pool.query("DELETE FROM lop_hoc.zoom_recording_files WHERE cohort_session_id = ANY($1::bigint[])", [fx.sessionIds]);
  await pool.query("DELETE FROM lop_hoc.session_staff WHERE cohort_session_id = ANY($1::bigint[])", [fx.sessionIds]);
  await pool.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [fx.sessionIds]);
  await pool.query("DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])", [users]);
  await pool.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [users]);
  await pool.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [fx.cohortId]);
  await pool.query("DELETE FROM lop_hoc.lessons WHERE curriculum_version_id = $1", [fx.versionId]);
  await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [fx.versionId]);
  await pool.query("DELETE FROM lop_hoc.courses WHERE id = $1", [fx.courseId]);
  await pool.end();
  await jobPool.end();
});

function harness(): { zoom: ReturnType<typeof fakeZoom>; r2: ReturnType<typeof fakeR2>; logs: string[]; deps: ZoomRecordingCopyDeps } {
  const zoom = fakeZoom();
  const r2 = fakeR2();
  const logs: string[] = [];
  const push = (...args: unknown[]): void => void logs.push(JSON.stringify(args));
  const logger = { info: push, warn: push, error: push, debug: () => undefined } as unknown as Logger;
  const deps: ZoomRecordingCopyDeps = {
    pool: jobPool,
    zoom: new ZoomClient({ accountId: "acct", clientId: "id", clientSecret: "secret", fetchFn: zoom.fetchFn }),
    store: createRecordingObjectStore(r2.client, "bucket", { partSizeBytes: 5 * 1024 * 1024, queueSize: 2 }),
    logger,
    retry: ZOOM_RECORDING_COPY_JOB.retry,
    reclaimAfterMs: ZOOM_RECORDING_COPY_JOB.reclaimAfterMs,
    copyTimeoutMs: 30_000,
    maxFilesPerTick: 10,
  };
  return { zoom, r2, logs, deps };
}

async function cohortRiengKeyBase(sessionId: string, uuid: string): Promise<string> {
  const { createHash } = await import("node:crypto");
  return `zoom-recordings/${fx.cohortId}/${sessionId}/${createHash("sha256").update(uuid).digest("hex").slice(0, 16)}/rieng`;
}

test("chép tiếng từng người và file riêng: vào …/rieng/<loại>/, đúng content-type, ghi tên hiển thị, đuôi, kích thước; không đụng bảng chung hay recording_r2_key", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const h = harness();
  h.zoom.meetings.set(uuid, {
    files: [
      { id: "tl-1", size: 300, ext: "json", recordingType: "timeline" },
      { id: "chat-1", size: 120, ext: "txt", recordingType: "chat_file" },
      { id: "sum-1", size: 50, ext: "json", recordingType: "summary", body: jsonBody(50) },
    ],
    participantAudio: [
      { id: "pa-1", size: 2048, ext: "m4a", name: "  Audio only - Học viên Hoa  " },
      { id: "pa-2", size: 1024, ext: "m4a", name: "Học viên Nam" },
    ],
  });
  const ids = {
    timeline: await insertRieng({ sessionId, uuid, fileId: "tl-1", loai: "timeline" }),
    chat: await insertRieng({ sessionId, uuid, fileId: "chat-1", loai: "chat" }),
    summary: await insertRieng({ sessionId, uuid, fileId: "sum-1", loai: "summary" }),
    pa1: await insertRieng({ sessionId, uuid, fileId: "pa-1" }),
    pa2: await insertRieng({ sessionId, uuid, fileId: "pa-2" }),
  };

  const summary = await copyDueRecordingFiles(h.deps);

  assert.deepEqual([summary.copied, summary.alreadyOnR2, summary.failed], [5, 0, 0]);
  const base = await cohortRiengKeyBase(sessionId, uuid);
  const expected: Record<string, [string, string, string]> = {
    timeline: [`${base}/timeline/tl-1.json`, "application/json", "300"],
    chat: [`${base}/chat/chat-1.txt`, "text/plain; charset=utf-8", "120"],
    summary: [`${base}/summary/sum-1.json`, "application/json", "50"],
    pa1: [`${base}/tieng-rieng/pa-1.m4a`, "audio/mp4", "2048"],
    pa2: [`${base}/tieng-rieng/pa-2.m4a`, "audio/mp4", "1024"],
  };
  for (const [name, id] of Object.entries(ids)) {
    const row = await riengRow(id);
    const [key, contentType, size] = expected[name]!;
    assert.equal(row.status, "copied", name);
    assert.equal(row.r2_key, key, name);
    assert.equal(row.file_size, size, name);
    assert.equal(h.r2.contentTypes.get(key), contentType, name);
    assert.equal(h.r2.objects.get(key), Number(size), name);
    assert.ok(row.recording_end !== null, `${name} ghi recording_end`);
  }
  const hoa = await riengRow(ids.pa1);
  assert.equal(hoa.ten_hien_thi, "Học viên Hoa", "tên hiển thị lưu đã cắt khoảng trắng");
  assert.equal(hoa.file_extension, "m4a");
  assert.equal(hoa.nhan_su_user_id, null, "không khớp nhân sự nào ⇒ để trống, không đoán");

  const common = await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM lop_hoc.zoom_recording_files WHERE cohort_session_id = $1", [sessionId]);
  assert.equal(common.rows[0]!.n, "0", "file riêng không bao giờ vào bảng chung");
  const session = await pool.query<{ recording_r2_key: string | null }>("SELECT recording_r2_key FROM lop_hoc.cohort_sessions WHERE id = $1", [sessionId]);
  assert.equal(session.rows[0]!.recording_r2_key, null, "file riêng không được đặt bản ghi của buổi");
  for (const entry of h.logs) {
    assert.ok(!/Hoa|Nam|DL-TOKEN|SECRET/.test(entry), "log không chứa tên hiển thị hay token");
  }
});

test("tên hiển thị khớp ĐÚNG MỘT nhân sự của buổi ⇒ gắn nhan_su_user_id; không khớp, hoặc khớp nhiều người ⇒ để trống", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  await pool.query("INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by) VALUES ($1, $2, 'lead', $3), ($1, $4, 'assistant', $3)", [sessionId, fx.leadId, fx.adminId, fx.assistantId]);
  await pool.query("INSERT INTO lop_hoc.trainer_assignments (cohort_id, trainer_id) VALUES ($1, $2), ($1, $3)", [fx.cohortId, fx.twinAId, fx.twinBId]);
  const h = harness();
  h.zoom.meetings.set(uuid, {
    files: [],
    participantAudio: [
      { id: "lead", size: 10, ext: "m4a", name: "Audio only -   nguyễn văn GIẢNG " },
      { id: "assistant", size: 10, ext: "m4a", name: "Trần Thị Trợ" },
      { id: "stranger", size: 10, ext: "m4a", name: "Nguyễn Văn Giảng 2" },
      { id: "twin", size: 10, ext: "m4a", name: "Lê Song Sinh" },
      { id: "nameless", size: 10, ext: "m4a" },
    ],
  });
  const ids: Record<string, string> = {};
  for (const fileId of ["lead", "assistant", "stranger", "twin", "nameless"]) ids[fileId] = await insertRieng({ sessionId, uuid, fileId });

  await copyDueRecordingFiles(h.deps);

  assert.equal((await riengRow(ids.lead!)).nhan_su_user_id, fx.leadId, "khớp hoa/thường và khoảng trắng");
  assert.equal((await riengRow(ids.assistant!)).nhan_su_user_id, fx.assistantId);
  assert.equal((await riengRow(ids.stranger!)).nhan_su_user_id, null, "tên gần giống nhưng không khớp nguyên chữ");
  assert.equal((await riengRow(ids.twin!)).nhan_su_user_id, null, "hai nhân sự trùng họ tên ⇒ không đoán");
  assert.equal((await riengRow(ids.nameless!)).nhan_su_user_id, null, "không có tên ⇒ để trống");
  await pool.query("DELETE FROM lop_hoc.trainer_assignments WHERE cohort_id = $1", [fx.cohortId]);
});

test("chạy lại an toàn: object đã có trên R2 đúng kích thước thì không tải lại; đã copied không bao giờ được nhận lại", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const h = harness();
  h.zoom.meetings.set(uuid, { files: [], participantAudio: [{ id: "pa-r", size: 64, ext: "m4a", name: "Người A" }] });
  const id = await insertRieng({ sessionId, uuid, fileId: "pa-r", ext: "m4a", fileSize: 64 });
  const key = `${await cohortRiengKeyBase(sessionId, uuid)}/tieng-rieng/pa-r.m4a`;
  h.r2.objects.set(key, 64);

  const first = await copyDueRecordingFiles(h.deps);
  assert.deepEqual([first.copied, first.alreadyOnR2, first.failed], [0, 1, 0]);
  assert.equal(h.zoom.downloads.size, 0, "không tải lại file đã nằm trên R2");
  assert.equal((await riengRow(id)).status, "copied");

  const second = await copyDueRecordingFiles(h.deps);
  assert.deepEqual([second.copied, second.alreadyOnR2, second.failed], [0, 0, 0], "dòng copied không được nhận lại");
});

test("tóm tắt AI: Zoom khai file_size lớn hơn byte thật, không gửi Content-Length ⇒ vẫn copied, file_size là số byte thật", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const h = harness();
  h.zoom.meetings.set(uuid, {
    files: [
      { id: "sum-big", size: 14176, ext: "json", recordingType: "summary", body: jsonBody(13613), contentLength: null },
      { id: "next-big", size: 6990, ext: "json", recordingType: "summary_next_steps", body: jsonBody(6715), contentLength: null },
    ],
    participantAudio: [],
  });
  const summaryId = await insertRieng({ sessionId, uuid, fileId: "sum-big", loai: "summary" });
  const nextId_ = await insertRieng({ sessionId, uuid, fileId: "next-big", loai: "summary_buoc_tiep" });

  const result = await copyDueRecordingFiles(h.deps);

  assert.deepEqual([result.copied, result.alreadyOnR2, result.failed], [2, 0, 0]);
  const base = await cohortRiengKeyBase(sessionId, uuid);
  for (const [id, key, size] of [
    [summaryId, `${base}/summary/sum-big.json`, 13613],
    [nextId_, `${base}/summary-buoc-tiep/next-big.json`, 6715],
  ] as const) {
    const row = await riengRow(id);
    assert.deepEqual([row.status, row.r2_key, row.file_size, row.last_error_code], ["copied", key, String(size), null]);
    assert.equal(h.r2.objects.get(key), size);
    assert.equal(h.r2.contentTypes.get(key), "application/json");
  }
});

test("tóm tắt AI đã lỗi r2_size_mismatch, object sẵn trên R2 ⇒ lượt sau tải lại, copied với file_size thật, xoá dấu vết lỗi", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const h = harness();
  h.zoom.meetings.set(uuid, { files: [{ id: "sum-old", size: 14176, ext: "json", recordingType: "summary", body: jsonBody(13613), contentLength: null }], participantAudio: [] });
  const id = await insertRieng({
    sessionId,
    uuid,
    fileId: "sum-old",
    loai: "summary",
    status: "failed",
    ext: "json",
    fileSize: 14176,
    attempts: 14,
    firstFailedAgoSql: "now() - interval '16 hours'",
    nextAttemptSql: "now() - interval '1 minute'",
  });
  await pool.query("UPDATE lop_hoc.zoom_recording_rieng SET last_error_code = 'r2_size_mismatch' WHERE id = $1", [id]);
  const key = `${await cohortRiengKeyBase(sessionId, uuid)}/summary/sum-old.json`;
  h.r2.objects.set(key, 13613);

  const result = await copyDueRecordingFiles(h.deps);

  assert.deepEqual([result.copied, result.alreadyOnR2, result.failed], [1, 0, 0]);
  assert.equal(h.zoom.downloads.get("sum-old"), 1, "kích thước Zoom khai không tin được ⇒ tải lại, không nhận object sẵn có theo con số đó");
  const row = await riengRow(id);
  assert.deepEqual([row.status, row.r2_key, row.file_size, row.last_error_code, row.next_attempt_at], ["copied", key, "13613", null, null]);
  assert.equal(h.r2.objects.get(key), 13613);
});

test("tóm tắt AI: object trên R2 sau khi đẩy khác số byte đã tải ⇒ r2_size_mismatch, không copied", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const h = harness();
  h.zoom.meetings.set(uuid, { files: [{ id: "sum-r2", size: 900, ext: "json", recordingType: "summary", body: jsonBody(800), contentLength: null }], participantAudio: [] });
  const id = await insertRieng({ sessionId, uuid, fileId: "sum-r2", loai: "summary" });
  h.r2.shortWrites.add(`${await cohortRiengKeyBase(sessionId, uuid)}/summary/sum-r2.json`);

  const result = await copyDueRecordingFiles(h.deps);

  assert.deepEqual([result.copied, result.failed], [0, 1]);
  const row = await riengRow(id);
  assert.deepEqual([row.status, row.last_error_code, row.r2_key], ["failed", "r2_size_mismatch", null]);
  await pool.query("UPDATE lop_hoc.zoom_recording_rieng SET status = 'copied', r2_key = 'zoom-recordings/1/2/0123456789abcdef/rieng/chat/x.txt' WHERE id = $1", [id]);
});

test("phủ định: timeline, chat, tiếng riêng vẫn chốt theo file_size Zoom khai; tóm tắt AI cắt cụt, rỗng, Content-Length lệch, quá trần đều hỏng", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const h = harness();
  h.zoom.meetings.set(uuid, {
    files: [
      { id: "tl-short", size: 300, ext: "json", recordingType: "timeline", body: Buffer.alloc(290, 7), contentLength: null },
      { id: "chat-short", size: 120, ext: "txt", recordingType: "chat_file", body: Buffer.alloc(110, 7), contentLength: null },
      { id: "tl-cl", size: 300, ext: "json", recordingType: "timeline", body: Buffer.alloc(290, 7) },
      { id: "sum-cut", size: 500, ext: "json", recordingType: "summary", body: jsonBody(500).slice(0, 400), contentLength: null },
      { id: "sum-empty", size: 500, ext: "json", recordingType: "summary", body: "", contentLength: null },
      { id: "sum-cl", size: 500, ext: "json", recordingType: "summary", body: jsonBody(480), contentLength: 999 },
      { id: "sum-huge", size: 500, ext: "json", recordingType: "summary", body: Buffer.alloc(16 * 1024 * 1024 + 1, 32), contentLength: null },
    ],
    participantAudio: [{ id: "pa-short", size: 64, ext: "m4a", name: "Người B", body: Buffer.alloc(60, 7), contentLength: null }],
  });
  const expected: Record<string, [string, string, boolean]> = {
    "tl-short": ["timeline", "r2_size_mismatch", true],
    "chat-short": ["chat", "r2_size_mismatch", true],
    "tl-cl": ["timeline", "zoom_size_mismatch", true],
    "pa-short": ["tieng_rieng", "r2_size_mismatch", true],
    "sum-cut": ["summary", "zoom_bad_json", true],
    "sum-empty": ["summary", "zoom_empty_body", true],
    "sum-cl": ["summary", "zoom_size_mismatch", true],
    "sum-huge": ["summary", "zoom_file_too_large", false],
  };
  const ids: Record<string, string> = {};
  for (const [fileId, [loai]] of Object.entries(expected)) ids[fileId] = await insertRieng({ sessionId, uuid, fileId, loai });

  const result = await copyDueRecordingFiles(h.deps);

  assert.deepEqual([result.copied, result.alreadyOnR2, result.failed], [0, 0, 8]);
  const base = await cohortRiengKeyBase(sessionId, uuid);
  for (const [fileId, [, code, retries]] of Object.entries(expected)) {
    const row = await riengRow(ids[fileId]!);
    assert.deepEqual([row.status, row.last_error_code, row.r2_key], ["failed", code, null], fileId);
    assert.equal(row.next_attempt_at !== null, retries, `${fileId}: thử lại = ${retries}`);
  }
  for (const fileId of ["sum-cut", "sum-empty", "sum-cl", "sum-huge"]) {
    assert.equal(h.r2.objects.get(`${base}/summary/${fileId}.json`), undefined, `${fileId}: hỏng trước khi đẩy, không có object trên R2`);
  }
  await pool.query("UPDATE lop_hoc.zoom_recording_rieng SET status = 'copied', r2_key = 'zoom-recordings/1/2/0123456789abcdef/rieng/chat/x.txt' WHERE id = ANY($1::bigint[])", [Object.values(ids)]);
});

test("lỗi: Zoom 404 là lỗi cuối; thiếu file trong danh sách thì thử lại; mã lỗi chỉ là enum, không có tên hiển thị", async () => {
  const sessionId = await newSession();
  const goneUuid = nextId("gone");
  const missingUuid = nextId("missing");
  const h = harness();
  h.zoom.meetings.set(missingUuid, { files: [], participantAudio: [{ id: "other", size: 1, ext: "m4a", name: "Bí Mật Tên" }] });
  const gone = await insertRieng({ sessionId, uuid: goneUuid, fileId: "g-1", name: "Bí Mật Tên" });
  const missing = await insertRieng({ sessionId, uuid: missingUuid, fileId: "not-listed", name: "Bí Mật Tên" });

  const summary = await copyDueRecordingFiles(h.deps);

  assert.equal(summary.failed, 2);
  const goneRow = await riengRow(gone);
  assert.deepEqual([goneRow.status, goneRow.last_error_code, goneRow.next_attempt_at, goneRow.attempts], ["failed", "zoom_gone", null, 1]);
  const missingRow = await riengRow(missing);
  assert.deepEqual([missingRow.status, missingRow.last_error_code, missingRow.attempts], ["failed", "zoom_file_missing", 1]);
  assert.ok(missingRow.next_attempt_at !== null, "zoom_file_missing còn được thử lại");
  for (const entry of h.logs) assert.ok(!/Bí Mật Tên/.test(entry), "log không chứa tên hiển thị");
});

test("thứ tự nhận việc: file chung đang chờ được nhận trước file riêng; không file nào chờ ⇒ undefined", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const rieng = await insertRieng({ sessionId, uuid, fileId: "o-r", loai: "chat" });
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status) VALUES ($1, $2, 'o-c', 'MP4', 'pending') RETURNING id::text",
    [sessionId, uuid],
  );
  const h = harness();

  const first = await claimNextWork(h.deps);
  assert.equal(first?.kind, "chung");
  assert.equal(first?.file.id, rows[0]!.id);
  const second = await claimNextWork(h.deps);
  assert.equal(second?.kind, "rieng");
  assert.equal(second?.file.id, rieng);
  assert.equal(await claimNextWork(h.deps), undefined);
  await pool.query("UPDATE lop_hoc.zoom_recording_files SET status = 'copied', r2_key = 'k/o-c' WHERE id = $1", [rows[0]!.id]);
  await pool.query("UPDATE lop_hoc.zoom_recording_rieng SET status = 'copied', r2_key = 'zoom-recordings/1/2/0123456789abcdef/rieng/chat/o-r.txt' WHERE id = $1", [rieng]);
});

test("khoá R2 dựng đúng: băm meeting_uuid như bản ghi chung, thư mục theo loại, từ chối zoom_file_id lạ", () => {
  const base = { cohortId: "7", cohortSessionId: "9", baiVietId: null, meetingUuid: "abc", loai: "summary_buoc_tiep" as const };
  assert.match(riengKeyOf({ ...base, zoomFileId: "ok_1-2" }, "json")!, /^zoom-recordings\/7\/9\/[0-9a-f]{16}\/rieng\/summary-buoc-tiep\/ok_1-2\.json$/);
  assert.equal(riengKeyOf({ ...base, zoomFileId: "../x" }, "json"), null);
  assert.equal(riengKeyOf({ ...base, zoomFileId: "a/b" }, "json"), null);
  assert.equal(riengKeyOf({ ...base, zoomFileId: "ok" }, "../x"), null);
});

test("cảnh báo chép lỗi quá hạn và đếm sức khoẻ áp cho cả file riêng; thông báo không mang tên hiển thị; mỗi file một lần", async () => {
  const sessionId = await newSession();
  const uuid = nextId("uuid");
  const id = await insertRieng({ sessionId, uuid, fileId: "late-1", status: "failed", name: "Tên Cá Nhân", attempts: 3, firstFailedAgoSql: "now() - interval '30 hours'", nextAttemptSql: "now() + interval '1 hour'" });
  const fresh = await insertRieng({ sessionId, uuid, fileId: "late-2", status: "failed", attempts: 1, firstFailedAgoSql: "now() - interval '1 hour'", nextAttemptSql: "now() + interval '1 hour'" });

  const health = await jobPool.connect().then(async (client) => {
    try {
      return await countCopyHealth(client, 24 * 3_600_000);
    } finally {
      client.release();
    }
  });
  assert.ok(health.overdue >= 1 && health.failed >= 2, "đếm cả file riêng");

  const first = await alertOverdueFiles(jobPool, { alertAfterMs: 24 * 3_600_000 });
  assert.equal(first.alerted, 1);
  assert.notEqual((await riengRow(id)).staff_alerted_at, null);
  assert.equal((await riengRow(fresh)).staff_alerted_at, null, "chưa quá 24 giờ thì chưa báo");
  const notices = await pool.query<{ title: string; body: string; data_json: Record<string, unknown> }>(
    "SELECT title, body, data_json FROM he_thong.notifications WHERE user_id = $1 AND type = 'zoom.recording_copy_overdue'",
    [fx.adminId],
  );
  assert.equal(notices.rows.length, 1);
  assert.ok(!/Tên Cá Nhân/.test(JSON.stringify(notices.rows[0])), "thông báo không mang tên hiển thị");
  assert.equal(notices.rows[0]!.data_json.cohort_session_id, Number(sessionId));

  const second = await alertOverdueFiles(jobPool, { alertAfterMs: 24 * 3_600_000 });
  assert.equal(second.alerted, 0, "mỗi file báo một lần");
  await pool.query("UPDATE lop_hoc.zoom_recording_rieng SET status = 'copied', r2_key = 'zoom-recordings/1/2/0123456789abcdef/rieng/chat/x.txt' WHERE id = ANY($1::bigint[])", [[id, fresh]]);
});

test("quyền thật của hnca_worker_user: chép được, không DELETE, không sửa loai / cohort_session_id / zoom_file_id", async () => {
  const sessionId = await newSession();
  const id = await insertRieng({ sessionId, uuid: nextId("uuid"), fileId: "perm-1", status: "copied" });
  const client = await jobPool.connect();
  try {
    await assert.rejects(() => client.query("DELETE FROM lop_hoc.zoom_recording_rieng WHERE id = $1", [id]), /permission denied/);
    await assert.rejects(() => client.query("UPDATE lop_hoc.zoom_recording_rieng SET loai = 'chat' WHERE id = $1", [id]), /permission denied/);
    await assert.rejects(() => client.query("UPDATE lop_hoc.zoom_recording_rieng SET cohort_session_id = cohort_session_id WHERE id = $1", [id]), /permission denied/);
    await assert.rejects(() => client.query("UPDATE lop_hoc.zoom_recording_rieng SET zoom_file_id = 'x' WHERE id = $1", [id]), /permission denied/);
    await client.query("UPDATE lop_hoc.zoom_recording_rieng SET attempts = attempts WHERE id = $1", [id]);
  } finally {
    client.release();
  }
});
