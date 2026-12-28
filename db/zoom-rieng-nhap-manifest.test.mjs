import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import pg from "pg";
import { main } from "./zoom-rieng-nhap-manifest.mjs";

// Chạy trên DB test. Không bao giờ chạm prod, không đụng R2 (script không đọc R2).
const databaseUrl = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*(\?.*)?$/i.test(databaseUrl)) throw new Error("zoom-rieng-nhap-manifest test cần DATABASE_URL của DB test");

const pool = new pg.Pool({ connectionString: databaseUrl });
const marker = `nm${randomUUID().slice(0, 8)}`;
const workDirs = [];
let fx;

before(async () => {
  const course = (await pool.query("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Nhập manifest') RETURNING id", [`${marker}-c`])).rows[0].id;
  const version = (await pool.query("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $2) RETURNING id", [course, `${marker}-v`])).rows[0].id;
  const cohort = (await pool.query("INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, 'Lớp nhập', '2035-10-01') RETURNING id", [course, version, `${marker}-C`])).rows[0].id;
  const otherCohort = (await pool.query("INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, 'Lớp khác', '2035-10-01') RETURNING id", [course, version, `${marker}-D`])).rows[0].id;
  const lesson = (await pool.query("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'Buổi 1') RETURNING id", [version])).rows[0].id;
  const session = (await pool.query("INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid) VALUES ($1, $2, '2035-10-08T12:00:00Z', 120, $3) RETURNING id", [cohort, lesson, `${marker}@test.invalid`])).rows[0].id;
  const lead = (await pool.query("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Nguyễn Văn Giảng') RETURNING id", [`${marker}.lead@example.invalid`])).rows[0].id;
  const admin = (await pool.query("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Admin nhập') RETURNING id", [`${marker}.admin@example.invalid`])).rows[0].id;
  await pool.query("INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by) VALUES ($1, $2, 'lead', $3)", [session, lead, admin]);
  fx = { course, version, cohort, otherCohort, lesson, session, lead, admin };
});

after(async () => {
  await pool.query("DELETE FROM lop_hoc.zoom_recording_rieng WHERE cohort_session_id = $1", [fx.session]);
  await pool.query("DELETE FROM lop_hoc.session_staff WHERE cohort_session_id = $1", [fx.session]);
  await pool.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = $1", [fx.session]);
  await pool.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [[fx.lead, fx.admin]]);
  await pool.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [[fx.cohort, fx.otherCohort]]);
  await pool.query("DELETE FROM lop_hoc.lessons WHERE id = $1", [fx.lesson]);
  await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [fx.version]);
  await pool.query("DELETE FROM lop_hoc.courses WHERE id = $1", [fx.course]);
  await pool.end();
  for (const dir of workDirs) rmSync(dir, { recursive: true, force: true });
});

const hashOf = (uuid) => createHash("sha256").update(uuid).digest("hex").slice(0, 16);

function manifest(label, { uuid = `${marker}-${label}-uuid`, files, cohort = fx.cohort, session = fx.session } = {}) {
  const dir = mkdtempSync(join(tmpdir(), `zoom-rieng-${label}-`));
  workDirs.push(dir);
  const base = `zoom-recordings/${cohort}/${session}/${hashOf(uuid)}/rieng`;
  const list = files ?? [
    { kind: "tieng-rieng", id: `${label}-pa1`, ten_hien_thi: "  Audio only - Nguyễn Văn Giảng ", bat_dau: "2035-10-08T12:01:00Z", ket_thuc: "2035-10-08T13:00:00Z", bytes: 1000, key: `${base}/tieng-rieng/${label}-pa1.m4a` },
    { kind: "tieng-rieng", id: `${label}-pa2`, ten_hien_thi: "Học viên Lan", bat_dau: null, ket_thuc: null, bytes: 2000, key: `${base}/tieng-rieng/${label}-pa2.m4a` },
    { kind: "chat", id: `${label}-chat`, ten_hien_thi: null, bytes: 50, key: `${base}/chat/${label}-chat.txt` },
    { kind: "timeline", id: `${label}-tl`, bytes: 70, key: `${base}/timeline/${label}-tl.json` },
    { kind: "summary", id: `${label}-sum`, bytes: 10, key: `${base}/summary/${label}-sum.json` },
    { kind: "summary-buoc-tiep", id: `${label}-next`, bytes: 11, key: `${base}/summary-buoc-tiep/${label}-next.json` },
  ];
  const path = join(dir, "manifest.json");
  writeFileSync(path, JSON.stringify({ meeting_uuid: uuid, auto_delete_date: "2035-11-20", files: list }));
  return { path, uuid, base, list };
}

async function run(args) {
  const lines = [];
  const code = await main(args, { env: { DATABASE_URL: databaseUrl }, log: (l) => lines.push(l), warn: (l) => lines.push(l) });
  return { code, out: lines.join("\n") };
}

const rows = async (uuid) => (await pool.query("SELECT zoom_file_id, loai, status, r2_key, ten_hien_thi, nhan_su_user_id::text, file_extension, file_size::text FROM lop_hoc.zoom_recording_rieng WHERE meeting_uuid = $1 ORDER BY zoom_file_id", [uuid])).rows;

