import { Prisma } from "@prisma/client";
import { SESSION_RELEASE_LEAD_MINUTES } from "@hnca/shared";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { PrismaService } from "../../common/database/prisma.service";
import type { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import type { CohortsRepository } from "./cohorts.repository";
import type { UsersRepository } from "../users/users.repository";
import { UsersService } from "../users/users.service";
import { CohortsService } from "./cohorts.service";
import {
  cohortEnrollmentOpenedEmitSchema,
  sessionRescheduledEmitSchema,
} from "../events/dto/outbox-event-emit.schemas";
import type {
  CohortSessionRecord,
  CohortWithCurriculumStatusRecord,
} from "./cohorts.types";

/**
 * `$transaction` mock chạy callback ngay với MỘT object `tx` cố định — cùng
 * pattern `curriculum.service.spec.ts` (B7), cho phép khẳng định business
 * write + outbox emit cùng transaction bằng cách so sánh identity `tx`.
 */
function makePrisma(): { prisma: PrismaService; tx: unknown } {
  const tx = { marker: "fake-tx" };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(tx),
    ),
  };
  return { prisma: prisma as unknown as PrismaService, tx };
}

function makeRepo(
  overrides: Partial<Record<keyof CohortsRepository, jest.Mock>> = {},
): CohortsRepository {
  return {
    findCohortWithCurriculumStatus: jest.fn(),
    createCohort: jest.fn(),
    lockCohortForStaffRemoval: jest.fn().mockResolvedValue(true),
    findCohortStaffDefaults: jest.fn().mockResolvedValue({ leadId: null, assistantId: null, technicianId: null }),
    isTrainerAssignedToCohort: jest.fn().mockResolvedValue(true),
    insertSessionStaffIfRoleVacant: jest.fn().mockResolvedValue(1),
    lockVersionForCohortBinding: jest.fn(),
    findLessonIdsInVersion: jest.fn(),
    createSessions: jest.fn(),
    openEnrollmentCas: jest.fn(),
    findSessionById: jest.fn(),
    findStaffCohortSessions: jest.fn(),
    assignTrainerIfAbsent: jest.fn(),
    rescheduleSessionCas: jest.fn(),
    releaseSessionCas: jest.fn(),
    createScheduleChange: jest.fn(),
    findCohortIdIfExists: jest.fn().mockResolvedValue({ id: 1n }),
    findCohortCurriculumPin: jest.fn().mockResolvedValue({ courseId: 10n, curriculumVersionId: 1n }),
    findCurriculumVersionForAccess: jest.fn().mockResolvedValue({ courseId: 10n, status: "published" }),
    grantCurriculumAccess: jest.fn().mockResolvedValue(true),
    revokeCurriculumAccess: jest.fn().mockResolvedValue(true),
    findTelegramContextByChatThread: jest.fn().mockResolvedValue(null),
    findActiveTelegramContextForCohort: jest.fn().mockResolvedValue(null),
    deactivateTelegramContext: jest.fn().mockResolvedValue(undefined),
    upsertTelegramContext: jest.fn().mockResolvedValue(undefined),
    updateCohortTelegramGroupId: jest.fn().mockResolvedValue(undefined),
    setZaloGroupInviteUrl: jest.fn().mockResolvedValue("updated"),
    readCohortZoomAuto: jest.fn().mockResolvedValue(false),
    lockCohortForReschedule: jest.fn().mockResolvedValue({ zoomAuto: false, startDate: "2026-09-01", endDate: "2026-09-30" }),
    clearReleasedAtIfBeyondLead: jest.fn().mockResolvedValue(false),
    syncCohortDatesFromSessions: jest.fn().mockResolvedValue(null),
    ...overrides,
  } as unknown as CohortsRepository;
}

function makeOutbox(): OutboxWriterService {
  return {
    emit: jest.fn().mockResolvedValue({ eventId: "evt-1" }),
  } as unknown as OutboxWriterService;
}

function makeAudit(): AuditWriterService {
  return {
    write: jest.fn().mockResolvedValue(undefined),
  } as unknown as AuditWriterService;
}

function makeUsersService(roles: string[] | null): {
  service: UsersService;
  findById: jest.Mock;
} {
  const findById = jest.fn().mockResolvedValue(
    roles === null
      ? null
      : {
          id: 99n,
          authUserId: null,
          email: "candidate@example.test",
          hoTen: "Candidate",
          isActive: true,
          roles,
        },
  );
  return {
    service: new UsersService(
      { findById } as unknown as UsersRepository,
      {} as PrismaService,
    ),
    findById,
  };
}

/**
 * Đường Web: actor thật + ip/user-agent thật (khác đường Bot Gateway — ghi
 * `null` cả hai, xem `audit.types.ts`).
 */
const AUDIT_CTX: AuditContext = {
  actorId: 42n,
  kenh: "web",
  ipAddress: "203.0.113.7",
  userAgent: "Mozilla/5.0 (jest)",
};

const DRAFT_COHORT: CohortWithCurriculumStatusRecord = {
  id: 1n,
  code: "K01-NC-01",
  status: "draft",
  courseId: 10n,
  curriculumVersionId: 100n,
  curriculumVersionStatus: "published",
  zaloGroupInviteUrl: "https://zalo.me/g/abc",
  updatedAt: new Date("2026-08-01T00:00:00Z"),
};

/** Thời điểm `openEnrollmentCas` "ghi" xuống DB — repo trả ngược lên (cùng pattern `publishVersionCas` lô 3a). */
const ENROLLMENT_OPENED_AT = new Date("2026-08-27T10:00:00.000Z");

const SCHEDULED_SESSION: CohortSessionRecord = {
  id: 5n,
  cohortId: 1n,
  sessionDate: new Date("2026-09-01T02:00:00Z"),
  assignmentDeadline: new Date("2026-09-03T17:00:00Z"),
  calendarSequence: 0,
  status: "scheduled",
  updatedAt: new Date("2026-08-01T00:00:00Z"),
};

describe("CohortsService curriculum access commands", () => {
  it("grant writes the cohort access audit row with the actor in the same transaction", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo();
    const audit = makeAudit();
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    await expect(service.grantCurriculumAccess(1n, 2n, 42n, "mcp")).resolves.toEqual({ created: true });
    expect(repo.grantCurriculumAccess).toHaveBeenCalledWith(1n, 2n, 42n, { tx });
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 42n,
      kenh: "mcp",
      action: "web.cohort.grant_curriculum_access",
      resourceType: "cohort",
      resourceId: 1n,
      beforeState: null,
      afterState: { curriculum_version_id: "2" },
      ipAddress: null,
      userAgent: null,
    });
  });

  it("revoke writes the cohort access audit row with the actor in the same transaction", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo();
    const audit = makeAudit();
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    await expect(service.revokeCurriculumAccess(1n, 2n, 42n, "web")).resolves.toEqual({ revoked: true });
    expect(repo.revokeCurriculumAccess).toHaveBeenCalledWith(1n, 2n, { tx });
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 42n,
      kenh: "web",
      action: "web.cohort.revoke_curriculum_access",
      resourceType: "cohort",
      resourceId: 1n,
      beforeState: { curriculum_version_id: "2" },
      afterState: null,
      ipAddress: null,
      userAgent: null,
    });
  });

  it.each([
    ["the pinned version", 1n],
    ["an older version", 0n],
  ])("rejects granting %s with INVALID_STATE_TRANSITION and writes nothing", async (_label, versionId) => {
    const { prisma } = makePrisma();
    const repo = makeRepo();
    const audit = makeAudit();
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    await expect(service.grantCurriculumAccess(1n, versionId, 42n, "web")).rejects.toMatchObject({
      code: "INVALID_STATE_TRANSITION",
      status: 409,
    });
    expect(repo.grantCurriculumAccess).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it("maps the grant trigger P0001 race to INVALID_STATE_TRANSITION", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      grantCurriculumAccess: jest.fn().mockRejectedValue({
        name: "PrismaClientUnknownRequestError",
        message: "Raw query failed. Code: P0001.",
      }),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    await expect(service.grantCurriculumAccess(1n, 2n, 42n, "web")).rejects.toMatchObject({
      code: "INVALID_STATE_TRANSITION",
      status: 409,
    });
  });
});

describe("CohortsService.listStaffCohorts (R-16)", () => {
  it("map exact allowlist, không trả entity thô", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ findStaffCohorts: jest.fn().mockResolvedValue([{ id: 1n, code: "C1", title: "Lớp", status: "upcoming", startDate: new Date("2026-09-01Z"), endDate: null, timezone: "Asia/Ho_Chi_Minh", capacity: 30, enrolledCount: 4, myRole: "trainer", deliveryMode: "self_paced", selfPacedPaceDays: 3, zaloGroupInviteUrl: "https://zalo.me/g/abc", choPhepHoiBeThong: false, meetingPasscode: "secret" }]) });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());
    const result = await service.listStaffCohorts(42n, false, null, 20, null);
    expect(Object.keys(result.rows[0] ?? {}).sort()).toEqual(["capacity", "cho_phep_hoi_be_thong", "code", "delivery_mode", "end_date", "enrolled_count", "id", "my_role", "self_paced_pace_days", "start_date", "status", "timezone", "title", "zalo_group_invite_url"]);
    expect(result.rows[0]).not.toHaveProperty("meetingPasscode");
    expect(result.rows[0]).toMatchObject({ delivery_mode: "self_paced", self_paced_pace_days: 3, zalo_group_invite_url: "https://zalo.me/g/abc", cho_phep_hoi_be_thong: false });
  });
});

