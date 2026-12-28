import { PrismaClient } from "@prisma/client";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";
import { CurriculumRepository } from "../curriculum/curriculum.repository";
import { CurriculumService } from "../curriculum/curriculum.service";
import { EnrollmentRepository } from "../enrollment/enrollment.repository";
import { SubmissionsRepository } from "../submissions/submissions.repository";
import { SubmissionsService } from "../submissions/submissions.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import type { StorageService } from "../storage/storage.service";

/**
 * Remediation C-INT-REM — `db/create-self-paced-cohort.mjs` (DR §7 D15, `.dely-dispatch/prompt-C-INT-REM.md`).
 *
 * Reviewer độc lập (fresh codex gpt-5.6-sol) CHANGES_REQUESTED trên `20dcbb5..05fca11`, Blocking:
 * "An operator following the shipped commands cannot create the D15 model promised by the DR" —
 * `POST /v1/cohorts` cố ý KHÔNG có `deliveryMode`/pace field (ngoài scope sửa ở dispatch này) và
 * KHÔNG có script/SQL tay nào trong candidate range. Test này chạy THẬT script mới qua
 * `child_process` nhắm `hnca_test` — KHÔNG mock `pg`/Postgres — rồi đọc lại DB bằng Prisma để
 * chứng minh:
 *   1. Dry run (không `--yes`) không ghi gì.
 *   2. `--yes` tạo ĐÚNG mô hình D15: `delivery_mode='self_paced'`, pace normalize (`0` -> NULL,
 *      KHÔNG BAO GIỜ lưu `0`), MỘT `cohort_sessions` / lesson, tất cả `release_policy='manual_open'`
 *      + `released_at` đã có (mở hết ngay).
 *   3. `--code` trùng ở lần chạy thứ hai FAIL, KHÔNG tạo cohort thứ hai / session dư (transaction
 *      atomic).
 *   4. Enrollment `active` thêm THẲNG bằng Prisma (không qua lệnh ghi danh nào — ngoài scope D15)
 *      đọc được nội dung NGAY qua ba route đã có review bar riêng của D15/D11 (đã đóng ở task 1,
 *      test lại Ở ĐÂY để chứng minh chuỗi "script tạo -> route đọc" nối THẬT với nhau, không phải
 *      hai nửa tự lắp — memory `test-xanh-khong-chung-minh-day-noi`):
 *      - R-40 `CohortsService.getStudentSessionDetail` (`GET /v1/me/cohort-sessions/:id`)
 *      - R-02 `EnrollmentRepository.findMyEnrollments` (`GET /v1/me/enrollments`, field `delivery_mode`)
 *      - R-05 `SubmissionsService.getMyAssignments` (`GET /v1/me/assignments`, field `deadline`
 *        theo `EFFECTIVE_ASSIGNMENT_DEADLINE_SQL` — hạn nhịp CHÍNH XÁC bằng công thức D15, vì
 *        script tạo `assignment_deadline=NULL` cho mọi session — hạn hiệu lực phải đến HOÀN TOÀN
 *        từ `cohorts.self_paced_pace_days`/`enrollments.activated_at`, không phải cột thô).
 *
 * Mutation THỦ CÔNG đã diễn tập TRONG phiên này (không phải suy đoán — sửa file script thật, chạy
 * lại, quan sát assertion nào đỏ, rồi phục hồi nguyên văn):
 *   - Bỏ `released_at = now()` khỏi câu INSERT `cohort_sessions` (để NULL, như DEFAULT cột) ->
 *     test "mỗi lesson một cohort_session, tất cả đã release" đỏ ở đúng assertion
 *     `expect(row.released_at).not.toBeNull()` (session.released_at nhận `null`).
 *   - Đổi `normalizePaceDays` để KHÔNG chuẩn hoá `"0"`/rỗng về `null` (truyền thẳng chuỗi gốc
 *     xuống INSERT) -> DDL migration 016 (`chk_cohort_pace_days_positive`, `self_paced_pace_days
 *     IS NULL OR self_paced_pace_days > 0`) từ chối insert ngay ở transaction, script thoát mã
 *     khác 0 -> test "--pace-days 0 normalize thành NULL" đỏ vì `pacedNoPaceRunResult.status` khác
 *     0 VÀ không có cohort nào được tạo (transaction rollback đúng thiết kế — không có ghi dở
 *     dang, nhưng KHÔNG PHẢI hành vi mong muốn của tham số `--pace-days 0`, vốn phải THÀNH CÔNG
 *     với pace=NULL, không phải lỗi).
 * Hai mutation trên chứng minh: (a) assertion "đã release" thật sự canh đúng script, không phải
 * hằng số fixture; (b) DDL migration 016 là hàng rào thứ hai — script tầng JS lẫn CHECK DB đều
 * phải đúng thì tham số `0`/rỗng mới ra `NULL` thành công thay vì lỗi.
 */

