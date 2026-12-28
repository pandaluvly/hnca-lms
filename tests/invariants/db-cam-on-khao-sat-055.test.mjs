import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const ROLE = "hnca_zalobot_user";
const SURVEY_INTRO = "Góp ý cuối khoá — {tên khoá}, lớp {mã lớp}. Đội ngũ Hưng Nghiệp Cùng AI mong nhận góp ý của anh/chị để điều chỉnh chương trình. Anh/chị chọn gửi kèm họ tên hoặc không; nếu không kèm tên, giảng viên và quản trị không thấy tên anh/chị cạnh câu trả lời.";
const SURVEY_THANK_YOU = "Cảm ơn anh/chị đã dành thời gian góp ý. Đội ngũ Hưng Nghiệp Cùng AI sẽ đọc phản hồi để điều chỉnh chương trình.";
const SURVEY_V1_QUESTIONS = [
  [0, "single_choice", "Anh/chị muốn gửi góp ý này:", true, ["Kèm họ tên", "Không kèm tên"]],
  [1, "nps_10", "Anh/chị sẵn sàng giới thiệu khoá học này cho người có nhu cầu học tương tự ở mức nào? (0 = hoàn toàn không, 10 = hoàn toàn sẵn sàng)", true, null],
  [20, "rating_5", "Nhìn chung, anh/chị hài lòng với khoá học ở mức nào? (1 Rất không hài lòng … 5 Rất hài lòng)", true, null],
  [21, "rating_5_per_session", "Anh/chị hài lòng với từng buổi ở mức nào? (có thể bỏ qua buổi chưa tham gia)", false, null],
  [30, "multiple_choice", "Tính đến lúc trả lời, anh/chị đã hoàn thành những kết quả nào?", true, ["Bản đồ ứng dụng AI cho công việc/doanh nghiệp", "Bản thử nghiệm trợ lý AI cho một việc lặp lại", "Bản yêu cầu cụ thể giao việc cho AI", "Khung nội dung đào tạo hoặc sản phẩm chuyên môn", "Hướng tổ chức tài liệu, tri thức nội bộ", "Cách kiểm tra kết quả AI trước khi dùng", "Phác thảo quy trình trang bán hàng với AI", "Kế hoạch áp dụng AI trong 72 giờ", "Kết quả khác (ô nhập bắt buộc khi chọn)", "Chưa hoàn thành kết quả nào (loại trừ các mục khác)"]],
  [40, "long_text", "Cảm nhận nổi bật nhất của anh/chị sau khoá học là gì?", false, null],
  [50, "long_text", "Bài học hoặc góc nhìn nào đọng lại rõ nhất với anh/chị sau khoá học? (Nếu chưa có điều nào rõ ràng, anh/chị cứ ghi như vậy.)", true, null],
  [60, "long_text", "Trong 72 giờ tới, anh/chị muốn thử áp dụng điều gì từ khoá học vào công việc?", false, null],
  [80, "single_choice", "Nếu học tiếp, anh/chị muốn ưu tiên chủ đề nào nhất?", true, ["Trợ lý AI và AI Agent cho công việc", "Quản lý tri thức và chuẩn hoá tài liệu", "Tự động hoá công việc bằng n8n, Make hoặc Zapier", "Xây dựng ứng dụng với AI hỗ trợ viết mã", "AI cho bán hàng và chăm sóc khách hàng", "AI cho tiếp thị và sáng tạo nội dung", "AI cho nhân sự và đào tạo", "AI cho tài chính và phân tích dữ liệu", "Sử dụng AI an toàn và bảo vệ dữ liệu", "Xây dựng lộ trình ứng dụng AI cho doanh nghiệp", "Chủ đề khác (ô nhập bắt buộc)", "Chưa xác định được chủ đề ưu tiên", "Chưa có nhu cầu học tiếp"]],
  [90, "single_choice", "Nếu học tiếp, anh/chị muốn ưu tiên cách tham gia nào?", false, ["Trực tuyến qua Zoom", "Trực tiếp tại lớp", "Kết hợp trực tuyến và trực tiếp", "Chưa có ưu tiên", "Cách khác (ô nhập bắt buộc)"]],
  [100, "single_choice", "Anh/chị có muốn đội ngũ Hưng Nghiệp Cùng AI liên hệ qua email của tài khoản về việc học tiếp không?", false, ["Có, vui lòng gửi thông tin về chương trình phù hợp trước", "Có, vui lòng liên hệ để trao đổi về một buổi tư vấn 1:1", "Chưa cần liên hệ lúc này"]],
  [110, "long_text", "Nếu chỉ chọn một điều cần thay đổi để khoá học phù hợp hơn với nhu cầu của anh/chị, đó là điều gì? (Nếu chưa có đề xuất, anh/chị có thể ghi \"Chưa có đề xuất\".)", true, null],
  [120, "single_choice", "Đội ngũ Hưng Nghiệp Cùng AI có thể trích cảm nhận của anh/chị ở câu 4 và 5 để giới thiệu khoá học trên website, Facebook và Zalo của Hưng Nghiệp Cùng AI không? Note: \"Đội ngũ có thể rút gọn câu chữ nhưng không đổi ý. Anh/chị rút lại đồng ý bất cứ lúc nào qua support@hungnghiepcungai.com; nội dung sẽ được gỡ trong 7 ngày.\"", false, ["Được, ghi họ tên đầy đủ", "Được, chỉ ghi tên gọi (ví dụ \"anh Huy\")", "Được, không ghi tên", "Không"]],
];
const EXISTING_TABLES = [
  "he_thong.zalo_session_reminders",
  "he_thong.zalo_group_cohorts",
  "lop_hoc.cohorts",
  "lop_hoc.cohort_sessions",
  "lop_hoc.enrollments",
];