describe("CohortsService.setZaloGroupInviteUrl", () => {
  it("ghi link và audit trong cùng transaction", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({ setZaloGroupInviteUrl: jest.fn().mockResolvedValue("updated") });
    const audit = makeAudit();
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    await expect(service.setZaloGroupInviteUrl(12n, "https://zalo.me/g/invite", AUDIT_CTX)).resolves.toEqual({
      zalo_group_invite_url: "https://zalo.me/g/invite",
    });
    expect(repo.setZaloGroupInviteUrl).toHaveBeenCalledWith(12n, "https://zalo.me/g/invite", { tx });
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 42n,
      kenh: "web",
      action: "web.cohort.set_zalo_group_invite_url",
      resourceType: "cohort",
      resourceId: 12n,
      beforeState: null,
      afterState: { zalo_group_invite_url: "https://zalo.me/g/invite" },
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (jest)",
    });
  });

  it("cohort không tồn tại không ghi audit", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ setZaloGroupInviteUrl: jest.fn().mockResolvedValue("not_found") });
    const audit = makeAudit();
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    await expect(service.setZaloGroupInviteUrl(404n, null, AUDIT_CTX)).rejects.toMatchObject({
      code: "COHORT_NOT_FOUND",
      status: 404,
    });
    expect(audit.write).not.toHaveBeenCalled();
  });
});

describe("CohortsService.listStaffCohortSessions (R-39)", () => {
  it("giữ nguyên thông tin vào lớp của buổi chưa release qua mapper staff", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findStaffCohortSessions: jest.fn().mockResolvedValue([{
        id: 302n, sessionDate: new Date("2026-09-02T13:00:00.000Z"), durationMinutes: 90,
        status: "scheduled", releasedAt: null, assignmentDeadline: null,
        meetingProvider: "google_meet", meetingUrl: "https://meet.google.com/abc-defg-hij", meetingPasscode: "join-code",
        meetingRecordingId: null,
        lesson: { id: 8n, orderIndex: 2, title: "Buổi 2" },
        staffing: [],
        locationName: null, locationAddress: null, locationMapUrl: null,
      }]),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    const result = await service.listStaffCohortSessions(42n, false, 12n, 20, null);

    expect(result.rows[0]).toMatchObject({
      is_released: false,
      meeting_provider: "google_meet",
      meeting_url: "https://meet.google.com/abc-defg-hij",
      meeting_passcode: "join-code",
    });
  });

  it("buổi chưa mở vẫn lộ meeting_url và tên bài cho staff, nhưng không lộ cột ngoài allowlist", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findStaffCohortSessions: jest.fn().mockResolvedValue([{
        id: 301n, sessionDate: new Date("2026-09-01T13:00:00.000Z"), durationMinutes: 120,
        status: "scheduled", releasedAt: null, assignmentDeadline: null,
        meetingProvider: "zoom", meetingUrl: "https://zoom.us/j/123", meetingPasscode: "s3cret",
        meetingId: "internal-id", meetingRecordingId: "dQw4w9WgXcQ",
        lesson: { id: 7n, orderIndex: 1, title: "Buổi 1 — Nhập môn" },
        staffing: [],
        // Remediation F-INT-REM2 (D16) — MỚI trong allowlist; giá trị THẬT (không null) để phân biệt
        // được với "field thiếu mà mapper vẫn trả null do quên đọc" (memory "fixture phải là trạng
        // thái DB khả thi", cùng lý do location dùng giá trị thật ở test dưới).
        locationName: "Văn phòng HNCA Q1", locationAddress: "12 Nguyễn Huệ, Q1", locationMapUrl: "https://maps.example.test/hnca-q1",
      }]),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    const result = await service.listStaffCohortSessions(42n, false, 12n, 20, null);

    // D4/Việc 5 — `meeting_recording_id` NAY thuộc allowlist (staff cần thấy link đã dán, docstring
    // `StaffCohortSessionRecord.meetingRecordingId`); `meetingId` (mock chỉ để chứng minh mapper
    // không spread nguyên row) vẫn KHÔNG lộ — đó là cột thô riêng, chưa từng thuộc allowlist này.
    // F-INT-REM2 — `location` NAY cũng thuộc allowlist, cùng hình `CohortSessionLocationDto` với
    // R-03/R-40 (`toLocationDto`).
    expect(result.rows).toEqual([{ id: 301, session_date: "2026-09-01T13:00:00.000Z", duration_minutes: 120, end_time: "2026-09-01T15:00:00.000Z", status: "scheduled", is_released: false, lesson: { id: 7, order_index: 1, title: "Buổi 1 — Nhập môn" }, assignment_deadline: null, meeting_provider: "zoom", meeting_url: "https://zoom.us/j/123", meeting_passcode: "s3cret", meeting_recording_id: "dQw4w9WgXcQ", location: { name: "Văn phòng HNCA Q1", address: "12 Nguyễn Huệ, Q1", map_url: "https://maps.example.test/hnca-q1" }, staffing: { lead: null, assistant: null, technician: null, missingLead: true, missingAssistant: true } }]);
    expect(result.rows[0]).not.toHaveProperty("meetingId");
  });

  it("buổi KHÔNG có địa điểm -> location: null (không phải object rỗng/undefined)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findStaffCohortSessions: jest.fn().mockResolvedValue([{
        id: 303n, sessionDate: new Date("2026-09-03T13:00:00.000Z"), durationMinutes: 60,
        status: "scheduled", releasedAt: null, assignmentDeadline: null,
        meetingProvider: "zoom", meetingUrl: "https://zoom.us/j/999", meetingPasscode: null,
        meetingRecordingId: null,
        lesson: { id: 9n, orderIndex: 3, title: "Buổi 3" },
        staffing: [],
        locationName: null, locationAddress: null, locationMapUrl: null,
      }]),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    const result = await service.listStaffCohortSessions(42n, false, 12n, 20, null);

    expect(result.rows[0]?.location).toBeNull();
  });
});

describe("CohortsService.assignTrainer (Task 5)", () => {
  it("chặn user chỉ có student role trước khi repository có thể ghi assignment", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findCohortIdIfExists: jest.fn().mockResolvedValue({ id: 12n }),
      // Nếu bỏ role gate, write giả lập này thành công và audit PHẢI bị test
      // bắt được; không được để mock mặc định `undefined` che đường ghi.
      assignTrainerIfAbsent: jest.fn().mockResolvedValue(true),
    });
    const users = makeUsersService(["student"]);
    const audit = makeAudit();
    const service = new CohortsService(
      prisma,
      repo,
      makeOutbox(),
      audit,
      undefined,
      users.service,
    );

    const attempt = service.assignTrainer(12n, 99n, "trainer", AUDIT_CTX);
    // Chờ đường thật hoàn tất trước assertion write. Với mutation bỏ role
    // gate, assertion này đỏ vì audit write đã chạy, không chỉ đỏ vì response.
    await attempt.catch(() => undefined);
    expect(audit.write).not.toHaveBeenCalled();
    await expect(
      attempt,
    ).rejects.toMatchObject({
      code: "NOT_A_TRAINER_OR_MENTOR",
      status: 400,
    } as Partial<HncaException>);

    // UserService thật chạy `UsersRepository.findById`; không stub chính hàm
    // kiểm role, nên mutation bỏ check không thể núp sau mock tầng trên.
    expect(users.findById).toHaveBeenCalledWith(99n, { tx });
    expect(repo.assignTrainerIfAbsent).not.toHaveBeenCalled();
  });

  it("trainer hợp lệ được ghi idempotent, audit chỉ có khi tạo row", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findCohortIdIfExists: jest.fn().mockResolvedValue({ id: 12n }),
      assignTrainerIfAbsent: jest
        .fn()
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false),
    });
    const audit = makeAudit();
    const users = makeUsersService(["trainer"]);
    const service = new CohortsService(
      prisma,
      repo,
      makeOutbox(),
      audit,
      undefined,
      users.service,
    );

    await expect(
      service.assignTrainer(12n, 99n, "trainer", AUDIT_CTX),
    ).resolves.toEqual({ created: true });
    await expect(
      service.assignTrainer(12n, 99n, "trainer", AUDIT_CTX),
    ).resolves.toEqual({ created: false });

    expect(repo.assignTrainerIfAbsent).toHaveBeenNthCalledWith(
      1,
      99n,
      12n,
      "lead_trainer",
      { tx },
    );
    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 42n,
      kenh: "web",
      action: "web.cohort.assign_trainer",
      resourceType: "cohort",
      resourceId: 12n,
      beforeState: null,
      afterState: { trainer_id: "99", role: "lead_trainer" },
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (jest)",
    });
  });

  it("cohort không tồn tại -> COHORT_NOT_FOUND trước khi kiểm user hoặc ghi", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortIdIfExists: jest.fn().mockResolvedValue(null),
      assignTrainerIfAbsent: jest.fn().mockResolvedValue(true),
    });
    const users = makeUsersService(["trainer"]);
    const service = new CohortsService(
      prisma,
      repo,
      makeOutbox(),
      makeAudit(),
      undefined,
      users.service,
    );

    await expect(
      service.assignTrainer(404n, 99n, "trainer", AUDIT_CTX),
    ).rejects.toMatchObject({ code: "COHORT_NOT_FOUND", status: 404 });
    expect(users.findById).not.toHaveBeenCalled();
    expect(repo.assignTrainerIfAbsent).not.toHaveBeenCalled();
  });
});

const RELEASED_SESSION = {
  ...SCHEDULED_SESSION,
  releasedAt: new Date("2026-09-08T12:34:56.000Z"),
  updatedAt: new Date("2026-09-08T12:34:56.000Z"),
  // Cố ý đặt cột cấm vào mock: mapper response phải bỏ chúng, không được trả
  // entity Prisma thẳng tay rồi hy vọng schema hiện tại không có field nhạy cảm.
  meetingPasscode: "khong-duoc-lo",
  meetingId: "meeting-internal-id",
};

