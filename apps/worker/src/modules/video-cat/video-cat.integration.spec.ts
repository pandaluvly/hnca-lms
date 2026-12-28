// Job cắt đầu/cuối video buổi học — DB thật (migration 081), chạy bằng role `hnca_worker_user` khi có
// `TEST_HNCA_WORKER_USER_URL` để quyền ghi trong test là quyền thật của production. R2, AI và ffmpeg giả (trong RAM),
// trừ ca cuối dùng ffmpeg THẬT trên một video nhỏ sinh tại chỗ để đo khung cắt thực tế.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import "dotenv/config";
import { Pool } from "pg";
import type { Logger } from "pino";
import { VIDEO_CAT_JOB } from "../../config/constants.js";
import type { KetQuaAi, TimMocAi } from "./video-cat.ai.js";
import { ffmpegTools, MediaError, type MediaTools } from "./video-cat.media.js";
import { chayNhip, DEM_CUOI_GIAY, DEM_DAU_GIAY, khoaBanCat, type VideoCatDeps } from "./video-cat.service.js";
import type { VideoCatStore } from "./video-cat.store.js";

const connectionString = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*(?:\?|$)/i.test(connectionString)) throw new Error("video-cat integration requires DATABASE_URL for a test database");
const pool = new Pool({ connectionString });
const jobPool = new Pool({ connectionString: process.env.TEST_HNCA_WORKER_USER_URL ?? connectionString });

const marker = `vc_${randomUUID().slice(0, 8)}`;
let seq = 0;

const THOI_LUONG = 3 * 3600 + 600; // file gốc 3 giờ 10 phút
const VTT = [
  "WEBVTT",
  "",
  "00:00:05.000 --> 00:00:09.000",
  "Người A: chuyện riêng trước giờ học",
  "",
  "00:10:40.500 --> 00:10:44.000",
  "Người B: Chào cả lớp, mình bắt đầu buổi học nhé",
  "",
  "02:59:50.000 --> 03:00:01.200",
  "Người B: Cảm ơn cả lớp, hẹn gặp buổi sau",
  "",
  "03:05:00.000 --> 03:05:03.000",
  "Người A: chuyện riêng sau giờ học",
  "",
].join("\n");

// ---------------------------------------------------------------------------
// Giả lập R2 / ffmpeg / AI
// ---------------------------------------------------------------------------

interface FakeStore extends VideoCatStore {
  objects: Map<string, { size: number; text?: string }>;
  uploads: string[];
  downloads: string[];
}

function fakeStore(): FakeStore {
  const objects = new Map<string, { size: number; text?: string }>();
  const store: FakeStore = {
    objects,
    uploads: [],
    downloads: [],
    async headSize(key) {
      return objects.get(key)?.size ?? null;
    },
    async getText(key) {
      const object = objects.get(key);
      if (object?.text === undefined) throw Object.assign(new Error("not found"), { $metadata: { httpStatusCode: 404 } });
      return object.text;
    },
    async signedGetUrl(key) {
      return `https://r2.invalid/${key}?sig=SECRET`;
    },
    async downloadToFile(key, path) {
      store.downloads.push(key);
      await writeFile(path, "goc");
    },
    async uploadFile(key) {
      store.uploads.push(key);
      objects.set(key, { size: 42 });
    },
  };
  return store;
}

interface FakeMedia extends MediaTools {
  cuts: Array<{ tuGiay: number; denGiay: number | null }>;
  fail?: string;
}

/** ffmpeg giả: mỗi file gốc dài `THOI_LUONG`; keyframe mỗi 4 giây ⇒ mốc đầu thực tế lùi về bội số 4 gần nhất. */
function fakeMedia(): FakeMedia {
  const media: FakeMedia = {
    cuts: [],
    async probeDuration() {
      return THOI_LUONG;
    },
    async cut(_input, _output, khung) {
      if (media.fail) throw new MediaError(media.fail);
      media.cuts.push(khung);
      const tuGiay = Math.floor(khung.tuGiay / 4) * 4;
      const den = khung.denGiay ?? THOI_LUONG;
      return { tuGiay, thoiLuongGiay: den - tuGiay };
    },
  };
  return media;
}

