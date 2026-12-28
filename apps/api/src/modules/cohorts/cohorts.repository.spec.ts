import type { PrismaService } from "../../common/database/prisma.service";
import { CohortsRepository } from "./cohorts.repository";

describe("CohortsRepository.findStaffCohorts (R-16)", () => {
  const row = { id: 1n, code: "C1", title: "Lớp", status: "upcoming", startDate: new Date(), endDate: null, timezone: "Asia/Ho_Chi_Minh", capacity: 30, _count: { enrollments: 2 }, trainerAssignments: [{ role: "lead_trainer" }] };
  const deliveryRows = [{ id: 1n, delivery_mode: "self_paced" as const, self_paced_pace_days: 3 }];
  it("trainer bắt buộc P-STAFF trong WHERE", async () => {
    const findMany = jest.fn().mockResolvedValue([row]); const $queryRaw = jest.fn().mockResolvedValue(deliveryRows); const repo = new CohortsRepository({ cohort: { findMany }, $queryRaw } as unknown as PrismaService);
    await repo.findStaffCohorts(42n, false, null, null, 21);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ trainerAssignments: { some: { trainerId: 42n } } }) }));
  });
  it("admin bypass không được mang P-STAFF", async () => {
    const findMany = jest.fn().mockResolvedValue([row]); const $queryRaw = jest.fn().mockResolvedValue(deliveryRows); const repo = new CohortsRepository({ cohort: { findMany }, $queryRaw } as unknown as PrismaService);
    const result = await repo.findStaffCohorts(7n, true, null, null, 21);
    expect(findMany.mock.calls[0][0].where).not.toHaveProperty("trainerAssignments");
    expect(result[0]?.myRole).toBe("admin");
  });
  it("lead_trainer trong DB được trả theo allowlist public là trainer", async () => {
    const findMany = jest.fn().mockResolvedValue([row]); const $queryRaw = jest.fn().mockResolvedValue(deliveryRows); const repo = new CohortsRepository({ cohort: { findMany }, $queryRaw } as unknown as PrismaService);
    const result = await repo.findStaffCohorts(42n, false, null, null, 21);
    expect(result[0]?.myRole).toBe("trainer");
    expect(result[0]).toMatchObject({ deliveryMode: "self_paced", selfPacedPaceDays: 3 });
  });
});