describe("CohortsService.releaseSession (R-40)", () => {
  it("mở thành công: audit cùng transaction và response có CHÍNH XÁC allowlist", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      releaseSessionCas: jest.fn().mockResolvedValue(RELEASED_SESSION),
    });
    const audit = makeAudit();
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    const result = await service.releaseSession(5n, 42n, AUDIT_CTX);

    expect(repo.releaseSessionCas).toHaveBeenCalledWith(5n, { tx });
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 42n,
      kenh: "web",
      action: "web.cohort_session.release",
      resourceType: "cohort_session",
      resourceId: 5n,
      beforeState: { released_at: null },
      afterState: { released_at: "2026-09-08T12:34:56.000Z" },
      reason: null,
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (jest)",
    });
    expect(Object.keys(result).sort()).toEqual([
      "assignmentDeadline",
      "calendarSequence",
      "cohortId",
      "id",
      "releasedAt",
      "sessionDate",
      "status",
      "updatedAt",
    ]);
    expect(result).not.toHaveProperty("meetingPasscode");
    expect(result).not.toHaveProperty("meetingId");
  });

  it("gọi lần hai: CAS trả 0, không ghi audit lần hai và trả SESSION_ALREADY_RELEASED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      releaseSessionCas: jest
        .fn()
        .mockResolvedValueOnce(RELEASED_SESSION)
        .mockResolvedValueOnce(null),
      findSessionById: jest.fn().mockResolvedValue(SCHEDULED_SESSION),
    });
    const audit = makeAudit();
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    await service.releaseSession(5n, 42n, AUDIT_CTX);
    await expect(service.releaseSession(5n, 42n, AUDIT_CTX)).rejects.toMatchObject({
      code: "SESSION_ALREADY_RELEASED",
      status: 409,
    } as Partial<HncaException>);
    expect(audit.write).toHaveBeenCalledTimes(1);
  });

  it("CAS trả 0 và không tìm thấy buổi sau đó -> SESSION_NOT_FOUND", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      releaseSessionCas: jest.fn().mockResolvedValue(null),
      findSessionById: jest.fn().mockResolvedValue(null),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    await expect(service.releaseSession(999n, 42n, AUDIT_CTX)).rejects.toMatchObject({
      code: "SESSION_NOT_FOUND",
      status: 404,
    } as Partial<HncaException>);
  });
});

describe("CohortsService.openEnrollment", () => {
  it("draft + curriculum published -> mở enrollment thành công, outbox emit cùng tx", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest
        .fn()
        .mockResolvedValue(DRAFT_COHORT),
      openEnrollmentCas: jest
        .fn()
        .mockResolvedValue({ count: 1, updatedAt: ENROLLMENT_OPENED_AT }),
    });
    const outbox = makeOutbox();
    const service = new CohortsService(prisma, repo, outbox, makeAudit());

    const result = await service.openEnrollment(1n, AUDIT_CTX, "cid-1");

    expect(result).toMatchObject({ id: "1", status: "enrollment_open" });
    expect(repo.openEnrollmentCas).toHaveBeenCalledWith(1n, { tx });
    expect(outbox.emit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        eventType: "cohort.enrollment_opened",
        aggregateId: 1n,
        correlationId: "cid-1",
        payload: expect.objectContaining({
          cohort_id: "1",
          cohort_code: "K01-NC-01",
          curriculum_version_id: "100",
        }),
      }),
    );
    // CONTRACT-EVENT-* (real capture, §6 SPEC-testing): validate payload EMIT
    // THẬT (không phải literal tự soạn) khớp schema đóng băng.
    expect(() =>
      cohortEnrollmentOpenedEmitSchema.parse(
        (outbox.emit as jest.Mock).mock.calls[0][1],
      ),
    ).not.toThrow();
  });

  it("cohort không tồn tại -> COHORT_NOT_FOUND", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest.fn().mockResolvedValue(null),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    await expect(
      service.openEnrollment(999n, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "COHORT_NOT_FOUND",
    } as Partial<HncaException>);
  });

  it("status != draft -> INVALID_STATE_TRANSITION, không đụng CAS/outbox", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest
        .fn()
        .mockResolvedValue({ ...DRAFT_COHORT, status: "enrollment_open" }),
    });
    const outbox = makeOutbox();
    const service = new CohortsService(prisma, repo, outbox, makeAudit());

    await expect(
      service.openEnrollment(1n, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "INVALID_STATE_TRANSITION",
    } as Partial<HncaException>);
    expect(repo.openEnrollmentCas).not.toHaveBeenCalled();
    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("curriculum liên kết chưa published -> UNPUBLISHED_CURRICULUM, không đụng CAS/outbox", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest.fn().mockResolvedValue({
        ...DRAFT_COHORT,
        curriculumVersionStatus: "draft",
      }),
    });
    const outbox = makeOutbox();
    const service = new CohortsService(prisma, repo, outbox, makeAudit());

    await expect(
      service.openEnrollment(1n, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "UNPUBLISHED_CURRICULUM",
    } as Partial<HncaException>);
    expect(repo.openEnrollmentCas).not.toHaveBeenCalled();
    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("CAS UPDATE affected 0 (race) -> INVALID_STATE_TRANSITION, outbox không emit", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest
        .fn()
        .mockResolvedValue(DRAFT_COHORT),
      openEnrollmentCas: jest
        .fn()
        .mockResolvedValue({ count: 0, updatedAt: ENROLLMENT_OPENED_AT }),
    });
    const outbox = makeOutbox();
    const service = new CohortsService(prisma, repo, outbox, makeAudit());

    await expect(
      service.openEnrollment(1n, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "INVALID_STATE_TRANSITION",
    } as Partial<HncaException>);
    expect(outbox.emit).not.toHaveBeenCalled();
  });
});

describe("CohortsService B16 reads", () => {
  it("API-BOT-18 happy: maps exact fields and derives end_time", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findUpcomingSessionsForStudent: jest.fn().mockResolvedValue([
        {
          cohortSessionId: 11n,
          cohortId: 7n,
          cohortCode: "K07",
          sessionNumber: 2,
          title: "Agents",
          sessionDate: new Date("2026-09-01T02:00:00Z"),
          durationMinutes: 120,
          meetingUrl: "https://zoom.example/j/1",
          isRescheduled: true,
        },
      ]),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());
    await expect(service.getUpcomingSessionsForStudent(42n, null, 2)).resolves.toEqual([
      {
        cohort_session_id: 11,
        cohort_id: 7,
        cohort_code: "K07",
        session_number: 2,
        title: "Agents",
        start_time: "2026-09-01T02:00:00.000Z",
        end_time: "2026-09-01T04:00:00.000Z",
        meeting_url: "https://zoom.example/j/1",
        is_rescheduled: true,
      },
    ]);
  });

  it("API-BOT-18 IDOR/no eligible enrollment -> NOT_ENROLLED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findUpcomingSessionsForStudent: jest.fn().mockResolvedValue(null),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());
    await expect(
      service.getUpcomingSessionsForStudent(999n, 7n, 2),
    ).rejects.toMatchObject({ code: "NOT_ENROLLED" });
  });

  it("API-BOT-23 happy: uses EscalationsService facade and omits absent next_session_time", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findStaffCohortSummary: jest.fn().mockResolvedValue({
        cohortId: 7n,
        cohortCode: "K07",
        activeStudentsCount: 20,
        submissionsPendingReviewCount: 3,
        nextSessionTime: null,
      }),
    });
    const escalations = {
      countOpenTicketsForCohort: jest.fn().mockResolvedValue(4),
    };
    const service = new CohortsService(
      prisma,
      repo,
      makeOutbox(),
      makeAudit(),
      escalations as never,
    );
    await expect(service.getStaffCohortSummary(7n, 88n, false)).resolves.toEqual({
      cohort_id: 7,
      cohort_code: "K07",
      active_students_count: 20,
      submissions_pending_review_count: 3,
      open_escalations_count: 4,
    });
  });

  it("API-BOT-23 IDOR/unassigned -> NOT_ASSIGNED and does not count tickets", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ findStaffCohortSummary: jest.fn().mockResolvedValue(null) });
    const escalations = { countOpenTicketsForCohort: jest.fn() };
    const service = new CohortsService(
      prisma,
      repo,
      makeOutbox(),
      makeAudit(),
      escalations as never,
    );
    await expect(service.getStaffCohortSummary(7n, 999n, false)).rejects.toMatchObject({
      code: "NOT_ASSIGNED",
    });
    expect(escalations.countOpenTicketsForCohort).not.toHaveBeenCalled();
  });
});

describe("CohortsService.rescheduleSession", () => {
  const NEW_DATE = new Date("2026-09-08T02:00:00Z");

  it("session scheduled -> reschedule thành công, ghi schedule_change + outbox emit cùng tx, dùng calendarSequence đọc lại sau CAS", async () => {
    const { prisma, tx } = makePrisma();
    const freshSession: CohortSessionRecord = {
      ...SCHEDULED_SESSION,
      sessionDate: NEW_DATE,
      calendarSequence: 1,
    };
    const repo = makeRepo({
      findSessionById: jest
        .fn()
        .mockResolvedValueOnce(SCHEDULED_SESSION)
        .mockResolvedValueOnce(freshSession),
      rescheduleSessionCas: jest.fn().mockResolvedValue(1),
    });
    const outbox = makeOutbox();
    const service = new CohortsService(prisma, repo, outbox, makeAudit());

    const result = await service.rescheduleSession(
      5n,
      42n,
      { newSessionDate: NEW_DATE, reason: "Trùng lịch giảng viên" },
      AUDIT_CTX,
      "cid-2",
    );

    expect(result).toMatchObject({ id: "5", calendarSequence: 1 });
    expect(repo.rescheduleSessionCas).toHaveBeenCalledWith(5n, NEW_DATE, {
      tx,
    });
    expect(repo.createScheduleChange).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 5n,
        oldSessionDate: SCHEDULED_SESSION.sessionDate,
        newSessionDate: NEW_DATE,
        oldDeadline: SCHEDULED_SESSION.assignmentDeadline,
        newDeadline: SCHEDULED_SESSION.assignmentDeadline,
        reason: "Trùng lịch giảng viên",
        changedBy: 42n,
      }),
      { tx },
    );
    expect(outbox.emit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        eventType: "session.rescheduled",
        aggregateId: 5n,
        payload: expect.objectContaining({
          cohort_session_id: "5",
          cohort_id: "1",
          calendar_sequence: 1,
        }),
      }),
    );
    expect(() =>
      sessionRescheduledEmitSchema.parse(
        (outbox.emit as jest.Mock).mock.calls[0][1],
      ),
    ).not.toThrow();
  });

  it("session không tồn tại -> NOT_FOUND", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findSessionById: jest.fn().mockResolvedValue(null),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    await expect(
      service.rescheduleSession(
        999n,
        42n,
        { newSessionDate: NEW_DATE, reason: "x" },
        AUDIT_CTX,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" } as Partial<HncaException>);
  });

  it("session đã completed -> SESSION_ALREADY_COMPLETED, không đụng CAS/insert/outbox", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findSessionById: jest
        .fn()
        .mockResolvedValue({ ...SCHEDULED_SESSION, status: "completed" }),
    });
    const outbox = makeOutbox();
    const service = new CohortsService(prisma, repo, outbox, makeAudit());

    await expect(
      service.rescheduleSession(
        5n,
        42n,
        { newSessionDate: NEW_DATE, reason: "x" },
        AUDIT_CTX,
      ),
    ).rejects.toMatchObject({
      code: "SESSION_ALREADY_COMPLETED",
    } as Partial<HncaException>);
    expect(repo.rescheduleSessionCas).not.toHaveBeenCalled();
    expect(repo.createScheduleChange).not.toHaveBeenCalled();
    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("CAS UPDATE affected 0 (race) -> SESSION_ALREADY_COMPLETED, không insert/outbox", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findSessionById: jest.fn().mockResolvedValue(SCHEDULED_SESSION),
      rescheduleSessionCas: jest.fn().mockResolvedValue(0),
    });
    const outbox = makeOutbox();
    const service = new CohortsService(prisma, repo, outbox, makeAudit());

    await expect(
      service.rescheduleSession(
        5n,
        42n,
        { newSessionDate: NEW_DATE, reason: "x" },
        AUDIT_CTX,
      ),
    ).rejects.toMatchObject({
      code: "SESSION_ALREADY_COMPLETED",
    } as Partial<HncaException>);
    expect(repo.createScheduleChange).not.toHaveBeenCalled();
    expect(outbox.emit).not.toHaveBeenCalled();
  });
});

