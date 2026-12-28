// LOAD-RAG-01 (`docs/spec/10. SPEC-testing.md §8`) — seed/cleanup tối thiểu để
// POST /v1/bot/rag/query (API-BOT-24) đi qua được cả pipeline thật trước khi
// chạm Qdrant:
//   1. BotIngressClassGuard (Class C) — cần he_thong.telegram_accounts +
//      he_thong.user_roles(role='student') khớp X-Bot-Actor-Telegram-User-Id.
//   2. TelegramContextGuard — cần he_thong.telegram_contexts khớp
//      (X-Bot-Actor-Telegram-Chat-Id, X-Bot-Actor-Message-Thread-Id),
//      context_type='dm' (route @AllowedContexts("dm", "cohort_group")).
//   3. RagQueryService bước 1 — EnrollmentService.hasActiveEnrollment cần
//      lop_hoc.enrollments.status='active' cho (user, cohort_id trong body).
//   4. RagQueryService bước 2 — CurriculumService.resolveAllowedLessonsForRag
//      cần >=1 lop_hoc.cohort_sessions với release_policy<>'locked' AND
//      released_at IS NOT NULL AND released_at <= now().
//
// KHÔNG seed dữ liệu Qdrant — collection `curriculum_chunks` production hiện
// đang RỖNG (đã dọn sau B18 dry-run, xem CONTEXT.md 2026-08-22), nên
// `vectorStore.search()` trả `[]` — ĐÚNG Ý, load test đo throughput/latency
// của round-trip (permission-check + network Qdrant + response), không đo
// độ chính xác kết quả. An toàn tuyệt đối cho collection thật vì `search()`
// KHÔNG BAO GIỜ ghi (`RagModule` là "consumer READ-ONLY tại runtime", §2
// SPEC-rag) — chạy N lần tuỳ ý không để lại rác trong Qdrant.
//
// Mọi row seed đều mang marker cố định dễ nhận diện + tự dọn (cleanup tra
// lại id qua marker, KHÔNG hardcode id số — an toàn dù chạy lại nhiều lần).
// KHÔNG BAO GIỜ chạy script này nhắm DATABASE_URL production (`hnca`) — CHỈ
// `hnca_test`/`hnca_b2_test`/DB test cục bộ (RULES §E8 🔴).
//
// Dùng: node --env-file=.env db/rag-load-test-seed.mjs <seed|cleanup>
import { Client } from "pg";

const mode = process.argv[2];
if (mode !== "seed" && mode !== "cleanup") {
  console.error("Usage: node db/rag-load-test-seed.mjs <seed|cleanup>");
  process.exit(2);
}

// Markers cố định — KHÔNG đổi giữa seed/cleanup, và KHÔNG đổi giữa các lần
// chạy (để cleanup luôn tìm lại đúng row đã seed, kể cả nếu seed chạy 2 lần
// liên tiếp mà chưa cleanup — seed tự dọn sạch trước khi insert lại).
const MARK = {
  courseSlug: "load-test-rag-01-course",
  versionCode: "LOAD-RAG-01",
  cohortCode: "LOAD-RAG-01-COHORT",
  userEmail: "load-test-rag-01@internal.invalid",
  telegramUserId: 999000000001n,
  telegramChatId: 999000000001n, // DM: chat_id == user_id (Telegram convention private chat)
};

// Guard cứng (review độc lập 2026-08-24 chỉ ra script trước đó KHÔNG có
// safety check nào, chỉ cảnh báo bằng comment/README — không đủ, vì đây là
// script GHI DB): chặn chạy nếu DATABASE_URL trỏ đúng tên DB production
// (`hnca`, xem `.ai/CONTEXT.md`) HOẶC không rõ ràng là DB test (tên DB
// không chứa "test"). Không đọc được tên DB (URL dị dạng) -> chặn luôn,
// fail-closed. RULES §E8 🔴 "Load test nhắm production thật".
function assertNotProductionDatabase(databaseUrl) {
  const match = /\/([^/?]+)(\?.*)?$/.exec(databaseUrl ?? "");
  const dbName = match?.[1];
  if (!dbName) {
    throw new Error(
      "DATABASE_URL không đọc được tên DB (fail-closed) — không chạy seed/cleanup.",
    );
  }
  if (dbName === "hnca") {
    throw new Error(
      `DATABASE_URL trỏ đúng tên DB production ("hnca") — TUYỆT ĐỐI KHÔNG chạy seed/cleanup ở đây (RULES §E8 🔴).`,
    );
  }
  if (!dbName.toLowerCase().includes("test")) {
    throw new Error(
      `DATABASE_URL trỏ DB "${dbName}" — tên không chứa "test", không đủ rõ ràng đây là DB test. ` +
        `Đổi DATABASE_URL sang DB test (vd hnca_test) trước khi chạy.`,
    );
  }
}

assertNotProductionDatabase(process.env.DATABASE_URL);

const client = new Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

