// =============================================================================
// L3 — TEST BẤT BIẾN: quyền hẹp của `hnca_worker_user` trên ba chỗ còn rộng sau PR #224
// (`.ai/KNOWN-DEBT-rao-cung.md` mục 7):
//   7a  `dang_ky.payment_provider_events`: UPDATE/SELECT theo cột, đúng tập cột cron lease-reclaim chạm.
//   7b  `lop_hoc.chung_nhan` (SELECT) và `lop_hoc.zoom_participant_intervals` (SELECT/INSERT/UPDATE) theo cột,
//       và migration 046/057/062/068 áp LẠI không nới chúng (hay ba bảng của 7d) về mức bảng — đúng cả hai thứ tự áp.
//   7e  `lop_hoc.attendance_records` và `lop_hoc.lesson_progress` (job điểm danh Zoom, migration 068): theo cột, không DELETE.
//   7c  không quyền nào trên sequence nào (kể cả default privileges cho sequence mới).
//   7d  quyền mức bảng còn lại: `cohort_sessions` (SELECT/UPDATE theo cột, không `checkin_secret`),
//       `submission_upload_links` (SELECT theo cột, không `token_hash`), `zoom_webhook_events` (SELECT/UPDATE theo cột,
//       không ghi được `payload`); và MỌI quyền worker có trên MỌI bảng bốn schema khớp danh sách đã duyệt từ trạng thái
//       `GRANT ALL` của CI (quyền ghi/TRUNCATE/REFERENCES/TRIGGER còn lại từ lần cấp rộng bị thu).
//
// Phép đo là quyền THẬT: `has_column_privilege` cho từng cột thật, và câu SQL chạy dưới `SET ROLE hnca_worker_user`
// (mã lỗi 42501 = bị từ chối). Danh sách cột kỳ vọng lấy từ `lib/pii-column-grants.mjs` — cùng nguồn với
// `db-pii-column-grants` (cụm giống prod), nên hai test không thể lệch nhau.
//
// Chạy trên `DATABASE_URL` dưới khoá chung `db-grant-lock` vì áp lại migration và file grants đổi quyền cả DB.
// DB của CI `GRANT ALL` cho worker trước khi chạy: mỗi ca tự dựng lại trạng thái RỘNG (tương đương CI và prod trước khi áp
// file grants mới) rồi áp theo thứ tự cần thử.
// =============================================================================
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";
import { duyetCuaBang, soQuyenWorkerMoiBang } from "./lib/worker-table-privileges.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-worker-quyen-hep.test.mjs requires DATABASE_URL for a migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-worker-quyen-hep.test.mjs");

const ROOT = new URL("../../", import.meta.url);
const doc = (duongDan) => readFileSync(new URL(duongDan, ROOT), "utf8");
const GRANTS_SQL = doc("db/grants/hnca_worker_user.sql");
const MIGRATION_046_SQL = doc("db/migrations/046_submission_upload_links_worker_cleanup.sql");
const MIGRATION_057_SQL = doc("db/migrations/057_chung_nhan.sql");
const MIGRATION_062_SQL = doc("db/migrations/062_zoom_webhook_worker.sql");
const MIGRATION_068_SQL = doc("db/migrations/068_zoom_diem_danh.sql");

const WORKER = "hnca_worker_user";
const SCHEMAS = ["he_thong", "lop_hoc", "dang_ky", "ho_tro"];
const BANG_THEO_COT = [
  "lop_hoc.chung_nhan",
  "lop_hoc.zoom_participant_intervals",
  "dang_ky.payment_provider_events",
  "lop_hoc.attendance_records",
  "lop_hoc.lesson_progress",
];
const PRIVS = ["SELECT", "INSERT", "UPDATE"];

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.query("RESET ROLE").catch(() => undefined);
    await releaseGrantLock(client);
    await client.end();
  }
}

/** Trạng thái RỘNG của worker: CI (`GRANT ALL` trên mọi bảng và sequence) và prod trước khi áp file grants mới (sequence + default privileges còn USAGE). */
async function dungLaiTrangThaiRong(client) {
  await client.query(`
    GRANT USAGE ON SCHEMA ${SCHEMAS.join(", ")} TO ${WORKER};
    GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA ${SCHEMAS.join(", ")} TO ${WORKER};
    GRANT ALL PRIVILEGES ON ${BANG_THEO_COT.join(", ")} TO ${WORKER};
    GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA ${SCHEMAS.join(", ")} TO ${WORKER};
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA ${SCHEMAS.join(", ")} GRANT USAGE ON SEQUENCES TO ${WORKER};
  `);
}