/**
 * Phase 3 lô 3b — audit trail (`docs/spec/08. SPEC-security.md` §7.3/§7.4,
 * `.ai/PLAN-audit-trail-phase3.md` §3). Cùng pattern
 * `curriculum.service.spec.ts` (SEC-AUDIT-01, lô 3a).
 */
describe("CohortsService audit trail (SEC-AUDIT-01)", () => {
  it("openEnrollment -> đúng 1 row audit, action/resource_type khớp hằng số, updated_at = giá trị CAS trả ngược", async () => {
    const { prisma, tx } = makePrisma();
    const audit = makeAudit();
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest
        .fn()
        .mockResolvedValue(DRAFT_COHORT),
      openEnrollmentCas: jest
        .fn()
        .mockResolvedValue({ count: 1, updatedAt: ENROLLMENT_OPENED_AT }),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    await service.openEnrollment(1n, AUDIT_CTX, "cid-1");

    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 42n,
      kenh: "web",
      action: "web.cohort.open_enrollment",
      resourceType: "cohort",
      resourceId: 1n,
      beforeState: {
        status: "draft",
        updated_at: DRAFT_COHORT.updatedAt.toISOString(),
      },
      afterState: {
        status: "enrollment_open",
        updated_at: ENROLLMENT_OPENED_AT.toISOString(),
      },
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (jest)",
    });
  });

  it("openEnrollment command fail (state đã đổi) -> 0 row audit", async () => {
    const { prisma } = makePrisma();
    const audit = makeAudit();
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest
        .fn()
        .mockResolvedValue({ ...DRAFT_COHORT, status: "enrollment_open" }),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    await expect(
      service.openEnrollment(1n, AUDIT_CTX),
    ).rejects.toMatchObject({ code: "INVALID_STATE_TRANSITION" });
    expect(audit.write).not.toHaveBeenCalled();
  });

  it("rescheduleSession -> đúng 1 row audit, before/after dùng calendar_sequence đọc lại sau CAS (không stale)", async () => {
    const { prisma, tx } = makePrisma();
    const audit = makeAudit();
    const NEW_DATE = new Date("2026-09-08T02:00:00Z");
    const freshSession: CohortSessionRecord = {
      ...SCHEDULED_SESSION,
      sessionDate: NEW_DATE,
      calendarSequence: 1,
    };
    const repo = makeRepo({
      findSessionById: jest
        .fn()
        .mockResolvedValueOnce(SCHEDULED_SESSION)
        .mockResolvedValueOnce(freshSession),
      rescheduleSessionCas: jest.fn().mockResolvedValue(1),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    await service.rescheduleSession(
      5n,
      42n,
      { newSessionDate: NEW_DATE, reason: "Trùng lịch giảng viên" },
      AUDIT_CTX,
      "cid-2",
    );

    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 42n,
      kenh: "web",
      action: "web.cohort_session.reschedule",
      resourceType: "cohort_session",
      resourceId: 5n,
      beforeState: {
        session_date: SCHEDULED_SESSION.sessionDate.toISOString(),
        calendar_sequence: 0,
        cohort_start_date: "2026-09-01",
        cohort_end_date: "2026-09-30",
      },
      afterState: {
        session_date: NEW_DATE.toISOString(),
        calendar_sequence: 1,
        released_at_cleared: false,
        cohort_start_date: "2026-09-01",
        cohort_end_date: "2026-09-30",
      },
      reason: "Trùng lịch giảng viên",
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (jest)",
    });
  });

  it("audit write throw -> command rollback, outbox KHÔNG emit (không nuốt lỗi, ZT-8)", async () => {
    const { prisma } = makePrisma();
    const outbox = makeOutbox();
    const audit = {
      write: jest.fn().mockRejectedValue(new Error("audit_logs write failed")),
    } as unknown as AuditWriterService;
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest
        .fn()
        .mockResolvedValue(DRAFT_COHORT),
      openEnrollmentCas: jest
        .fn()
        .mockResolvedValue({ count: 1, updatedAt: ENROLLMENT_OPENED_AT }),
    });
    const service = new CohortsService(prisma, repo, outbox, audit);

    await expect(
      service.openEnrollment(1n, AUDIT_CTX),
    ).rejects.toThrow("audit_logs write failed");
    expect(outbox.emit).not.toHaveBeenCalled();
  });
});

/**
 * `POST /v1/cohorts/:id/telegram-contexts` (v2.6, Việc 4) —
 * `.ai/PLAN-telegram-contexts-write-path.md §2`. Không outbox emit (§2.3:
 * cấu hình nội bộ admin, không consumer nào cần phản ứng) — chỉ audit +
 * repository write, cùng transaction.
 */
const PROVISION_INPUT_BASE = {
  telegramChatId: -1001234567890n,
  messageThreadId: 0n,
  title: "K01 — Nhóm chính",
  replaceExisting: false,
};

describe("CohortsService.provisionCohortGroupContext", () => {
  it("happy path -> ghi context, update cohorts.telegram_group_id, audit đúng action", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo();
    const audit = makeAudit();
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    const result = await service.provisionCohortGroupContext(
      1n,
      PROVISION_INPUT_BASE,
      AUDIT_CTX,
      "cid-tg-1",
    );

    expect(result).toMatchObject({
      cohort_id: "1",
      context_type: "cohort_group",
      telegram_chat_id: "-1001234567890",
      message_thread_id: "0",
      title: "K01 — Nhóm chính",
    });
    expect(repo.upsertTelegramContext).toHaveBeenCalledWith(
      {
        telegramChatId: PROVISION_INPUT_BASE.telegramChatId,
        messageThreadId: PROVISION_INPUT_BASE.messageThreadId,
        contextType: "cohort_group",
        cohortId: 1n,
        title: "K01 — Nhóm chính",
      },
      { tx },
    );
    expect(repo.updateCohortTelegramGroupId).toHaveBeenCalledWith(
      1n,
      PROVISION_INPUT_BASE.telegramChatId,
      { tx },
    );
    expect(repo.deactivateTelegramContext).not.toHaveBeenCalled();
    expect(audit.write).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorId: 42n,
        action: "web.cohort.provision_telegram_group_context",
        resourceType: "cohort",
        resourceId: 1n,
      }),
    );
  });

  it("cohort không tồn tại -> COHORT_NOT_FOUND, không đụng repo write", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortIdIfExists: jest.fn().mockResolvedValue(null),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    await expect(
      service.provisionCohortGroupContext(999n, PROVISION_INPUT_BASE, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "COHORT_NOT_FOUND",
    } as Partial<HncaException>);
    expect(repo.upsertTelegramContext).not.toHaveBeenCalled();
  });

  it("message_thread_id != 0 -> INVALID_MESSAGE_THREAD_ID, kiểm tra TRƯỚC khi mở transaction", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo();
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    await expect(
      service.provisionCohortGroupContext(
        1n,
        { ...PROVISION_INPUT_BASE, messageThreadId: 7n },
        AUDIT_CTX,
      ),
    ).rejects.toMatchObject({
      code: "INVALID_MESSAGE_THREAD_ID",
    } as Partial<HncaException>);
    expect(repo.findCohortIdIfExists).not.toHaveBeenCalled();
  });

  it("(chat_id, thread_id) đã bị context KHÁC chiếm -> TELEGRAM_CHAT_ALREADY_BOUND", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findTelegramContextByChatThread: jest.fn().mockResolvedValue({
        id: 77n,
        cohortId: 2n, // cohort khác
        contextType: "cohort_group",
        isActive: true,
      }),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    await expect(
      service.provisionCohortGroupContext(1n, PROVISION_INPUT_BASE, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "TELEGRAM_CHAT_ALREADY_BOUND",
    } as Partial<HncaException>);
    expect(repo.upsertTelegramContext).not.toHaveBeenCalled();
  });

  it("cohort đã có active cohort_group context ở key KHÁC, thiếu replace_existing -> CONTEXT_ALREADY_PROVISIONED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findActiveTelegramContextForCohort: jest.fn().mockResolvedValue({
        id: 55n,
        telegramChatId: -999n,
        messageThreadId: 0n,
      }),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    await expect(
      service.provisionCohortGroupContext(1n, PROVISION_INPUT_BASE, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "CONTEXT_ALREADY_PROVISIONED",
    } as Partial<HncaException>);
    expect(repo.deactivateTelegramContext).not.toHaveBeenCalled();
    expect(repo.upsertTelegramContext).not.toHaveBeenCalled();
  });

  it("replace_existing:true -> deactivate context cũ rồi upsert context mới, audit có beforeState (bug thật review_diff Việc 4)", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findActiveTelegramContextForCohort: jest.fn().mockResolvedValue({
        id: 55n,
        telegramChatId: -999n,
        messageThreadId: 0n,
      }),
    });
    const audit = makeAudit();
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    await service.provisionCohortGroupContext(
      1n,
      { ...PROVISION_INPUT_BASE, replaceExisting: true },
      AUDIT_CTX,
    );

    expect(repo.deactivateTelegramContext).toHaveBeenCalledWith(55n, { tx });
    expect(repo.upsertTelegramContext).toHaveBeenCalledWith(
      expect.objectContaining({
        telegramChatId: PROVISION_INPUT_BASE.telegramChatId,
        contextType: "cohort_group",
      }),
      { tx },
    );
    expect(audit.write).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        beforeState: { telegram_chat_id: "-999", message_thread_id: "0" },
      }),
    );
  });

  it("key mới TRÙNG key context active hiện có -> idempotent, KHÔNG gọi deactivate (tránh vi phạm UNIQUE không-partial)", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findActiveTelegramContextForCohort: jest.fn().mockResolvedValue({
        id: 55n,
        telegramChatId: PROVISION_INPUT_BASE.telegramChatId,
        messageThreadId: PROVISION_INPUT_BASE.messageThreadId,
      }),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    await service.provisionCohortGroupContext(1n, PROVISION_INPUT_BASE, AUDIT_CTX);

    expect(repo.deactivateTelegramContext).not.toHaveBeenCalled();
    expect(repo.upsertTelegramContext).toHaveBeenCalledWith(
      expect.objectContaining({
        telegramChatId: PROVISION_INPUT_BASE.telegramChatId,
        messageThreadId: PROVISION_INPUT_BASE.messageThreadId,
      }),
      { tx },
    );
  });
});