describe("CohortsRepository.findStaffCohortSessions (R-39)", () => {
  const row = { id: 301n, sessionDate: new Date("2026-09-01T13:00:00.000Z"), durationMinutes: 120, status: "scheduled", releasedAt: null, assignmentDeadline: null, meetingProvider: "zoom", meetingUrl: "https://zoom.us/j/123", meetingPasscode: "s3cret", meetingRecordingId: "dQw4w9WgXcQ", lesson: { id: 7n, orderIndex: 1, title: "Buổi 1 — Nhập môn" }, staffAssignments: [] };
  const locationRow = { id: 301n, location_name: "Văn phòng HNCA Q1", location_address: "12 Nguyễn Huệ, Q1", location_map_url: "https://maps.example.test/hnca-q1" };

  it("trainer giữ P-STAFF trong WHERE và select tường minh vẫn lấy meeting_url chưa mở", async () => {
    const findMany = jest.fn().mockResolvedValue([row]);
    const $queryRaw = jest.fn().mockResolvedValue([locationRow]);
    const repo = new CohortsRepository({ cohortSession: { findMany }, $queryRaw } as unknown as PrismaService);

    const result = await repo.findStaffCohortSessions(42n, false, 12n, 21, null);

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ cohortId: 12n, cohort: { trainerAssignments: { some: { trainerId: 42n } } } }),
      select: expect.objectContaining({ meetingUrl: true, meetingPasscode: true, meetingRecordingId: true }),
    }));
    expect(findMany.mock.calls[0][0].select).not.toHaveProperty("meetingId");
    expect(result[0]?.meetingUrl).toBe("https://zoom.us/j/123");
    // D4/Việc 5 — R-39 KHÔNG áp INV-RAG-001 (docstring `StaffCohortSessionRecord.meetingRecordingId`
    // trong cohorts.types.ts), nên field này lấy nguyên giá trị thô, không gate theo `is_released`.
    expect(result[0]?.meetingRecordingId).toBe("dQw4w9WgXcQ");
  });

  // Remediation F-INT-REM2 (D16) — `location_*` đọc riêng bằng `$queryRaw` (docstring method: chưa
  // có mặt trong `schema.prisma`), CHỈ trên tập `id` mà `findMany` (câu trên, đã gạn P-STAFF) trả về.
  it("map location_* THẬT từ $queryRaw vào locationName/locationAddress/locationMapUrl", async () => {
    const findMany = jest.fn().mockResolvedValue([row]);
    const $queryRaw = jest.fn().mockResolvedValue([locationRow]);
    const repo = new CohortsRepository({ cohortSession: { findMany }, $queryRaw } as unknown as PrismaService);

    const result = await repo.findStaffCohortSessions(42n, false, 12n, 21, null);

    expect($queryRaw).toHaveBeenCalledTimes(1);
    expect(result[0]?.locationName).toBe("Văn phòng HNCA Q1");
    expect(result[0]?.locationAddress).toBe("12 Nguyễn Huệ, Q1");
    expect(result[0]?.locationMapUrl).toBe("https://maps.example.test/hnca-q1");
  });

  it("buổi KHÔNG có dòng location tương ứng -> locationName/Address/MapUrl đều null (không phải undefined)", async () => {
    const findMany = jest.fn().mockResolvedValue([row]);
    const $queryRaw = jest.fn().mockResolvedValue([]); // không có dòng nào khớp id 301n
    const repo = new CohortsRepository({ cohortSession: { findMany }, $queryRaw } as unknown as PrismaService);

    const result = await repo.findStaffCohortSessions(42n, false, 12n, 21, null);

    expect(result[0]?.locationName).toBeNull();
    expect(result[0]?.locationAddress).toBeNull();
    expect(result[0]?.locationMapUrl).toBeNull();
  });

  it("findMany trả rỗng -> KHÔNG gọi $queryRaw (không có id nào để tra)", async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const $queryRaw = jest.fn();
    const repo = new CohortsRepository({ cohortSession: { findMany }, $queryRaw } as unknown as PrismaService);

    const result = await repo.findStaffCohortSessions(42n, false, 12n, 21, null);

    expect(result).toEqual([]);
    expect($queryRaw).not.toHaveBeenCalled();
  });

  it("admin bypass P-STAFF nhưng vẫn không lấy entity thô", async () => {
    const findMany = jest.fn().mockResolvedValue([row]);
    const $queryRaw = jest.fn().mockResolvedValue([locationRow]);
    const repo = new CohortsRepository({ cohortSession: { findMany }, $queryRaw } as unknown as PrismaService);

    await repo.findStaffCohortSessions(7n, true, 12n, 21, null);

    const call = findMany.mock.calls[0][0];
    expect(call.where).not.toHaveProperty("cohort");
    expect(call.select).not.toHaveProperty("meetingId");
    expect(call.select).toHaveProperty("meetingRecordingId", true);
  });
});

describe("CohortsRepository.releaseSessionCas (R-40)", () => {
  it("R-40: gọi lần hai không được ghi đè released_at", async () => {
    const firstReleasedAt = new Date("2026-09-08T12:34:56.000Z");
    const $queryRaw = jest
      .fn()
      .mockResolvedValueOnce([
        {
          id: 5n,
          cohort_id: 1n,
          session_date: new Date("2026-09-14T12:00:00.000Z"),
          assignment_deadline: null,
          calendar_sequence: 0,
          status: "scheduled",
          released_at: firstReleasedAt,
          updated_at: firstReleasedAt,
        },
      ])
      .mockResolvedValueOnce([]);
    const repo = new CohortsRepository({ $queryRaw } as unknown as PrismaService);

    await repo.releaseSessionCas(5n);
    const second = await repo.releaseSessionCas(5n);

    expect(second).toBeNull();
    expect($queryRaw).toHaveBeenCalledTimes(2);
  });

  it("R-40: DB clock + một CAS statement, và trả đúng tập cột allowlist", async () => {
    const releasedAt = new Date("2026-09-08T12:34:56.000Z");
    const $queryRaw = jest.fn().mockResolvedValue([
      {
        id: 5n,
        cohort_id: 1n,
        session_date: new Date("2026-09-14T12:00:00.000Z"),
        assignment_deadline: null,
        calendar_sequence: 0,
        status: "scheduled",
        released_at: releasedAt,
        updated_at: releasedAt,
      },
    ]);
    const repo = new CohortsRepository({ $queryRaw } as unknown as PrismaService);

    const result = await repo.releaseSessionCas(5n);

    const [strings, ...values] = $queryRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    const sql = strings.join("?");
    expect(sql).toContain("released_at = now()");
    expect(sql).toContain("updated_at = now()");
    expect(sql).toContain("WHERE id = ? AND released_at IS NULL");
    expect(values).toEqual([5n]);
    expect(result).toEqual({
      id: 5n,
      cohortId: 1n,
      sessionDate: new Date("2026-09-14T12:00:00.000Z"),
      assignmentDeadline: null,
      calendarSequence: 0,
      status: "scheduled",
      releasedAt,
      updatedAt: releasedAt,
    });
    expect(Object.keys(result ?? {}).sort()).toEqual([
      "assignmentDeadline",
      "calendarSequence",
      "cohortId",
      "id",
      "releasedAt",
      "sessionDate",
      "status",
      "updatedAt",
    ]);
  });
});