/** bảng → quyền → cột (đã sắp) mà worker có quyền, đo bằng `has_column_privilege` trên cột thật. */
async function doQuyenCot(client) {
  const ket = {};
  for (const bang of BANG_THEO_COT) {
    ket[bang] = {};
    for (const p of PRIVS) {
      const { rows } = await client.query(
        `SELECT a.attname FROM pg_attribute a
          WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
            AND has_column_privilege($2, a.attrelid, a.attnum, $3)
          ORDER BY a.attname`,
        [bang, WORKER, p],
      );
      ket[bang][p] = rows.map((r) => r.attname);
    }
  }
  return ket;
}

const KY_VONG = Object.fromEntries(
  BANG_THEO_COT.map((bang) => [
    bang,
    Object.fromEntries(PRIVS.map((p) => [p, [...(duyetCuaBang(bang)[p] ?? [])].sort()])),
  ]),
);

async function doQuyenSequence(client) {
  const { rows } = await client.query(
    `SELECT s.schemaname || '.' || s.sequencename AS seq, p.priv
       FROM pg_sequences s CROSS JOIN unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) AS p(priv)
      WHERE s.schemaname = ANY($1) AND has_sequence_privilege($2, s.schemaname || '.' || s.sequencename, p.priv)
      ORDER BY 1, 2`,
    [SCHEMAS, WORKER],
  );
  const { rows: macDinh } = await client.query(
    `SELECT d.defaclnamespace::regnamespace::text AS schema, a.privilege_type
       FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
      WHERE d.defaclobjtype = 'S' AND a.grantee = $1::regrole AND d.defaclnamespace::regnamespace::text = ANY($2)`,
    [WORKER, SCHEMAS],
  );
  return { quyen: rows.map((r) => `${r.seq} ${r.priv}`), macDinh: macDinh.map((r) => `${r.schema} ${r.privilege_type}`) };
}

/** Chạy `sql` dưới role worker trong savepoint: `"tu-choi"` khi 42501, `"duoc"` khi qua được kiểm quyền (kể cả lỗi dữ liệu khác, trừ lỗi lớp 42 khác 42501 — ném ra). */
async function thuDuoiRoleWorker(client, sql) {
  await client.query("SAVEPOINT thu");
  await client.query(`SET LOCAL ROLE ${WORKER}`);
  try {
    await client.query(sql);
    return "duoc";
  } catch (err) {
    if (err.code === "42501") return "tu-choi";
    // Cú pháp / cột / bảng không tồn tại (lớp 42) là câu thử viết sai, không phải "qua được kiểm quyền": ném ra để ca không xanh rỗng.
    if (typeof err.code === "string" && err.code.startsWith("42")) throw err;
    return "duoc";
  } finally {
    // `SET LOCAL ROLE` đứng sau savepoint nên ROLLBACK TO cũng trả role về cũ — kể cả khi câu lệnh vừa làm transaction lỗi.
    await client.query("ROLLBACK TO SAVEPOINT thu");
  }
}

const THU_TUC = {
  // Đúng câu cron lease-reclaim ghép cho `payment_provider_events` (lease-reclaim.repository.ts).
  reclaimPayment: `UPDATE dang_ky.payment_provider_events
      SET processing_status = 'received', lease_token = NULL, lease_expires_at = NULL
    WHERE processing_status = 'processing' AND lease_expires_at < now() RETURNING id`,
  // Đúng câu dựng thư chứng nhận (email-delivery.repository.ts).
  docChungNhan: `SELECT cn.id::text, cn.ma, cn.ho_ten, u.danh_xung, cn.ten_khoa, cn.ten_lop, cn.so_buoi,
      to_char(cn.ngay_bat_dau, 'YYYY-MM-DD'), to_char(cn.ngay_ket_thuc, 'YYYY-MM-DD'), cn.pdf
    FROM lop_hoc.chung_nhan cn JOIN lop_hoc.enrollments e ON e.id = cn.enrollment_id JOIN he_thong.nguoi_dung u ON u.id = e.user_id
    WHERE cn.id = -1 AND e.user_id = -1 AND cn.trang_thai = 'hieu_luc' AND e.status IN ('active', 'completed')`,
  // Đúng hai câu của zoom-webhook.repository.ts.
  chenKhoang: `INSERT INTO lop_hoc.zoom_participant_intervals
      (cohort_session_id, meeting_uuid, enrollment_id, registrant_id, participant_key, display_name, join_at, source)
    VALUES (-1, 'm', NULL, NULL, 'k', NULL, now(), 'webhook')
    ON CONFLICT (meeting_uuid, participant_key, join_at, source) DO NOTHING`,
  dongKhoang: `UPDATE lop_hoc.zoom_participant_intervals SET leave_at = GREATEST(join_at, now())
    WHERE id = (SELECT id FROM lop_hoc.zoom_participant_intervals
                 WHERE cohort_session_id = -1 AND meeting_uuid = 'm' AND participant_key = 'k' AND source = 'webhook' AND leave_at IS NULL
                 ORDER BY join_at DESC, id DESC LIMIT 1 FOR UPDATE)`,
};