describe("CohortsService.provisionStaffOperationsContext", () => {
  it("happy path -> ghi context, KHÔNG update cohorts.telegram_group_id, audit đúng action", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo();
    const audit = makeAudit();
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    const result = await service.provisionStaffOperationsContext(
      1n,
      { ...PROVISION_INPUT_BASE, messageThreadId: 12n },
      AUDIT_CTX,
      "cid-tg-2",
    );

    expect(result).toMatchObject({
      cohort_id: "1",
      context_type: "staff_operations",
      message_thread_id: "12",
    });
    expect(repo.upsertTelegramContext).toHaveBeenCalledWith(
      expect.objectContaining({ contextType: "staff_operations", cohortId: 1n }),
      { tx },
    );
    expect(repo.updateCohortTelegramGroupId).not.toHaveBeenCalled();
    expect(audit.write).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "web.cohort.provision_staff_operations_context",
        resourceType: "cohort",
        resourceId: 1n,
      }),
    );
  });

  it("chấp nhận message_thread_id != 0 (forum topic riêng cho staff_operations)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo();
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    await expect(
      service.provisionStaffOperationsContext(
        1n,
        { ...PROVISION_INPUT_BASE, messageThreadId: 99n },
        AUDIT_CTX,
      ),
    ).resolves.toMatchObject({ message_thread_id: "99" });
  });

  it("cohort không tồn tại -> COHORT_NOT_FOUND", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortIdIfExists: jest.fn().mockResolvedValue(null),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    await expect(
      service.provisionStaffOperationsContext(999n, PROVISION_INPUT_BASE, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "COHORT_NOT_FOUND",
    } as Partial<HncaException>);
  });

  it("(chat_id, thread_id) đã bị context KHÁC chiếm -> TELEGRAM_CHAT_ALREADY_BOUND", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findTelegramContextByChatThread: jest.fn().mockResolvedValue({
        id: 88n,
        cohortId: 1n,
        contextType: "cohort_group", // context_type KHÁC dù cùng cohort
        isActive: true,
      }),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    await expect(
      service.provisionStaffOperationsContext(1n, PROVISION_INPUT_BASE, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "TELEGRAM_CHAT_ALREADY_BOUND",
    } as Partial<HncaException>);
  });

  it("đã có active staff_operations context ở key khác, thiếu replace_existing -> CONTEXT_ALREADY_PROVISIONED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findActiveTelegramContextForCohort: jest.fn().mockResolvedValue({
        id: 66n,
        telegramChatId: -888n,
        messageThreadId: 3n,
      }),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    await expect(
      service.provisionStaffOperationsContext(1n, PROVISION_INPUT_BASE, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "CONTEXT_ALREADY_PROVISIONED",
    } as Partial<HncaException>);
  });

  it("replace_existing:true -> deactivate context cũ rồi upsert context mới, audit có beforeState (bug thật review_diff Việc 4)", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findActiveTelegramContextForCohort: jest.fn().mockResolvedValue({
        id: 66n,
        telegramChatId: -888n,
        messageThreadId: 3n,
      }),
    });
    const audit = makeAudit();
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    await service.provisionStaffOperationsContext(
      1n,
      { ...PROVISION_INPUT_BASE, replaceExisting: true },
      AUDIT_CTX,
    );

    expect(repo.deactivateTelegramContext).toHaveBeenCalledWith(66n, { tx });
    expect(repo.upsertTelegramContext).toHaveBeenCalledWith(
      expect.objectContaining({ contextType: "staff_operations" }),
      { tx },
    );
    expect(audit.write).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        beforeState: { telegram_chat_id: "-888", message_thread_id: "3" },
      }),
    );
  });

  it("audit write throw -> command rollback (ZT-8), repo write vẫn đã gọi trong cùng tx nhưng transaction rollback toàn bộ", async () => {
    const { prisma } = makePrisma();
    const audit = {
      write: jest.fn().mockRejectedValue(new Error("audit_logs write failed")),
    } as unknown as AuditWriterService;
    const repo = makeRepo();
    const service = new CohortsService(prisma, repo, makeOutbox(), audit);

    await expect(
      service.provisionStaffOperationsContext(1n, PROVISION_INPUT_BASE, AUDIT_CTX),
    ).rejects.toThrow("audit_logs write failed");
  });
});

// ---------------------------------------------------------------------------
// 7 lệnh khai sinh dữ liệu — lát B (lệnh 5-6), SPEC-web §8 v4.11 + §8a.
// ---------------------------------------------------------------------------

/** P2002 = unique constraint violation — cùng helper `curriculum.service.spec.ts`. */
function makeP2002Error(): Prisma.PrismaClientKnownRequestError {
  const err = Object.create(
    Prisma.PrismaClientKnownRequestError.prototype,
  ) as Prisma.PrismaClientKnownRequestError;
  return Object.assign(err, {
    name: "PrismaClientKnownRequestError",
    message: "Unique constraint failed",
    code: "P2002",
    clientVersion: "6.19.3",
  });
}

const COHORT_ROW = {
  id: 7n,
  courseId: 10n,
  curriculumVersionId: 1n,
  code: "K01-HN",
  title: "Lớp K01 Hà Nội",
  capacity: 30,
  startDate: new Date("2026-03-01T00:00:00.000Z"),
  endDate: new Date("2026-05-01T00:00:00.000Z"),
  timezone: "Asia/Ho_Chi_Minh",
  status: "draft" as const,
  createdAt: new Date("2026-09-05T00:00:00Z"),
  updatedAt: new Date("2026-09-05T00:00:00Z"),
};

const COHORT_BODY = {
  courseId: "10",
  curriculumVersionId: "1",
  code: "K01-HN",
  title: "Lớp K01 Hà Nội",
  capacity: 30,
  startDate: "2026-03-01",
  endDate: "2026-05-01",
  timezone: "Asia/Ho_Chi_Minh",
};

function makeCohortService(repo: CohortsRepository): CohortsService {
  const { prisma } = makePrisma();
  return new CohortsService(prisma, repo, makeOutbox(), makeAudit());
}

