// Quét lại danh sách file Zoom (`.ai/DC-zoom-tu-luu-chat-tom-tat.md`) — DB thật dưới role `hnca_worker_user`, `ZoomClient` THẬT
// với `fetch` giả, `S3Client` THẬT với `send` giả. Trọng tâm: lượt quét chỉ xếp hàng file RIÊNG vào `zoom_recording_rieng` (cả
// của buổi học lẫn bài video), không bao giờ thêm dòng `zoom_recording_files`; nhịp quét có trần; 404 đóng lượt họp, 429 dừng nhịp.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import "dotenv/config";
import { S3Client } from "@aws-sdk/client-s3";
import { ZoomClient } from "@hnca/zoom-client";
import { Pool } from "pg";
import type { Logger } from "pino";
import { ZOOM_RECORDING_COPY_JOB } from "../../config/constants.js";
import { alertOverdueFiles, copyDueRecordingFiles, type ZoomRecordingCopyDeps } from "./zoom-recording-copy.service.js";
import { createRecordingObjectStore } from "./zoom-recording-copy.store.js";
import { QUET_DB_WRITE_ERROR, quetDueMeetings, type ZoomRecordingQuetDeps } from "./zoom-recording-quet.service.js";

const connectionString = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*(?:\?|$)/i.test(connectionString)) throw new Error("zoom-recording-quet integration requires DATABASE_URL for a test database");
const pool = new Pool({ connectionString });
const jobPool = new Pool({ connectionString: process.env.TEST_HNCA_WORKER_USER_URL ?? connectionString });

const DL_TOKEN = "DL-TOKEN-SECRET-VALUE";
const marker = `zq_${randomUUID().slice(0, 8)}`;
let seq = 0;
const nextId = (label: string): string => `${marker}-${label}-${++seq}`;

// ---------------------------------------------------------------------------
// Zoom giả: danh sách file theo meeting (hoặc mã HTTP), đếm lượt gọi danh sách, tải được file có trong danh sách
// ---------------------------------------------------------------------------

interface FakeFile {
  id: string;
  type: string;
  size: number;
  ext?: string;
  recordingType?: string;
}
interface FakeMeeting {
  files: FakeFile[];
  participantAudio: Array<{ id: string; size: number; name: string }>;
}

function fakeZoom(): { meetings: Map<string, FakeMeeting | number>; listCalls: Map<string, number>; fetchFn: typeof fetch } {
  const meetings = new Map<string, FakeMeeting | number>();
  const listCalls = new Map<string, number>();
  const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchFn: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "zoom.us") return json(200, { access_token: "s2s-token", expires_in: 3600 });
    const list = /^\/v2\/meetings\/(.+)\/recordings$/.exec(url.pathname);
    if (url.hostname === "api.zoom.us" && list) {
      const uuid = decodeURIComponent(decodeURIComponent(list[1]!));
      listCalls.set(uuid, (listCalls.get(uuid) ?? 0) + 1);
      const meeting = meetings.get(uuid);
      if (meeting === undefined) return json(404, { code: 3301 });
      if (typeof meeting === "number") return json(meeting, { code: meeting });
      return json(200, {
        download_access_token: DL_TOKEN,
        recording_files: meeting.files.map((file) => ({
          id: file.id,
          file_type: file.type,
          file_extension: file.ext,
          file_size: file.size,
          recording_type: file.recordingType,
          recording_start: "2026-12-15T12:00:00Z",
          recording_end: "2026-12-15T14:00:00Z",
          download_url: `https://us06web.zoom.us/rec/download/${file.id}`,
        })),
        participant_audio_files: meeting.participantAudio.map((audio) => ({
          id: audio.id,
          file_type: "M4A",
          file_extension: "M4A",
          file_name: audio.name,
          file_size: audio.size,
          recording_start: "2026-12-15T12:00:00Z",
          recording_end: "2026-12-15T14:00:00Z",
          download_url: `https://us06web.zoom.us/rec/download/${audio.id}`,
        })),
      });
    }
    const download = /^\/rec\/download\/(.+)$/.exec(url.pathname);
    if (url.hostname === "us06web.zoom.us" && download) {
      if (url.searchParams.get("access_token") !== DL_TOKEN) return new Response("no", { status: 401 });
      const all = [...meetings.values()].flatMap((m) => (typeof m === "number" ? [] : [...m.files, ...m.participantAudio]));
      const file = all.find((f) => f.id === download[1]);
      if (!file) return new Response("gone", { status: 404 });
      // Tóm tắt AI của Zoom là JSON; loại khác là byte bất kỳ đúng kích thước liệt kê.
      const body = "type" in file && file.type === "SUMMARY" ? Buffer.from(`{"a":"${"x".repeat(file.size - 8)}"}`) : Buffer.alloc(file.size, 7);
      return new Response(new Uint8Array(body), { status: 200, headers: { "content-length": String(file.size) } });
    }
    return new Response("unexpected", { status: 500 });
  };
  return { meetings, listCalls, fetchFn };
}