const DATABASE_URL = process.env.DATABASE_URL;

function assertNotProductionDatabase(databaseUrl: string | undefined): void {
  const match = /\/([^/?]+)(\?.*)?$/.exec(databaseUrl ?? "");
  const dbName = match?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(
      `DATABASE_URL ("${dbName ?? "?"}") is not unambiguously a test database; refusing integration test.`,
    );
  }
}

if (!DATABASE_URL) {
  throw new Error(
    "self-paced-provisioning.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

// apps/api/src/modules/cohorts -> apps/api/src -> apps/api -> apps -> repo root.
const SCRIPT_PATH = path.resolve(__dirname, "../../../../../db/create-self-paced-cohort.mjs");

function runProvisioningScript(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync("node", [SCRIPT_PATH, ...args], {
    env: { ...process.env, DATABASE_URL },
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const fakeStorageService = {
  signDownloadUrl: async (storageKey: string, expiresInSeconds: number) =>
    `https://r2.test.local/signed/${encodeURIComponent(storageKey)}?ttl=${expiresInSeconds}`,
} as unknown as StorageService;

const DAY_MS = 24 * 60 * 60 * 1000;

describe("db/create-self-paced-cohort.mjs — remediation C-INT-REM (D15, integration thật trên PostgreSQL + child_process thật)", () => {
  let prisma: PrismaClient;
  let cohortsService: CohortsService;
  let enrollmentRepo: EnrollmentRepository;
  let submissionsService: SubmissionsService;

  let courseId: bigint;
  let versionId: bigint;
  let lesson1Id: bigint; // order_index=1, không assignment
  let lesson2Id: bigint; // order_index=2, CÓ assignment — dùng cho R-40/R-05
  let lesson2Title: string;
  let assignmentId: bigint;
  let studentId: bigint;

  const activatedAt = new Date(Date.now() - 1 * DAY_MS); // kích hoạt 1 ngày trước

  let codeDryRun: string;
  let codePaced: string;
  let codeNoPace: string;

  let dryRunResult: { status: number | null; stdout: string; stderr: string };
  let pacedRunResult: { status: number | null; stdout: string; stderr: string };
  let noPaceRunResult: { status: number | null; stdout: string; stderr: string };
  let duplicateRunResult: { status: number | null; stdout: string; stderr: string };

  let cohortPacedId: bigint | null = null;
  let cohortNoPaceId: bigint | null = null;
  let sessionPacedLesson2Id: bigint | null = null;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const cohortsRepo = new CohortsRepository(prisma as never);
    const curriculumRepo = new CurriculumRepository(prisma as never);
    const curriculumService = new CurriculumService(
      prisma as never,
      curriculumRepo,
      {} as never, // OutboxWriterService — đường đọc này không emit outbox.
      {} as never, // AuditWriterService — đường đọc này không ghi audit.
      fakeStorageService,
    );
    cohortsService = new CohortsService(
      prisma as never,
      cohortsRepo,
      {} as never,
      {} as never,
      undefined,
      undefined,
      curriculumService,
    );
    enrollmentRepo = new EnrollmentRepository(prisma as never);
    const submissionsRepo = new SubmissionsRepository(prisma as never);
    submissionsService = new SubmissionsService(
      prisma as never,
      submissionsRepo,
      fakeStorageService,
      new OutboxWriterService(),
      {} as never, // AuditWriterService — getMyAssignments không ghi audit.
    );

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    codeDryRun = `C-INT-REM-DRYRUN-${suffix}`;
    codePaced = `C-INT-REM-PACED-${suffix}`;
    codeNoPace = `C-INT-REM-NOPACE-${suffix}`;

    const course = await prisma.course.create({
      data: { slug: `c-int-rem-course-${suffix}`, title: "C-INT-REM provisioning course" },
    });
    courseId = course.id;

    // `published` — script từ chối curriculum_version chưa published (kiểm ở test riêng bên dưới
    // KHÔNG cần — đây chỉ là fixture đường HAPPY PATH, D15 tiền đề ngầm đã ghi trong docstring
    // script).
    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `v1-${suffix}`, title: "V1" },
    });
    versionId = version.id;

    const lesson1 = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 1, title: `INT-REM lesson 1 ${suffix}` },
    });
    lesson1Id = lesson1.id;

    lesson2Title = `INT-REM lesson 2 (order_index=2) ${suffix}`;
    const lesson2 = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionId,
        orderIndex: 2,
        title: lesson2Title,
        assignment: {
          create: { title: "BTVN INT-REM", promptMarkdown: "Làm bài tập.", maxAttempts: 3 },
        },
      },
      include: { assignment: true },
    });
    lesson2Id = lesson2.id;
    assignmentId = lesson2.assignment!.id;

    await prisma.curriculumVersion.update({
      where: { id: versionId },
      data: { status: "published" },
    });

    const student = await prisma.nguoiDung.create({
      data: {
        email: `c-int-rem-student-${suffix}@example.test`,
        hoTen: "Student C-INT-REM",
        roles: { create: { role: "student" } },
      },
    });
    studentId = student.id;

    // 1. Dry run — KHÔNG --yes. Chỉ đọc DB, không ghi gì.
    dryRunResult = runProvisioningScript([
      "--curriculum-version-id",
      versionId.toString(),
      "--code",
      codeDryRun,
      "--title",
      "Dry run — không được tạo",
      "--pace-days",
      "5",
    ]);

    // 2. --yes, pace=5 -> cohort self_paced có hạn.
    pacedRunResult = runProvisioningScript([
      "--curriculum-version-id",
      versionId.toString(),
      "--code",
      codePaced,
      "--title",
      "C-INT-REM cohort thường trực (pace=5)",
      "--pace-days",
      "5",
      "--yes",
    ]);

    // 3. --yes, pace=0 -> phải normalize thành NULL (không hạn), KHÔNG lưu 0.
    noPaceRunResult = runProvisioningScript([
      "--curriculum-version-id",
      versionId.toString(),
      "--code",
      codeNoPace,
      "--title",
      "C-INT-REM cohort thường trực (pace=0 -> NULL)",
      "--pace-days",
      "0",
      "--yes",
    ]);

    // 4. Chạy lại CÙNG --code với cohort đã tạo ở bước 2 — phải FAIL, không tạo cohort thứ hai.
    duplicateRunResult = runProvisioningScript([
      "--curriculum-version-id",
      versionId.toString(),
      "--code",
      codePaced,
      "--title",
      "Trùng code — phải bị từ chối",
      "--pace-days",
      "5",
      "--yes",
    ]);

    const pacedRows = await prisma.$queryRaw<
      Array<{ id: bigint; delivery_mode: string; self_paced_pace_days: number | null; status: string }>
    >`
      SELECT id, delivery_mode, self_paced_pace_days, status
      FROM lop_hoc.cohorts WHERE code = ${codePaced}
    `;
    if (pacedRows.length === 1) cohortPacedId = pacedRows[0]!.id;

    const noPaceRows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM lop_hoc.cohorts WHERE code = ${codeNoPace}
    `;
    if (noPaceRows.length === 1) cohortNoPaceId = noPaceRows[0]!.id;

    if (cohortPacedId !== null) {
      const sessionRows = await prisma.$queryRaw<Array<{ id: bigint; lesson_id: bigint }>>`
        SELECT id, lesson_id FROM lop_hoc.cohort_sessions WHERE cohort_id = ${cohortPacedId}
      `;
      const match = sessionRows.find((r) => r.lesson_id === lesson2Id);
      sessionPacedLesson2Id = match?.id ?? null;

      // Enrollment active THẲNG bằng Prisma — KHÔNG qua lệnh ghi danh nào (bán/ghi danh tự động
      // vào lớp thường trực ngoài tầm D15, DR §7 "Ngoài tầm D15") — đây là mô phỏng ĐÚNG những gì
      // staff sẽ làm sau khi chạy script: ghi danh học viên thủ công vào cohort đã tạo.
      await prisma.enrollment.create({
        data: { userId: studentId, cohortId: cohortPacedId, status: "active", activatedAt },
      });
    }
  }, 60_000);

  afterAll(async () => {
    if (studentId) {
      await prisma.enrollment.deleteMany({ where: { userId: studentId } });
    }
    const cohortIds = [cohortPacedId, cohortNoPaceId].filter((id): id is bigint => id !== null);
    if (cohortIds.length > 0) {
      await prisma.cohortSession.deleteMany({ where: { cohortId: { in: cohortIds } } });
    }
    await prisma.cohort.deleteMany({ where: { code: { in: [codePaced, codeNoPace, codeDryRun] } } });
    if (assignmentId) await prisma.assignment.deleteMany({ where: { id: assignmentId } });
    await prisma.lesson.deleteMany({ where: { id: { in: [lesson1Id, lesson2Id] } } });
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    if (studentId) {
      await prisma.userRole.deleteMany({ where: { userId: studentId } });
      await prisma.nguoiDung.deleteMany({ where: { id: studentId } });
    }
    await prisma.$disconnect();
  });

  test("dry run (không --yes) thoát mã 0 nhưng KHÔNG ghi gì — cohort không tồn tại sau đó", async () => {
    expect(dryRunResult.status).toBe(0);
    const rows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM lop_hoc.cohorts WHERE code = ${codeDryRun}
    `;
    expect(rows).toHaveLength(0);
  });

  test("--yes tạo cohort self_paced đúng mô hình D15: delivery_mode, pace, status", async () => {
    expect(pacedRunResult.status).toBe(0);
    expect(cohortPacedId).not.toBeNull();
    const rows = await prisma.$queryRaw<
      Array<{ delivery_mode: string; self_paced_pace_days: number | null; status: string }>
    >`
      SELECT delivery_mode, self_paced_pace_days, status FROM lop_hoc.cohorts WHERE id = ${cohortPacedId}
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.delivery_mode).toBe("self_paced");
    expect(rows[0]!.self_paced_pace_days).toBe(5);
    expect(rows[0]!.status).toBe("in_progress");
  });

  test("--pace-days 0 normalize thành NULL (không hạn) — KHÔNG BAO GIỜ lưu 0", async () => {
    expect(noPaceRunResult.status).toBe(0);
    expect(cohortNoPaceId).not.toBeNull();
    const rows = await prisma.$queryRaw<Array<{ self_paced_pace_days: number | null }>>`
      SELECT self_paced_pace_days FROM lop_hoc.cohorts WHERE id = ${cohortNoPaceId}
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.self_paced_pace_days).toBeNull();
  });

  test("một cohort_session / lesson, TẤT CẢ đã release (manual_open + released_at có giá trị), assignment_deadline NULL", async () => {
    expect(cohortPacedId).not.toBeNull();
    const rows = await prisma.$queryRaw<
      Array<{
        lesson_id: bigint;
        release_policy: string;
        released_at: Date | null;
        assignment_deadline: Date | null;
      }>
    >`
      SELECT lesson_id, release_policy, released_at, assignment_deadline
      FROM lop_hoc.cohort_sessions WHERE cohort_id = ${cohortPacedId}
    `;
    expect(rows).toHaveLength(2); // lesson1 + lesson2
    const lessonIds = rows.map((r) => r.lesson_id).sort();
    expect(lessonIds).toEqual([lesson1Id, lesson2Id].sort());
    for (const row of rows) {
      expect(row.release_policy).toBe("manual_open");
      expect(row.released_at).not.toBeNull();
      expect(row.assignment_deadline).toBeNull();
    }
  });

  test("--code trùng: lần chạy thứ hai FAIL, KHÔNG tạo cohort thứ hai / session dư (atomic)", async () => {
    expect(duplicateRunResult.status).not.toBe(0);
    const rows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM lop_hoc.cohorts WHERE code = ${codePaced}
    `;
    expect(rows).toHaveLength(1);
    const sessionRows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM lop_hoc.cohort_sessions WHERE cohort_id = ${cohortPacedId}
    `;
    expect(sessionRows).toHaveLength(2);
  });

  test("R-40 GET /v1/me/cohort-sessions/:id — enrollment active thêm SAU khi script chạy đọc được nội dung THẬT ngay (mở hết ngay, D15)", async () => {
    expect(sessionPacedLesson2Id).not.toBeNull();
    const detail = await cohortsService.getStudentSessionDetail(studentId, sessionPacedLesson2Id!);
    expect(detail.is_released).toBe(true);
    expect(detail.lesson.title).toBe(lesson2Title); // KHÔNG phải fallback "Buổi 2" — đã release thật.
    expect(detail.assignment).not.toBeNull();

    // D15: hạn hiệu lực = activated_at + order_index(2) * pace_days(5), KHÔNG PHẢI cột thô
    // assignment_deadline (script luôn ghi NULL cho cột đó).
    const expectedDeadline = new Date(activatedAt.getTime() + 2 * 5 * DAY_MS);
    expect(detail.assignment!.deadline).toBe(expectedDeadline.toISOString());
    expect(detail.assignment_deadline).toBe(expectedDeadline.toISOString());
  });

  test("R-02 GET /v1/me/enrollments — delivery_mode=self_paced cho cohort do script tạo", async () => {
    const rows = await enrollmentRepo.findMyEnrollments(studentId, null);
    const row = rows.find((r) => r.cohort.id === cohortPacedId);
    expect(row).toBeDefined();
    expect(row!.cohort.deliveryMode).toBe("self_paced");
  });

  test("R-05 GET /v1/me/assignments — deadline theo ĐÚNG công thức nhịp cho assignment của cohort do script tạo", async () => {
    const rows = await submissionsService.getMyAssignments(studentId, null, null);
    const row = rows.find((r) => r.assignment_id === Number(assignmentId));
    expect(row).toBeDefined();
    const expectedDeadline = new Date(activatedAt.getTime() + 2 * 5 * DAY_MS);
    expect(row!.deadline).toBe(expectedDeadline.toISOString());
    expect(row!.is_overdue).toBe(false); // kích hoạt 1 ngày trước, hạn 10 ngày sau -> chưa quá hạn.
  });
});