// Đúng các câu của repository worker chạm ba bảng đổi ở 7d.
THU_TUC.docBuoi = `SELECT s.id::text, s.cohort_id, s.session_date, s.duration_minutes, s.status, s.release_policy, s.released_at, s.assignment_deadline,
      s.calendar_sequence, s.meeting_id, s.meeting_provider, s.meeting_uuid, s.actual_started_at, s.actual_ended_at, s.attendance_status,
      s.zoom_synced_sequence, s.zoom_sync_attempts, s.zoom_sync_next_at, s.lesson_id
    FROM lop_hoc.cohort_sessions s JOIN lop_hoc.cohorts c ON c.id = s.cohort_id WHERE s.id = -1 AND c.zoom_auto
    ORDER BY s.id FOR UPDATE OF s`;
THU_TUC.moBuoi = `UPDATE lop_hoc.cohort_sessions SET released_at = now(), updated_at = now()
    WHERE released_at IS NULL AND release_policy = 'scheduled' AND session_date <= now() + make_interval(mins => 30)
      AND session_date + make_interval(mins => duration_minutes) > now() - make_interval(hours => 24)
    RETURNING id, cohort_id, session_date`;
THU_TUC.taoMeeting = `UPDATE lop_hoc.cohort_sessions cs
    SET meeting_id = 'm', meeting_provider = 'zoom', meeting_url = NULL, zoom_synced_sequence = 1, zoom_sync_attempts = 0,
        zoom_sync_next_at = NULL, zoom_sync_last_error_code = NULL
    FROM lop_hoc.cohorts c WHERE cs.id = -1 AND c.id = cs.cohort_id AND c.zoom_auto AND cs.status = 'scheduled' AND cs.meeting_id IS NULL`;
THU_TUC.loiDongBo = `UPDATE lop_hoc.cohort_sessions SET zoom_sync_attempts = zoom_sync_attempts + 1, zoom_sync_next_at = now(), zoom_sync_last_error_code = 'x' WHERE id = -1`;
THU_TUC.batDauBuoi = `UPDATE lop_hoc.cohort_sessions SET meeting_uuid = COALESCE(meeting_uuid, 'u'), actual_started_at = COALESCE(actual_started_at, now()), updated_at = now() WHERE id = -1`;
THU_TUC.ketThucBuoi = `UPDATE lop_hoc.cohort_sessions SET actual_ended_at = GREATEST(COALESCE(actual_ended_at, now()), now()),
    attendance_status = COALESCE(attendance_status, 'pending'), updated_at = now() WHERE id = -1`;
THU_TUC.datBanGhi = `UPDATE lop_hoc.cohort_sessions SET recording_r2_key = 'k', updated_at = now() WHERE id = -1`;
// Đúng các câu của zoom-attendance.repository.ts.
THU_TUC.docSession068 = `SELECT cs.id::text, cs.cohort_id::text, cs.lesson_id::text, cs.meeting_uuid, cs.actual_started_at, cs.actual_ended_at,
      cs.attendance_sync_attempts, cs.attendance_sync_first_failed_at
    FROM lop_hoc.cohort_sessions cs
    WHERE cs.attendance_status = 'pending' AND cs.actual_ended_at IS NOT NULL AND cs.actual_ended_at <= now()
      AND (cs.attendance_sync_next_at IS NULL OR cs.attendance_sync_next_at <= now()) ORDER BY cs.actual_ended_at, cs.id LIMIT 5`;
THU_TUC.chotFinal = `UPDATE lop_hoc.cohort_sessions SET attendance_status = 'final', attendance_finalized_at = now(), attendance_sync_attempts = 0,
    attendance_sync_next_at = NULL, attendance_sync_first_failed_at = NULL, attendance_sync_last_error_code = NULL, updated_at = now()
    WHERE id = -1 AND attendance_status = 'pending'`;
THU_TUC.loiDiemDanh = `UPDATE lop_hoc.cohort_sessions SET attendance_sync_attempts = attendance_sync_attempts + 1,
    attendance_sync_first_failed_at = COALESCE(attendance_sync_first_failed_at, now()), attendance_sync_last_error_code = 'x',
    attendance_sync_next_at = now(), updated_at = now() WHERE id = -1 AND attendance_status = 'pending'`;
THU_TUC.baoStaff = `UPDATE lop_hoc.cohort_sessions SET attendance_alerted_at = now() WHERE id IN (SELECT p.id FROM lop_hoc.cohort_sessions p
    WHERE p.attendance_status = 'provisional' AND p.attendance_alerted_at IS NULL ORDER BY p.id FOR UPDATE SKIP LOCKED)`;