if (!DATABASE_URL) throw new Error("db-cam-on-khao-sat-055.test.mjs cần DATABASE_URL của DB test.");
assertNotProductionDatabase(DATABASE_URL, "db-cam-on-khao-sat-055.test.mjs");

const MIGRATION_BODY = readFileSync(
  new URL("../../db/migrations/055_cam_on_khao_sat.sql", import.meta.url),
  "utf8",
).replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const MIGRATION_054_BODY = readFileSync(
  new URL("../../db/migrations/054_session_reminders.sql", import.meta.url),
  "utf8",
).replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");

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

async function privilegeSnapshot(client) {
  const [tablePrivileges, columnPrivileges] = await Promise.all([
    client.query(
      `SELECT table_schema, table_name, privilege_type
       FROM information_schema.role_table_grants
       WHERE grantee = $1 AND (table_schema || '.' || table_name) = ANY($2::text[])
       ORDER BY table_schema, table_name, privilege_type`,
      [ROLE, EXISTING_TABLES],
    ),
    client.query(
      `SELECT table_schema, table_name, column_name, privilege_type
       FROM information_schema.column_privileges
       WHERE grantee = $1 AND (table_schema || '.' || table_name) = ANY($2::text[])
       ORDER BY table_schema, table_name, column_name, privilege_type`,
      [ROLE, EXISTING_TABLES],
    ),
  ]);
  return { tablePrivileges: tablePrivileges.rows, columnPrivileges: columnPrivileges.rows };
}

function assertNoPrivilegeRemoved(before, after) {
  for (const [kind, rows] of Object.entries(before)) {
    const afterRows = new Set(after[kind].map((row) => JSON.stringify(row)));
    for (const row of rows) {
      assert.ok(afterRows.has(JSON.stringify(row)), `migration 055 thu hồi quyền zalo-bot: ${JSON.stringify(row)}`);
    }
  }
}

test("migration 055: áp lại được, seed v1 đầy đủ và chỉ thêm thank_you/student_choice/rating_5_per_session", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await client.query(MIGRATION_BODY);
    await client.query(MIGRATION_BODY);

    const { rows: forms } = await client.query(
      `SELECT version.version_code, version.intro_text, version.thank_you_text
       FROM lop_hoc.forms form
       JOIN lop_hoc.form_versions version ON version.form_id = form.id
       WHERE form.code = 'khao-sat-cuoi-khoa-co-ban' AND version.version_code = 'v1'
       GROUP BY version.id`,
    );
    assert.deepEqual(forms, [{ version_code: "v1", intro_text: SURVEY_INTRO, thank_you_text: SURVEY_THANK_YOU }]);

    const { rows: questions } = await client.query(
      `SELECT question.order_index, question.question_type, question.label, question.is_required, question.options_json
       FROM lop_hoc.forms form
       JOIN lop_hoc.form_versions version ON version.form_id = form.id
       JOIN lop_hoc.form_questions question ON question.form_version_id = version.id
       WHERE form.code = 'khao-sat-cuoi-khoa-co-ban' AND version.version_code = 'v1'
       ORDER BY question.order_index`,
    );
    assert.deepEqual(
      questions.map((question) => [
        question.order_index,
        question.question_type,
        question.label,
        question.is_required,
        question.options_json,
      ]),
      SURVEY_V1_QUESTIONS,
    );

    await client.query(
      "INSERT INTO he_thong.zalo_outbound_messages (thang, chat_id, loai) VALUES ('2026-10', 'l3-055', 'thank_you')",
    );
    await assert.rejects(
      client.query(
        "INSERT INTO he_thong.zalo_outbound_messages (thang, chat_id, loai) VALUES ('2026-10', 'l3-055', 'not_a_kind')",
      ),
      (err) => err.code === "23514",
    );
    await client.query("ROLLBACK");
  });
});