async function cleanup() {
  // Thứ tự XOÁ ngược FK — enrollments/cohort_sessions trước cohorts, v.v.
  await client.query(
    `DELETE FROM lop_hoc.enrollments
     WHERE cohort_id IN (SELECT id FROM lop_hoc.cohorts WHERE code = $1)`,
    [MARK.cohortCode],
  );
  await client.query(
    `DELETE FROM lop_hoc.cohort_sessions
     WHERE cohort_id IN (SELECT id FROM lop_hoc.cohorts WHERE code = $1)`,
    [MARK.cohortCode],
  );
  // telegram_contexts.cohort_id REFERENCES lop_hoc.cohorts(id) KHÔNG có
  // ON DELETE CASCADE (migration 007 dòng 87) — PHẢI xoá TRƯỚC cohorts,
  // nếu không `DELETE FROM lop_hoc.cohorts` bên dưới sẽ vỡ FK constraint
  // (bug thật bắt được khi tự rà lại thứ tự XOÁ trước khi chạy thật).
  await client.query(`DELETE FROM he_thong.telegram_contexts WHERE telegram_chat_id = $1`, [
    MARK.telegramChatId,
  ]);
  await client.query(`DELETE FROM lop_hoc.cohorts WHERE code = $1`, [MARK.cohortCode]);
  await client.query(
    `DELETE FROM lop_hoc.lessons
     WHERE curriculum_version_id IN (
       SELECT id FROM lop_hoc.curriculum_versions WHERE version_code = $1
     )`,
    [MARK.versionCode],
  );
  await client.query(
    `DELETE FROM lop_hoc.curriculum_versions WHERE version_code = $1`,
    [MARK.versionCode],
  );
  await client.query(`DELETE FROM lop_hoc.courses WHERE slug = $1`, [MARK.courseSlug]);
  await client.query(`DELETE FROM he_thong.telegram_accounts WHERE telegram_user_id = $1`, [
    MARK.telegramUserId,
  ]);
  await client.query(
    `DELETE FROM he_thong.user_roles
     WHERE user_id IN (SELECT id FROM he_thong.nguoi_dung WHERE email = $1)`,
    [MARK.userEmail],
  );
  await client.query(`DELETE FROM he_thong.nguoi_dung WHERE email = $1`, [MARK.userEmail]);
}

async function seed() {
  await client.query("BEGIN");
  try {
    const user = await client.query(
      `INSERT INTO he_thong.nguoi_dung (email, ho_ten, is_active)
       VALUES ($1, 'LOAD-RAG-01 Test User', TRUE)
       RETURNING id`,
      [MARK.userEmail],
    );
    const userId = user.rows[0].id;

    await client.query(
      `INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, 'student')`,
      [userId],
    );

    await client.query(
      `INSERT INTO he_thong.telegram_accounts (user_id, telegram_user_id, telegram_username)
       VALUES ($1, $2, 'load_rag_01_test')`,
      [userId, MARK.telegramUserId],
    );

    const course = await client.query(
      `INSERT INTO lop_hoc.courses (slug, title, is_published)
       VALUES ($1, 'LOAD-RAG-01 Test Course', TRUE)
       RETURNING id`,
      [MARK.courseSlug],
    );
    const courseId = course.rows[0].id;

    const version = await client.query(
      `INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title)
       VALUES ($1, $2, 'LOAD-RAG-01 Test Version')
       RETURNING id`,
      [courseId, MARK.versionCode],
    );
    const versionId = version.rows[0].id;

    const lesson = await client.query(
      `INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title)
       VALUES ($1, 1, 'LOAD-RAG-01 Test Lesson')
       RETURNING id`,
      [versionId],
    );
    const lessonId = lesson.rows[0].id;

    await client.query(
      "UPDATE lop_hoc.curriculum_versions SET status = 'published' WHERE id = $1",
      [versionId],
    );

    const cohort = await client.query(
      `INSERT INTO lop_hoc.cohorts
         (course_id, curriculum_version_id, code, title, start_date, status)
       VALUES ($1, $2, $3, 'LOAD-RAG-01 Test Cohort', CURRENT_DATE, 'in_progress')
       RETURNING id`,
      [courseId, versionId, MARK.cohortCode],
    );
    const cohortId = cohort.rows[0].id;

    // release_policy='manual_open' + released_at trong quá khứ -> allowed
    // ngay (INV-RAG-001: released_at <= now()).
    await client.query(
      `INSERT INTO lop_hoc.cohort_sessions
         (cohort_id, lesson_id, session_date, calendar_event_uid, release_policy, released_at)
       VALUES ($1, $2, now() - interval '1 day', 'load-rag-01-session', 'manual_open', now() - interval '1 hour')`,
      [cohortId, lessonId],
    );

    await client.query(
      `INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at)
       VALUES ($1, $2, 'active', now())`,
      [userId, cohortId],
    );

    await client.query(
      `INSERT INTO he_thong.telegram_contexts
         (telegram_chat_id, message_thread_id, context_type, cohort_id, title)
       VALUES ($1, 0, 'dm', $2, 'LOAD-RAG-01 Test DM Context')`,
      [MARK.telegramChatId, cohortId],
    );

    await client.query("COMMIT");

    console.log("LOAD-RAG-01 seed OK. Dùng các giá trị sau cho autocannon:");
    console.log(`  LOAD_TEST_TELEGRAM_USER_ID=${MARK.telegramUserId}`);
    console.log(`  LOAD_TEST_TELEGRAM_CHAT_ID=${MARK.telegramChatId}`);
    console.log(`  LOAD_TEST_COHORT_ID=${cohortId}`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

try {
  if (mode === "seed") {
    // Idempotent: dọn sạch marker cũ (nếu có, từ lần chạy trước chưa cleanup)
    // trước khi insert lại — tránh lỗi UNIQUE constraint khi chạy 2 lần.
    await cleanup();
    await seed();
  } else {
    await cleanup();
    console.log("LOAD-RAG-01 cleanup OK — đã xoá sạch toàn bộ seed data theo marker.");
  }
} finally {
  await client.end();
}