THU_TUC.thayKhoang = `DELETE FROM lop_hoc.zoom_participant_intervals WHERE cohort_session_id = -1 AND source IN ('webhook', 'report') AND assigned_by IS NULL`;
THU_TUC.chenKhoangReport = `INSERT INTO lop_hoc.zoom_participant_intervals
      (cohort_session_id, meeting_uuid, enrollment_id, registrant_id, participant_key, display_name, join_at, leave_at, source)
    SELECT -1, 'm', NULL, NULL, 'k', NULL, now(), now(), 'report'
    ON CONFLICT (meeting_uuid, participant_key, join_at, source) DO NOTHING`;
THU_TUC.docKhoang068 = `SELECT enrollment_id::text, join_at, leave_at FROM lop_hoc.zoom_participant_intervals WHERE cohort_session_id = -1 AND enrollment_id IS NOT NULL`;
THU_TUC.ghiDiemDanhMoi = `INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, attendance_minutes, source)
    SELECT -1, -1, 'absent', 0, 'zoom_webhook' ON CONFLICT (enrollment_id, cohort_session_id) DO NOTHING`;
THU_TUC.ghiDiemDanhDoi = `UPDATE lop_hoc.attendance_records ar SET status = 'present', attendance_minutes = 60, updated_at = now()
    WHERE ar.cohort_session_id = -1 AND ar.source = 'zoom_webhook' AND ar.status <> 'excused'
      AND (ar.status, ar.attendance_minutes) IS DISTINCT FROM ('present', 60)`;
THU_TUC.docDiemDanh = `SELECT enrollment_id::text, status FROM lop_hoc.attendance_records WHERE cohort_session_id = -1 AND enrollment_id = ANY(ARRAY[-1]::bigint[])`;
THU_TUC.tienDo = `SELECT id::text, status, video_percent FROM lop_hoc.lesson_progress WHERE enrollment_id = -1 AND lesson_id = -1 FOR UPDATE`;
THU_TUC.chenTienDo = `INSERT INTO lop_hoc.lesson_progress (enrollment_id, lesson_id) VALUES (-1, -1) ON CONFLICT (enrollment_id, lesson_id) DO NOTHING`;
THU_TUC.suaTienDo = `UPDATE lop_hoc.lesson_progress SET status = 'in_progress', completed_at = NULL, last_accessed_at = now() WHERE id = -1`;
THU_TUC.tinHieuTienDo = `SELECT l.completion_policy, c.delivery_mode, l.video_id IS NOT NULL,
      EXISTS (SELECT 1 FROM lop_hoc.assignments a WHERE a.lesson_id = l.id),
      EXISTS (SELECT 1 FROM lop_hoc.attendance_records ar JOIN lop_hoc.cohort_sessions cs ON cs.id = ar.cohort_session_id
               WHERE ar.enrollment_id = e.id AND cs.cohort_id = e.cohort_id AND cs.lesson_id = l.id AND ar.status IN ('present', 'late')),
      EXISTS (SELECT 1 FROM lop_hoc.assignment_submissions s JOIN lop_hoc.assignments a ON a.id = s.assignment_id
               WHERE s.enrollment_id = e.id AND a.lesson_id = l.id AND s.status <> 'draft')
    FROM lop_hoc.enrollments e JOIN lop_hoc.cohorts c ON c.id = e.cohort_id JOIN lop_hoc.lessons l ON l.id = -1 WHERE e.id = -1`;
THU_TUC.donLink = `WITH stale AS (SELECT id FROM lop_hoc.submission_upload_links
      WHERE expires_at < now() - make_interval(hours => 24) OR (used_at IS NOT NULL AND used_at < now() - make_interval(hours => 24)) ORDER BY id LIMIT 10)
    DELETE FROM lop_hoc.submission_upload_links l USING stale WHERE l.id = stale.id
      AND (l.expires_at < now() - make_interval(hours => 24) OR (l.used_at IS NOT NULL AND l.used_at < now() - make_interval(hours => 24)))`;
THU_TUC.docEvent = `SELECT id::text, event_type, event_ts, payload, process_attempts FROM lop_hoc.zoom_webhook_events
    WHERE id = -1 AND processed_at IS NULL FOR UPDATE SKIP LOCKED`;
THU_TUC.eventDen = `SELECT id::text FROM lop_hoc.zoom_webhook_events WHERE processed_at IS NULL AND process_attempts < 5
    AND (next_attempt_at IS NULL OR next_attempt_at <= now()) ORDER BY received_at, id LIMIT 10`;