describe("CohortsRepository.assignTrainerIfAbsent (Task 5)", () => {
  it("cùng cặp ghi hai lần: lần hai no-op nhờ ON CONFLICT, không UNIQUE error", async () => {
    const assigned = new Set<string>();
    const $executeRaw = jest.fn(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join("?");
        const [trainerId, cohortId] = values as [bigint, bigint, string];
        const key = `${trainerId}:${cohortId}`;
        if (assigned.has(key) && !sql.includes("ON CONFLICT (trainer_id, cohort_id) DO NOTHING")) {
          throw new Error("UNIQUE trainer_assignments_trainer_id_cohort_id_key");
        }
        if (assigned.has(key)) return 0;
        assigned.add(key);
        return 1;
      },
    );
    const repo = new CohortsRepository({ $executeRaw } as unknown as PrismaService);

    await expect(repo.assignTrainerIfAbsent(99n, 12n, "lead_trainer")).resolves.toBe(true);
    await expect(repo.assignTrainerIfAbsent(99n, 12n, "lead_trainer")).resolves.toBe(false);

    const [strings] = $executeRaw.mock.calls[0] as [TemplateStringsArray];
    const sql = strings.join("?");
    expect(sql).toContain("INSERT INTO lop_hoc.trainer_assignments");
    expect(sql).toContain("ON CONFLICT (trainer_id, cohort_id) DO NOTHING");
    expect(sql).not.toContain("SELECT");
  });
});

describe("CohortsRepository B16 authorization predicates", () => {
  it("API-BOT-23 keeps trainer ownership inside cohort WHERE and stops on 0 row", async () => {
    const findFirst = jest.fn().mockResolvedValue(null);
    const count = jest.fn();
    const repo = new CohortsRepository({
      cohort: { findFirst },
      assignmentSubmission: { count },
    } as unknown as PrismaService);

    await expect(repo.findStaffCohortSummary(7n, 99n, false, new Date())).resolves.toBeNull();
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 7n,
          trainerAssignments: { some: { trainerId: 99n } },
        },
      }),
    );
    expect(count).not.toHaveBeenCalled();
  });

  it("API-BOT-18 scopes omitted cohort to all eligible actor enrollments", async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const repo = new CohortsRepository({
      enrollment: { findMany },
    } as unknown as PrismaService);
    await expect(
      repo.findUpcomingSessionsForStudent(42n, null, 2, new Date()),
    ).resolves.toBeNull();
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: 42n,
          status: { in: ["active", "completed", "suspended"] },
        },
      }),
    );
  });
});

describe("CohortsRepository.upsertTelegramContext (v2.6, Việc 4)", () => {
  it("title != null -> ghi đè title trong nhánh update", async () => {
    const upsert = jest.fn().mockResolvedValue(undefined);
    const repo = new CohortsRepository({
      telegramContext: { upsert },
    } as unknown as PrismaService);

    await repo.upsertTelegramContext({
      telegramChatId: -1001n,
      messageThreadId: 0n,
      contextType: "cohort_group",
      cohortId: 1n,
      title: "K01 — Nhóm chính",
    });

    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ title: "K01 — Nhóm chính" }),
      }),
    );
  });

  it("title == null (khai báo lại cùng khoá, request không gửi title) -> KHÔNG xoá title đang có (bug thật review_diff Việc 4)", async () => {
    const upsert = jest.fn().mockResolvedValue(undefined);
    const repo = new CohortsRepository({
      telegramContext: { upsert },
    } as unknown as PrismaService);

    await repo.upsertTelegramContext({
      telegramChatId: -1001n,
      messageThreadId: 0n,
      contextType: "cohort_group",
      cohortId: 1n,
      title: null,
    });

    const call = upsert.mock.calls[0][0];
    expect(call.update).not.toHaveProperty("title");
    // `create` vẫn phải ghi `title: null` bình thường (row hoàn toàn mới, không có gì để "giữ nguyên").
    expect(call.create).toEqual(expect.objectContaining({ title: null }));
  });
});