function fakeR2(): { client: S3Client; objects: Map<string, number> } {
  const client = new S3Client({ region: "auto", endpoint: "https://r2.invalid", credentials: { accessKeyId: "a", secretAccessKey: "b" } });
  const objects = new Map<string, number>();
  const sizeOf = (body: unknown): number => (body instanceof Uint8Array ? body.byteLength : Buffer.byteLength(String(body)));
  client.send = (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
    const key = String(command.input.Key);
    switch (command.constructor.name) {
      case "HeadObjectCommand": {
        const size = objects.get(key);
        if (size === undefined) throw Object.assign(new Error("NotFound"), { name: "NotFound", $metadata: { httpStatusCode: 404 } });
        return { ContentLength: size };
      }
      case "PutObjectCommand":
        objects.set(key, sizeOf(command.input.Body));
        return { ETag: '"put"' };
      default:
        throw new Error(`lệnh R2 không mong đợi: ${command.constructor.name}`);
    }
  }) as never;
  return { client, objects };
}

interface Harness {
  zoom: ReturnType<typeof fakeZoom>;
  r2: ReturnType<typeof fakeR2>;
  logs: string[];
  quet: ZoomRecordingQuetDeps;
  copy: ZoomRecordingCopyDeps;
}

function harness(): Harness {
  const zoom = fakeZoom();
  const r2 = fakeR2();
  const logs: string[] = [];
  const push = (...args: unknown[]): void => void logs.push(JSON.stringify(args));
  const logger = { info: push, warn: push, error: push, debug: () => undefined } as unknown as Logger;
  const client = new ZoomClient({ accountId: "acct", clientId: "id", clientSecret: "secret", fetchFn: zoom.fetchFn });
  return {
    zoom,
    r2,
    logs,
    quet: {
      pool: jobPool,
      zoom: client,
      logger,
      retry: ZOOM_RECORDING_COPY_JOB.retry,
      quetSauMs: ZOOM_RECORDING_COPY_JOB.quetSauMs,
      // Rộng hơn số lượt họp của DB test chung: lượt họp của test khác (Zoom giả trả 404) không chiếm chỗ của test này.
      maxQuetPerTick: 500,
      quetWindowDays: ZOOM_RECORDING_COPY_JOB.quetWindowDays,
    },
    copy: {
      pool: jobPool,
      zoom: client,
      store: createRecordingObjectStore(r2.client, "bucket", { partSizeBytes: 5 * 1024 * 1024, queueSize: 2 }),
      logger,
      retry: ZOOM_RECORDING_COPY_JOB.retry,
      reclaimAfterMs: ZOOM_RECORDING_COPY_JOB.reclaimAfterMs,
      copyTimeoutMs: 30_000,
      maxFilesPerTick: 20,
    },
  };
}

// ---------------------------------------------------------------------------
// Dữ liệu DB
// ---------------------------------------------------------------------------

interface Fixture {
  courseId: string;
  versionId: string;
  cohortId: string;
  adminId: string;
  sessionIds: string[];
  baiIds: string[];
  uuids: string[];
}
let fx: Fixture;

/**
 * Buổi học có một dòng MP4 đã chép ở `zoom_recording_files`; `recording_start` = now() - `startAgoSql` (mặc định 30 phút: mốc quét
 * đầu +1 giờ chưa tới, test tự đưa tới hạn bằng `makeDue`).
 */
async function newSessionMeeting(startAgoSql = "interval '30 minutes'"): Promise<{ sessionId: string; uuid: string }> {
  const order = fx.sessionIds.length + 1;
  const lesson = await pool.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [fx.versionId, order, `Buổi ${order}`]);
  const session = await pool.query<{ id: string }>(
    "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid) VALUES ($1, $2, now(), 120, $3) RETURNING id::text",
    [fx.cohortId, lesson.rows[0]!.id, `${nextId("s")}@test.invalid`],
  );
  const sessionId = session.rows[0]!.id;
  fx.sessionIds.push(sessionId);
  const uuid = nextId("uuid");
  fx.uuids.push(uuid);
  await pool.query(
    `INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at, recording_start)
     VALUES ($1, $2, $3, 'MP4', 'copied', 'zoom-recordings/' || $3 || '.mp4', now(), now() - ${startAgoSql})`,
    [sessionId, uuid, nextId("mp4")],
  );
  return { sessionId, uuid };
}