THU_TUC.eventXong = `UPDATE lop_hoc.zoom_webhook_events SET processed_at = now(), last_error_code = NULL, next_attempt_at = NULL WHERE id = -1`;
THU_TUC.eventLoi = `UPDATE lop_hoc.zoom_webhook_events SET process_attempts = process_attempts + 1, last_error_code = 'x', next_attempt_at = now() WHERE id = -1 AND processed_at IS NULL`;
THU_TUC.donEvent = `DELETE FROM lop_hoc.zoom_webhook_events WHERE id IN (SELECT id FROM lop_hoc.zoom_webhook_events WHERE received_at < now() - make_interval(days => 90) ORDER BY received_at LIMIT 10)`;

const THU_THEO_THU_TU = [
  ["áp migration 046 + 057 + 062 + 068 TRƯỚC, file grants SAU", async (client) => {
    await client.query(MIGRATION_046_SQL);
    await client.query(MIGRATION_057_SQL);
    await client.query(MIGRATION_062_SQL);
    await client.query(MIGRATION_068_SQL);
    await client.query(GRANTS_SQL);
  }],
  ["file grants TRƯỚC, áp lại migration 046 + 057 + 062 + 068 SAU (thứ tự của db/prodlike/setup.sh)", async (client) => {
    await client.query(GRANTS_SQL);
    await client.query(MIGRATION_046_SQL);
    await client.query(MIGRATION_057_SQL);
    await client.query(MIGRATION_062_SQL);
    await client.query(MIGRATION_068_SQL);
  }],
  ["áp file grants hai lần", async (client) => {
    await client.query(GRANTS_SQL);
    await client.query(GRANTS_SQL);
  }],
];

for (const [ten, ap] of THU_THEO_THU_TU) {
  test(`7a/7b/7c — ${ten}: quyền cột đúng danh sách đã duyệt, không quyền sequence`, async () => {
    await withClient(async (client) => {
      await dungLaiTrangThaiRong(client);
      const truoc = await doQuyenCot(client);
      assert.ok(
        truoc["lop_hoc.chung_nhan"].UPDATE.length > 0 && (await doQuyenSequence(client)).quyen.length > 0,
        "tiền điều kiện: worker phải đang có quyền RỘNG trước khi áp, nếu không test xanh rỗng",
      );
      await ap(client);
      assert.deepEqual(await doQuyenCot(client), KY_VONG);
      assert.deepEqual(await doQuyenSequence(client), { quyen: [], macDinh: [] });
      const { lech, soQuyen, soBang } = await soQuyenWorkerMoiBang(client);
      assert.ok(soBang >= 60 && soQuyen >= 200, `chỉ soi ${soBang} bảng / ${soQuyen} quyền — phép đo hỏng`);
      assert.deepEqual(lech, [], "quyền worker trên mọi bảng phải khớp đúng danh sách đã duyệt sau khi áp từ trạng thái rộng");
    });
  });
}

test("7d — từ trạng thái GRANT ALL, file grants thu TRUNCATE/REFERENCES/TRIGGER/INSERT/UPDATE/DELETE còn lại trên bảng chưa từng được cấp", async () => {
  await withClient(async (client) => {
    await dungLaiTrangThaiRong(client);
    const quyenTruoc = async () => {
      const { rows } = await client.query(
        `SELECT p.priv, count(*)::int AS n FROM pg_class c CROSS JOIN unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p(priv)
          WHERE c.relnamespace::regnamespace::text = ANY($1) AND c.relkind IN ('r', 'p')
            AND c.relname IN ('outbox_events', 'notifications', 'audit_logs', 'cohorts', 'enrollments', 'payment_provider_events')
            AND has_table_privilege($2, c.oid, p.priv)
          GROUP BY 1 ORDER BY 1`,
        [SCHEMAS, WORKER],
      );
      return Object.fromEntries(rows.map((r) => [r.priv, r.n]));
    };
    const truoc = await quyenTruoc();
    assert.ok(truoc.TRUNCATE > 0 && truoc.REFERENCES > 0 && truoc.TRIGGER > 0 && truoc.DELETE > 0, `tiền điều kiện: trạng thái rộng phải có các quyền này, đo được ${JSON.stringify(truoc)}`);
    await client.query(GRANTS_SQL);
    const { rows: conLai } = await client.query(
      `SELECT c.oid::regclass::text AS bang, p.priv
         FROM pg_class c CROSS JOIN unnest(ARRAY['TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p(priv)
        WHERE c.relnamespace::regnamespace::text = ANY($1) AND c.relkind IN ('r', 'p') AND has_table_privilege($2, c.oid, p.priv)`,
      [SCHEMAS, WORKER],
    );
    assert.deepEqual(conLai, [], "worker còn TRUNCATE/REFERENCES/TRIGGER trên bảng nào đó sau khi áp file grants");
  });
});