// ---------------------------------------------------------------------------
// 7 lệnh khai sinh dữ liệu — lát B (lệnh 5-6), SPEC-web §8 v4.11.
// ---------------------------------------------------------------------------

describe("CohortsRepository.createCohort (lệnh 5) — luôn draft", () => {
  it("hard-code status='draft' ở tầng repository, KHÔNG lấy từ input", async () => {
    const create = jest.fn().mockResolvedValue({
      id: 7n,
      courseId: 10n,
      curriculumVersionId: 1n,
      code: "K01",
      title: "Lớp K01",
      capacity: 30,
      startDate: new Date("2026-03-01T00:00:00.000Z"),
      endDate: null,
      timezone: "Asia/Ho_Chi_Minh",
      status: "draft",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const repo = new CohortsRepository({
      cohort: { create },
    } as unknown as PrismaService);

    await repo.createCohort({
      courseId: 10n,
      curriculumVersionId: 1n,
      code: "K01",
      title: "Lớp K01",
      capacity: 30,
      startDate: new Date("2026-03-01T00:00:00.000Z"),
      endDate: null,
      timezone: "Asia/Ho_Chi_Minh",
    });

    // §8a mục 1: đây là chốt CUỐI CÙNG chặn tạo thẳng `enrollment_open` —
    // mở tuyển sinh phải đi qua `:id/open-enrollment` để INV-001 (curriculum
    // phải `published`) được kiểm. Mutation test đã đo: đổi dòng này thành
    // 'enrollment_open' mà không có test này thì KHÔNG GÌ ĐỎ.
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "draft" }),
      }),
    );
  });
});

describe("CohortsRepository.createSessions (lệnh 6)", () => {
  it("MỘT lời gọi ghi cho cả mảng — không lặp theo từng buổi", async () => {
    const createManyAndReturn = jest.fn().mockResolvedValue([]);
    const repo = new CohortsRepository({
      cohortSession: { createManyAndReturn },
    } as unknown as PrismaService);

    const tx = { cohortSession: { createManyAndReturn } };
    await repo.createSessions(
      [
        {
          cohortId: 7n,
          lessonId: 100n,
          sessionDate: new Date("2026-03-02T12:00:00.000Z"),
          durationMinutes: 120,
          meetingProvider: "zoom",
          meetingId: "999",
          meetingUrl: "https://zoom.example/j/999",
          meetingPasscode: "abc123",
          assignmentDeadline: new Date("2026-03-09T16:59:59.000Z"),
          calendarEventUid: "cohort-7-lesson-100@hungnghiepcungai.com",
        },
        {
          cohortId: 7n,
          lessonId: 101n,
          sessionDate: new Date("2026-03-09T12:00:00.000Z"),
          durationMinutes: 120,
          meetingProvider: null,
          meetingId: null,
          meetingUrl: null,
          meetingPasscode: null,
          assignmentDeadline: null,
          calendarEventUid: "cohort-7-lesson-101@hungnghiepcungai.com",
        },
      ],
      { tx: tx as never },
    );

    expect(createManyAndReturn).toHaveBeenCalledTimes(1);
    const arg = createManyAndReturn.mock.calls[0][0];
    expect(arg.data).toHaveLength(2);
    // KHÔNG `skipDuplicates`: trùng `(cohort_id, lesson_id)` phải nổi lên
    // thành P2002 để Service trả `409 SESSION_ALREADY_EXISTS`. Bật nó lên là
    // lặng lẽ bỏ bớt buổi và trả 201 — hỏng âm thầm, đúng thứ §8 cấm.
    expect(arg.skipDuplicates).toBeUndefined();

    // v4.12 — chốt GIÁ TRỊ, không chỉ đếm phần tử. Trước bản này test chỉ kiểm
    // `data.length` + `skipDuplicates`, nên hoán vị `meetingUrl`↔`meetingPasscode`
    // hoặc xoá hẳn một field khỏi mapping vẫn compile sạch và test vẫn xanh —
    // đúng loại "test xanh không chứng minh dây nối" (review độc lập vòng 8).
    // Hai phần tử cố ý KHÁC nhau (một đủ field, một toàn `null`) để phép đo
    // phân biệt được "map đúng từng phần tử" với "map hằng số".
    expect(arg.data[0]).toEqual({
      cohortId: 7n,
      lessonId: 100n,
      sessionDate: new Date("2026-03-02T12:00:00.000Z"),
      durationMinutes: 120,
      meetingProvider: "zoom",
      meetingId: "999",
      meetingUrl: "https://zoom.example/j/999",
      meetingPasscode: "abc123",
      assignmentDeadline: new Date("2026-03-09T16:59:59.000Z"),
      calendarEventUid: "cohort-7-lesson-100@hungnghiepcungai.com",
    });
    expect(arg.data[1]).toEqual({
      cohortId: 7n,
      lessonId: 101n,
      sessionDate: new Date("2026-03-09T12:00:00.000Z"),
      durationMinutes: 120,
      meetingProvider: null,
      meetingId: null,
      meetingUrl: null,
      meetingPasscode: null,
      assignmentDeadline: null,
      calendarEventUid: "cohort-7-lesson-101@hungnghiepcungai.com",
    });
  });
});

