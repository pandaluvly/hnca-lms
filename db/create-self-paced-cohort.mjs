// db/create-self-paced-cohort.mjs
// =============================================================================
// D15 (`.ai/DR-web-hoc-vien-v1.md` §7) — "Tạo lớp thường trực: script/SQL tay cho tới khi có
// wizard lát C." Remediation C-INT-REM: reviewer độc lập (fresh codex gpt-5.6-sol) chỉ ra
// `POST /v1/cohorts` (`create-cohort.dto.ts`) cố ý KHÔNG có `deliveryMode`/pace field — thay
// đổi API đó là NGOÀI scope dispatch này (Plan C Allowed scope liệt kê đúng "scripts/ hoặc db/
// script tạo lớp thường trực, một file, chỉ chạy tay, không tự chạy"). Script này là đường DUY
// NHẤT một operator có để tạo một cohort `self_paced` đúng mô hình D15 cho tới khi có wizard:
//   - `cohorts.delivery_mode = 'self_paced'`, `self_paced_pace_days` normalize (rỗng/`0` -> NULL,
//     KHÔNG BAO GIỜ lưu `0` — DR §7 D15: "lưu NULL, không lưu 0, để không chỗ nào cộng 0 ngày ra
//     hạn giả").
//   - MỞ HẾT bài ngay: một `cohort_sessions` row / lesson của curriculum_version, tất cả
//     `release_policy='manual_open'` + `released_at=now()` (D15 "mở hết ngay khi kích hoạt").
//   - Cùng `session_date` = ngày bắt đầu lớp cho mọi buổi (không có lịch buổi cố định — lớp tự
//     học không dùng session_date để gate nội dung, chỉ release_policy/released_at).
//
// KHÔNG BAO GIỜ đọc `.env`/`--env-file` — `DATABASE_URL` PHẢI khai báo tường minh trên dòng lệnh
// gọi script (`/.env` và `apps/api/.env` có thể trỏ DB PRODUCTION — RULES §BLOCK VPS). Script
// KHÔNG tự giới hạn chỉ chạy trên DB test: nó CÓ THỂ chạy nhắm PRODUCTION (đó là mục đích — staff
// tạo lớp thường trực thật) NÊN mặc định là DRY RUN (chỉ in kế hoạch, không ghi gì) và LUÔN in rõ
// host/tên DB đích trước khi làm bất cứ điều gì; ghi thật đòi `--yes` tường minh.
//
// Dùng:
//   DATABASE_URL=postgresql://user:pass@host:5432/dbname \
//     node db/create-self-paced-cohort.mjs \
//       --curriculum-version-id 42 --code SELF-PACED-01 --title "Khoá X (tự học)" \
//       [--start-date 2026-09-11] [--pace-days 14] [--capacity 100000] \
//       [--timezone Asia/Ho_Chi_Minh] [--yes]
//
// Không có `--yes` -> chỉ in kế hoạch (đọc DB để kiểm curriculum version/lesson/trùng code,
// KHÔNG ghi). Có `--yes` -> ghi thật, MỘT transaction (cohort + toàn bộ cohort_sessions), lỗi ở
// bất kỳ bước nào -> ROLLBACK, không có ghi dở dang. `--code` trùng (kể cả chạy hai lần liên
// tiếp cùng tham số) -> báo lỗi rõ ràng, KHÔNG tạo cohort thứ hai.
// =============================================================================

import { Client } from "pg";

function printUsageAndExit(code) {
  console.error(
    [
      "Dùng: DATABASE_URL=... node db/create-self-paced-cohort.mjs \\",
      "  --curriculum-version-id <id> --code <code> --title <title> \\",
      "  [--start-date YYYY-MM-DD] [--pace-days <int|0|rỗng>] [--capacity <int>] \\",
      "  [--timezone <tz>] [--yes]",
      "",
      "Mặc định KHÔNG có --yes: chỉ đọc DB và in kế hoạch (dry run), không ghi gì.",
    ].join("\n"),
  );
  process.exit(code);
}

function parseArgs(argv) {
  const out = { yes: false };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === "--help" || raw === "-h") {
      printUsageAndExit(0);
    }
    if (raw === "--yes") {
      out.yes = true;
      continue;
    }
    if (!raw.startsWith("--")) {
      console.error(`Tham số không nhận diện được: "${raw}"`);
      printUsageAndExit(2);
    }
    const key = raw.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      // Cho phép "--pace-days" đứng một mình == rỗng (⇒ NULL), các cờ khác vẫn đòi giá trị.
      if (key === "pace-days") {
        out[key] = "";
        continue;
      }
      console.error(`Thiếu giá trị cho --${key}`);
      printUsageAndExit(2);
    }
    out[key] = value;
    i++;
  }
  return out;
}

/**
 * Cùng bẫy đã trả giá ở `create-cohort.dto.ts` (chặng cursor R-03, comment ở đó): regex
 * `YYYY-MM-DD` KHÔNG đủ chặn ngày không tồn tại — `new Date("2026-02-31T00:00:00Z")` KHÔNG phải
 * `Invalid Date`, nó im lặng trượt sang 03/03. Kiểm khứ hồi: parse xong render ngược lại, phải ra
 * đúng chuỗi ban đầu.
 */
