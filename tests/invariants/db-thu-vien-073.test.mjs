// L3 — migration 073 (video trong mục Tài liệu): cột `bai_viet.loai`, bảng `bai_viet_video`, cột `bai_viet_id` + CHECK
// `num_nonnulls = 1` + unique phía video trên ba bảng Zoom của buổi học, và quyền. Chạy trên Postgres thật.
// Mỗi CHECK có một ca đỏ (đúng mã lỗi Postgres: 23514 CHECK, 23505 UNIQUE/PK, 23503 FK, 42501 thiếu quyền, kèm tên ràng buộc)
// và một ca xanh đi qua. Ca nào vào transaction rồi ROLLBACK nên không để lại dòng nào.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const API_USER_URL = process.env.TEST_HNCA_API_USER_URL;
const WORKER_USER_URL = process.env.TEST_HNCA_WORKER_USER_URL;

if (!DATABASE_URL) throw new Error("db-thu-vien-073.test.mjs cần DATABASE_URL của DB test.");
if (!API_USER_URL) throw new Error("db-thu-vien-073.test.mjs cần TEST_HNCA_API_USER_URL (kết nối bằng hnca_api_user).");
if (!WORKER_USER_URL) throw new Error("db-thu-vien-073.test.mjs cần TEST_HNCA_WORKER_USER_URL (kết nối bằng hnca_worker_user).");
assertNotProductionDatabase(DATABASE_URL, "db-thu-vien-073.test.mjs");
assertNotProductionDatabase(API_USER_URL, "db-thu-vien-073.test.mjs (TEST_HNCA_API_USER_URL)");
assertNotProductionDatabase(WORKER_USER_URL, "db-thu-vien-073.test.mjs (TEST_HNCA_WORKER_USER_URL)");

const MIGRATION_BODY = readFileSync(new URL("../../db/migrations/073_thu_vien_video.sql", import.meta.url), "utf8")
  .replace(/^BEGIN;$/m, "")
  .replace(/^COMMIT;$/m, "");

const MIME_PDF = "application/pdf";
const MIME_PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

async function withClient(url, fn, { lock = false } = {}) {
  const client = new Client({ connectionString: url });
  await client.connect();
  if (lock) await acquireGrantLock(client);
  try {
    await client.query("BEGIN");
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    if (lock) await releaseGrantLock(client);
    await client.end();
  }
}
const withSuperuser = (fn, opts) => withClient(DATABASE_URL, fn, opts);

async function expectReject(client, sql, params, code, constraint) {
  await client.query("SAVEPOINT expect_reject");
  await assert.rejects(client.query(sql, params), (err) => {
    assert.equal(err.code, code, `mã lỗi ${err.code} (${err.message})`);
    if (constraint) assert.equal(err.constraint, constraint);
    return true;
  });
  await client.query("ROLLBACK TO SAVEPOINT expect_reject");
}

async function seedUser(client, marker) {
  const { rows: [u] } = await client.query(
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id",
    [`${marker}-${randomUUID().slice(0, 6)}@example.test`, marker],
  );
  return u.id;
}

async function seedSession(client, marker) {
  const { rows: [course] } = await client.query("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker]);
  const { rows: [version] } = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title, status) VALUES ($1, $2, $3, 'draft') RETURNING id",
    [course.id, `${marker}-version`, marker],
  );
  const { rows: [lesson] } = await client.query(
    "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, $2) RETURNING id",
    [version.id, marker],
  );
  const { rows: [cohort] } = await client.query(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, CURRENT_DATE) RETURNING id",
    [course.id, version.id, `${marker}-cohort`, marker],
  );
  const { rows: [session] } = await client.query(
    "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, now(), $3) RETURNING id",
    [cohort.id, lesson.id, `${marker}-session`],
  );
  return session.id;
}