/**
 * ĐƯỜNG ĐỌC R-03 ở tầng Repository — bổ sung 2026-09-06 sau review độc lập
 * vòng 10 (codex/sol).
 *
 * Vì sao cần: `findStudentSessions` dùng `$queryRaw`, ánh xạ TAY từng cột
 * snake_case của Postgres sang field camelCase của `StudentCohortSessionRecord`
 * (`meeting_provider` → `meetingProvider`, ...). Test R-03 hiện có nằm ở
 * `me.controller.spec.ts` và mock ở tầng SERVICE — tức là nhận sẵn record đã
 * ánh xạ, nên KHÔNG chạm vào chỗ ánh xạ này. Hệ quả đo được: hoán vị
 * `meeting_provider`↔`meeting_passcode` trong hàm ánh xạ vẫn compile sạch
 * (cùng kiểu `string | null`) và toàn bộ suite vẫn xanh.
 *
 * Đây là ĐƯỜNG THỨ BA của cùng một lỗ hổng: vòng 8 bắt đường ghi (DTO →
 * repository), vòng 9 bắt đường đọc-response (repository → DTO), vòng 10 bắt
 * đường đọc-DB (SQL → record).
 *
 * Ba giá trị cố ý KHÁC NHAU để hoán vị bất kỳ cặp nào là đỏ.
 */
describe("CohortsRepository.findStudentSessions (R-03) — ánh xạ cột SQL → record", () => {
  const RAW_ROW = {
    id: 301n,
    session_date: new Date("2026-09-01T13:00:00.000Z"),
    duration_minutes: 120,
    status: "completed",
    is_released: true,
    assignment_deadline: new Date("2026-09-08T16:59:59.000Z"),
    meeting_provider: "google_meet",
    meeting_url: "https://meet.google.com/abc-defg-hij",
    meeting_passcode: "pass-9182",
    completion_policy: "video_only",
    delivery_mode: "self_paced",
    has_video: true,
    has_assignment: false,
    has_attendance: false,
    has_submission: false,
    has_passed_submission: false,
    progress_status: null,
    video_percent: 0,
    lesson_id: 7n,
    lesson_order_index: 1,
    lesson_title: "Buổi 1 — Nhập môn",
  };

  it("ánh xạ đúng từng cột, không hoán vị meeting_provider/url/passcode", async () => {
    const $queryRaw = jest.fn().mockResolvedValue([RAW_ROW]);
    const repo = new CohortsRepository({
      $queryRaw,
    } as unknown as PrismaService);

    const rows = await repo.findStudentSessions(42n, 12n, 50, null);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      id: 301n,
      sessionDate: new Date("2026-09-01T13:00:00.000Z"),
      durationMinutes: 120,
      status: "completed",
      isReleased: true,
      assignmentDeadline: new Date("2026-09-08T16:59:59.000Z"),
      meetingProvider: "google_meet",
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      meetingPasscode: "pass-9182",
      lessonProgress: { status: "not_started", missing: ["video"] },
      lesson: { id: 7n, orderIndex: 1, title: "Buổi 1 — Nhập môn" },
    });
  });

  it("giữ null của DB thành null, không thành undefined", async () => {
    const $queryRaw = jest.fn().mockResolvedValue([
      {
        ...RAW_ROW,
        meeting_provider: null,
        meeting_url: null,
        meeting_passcode: null,
        assignment_deadline: null,
      },
    ]);
    const repo = new CohortsRepository({
      $queryRaw,
    } as unknown as PrismaService);

    const [row] = await repo.findStudentSessions(42n, 12n, 50, null);
    expect(row.meetingProvider).toBeNull();
    expect(row.meetingUrl).toBeNull();
    expect(row.meetingPasscode).toBeNull();
    expect(row.assignmentDeadline).toBeNull();
  });
});