describe("CohortsService.createCohort (lệnh 5)", () => {
  it("LUÔN trả draft và không truyền status xuống repository (§8a mục 1)", async () => {
    const repo = makeRepo({
      lockVersionForCohortBinding: jest
        .fn()
        .mockResolvedValue({ courseId: 10n, status: "published" }),
      createCohort: jest.fn().mockResolvedValue(COHORT_ROW),
    });
    const data = await makeCohortService(repo).createCohort(COHORT_BODY);

    expect(data.status).toBe("draft");
    const arg = (repo.createCohort as jest.Mock).mock.calls[0][0];
    expect(arg).not.toHaveProperty("status");
  });

  // Cột là DATE — trả ISO đầy đủ là bịa ra một thời điểm DB không lưu, và
  // client ở múi giờ âm sẽ hiển thị lùi một ngày.
  it("startDate/endDate trả về dạng YYYY-MM-DD, không phải ISO có giờ", async () => {
    const repo = makeRepo({
      lockVersionForCohortBinding: jest
        .fn()
        .mockResolvedValue({ courseId: 10n, status: "published" }),
      createCohort: jest.fn().mockResolvedValue(COHORT_ROW),
    });
    const data = await makeCohortService(repo).createCohort(COHORT_BODY);

    expect(data.startDate).toBe("2026-03-01");
    expect(data.endDate).toBe("2026-05-01");
  });

  it("neo ngày vào UTC midnight — không lệch một ngày theo múi giờ máy chủ", async () => {
    const repo = makeRepo({
      lockVersionForCohortBinding: jest
        .fn()
        .mockResolvedValue({ courseId: 10n, status: "published" }),
      createCohort: jest.fn().mockResolvedValue(COHORT_ROW),
    });
    await makeCohortService(repo).createCohort(COHORT_BODY);

    const arg = (repo.createCohort as jest.Mock).mock.calls[0][0];
    expect(arg.startDate.toISOString()).toBe("2026-03-01T00:00:00.000Z");
  });

  it("version thuộc course KHÁC -> 400 CURRICULUM_COURSE_MISMATCH (INV-011), KHÔNG ghi", async () => {
    const repo = makeRepo({
      // Không FK nào ép được ràng buộc này — bỏ qua là lớp chạy trên giáo
      // trình của một khoá khác mà không gì báo.
      lockVersionForCohortBinding: jest
        .fn()
        .mockResolvedValue({ courseId: 999n, status: "published" }),
    });
    await expect(
      makeCohortService(repo).createCohort(COHORT_BODY),
    ).rejects.toMatchObject({
      code: "CURRICULUM_COURSE_MISMATCH",
      status: 400,
    } as Partial<HncaException>);
    expect(repo.createCohort).not.toHaveBeenCalled();
  });

  // §8 chỉ freeze 3 mã cho lệnh 5 — thêm nhánh `404 NOT_FOUND` là tự mở rộng
  // error contract (review độc lập bắt). Version không có thật thì đúng nghĩa
  // "không thuộc course này", nên đi chung nhánh, không phải cho tiện.
  it("version không tồn tại -> 400 CURRICULUM_COURSE_MISMATCH (không tự thêm 404)", async () => {
    const repo = makeRepo({
      lockVersionForCohortBinding: jest.fn().mockResolvedValue(null),
    });
    await expect(
      makeCohortService(repo).createCohort(COHORT_BODY),
    ).rejects.toMatchObject({
      code: "CURRICULUM_COURSE_MISMATCH",
      status: 400,
    } as Partial<HncaException>);
    expect(repo.createCohort).not.toHaveBeenCalled();
  });

  /**
   * INV-001 vế hai, nguyên văn §4: version `archived` "chỉ bị cấm gán cho
   * Cohort MỚI". Đây là chỗ tạo Cohort mới ⇒ chỗ duy nhất ép được vế đó;
   * `:id/open-enrollment` thì đã quá muộn vì cohort gắn version từ trước.
   * Review độc lập bắt lỗ này ở bản đầu của lát B.
   */
  it("version `archived` -> TỪ CHỐI (INV-001 vế hai), KHÔNG ghi", async () => {
    const repo = makeRepo({
      lockVersionForCohortBinding: jest
        .fn()
        .mockResolvedValue({ courseId: 10n, status: "archived" }),
    });
    await expect(
      makeCohortService(repo).createCohort(COHORT_BODY),
    ).rejects.toMatchObject({
      code: "ARCHIVED_CURRICULUM",
      status: 400,
    } as Partial<HncaException>);
    expect(repo.createCohort).not.toHaveBeenCalled();
  });

  /**
   * `draft` thì KHÔNG chặn: cohort sinh ra cũng `draft`, publish giáo trình
   * trước khi mở tuyển sinh là luồng bình thường. Chặn `draft` ở đây sẽ khoá
   * chết chính luồng khai sinh mà 7 lệnh này sinh ra để phục vụ.
   */
  it("version `draft` VẪN gắn được — INV-001 vế một chỉ ràng buộc lúc mở tuyển sinh", async () => {
    const repo = makeRepo({
      lockVersionForCohortBinding: jest
        .fn()
        .mockResolvedValue({ courseId: 10n, status: "draft" }),
      createCohort: jest.fn().mockResolvedValue(COHORT_ROW),
    });
    await expect(
      makeCohortService(repo).createCohort(COHORT_BODY),
    ).resolves.toBeDefined();
  });

  it("endDate < startDate -> 400 INVALID_DATE_RANGE", async () => {
    const repo = makeRepo({
      lockVersionForCohortBinding: jest
        .fn()
        .mockResolvedValue({ courseId: 10n, status: "published" }),
    });
    await expect(
      makeCohortService(repo).createCohort({
        ...COHORT_BODY,
        startDate: "2026-05-01",
        endDate: "2026-04-30",
      }),
    ).rejects.toMatchObject({
      code: "INVALID_DATE_RANGE",
      status: 400,
    } as Partial<HncaException>);
    expect(repo.createCohort).not.toHaveBeenCalled();
  });

  // Biên: DDL là `end_date >= start_date`, KHÔNG phải `>`. Lớp một buổi hợp lệ.
  it("endDate == startDate là HỢP LỆ", async () => {
    const repo = makeRepo({
      lockVersionForCohortBinding: jest
        .fn()
        .mockResolvedValue({ courseId: 10n, status: "published" }),
      createCohort: jest.fn().mockResolvedValue(COHORT_ROW),
    });
    await expect(
      makeCohortService(repo).createCohort({
        ...COHORT_BODY,
        startDate: "2026-05-01",
        endDate: "2026-05-01",
      }),
    ).resolves.toBeDefined();
  });

  it("endDate null -> bỏ qua kiểm khoảng ngày, ghi null xuống DB", async () => {
    const repo = makeRepo({
      lockVersionForCohortBinding: jest
        .fn()
        .mockResolvedValue({ courseId: 10n, status: "published" }),
      createCohort: jest
        .fn()
        .mockResolvedValue({ ...COHORT_ROW, endDate: null }),
    });
    const data = await makeCohortService(repo).createCohort({
      ...COHORT_BODY,
      endDate: null,
    });

    expect(data.endDate).toBeNull();
    expect((repo.createCohort as jest.Mock).mock.calls[0][0].endDate).toBeNull();
  });

  /**
   * Review độc lập vòng 2 của lát B bắt: sau khi thêm kiểm `archived`, lệnh 5
   * trở thành check-rồi-ghi trên trạng thái BIẾN ĐỘNG — "chỉ một câu ghi" hết
   * là lý do để bỏ khoá. Test cơ chế, y như đã làm cho lệnh 3/4 ở lát A.
   */
  it("khoá row version, CÙNG tx với INSERT, và TRƯỚC INSERT", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      lockVersionForCohortBinding: jest
        .fn()
        .mockResolvedValue({ courseId: 10n, status: "published" }),
      createCohort: jest.fn().mockResolvedValue(COHORT_ROW),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    await service.createCohort(COHORT_BODY);

    const lock = repo.lockVersionForCohortBinding as jest.Mock;
    const insert = repo.createCohort as jest.Mock;
    expect(lock).toHaveBeenCalledWith(1n, { tx });
    expect(insert.mock.calls[0][1]).toEqual({ tx });
    expect(lock.mock.invocationCallOrder[0]).toBeLessThan(
      insert.mock.invocationCallOrder[0],
    );
  });

  it("code trùng (P2002) -> 409 COHORT_CODE_TAKEN", async () => {
    const repo = makeRepo({
      lockVersionForCohortBinding: jest
        .fn()
        .mockResolvedValue({ courseId: 10n, status: "published" }),
      createCohort: jest.fn().mockRejectedValue(makeP2002Error()),
    });
    await expect(
      makeCohortService(repo).createCohort(COHORT_BODY),
    ).rejects.toMatchObject({
      code: "COHORT_CODE_TAKEN",
      status: 409,
    } as Partial<HncaException>);
  });
});