function assertValidDateOnly(value, argName) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`--${argName} phải có dạng YYYY-MM-DD, nhận "${value}"`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`--${argName} không phải một ngày thật trên lịch: "${value}"`);
  }
}

/** "Hôm nay" theo giờ Asia/Ho_Chi_Minh (KHÔNG phụ thuộc --timezone của cohort — đó là timezone
 * hiển thị buổi học, khác múi giờ dùng để tính "hôm nay" mặc định cho operator VN). */
function todayInHoChiMinh() {
  // en-CA format ra thẳng YYYY-MM-DD (ISO), tránh phải tự ghép lại chuỗi từ các phần.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/**
 * D15: nhịp `NULL` = không hạn. Panda 11/09: "set = 0 vẫn được" nghĩa là KHÔNG hạn — lưu `NULL`,
 * KHÔNG BAO GIỜ lưu `0` (`chk_cohort_pace_days_positive` DDL cũng chặn `0`/âm ở tầng DB, đây là
 * hàng rào thứ hai ở tầng script, fail sớm với thông báo rõ thay vì để Postgres ném lỗi CHECK).
 */
function normalizePaceDays(raw) {
  if (raw === undefined || raw === "" || raw === "0") return null;
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(
      `--pace-days phải là số nguyên dương, hoặc rỗng/"0" cho "không hạn". Nhận "${raw}"`,
    );
  }
  return Number.parseInt(raw, 10);
}

function normalizeCapacity(raw) {
  if (raw === undefined) return 100000;
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(`--capacity phải là số nguyên dương. Nhận "${raw}"`);
  }
  const n = Number.parseInt(raw, 10);
  if (n > 10000000) throw new Error(`--capacity quá lớn (>10,000,000): ${n}`);
  return n;
}

function requireArg(args, key) {
  const value = args[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    console.error(`Thiếu tham số bắt buộc --${key}`);
    printUsageAndExit(2);
  }
  return value;
}

/** Rút host:port/dbname từ DATABASE_URL để in TRƯỚC khi làm bất cứ điều gì — operator phải thấy
 * rõ đang nhắm vào DB nào trước khi gõ --yes. */