test("migration 055: backfill chỉ theo đúng order_id với JSON true; false, vắng và ghi danh không qua website giữ false", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    const suffix = `055-backfill-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const course = await client.query(
      "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Migration 055 backfill') RETURNING id",
      [`${suffix}-course`],
    );
    const version = await client.query(
      "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'Migration 055 backfill') RETURNING id",
      [course.rows[0].id, suffix],
    );
    const cohort = await client.query(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, 'Migration 055 backfill', CURRENT_DATE) RETURNING id",
      [course.rows[0].id, version.rows[0].id, suffix],
    );
    const userIds = [];
    for (const label of ["true", "false", "absent", "manual"]) {
      const user = await client.query(
        "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id",
        [`${suffix}-${label}@example.test`, `Backfill ${label}`],
      );
      userIds.push(user.rows[0].id);
    }
    const orderIds = [];
    for (const label of ["true", "false", "absent"]) {
      const order = await client.query(
        `INSERT INTO dang_ky.orders (order_code, cohort_id, user_id, customer_name, customer_email, customer_phone, list_price, final_amount, status, paid_at)
         VALUES ($1, $2, $3, 'Backfill', $4, '0900000000', 0, 0, 'paid', now()) RETURNING id`,
        [`${suffix}-${label}`, cohort.rows[0].id, userIds[orderIds.length], `${suffix}-${label}@example.test`],
      );
      orderIds.push(order.rows[0].id);
    }
    const enrollmentIds = [];
    for (const [index, orderId] of orderIds.entries()) {
      const enrollment = await client.query(
        "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, order_id, status, activated_at) VALUES ($1, $2, $3, 'active', now()) RETURNING id",
        [userIds[index], cohort.rows[0].id, orderId],
      );
      enrollmentIds.push(enrollment.rows[0].id);
    }
    const manualEnrollment = await client.query(
      "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id",
      [userIds[3], cohort.rows[0].id],
    );
    enrollmentIds.push(manualEnrollment.rows[0].id);
    for (const [index, payload] of [{ dong_y_nhan_tin: true }, { dong_y_nhan_tin: false }, {}].entries()) {
      await client.query(
        `INSERT INTO dang_ky.website_order_inbox (ma_don_hang, payload, payload_hash, trang_thai, order_id)
         VALUES ($1, $2::jsonb, $3, 'processed', $4)`,
        [`${suffix}-inbox-${index}`, JSON.stringify(payload), `${suffix}-hash-${index}`, orderIds[index]],
      );
    }

    await client.query(MIGRATION_BODY);
    const { rows } = await client.query(
      "SELECT dong_y_nhan_tin FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[]) ORDER BY array_position($1::bigint[], id)",
      [enrollmentIds],
    );
    assert.deepEqual(rows.map((row) => row.dong_y_nhan_tin), [true, false, false, false]);
    await client.query("ROLLBACK");
  });
});

test("migration 055: không thu quyền zalo-bot có trước, nhưng role thật claim được hàng thank-you mới", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    const role = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [ROLE]);
    if (role.rowCount === 0) await client.query(`CREATE ROLE ${ROLE}`);

    await client.query(MIGRATION_054_BODY);
    const before = await privilegeSnapshot(client);
    assert.ok(
      before.columnPrivileges.some(
        (row) => row.table_name === "enrollments" && row.column_name === "status" && row.privilege_type === "SELECT",
      ),
    );
    await client.query(MIGRATION_BODY);
    assertNoPrivilegeRemoved(before, await privilegeSnapshot(client));

    await client.query("SET LOCAL ROLE hnca_zalobot_user");
    await client.query("SELECT 1 FROM he_thong.zalo_cohort_thank_you LIMIT 0");
    await client.query("RESET ROLE");
    await client.query("ROLLBACK");
  });
});

test("migration 055: zalo-bot chỉ đọc course_id của cohort và id/slug của course", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    const role = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [ROLE]);
    if (role.rowCount === 0) await client.query(`CREATE ROLE ${ROLE}`);
    await client.query(MIGRATION_054_BODY);
    await client.query("REVOKE ALL ON lop_hoc.cohorts, lop_hoc.courses FROM hnca_zalobot_user");
    await client.query(MIGRATION_054_BODY);
    await client.query(MIGRATION_BODY);

    await client.query("SET LOCAL ROLE hnca_zalobot_user");
    await client.query("SELECT course_id FROM lop_hoc.cohorts LIMIT 0");
    await client.query("SELECT id, slug FROM lop_hoc.courses LIMIT 0");
    await client.query("SAVEPOINT zalo_cohort_title_denied");
    await assert.rejects(client.query("SELECT title FROM lop_hoc.cohorts LIMIT 0"), (error) => error.code === "42501");
    await client.query("ROLLBACK TO SAVEPOINT zalo_cohort_title_denied");
    await client.query("SAVEPOINT zalo_course_title_denied");
    await assert.rejects(client.query("SELECT title FROM lop_hoc.courses LIMIT 0"), (error) => error.code === "42501");
    await client.query("ROLLBACK TO SAVEPOINT zalo_course_title_denied");
    await client.query("RESET ROLE");
    await client.query("ROLLBACK");
  });
});