function fakeAi(result: KetQuaAi | Error): TimMocAi & { calls: number; prompts: string[] } {
  const fn = (async (input: Parameters<TimMocAi>[0]) => {
    fn.calls += 1;
    fn.prompts.push(input.loiThoaiDau + "\n" + input.loiThoaiCuoi);
    if (result instanceof Error) throw result;
    return result;
  }) as unknown as TimMocAi & { calls: number; prompts: string[] };
  fn.calls = 0;
  fn.prompts = [];
  return fn;
}

const AI_RO: KetQuaAi = { dau: { giay: 640, chacChan: "cao" }, cuoi: { giay: 10_790, chacChan: "cao" } };

interface LogSink {
  entries: string[];
}
function sinkLogger(sink: LogSink): Logger {
  const push = (...args: unknown[]): void => void sink.entries.push(JSON.stringify(args));
  return { info: push, warn: push, error: push, debug: () => undefined } as unknown as Logger;
}

function deps(over: Partial<VideoCatDeps> & { logs?: LogSink } = {}): VideoCatDeps {
  return {
    pool: jobPool,
    store: over.store ?? fakeStore(),
    media: over.media ?? fakeMedia(),
    timMocAi: "timMocAi" in over ? over.timMocAi : fakeAi(AI_RO),
    logger: sinkLogger(over.logs ?? { entries: [] }),
    config: VIDEO_CAT_JOB,
    tuMo: over.tuMo ?? false,
    freeBytes: over.freeBytes ?? (async () => Number.MAX_SAFE_INTEGER),
  };
}

// ---------------------------------------------------------------------------
// Dữ liệu
// ---------------------------------------------------------------------------

interface Fixture {
  courseId: string;
  versionId: string;
  cohortId: string;
  adminId: string;
  sessionIds: string[];
}
let fx: Fixture;

async function newSession(): Promise<string> {
  const order = fx.sessionIds.length + 1;
  const lesson = await pool.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [fx.versionId, order, `Buổi ${order}`]);
  const session = await pool.query<{ id: string }>(
    "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid) VALUES ($1, $2, '2035-10-08T12:30:00Z', 180, $3) RETURNING id",
    [fx.cohortId, lesson.rows[0]!.id, `${marker}-${++seq}@test.invalid`],
  );
  fx.sessionIds.push(session.rows[0]!.id);
  return session.rows[0]!.id;
}