test("7a — payment_provider_events: cron reclaim chạy được, nhưng không sửa/đọc cột ngoài tập", async () => {
  await withClient(async (client) => {
    await client.query(GRANTS_SQL);
    await client.query("BEGIN");
    assert.equal(await thuDuoiRoleWorker(client, THU_TUC.reclaimPayment), "duoc");
    for (const sql of [
      "UPDATE dang_ky.payment_provider_events SET attempts = 0 WHERE id = -1",
      "UPDATE dang_ky.payment_provider_events SET payload_json = '{}' WHERE id = -1",
      "UPDATE dang_ky.payment_provider_events SET raw_body = '' WHERE id = -1",
      "UPDATE dang_ky.payment_provider_events SET processing_status = 'processed', processed_at = now() WHERE id = -1",
      "SELECT raw_body FROM dang_ky.payment_provider_events",
      "SELECT payload_json FROM dang_ky.payment_provider_events",
      "SELECT lease_token FROM dang_ky.payment_provider_events",
      "SELECT 1 FROM dang_ky.payment_provider_events WHERE attempts > 3",
      "DELETE FROM dang_ky.payment_provider_events WHERE id = -1",
    ]) {
      assert.equal(await thuDuoiRoleWorker(client, sql), "tu-choi", sql);
    }
    await client.query("ROLLBACK");
  });
});

test("7b — chung_nhan: đọc đủ cột dựng thư, không đọc người ký/ngày cấp/thông tin thu hồi/người cấp, không ghi", async () => {
  await withClient(async (client) => {
    await client.query(GRANTS_SQL);
    await client.query("BEGIN");
    assert.equal(await thuDuoiRoleWorker(client, THU_TUC.docChungNhan), "duoc");
    for (const cot of ["nguoi_ky", "ngay_cap", "thu_hoi_at", "thu_hoi_by", "ly_do_thu_hoi", "cap_by", "created_at"]) {
      assert.equal(await thuDuoiRoleWorker(client, `SELECT ${cot} FROM lop_hoc.chung_nhan`), "tu-choi", `SELECT ${cot}`);
    }
    for (const sql of [
      "UPDATE lop_hoc.chung_nhan SET trang_thai = 'da_thu_hoi' WHERE id = -1",
      "DELETE FROM lop_hoc.chung_nhan WHERE id = -1",
    ]) {
      assert.equal(await thuDuoiRoleWorker(client, sql), "tu-choi", sql);
    }
    await client.query("ROLLBACK");
  });
});

test("7b — zoom_participant_intervals: chèn và đóng khoảng chạy được, không sửa cột khác, không đọc cột ngoài tập", async () => {
  await withClient(async (client) => {
    await client.query(GRANTS_SQL);
    await client.query("BEGIN");
    assert.equal(await thuDuoiRoleWorker(client, THU_TUC.chenKhoang), "duoc");
    assert.equal(await thuDuoiRoleWorker(client, THU_TUC.dongKhoang), "duoc");
    // Job điểm danh Zoom (068): chèn khoảng `report` kèm `leave_at`, đọc khoảng đã khớp, thay khoảng của buổi (DELETE theo `assigned_by IS NULL`).
    for (const sql of [THU_TUC.chenKhoangReport, THU_TUC.docKhoang068, THU_TUC.thayKhoang]) {
      assert.equal(await thuDuoiRoleWorker(client, sql), "duoc", sql);
    }
    for (const sql of [
      "UPDATE lop_hoc.zoom_participant_intervals SET display_name = 'x' WHERE id = -1",
      "UPDATE lop_hoc.zoom_participant_intervals SET join_at = now() WHERE id = -1",
      "UPDATE lop_hoc.zoom_participant_intervals SET enrollment_id = NULL WHERE id = -1",
      "UPDATE lop_hoc.zoom_participant_intervals SET assigned_by = NULL WHERE id = -1",
      "SELECT display_name FROM lop_hoc.zoom_participant_intervals",
      "SELECT registrant_id FROM lop_hoc.zoom_participant_intervals",
      "SELECT created_at FROM lop_hoc.zoom_participant_intervals",
      "INSERT INTO lop_hoc.zoom_participant_intervals (cohort_session_id, meeting_uuid, participant_key, join_at, source, assigned_by) VALUES (-1, 'm', 'k', now(), 'report', NULL)",
      "TRUNCATE lop_hoc.zoom_participant_intervals",
    ]) {
      assert.equal(await thuDuoiRoleWorker(client, sql), "tu-choi", sql);
    }
    await client.query("ROLLBACK");
  });
});