/** Bài video đã nhập từ Zoom, MP4 đã chép; `recording_start` = now() - `startAgoSql`. */
async function newVideoMeeting(startAgoSql = "interval '30 minutes'", ngayGhiAgoSql = "interval '30 minutes'"): Promise<{ baiId: string; uuid: string }> {
  const bai = await pool.query<{ id: string }>(
    "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, loai) VALUES ($1, $2, 'Video mentor quét', '', 'video') RETURNING id::text",
    [`${marker.replace(/_/g, "-")}-v-${++seq}`, fx.adminId],
  );
  const baiId = bai.rows[0]!.id;
  fx.baiIds.push(baiId);
  const uuid = nextId("vuuid");
  fx.uuids.push(uuid);
  await pool.query(
    `INSERT INTO lop_hoc.bai_viet_video (bai_viet_id, nguon, meeting_uuid, ngay_ghi, xu_ly, da_bao_ghi_hinh)
     VALUES ($1, 'zoom', $2, now() - ${ngayGhiAgoSql}, 'da_chep', true)`,
    [baiId, uuid],
  );
  await pool.query(
    `INSERT INTO lop_hoc.zoom_recording_files (bai_viet_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at, recording_start)
     VALUES ($1, $2, $3, 'MP4', 'copied', 'zoom-recordings/thu-vien/x/' || $3 || '.mp4', now(), now() - ${startAgoSql})`,
    [baiId, uuid, nextId("vmp4")],
  );
  return { baiId, uuid };
}

interface RiengRow {
  id: string;
  zoom_file_id: string;
  loai: string;
  cohort_session_id: string | null;
  bai_viet_id: string | null;
  status: string;
  r2_key: string | null;
  ten_hien_thi: string | null;
  file_extension: string | null;
}
async function riengRows(uuid: string): Promise<RiengRow[]> {
  return (
    await pool.query<RiengRow>(
      `SELECT id::text, zoom_file_id, loai, cohort_session_id::text, bai_viet_id::text, status, r2_key, ten_hien_thi, file_extension
         FROM lop_hoc.zoom_recording_rieng WHERE meeting_uuid = $1 ORDER BY zoom_file_id`,
      [uuid],
    )
  ).rows;
}

interface QuetRow {
  lan_quet: number;
  moc_ghi: Date;
  quet_tiep_luc: Date | null;
  xong_luc: Date | null;
  ket_thuc: string | null;
  loi_lien_tiep: number;
  last_error_code: string | null;
}
async function quetRow(uuid: string): Promise<QuetRow | undefined> {
  return (
    await pool.query<QuetRow>(
      "SELECT lan_quet, moc_ghi, quet_tiep_luc, xong_luc, ket_thuc, loi_lien_tiep, last_error_code FROM lop_hoc.zoom_recording_quet WHERE meeting_uuid = $1",
      [uuid],
    )
  ).rows[0];
}

/** Ảnh chụp `zoom_recording_files` của cả DB test: lượt quét không được thêm, sửa hay xoá dòng nào. */
async function filesSnapshot(): Promise<string> {
  const { rows } = await pool.query<{ snap: string | null }>(
    "SELECT string_agg(id::text || ':' || zoom_file_id || ':' || file_type || ':' || status || ':' || updated_at::text, ',' ORDER BY id) AS snap FROM lop_hoc.zoom_recording_files",
  );
  return rows[0]!.snap ?? "";
}

/** Dòng quét của lượt họp tới hạn ngay, xếp trước mọi lượt họp khác của DB test (`minute` giữ thứ tự giữa các lượt họp của test). */
async function makeDue(uuid: string, minute = 0): Promise<void> {
  await pool.query("UPDATE lop_hoc.zoom_recording_quet SET quet_tiep_luc = '2000-01-01T00:00:00Z'::timestamptz + make_interval(mins => $2) WHERE meeting_uuid = $1", [uuid, minute]);
}

const uuidHash = (uuid: string): string => createHash("sha256").update(uuid).digest("hex").slice(0, 16);

before(async () => {
  const course = await pool.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Zoom quét') RETURNING id::text", [`${marker}-course`]);
  const version = await pool.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $2) RETURNING id::text", [course.rows[0]!.id, `${marker}-v1`]);
  const cohort = await pool.query<{ id: string }>(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, 'Lớp quét', CURRENT_DATE) RETURNING id::text",
    [course.rows[0]!.id, version.rows[0]!.id, `${marker}-C`],
  );
  const admin = await pool.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Admin quét') RETURNING id::text", [`${marker}.admin@example.invalid`]);
  await pool.query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, 'academic_admin')", [admin.rows[0]!.id]);
  fx = { courseId: course.rows[0]!.id, versionId: version.rows[0]!.id, cohortId: cohort.rows[0]!.id, adminId: admin.rows[0]!.id, sessionIds: [], baiIds: [], uuids: [] };

  const foreign = await pool.query<{ n: string }>(
    `SELECT ((SELECT count(*) FROM lop_hoc.zoom_recording_files WHERE status IN ('pending', 'copying') OR (status = 'failed' AND next_attempt_at <= now()))
          + (SELECT count(*) FROM lop_hoc.zoom_recording_rieng WHERE status IN ('pending', 'copying') OR (status = 'failed' AND next_attempt_at <= now())))::text AS n`,
  );
  assert.equal(String(foreign.rows[0]!.n), "0", "DB test còn dòng chép đang chờ của test khác — job sẽ nhận nhầm; dọn trước khi chạy");
});