async function insertBai(client, userId, marker, extra = {}) {
  const cols = { slug: `${marker}-${randomUUID().slice(0, 8)}`, tac_gia_id: userId, tieu_de: "Tiêu đề hợp lệ", noi_dung_md: "", loai: "video", ...extra };
  const keys = Object.keys(cols);
  const { rows: [r] } = await client.query(
    `INSERT INTO lop_hoc.bai_viet (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    keys.map((k) => cols[k]),
  );
  return r.id;
}

const VIDEO_COLS = ["bai_viet_id", "nguon", "meeting_uuid", "file_key", "ngay_ghi", "thoi_luong_giay", "xu_ly", "loi_ma", "anh_bia_giay", "da_bao_ghi_hinh", "dang_boi", "slide_key", "slide_mime", "slide_size_bytes"];
async function insertVideo(client, baiId, over = {}) {
  const base = {
    bai_viet_id: baiId, nguon: "zoom", meeting_uuid: `uuid-${randomUUID()}`, file_key: null, ngay_ghi: new Date(), thoi_luong_giay: 600,
    xu_ly: "cho_chep", loi_ma: null, anh_bia_giay: null, da_bao_ghi_hinh: true, dang_boi: null, slide_key: null, slide_mime: null, slide_size_bytes: null,
    ...over,
  };
  return client.query(
    `INSERT INTO lop_hoc.bai_viet_video (${VIDEO_COLS.join(", ")}) VALUES (${VIDEO_COLS.map((_, i) => `$${i + 1}`).join(", ")})`,
    VIDEO_COLS.map((c) => base[c]),
  );
}
const insertVideoSql = (over) => {
  const base = {
    bai_viet_id: null, nguon: "zoom", meeting_uuid: `uuid-${randomUUID()}`, file_key: null, ngay_ghi: new Date(), thoi_luong_giay: 600,
    xu_ly: "cho_chep", loi_ma: null, anh_bia_giay: null, da_bao_ghi_hinh: true, dang_boi: null, slide_key: null, slide_mime: null, slide_size_bytes: null,
    ...over,
  };
  return [
    `INSERT INTO lop_hoc.bai_viet_video (${VIDEO_COLS.join(", ")}) VALUES (${VIDEO_COLS.map((_, i) => `$${i + 1}`).join(", ")})`,
    VIDEO_COLS.map((c) => base[c]),
  ];
};

const FILE_INSERT = "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, bai_viet_id, meeting_uuid, zoom_file_id, file_type, status) VALUES ($1, $2, $3, $4, 'MP4', 'pending')";
const JOB_INSERT = "INSERT INTO lop_hoc.zoom_transcript_jobs (cohort_session_id, bai_viet_id, meeting_uuid) VALUES ($1, $2, $3)";
const CHAPTER_INSERT = "INSERT INTO lop_hoc.session_video_chapters (cohort_session_id, bai_viet_id, start_sec, title, source) VALUES ($1, $2, $3, $4, 'staff')";

const BA_BANG = [
  { ten: "zoom_recording_files", check: "chk_zoom_recording_files_buoi_hoac_bai" },
  { ten: "zoom_transcript_jobs", check: "chk_zoom_transcript_jobs_buoi_hoac_bai" },
  { ten: "session_video_chapters", check: "chk_session_video_chapters_buoi_hoac_bai" },
];

test("073: áp thân migration thêm hai lần liên tiếp không lỗi và không đổi tập ràng buộc, index", async () => {
  await withSuperuser(async (client) => {
    const names = async () => {
      const { rows } = await client.query(
        `SELECT 'c:' || conrelid::regclass::text || ':' || conname AS n FROM pg_constraint
          WHERE conrelid IN ('lop_hoc.bai_viet'::regclass, 'lop_hoc.bai_viet_video'::regclass, 'lop_hoc.zoom_recording_files'::regclass,
                             'lop_hoc.zoom_transcript_jobs'::regclass, 'lop_hoc.session_video_chapters'::regclass)
         UNION ALL SELECT 'i:' || indexname FROM pg_indexes WHERE schemaname = 'lop_hoc' AND tablename IN
           ('bai_viet_video', 'zoom_recording_files', 'zoom_transcript_jobs', 'session_video_chapters')
         ORDER BY 1`,
      );
      return rows.map((r) => r.n);
    };
    const before = await names();
    await client.query(MIGRATION_BODY);
    await client.query(MIGRATION_BODY);
    assert.deepEqual(await names(), before);
    for (const wanted of [
      "c:lop_hoc.bai_viet:chk_bai_viet_loai",
      "c:lop_hoc.bai_viet_video:uq_bai_viet_video_meeting_uuid",
      ...BA_BANG.map((b) => `c:lop_hoc.${b.ten}:${b.check}`),
      "i:uq_zoom_recording_files_bai_file",
      "i:uq_zoom_transcript_jobs_bai_uuid",
      "i:uq_session_video_chapters_bai_start",
    ]) assert.ok(before.includes(wanted), `thiếu ${wanted}`);
  }, { lock: true });
});

test("073: bai_viet.loai mặc định 'bai', chỉ nhận 'bai' | 'video'", async () => {
  await withSuperuser(async (client) => {
    const marker = `l3-073-${randomUUID()}`;
    const userId2 = await seedUser(client, marker);
    const { rows: [def] } = await client.query(
      "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md) VALUES ($1, $2, 'Tiêu đề hợp lệ', 'x') RETURNING loai",
      [`${marker}-mac-dinh`, userId2],
    );
    assert.equal(def.loai, "bai");
    await insertBai(client, userId2, marker, { loai: "video" });
    await insertBai(client, userId2, marker, { loai: "bai" });
    await expectReject(client, "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, loai) VALUES ($1, $2, 'Tiêu đề hợp lệ', 'x', 'podcast')",
      [`${marker}-sai`, userId2], "23514", "chk_bai_viet_loai");
    await expectReject(client, "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, loai) VALUES ($1, $2, 'Tiêu đề hợp lệ', 'x', NULL)",
      [`${marker}-null`, userId2], "23502");
    // H1: trần 200.000 ký tự của `noi_dung_md` chỉ áp cho `loai = 'bai'`. Mô tả video có thể rỗng và không bị chặn độ dài.
    await insertBai(client, userId2, marker, { loai: "video", noi_dung_md: "" });
    await insertBai(client, userId2, marker, { loai: "video", noi_dung_md: "a".repeat(200001) });
    await insertBai(client, userId2, marker, { loai: "bai", noi_dung_md: "a".repeat(200000) });
    await expectReject(client, "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, loai) VALUES ($1, $2, 'Tiêu đề hợp lệ', $3, 'bai')",
      [`${marker}-dai`, userId2, "a".repeat(200001)], "23514", "chk_bai_viet_noi_dung_md");
    await expectReject(client, "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md) VALUES ($1, $2, 'Tiêu đề hợp lệ', $3)",
      [`${marker}-dai-mac-dinh`, userId2, "a".repeat(200001)], "23514", "chk_bai_viet_noi_dung_md");
    // Đổi loại không lách được trần: bài dài đã là video không đổi ngược về 'bai'.
    const videoDai = await insertBai(client, userId2, marker, { loai: "video", noi_dung_md: "a".repeat(200001) });
    await expectReject(client, "UPDATE lop_hoc.bai_viet SET loai = 'bai' WHERE id = $1", [videoDai], "23514", "chk_bai_viet_noi_dung_md");
  });
});

test("073: bai_viet_video — nguồn, meeting, trạng thái xử lý, mã lỗi, thời lượng, slide", async () => {
  await withSuperuser(async (client) => {
    const marker = `l3-073-${randomUUID()}`;
    const userId = await seedUser(client, marker);
    const reject = async (over, constraint, code = "23514") => {
      const baiId = await insertBai(client, userId, marker);
      const [sql, params] = insertVideoSql({ bai_viet_id: baiId, ...over });
      await expectReject(client, sql, params, code, constraint);
    };

    await reject({ nguon: "ftp" }, "chk_bai_viet_video_nguon");
    await reject({ xu_ly: "xong" }, "chk_bai_viet_video_xu_ly");
    await reject({ nguon: "zoom", meeting_uuid: null }, "chk_bai_viet_video_zoom_co_meeting");
    await reject({ nguon: "zoom", meeting_uuid: "" }, "chk_bai_viet_video_zoom_co_meeting");
    await reject({ nguon: "tai_len", meeting_uuid: null, xu_ly: "da_chep", file_key: null }, "chk_bai_viet_video_tai_len_co_file");
    await reject({ nguon: "tai_len", meeting_uuid: null, xu_ly: "cho_chep", file_key: "" }, "chk_bai_viet_video_tai_len_co_file");
    await reject({ loi_ma: "lỗi: chữ tự do" }, "chk_bai_viet_video_loi_ma");
    await reject({ xu_ly: "loi", loi_ma: null }, "chk_bai_viet_video_loi_co_ma");
    await reject({ thoi_luong_giay: -1 }, "chk_bai_viet_video_thoi_luong");
    await reject({ anh_bia_giay: -5 }, "chk_bai_viet_video_anh_bia");
    await reject({ slide_key: "s/a.pdf" }, "chk_bai_viet_video_slide_du_bo");
    await reject({ slide_key: "s/a.pdf", slide_mime: MIME_PDF }, "chk_bai_viet_video_slide_du_bo");
    await reject({ slide_key: "s/a.exe", slide_mime: "application/x-msdownload", slide_size_bytes: 10 }, "chk_bai_viet_video_slide_mime");
    await reject({ slide_key: "s/a.pdf", slide_mime: MIME_PDF, slide_size_bytes: 0 }, "chk_bai_viet_video_slide_size");
    await reject({ slide_key: "s/a.pdf", slide_mime: MIME_PDF, slide_size_bytes: 52428801 }, "chk_bai_viet_video_slide_size");
    await reject({ bai_viet_id: 999999999 }, null, "23503");
    await reject({ dang_boi: 999999999 }, null, "23503");
    await reject({ ngay_ghi: null }, null, "23502");
    await reject({ da_bao_ghi_hinh: null }, null, "23502");

    // Xanh: zoom, tải lên (đang tải chưa cần file_key; xong thì có), lỗi kèm mã, slide hợp lệ, mô tả trống.
    const ok = async (over) => insertVideo(client, await insertBai(client, userId, marker), over);
    await ok({});
    await ok({ nguon: "tai_len", meeting_uuid: null, xu_ly: "dang_tai_len" });
    await ok({ nguon: "tai_len", meeting_uuid: null, xu_ly: "da_chep", file_key: "thu-vien/video/a.mp4" });
    await ok({ xu_ly: "loi", loi_ma: "zoom_http_404" });
    await ok({ slide_key: "s/a.pdf", slide_mime: MIME_PDF, slide_size_bytes: 52428800 });
    await ok({ slide_key: "s/a.pptx", slide_mime: MIME_PPTX, slide_size_bytes: 1 });
    await ok({ thoi_luong_giay: 0, anh_bia_giay: 0, dang_boi: userId, da_bao_ghi_hinh: false });
  });
});

test("073: bai_viet_video — một bài một dòng (PK), meeting_uuid duy nhất, NULL không đụng nhau", async () => {
  await withSuperuser(async (client) => {
    const marker = `l3-073-${randomUUID()}`;
    const userId = await seedUser(client, marker);
    const bai1 = await insertBai(client, userId, marker);
    const bai2 = await insertBai(client, userId, marker);
    const bai3 = await insertBai(client, userId, marker);
    const uuid = `uuid-${randomUUID()}`;
    await insertVideo(client, bai1, { meeting_uuid: uuid });
    let [sql, params] = insertVideoSql({ bai_viet_id: bai1 });
    await expectReject(client, sql, params, "23505", "bai_viet_video_pkey");
    [sql, params] = insertVideoSql({ bai_viet_id: bai2, meeting_uuid: uuid });
    await expectReject(client, sql, params, "23505", "uq_bai_viet_video_meeting_uuid");
    // Hai video tải lên đều không có meeting_uuid: UNIQUE bỏ qua NULL.
    await insertVideo(client, bai2, { nguon: "tai_len", meeting_uuid: null, xu_ly: "dang_tai_len" });
    await insertVideo(client, bai3, { nguon: "tai_len", meeting_uuid: null, xu_ly: "dang_tai_len" });
  });
});

for (const { ten, check } of BA_BANG) {
  test(`073: ${ten} — đúng MỘT trong cohort_session_id / bai_viet_id; dòng buổi học cũ chèn như trước`, async () => {
    await withSuperuser(async (client) => {
      const marker = `l3-073-${randomUUID()}`;
      const userId = await seedUser(client, marker);
      const sessionId = await seedSession(client, marker);
      const baiId = await insertBai(client, userId, marker);
      const insert = {
        zoom_recording_files: [FILE_INSERT, (s, b, k) => [s, b, `uuid-${k}`, `file-${k}`]],
        zoom_transcript_jobs: [JOB_INSERT, (s, b, k) => [s, b, `uuid-${k}`]],
        session_video_chapters: [CHAPTER_INSERT, (s, b, k) => [s, b, 10 + Number(k.replace(/\D/g, "").slice(0, 3) || 0), `Chương ${k}`]],
      }[ten];
      const [sql, args] = insert;

      // Đỏ: cả hai cột; không cột nào.
      await expectReject(client, sql, args(sessionId, baiId, "a1"), "23514", check);
      await expectReject(client, sql, args(null, null, "a2"), "23514", check);
      // Xanh: chỉ buổi (đúng như mọi đường ghi cũ), chỉ bài.
      await client.query(sql, args(sessionId, null, "b1"));
      await client.query(sql, args(null, baiId, "b2"));
      // FK của cột mới.
      await expectReject(client, sql, args(null, 999999999, "b3"), "23503");
    });
  });
}

test("073: unique phía video — trùng (bai_viet_id, …) bị chặn, dù cohort_session_id NULL làm unique cũ vô hiệu; dòng buổi học không vào index video", async () => {
  await withSuperuser(async (client) => {
    const marker = `l3-073-${randomUUID()}`;
    const userId = await seedUser(client, marker);
    const sessionId = await seedSession(client, marker);
    const bai1 = await insertBai(client, userId, marker);
    const bai2 = await insertBai(client, userId, marker);

    // zoom_recording_files: (bai_viet_id, zoom_file_id). Unique cũ (meeting_uuid, zoom_file_id) vẫn chặn cùng meeting + cùng file ở bài khác.
    await client.query(FILE_INSERT, [null, bai1, "m-video", "f1"]);
    await expectReject(client, FILE_INSERT, [null, bai1, "m-video-khac", "f1"], "23505", "uq_zoom_recording_files_bai_file");
    await expectReject(client, FILE_INSERT, [null, bai2, "m-video", "f1"], "23505", "uq_zoom_recording_files_uuid_file");
    await client.query(FILE_INSERT, [null, bai1, "m-video", "f2"]);
    await client.query(FILE_INSERT, [null, bai2, "m-video-2", "f1"]);
    // Dòng buổi học: hai dòng cùng zoom_file_id khác meeting vẫn được như trước (không vào index video).
    await client.query(FILE_INSERT, [sessionId, null, "m-buoi-1", "f1"]);
    await client.query(FILE_INSERT, [sessionId, null, "m-buoi-2", "f1"]);

    // zoom_transcript_jobs: (bai_viet_id, meeting_uuid). Unique cũ (cohort_session_id, meeting_uuid) với cohort NULL không chặn gì.
    await client.query(JOB_INSERT, [null, bai1, "m-video"]);
    await expectReject(client, JOB_INSERT, [null, bai1, "m-video"], "23505", "uq_zoom_transcript_jobs_bai_uuid");
    await client.query(JOB_INSERT, [null, bai1, "m-video-phan-2"]);
    await client.query(JOB_INSERT, [null, bai2, "m-video"]);
    await client.query(JOB_INSERT, [sessionId, null, "m-buoi"]);
    await expectReject(client, JOB_INSERT, [sessionId, null, "m-buoi"], "23505", "uq_zoom_transcript_jobs_session_uuid");

    // session_video_chapters: (bai_viet_id, start_sec).
    await client.query(CHAPTER_INSERT, [null, bai1, 30, "Mở đầu"]);
    await expectReject(client, CHAPTER_INSERT, [null, bai1, 30, "Trùng giây"], "23505", "uq_session_video_chapters_bai_start");
    await client.query(CHAPTER_INSERT, [null, bai1, 90, "Phần hai"]);
    await client.query(CHAPTER_INSERT, [null, bai2, 30, "Bài khác cùng giây"]);
    await client.query(CHAPTER_INSERT, [sessionId, null, 30, "Buổi học cùng giây"]);
    await expectReject(client, CHAPTER_INSERT, [sessionId, null, 30, "Trùng giây buổi"], "23505", "uq_session_video_chapters_session_start");
  });
});

test("073: hnca_api_user (kết nối thật) SELECT/INSERT/UPDATE bai_viet_video và ghi ba bảng Zoom phía video; DELETE/TRUNCATE bị 42501", async () => {
  await withClient(API_USER_URL, async (client) => {
    const { rows: [who] } = await client.query("SELECT current_user AS u");
    assert.equal(who.u, "hnca_api_user");
    const marker = `l3-073-${randomUUID()}`;
    const userId = await seedUser(client, marker);
    const baiId = await insertBai(client, userId, marker);
    await insertVideo(client, baiId, { meeting_uuid: `uuid-${marker}` });
    await client.query("UPDATE lop_hoc.bai_viet_video SET xu_ly = 'da_chep', dang_boi = $2, da_bao_ghi_hinh = true WHERE bai_viet_id = $1", [baiId, userId]);
    const { rows: [v] } = await client.query("SELECT xu_ly FROM lop_hoc.bai_viet_video WHERE bai_viet_id = $1", [baiId]);
    assert.equal(v.xu_ly, "da_chep");

    await client.query(FILE_INSERT, [null, baiId, `uuid-${marker}`, "f1"]);
    await client.query(JOB_INSERT, [null, baiId, `uuid-${marker}`]);
    await client.query(CHAPTER_INSERT, [null, baiId, 5, "Chương"]);
    await client.query("UPDATE lop_hoc.zoom_recording_files SET status = 'copying' WHERE bai_viet_id = $1", [baiId]);
    await client.query("UPDATE lop_hoc.zoom_transcript_jobs SET attempts = 0 WHERE bai_viet_id = $1", [baiId]);
    await client.query("UPDATE lop_hoc.session_video_chapters SET title = 'Chương 2' WHERE bai_viet_id = $1", [baiId]);

    await expectReject(client, "DELETE FROM lop_hoc.bai_viet_video WHERE false", [], "42501");
    await expectReject(client, "TRUNCATE lop_hoc.bai_viet_video", [], "42501");
  });
});

test("073: hnca_worker_user (kết nối thật) đọc bai_viet_video, chỉ UPDATE xu_ly + loi_ma; không INSERT/DELETE, không sửa cột khác", async () => {
  await withClient(WORKER_USER_URL, async (client) => {
    const { rows: [who] } = await client.query("SELECT current_user AS u");
    assert.equal(who.u, "hnca_worker_user");
    await client.query("SELECT bai_viet_id, nguon, meeting_uuid, file_key, ngay_ghi, thoi_luong_giay, xu_ly, loi_ma, da_bao_ghi_hinh FROM lop_hoc.bai_viet_video LIMIT 1");
    await client.query("UPDATE lop_hoc.bai_viet_video SET xu_ly = xu_ly, loi_ma = loi_ma WHERE false");
    await client.query("UPDATE lop_hoc.bai_viet_video SET xu_ly = 'loi', loi_ma = 'zoom_http_404' WHERE false");
    for (const cot of ["nguon", "meeting_uuid", "file_key", "ngay_ghi", "thoi_luong_giay", "anh_bia_giay", "da_bao_ghi_hinh", "dang_boi", "slide_key", "slide_mime", "slide_size_bytes", "bai_viet_id"]) {
      await expectReject(client, `UPDATE lop_hoc.bai_viet_video SET ${cot} = ${cot} WHERE false`, [], "42501");
    }
    const [sql, params] = insertVideoSql({ bai_viet_id: 1 });
    await expectReject(client, sql, params, "42501");
    await expectReject(client, "DELETE FROM lop_hoc.bai_viet_video WHERE false", [], "42501");
    await expectReject(client, "TRUNCATE lop_hoc.bai_viet_video", [], "42501");
  }, { lock: true });
});

test("073: worker UPDATE xu_ly/loi_ma đổi được dòng thật; sửa cột khác bị 42501 trên dòng thật (SET ROLE)", async () => {
  await withSuperuser(async (client) => {
    const marker = `l3-073-${randomUUID()}`;
    const userId = await seedUser(client, marker);
    const baiId = await insertBai(client, userId, marker);
    await insertVideo(client, baiId);
    await client.query("SET LOCAL ROLE hnca_worker_user");
    const dang = await client.query("UPDATE lop_hoc.bai_viet_video SET xu_ly = 'dang_chep' WHERE bai_viet_id = $1", [baiId]);
    assert.equal(dang.rowCount, 1);
    const loi = await client.query("UPDATE lop_hoc.bai_viet_video SET xu_ly = 'loi', loi_ma = 'copy_failed' WHERE bai_viet_id = $1", [baiId]);
    assert.equal(loi.rowCount, 1);
    await expectReject(client, "UPDATE lop_hoc.bai_viet_video SET da_bao_ghi_hinh = false WHERE bai_viet_id = $1", [baiId], "42501");
    await expectReject(client, "UPDATE lop_hoc.bai_viet_video SET meeting_uuid = 'x' WHERE bai_viet_id = $1", [baiId], "42501");
    await client.query("RESET ROLE");
    const { rows: [v] } = await client.query("SELECT xu_ly, loi_ma, da_bao_ghi_hinh FROM lop_hoc.bai_viet_video WHERE bai_viet_id = $1", [baiId]);
    assert.deepEqual({ ...v }, { xu_ly: "loi", loi_ma: "copy_failed", da_bao_ghi_hinh: true });
  }, { lock: true });
});

test("073: hnca_zalobot_user và hnca_ingestion_user không đọc, không ghi bai_viet_video kể cả khi vừa bị GRANT rộng", async () => {
  await withSuperuser(async (client) => {
    for (const role of ["hnca_zalobot_user", "hnca_ingestion_user"]) {
      const { rows } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
      if (rows.length === 0) await client.query(`CREATE ROLE ${role}`);
      await client.query(`GRANT USAGE ON SCHEMA lop_hoc TO ${role}`);
      await client.query(`GRANT ALL ON lop_hoc.bai_viet_video TO ${role}`);
    }
    await client.query(MIGRATION_BODY);
    for (const role of ["hnca_zalobot_user", "hnca_ingestion_user"]) {
      await client.query(`SET LOCAL ROLE ${role}`);
      await expectReject(client, "SELECT 1 FROM lop_hoc.bai_viet_video", [], "42501");
      const [sql, params] = insertVideoSql({ bai_viet_id: 1 });
      await expectReject(client, sql, params, "42501");
      await client.query("RESET ROLE");
    }
  }, { lock: true });
});

test("073: áp lại migration sau GRANT rộng cho worker thu lại còn SELECT + UPDATE(xu_ly, loi_ma)", async () => {
  await withSuperuser(async (client) => {
    await client.query("GRANT ALL ON lop_hoc.bai_viet_video TO hnca_worker_user");
    await client.query(MIGRATION_BODY);
    const { rows } = await client.query(
      `SELECT privilege_type FROM information_schema.role_table_grants
        WHERE grantee = 'hnca_worker_user' AND table_schema = 'lop_hoc' AND table_name = 'bai_viet_video' ORDER BY 1`,
    );
    assert.deepEqual(rows.map((r) => r.privilege_type), ["SELECT"]);
    const { rows: cols } = await client.query(
      `SELECT column_name FROM information_schema.column_privileges
        WHERE grantee = 'hnca_worker_user' AND table_schema = 'lop_hoc' AND table_name = 'bai_viet_video'
          AND privilege_type = 'UPDATE' ORDER BY 1`,
    );
    assert.deepEqual(cols.map((r) => r.column_name), ["loi_ma", "xu_ly"]);
  }, { lock: true });
});

test("073 × 076: bài video (repo_path NULL, đang đăng) không bị thu_vien_repo_go_vang đụng; bài đội mất tệp vẫn bị gỡ", async () => {
  await withSuperuser(async (client) => {
    const { rows: [ham] } = await client.query("SELECT to_regprocedure('lop_hoc.thu_vien_repo_go_vang(text[])') AS ham");
    assert.notEqual(ham.ham, null, "thiếu hàm thu_vien_repo_go_vang: áp migration 076 trước khi chạy ca này");
    const marker = `l3-073-govang-${randomUUID().slice(0, 6)}`;
    const userId = await seedUser(client, marker);
    const dang = { trang_thai: "da_dang", dang_luc: new Date() };
    const video = await insertBai(client, userId, marker, { loai: "video", ...dang });
    const baiDoi = await insertBai(client, userId, marker, { loai: "bai", noi_dung_md: "Bài đội", repo_path: "A8-bai-doi-mat-tep.md", ...dang });

    const { rows: [kq] } = await client.query("SELECT lop_hoc.thu_vien_repo_go_vang(ARRAY['A1-tep-con-lai.md']::text[]) AS di");

    assert.ok(kq.di.includes("A8-bai-doi-mat-tep.md"));
    const trangThai = async (id) => (await client.query("SELECT trang_thai FROM lop_hoc.bai_viet WHERE id = $1", [id])).rows[0].trang_thai;
    assert.equal(await trangThai(baiDoi), "go");
    assert.equal(await trangThai(video), "da_dang");
  });
});