test("7c — INSERT vào bảng identity không cần USAGE sequence; bảng serial thì cần (đối chứng cho phép đo)", async () => {
  await withClient(async (client) => {
    await client.query(GRANTS_SQL);
    await client.query("BEGIN");
    await client.query(`
      CREATE TABLE he_thong.zz_thu_identity (id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, v INT);
      CREATE TABLE he_thong.zz_thu_serial (id BIGSERIAL PRIMARY KEY, v INT);
      GRANT INSERT ON he_thong.zz_thu_identity, he_thong.zz_thu_serial TO ${WORKER};
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA he_thong FROM ${WORKER};
    `);
    assert.equal(await thuDuoiRoleWorker(client, "INSERT INTO he_thong.zz_thu_identity (v) VALUES (1)"), "duoc");
    assert.equal(
      await thuDuoiRoleWorker(client, "INSERT INTO he_thong.zz_thu_serial (v) VALUES (1)"),
      "tu-choi",
      "đối chứng: INSERT vào bảng serial không có USAGE phải bị từ chối — nếu không, phép đo này không phân biệt được gì",
    );
    await client.query("ROLLBACK");
  });
});

test("7c — bảng worker ghi được không có cột default nextval(), không hàm/trigger gọi nextval/setval", async () => {
  await withClient(async (client) => {
    await client.query(GRANTS_SQL);
    const { rows: ghi } = await client.query(
      `SELECT c.oid::regclass::text AS bang
         FROM pg_class c
        WHERE c.relnamespace::regnamespace::text = ANY($1) AND c.relkind IN ('r', 'p')
          AND (has_table_privilege($2, c.oid, 'INSERT') OR has_any_column_privilege($2, c.oid, 'INSERT'))
        ORDER BY 1`,
      [SCHEMAS, WORKER],
    );
    assert.ok(ghi.length >= 5, `chỉ thấy ${ghi.length} bảng worker INSERT được — phép đo hỏng`);
    const { rows: serial } = await client.query(
      `SELECT d.adrelid::regclass::text || '.' || a.attname AS cot
         FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
        WHERE d.adrelid = ANY($1::regclass[]) AND pg_get_expr(d.adbin, d.adrelid) ILIKE '%nextval%'`,
      [ghi.map((r) => r.bang)],
    );
    assert.deepEqual(
      serial,
      [],
      "bảng worker INSERT được có cột default nextval(): worker cần USAGE trên sequence đó — thêm GRANT USAGE ON SEQUENCE vào db/grants/hnca_worker_user.sql",
    );
    const { rows: ham } = await client.query(
      `SELECT n.nspname || '.' || p.proname AS ham FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = ANY($1) AND p.prosrc ~* '\\m(nextval|setval|currval|lastval)\\M'`,
      [SCHEMAS],
    );
    assert.deepEqual(ham.map((r) => r.ham), [], "hàm trong bốn schema gọi nextval/setval: worker chạy chúng cần USAGE sequence");
  });
});

test("7d — cohort_sessions: mọi câu job chạm chạy được, nhưng không đọc/ghi secret, địa điểm, lịch gốc của buổi", async () => {
  await withClient(async (client) => {
    await client.query(GRANTS_SQL);
    await client.query("BEGIN");
    for (const sql of [
      THU_TUC.docBuoi, THU_TUC.moBuoi, THU_TUC.taoMeeting, THU_TUC.loiDongBo, THU_TUC.batDauBuoi, THU_TUC.ketThucBuoi, THU_TUC.datBanGhi,
      THU_TUC.docSession068, THU_TUC.chotFinal, THU_TUC.loiDiemDanh, THU_TUC.baoStaff,
    ]) {
      assert.equal(await thuDuoiRoleWorker(client, sql), "duoc", sql);
    }
    for (const cot of ["checkin_secret", "checkin_opened_at", "meeting_recording_id", "recording_set_at", "calendar_event_uid", "location_map_url", "bai_tap_bat_buoc", "created_at", "meeting_url", "recording_r2_key", "updated_at", "zoom_sync_last_error_code", "attendance_finalized_at", "attendance_sync_last_error_code"]) {
      assert.equal(await thuDuoiRoleWorker(client, `SELECT ${cot} FROM lop_hoc.cohort_sessions`), "tu-choi", `SELECT ${cot}`);
    }
    for (const cot of ["checkin_secret", "checkin_opened_at", "meeting_recording_id", "recording_set_at", "calendar_event_uid", "location_name", "session_date", "duration_minutes", "release_policy", "lesson_id", "cohort_id", "status", "calendar_sequence", "assignment_deadline", "bai_tap_bat_buoc", "created_at"]) {
      assert.equal(await thuDuoiRoleWorker(client, `UPDATE lop_hoc.cohort_sessions SET ${cot} = ${cot} WHERE id = -1`), "tu-choi", `UPDATE ${cot}`);
    }
    for (const sql of [
      "DELETE FROM lop_hoc.cohort_sessions WHERE id = -1",
      "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date) VALUES (-1, -1, now())",
    ]) {
      assert.equal(await thuDuoiRoleWorker(client, sql), "tu-choi", sql);
    }
    await client.query("ROLLBACK");
  });
});