describe("CohortsService.createSessions (lệnh 6)", () => {
  const COHORT: CohortWithCurriculumStatusRecord = {
    id: 7n,
    code: "K01-HN",
    status: "draft",
    courseId: 10n,
    curriculumVersionId: 1n,
    curriculumVersionStatus: "published",
    zaloGroupInviteUrl: "https://zalo.me/g/abc",
    updatedAt: new Date("2026-09-05T00:00:00Z"),
  };

  function sessionRow(
    lessonId: bigint,
    id: bigint,
    overrides: Partial<{
      meetingProvider: string | null;
      meetingUrl: string | null;
      assignmentDeadline: Date | null;
    }> = {},
  ) {
    return {
      id,
      cohortId: 7n,
      lessonId,
      sessionDate: new Date("2026-03-02T12:00:00.000Z"),
      durationMinutes: 120,
      meetingProvider: null,
      meetingUrl: null,
      assignmentDeadline: null,
      ...overrides,
      calendarEventUid: `cohort-7-lesson-${lessonId}@hungnghiepcungai.com`,
      calendarSequence: 0,
      releasePolicy: "scheduled",
      status: "scheduled" as const,
      createdAt: new Date("2026-09-05T00:00:00Z"),
    };
  }

  const TWO_SESSIONS = [
      {
        lessonId: "100",
        sessionDate: "2026-03-02T12:00:00.000Z",
        durationMinutes: 120,
      },
    {
      lessonId: "101",
      sessionDate: "2026-03-09T12:00:00.000Z",
      durationMinutes: 120,
    },
  ];

  /**
   * v4.12 — 5 field mới của lệnh 6 phải đi HẾT đường DTO → Service → Repository
   * với đúng giá trị. Trước bản này không assertion nào chạm nội dung chúng:
   * hardcode `meetingUrl: null` trong service, hoặc hoán vị
   * `meetingUrl`↔`meetingPasscode`, đều compile sạch và test vẫn xanh — chính
   * năng lực mà v4.12 sinh ra để có (ghi link vào lớp) sẽ hỏng câm.
   *
   * Giá trị chọn KHÁC NHAU từng field (không dùng cùng một chuỗi) để hoán vị
   * hai field bất kỳ là test đỏ, không phải xanh may mắn. `assignmentDeadline`
   * kiểm riêng là `Date`: service nhận chuỗi ISO từ DTO và phải tự chuyển —
   * để nguyên chuỗi thì Prisma ném lúc runtime chứ không đỏ lúc compile.
   */
  it("5 field meeting/deadline đi đúng giá trị từ DTO xuống Repository", async () => {
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest
        .fn()
        .mockResolvedValue(COHORT),
      findLessonIdsInVersion: jest.fn().mockResolvedValue([100n]),
      createSessions: jest.fn().mockResolvedValue([sessionRow(100n, 500n)]),
    });
    await makeCohortService(repo).createSessions(7n, 42n, [
      {
        lessonId: "100",
        sessionDate: "2026-03-02T12:00:00.000Z",
        durationMinutes: 120,
        meetingProvider: "google_meet",
        meetingId: "abc-defg-hij",
        meetingUrl: "https://meet.google.com/abc-defg-hij",
        meetingPasscode: "pass-9182",
        assignmentDeadline: "2026-03-09T16:59:59.000Z",
      },
    ]);

    const [inputs] = (repo.createSessions as jest.Mock).mock.calls[0];
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({
      meetingProvider: "google_meet",
      meetingId: "abc-defg-hij",
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      meetingPasscode: "pass-9182",
    });
    expect(inputs[0].assignmentDeadline).toBeInstanceOf(Date);
    expect(inputs[0].assignmentDeadline.toISOString()).toBe(
      "2026-03-09T16:59:59.000Z",
    );
  });

  /**
   * Không truyền 5 field đó ⇒ phải là `null` tường minh, KHÔNG phải `undefined`.
   * Với `createManyAndReturn` hai thứ cho cùng kết quả, nhưng `null` mới khớp
   * kiểu `CreateCohortSessionInput` và mới nói đúng ý "không truyền = NULL".
   */
  it("không truyền field tuỳ chọn -> null tường minh, không undefined", async () => {
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest
        .fn()
        .mockResolvedValue(COHORT),
      findLessonIdsInVersion: jest.fn().mockResolvedValue([100n]),
      createSessions: jest.fn().mockResolvedValue([sessionRow(100n, 500n)]),
    });
    await makeCohortService(repo).createSessions(7n, 42n, [
      {
        lessonId: "100",
        sessionDate: "2026-03-02T12:00:00.000Z",
        durationMinutes: 120,
      },
    ]);

    const [inputs] = (repo.createSessions as jest.Mock).mock.calls[0];
    expect(inputs[0]).toMatchObject({
      meetingProvider: null,
      meetingId: null,
      meetingUrl: null,
      meetingPasscode: null,
      assignmentDeadline: null,
    });
  });

  /**
   * ĐƯỜNG ĐỌC của lệnh 6 — `toCreatedSessionDto`. Bổ sung 2026-09-06 sau review
   * độc lập vòng 9: trước đó chỉ đường GHI (DTO → repository) có assertion giá
   * trị, còn mapping response thì mọi fixture đều `null` và test chỉ
   * `toHaveLength(2)`. Hai mutation sống được: hoán vị
   * `meetingProvider`↔`meetingUrl` (cùng kiểu `string | null` nên compile
   * sạch) và hardcode `meetingUrl: null`.
   *
   * Ba giá trị cố ý KHÁC NHAU và khác kiểu hiển thị (`"zoom"` ngắn, URL dài,
   * `Date` → chuỗi ISO) để hoán vị bất kỳ cặp nào là đỏ. `assignmentDeadline`
   * còn chốt việc `Date` phải được `toISOString()`, không trả nguyên `Date`.
   */
  it("response lệnh 6 trả đúng giá trị meeting/deadline, deadline là chuỗi ISO", async () => {
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest.fn().mockResolvedValue(COHORT),
      findLessonIdsInVersion: jest.fn().mockResolvedValue([100n]),
      createSessions: jest.fn().mockResolvedValue([
        sessionRow(100n, 500n, {
          meetingProvider: "google_meet",
          meetingUrl: "https://meet.google.com/abc-defg-hij",
          assignmentDeadline: new Date("2026-03-09T16:59:59.000Z"),
        }),
      ]),
    });

    const res = await makeCohortService(repo).createSessions(7n, 42n, [
      {
        lessonId: "100",
        sessionDate: "2026-03-02T12:00:00.000Z",
        durationMinutes: 120,
      },
    ]);

    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({
      meetingProvider: "google_meet",
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      assignmentDeadline: "2026-03-09T16:59:59.000Z",
    });
    // `meetingPasscode`/`meetingId` CỐ Ý không có trong response (mật khẩu
    // phòng không dội lại cho chính người vừa gửi) — chốt luôn để ai đó thêm
    // vào sau này phải sửa test và đọc lý do.
    expect(res[0]).not.toHaveProperty("meetingPasscode");
    expect(res[0]).not.toHaveProperty("meetingId");
  });

  /** Không có link vào lớp ⇒ response trả `null`, không phải `undefined`. */
  it("response trả null (không undefined) khi buổi chưa có link vào lớp", async () => {
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest.fn().mockResolvedValue(COHORT),
      findLessonIdsInVersion: jest.fn().mockResolvedValue([100n]),
      createSessions: jest.fn().mockResolvedValue([sessionRow(100n, 500n)]),
    });

    const res = await makeCohortService(repo).createSessions(7n, 42n, [
      {
        lessonId: "100",
        sessionDate: "2026-03-02T12:00:00.000Z",
        durationMinutes: 120,
      },
    ]);

    expect(res[0].meetingProvider).toBeNull();
    expect(res[0].meetingUrl).toBeNull();
    expect(res[0].assignmentDeadline).toBeNull();
  });

  it("ghi CẢ MẢNG trong MỘT lời gọi, cùng một tx với lượt đọc kiểm tra", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest.fn().mockResolvedValue(COHORT),
      findLessonIdsInVersion: jest.fn().mockResolvedValue([100n, 101n]),
      createSessions: jest
        .fn()
        .mockResolvedValue([sessionRow(100n, 500n), sessionRow(101n, 501n)]),
    });
    const service = new CohortsService(prisma, repo, makeOutbox(), makeAudit());

    const data = await service.createSessions(7n, 42n, TWO_SESSIONS);

    expect(data).toHaveLength(2);
    // MỘT lời gọi ghi cho cả mảng — gọi nhiều lần là mở đường cho ghi nửa vời.
    expect(repo.createSessions).toHaveBeenCalledTimes(1);
    const [inputs, ctx] = (repo.createSessions as jest.Mock).mock.calls[0];
    expect(inputs).toHaveLength(2);
    expect(ctx).toEqual({ tx });
    expect(
      (repo.findLessonIdsInVersion as jest.Mock).mock.calls[0][2],
    ).toEqual({ tx });
  });

  // §19.6b cấm N+1: kiểm INV-002 phải là MỘT query cho cả mảng, không phải
  // một query mỗi buổi.
  it("kiểm INV-002 bằng MỘT query cho cả mảng, không lặp theo từng buổi", async () => {
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest.fn().mockResolvedValue(COHORT),
      findLessonIdsInVersion: jest.fn().mockResolvedValue([100n, 101n]),
      createSessions: jest
        .fn()
        .mockResolvedValue([sessionRow(100n, 500n), sessionRow(101n, 501n)]),
    });
    await makeCohortService(repo).createSessions(7n, 42n, TWO_SESSIONS);

    expect(repo.findLessonIdsInVersion).toHaveBeenCalledTimes(1);
    expect((repo.findLessonIdsInVersion as jest.Mock).mock.calls[0][1]).toEqual([
      100n,
      101n,
    ]);
  });

  it("cohort không tồn tại -> 404 COHORT_NOT_FOUND, KHÔNG ghi gì", async () => {
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest.fn().mockResolvedValue(null),
    });
    await expect(
      makeCohortService(repo).createSessions(7n, 42n, TWO_SESSIONS),
    ).rejects.toMatchObject({
      code: "COHORT_NOT_FOUND",
      status: 404,
    } as Partial<HncaException>);
    expect(repo.createSessions).not.toHaveBeenCalled();
  });

  it("lesson thuộc version KHÁC -> 400 LESSON_NOT_IN_CURRICULUM, KHÔNG ghi buổi nào", async () => {
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest.fn().mockResolvedValue(COHORT),
      // 101 không nằm trong version của cohort.
      findLessonIdsInVersion: jest.fn().mockResolvedValue([100n]),
    });
    await expect(
      makeCohortService(repo).createSessions(7n, 42n, TWO_SESSIONS),
    ).rejects.toMatchObject({
      code: "LESSON_NOT_IN_CURRICULUM",
      status: 400,
    } as Partial<HncaException>);
    // Cả mảng bị từ chối — KHÔNG ghi buổi hợp lệ rồi bỏ buổi sai (đó chính là
    // "ghi nửa vời" mà §8 cấm).
    expect(repo.createSessions).not.toHaveBeenCalled();
  });

  it("cùng lessonId hai lần TRONG MỘT request -> 409 SESSION_ALREADY_EXISTS, chặn trước khi chạm DB", async () => {
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest.fn().mockResolvedValue(COHORT),
      findLessonIdsInVersion: jest.fn().mockResolvedValue([100n]),
    });
    await expect(
      makeCohortService(repo).createSessions(7n, 42n, [
          {
            lessonId: "100",
            sessionDate: "2026-03-02T12:00:00.000Z",
            durationMinutes: 120,
          },
          {
            lessonId: "100",
            sessionDate: "2026-03-09T12:00:00.000Z",
            durationMinutes: 120,
          },
        ]),
    ).rejects.toMatchObject({
      code: "SESSION_ALREADY_EXISTS",
      status: 409,
    } as Partial<HncaException>);
    // Chặn TRƯỚC cả lượt đọc kiểm INV-002 — không cần chạm DB mới biết.
    expect(repo.findLessonIdsInVersion).not.toHaveBeenCalled();
    expect(repo.createSessions).not.toHaveBeenCalled();
  });

  it("trùng với buổi ĐÃ CÓ trong DB (P2002) -> 409 SESSION_ALREADY_EXISTS", async () => {
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest.fn().mockResolvedValue(COHORT),
      findLessonIdsInVersion: jest.fn().mockResolvedValue([100n, 101n]),
      createSessions: jest.fn().mockRejectedValue(makeP2002Error()),
    });
    await expect(
      makeCohortService(repo).createSessions(7n, 42n, TWO_SESSIONS),
    ).rejects.toMatchObject({
      code: "SESSION_ALREADY_EXISTS",
      status: 409,
    } as Partial<HncaException>);
  });

  it.each([14, 601])(
    "durationMinutes %s ngoài [15, 600] -> 400 INVALID_DURATION, KHÔNG ghi",
    async (durationMinutes) => {
      const repo = makeRepo({
        findCohortWithCurriculumStatus: jest.fn().mockResolvedValue(COHORT),
      });
      await expect(
        makeCohortService(repo).createSessions(7n, 42n, [
            {
              lessonId: "100",
              sessionDate: "2026-03-02T12:00:00.000Z",
              durationMinutes,
            },
          ]),
      ).rejects.toMatchObject({
        code: "INVALID_DURATION",
        status: 400,
      } as Partial<HncaException>);
      expect(repo.createSessions).not.toHaveBeenCalled();
    },
  );

  // Biên: CHECK là `BETWEEN 15 AND 600` — hai đầu mút HỢP LỆ.
  it.each([15, 600])("durationMinutes %s (đầu mút) là hợp lệ", async (durationMinutes) => {
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest.fn().mockResolvedValue(COHORT),
      findLessonIdsInVersion: jest.fn().mockResolvedValue([100n]),
      createSessions: jest.fn().mockResolvedValue([sessionRow(100n, 500n)]),
    });
    await expect(
      makeCohortService(repo).createSessions(7n, 42n, [
          {
            lessonId: "100",
            sessionDate: "2026-03-02T12:00:00.000Z",
            durationMinutes,
          },
        ]),
    ).resolves.toHaveLength(1);
  });

  // UID phải TẤT ĐỊNH theo (cohort, lesson): `:id/reschedule` tăng
  // `calendar_sequence` trên CÙNG UID để client lịch hiểu là "đổi giờ", không
  // phải sự kiện mới. UID ngẫu nhiên vẫn xanh test khác nhưng phá ngữ nghĩa đó.
  it("calendar_event_uid tất định theo (cohortId, lessonId), dạng RFC 5545", async () => {
    const repo = makeRepo({
      findCohortWithCurriculumStatus: jest.fn().mockResolvedValue(COHORT),
      findLessonIdsInVersion: jest.fn().mockResolvedValue([100n, 101n]),
      createSessions: jest
        .fn()
        .mockResolvedValue([sessionRow(100n, 500n), sessionRow(101n, 501n)]),
    });
    await makeCohortService(repo).createSessions(7n, 42n, TWO_SESSIONS);

    const inputs = (repo.createSessions as jest.Mock).mock.calls[0][0];
    expect(inputs[0].calendarEventUid).toBe(
      "cohort-7-lesson-100@hungnghiepcungai.com",
    );
    expect(inputs[1].calendarEventUid).toBe(
      "cohort-7-lesson-101@hungnghiepcungai.com",
    );
  });
});