async function insertFile(
  store: FakeStore | undefined,
  seed: { sessionId: string; uuid?: string; type: string; status?: string; start?: string; recordingType?: string; text?: string; copiedAgoSql?: string },
): Promise<{ id: string; key: string }> {
  const fileId = `${marker}-f${++seq}`;
  const status = seed.status ?? "copied";
  const key = `zoom-recordings/${fx.cohortId}/${seed.sessionId}/h/${fileId}.${seed.type === "MP4" ? "mp4" : "vtt"}`;
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.zoom_recording_files
       (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at, recording_start, recording_type, file_size)
     VALUES ($1, $2, $3, $4, $5, CASE WHEN $5 = 'copied' THEN $6 END,
             CASE WHEN $5 = 'copied' THEN ${seed.copiedAgoSql ?? "now()"} END, $7::timestamptz, $8, 1000)
     RETURNING id::text`,
    [seed.sessionId, seed.uuid ?? `${marker}-u-${seed.sessionId}`, fileId, seed.type, status, key, seed.start ?? "2035-10-08T12:20:00Z", seed.recordingType ?? (seed.type === "MP4" ? "shared_screen_with_speaker_view" : "audio_transcript")],
  );
  if (store && status === "copied") store.objects.set(key, { size: 1000, text: seed.text });
  return { id: rows[0]!.id, key };
}

interface CatRow {
  trang_thai: string;
  so_doan_ghi: number | null;
  thoi_luong_dau_giay: string | null;
  de_xuat_dau_giay: string | null;
  de_xuat_cuoi_giay: string | null;
  chac_chan_dau: string | null;
  cau_dau: string | null;
  cau_cuoi: string | null;
  ly_do_khong_ro: string[];
  duyet_dau_giay: string | null;
  duyet_cuoi_giay: string | null;
  tu_dong: boolean;
  mo_luc: Date | null;
  attempts: number;
  next_attempt_at: Date | null;
  last_error_code: string | null;
}
async function catRow(sessionId: string): Promise<CatRow | undefined> {
  return (
    await pool.query<CatRow>(
      `SELECT trang_thai, so_doan_ghi, thoi_luong_dau_giay::text, de_xuat_dau_giay::text, de_xuat_cuoi_giay::text, chac_chan_dau,
              cau_dau, cau_cuoi, ly_do_khong_ro, duyet_dau_giay::text, duyet_cuoi_giay::text, tu_dong, mo_luc, attempts,
              next_attempt_at, last_error_code
         FROM lop_hoc.zoom_video_cat WHERE cohort_session_id = $1`,
      [sessionId],
    )
  ).rows[0];
}

/** Buổi đủ file (MP4 + TRANSCRIPT đã chép) ở `tim_moc`, các buổi khác của test đã xong việc. */
async function buoiSanSang(store: FakeStore, text = VTT): Promise<{ sessionId: string; mp4: { id: string; key: string } }> {
  const sessionId = await newSession();
  const mp4 = await insertFile(store, { sessionId, type: "MP4" });
  await insertFile(store, { sessionId, type: "TRANSCRIPT", text });
  return { sessionId, mp4 };
}

/** Đưa mọi buổi khác của test về trạng thái không còn việc, để job chỉ giành buổi đang xét. */
async function donBuoiKhac(keep: string): Promise<void> {
  await pool.query(
    `UPDATE lop_hoc.zoom_video_cat SET trang_thai = 'bo_qua', mo_luc = now()
      WHERE cohort_session_id = ANY($1::bigint[]) AND cohort_session_id <> $2 AND trang_thai <> 'bo_qua'`,
    [fx.sessionIds, keep],
  );
}

before(async () => {
  const course = await pool.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Cắt video') RETURNING id", [`${marker}-course`]);
  const version = await pool.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $2) RETURNING id", [course.rows[0]!.id, `${marker}-v1`]);
  const cohort = await pool.query<{ id: string }>("INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, 'Lớp cắt video', '2035-10-01') RETURNING id", [course.rows[0]!.id, version.rows[0]!.id, `${marker}-C`]);
  const admin = await pool.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Admin học vụ') RETURNING id", [`${marker}.admin@example.invalid`]);
  await pool.query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, 'academic_admin')", [admin.rows[0]!.id]);
  fx = { courseId: course.rows[0]!.id, versionId: version.rows[0]!.id, cohortId: cohort.rows[0]!.id, adminId: admin.rows[0]!.id, sessionIds: [] };

  const foreign = await pool.query<{ n: string }>(
    `SELECT ((SELECT count(*) FROM lop_hoc.zoom_video_cat WHERE trang_thai IN ('cho_file', 'tim_moc', 'dang_tim', 'cho_cat', 'dang_cat'))
           + (SELECT count(DISTINCT f.cohort_session_id) FROM lop_hoc.zoom_recording_files f
               WHERE f.file_type = 'MP4' AND f.status = 'copied' AND f.cohort_session_id IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM lop_hoc.zoom_video_cat c WHERE c.cohort_session_id = f.cohort_session_id)))::text AS n`,
  );
  assert.equal(foreign.rows[0]!.n, "0", "DB test còn buổi của test khác đang chờ cắt — job sẽ nhận nhầm; dọn trước khi chạy");
});

after(async () => {
  await pool.query("DELETE FROM he_thong.notifications WHERE user_id = $1", [fx.adminId]);
  await pool.query("DELETE FROM lop_hoc.zoom_video_cat_file WHERE cohort_session_id = ANY($1::bigint[])", [fx.sessionIds]);
  await pool.query("DELETE FROM lop_hoc.zoom_video_cat WHERE cohort_session_id = ANY($1::bigint[])", [fx.sessionIds]);
  await pool.query("DELETE FROM lop_hoc.zoom_recording_files WHERE cohort_session_id = ANY($1::bigint[])", [fx.sessionIds]);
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
// Mở hồ sơ, chờ đủ file
// ---------------------------------------------------------------------------

test("mở hồ sơ khi MP4 chép xong; chờ ở cho_file khi còn file đang chép, sang tìm mốc khi đủ lời thoại", async () => {
  const store = fakeStore();
  const sessionId = await newSession();
  await donBuoiKhac(sessionId);
  await insertFile(store, { sessionId, type: "MP4" });
  await insertFile(store, { sessionId, type: "TRANSCRIPT", status: "pending" });
  const ai = fakeAi(AI_RO);
  await chayNhip(deps({ store, timMocAi: ai }));
  assert.equal((await catRow(sessionId))?.trang_thai, "cho_file", "lời thoại còn đang chép thì chưa tìm mốc");
  assert.equal(ai.calls, 0);

  await pool.query("UPDATE lop_hoc.zoom_recording_files SET status = 'copied', copied_at = now(), r2_key = 'zoom-recordings/x/' || zoom_file_id || '.vtt' WHERE cohort_session_id = $1 AND file_type = 'TRANSCRIPT'", [sessionId]);
  const vtt = await pool.query<{ r2_key: string }>("SELECT r2_key FROM lop_hoc.zoom_recording_files WHERE cohort_session_id = $1 AND file_type = 'TRANSCRIPT'", [sessionId]);
  store.objects.set(vtt.rows[0]!.r2_key, { size: 10, text: VTT });
  await chayNhip(deps({ store, timMocAi: ai }));
  assert.equal((await catRow(sessionId))?.trang_thai, "cho_duyet");
  assert.equal(ai.calls, 1);
});

test("buổi chưa có lời thoại: chờ tới khi MP4 chép quá 3 giờ rồi xin duyệt với lý do không có lời thoại", async () => {
  const store = fakeStore();
  const sessionId = await newSession();
  await donBuoiKhac(sessionId);
  await insertFile(store, { sessionId, type: "MP4" });
  const ai = fakeAi(AI_RO);
  await chayNhip(deps({ store, timMocAi: ai }));
  assert.equal((await catRow(sessionId))?.trang_thai, "cho_file");
  await pool.query("UPDATE lop_hoc.zoom_recording_files SET copied_at = now() - interval '3 hours 1 minute' WHERE cohort_session_id = $1", [sessionId]);
  await chayNhip(deps({ store, timMocAi: ai }));
  const row = await catRow(sessionId);
  assert.equal(row?.trang_thai, "cho_duyet");
  assert.deepEqual(row?.ly_do_khong_ro, ["khong_co_loi_thoai"]);
  assert.equal(row?.de_xuat_dau_giay, null);
  assert.equal(ai.calls, 0, "không có lời thoại thì không gọi AI");
});

// ---------------------------------------------------------------------------
// Tìm mốc
// ---------------------------------------------------------------------------

test("mốc rõ nhưng chế độ luôn hỏi: chờ duyệt, mốc lùi/giãn đệm, câu tại mốc lấy từ VTT, không có mốc duyệt", async () => {
  const store = fakeStore();
  const { sessionId } = await buoiSanSang(store);
  await donBuoiKhac(sessionId);
  const logs: LogSink = { entries: [] };
  const ai = fakeAi(AI_RO);
  await chayNhip(deps({ store, timMocAi: ai, logs }));
  const row = await catRow(sessionId);
  assert.equal(row?.trang_thai, "cho_duyet");
  assert.deepEqual(row?.ly_do_khong_ro, ["che_do_luon_hoi"]);
  assert.equal(Number(row?.de_xuat_dau_giay), 640 - DEM_DAU_GIAY);
  assert.equal(Number(row?.de_xuat_cuoi_giay), Math.ceil(10_801.2) + DEM_CUOI_GIAY);
  assert.equal(row?.cau_dau, "Người B: Chào cả lớp, mình bắt đầu buổi học nhé");
  assert.equal(row?.cau_cuoi, "Người B: Cảm ơn cả lớp, hẹn gặp buổi sau");
  assert.equal(row?.duyet_dau_giay, null);
  assert.equal(row?.tu_dong, false);
  assert.equal(Number(row?.thoi_luong_dau_giay), THOI_LUONG);
  assert.equal(row?.so_doan_ghi, 1);
  // AI chỉ nhận 20 phút đầu và 20 phút cuối: câu riêng lúc 00:00:05 có (trong 20 phút đầu), cue giữa buổi không có.
  assert.match(ai.prompts[0]!, /\[640\] Người B: Chào cả lớp/);
  const all = logs.entries.join("\n");
  assert.doesNotMatch(all, /Chào cả lớp|chuyện riêng|SECRET/, "log không được chứa lời thoại hay URL ký");
});

test("mốc rõ và bật tự mở: cắt theo mốc đề xuất, ghi khung THỰC TẾ (keyframe) rồi mở cho học viên", async () => {
  const store = fakeStore();
  const media = fakeMedia();
  const { sessionId, mp4 } = await buoiSanSang(store);
  await donBuoiKhac(sessionId);
  await chayNhip(deps({ store, media, tuMo: true }));
  let row = await catRow(sessionId);
  // Tìm mốc và cắt chạy trong cùng một nhịp.
  assert.equal(row?.trang_thai, "da_mo");
  assert.equal(row?.tu_dong, true);
  assert.equal(Number(row?.duyet_dau_giay), 638);
  assert.ok(row?.mo_luc instanceof Date);
  assert.deepEqual(media.cuts, [{ tuGiay: 638, denGiay: 10_805 }]);
  const file = (await pool.query<{ recording_file_id: string; r2_key: string; tu_giay: string; den_giay: string | null }>(
    "SELECT recording_file_id::text, r2_key, tu_giay::text, den_giay::text FROM lop_hoc.zoom_video_cat_file WHERE cohort_session_id = $1",
    [sessionId],
  )).rows;
  assert.equal(file.length, 1);
  assert.equal(file[0]!.recording_file_id, mp4.id);
  assert.equal(Number(file[0]!.tu_giay), 636, "mốc đầu thực tế là keyframe ≤ 638");
  assert.equal(Number(file[0]!.den_giay), 10_805);
  assert.equal(file[0]!.r2_key, khoaBanCat(mp4.key, { tuGiay: 638, denGiay: 10_805 }));
  assert.deepEqual(store.uploads, [file[0]!.r2_key]);
  row = await catRow(sessionId);
  assert.equal(row?.last_error_code, null);
});

test("AI không chắc / mốc AI không trùng cue nào / AI lỗi / không có khoá AI ⇒ đều chờ duyệt, không bao giờ tự mở", async () => {
  const cases: Array<{ ai: TimMocAi | undefined; expect: string[] }> = [
    { ai: fakeAi({ dau: { giay: 640, chacChan: "trung_binh" }, cuoi: AI_RO.cuoi }), expect: ["ai_khong_chac_dau"] },
    { ai: fakeAi({ dau: { giay: 641, chacChan: "cao" }, cuoi: AI_RO.cuoi }), expect: ["khong_thay_moc_dau"] },
    { ai: fakeAi({ dau: AI_RO.dau, cuoi: { giay: null, chacChan: "thap" } }), expect: ["khong_thay_moc_cuoi"] },
    { ai: fakeAi(new Error("boom")), expect: ["ai_loi"] },
    { ai: undefined, expect: ["ai_loi"] },
  ];
  for (const item of cases) {
    const store = fakeStore();
    const { sessionId } = await buoiSanSang(store);
    await donBuoiKhac(sessionId);
    await chayNhip(deps({ store, timMocAi: item.ai, tuMo: true }));
    const row = await catRow(sessionId);
    assert.equal(row?.trang_thai, "cho_duyet", JSON.stringify(item.expect));
    assert.deepEqual(row?.ly_do_khong_ro, item.expect);
    assert.equal(row?.tu_dong, false);
    assert.equal(row?.duyet_dau_giay, null);
  }
});

test("buổi nhiều đoạn ghi: luôn chờ duyệt dù AI chắc chắn và bật tự mở; mốc đầu ở phần 1, mốc cuối ở phần cuối", async () => {
  const store = fakeStore();
  const sessionId = await newSession();
  await donBuoiKhac(sessionId);
  await insertFile(store, { sessionId, type: "MP4", start: "2035-10-08T12:20:00Z" });
  await insertFile(store, { sessionId, type: "TRANSCRIPT", start: "2035-10-08T12:20:00Z", text: VTT });
  await insertFile(store, { sessionId, type: "MP4", start: "2035-10-08T14:48:00Z" });
  await insertFile(store, { sessionId, type: "TRANSCRIPT", start: "2035-10-08T14:48:00Z", text: VTT });
  await chayNhip(deps({ store, tuMo: true }));
  const row = await catRow(sessionId);
  assert.equal(row?.trang_thai, "cho_duyet");
  assert.deepEqual(row?.ly_do_khong_ro, ["nhieu_doan_ghi"]);
  assert.equal(row?.so_doan_ghi, 2);
});

// ---------------------------------------------------------------------------
// Cắt (sau khi người duyệt)
// ---------------------------------------------------------------------------

async function duyet(sessionId: string, dau: number | null, cuoi: number | null): Promise<void> {
  await pool.query(
    `UPDATE lop_hoc.zoom_video_cat SET trang_thai = 'cho_cat', duyet_dau_giay = $2, duyet_cuoi_giay = $3, duyet_boi = $4,
            duyet_qua = 'web', duyet_luc = now() WHERE cohort_session_id = $1`,
    [sessionId, dau, cuoi, fx.adminId],
  );
}

test("cắt lỗi: thử lại sau 10 phút, quá 3 lần thì loi_cat — video không bao giờ mở; báo chuông một lần", async () => {
  const store = fakeStore();
  const media = fakeMedia();
  media.fail = "ffmpeg_failed";
  const { sessionId } = await buoiSanSang(store);
  await donBuoiKhac(sessionId);
  await chayNhip(deps({ store, media }));
  await duyet(sessionId, 600, 10_800);
  for (let i = 1; i <= 3; i += 1) {
    await chayNhip(deps({ store, media }));
    const row = await catRow(sessionId);
    assert.equal(row?.attempts, i);
    assert.equal(row?.last_error_code, "ffmpeg_failed");
    assert.notEqual(row?.trang_thai, "da_mo");
    if (i < 3) {
      assert.equal(row?.trang_thai, "cho_cat");
      assert.ok(row!.next_attempt_at!.getTime() > Date.now() + 9 * 60_000);
      await pool.query("UPDATE lop_hoc.zoom_video_cat SET next_attempt_at = now() - interval '1 second' WHERE cohort_session_id = $1", [sessionId]);
    } else {
      assert.equal(row?.trang_thai, "loi_cat");
      assert.equal(row?.next_attempt_at, null);
    }
  }
  const files = await pool.query("SELECT 1 FROM lop_hoc.zoom_video_cat_file WHERE cohort_session_id = $1", [sessionId]);
  assert.equal(files.rowCount, 0);
  const notes = await pool.query("SELECT 1 FROM he_thong.notifications WHERE user_id = $1 AND type = 'zoom.video_cat_failed' AND data_json->>'cohort_session_id' = $2", [fx.adminId, sessionId]);
  assert.equal(notes.rowCount, 1);
  await chayNhip(deps({ store, media }));
  const again = await pool.query("SELECT 1 FROM he_thong.notifications WHERE user_id = $1 AND type = 'zoom.video_cat_failed' AND data_json->>'cohort_session_id' = $2", [fx.adminId, sessionId]);
  assert.equal(again.rowCount, 1, "không báo lại khi chưa có lần lỗi mới");
});

test("đĩa tạm không đủ chỗ: lỗi disk_low, không tải file gốc", async () => {
  const store = fakeStore();
  const { sessionId } = await buoiSanSang(store);
  await donBuoiKhac(sessionId);
  await chayNhip(deps({ store }));
  await duyet(sessionId, 600, null);
  await chayNhip(deps({ store, freeBytes: async () => 2000 }));
  const row = await catRow(sessionId);
  assert.equal(row?.last_error_code, "disk_low");
  assert.equal(row?.trang_thai, "cho_cat");
  assert.deepEqual(store.downloads, []);
});

test("duyệt không cắt (đầu 0, cuối null): mở cho học viên mà không chạy ffmpeg, không có bản cắt", async () => {
  const store = fakeStore();
  const media = fakeMedia();
  const { sessionId } = await buoiSanSang(store);
  await donBuoiKhac(sessionId);
  await chayNhip(deps({ store, media }));
  await duyet(sessionId, 0, null);
  await chayNhip(deps({ store, media }));
  assert.equal((await catRow(sessionId))?.trang_thai, "da_mo");
  assert.deepEqual(media.cuts, []);
});

test("buổi nhiều đoạn được duyệt: cắt đầu phần 1 (tới hết), cắt cuối phần cuối (từ 0)", async () => {
  const store = fakeStore();
  const media = fakeMedia();
  const sessionId = await newSession();
  await donBuoiKhac(sessionId);
  const p1 = await insertFile(store, { sessionId, type: "MP4", start: "2035-10-08T12:20:00Z" });
  const p2 = await insertFile(store, { sessionId, type: "MP4", start: "2035-10-08T14:48:00Z" });
  await insertFile(store, { sessionId, type: "TRANSCRIPT", start: "2035-10-08T12:20:00Z", text: VTT });
  await chayNhip(deps({ store, media }));
  await duyet(sessionId, 600, 3000);
  await chayNhip(deps({ store, media }));
  assert.equal((await catRow(sessionId))?.trang_thai, "da_mo");
  assert.deepEqual(media.cuts, [{ tuGiay: 600, denGiay: null }, { tuGiay: 0, denGiay: 3000 }]);
  const rows = (await pool.query<{ recording_file_id: string; den_giay: string | null }>(
    "SELECT recording_file_id::text, den_giay::text FROM lop_hoc.zoom_video_cat_file WHERE cohort_session_id = $1 ORDER BY recording_file_id",
    [sessionId],
  )).rows;
  assert.deepEqual(rows.map((r) => [r.recording_file_id, r.den_giay === null ? null : Number(r.den_giay)]), [[p1.id, null], [p2.id, 3000]]);
});

// ---------------------------------------------------------------------------
// Quyền thật của worker
// ---------------------------------------------------------------------------

test("role worker không ghi được người duyệt và không xoá được dòng", { skip: !process.env.TEST_HNCA_WORKER_USER_URL }, async () => {
  const moi = await newSession();
  await assert.rejects(
    jobPool.query(
      "INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai, duyet_boi, duyet_qua, duyet_luc, mo_luc) VALUES ($1, 'da_mo', $2, 'web', now(), now())",
      [moi, fx.adminId],
    ),
    /permission denied/,
  );
  await assert.rejects(jobPool.query("INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, tu_dong) VALUES ($1, true)", [moi]), /permission denied/);
  const sessionId = await newSession();
  await pool.query("INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai, mo_luc) VALUES ($1, 'bo_qua', now())", [sessionId]);
  await assert.rejects(jobPool.query("UPDATE lop_hoc.zoom_video_cat SET duyet_boi = $2 WHERE cohort_session_id = $1", [sessionId, fx.adminId]), /permission denied/);
  await assert.rejects(jobPool.query("DELETE FROM lop_hoc.zoom_video_cat WHERE cohort_session_id = $1", [sessionId]), /permission denied/);
  await assert.rejects(jobPool.query("SELECT 1 FROM he_thong.zalo_video_cat_tin LIMIT 1"), /permission denied/);
});

test("DB chặn đường tắt: cho_cat/da_mo mà không có người duyệt và không tự động ⇒ vi phạm CHECK", async () => {
  const sessionId = await newSession();
  await pool.query("INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai) VALUES ($1, 'cho_duyet')", [sessionId]);
  await assert.rejects(jobPool.query("UPDATE lop_hoc.zoom_video_cat SET trang_thai = 'da_mo', mo_luc = now() WHERE cohort_session_id = $1", [sessionId]), /chk_zoom_video_cat_co_duyet/);
  await assert.rejects(jobPool.query("UPDATE lop_hoc.zoom_video_cat SET trang_thai = 'cho_cat' WHERE cohort_session_id = $1", [sessionId]), /chk_zoom_video_cat_co_duyet/);
});

// ---------------------------------------------------------------------------
// ffmpeg THẬT
// ---------------------------------------------------------------------------

const coFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("ffmpeg thật: cắt -c copy bắt đầu ở keyframe ≤ mốc, đo lại độ dài; khung thực tế khớp file ra", { skip: !coFfmpeg && "máy không có ffmpeg" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "video-cat-spec-"));
  try {
    const input = join(dir, "in.mp4");
    // 60 giây, keyframe mỗi 2 giây (g=50 ở 25 fps).
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=160x120:rate=25:duration=60", "-f", "lavfi", "-i", "sine=frequency=440:duration=60",
      "-c:v", "libx264", "-g", "50", "-keyint_min", "50", "-sc_threshold", "0", "-c:a", "aac", "-shortest", input]);
    const goc = await ffmpegTools.probeDuration(input, new AbortController().signal);
    assert.ok(Math.abs(goc - 60) < 0.2);
    const output = join(dir, "out.mp4");
    const ra = await ffmpegTools.cut(input, output, { tuGiay: 13.3, denGiay: 41 }, new AbortController().signal);
    assert.equal(ra.tuGiay, 12, "keyframe gần nhất ≤ 13,3 là 12");
    assert.ok(Math.abs(ra.tuGiay + ra.thoiLuongGiay - 41) < 0.2, `kết thúc thực tế ${ra.tuGiay + ra.thoiLuongGiay}`);
    const tuDau = await ffmpegTools.cut(input, join(dir, "out2.mp4"), { tuGiay: 0, denGiay: 30 }, new AbortController().signal);
    assert.equal(tuDau.tuGiay, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ffmpeg vắng mặt ⇒ MediaError mã ngắn, không ném lỗi thô", async () => {
  const oldPath = process.env.PATH;
  process.env.PATH = "/nonexistent";
  try {
    await assert.rejects(ffmpegTools.probeDuration("x.mp4", new AbortController().signal), (error: unknown) => error instanceof MediaError && error.code === "ffprobe_missing");
  } finally {
    process.env.PATH = oldPath;
  }
});