test("7d — submission_upload_links: job dọn chạy được, nhưng không đọc token_hash/user_id/assignment_id/cohort_id, không ghi", async () => {
  await withClient(async (client) => {
    await client.query(GRANTS_SQL);
    await client.query("BEGIN");
    assert.equal(await thuDuoiRoleWorker(client, THU_TUC.donLink), "duoc");
    for (const cot of ["token_hash", "user_id", "assignment_id", "cohort_id", "created_at"]) {
      assert.equal(await thuDuoiRoleWorker(client, `SELECT ${cot} FROM lop_hoc.submission_upload_links`), "tu-choi", `SELECT ${cot}`);
    }
    for (const sql of [
      "UPDATE lop_hoc.submission_upload_links SET used_at = now() WHERE id = -1",
      "INSERT INTO lop_hoc.submission_upload_links (token_hash, user_id, assignment_id, cohort_id, expires_at) VALUES ('h', -1, -1, -1, now())",
    ]) {
      assert.equal(await thuDuoiRoleWorker(client, sql), "tu-choi", sql);
    }
    await client.query("ROLLBACK");
  });
});

test("7d — zoom_webhook_events: job áp event chạy được, nhưng không sửa payload/dedupe_key, không đọc dedupe_key/last_error_code, không INSERT", async () => {
  await withClient(async (client) => {
    await client.query(GRANTS_SQL);
    await client.query("BEGIN");
    for (const sql of [THU_TUC.eventDen, THU_TUC.docEvent, THU_TUC.eventXong, THU_TUC.eventLoi, THU_TUC.donEvent]) {
      assert.equal(await thuDuoiRoleWorker(client, sql), "duoc", sql);
    }
    for (const sql of [
      "UPDATE lop_hoc.zoom_webhook_events SET payload = '{}' WHERE id = -1",
      "UPDATE lop_hoc.zoom_webhook_events SET dedupe_key = 'x' WHERE id = -1",
      "UPDATE lop_hoc.zoom_webhook_events SET event_type = 'x' WHERE id = -1",
      "UPDATE lop_hoc.zoom_webhook_events SET received_at = now() WHERE id = -1",
      "SELECT dedupe_key FROM lop_hoc.zoom_webhook_events",
      "SELECT last_error_code FROM lop_hoc.zoom_webhook_events",
      "INSERT INTO lop_hoc.zoom_webhook_events (dedupe_key, event_type, payload) VALUES ('d', 't', '{}')",
    ]) {
      assert.equal(await thuDuoiRoleWorker(client, sql), "tu-choi", sql);
    }
    await client.query("ROLLBACK");
  });
});

test("7e — attendance_records và lesson_progress: câu của job điểm danh chạy được, nhưng chỉ theo cột: không đổi nguồn/ghi danh/người sửa, không DELETE", async () => {
  await withClient(async (client) => {
    await client.query(GRANTS_SQL);
    await client.query("BEGIN");
    for (const sql of [
      THU_TUC.docDiemDanh, THU_TUC.ghiDiemDanhMoi, THU_TUC.ghiDiemDanhDoi,
      THU_TUC.tienDo, THU_TUC.chenTienDo, THU_TUC.suaTienDo, THU_TUC.tinHieuTienDo,
    ]) {
      assert.equal(await thuDuoiRoleWorker(client, sql), "duoc", sql);
    }
    for (const sql of [
      "UPDATE lop_hoc.attendance_records SET source = 'zoom_webhook' WHERE id = -1",
      "UPDATE lop_hoc.attendance_records SET enrollment_id = enrollment_id WHERE id = -1",
      "UPDATE lop_hoc.attendance_records SET cohort_session_id = cohort_session_id WHERE id = -1",
      "UPDATE lop_hoc.attendance_records SET updated_by = NULL WHERE id = -1",
      "SELECT updated_by FROM lop_hoc.attendance_records",
      "SELECT updated_at FROM lop_hoc.attendance_records",
      "INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, source, updated_by) VALUES (-1, -1, 'absent', 'zoom_webhook', NULL)",
      "DELETE FROM lop_hoc.attendance_records WHERE id = -1",
      "TRUNCATE lop_hoc.attendance_records",
      "UPDATE lop_hoc.lesson_progress SET video_percent = 100 WHERE id = -1",
      "UPDATE lop_hoc.lesson_progress SET enrollment_id = enrollment_id WHERE id = -1",
      "SELECT video_position_sec FROM lop_hoc.lesson_progress",
      "SELECT last_accessed_at FROM lop_hoc.lesson_progress",
      "INSERT INTO lop_hoc.lesson_progress (enrollment_id, lesson_id, status) VALUES (-1, -1, 'completed')",
      "DELETE FROM lop_hoc.lesson_progress WHERE id = -1",
    ]) {
      assert.equal(await thuDuoiRoleWorker(client, sql), "tu-choi", sql);
    }
    await client.query("ROLLBACK");
  });
});