function describeTarget(databaseUrl) {
  try {
    const u = new URL(databaseUrl);
    const dbName = u.pathname.replace(/^\//, "") || "(?)";
    return `${u.hostname}:${u.port || "5432"}/${dbName}`;
  } catch {
    return "(DATABASE_URL không parse được dạng URL hợp lệ)";
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error(
      "Thiếu DATABASE_URL trong environment. Script này KHÔNG BAO GIỜ đọc .env/--env-file — " +
        "truyền DATABASE_URL tường minh trên dòng lệnh gọi script.",
    );
    process.exit(1);
  }

  const curriculumVersionIdRaw = requireArg(args, "curriculum-version-id");
  const code = requireArg(args, "code").trim();
  const title = requireArg(args, "title").trim();

  if (!/^[1-9][0-9]*$/.test(curriculumVersionIdRaw)) {
    console.error(
      `--curriculum-version-id phải là số nguyên dương. Nhận "${curriculumVersionIdRaw}"`,
    );
    process.exit(2);
  }

  const startDateOnly = args["start-date"] ?? todayInHoChiMinh();
  try {
    assertValidDateOnly(startDateOnly, "start-date");
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }

  let paceDays;
  let capacity;
  try {
    paceDays = normalizePaceDays(args["pace-days"]);
    capacity = normalizeCapacity(args.capacity);
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }

  const timezone = args.timezone ?? "Asia/Ho_Chi_Minh";

  console.log(`→ Target DB : ${describeTarget(databaseUrl)}`);
  console.log(`→ Mode      : ${args.yes ? "GHI THẬT (--yes)" : "DRY RUN (thêm --yes để ghi)"}`);

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    // ---------------------------------------------------------------------
    // 1. Curriculum version phải tồn tại VÀ đã `published` (D15 tiền đề ngầm — tạo lớp thường
    //    trực trên giáo trình còn `draft` là mở bài chưa duyệt cho học viên; INV-001 dùng đúng
    //    ràng buộc này cho lệnh `POST /v1/cohorts/:id/open-enrollment` bình thường).
    // ---------------------------------------------------------------------
    const versionRes = await client.query(
      `SELECT cv.id, cv.status, cv.course_id, cv.version_code, cv.title AS version_title,
              co.slug AS course_slug, co.title AS course_title
         FROM lop_hoc.curriculum_versions cv
         JOIN lop_hoc.courses co ON co.id = cv.course_id
        WHERE cv.id = $1`,
      [curriculumVersionIdRaw],
    );
    if (versionRes.rowCount === 0) {
      console.error(`Không tìm thấy curriculum_versions.id = ${curriculumVersionIdRaw}`);
      process.exit(1);
    }
    const version = versionRes.rows[0];
    if (version.status !== "published") {
      console.error(
        `curriculum_versions.id = ${curriculumVersionIdRaw} có status "${version.status}", ` +
          `phải là "published" mới tạo được lớp thường trực (D15).`,
      );
      process.exit(1);
    }

    // ---------------------------------------------------------------------
    // 2. `code` chưa tồn tại — DDL đã UNIQUE(code), kiểm trước để báo lỗi rõ ràng thay vì để
    //    Postgres ném constraint violation; đây KHÔNG phải chỗ dựa duy nhất để tránh ghi trùng
    //    (transaction ở bước 4 vẫn atomically rollback nếu có race — "fail without partial
    //    writes" đúng trong CẢ HAI trường hợp).
    // ---------------------------------------------------------------------
    const existingRes = await client.query(`SELECT id FROM lop_hoc.cohorts WHERE code = $1`, [
      code,
    ]);
    if (existingRes.rowCount > 0) {
      console.error(
        `Đã có cohort với code "${code}" (id=${existingRes.rows[0].id}) — không tạo trùng.`,
      );
      process.exit(1);
    }

    // ---------------------------------------------------------------------
    // 3. Danh sách lesson của version — mỗi lesson một cohort_session (D15 "mở hết ngay").
    // ---------------------------------------------------------------------
    const lessonsRes = await client.query(
      `SELECT id, order_index, title
         FROM lop_hoc.lessons
        WHERE curriculum_version_id = $1
        ORDER BY order_index ASC`,
      [curriculumVersionIdRaw],
    );
    if (lessonsRes.rowCount === 0) {
      console.error(
        `curriculum_versions.id = ${curriculumVersionIdRaw} chưa có lesson nào — không có gì để mở.`,
      );
      process.exit(1);
    }
    const lessons = lessonsRes.rows;

    console.log("");
    console.log("Kế hoạch:");
    console.log(
      `  Cohort   : code="${code}" title="${title}" course="${version.course_title}" ` +
        `(${version.course_slug}) curriculum_version="${version.version_title}" ` +
        `(${version.version_code}, id=${curriculumVersionIdRaw})`,
    );
    console.log(
      `             delivery_mode=self_paced self_paced_pace_days=${
        paceDays === null ? "NULL (không hạn)" : paceDays
      } capacity=${capacity} start_date=${startDateOnly} timezone=${timezone} status=in_progress`,
    );
    console.log(`  Sessions : ${lessons.length} buổi (1 / lesson), mỗi buổi:`);
    console.log(
      `             session_date=${startDateOnly} release_policy=manual_open released_at=now() ` +
        `assignment_deadline=NULL`,
    );
    for (const l of lessons) {
      console.log(`             - lesson#${l.id} order_index=${l.order_index} "${l.title}"`);
    }
    console.log("");

    if (!args.yes) {
      console.log("DRY RUN — không ghi gì. Chạy lại với --yes để tạo thật.");
      return;
    }

    // ---------------------------------------------------------------------
    // 4. Ghi thật — MỘT transaction cho cả cohort lẫn toàn bộ cohort_sessions. Lỗi ở bất kỳ
    //    bước nào (kể cả race trên UNIQUE(code) hoặc UNIQUE(cohort_id, lesson_id)) -> ROLLBACK,
    //    không để lại cohort mồ côi hay session lẻ.
    // ---------------------------------------------------------------------
    await client.query("BEGIN");
    try {
      const cohortRes = await client.query(
        `INSERT INTO lop_hoc.cohorts
           (course_id, curriculum_version_id, code, title, capacity, start_date, timezone,
            delivery_mode, self_paced_pace_days, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'self_paced', $8, 'in_progress')
         RETURNING id`,
        [
          version.course_id,
          curriculumVersionIdRaw,
          code,
          title,
          capacity,
          startDateOnly,
          timezone,
          paceDays,
        ],
      );
      const cohortId = cohortRes.rows[0].id;

      const sessionDateIso = `${startDateOnly}T00:00:00.000Z`;
      const createdSessionIds = [];
      for (const lesson of lessons) {
        // Cùng công thức tất định `cohorts.service.ts#buildCalendarEventUid` — duy nhất tựa
        // vào UNIQUE(cohort_id, lesson_id) đã có sẵn trong DDL, không hy vọng vào bộ sinh
        // ngẫu nhiên.
        const calendarEventUid = `cohort-${cohortId}-lesson-${lesson.id}@hungnghiepcungai.com`;
        const sessionRes = await client.query(
          `INSERT INTO lop_hoc.cohort_sessions
             (cohort_id, lesson_id, session_date, calendar_event_uid, release_policy,
              released_at, assignment_deadline)
           VALUES ($1, $2, $3, $4, 'manual_open', now(), NULL)
           RETURNING id`,
          [cohortId, lesson.id, sessionDateIso, calendarEventUid],
        );
        createdSessionIds.push(sessionRes.rows[0].id);
      }

      await client.query("COMMIT");

      console.log(`OK — đã tạo cohort id=${cohortId} (code="${code}").`);
      console.log(`     ${createdSessionIds.length} cohort_sessions: ${createdSessionIds.join(", ")}`);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("LỖI:", err.message ?? err);
  process.exit(1);
});