after(async () => {
  await pool.query("DELETE FROM he_thong.notifications WHERE user_id = $1", [fx.adminId]);
  await pool.query("DELETE FROM lop_hoc.zoom_recording_quet WHERE meeting_uuid = ANY($1::text[])", [fx.uuids]);
  await pool.query("DELETE FROM lop_hoc.zoom_recording_rieng WHERE meeting_uuid = ANY($1::text[])", [fx.uuids]);
  await pool.query("DELETE FROM lop_hoc.zoom_recording_files WHERE meeting_uuid = ANY($1::text[])", [fx.uuids]);
  await pool.query("DELETE FROM lop_hoc.bai_viet_video WHERE bai_viet_id = ANY($1::bigint[])", [fx.baiIds]);
  await pool.query("DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [fx.baiIds]);
  await pool.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [fx.sessionIds]);
  await pool.query("DELETE FROM he_thong.user_roles WHERE user_id = $1", [fx.adminId]);
  await pool.query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [fx.adminId]);
  await pool.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [fx.cohortId]);
  await pool.query("DELETE FROM lop_hoc.lessons WHERE curriculum_version_id = $1", [fx.versionId]);
  await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [fx.versionId]);
  await pool.query("DELETE FROM lop_hoc.courses WHERE id = $1", [fx.courseId]);
  await pool.end();
  await jobPool.end();
});

// ---------------------------------------------------------------------------
// Buổi học
// ---------------------------------------------------------------------------

test("SUMMARY không có trong webhook, xuất hiện ở lượt quét sau ⇒ có dòng summary + summary_buoc_tiep của buổi; quét lại không nhân dòng", async () => {
  const { sessionId, uuid } = await newSessionMeeting("interval '30 minutes'");
  // Webhook đã xếp chat của buổi.
  await pool.query("INSERT INTO lop_hoc.zoom_recording_rieng (cohort_session_id, meeting_uuid, zoom_file_id, loai, status) VALUES ($1, $2, 'chat-1', 'chat', 'pending')", [sessionId, uuid]);
  const h = harness();
  h.zoom.meetings.set(uuid, { files: [{ id: "chat-1", type: "CHAT", size: 40, ext: "txt", recordingType: "chat_file" }], participantAudio: [] });

  await quetDueMeetings(h.quet);
  const opened = await quetRow(uuid);
  assert.ok(opened, "lượt họp có bản ghi được mở dòng quét");
  assert.equal(opened.lan_quet, 0, "mốc đầu là +1 giờ sau recording_start, chưa tới");
  assert.equal(opened.quet_tiep_luc!.getTime() - opened.moc_ghi.getTime(), 3_600_000);
  assert.equal(h.zoom.listCalls.get(uuid), undefined, "chưa tới hạn thì không gọi Zoom");

  const moc = opened.moc_ghi.getTime();
  await makeDue(uuid);
  await quetDueMeetings({ ...h.quet, now: () => new Date(moc + 3_600_000 + 1000) });
  assert.equal(h.zoom.listCalls.get(uuid), 1);
  assert.deepEqual((await riengRows(uuid)).map((r) => r.zoom_file_id), ["chat-1"], "chat đã có dòng: không nhân");
  const afterFirst = (await quetRow(uuid))!;
  assert.equal(afterFirst.lan_quet, 1);
  assert.equal(afterFirst.quet_tiep_luc!.getTime() - moc, 6 * 3_600_000, "mốc kế là +6 giờ");

  // Zoom xử lý xong tóm tắt AI sau đó.
  h.zoom.meetings.set(uuid, {
    files: [
      { id: "chat-1", type: "CHAT", size: 40, ext: "txt", recordingType: "chat_file" },
      { id: "sum-1", type: "SUMMARY", size: 9144, ext: "JSON", recordingType: "summary" },
      { id: "sum-next-1", type: "SUMMARY", size: 2450, ext: "json", recordingType: "summary_next_steps" },
    ],
    participantAudio: [],
  });
  await makeDue(uuid);
  await quetDueMeetings(h.quet);
  const rows = await riengRows(uuid);
  assert.deepEqual(
    rows.map((r) => [r.zoom_file_id, r.loai, r.cohort_session_id, r.bai_viet_id, r.status, r.file_extension]),
    [
      ["chat-1", "chat", sessionId, null, "pending", null],
      ["sum-1", "summary", sessionId, null, "pending", "json"],
      ["sum-next-1", "summary_buoc_tiep", sessionId, null, "pending", "json"],
    ],
  );

  await makeDue(uuid);
  await quetDueMeetings(h.quet);
  assert.equal((await riengRows(uuid)).length, 3, "quét lại không nhân dòng");
  assert.equal((await quetRow(uuid))!.lan_quet, 3);
  await pool.query("UPDATE lop_hoc.zoom_recording_rieng SET status = 'copied', r2_key = 'zoom-recordings/1/2/0123456789abcdef/rieng/chat/x.txt' WHERE meeting_uuid = $1", [uuid]);
});