test("chạy thử: in kế hoạch và số dòng sẽ ghi, KHÔNG ghi gì", async () => {
  const m = manifest("dry");
  const { code, out } = await run(["--manifest", m.path]);
  assert.equal(code, 0);
  assert.match(out, /DRY RUN/);
  assert.match(out, /thêm 6, chuyển pending\/failed → copied 0, giữ nguyên 0/);
  assert.deepEqual(await rows(m.uuid), []);
  assert.ok(!/Học viên Lan|Nguyễn Văn Giảng/.test(out), "không in tên hiển thị");
});

test("--yes: thêm đủ dòng copied trỏ đúng khoá R2 trong manifest (không tải lại), đuôi/kích thước đúng, gắn người đứng lớp khi khớp đúng một nhân sự; chạy lại không nhân dòng", async () => {
  const m = manifest("yes");
  const first = await run(["--manifest", m.path, "--yes"]);
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /Xong: thêm 6, chuyển sang copied 0, gắn người đứng lớp 1/);
  const got = await rows(m.uuid);
  assert.equal(got.length, 6);
  assert.ok(got.every((r) => r.status === "copied"));
  const byId = Object.fromEntries(got.map((r) => [r.zoom_file_id, r]));
  assert.equal(byId["yes-pa1"].r2_key, m.list[0].key);
  assert.equal(byId["yes-pa1"].ten_hien_thi, "Nguyễn Văn Giảng");
  assert.equal(byId["yes-pa1"].nhan_su_user_id, String(fx.lead));
  assert.equal(byId["yes-pa2"].nhan_su_user_id, null);
  assert.deepEqual([byId["yes-pa1"].file_extension, byId["yes-pa1"].file_size, byId["yes-chat"].file_extension, byId["yes-next"].loai], ["m4a", "1000", "txt", "summary_buoc_tiep"]);

  const again = await run(["--manifest", m.path, "--yes"]);
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /thêm 0, chuyển pending\/failed → copied 0, giữ nguyên 6/);
  assert.equal((await rows(m.uuid)).length, 6);
});

test("dòng pending do webhook xếp hàng trước được chuyển thành copied trỏ vào object đã có; dòng copied khoá KHÁC ⇒ dừng, không ghi đè", async () => {
  const m = manifest("upg");
  await pool.query("INSERT INTO lop_hoc.zoom_recording_rieng (cohort_session_id, meeting_uuid, zoom_file_id, loai, status) VALUES ($1, $2, 'upg-chat', 'chat', 'pending')", [fx.session, m.uuid]);
  const result = await run(["--manifest", m.path, "--yes"]);
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /thêm 5, chuyển pending\/failed → copied 1/);
  const chat = (await rows(m.uuid)).find((r) => r.zoom_file_id === "upg-chat");
  assert.deepEqual([chat.status, chat.r2_key], ["copied", m.list[2].key]);

  await pool.query("UPDATE lop_hoc.zoom_recording_rieng SET r2_key = $2 WHERE meeting_uuid = $1 AND zoom_file_id = 'upg-chat'", [m.uuid, `${m.base}/chat/khac.txt`]);
  const conflict = await run(["--manifest", m.path, "--yes"]);
  assert.equal(conflict.code, 1);
  assert.match(conflict.out, /khoá R2 KHÁC/);
});

test("manifest sai ⇒ dừng, chưa ghi gì: băm không khớp meeting_uuid, kind lệch thư mục, buổi không thuộc lớp, id trùng, bytes âm, key ngoài rieng/, kind lạ", async () => {
  const good = manifest("bad-base");
  const g = good.list;
  const cases = {
    "băm không khớp": manifest("bad1", { files: [{ ...g[0], key: g[0].key.replace(hashOf(good.uuid), "0123456789abcdef") }] }),
    "kind lệch thư mục": manifest("bad2", { files: [{ ...g[0], kind: "chat" }] }),
    "buổi không thuộc lớp": manifest("bad3", { cohort: fx.otherCohort }),
    "id trùng": manifest("bad4", { files: [g[0], { ...g[0] }] }),
    "bytes âm": manifest("bad5", { files: [{ ...g[0], bytes: -1 }] }),
    "key ngoài rieng": manifest("bad6", { files: [{ ...g[0], key: `zoom-recordings/${fx.cohort}/${fx.session}/${hashOf(good.uuid)}/abc.mp4` }] }),
    "kind lạ": manifest("bad7", { files: [{ ...g[0], kind: "mp4" }] }),
    "id có /": manifest("bad8", { files: [{ ...g[0], id: "a/b" }] }),
  };
  for (const [name, m] of Object.entries(cases)) {
    // Mỗi manifest dùng meeting_uuid mặc định theo nhãn; đổi key/băm cho khớp ở ca "băm không khớp" nên chỉ cần mã thoát khác 0 và DB trống.
    const result = await run(["--manifest", m.path, "--yes"]);
    assert.notEqual(result.code, 0, name);
    assert.match(result.out, /Dừng/, name);
    assert.deepEqual(await rows(m.uuid), [], `${name}: không ghi gì`);
  }
});

test("thiếu DATABASE_URL hoặc --manifest ⇒ dừng; tham số lạ ⇒ mã 2", async () => {
  assert.equal((await main(["--manifest", "x"], { env: {}, log: () => undefined, warn: () => undefined })), 1);
  assert.equal((await run([])).code, 2);
  assert.equal((await run(["--lung-tung"])).code, 2);
});