describe("CohortsService.returnToDraft", () => {
  const LOCKED = {
    id: 1n,
    code: "K01-NC-01",
    status: "enrollment_open" as const,
    updatedAt: new Date("2026-10-01T00:00:00Z"),
  };
  const DRAFTED_AT = new Date("2026-10-24T03:00:00.000Z");

  function setup(overrides: Partial<Record<keyof CohortsRepository, jest.Mock>> = {}) {
    const { prisma, tx } = makePrisma();
    const audit = makeAudit();
    const outbox = makeOutbox();
    const repo = makeRepo({
      lockCohortStatusForUpdate: jest.fn().mockResolvedValue(LOCKED),
      countLiveEnrollments: jest.fn().mockResolvedValue(0),
      returnToDraftCas: jest.fn().mockResolvedValue({ count: 1, updatedAt: DRAFTED_AT }),
      ...overrides,
    });
    return { service: new CohortsService(prisma, repo, outbox, audit), repo, audit, outbox, tx };
  }

  it("thành công: khoá dòng lớp trước khi đếm, ghi audit đúng một dòng, không phát outbox", async () => {
    const { service, repo, audit, outbox, tx } = setup();

    await expect(service.returnToDraft(1n, { reason: "Dời khai giảng" }, AUDIT_CTX)).resolves.toEqual({
      id: "1",
      code: "K01-NC-01",
      status: "draft",
      updatedAt: DRAFTED_AT.toISOString(),
    });

    const order = [
      (repo.lockCohortStatusForUpdate as jest.Mock).mock.invocationCallOrder[0],
      (repo.countLiveEnrollments as jest.Mock).mock.invocationCallOrder[0],
      (repo.returnToDraftCas as jest.Mock).mock.invocationCallOrder[0],
    ];
    expect(order).toEqual([...order].sort((a, b) => a! - b!));
    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 42n,
      kenh: "web",
      action: "web.cohort.return_to_draft",
      resourceType: "cohort",
      resourceId: 1n,
      beforeState: { status: "enrollment_open", updated_at: LOCKED.updatedAt.toISOString() },
      afterState: { status: "draft", updated_at: DRAFTED_AT.toISOString() },
      reason: "Dời khai giảng",
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (jest)",
    });
    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("lớp không tồn tại ⇒ COHORT_NOT_FOUND", async () => {
    const { service, audit } = setup({ lockCohortStatusForUpdate: jest.fn().mockResolvedValue(null) });
    await expect(service.returnToDraft(1n, { reason: "x" }, AUDIT_CTX)).rejects.toMatchObject({ code: "COHORT_NOT_FOUND" });
    expect(audit.write).not.toHaveBeenCalled();
  });

  it.each(["draft", "in_progress", "completed", "archived"] as const)(
    "lớp %s ⇒ INVALID_STATE_TRANSITION, không đếm, không ghi",
    async (status) => {
      const { service, repo, audit } = setup({
        lockCohortStatusForUpdate: jest.fn().mockResolvedValue({ ...LOCKED, status }),
      });
      await expect(service.returnToDraft(1n, { reason: "x" }, AUDIT_CTX)).rejects.toMatchObject({
        code: "INVALID_STATE_TRANSITION",
      });
      expect(repo.countLiveEnrollments).not.toHaveBeenCalled();
      expect(repo.returnToDraftCas).not.toHaveBeenCalled();
      expect(audit.write).not.toHaveBeenCalled();
    },
  );

  it("còn ghi danh còn hiệu lực ⇒ COHORT_HAS_ENROLLMENTS, không UPDATE, không audit", async () => {
    const { service, repo, audit } = setup({ countLiveEnrollments: jest.fn().mockResolvedValue(2) });
    await expect(service.returnToDraft(1n, { reason: "x" }, AUDIT_CTX)).rejects.toMatchObject({
      code: "COHORT_HAS_ENROLLMENTS",
    });
    expect(repo.returnToDraftCas).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it("CAS ghi 0 dòng ⇒ INVALID_STATE_TRANSITION, không audit", async () => {
    const { service, audit } = setup({ returnToDraftCas: jest.fn().mockResolvedValue({ count: 0, updatedAt: DRAFTED_AT }) });
    await expect(service.returnToDraft(1n, { reason: "x" }, AUDIT_CTX)).rejects.toMatchObject({
      code: "INVALID_STATE_TRANSITION",
    });
    expect(audit.write).not.toHaveBeenCalled();
  });
});

describe("CohortsService.rescheduleSession — đồng bộ ngày lớp và cờ đã mở", () => {
  const NEW_DATE = new Date("2026-12-04T12:30:00.000Z");

  function setup(overrides: Partial<Record<keyof CohortsRepository, jest.Mock>> = {}) {
    const { prisma, tx } = makePrisma();
    const audit = makeAudit();
    const repo = makeRepo({
      findSessionById: jest
        .fn()
        .mockResolvedValueOnce(SCHEDULED_SESSION)
        .mockResolvedValueOnce({ ...SCHEDULED_SESSION, sessionDate: NEW_DATE, calendarSequence: 1 }),
      rescheduleSessionCas: jest.fn().mockResolvedValue(1),
      ...overrides,
    });
    return { service: new CohortsService(prisma, repo, makeOutbox(), audit), repo, audit, tx };
  }

  it("khoá dòng lớp trước khi ghi giờ mới, rồi bỏ cờ đã mở với mốc lead của cron, rồi đồng bộ ngày lớp", async () => {
    const { service, repo } = setup();

    await service.rescheduleSession(5n, 42n, { newSessionDate: NEW_DATE, reason: "Dời khai giảng" }, AUDIT_CTX);

    const order = [
      (repo.lockCohortForReschedule as jest.Mock).mock.invocationCallOrder[0]!,
      (repo.rescheduleSessionCas as jest.Mock).mock.invocationCallOrder[0]!,
      (repo.clearReleasedAtIfBeyondLead as jest.Mock).mock.invocationCallOrder[0]!,
      (repo.syncCohortDatesFromSessions as jest.Mock).mock.invocationCallOrder[0]!,
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(repo.clearReleasedAtIfBeyondLead).toHaveBeenCalledWith(5n, SESSION_RELEASE_LEAD_MINUTES, expect.anything());
    expect(repo.syncCohortDatesFromSessions).toHaveBeenCalledWith(1n, expect.anything());
  });

  it("audit ghi ngày lớp mới và việc bỏ cờ đã mở", async () => {
    const { service, audit, tx } = setup({
      clearReleasedAtIfBeyondLead: jest.fn().mockResolvedValue(true),
      syncCohortDatesFromSessions: jest.fn().mockResolvedValue({ startDate: "2026-12-04", endDate: "2026-12-22" }),
    });

    await service.rescheduleSession(5n, 42n, { newSessionDate: NEW_DATE, reason: "Dời khai giảng" }, AUDIT_CTX);

    expect(audit.write).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        beforeState: expect.objectContaining({ cohort_start_date: "2026-09-01", cohort_end_date: "2026-09-30" }),
        afterState: expect.objectContaining({
          released_at_cleared: true,
          cohort_start_date: "2026-12-04",
          cohort_end_date: "2026-12-22",
        }),
      }),
    );
  });

  it("lớp không còn khi khoá ⇒ COHORT_NOT_FOUND, không ghi gì", async () => {
    const { service, repo, audit } = setup({ lockCohortForReschedule: jest.fn().mockResolvedValue(null) });
    await expect(
      service.rescheduleSession(5n, 42n, { newSessionDate: NEW_DATE, reason: "x" }, AUDIT_CTX),
    ).rejects.toMatchObject({ code: "COHORT_NOT_FOUND" });
    expect(repo.rescheduleSessionCas).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });
});