test("H2: listing có MP4/M4A/TRANSCRIPT/CC lạ ⇒ zoom_recording_files không đổi; file riêng (timeline, tiếng từng người) vẫn được xếp", async () => {
  const { sessionId, uuid } = await newSessionMeeting();
  const h = harness();
  h.zoom.meetings.set(uuid, {
    files: [
      { id: "mp4-new", type: "MP4", size: 5000, ext: "mp4", recordingType: "shared_screen_with_speaker_view" },
      { id: "m4a-new", type: "M4A", size: 300, ext: "m4a", recordingType: "audio_only" },
      { id: "tr-new", type: "TRANSCRIPT", size: 30, ext: "vtt", recordingType: "audio_transcript" },
      { id: "cc-new", type: "CC", size: 30, ext: "vtt", recordingType: "closed_caption" },
      { id: "csv-new", type: "CSV", size: 30, ext: "csv" },
      { id: "tl-new", type: "TIMELINE", size: 300, ext: "json", recordingType: "timeline" },
    ],
    participantAudio: [{ id: "pa-new", size: 2048, name: "Audio only - Học viên Hoa" }],
  });
  await quetDueMeetings(h.quet);
  await makeDue(uuid);
  const before = await filesSnapshot();
  await quetDueMeetings(h.quet);
  assert.equal(h.zoom.listCalls.get(uuid), 1);
  assert.equal(await filesSnapshot(), before, "lượt quét không thêm/sửa dòng nào của zoom_recording_files");
  const rows = await riengRows(uuid);
  assert.deepEqual(rows.map((r) => [r.zoom_file_id, r.loai, r.cohort_session_id]), [
    ["pa-new", "tieng_rieng", sessionId],
    ["tl-new", "timeline", sessionId],
  ]);
  assert.equal(rows[0]!.ten_hien_thi, "Học viên Hoa");
  assert.equal(rows[0]!.file_extension, "m4a");
  await pool.query("UPDATE lop_hoc.zoom_recording_rieng SET status = 'copied', r2_key = 'zoom-recordings/1/2/0123456789abcdef/rieng/chat/x.txt' WHERE meeting_uuid = $1", [uuid]);
});

// ---------------------------------------------------------------------------
// Bài video
// ---------------------------------------------------------------------------

test("bài video: lượt quét xếp dòng riêng có bai_viet_id; job chép đưa lên thu-vien/<băm>/rieng/<loại>/ và đánh copied", async () => {
  const { baiId, uuid } = await newVideoMeeting();
  const h = harness();
  h.zoom.meetings.set(uuid, {
    files: [
      { id: "vsum-1", type: "SUMMARY", size: 118, ext: "json", recordingType: "summary" },
      { id: "vsum-next-1", type: "SUMMARY", size: 19, ext: "json", recordingType: "summary_next_steps" },
      { id: "vchat-1", type: "CHAT", size: 24, ext: "txt", recordingType: "chat_file" },
      { id: "vtl-1", type: "TIMELINE", size: 32, ext: "json", recordingType: "timeline" },
    ],
    participantAudio: [],
  });
  await quetDueMeetings(h.quet);
  await makeDue(uuid);
  await quetDueMeetings(h.quet);
  const queued = await riengRows(uuid);
  assert.equal(queued.length, 4);
  for (const row of queued) {
    assert.equal(row.bai_viet_id, baiId);
    assert.equal(row.cohort_session_id, null);
    assert.equal(row.status, "pending");
  }

  const summary = await copyDueRecordingFiles(h.copy);
  assert.equal(summary.copied, 4, JSON.stringify(h.logs));
  const base = `zoom-recordings/thu-vien/${uuidHash(uuid)}/rieng`;
  assert.deepEqual(
    (await riengRows(uuid)).map((r) => [r.zoom_file_id, r.status, r.r2_key]),
    [
      ["vchat-1", "copied", `${base}/chat/vchat-1.txt`],
      ["vsum-1", "copied", `${base}/summary/vsum-1.json`],
      ["vsum-next-1", "copied", `${base}/summary-buoc-tiep/vsum-next-1.json`],
      ["vtl-1", "copied", `${base}/timeline/vtl-1.json`],
    ],
  );
  assert.equal(h.r2.objects.get(`${base}/summary/vsum-1.json`), 118);
});

