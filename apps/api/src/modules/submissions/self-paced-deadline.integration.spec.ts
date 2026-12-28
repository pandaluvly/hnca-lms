import { PrismaClient } from "@prisma/client";
import { SubmissionsRepository } from "./submissions.repository";
import { SubmissionsService } from "./submissions.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import type { StorageService } from "../storage/storage.service";

/**
 * D15 (DR §7, `.dely-dispatch/prompt-C-T3.md`, Plan C task 3) — hạn mềm theo nhịp cho lớp tự học,
 * phía R-05 (`GET /v1/me/assignments`, field `deadline`/`is_overdue`) + luồng nộp bài (`is_late`,
 * `SubmissionsService.submitAssignment`/`doSubmitAssignment`). Cùng `EFFECTIVE_ASSIGNMENT_DEADLINE_SQL`
 * mà R-40 dùng — test riêng của R-40 ở `apps/api/src/modules/cohorts/self-paced-deadline.integration.spec.ts`.
 *
 * Integration test THẬT trên Postgres — cùng pattern `my-assignments-and-submissions.integration.spec.ts`:
 * dựng `SubmissionsRepository`/`SubmissionsService` bằng tay với `PrismaClient` thật.
 * `OutboxWriterService` dùng bản THẬT (không fake) — `submitAssignment` mở transaction thật và ghi
 * `outbox_events`, khác R-05/R-06 (chỉ đọc, không cần outbox thật).
 *
 * Bot behaviour cho lớp `live` giữ nguyên (Plan C specifics) — không kiểm lại ở đây; đã có bằng
 * chứng "Bot giữ nguyên hành vi byte-for-byte" trong `my-assignments-and-submissions.integration.spec.ts`
 * (`findOpenAssignmentsForUser(['active'])`), chạy lại nguyên vẹn ở cổng đóng của dispatch này.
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
    "self-paced-deadline.integration.spec.ts (submissions) requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

const fakeStorageService = {
  signDownloadUrl: async (storageKey: string, expiresInSeconds: number) =>
    `https://r2.test.local/signed/${encodeURIComponent(storageKey)}?ttl=${expiresInSeconds}`,
} as unknown as StorageService;

const DAY_MS = 24 * 60 * 60 * 1000;

describe("D15 — hạn mềm theo nhịp cho lớp tự học, R-05 + luồng nộp bài (integration thật trên PostgreSQL)", () => {
  let prisma: PrismaClient;
  let repo: SubmissionsRepository;
  let service: SubmissionsService;

  let courseId: bigint;
  let versionId: bigint;
  let lessonId: bigint; // order_index = 2, dùng chung cho cả hai cohort self_paced dưới đây.
  let assignmentId: bigint;

  let cohortPacedId: bigint; // self_paced, pace_days = 3 — hạn ĐÃ QUA cho studentP
  let cohortNoPaceId: bigint; // self_paced, pace_days = NULL — không hạn

  let studentPId: bigint;
  let studentQId: bigint;

  let activatedPAt: Date;

  // D19 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 1) — "lớp tự học (hạn theo từng người) cũng
  // đúng": ba assignment CÙNG lớp self_paced, CÙNG học viên (studentR), hạn hiệu lực =
  // `e.activated_at + order_index * pace` (D15) nên khác nhau THEO order_index dù pace giống hệt
  // nhau. Tạo theo thứ tự order_index [5, 3, 4] (a.id tăng dần đúng thứ tự tạo đó) — KHÁC thứ tự
  // hạn mong đợi [3 (sớm nhất), 4, 5 (muộn nhất)] — nên phép kiểm dưới không thể tình cờ xanh nhờ
  // trùng thứ tự tạo/id, cô lập riêng khỏi fixture "hạn cố định" của
  // `my-assignments-and-submissions.integration.spec.ts` (đó dùng lớp `live`).
  let cohortPacedOrderId: bigint;
  let studentRId: bigint;
  let activatedRAt: Date;
  let assignmentR5Id: bigint; // order_index=5, tạo ĐẦU TIÊN, hạn MUỘN NHẤT
  let assignmentR3Id: bigint; // order_index=3, tạo THỨ HAI, hạn SỚM NHẤT
  let assignmentR4Id: bigint; // order_index=4, tạo THỨ BA, hạn GIỮA

  const createdSubmissionIds: bigint[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    repo = new SubmissionsRepository(prisma as never);
    service = new SubmissionsService(
      prisma as never,
      repo,
      fakeStorageService,
      new OutboxWriterService(), // submitAssignment ghi outbox_events THẬT trong transaction.
      {} as never, // AuditWriterService — doSubmitAssignment không ghi audit.
    );

    const fixedNow = Date.now();
    // pace=3, order_index=2 -> offset 6 ngày. activated 10 ngày trước -> deadline 4 ngày TRƯỚC now
    // (đã quá hạn, chưa nộp lần nào -> is_overdue=true, is_late=true khi nộp).
    activatedPAt = new Date(fixedNow - 10 * DAY_MS);

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const course = await prisma.course.create({
      data: { slug: `s-t3-course-${suffix}`, title: "S-T3 self-paced deadline" },
    });
    courseId = course.id;

    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `v1-${suffix}`, title: "V1" },
    });
    versionId = version.id;

    const lesson = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionId,
        orderIndex: 2,
        title: "Buổi 2 (order_index=2)",
        assignment: {
          create: {
            title: "BTVN self-paced",
            promptMarkdown: "Làm bài tập.",
            maxAttempts: 3,
          },
        },
      },
      include: { assignment: true },
    });
    lessonId = lesson.id;
    assignmentId = lesson.assignment!.id;

    const cohortPaced = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `S-T3-PACED-${suffix}`,
        title: "Cohort self_paced, pace=3 — hạn đã qua",
        startDate: new Date(),
      },
    });
    cohortPacedId = cohortPaced.id;
    const cohortNoPace = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `S-T3-NOPACE-${suffix}`,
        title: "Cohort self_paced, pace=NULL",
        startDate: new Date(),
      },
    });
    cohortNoPaceId = cohortNoPace.id;

    // `delivery_mode`/`self_paced_pace_days` chưa có trong schema.prisma (migration 016, task 1 —
    // cùng tiền lệ `recording_set_at` task 2) — set bằng $executeRaw.
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohorts SET delivery_mode = 'self_paced', self_paced_pace_days = 3
      WHERE id = ${cohortPacedId}
    `;
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohorts SET delivery_mode = 'self_paced', self_paced_pace_days = NULL
      WHERE id = ${cohortNoPaceId}
    `;

    const studentP = await prisma.nguoiDung.create({
      data: {
        email: `s-t3-student-p-${suffix}@example.test`,
        hoTen: "Student P (paced, hạn đã qua)",
        roles: { create: { role: "student" } },
      },
    });
    studentPId = studentP.id;
    const studentQ = await prisma.nguoiDung.create({
      data: {
        email: `s-t3-student-q-${suffix}@example.test`,
        hoTen: "Student Q (no-pace, không hạn)",
        roles: { create: { role: "student" } },
      },
    });
    studentQId = studentQ.id;

    await prisma.enrollment.create({
      data: { userId: studentPId, cohortId: cohortPacedId, status: "active", activatedAt: activatedPAt },
    });
    await prisma.enrollment.create({
      data: {
        userId: studentQId,
        cohortId: cohortNoPaceId,
        status: "active",
        activatedAt: new Date(fixedNow - 100 * DAY_MS),
      },
    });

    const pastReleasedAt = new Date(fixedNow - DAY_MS);
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortPacedId,
        lessonId,
        sessionDate: new Date(),
        durationMinutes: 60,
        releasePolicy: "manual_open",
        releasedAt: pastReleasedAt,
        calendarEventUid: `s-t3-${suffix}-paced@hnca.test`,
      },
    });
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortNoPaceId,
        lessonId,
        sessionDate: new Date(),
        durationMinutes: 60,
        releasePolicy: "manual_open",
        releasedAt: pastReleasedAt,
        calendarEventUid: `s-t3-${suffix}-nopace@hnca.test`,
      },
    });

    // -----------------------------------------------------------------------
    // D19 (Plan G task 1) — fixture RIÊNG cho studentR, xem comment ở khai báo biến phía trên.
    // -----------------------------------------------------------------------
    const cohortPacedOrder = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `G-T1-PACED-ORDER-${suffix}`,
        title: "Cohort self_paced, pace=2 — D19 order test",
        startDate: new Date(),
      },
    });
    cohortPacedOrderId = cohortPacedOrder.id;
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohorts SET delivery_mode = 'self_paced', self_paced_pace_days = 2
      WHERE id = ${cohortPacedOrderId}
    `;

    const studentR = await prisma.nguoiDung.create({
      data: {
        email: `s-t3-student-r-${suffix}@example.test`,
        hoTen: "Student R (D19 self-paced order test)",
        roles: { create: { role: "student" } },
      },
    });
    studentRId = studentR.id;

    activatedRAt = new Date(fixedNow - 100 * DAY_MS);
    await prisma.enrollment.create({
      data: { userId: studentRId, cohortId: cohortPacedOrderId, status: "active", activatedAt: activatedRAt },
    });

    // order_index=5 tạo ĐẦU TIÊN (a.id nhỏ nhất) nhưng hạn = activated + 5*2 = +10 ngày (MUỘN NHẤT).
    const lessonR5 = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionId,
        orderIndex: 5,
        title: "Order R (order_index=5)",
        assignment: {
          create: { title: "BTVN Order R5", promptMarkdown: "Đề R5.", maxAttempts: 3 },
        },
      },
      include: { assignment: true },
    });
    assignmentR5Id = lessonR5.assignment!.id;

    // order_index=3 tạo THỨ HAI nhưng hạn = +6 ngày (SỚM NHẤT).
    const lessonR3 = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionId,
        orderIndex: 3,
        title: "Order R (order_index=3)",
        assignment: {
          create: { title: "BTVN Order R3", promptMarkdown: "Đề R3.", maxAttempts: 3 },
        },
      },
      include: { assignment: true },
    });
    assignmentR3Id = lessonR3.assignment!.id;

    // order_index=4 tạo THỨ BA, hạn = +8 ngày (GIỮA).
    const lessonR4 = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionId,
        orderIndex: 4,
        title: "Order R (order_index=4)",
        assignment: {
          create: { title: "BTVN Order R4", promptMarkdown: "Đề R4.", maxAttempts: 3 },
        },
      },
      include: { assignment: true },
    });
    assignmentR4Id = lessonR4.assignment!.id;

    await prisma.cohortSession.create({
      data: {
        cohortId: cohortPacedOrderId,
        lessonId: lessonR5.id,
        sessionDate: new Date(),
        durationMinutes: 60,
        releasePolicy: "manual_open",
        releasedAt: pastReleasedAt,
        calendarEventUid: `s-t3-${suffix}-order-r5@hnca.test`,
      },
    });
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortPacedOrderId,
        lessonId: lessonR3.id,
        sessionDate: new Date(),
        durationMinutes: 60,
        releasePolicy: "manual_open",
        releasedAt: pastReleasedAt,
        calendarEventUid: `s-t3-${suffix}-order-r3@hnca.test`,
      },
    });
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortPacedOrderId,
        lessonId: lessonR4.id,
        sessionDate: new Date(),
        durationMinutes: 60,
        releasePolicy: "manual_open",
        releasedAt: pastReleasedAt,
        calendarEventUid: `s-t3-${suffix}-order-r4@hnca.test`,
      },
    });
  }, 60_000);

  afterAll(async () => {
    if (createdSubmissionIds.length > 0) {
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: createdSubmissionIds } } });
      await prisma.assignmentSubmission.deleteMany({ where: { id: { in: createdSubmissionIds } } });
    }
    await prisma.cohortSession.deleteMany({
      where: { cohortId: { in: [cohortPacedId, cohortNoPaceId, cohortPacedOrderId] } },
    });
    await prisma.enrollment.deleteMany({
      where: { userId: { in: [studentPId, studentQId, studentRId] } },
    });
    await prisma.cohort.deleteMany({
      where: { id: { in: [cohortPacedId, cohortNoPaceId, cohortPacedOrderId] } },
    });
    await prisma.assignment.deleteMany({
      where: { id: { in: [assignmentId, assignmentR3Id, assignmentR4Id, assignmentR5Id] } },
    });
    await prisma.lesson.deleteMany({ where: { id: lessonId } });
    // R3/R4/R5 lessons không giữ id riêng — dọn tường minh bằng orderIndex + version, cùng
    // precedent `my-assignments-and-submissions.integration.spec.ts`.
    await prisma.lesson.deleteMany({
      where: { curriculumVersionId: versionId, orderIndex: { in: [3, 4, 5] } },
    });
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({
      where: { userId: { in: [studentPId, studentQId, studentRId] } },
    });
    await prisma.nguoiDung.deleteMany({ where: { id: { in: [studentPId, studentQId, studentRId] } } });
    await prisma.$disconnect();
  });

  describe("R-05 GET /v1/me/assignments — deadline/is_overdue theo nhịp", () => {
    test("studentP (paced, hạn đã qua, chưa nộp) -> deadline = activated_at + order_index*pace, is_overdue=true", async () => {
      const rows = await service.getMyAssignments(studentPId, null, null);
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      expect(row.assignment_id).toBe(Number(assignmentId));
      const expectedDeadline = new Date(activatedPAt.getTime() + 2 * 3 * DAY_MS);
      expect(row.deadline).toBe(expectedDeadline.toISOString());
      expect(row.is_overdue).toBe(true);
    });

    test("studentQ (no-pace, kích hoạt rất lâu rồi) -> deadline=null, is_overdue=false (KHÔNG BAO GIỜ 'Quá hạn')", async () => {
      const rows = await service.getMyAssignments(studentQId, null, null);
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      expect(row.deadline).toBeNull();
      expect(row.is_overdue).toBe(false);
    });
  });

  describe("Luồng nộp bài — is_late theo hạn hiệu lực, nộp sau hạn VẪN được", () => {
    test("studentP nộp SAU hạn hiệu lực -> submit THÀNH CÔNG (không bị chặn), is_late=true", async () => {
      const result = await service.submitAssignment(assignmentId, studentPId, {
        uploadIds: [],
        submissionText: "Bài làm nộp trễ của P.",
        externalUrl: null,
      });
      createdSubmissionIds.push(BigInt(result.submissionId));

      expect(result.isLate).toBe(true);
      expect(result.status).toBe("submitted");
    });

    test("studentQ (không hạn) nộp -> submit thành công, is_late=false dù kích hoạt rất lâu rồi", async () => {
      const result = await service.submitAssignment(assignmentId, studentQId, {
        uploadIds: [],
        submissionText: "Bài làm của Q.",
        externalUrl: null,
      });
      createdSubmissionIds.push(BigInt(result.submissionId));

      expect(result.isLate).toBe(false);
      expect(result.status).toBe("submitted");
    });
  });

  // -------------------------------------------------------------------------
  // Plan C specifics — "Bot behaviour for live cohorts (/v1/bot/*) must stay identical" — sanity
  // riêng của dispatch này: assignment self_paced KHÔNG lộ qua đường Bot (Bot chỉ truyền
  // `['active']`, và cả hai enrollment ở suite này ĐANG active — nếu Bot vô tình đọc được
  // assignment self_paced, đây là nơi bắt được; hành vi lớp `live` không lặp lại test ở đây vì đã
  // có `my-assignments-and-submissions.integration.spec.ts` chạy nguyên vẹn ở cùng cổng đóng).
  // -------------------------------------------------------------------------
  describe("findOpenAssignmentsForUser(['active']) — self_paced deadline cũng phải qua ĐÚNG công thức khi Bot đọc", () => {
    test("Bot path (['active']) đọc assignment self_paced: deadline tính giống hệt R-05 (share chung câu query)", async () => {
      const rows = await repo.findOpenAssignmentsForUser(studentPId, null, ["active"]);
      expect(rows).not.toBeNull();
      expect(rows).toHaveLength(1);
      const expectedDeadline = new Date(activatedPAt.getTime() + 2 * 3 * DAY_MS);
      expect(rows![0]!.deadline?.getTime()).toBe(expectedDeadline.getTime());
    });
  });

  // -------------------------------------------------------------------------
  // D19 (Plan G task 1) — "lớp tự học (hạn theo từng người) cũng đúng": studentR có ba assignment
  // TRONG CÙNG lớp self_paced, hạn hiệu lực khác nhau THEO order_index (cùng pace). Xem comment ở
  // khai báo biến cho lý do thứ tự tạo [R5, R3, R4] CỐ Ý khác thứ tự hạn mong đợi [R3, R4, R5].
  //
  // remediation G-T1-rem (review job d739cfec0b82, finding "Important" #1) — "Bot path" bản trước
  // gọi THẲNG `repo.findOpenAssignmentsForUser`, không đi qua `SubmissionsService.getOpenAssignments`
  // như plan Task 1 Verification đòi ("đúng thứ tự trên cả đường bot (`getOpenAssignments`) lẫn
  // R-05") — sửa: gọi `service.getOpenAssignments` bên dưới.
  // -------------------------------------------------------------------------
  describe("D19 — thứ tự bài tập theo hạn hiệu lực TRONG lớp self_paced (không phải chỉ hạn cố định của lớp live)", () => {
    test("Bot path (SubmissionsService.getOpenAssignments — API-BOT-11): đúng dãy [R3 (+6d), R4 (+8d), R5 (+10d)] — KHÁC thứ tự tạo [R5, R3, R4]", async () => {
      const rows = await service.getOpenAssignments(studentRId, null);
      expect(rows.map((r) => r.assignment_id)).toEqual([
        Number(assignmentR3Id),
        Number(assignmentR4Id),
        Number(assignmentR5Id),
      ]);
    });

    test("R-05 path (SubmissionsService.getMyAssignments): CÙNG dãy, cùng lý do (share chung câu query với Bot)", async () => {
      const rows = await service.getMyAssignments(studentRId, null, null);
      expect(rows.map((r) => r.assignment_id)).toEqual([
        Number(assignmentR3Id),
        Number(assignmentR4Id),
        Number(assignmentR5Id),
      ]);
    });
  });
});