test("H7: file riêng của bài video chép lỗi quá 24 giờ, hoặc chưa chép khi đã gần hạn Zoom xoá ⇒ báo admin học vụ một lần, thông báo mang bai_viet_id", async () => {
  const loiLau = await newVideoMeeting();
  const sapHet = await newVideoMeeting("interval '28 days'", "interval '28 days'");
  const moi = await newVideoMeeting();
  const insert = async (baiId: string, uuid: string, fileId: string, failedAgo: string | null): Promise<string> =>
    (
      await pool.query<{ id: string }>(
        `INSERT INTO lop_hoc.zoom_recording_rieng (bai_viet_id, meeting_uuid, zoom_file_id, loai, status, attempts, first_failed_at, next_attempt_at)
         VALUES ($1, $2, $3, 'summary', $4, $5, ${failedAgo === null ? "NULL" : `now() - interval '${failedAgo}'`}, now() + interval '1 hour')
         RETURNING id::text`,
        [baiId, uuid, fileId, failedAgo === null ? "pending" : "failed", failedAgo === null ? 0 : 3],
      )
    ).rows[0]!.id;
  const a = await insert(loiLau.baiId, loiLau.uuid, "late-sum", "30 hours");
  const b = await insert(sapHet.baiId, sapHet.uuid, "old-sum", null);
  const c = await insert(moi.baiId, moi.uuid, "fresh-sum", "1 hour");

  const first = await alertOverdueFiles(jobPool, { alertAfterMs: ZOOM_RECORDING_COPY_JOB.alertAfterMs });
  assert.ok(first.alerted >= 2);
  const alerted = await pool.query<{ id: string; alerted: boolean }>(
    "SELECT id::text, staff_alerted_at IS NOT NULL AS alerted FROM lop_hoc.zoom_recording_rieng WHERE id = ANY($1::bigint[]) ORDER BY id",
    [[a, b, c]],
  );
  assert.deepEqual(Object.fromEntries(alerted.rows.map((r) => [r.id, r.alerted])), { [a]: true, [b]: true, [c]: false });
  const notes = await pool.query<{ title: string; data_json: { bai_viet_id?: number; days_left: number; cohort_session_id?: number } }>(
    `SELECT title, data_json FROM he_thong.notifications
      WHERE user_id = $1 AND type = 'zoom.recording_copy_overdue' AND data_json->>'bai_viet_id' = ANY($2::text[])
      ORDER BY (data_json->>'bai_viet_id')::bigint`,
    [fx.adminId, [loiLau.baiId, sapHet.baiId, moi.baiId]],
  );
  assert.deepEqual(notes.rows.map((n) => n.data_json.bai_viet_id), [Number(loiLau.baiId), Number(sapHet.baiId)]);
  for (const n of notes.rows) {
    assert.match(n.title, /video Tài liệu/);
    assert.equal(n.data_json.cohort_session_id, undefined);
  }
  assert.equal(notes.rows[1]!.data_json.days_left, 2, "sắp hết: 30 - 28 ngày kể từ ngày ghi");

  const second = await alertOverdueFiles(jobPool, { alertAfterMs: ZOOM_RECORDING_COPY_JOB.alertAfterMs });
  assert.equal(second.alerted, 0, "mỗi file báo một lần");
  await pool.query("UPDATE lop_hoc.zoom_recording_rieng SET status = 'copied', r2_key = 'zoom-recordings/thu-vien/0123456789abcdef/rieng/summary/x.json' WHERE id = ANY($1::bigint[])", [[a, b, c]]);
});

// ---------------------------------------------------------------------------
// Nhịp quét: trần, 404, 429, lỗi khác
// ---------------------------------------------------------------------------

test("Zoom 404 (bản ghi đã xoá) ⇒ đóng zoom_gone, không cảnh báo, các nhịp sau không gọi Zoom nữa", async () => {
  const { uuid } = await newSessionMeeting();
  const h = harness();
  await quetDueMeetings(h.quet);
  await makeDue(uuid);
  const summary = await quetDueMeetings(h.quet);
  assert.ok(summary.gone >= 1);
  const row = (await quetRow(uuid))!;
  assert.equal(row.ket_thuc, "zoom_gone");
  assert.equal(row.quet_tiep_luc, null);
  assert.notEqual(row.xong_luc, null);
  assert.equal(h.zoom.listCalls.get(uuid), 1);
  await quetDueMeetings(h.quet);
  assert.equal(h.zoom.listCalls.get(uuid), 1, "đã đóng thì không gọi Zoom nữa");
  assert.ok(!h.logs.some((l) => l.includes(uuid)), "log không mang meeting_uuid");
});

test("hết lượt: bản ghi cũ (mọi mốc đã qua) được quét đúng một lần rồi đóng het_luot; bản ghi quá 30 ngày không mở dòng quét", async () => {
  const cu = await newSessionMeeting("interval '10 days'");
  const quaHan = await newSessionMeeting("interval '31 days'");
  const h = harness();
  h.zoom.meetings.set(cu.uuid, { files: [{ id: "old-sum", type: "SUMMARY", size: 10, ext: "json", recordingType: "summary" }], participantAudio: [] });
  h.zoom.meetings.set(quaHan.uuid, { files: [], participantAudio: [] });
  await quetDueMeetings(h.quet);
  assert.equal(await quetRow(quaHan.uuid), undefined, "ngoài cửa sổ 30 ngày: không mở dòng");
  assert.equal(h.zoom.listCalls.get(cu.uuid), 1, "mốc đầu đã qua ⇒ quét ngay");
  const row = (await quetRow(cu.uuid))!;
  assert.deepEqual([row.lan_quet, row.ket_thuc, row.quet_tiep_luc], [1, "het_luot", null]);
  assert.deepEqual((await riengRows(cu.uuid)).map((r) => r.loai), ["summary"]);
  await quetDueMeetings(h.quet);
  assert.equal(h.zoom.listCalls.get(cu.uuid), 1, "hết lượt thì không gọi Zoom nữa");
  assert.equal(h.zoom.listCalls.get(quaHan.uuid), undefined);
  await pool.query("UPDATE lop_hoc.zoom_recording_rieng SET status = 'copied', r2_key = 'zoom-recordings/1/2/0123456789abcdef/rieng/chat/x.txt' WHERE meeting_uuid = $1", [cu.uuid]);
});

test("trần nhịp: một lượt họp gọi Zoom tối đa 5 lần (+1 giờ, +6 giờ, +24 giờ, +72 giờ, +7 ngày) rồi đóng het_luot", async () => {
  const { uuid } = await newSessionMeeting("interval '30 minutes'");
  const h = harness();
  h.zoom.meetings.set(uuid, { files: [], participantAudio: [] });
  await quetDueMeetings(h.quet);
  const moc = (await quetRow(uuid))!.moc_ghi.getTime();
  const steps = [3_600_000, 6 * 3_600_000, 24 * 3_600_000, 72 * 3_600_000, 7 * 86_400_000];
  for (const [i, offset] of steps.entries()) {
    await makeDue(uuid);
    await quetDueMeetings({ ...h.quet, now: () => new Date(moc + offset + 1000) });
    const row = (await quetRow(uuid))!;
    assert.equal(row.lan_quet, i + 1);
    if (i < steps.length - 1) assert.equal(row.quet_tiep_luc!.getTime(), moc + steps[i + 1]!);
    else assert.deepEqual([row.ket_thuc, row.quet_tiep_luc], ["het_luot", null]);
  }
  assert.equal(h.zoom.listCalls.get(uuid), 5);
});

test("429 ⇒ dừng nhịp: không gọi lượt họp sau, không tính là lỗi, dời giờ quét; lỗi khác ⇒ để lượt sau thử, tăng loi_lien_tiep, không ghi URL/token vào log", async () => {
  const bi429 = await newSessionMeeting();
  const sau = await newSessionMeeting();
  const h = harness();
  h.zoom.meetings.set(bi429.uuid, 429);
  h.zoom.meetings.set(sau.uuid, { files: [], participantAudio: [] });
  await quetDueMeetings(h.quet);
  await makeDue(bi429.uuid, 0);
  await makeDue(sau.uuid, 1);
  const summary = await quetDueMeetings(h.quet);
  assert.ok(summary.pausedUntil instanceof Date);
  assert.equal(h.zoom.listCalls.get(bi429.uuid), 1);
  assert.equal(h.zoom.listCalls.get(sau.uuid), undefined, "429 dừng nhịp: lượt họp sau chưa gọi");
  const paused = (await quetRow(bi429.uuid))!;
  assert.deepEqual([paused.lan_quet, paused.loi_lien_tiep, paused.ket_thuc], [0, 0, null]);
  assert.ok(paused.quet_tiep_luc!.getTime() > Date.now(), "dời giờ quét ra tương lai");

  h.zoom.meetings.set(bi429.uuid, 503);
  await makeDue(bi429.uuid, 0);
  const failed = await quetDueMeetings(h.quet);
  assert.equal(failed.pausedUntil, undefined);
  assert.equal(h.zoom.listCalls.get(sau.uuid), 1, "lỗi một lượt họp không chặn lượt sau");
  const row = (await quetRow(bi429.uuid))!;
  assert.deepEqual([row.lan_quet, row.loi_lien_tiep, row.ket_thuc], [0, 1, null]);
  assert.match(row.last_error_code ?? "", /^[A-Za-z0-9_.:-]{1,64}$/);
  assert.ok(row.quet_tiep_luc!.getTime() > Date.now(), "để lượt sau thử");
  assert.ok(h.logs.length > 0);
  for (const line of h.logs) assert.ok(!/https?:|DL-TOKEN|access_token|uuid/.test(line), `log không mang URL/token/uuid: ${line}`);
});

/**
 * Pool của worker, nhưng câu INSERT file riêng của lượt họp `uuid` ném lỗi như khi DB hỏng giữa chừng (hết thời gian câu lệnh,
 * mất kết nối). Mọi câu khác chạy thật dưới role worker.
 */
function poolFailingRiengInsertOf(uuid: string): Pool {
  return {
    connect: async () => {
      const client = await jobPool.connect();
      return new Proxy(client, {
        get(target, prop) {
          if (prop === "query") {
            return (sql: unknown, params?: unknown[]) => {
              if (typeof sql === "string" && sql.includes("INSERT INTO lop_hoc.zoom_recording_rieng") && params?.[2] === uuid) {
                return Promise.reject(Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }));
              }
              return target.query(sql as string, params);
            };
          }
          const value: unknown = Reflect.get(target, prop, target);
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
    },
  } as unknown as Pool;
}

test("lỗi DB khi xếp hàng một lượt họp ⇒ chỉ lượt họp đó ghi lỗi + dời giờ, lượt họp sau trong cùng nhịp vẫn được quét; nhịp sau lượt họp lỗi tự hồi", async () => {
  const a = await newSessionMeeting();
  const b = await newSessionMeeting();
  const h = harness();
  const listing = (id: string): FakeMeeting => ({ files: [{ id, type: "SUMMARY", size: 10, ext: "json", recordingType: "summary" }], participantAudio: [] });
  h.zoom.meetings.set(a.uuid, listing("a-sum"));
  h.zoom.meetings.set(b.uuid, listing("b-sum"));
  await quetDueMeetings(h.quet);
  await makeDue(a.uuid, 0);
  await makeDue(b.uuid, 1);

  const summary = await quetDueMeetings({ ...h.quet, pool: poolFailingRiengInsertOf(a.uuid) });
  assert.ok(summary.failed >= 1);
  assert.equal(h.zoom.listCalls.get(a.uuid), 1);
  assert.equal(h.zoom.listCalls.get(b.uuid), 1, "lượt họp xếp sau vẫn được quét trong cùng nhịp");
  const rowA = (await quetRow(a.uuid))!;
  assert.deepEqual([rowA.lan_quet, rowA.loi_lien_tiep, rowA.last_error_code, rowA.ket_thuc], [0, 1, QUET_DB_WRITE_ERROR, null]);
  assert.ok(rowA.quet_tiep_luc!.getTime() > Date.now(), "dời giờ: không gọi Zoom lại ngay nhịp sau");
  assert.deepEqual(await riengRows(a.uuid), [], "transaction lỗi đã rollback, không xếp nửa chừng");
  assert.equal((await quetRow(b.uuid))!.lan_quet, 1);
  assert.deepEqual((await riengRows(b.uuid)).map((r) => r.zoom_file_id), ["b-sum"]);
  for (const line of h.logs) assert.ok(!/https?:|DL-TOKEN|access_token|uuid|statement timeout/.test(line), `log chỉ mang mã ngắn: ${line}`);

  await quetDueMeetings(h.quet);
  assert.equal(h.zoom.listCalls.get(a.uuid), 1, "chưa tới giờ thử lại thì không gọi Zoom");
  await makeDue(a.uuid, 0);
  await quetDueMeetings(h.quet);
  const healed = (await quetRow(a.uuid))!;
  assert.deepEqual([healed.lan_quet, healed.loi_lien_tiep, healed.last_error_code], [1, 0, null]);
  assert.deepEqual((await riengRows(a.uuid)).map((r) => r.zoom_file_id), ["a-sum"]);
  await pool.query("UPDATE lop_hoc.zoom_recording_rieng SET status = 'copied', r2_key = 'zoom-recordings/1/2/0123456789abcdef/rieng/summary/x.json' WHERE meeting_uuid = ANY($1::text[])", [[a.uuid, b.uuid]]);
});

test("lỗi mãi tới quá hạn Zoom giữ bản ghi ⇒ đóng het_han", async () => {
  const { uuid } = await newSessionMeeting("interval '29 days'");
  const h = harness();
  h.zoom.meetings.set(uuid, 500);
  await quetDueMeetings(h.quet);
  await makeDue(uuid);
  await quetDueMeetings({ ...h.quet, now: () => new Date(Date.now() + 2 * 86_400_000) });
  const row = (await quetRow(uuid))!;
  assert.deepEqual([row.ket_thuc, row.quet_tiep_luc], ["het_han", null]);
  assert.notEqual(row.last_error_code, null);
});

// ---------------------------------------------------------------------------
// Quyền thật của worker
// ---------------------------------------------------------------------------

test("quyền thật của hnca_worker_user: không DELETE bảng quét, không sửa meeting_uuid/chủ/moc_ghi; không sửa bai_viet_id của dòng riêng", async () => {
  const { uuid } = await newVideoMeeting();
  const h = harness();
  h.zoom.meetings.set(uuid, { files: [{ id: "perm-sum", type: "SUMMARY", size: 10, ext: "json", recordingType: "summary" }], participantAudio: [] });
  await quetDueMeetings(h.quet);
  await makeDue(uuid);
  await quetDueMeetings(h.quet);
  const client = await jobPool.connect();
  try {
    await assert.rejects(() => client.query("DELETE FROM lop_hoc.zoom_recording_quet WHERE meeting_uuid = $1", [uuid]), /permission denied/);
    for (const col of ["meeting_uuid", "cohort_session_id", "bai_viet_id", "moc_ghi"]) {
      await assert.rejects(() => client.query(`UPDATE lop_hoc.zoom_recording_quet SET ${col} = ${col} WHERE meeting_uuid = $1`, [uuid]), /permission denied/, col);
    }
    await assert.rejects(() => client.query("UPDATE lop_hoc.zoom_recording_rieng SET bai_viet_id = bai_viet_id WHERE meeting_uuid = $1", [uuid]), /permission denied/);
    await client.query("UPDATE lop_hoc.zoom_recording_quet SET loi_lien_tiep = loi_lien_tiep WHERE meeting_uuid = $1", [uuid]);
  } finally {
    client.release();
  }
  await pool.query("UPDATE lop_hoc.zoom_recording_rieng SET status = 'copied', r2_key = 'zoom-recordings/thu-vien/0123456789abcdef/rieng/summary/x.json' WHERE meeting_uuid = $1", [uuid]);
});
