import { HncaException } from "../../common/exceptions/hnca.exception";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import type { CohortsService } from "../cohorts/cohorts.service";
import type { EnrollmentService } from "../enrollment/enrollment.service";
import type { NotificationsService } from "../notifications/notifications.service";
import type { SubmissionsService } from "../submissions/submissions.service";
import type { ThuVienAccessService } from "../thu-vien/thu-vien-access.service";
import type { UsersService } from "../users/users.service";
import { encodeCursor } from "../../common/utils/cursor.util";
import { cohortSessionsQuerySchema } from "./dto/cohort-sessions.query";
import { myEnrollmentsQuerySchema } from "./dto/my-enrollments.query";
import { myAssignmentsQuerySchema } from "./dto/assignments.query";
import { createUploadIntentBodySchema } from "./dto/create-upload-intent.dto";
import { putAssignmentDraftBodySchema } from "./dto/assignment-draft.dto";
import { myNotificationsQuerySchema } from "./dto/notifications.query";
import {
  lessonVideoProgressBodySchema,
  lessonVideoProgressParamSchema,
} from "./dto/lesson-video-progress.dto";
import { MeController } from "./me.controller";

/**
 * R-01 `GET /v1/me` — `SPEC-web §8b.4 nhóm A`.
 *
 * Điều PHẢI chứng minh được, không phải "gọi không lỗi":
 *  - actor lấy từ SESSION, không phải từ tham số client (§8b.2 nguyên tắc 3);
 *  - `telegram_user_id` KHÔNG bao giờ rời khỏi API (SPEC cấm tường minh);
 *  - `telegram_linked` là boolean DẪN XUẤT, không phải cột trong bảng.
 */
function makeUsersService(profile: unknown, spy?: jest.Mock): UsersService {
  return {
    getMeProfile: spy ?? jest.fn().mockResolvedValue(profile),
    updateMyProfile: jest.fn().mockResolvedValue(profile),
    quyenHoiBeThong: jest.fn().mockResolvedValue("duoc_hoi"),
  } as unknown as UsersService;
}

/** Service giả cho `PATCH /v1/me` — tách riêng để `updateMyProfile` là spy CHÍNH của test, không phải `getMeProfile`. */
function makeUsersServiceForPatch(spy: jest.Mock): UsersService {
  return {
    getMeProfile: jest.fn(),
    updateMyProfile: spy,
    quyenHoiBeThong: jest.fn().mockResolvedValue("duoc_hoi"),
  } as unknown as UsersService;
}

function makeEnrollmentService(rows: unknown[] = [], spy?: jest.Mock): EnrollmentService {
  return {
    listMyEnrollments: spy ?? jest.fn().mockResolvedValue(rows),
  } as unknown as EnrollmentService;
}

function makeCohortsService(
  rows: unknown[] = [],
  spy?: jest.Mock,
  nextCursor: { sessionDate: Date; id: bigint } | null = null,
): CohortsService {
  return {
    listStudentSessions: spy ?? jest.fn().mockResolvedValue({ rows, nextCursor }),
  } as unknown as CohortsService;
}

/**
 * R-05/R-06 (B-WEB-T2) + `createUploadIntentForMyAssignment` (B-WEB-T3) — mọi method giả, mỗi
 * test tự override.
 */
function makeSubmissionsService(
  overrides: Partial<Record<keyof SubmissionsService, jest.Mock>> = {},
): SubmissionsService {
  return {
    getMyAssignments: jest.fn().mockResolvedValue([]),
    getMySubmissionHistory: jest.fn().mockResolvedValue([]),
    createUploadIntentForMyAssignment: jest.fn().mockResolvedValue({
      uploadId: "up-1",
      uploadUrl: "https://r2.test.local/put/up-1",
      expiresAt: new Date("2026-09-01T00:15:00.000Z"),
      maxSizeBytes: 26214400,
    }),
    // H1 (`.ai/DR-web-hoc-vien-v1.md` §9 D27) — mặc định "chưa có nháp", mỗi test tự override.
    getMyAssignmentDraft: jest.fn().mockResolvedValue(null),
    putMyAssignmentDraft: jest.fn().mockResolvedValue(null),
    ...overrides,
  } as unknown as SubmissionsService;
}

/**
 * R-08 + hai lệnh đánh dấu đã đọc (B-WEB-T4, DR-web-hoc-vien-v1 D7) — mọi method giả, mỗi test
 * tự override.
 */
function makeNotificationsService(
  overrides: Partial<Record<keyof NotificationsService, jest.Mock>> = {},
): NotificationsService {
  return {
    listMyNotifications: jest.fn().mockResolvedValue({ rows: [], nextCursor: null, unreadCount: 0 }),
    markNotificationRead: jest.fn().mockResolvedValue({ readAt: new Date("2026-09-11T00:00:00.000Z") }),
    markAllNotificationsRead: jest.fn().mockResolvedValue(0),
    ...overrides,
  } as unknown as NotificationsService;
}

function makeThuVienAccess(coQuyen = true): ThuVienAccessService {
  return { coQuyenDoc: jest.fn().mockResolvedValue(coQuyen) } as unknown as ThuVienAccessService;
}

/** Dựng controller với đủ 6 phụ thuộc — test nào không quan tâm cái nào thì để mặc định. */
function makeController(
  usersService: UsersService = makeUsersService(PROFILE),
  enrollmentService: EnrollmentService = makeEnrollmentService(),
  cohortsService: CohortsService = makeCohortsService(),
  submissionsService: SubmissionsService = makeSubmissionsService(),
  notificationsService: NotificationsService = makeNotificationsService(),
  thuVienAccess: ThuVienAccessService = makeThuVienAccess(),
): MeController {
  return new MeController(
    usersService,
    enrollmentService,
    cohortsService,
    submissionsService,
    notificationsService,
    thuVienAccess,
  );
}

const SESSION: ResolvedWebUser = {
  userId: "42",
  authUserId: "auth_1",
  email: "hocvien@example.com",
  roles: ["student"],
};

const PROFILE = {
  id: 42n,
  email: "hocvien@example.com",
  hoTen: "Nguyễn Hưng",
  avatarUrl: null,
  sdt: "0901234567",
  danhXung: null,
  gioiThieuNgan: null,
  roles: ["student"],
  telegramLinked: true,
  telegramUsername: "hungnv",
};

describe("MeController.getMe (R-01)", () => {
  it("trả đúng hình dạng SPEC: envelope success + khoá snake_case", async () => {
    const controller = makeController(makeUsersService(PROFILE));

    const res = await controller.getMe(SESSION);

    expect(res).toEqual({
      success: true,
      data: {
        id: 42,
        email: "hocvien@example.com",
        ho_ten: "Nguyễn Hưng",
        avatar_url: null,
        sdt: "0901234567",
        danh_xung: null,
        gioi_thieu_ngan: null,
        roles: ["student"],
        telegram_linked: true,
        telegram_username: "hungnv",
        duoc_hoi_be_thong: true,
        co_quyen_thu_vien: true,
      },
    });
  });

  it("gioi_thieu_ngan đi từ hồ sơ ra response", async () => {
    const res = await makeController(makeUsersService({ ...PROFILE, gioiThieuNgan: "Mentor mảng nội dung" })).getMe(SESSION);
    expect(res.data.gioi_thieu_ngan).toBe("Mentor mảng nội dung");
  });

  it.each([[true], [false]])("co_quyen_thu_vien lấy từ cổng quyền đọc Tài liệu (%s), xét đúng user của session", async (coQuyen) => {
    const access = makeThuVienAccess(coQuyen);
    const controller = makeController(undefined, undefined, undefined, undefined, undefined, access);
    const res = await controller.getMe(SESSION);
    expect(res.data.co_quyen_thu_vien).toBe(coQuyen);
    expect(access.coQuyenDoc).toHaveBeenCalledWith(SESSION);
  });

  it.each([["lop_tat"], ["het_khoa"]])("quyền hỏi %s ⇒ duoc_hoi_be_thong=false; xét đúng user của session", async (quyen) => {
    const users = makeUsersService(PROFILE);
    (users.quyenHoiBeThong as jest.Mock).mockResolvedValue(quyen);
    const res = await makeController(users).getMe(SESSION);
    expect(res.data.duoc_hoi_be_thong).toBe(false);
    expect(users.quyenHoiBeThong).toHaveBeenCalledWith(BigInt(SESSION.userId));
  });

  it("lấy user_id từ SESSION, không nhận từ client (§8b.2 nguyên tắc 3)", async () => {
    const spy = jest.fn().mockResolvedValue(PROFILE);
    const controller = makeController(makeUsersService(PROFILE, spy));

    await controller.getMe({ ...SESSION, userId: "42" });

    // Đúng một đối số, và là BigInt của chính actor trong session.
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(42n);
  });

  it("KHÔNG rò telegram_user_id ra response", async () => {
    const controller = makeController(
      makeUsersService({ ...PROFILE, telegramUserId: 99999n }),
    );

    const res = await controller.getMe(SESSION);

    const json = JSON.stringify(res, (_k, v) =>
      typeof v === "bigint" ? v.toString() : v,
    );
    expect(json).not.toContain("telegram_user_id");
    expect(json).not.toContain("99999");
  });

  it("chưa liên kết Telegram ⇒ telegram_linked=false, username=null", async () => {
    const controller = makeController(
      makeUsersService({ ...PROFILE, telegramLinked: false, telegramUsername: null }),
    );

    const res = await controller.getMe(SESSION);

    expect(res.data.telegram_linked).toBe(false);
    expect(res.data.telegram_username).toBeNull();
  });

  it("không có session ⇒ UNAUTHORIZED, KHÔNG gọi xuống service", async () => {
    // Lưới cho ca gắn nhầm @Public() lên route: lỗi phải lộ ra ngay dưới dạng 401,
    // thay vì `undefined` chảy xuống tầng dưới rồi hỏng ở chỗ khó truy.
    const spy = jest.fn();
    const controller = makeController(makeUsersService(PROFILE, spy));

    await expect(controller.getMe(undefined)).rejects.toBeInstanceOf(HncaException);
    expect(spy).not.toHaveBeenCalled();
  });
});

/**
 * `PATCH /v1/me` — SPEC-web §8 + §8d (v4.13).
 *
 * Điều PHẢI chứng minh được:
 *  - response là ĐÚNG shape R-01 (§8d mục 2), không phải một shape thứ hai;
 *  - giá trị trả về đến từ thứ service ĐỌC LẠI, KHÔNG phải tiếng vọng của body gửi lên;
 *  - target ghi là actor trong session, không tham số nào của client chạm tới được;
 *  - `null` được truyền XUỐNG như một giá trị thật (xoá số), không bị nuốt thành no-op.
 */
describe("MeController.updateMe (PATCH /v1/me, §8d)", () => {
  it("PATCH trả co_quyen_thu_vien như GET (cùng shape)", async () => {
    const spy = jest.fn().mockResolvedValue(PROFILE);
    const res = await makeController(makeUsersServiceForPatch(spy), undefined, undefined, undefined, undefined, makeThuVienAccess(false)).updateMe(SESSION, { sdt: "0901234567" });
    expect(res.data.co_quyen_thu_vien).toBe(false);
  });

  it("trả ĐÚNG shape R-01 — cùng bộ khoá với getMe, không hơn không kém", async () => {
    const spy = jest.fn().mockResolvedValue({ ...PROFILE, sdt: "0987654321" });
    const controller = makeController(makeUsersServiceForPatch(spy));

    const res = await controller.updateMe(SESSION, { sdt: "0987654321" });

    expect(res).toEqual({
      success: true,
      data: {
        id: 42,
        email: "hocvien@example.com",
        ho_ten: "Nguyễn Hưng",
        avatar_url: null,
        sdt: "0987654321",
        danh_xung: null,
        gioi_thieu_ngan: null,
        roles: ["student"],
        telegram_linked: true,
        telegram_username: "hungnv",
        duoc_hoi_be_thong: true,
        co_quyen_thu_vien: true,
      },
    });

    // Khoá của hai response phải TRÙNG KHỚP tuyệt đối. Không so bằng mắt: một field thêm vào
    // R-01 mà quên PATCH (hoặc ngược lại) là ca hỏng im lặng đúng như §8d mục 2 cảnh báo.
    const getRes = await makeController(makeUsersService(PROFILE)).getMe(SESSION);
    expect(Object.keys(res.data).sort()).toEqual(Object.keys(getRes.data).sort());
  });

  it("trả GIÁ TRỊ ĐỌC LẠI TỪ DB, không dội lại body client gửi lên", async () => {
    // Service (đọc lại từ DB) nói số là "0900000000" trong khi client vừa gửi "0911111111".
    // Response phải nói theo DB — đó là điều duy nhất client kiểm chứng được.
    const spy = jest.fn().mockResolvedValue({ ...PROFILE, sdt: "0900000000" });
    const controller = makeController(makeUsersServiceForPatch(spy));

    const res = await controller.updateMe(SESSION, { sdt: "0911111111" });

    expect(res.data.sdt).toBe("0900000000");
  });

  it("ghi lên user của SESSION, không nhận target từ client (§8b.2 nguyên tắc 3)", async () => {
    const spy = jest.fn().mockResolvedValue(PROFILE);
    const controller = makeController(makeUsersServiceForPatch(spy));

    await controller.updateMe(SESSION, { sdt: "0901234567" });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(42n, "0901234567", undefined);
  });

  it("`danh_xung` đi xuống service, và response trả danh_xung đọc lại từ DB", async () => {
    const spy = jest.fn().mockResolvedValue({ ...PROFILE, danhXung: "chi" });
    const controller = makeController(makeUsersServiceForPatch(spy));

    const res = await controller.updateMe(SESSION, { sdt: "0901234567", danh_xung: "chi" });

    expect(spy).toHaveBeenCalledWith(42n, "0901234567", "chi");
    expect(res.data.danh_xung).toBe("chi");
  });

  it("`sdt: null` đi XUỐNG service như giá trị thật — xoá số, không phải no-op", async () => {
    const spy = jest.fn().mockResolvedValue({ ...PROFILE, sdt: null });
    const controller = makeController(makeUsersServiceForPatch(spy));

    const res = await controller.updateMe(SESSION, { sdt: null });

    expect(spy).toHaveBeenCalledWith(42n, null, undefined);
    expect(res.data.sdt).toBeNull();
  });

  it("không có session ⇒ UNAUTHORIZED, KHÔNG ghi gì xuống DB", async () => {
    const spy = jest.fn();
    const controller = makeController(makeUsersServiceForPatch(spy));

    await expect(
      controller.updateMe(undefined, { sdt: "0901234567" }),
    ).rejects.toBeInstanceOf(HncaException);
    expect(spy).not.toHaveBeenCalled();
  });

  it("KHÔNG rò telegram_user_id ra response, y như R-01", async () => {
    const spy = jest
      .fn()
      .mockResolvedValue({ ...PROFILE, telegramUserId: 99999n });
    const controller = makeController(makeUsersServiceForPatch(spy));

    const res = await controller.updateMe(SESSION, { sdt: "0901234567" });

    const json = JSON.stringify(res, (_k, v) =>
      typeof v === "bigint" ? v.toString() : v,
    );
    expect(json).not.toContain("telegram_user_id");
    expect(json).not.toContain("99999");
  });
});

const ENROLLMENT_ROW = {
  id: 88n,
  status: "active",
  enrolledAt: new Date("2026-08-20T03:00:00.000Z"),
  activatedAt: new Date("2026-08-21T04:00:00.000Z"),
  cohort: {
    id: 12n,
    code: "HNCA-K01",
    title: "HNCA Nâng Cao K01",
    status: "in_progress",
    deliveryMode: "live",
    startDate: new Date("2026-09-01T00:00:00.000Z"),
    timezone: "Asia/Ho_Chi_Minh",
    course: { id: 1n, slug: "hnca-nang-cao", title: "HNCA Nâng Cao", thumbnailKey: null },
  },
  progress: {
    lessonsTotal: 9,
    lessonsCompleted: 4,
    assignmentsTotal: 9,
    assignmentsPassed: 3,
  },
};

describe("MeController.listEnrollments (R-02)", () => {
  it("trả đúng hình dạng SPEC — kể cả start_date là NGÀY, không kèm giờ", async () => {
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService([ENROLLMENT_ROW]),
    );

    const res = await controller.listEnrollments(SESSION, {});

    expect(res.data).toEqual([
      {
        id: 88,
        status: "active",
        enrolled_at: "2026-08-20T03:00:00.000Z",
        activated_at: "2026-08-21T04:00:00.000Z",
        cohort: {
          id: 12,
          code: "HNCA-K01",
          title: "HNCA Nâng Cao K01",
          status: "in_progress",
          delivery_mode: "live",
          // Cột DDL là DATE — trả kèm giờ là hứa độ chính xác không có thật.
          start_date: "2026-09-01",
          timezone: "Asia/Ho_Chi_Minh",
          course: { id: 1, slug: "hnca-nang-cao", title: "HNCA Nâng Cao", thumbnailUrl: null },
        },
        progress: {
          lessons_total: 9,
          lessons_completed: 4,
          assignments_total: 9,
          assignments_passed: 3,
        },
      },
    ]);
  });

  it("user_id lấy từ SESSION; `status` chỉ là bộ lọc thu hẹp", async () => {
    const spy = jest.fn().mockResolvedValue([]);
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService([], spy),
    );

    await controller.listEnrollments(SESSION, { status: "completed" });

    expect(spy).toHaveBeenCalledWith(42n, "completed");
  });

  it("không truyền `status` ⇒ null, KHÔNG phải chuỗi rỗng hay 'undefined'", async () => {
    const spy = jest.fn().mockResolvedValue([]);
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService([], spy),
    );

    await controller.listEnrollments(SESSION, {});

    expect(spy).toHaveBeenCalledWith(42n, null);
  });

  it("chưa vào lớp nào ⇒ danh sách RỖNG, không phải lỗi", async () => {
    // Khác hẳn "0 row = từ chối" của §8b.2 (vốn nói về truy cập một resource cụ thể).
    // Học viên mới claim tài khoản mà nhận 403/404 thì sẽ tưởng hệ thống hỏng.
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService([]),
    );

    const res = await controller.listEnrollments(SESSION, {});

    expect(res).toEqual({ success: true, data: [], next_cursor: null });
  });

  it("không có session ⇒ UNAUTHORIZED, KHÔNG chạm service", async () => {
    const spy = jest.fn();
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService([], spy),
    );

    await expect(controller.listEnrollments(undefined, {})).rejects.toBeInstanceOf(
      HncaException,
    );
    expect(spy).not.toHaveBeenCalled();
  });
});

const SESSION_ROW = {
  id: 301n,
  sessionDate: new Date("2026-09-01T13:00:00.000Z"),
  durationMinutes: 120,
  status: "completed",
  isReleased: true,
  lessonProgress: { status: "not_started" as const, missing: ["video" as const] },
  assignmentDeadline: new Date("2026-09-08T16:59:59.000Z"),
  meetingProvider: "zoom",
  meetingUrl: "https://zoom.us/j/123",
  meetingPasscode: "s3cret",
  // D13 (DR §7): mặc định `null` — service/repository đã tính gate (release + ended + đã có
  // recording) TRƯỚC khi tới controller; test riêng phía dưới kiểm controller pass-through
  // NGUYÊN VĂN giá trị đã gate, không tự che/tự tính lại (docstring `listCohortSessions`).
  recordingSetAt: null as Date | null,
  // D16: mặc định KHÔNG có địa điểm (lớp live thuần online) — test riêng phía dưới kiểm field
  // này lộ ra dù buổi CHƯA release (khác `meeting_*`/`recording_set_at`).
  locationName: null as string | null,
  locationAddress: null as string | null,
  locationMapUrl: null as string | null,
  lesson: { id: 7n, orderIndex: 1, title: "Buổi 1 — Nhập môn" },
};

describe("MeController.listCohortSessions (R-03)", () => {
  it("CohortResourceGuard dùng audience student trên route thật, rồi route vẫn trả dữ liệu đã scope", async () => {
    const listStudentSessions = jest.fn().mockResolvedValue({
      rows: [SESSION_ROW],
      nextCursor: null,
    });
    const getStaffCohortSummary = jest.fn().mockRejectedValue(
      new HncaException({ code: "NOT_ASSIGNED", message: "not assigned" }),
    );
    const cohortsService = {
      listStudentSessions,
      getStaffCohortSummary,
    } as unknown as CohortsService;
    const getStudentProgress = jest.fn().mockResolvedValue({ progress: { cohort_id: 12 } });
    const enrollmentService = {
      getStudentProgress,
    } as unknown as EnrollmentService;
    const controller = makeController(
      makeUsersService(PROFILE),
      enrollmentService,
      cohortsService,
    );
    const registeredGuards = Reflect.getMetadata(GUARDS_METADATA, MeController) as unknown[];
    expect(registeredGuards).toContain(CohortResourceGuard);
    const RegisteredCohortGuard = registeredGuards.find(
      (guard) => guard === CohortResourceGuard,
    ) as typeof CohortResourceGuard;
    const guard = new RegisteredCohortGuard(new Reflector(), cohortsService, enrollmentService);
    const context = {
      getHandler: () => MeController.prototype.listCohortSessions,
      getClass: () => MeController,
      switchToHttp: () => ({
        getRequest: () => ({ params: { id: "12" }, user: SESSION }),
      }),
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(context)).resolves.toBe(true);
    await expect(controller.listCohortSessions(SESSION, { id: 12n }, { limit: 50 })).resolves.toMatchObject({
      success: true,
      data: [{ id: 301 }],
    });
    expect(getStudentProgress).toHaveBeenCalledWith(42n, 12n);
    expect(getStaffCohortSummary).not.toHaveBeenCalled();
    expect(listStudentSessions).toHaveBeenCalled();
  });

  it("buổi ĐÃ release: trả đủ, và end_time là DẪN XUẤT session_date + duration", async () => {
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService(),
      makeCohortsService([SESSION_ROW]),
    );

    const res = await controller.listCohortSessions(SESSION, { id: 12n }, { limit: 50 });

    expect(res.data).toEqual([
      {
        id: 301,
        session_date: "2026-09-01T13:00:00.000Z",
        duration_minutes: 120,
        end_time: "2026-09-01T15:00:00.000Z",
        status: "completed",
        is_released: true,
        lesson_progress: { status: "not_started", missing: ["video"] },
        lesson: { id: 7, order_index: 1, title: "Buổi 1 — Nhập môn" },
        assignment_deadline: "2026-09-08T16:59:59.000Z",
        meeting_provider: "zoom",
        meeting_url: "https://zoom.us/j/123",
        meeting_passcode: "s3cret",
        recording_set_at: null,
        location: null,
      },
    ]);
  });

  it("location: KHÔNG gate theo is_released (D16) — hiện dù buổi CHƯA release, khác meeting_*", async () => {
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService(),
      makeCohortsService([
        {
          ...SESSION_ROW,
          isReleased: false,
          meetingProvider: null,
          meetingUrl: null,
          meetingPasscode: null,
          locationName: "Văn phòng HNCA Q1",
          locationAddress: "123 Đường ABC, Q1, TP.HCM",
          locationMapUrl: "https://maps.google.com/?q=hnca",
        },
      ]),
    );

    const res = await controller.listCohortSessions(SESSION, { id: 12n }, { limit: 50 });

    // Buổi CHƯA release che meeting_url — nhưng location vẫn lộ ĐÚNG giá trị.
    expect(res.data[0].meeting_url).toBeNull();
    expect(res.data[0].location).toEqual({
      name: "Văn phòng HNCA Q1",
      address: "123 Đường ABC, Q1, TP.HCM",
      map_url: "https://maps.google.com/?q=hnca",
    });
  });

  it("recording_set_at: pass-through NGUYÊN VĂN giá trị đã gate từ repository, không tự che lại bằng is_released ở tầng controller (D13)", async () => {
    // Cùng lý do docstring `listCohortSessions` nêu: field này còn thêm vế `is_ended` mà
    // controller không có đủ dữ liệu để tự tính lại đúng — mọi giá trị khác `null` từ
    // service PHẢI đi thẳng ra response, kể cả khi `isReleased` ở đây là `true` (ca thật).
    const SET_AT = new Date("2026-09-01T15:05:00.000Z");
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService(),
      makeCohortsService([{ ...SESSION_ROW, recordingSetAt: SET_AT }]),
    );

    const res = await controller.listCohortSessions(SESSION, { id: 12n }, { limit: 50 });

    expect(res.data[0].recording_set_at).toBe("2026-09-01T15:05:00.000Z");
  });

  it("buổi CHƯA release: VẪN hiện, nhưng che link + passcode vào lớp và rút gọn tên bài", async () => {
    // SPEC nói rõ: ẩn hẳn buổi chưa tới là học viên không biết lịch học của chính mình.
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService(),
      // Hợp đồng repository: buổi chưa release ⇒ `meeting_*` đã null từ SQL (controller không che lại).
      makeCohortsService([
        { ...SESSION_ROW, isReleased: false, meetingProvider: null, meetingUrl: null, meetingPasscode: null },
      ]),
    );

    const res = await controller.listCohortSessions(SESSION, { id: 12n }, { limit: 50 });

    expect(res.data).toHaveLength(1);
    expect(res.data[0].meeting_url).toBeNull();
    // Passcode phải che CÙNG url: che mỗi url mà để lộ passcode vẫn là rò một
    // nửa bí mật của phòng học (v4.12 §8b.6 `READ-REL-02`).
    expect(res.data[0].meeting_passcode).toBeNull();
    expect(res.data[0].meeting_provider).toBeNull();
    expect(res.data[0].lesson.title).toBe("Buổi 1");
    // Deadline VẪN trả — đó là thông tin lịch, học viên cần để sắp xếp thời gian.
    expect(res.data[0].assignment_deadline).toBe("2026-09-08T16:59:59.000Z");
  });

  it("meeting_*: pass-through NGUYÊN VĂN từ repository — null (enrollment suspended) dù is_released=true, tên bài thật vẫn trả", async () => {
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService(),
      makeCohortsService([
        { ...SESSION_ROW, isReleased: true, meetingProvider: null, meetingUrl: null, meetingPasscode: null },
      ]),
    );

    const res = await controller.listCohortSessions(SESSION, { id: 12n }, { limit: 50 });

    expect(res.data[0].is_released).toBe(true);
    expect(res.data[0].lesson.title).toBe("Buổi 1 — Nhập môn");
    expect(res.data[0].meeting_provider).toBeNull();
    expect(res.data[0].meeting_url).toBeNull();
    expect(res.data[0].meeting_passcode).toBeNull();
  });

  it("tên bài THẬT không được rò ra dù chỉ một phần khi chưa release", async () => {
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService(),
      makeCohortsService([
        { ...SESSION_ROW, isReleased: false, lesson: { id: 7n, orderIndex: 3, title: "Bí mật chưa công bố" } },
      ]),
    );

    const res = await controller.listCohortSessions(SESSION, { id: 12n }, { limit: 50 });

    expect(JSON.stringify(res)).not.toContain("Bí mật");
    expect(res.data[0].lesson.title).toBe("Buổi 3");
  });

  it("actor + cohort + phân trang truyền xuống đúng, cursor vắng ⇒ null", async () => {
    const spy = jest.fn().mockResolvedValue({ rows: [SESSION_ROW], nextCursor: null });
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService(),
      makeCohortsService([], spy),
    );

    await controller.listCohortSessions(SESSION, { id: 12n }, { limit: 10 });
    expect(spy).toHaveBeenCalledWith(42n, 12n, 10, null);

    // Cursor OPAQUE mang cả mốc `session_date` (k) — controller giải mã trước khi truyền xuống.
    await controller.listCohortSessions(SESSION, { id: 12n }, {
      limit: 10,
      cursor: encodeCursor({ id: 301n, k: "2026-09-01T13:00:00.000Z" }),
    });
    expect(spy).toHaveBeenLastCalledWith(42n, 12n, 10, {
      id: 301n,
      sessionDate: new Date("2026-09-01T13:00:00.000Z"),
    });
  });

  it("không có session ⇒ UNAUTHORIZED, KHÔNG chạm service", async () => {
    const spy = jest.fn();
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService(),
      makeCohortsService([], spy),
    );

    await expect(
      controller.listCohortSessions(undefined, { id: 12n }, { limit: 50 }),
    ).rejects.toBeInstanceOf(HncaException);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("R-03 — hợp đồng phân trang §8b.1", () => {
  it("limit vắng ⇒ mặc định 20; vượt trần ⇒ KẸP LẶNG LẼ về 100, không reject", async () => {
    const spy = jest.fn().mockResolvedValue({ rows: [], nextCursor: null });
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService(),
      makeCohortsService([], spy),
    );

    await controller.listCohortSessions(SESSION, { id: 12n }, {});
    expect(spy).toHaveBeenCalledWith(42n, 12n, 20, null);

    await controller.listCohortSessions(SESSION, { id: 12n }, { limit: 5000 });
    expect(spy).toHaveBeenLastCalledWith(42n, 12n, 100, null);
  });

  it("còn trang sau ⇒ next_cursor là chuỗi OPAQUE, client không parse được id trần", async () => {
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService(),
      makeCohortsService([SESSION_ROW], undefined, {
        sessionDate: new Date("2026-09-01T13:00:00.000Z"),
        id: 301n,
      }),
    );

    const res = await controller.listCohortSessions(SESSION, { id: 12n }, { limit: 1 });

    // Mang theo `k` để trang sau KHÔNG phải tra lại row cursor trong DB — row đó có thể đã bị
    // dời lịch hoặc xoá giữa hai trang.
    expect(res.next_cursor).toBe(
      encodeCursor({ id: 301n, k: "2026-09-01T13:00:00.000Z" }),
    );
    expect(res.next_cursor).not.toBe("301");
  });

  it("hết trang ⇒ next_cursor = null (không phải chuỗi rỗng, không phải thiếu khoá)", async () => {
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService(),
      makeCohortsService([SESSION_ROW]),
    );

    const res = await controller.listCohortSessions(SESSION, { id: 12n }, {});

    expect(res.next_cursor).toBeNull();
    expect("next_cursor" in res).toBe(true);
  });

  it("cursor hỏng ⇒ VALIDATION_FAILED, KHÔNG để lộ lỗi parse thô thành 500", async () => {
    const spy = jest.fn();
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService(),
      makeCohortsService([], spy),
    );

    await expect(
      controller.listCohortSessions(SESSION, { id: 12n }, { cursor: "khong-phai-base64!!" }),
    ).rejects.toBeInstanceOf(HncaException);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("DTO — param lạ phải bị chặn (§8b.1: không im lặng bỏ qua)", () => {
  it("R-02: `?statuss=active` gõ sai ⇒ VALIDATION_FAILED, không trả như chưa lọc", () => {
    const parsed = myEnrollmentsQuerySchema.safeParse({ statuss: "active" });
    expect(parsed.success).toBe(false);
  });

  it("R-03: param lạ ⇒ VALIDATION_FAILED", () => {
    const parsed = cohortSessionsQuerySchema.safeParse({ limit: 10, offset: 20 });
    expect(parsed.success).toBe(false);
  });
});

describe("R-03 — cursor phải mang mốc sắp xếp", () => {
  it("cursor CHỈ có id (của endpoint khác dán nhầm) ⇒ VALIDATION_FAILED", async () => {
    // Không chặn thì nó lật trang theo mốc `Invalid Date` và im lặng trả sai thứ tự.
    const spy = jest.fn();
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService(),
      makeCohortsService([], spy),
    );

    await expect(
      controller.listCohortSessions(SESSION, { id: 12n }, {
        cursor: encodeCursor({ id: 301n }),
      }),
    ).rejects.toBeInstanceOf(HncaException);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("R-03 — cursor có `k` nhưng rác thì cũng phải chặn", () => {
  it.each([
    ["chuỗi vô nghĩa", "garbage"],
    ["chuỗi rỗng", ""],
    // Ba ca dưới đây KHÔNG phải `Invalid Date` — JS âm thầm chuẩn hoá sang ngày khác (đo thật
    // trên Node 20). Chỉ kiểm `NaN` là lọt, và client lật trang từ mốc thời gian bịa ra.
    ["ngày 31/02 (JS dời thành 03/03)", "2026-02-31T00:00:00Z"],
    ["chuỗi '0' (JS ra năm 1999)", "0"],
    ["chỉ có năm (JS ra 01/01)", "2026"],
    ["thiếu mili-giây, không phải dạng chuẩn", "2026-09-01T13:00:00Z"],
  ])("k = %s ⇒ VALIDATION_FAILED, KHÔNG chạm repository", async (_label, k) => {
    // Base64 hợp lệ + JSON hợp lệ nhưng `new Date(k)` ra Invalid Date. Không chặn ở đây thì
    // nó trôi xuống tận SQL và biến thành 500 (review độc lập bắt).
    const spy = jest.fn();
    const controller = makeController(
      makeUsersService(PROFILE),
      makeEnrollmentService(),
      makeCohortsService([], spy),
    );

    await expect(
      controller.listCohortSessions(SESSION, { id: 12n }, {
        cursor: encodeCursor({ id: 301n, k }),
      }),
    ).rejects.toBeInstanceOf(HncaException);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("MeController.listMyAssignments (R-05)", () => {
  it("không có session ⇒ UNAUTHORIZED, KHÔNG chạm service", async () => {
    const spy = jest.fn();
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ getMyAssignments: spy }),
    );

    await expect(
      controller.listMyAssignments(undefined, {}),
    ).rejects.toBeInstanceOf(HncaException);
    expect(spy).not.toHaveBeenCalled();
  });

  it("truyền ĐÚNG actor từ session (không phải từ query) + cohort_id/status xuống service, bọc envelope danh sách", async () => {
    const ROW = {
      assignment_id: 21,
      title: "BTVN Buổi 1",
      max_attempts: 3,
      cohort_id: 12,
      session_id: 301,
      deadline: "2026-09-08T16:59:59.000Z",
      is_overdue: false,
      latest_submission: null,
      attempts_used: 0,
      attempts_remaining: 3,
    };
    const spy = jest.fn().mockResolvedValue([ROW]);
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ getMyAssignments: spy }),
    );

    const res = await controller.listMyAssignments(SESSION, {
      cohort_id: 12n,
      status: "open",
    });

    expect(spy).toHaveBeenCalledWith(42n, 12n, "open");
    expect(res).toEqual({ success: true, next_cursor: null, data: [ROW] });
  });

  it("không truyền cohort_id/status ⇒ service nhận null/null (không phải undefined — điều kiện lọc rõ ràng)", async () => {
    const spy = jest.fn().mockResolvedValue([]);
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ getMyAssignments: spy }),
    );

    await controller.listMyAssignments(SESSION, {});

    expect(spy).toHaveBeenCalledWith(42n, null, null);
  });

  it("DTO: `?statuss=` gõ sai hoặc giá trị ngoài 5 enum ⇒ VALIDATION_FAILED", () => {
    expect(myAssignmentsQuerySchema.safeParse({ statuss: "open" }).success).toBe(false);
    expect(myAssignmentsQuerySchema.safeParse({ status: "archived" }).success).toBe(false);
  });
});

describe("MeController.listMyAssignmentSubmissions (R-06)", () => {
  it("không có session ⇒ UNAUTHORIZED, KHÔNG chạm service", async () => {
    const spy = jest.fn();
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ getMySubmissionHistory: spy }),
    );

    await expect(
      controller.listMyAssignmentSubmissions(undefined, { id: 501n }, {}),
    ).rejects.toBeInstanceOf(HncaException);
    expect(spy).not.toHaveBeenCalled();
  });

  it("truyền ĐÚNG actor từ session + id từ param xuống service, bọc envelope danh sách", async () => {
    const ROW = {
      id: "501",
      attempt_no: 1,
      status: "needs_revision",
      submission_text: null,
      external_url: null,
      files: [],
      is_late: false,
      submitted_at: "2026-09-01T00:00:00.000Z",
      review: null,
    };
    const spy = jest.fn().mockResolvedValue([ROW]);
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ getMySubmissionHistory: spy }),
    );

    const res = await controller.listMyAssignmentSubmissions(SESSION, { id: 21n }, {});

    expect(spy).toHaveBeenCalledWith(42n, 21n, null);
    expect(res).toEqual({ success: true, next_cursor: null, data: [ROW] });
  });

  it("D20 — truyền cohort_id từ query xuống service khi client khai", async () => {
    const spy = jest.fn().mockResolvedValue([]);
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ getMySubmissionHistory: spy }),
    );

    await controller.listMyAssignmentSubmissions(SESSION, { id: 21n }, { cohort_id: 9n });

    expect(spy).toHaveBeenCalledWith(42n, 21n, 9n);
  });
});

/**
 * `GET /v1/me/assignments/:id/draft` (D27, `.ai/PLAN-web-hoc-vien-H.md` Task H1).
 *
 * Điều PHẢI chứng minh được ở tầng controller (gate release/enrollment/cohort là trách nhiệm
 * của `SubmissionsService.getMyAssignmentDraft` → `resolveOpenAssignmentAccess`, kiểm ở
 * integration test riêng):
 *  - actor lấy từ SESSION, assignment id lấy từ PARAM, `cohort_id` (nếu có) từ QUERY;
 *  - chưa có nháp ⇒ `data: null`, KHÔNG phải lỗi;
 *  - không có session ⇒ UNAUTHORIZED, KHÔNG chạm service.
 */
describe("MeController.getMyAssignmentDraft (GET /v1/me/assignments/:id/draft, H1)", () => {
  it("không có session ⇒ UNAUTHORIZED, KHÔNG chạm service", async () => {
    const spy = jest.fn();
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ getMyAssignmentDraft: spy }),
    );

    await expect(
      controller.getMyAssignmentDraft(undefined, { id: 21n }, {}),
    ).rejects.toBeInstanceOf(HncaException);
    expect(spy).not.toHaveBeenCalled();
  });

  it("truyền ĐÚNG actor từ session + id từ param + cohort_id từ query xuống service", async () => {
    const spy = jest.fn().mockResolvedValue(null);
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ getMyAssignmentDraft: spy }),
    );

    await controller.getMyAssignmentDraft(SESSION, { id: 21n }, { cohort_id: 9n });

    expect(spy).toHaveBeenCalledWith(42n, 21n, 9n);
  });

  it("không truyền cohort_id ⇒ service nhận null", async () => {
    const spy = jest.fn().mockResolvedValue(null);
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ getMyAssignmentDraft: spy }),
    );

    await controller.getMyAssignmentDraft(SESSION, { id: 21n }, {});

    expect(spy).toHaveBeenCalledWith(42n, 21n, null);
  });

  it("chưa có nháp ⇒ trả { success: true, data: null }, không phải lỗi", async () => {
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ getMyAssignmentDraft: jest.fn().mockResolvedValue(null) }),
    );

    const res = await controller.getMyAssignmentDraft(SESSION, { id: 21n }, {});

    expect(res).toEqual({ success: true, data: null });
  });

  it("có nháp ⇒ trả đúng shape D27", async () => {
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({
        getMyAssignmentDraft: jest.fn().mockResolvedValue({
          submission_text: "Đang soạn dở...",
          external_url: null,
          updated_at: "2026-09-12T10:00:00.000Z",
        }),
      }),
    );

    const res = await controller.getMyAssignmentDraft(SESSION, { id: 21n }, {});

    expect(res).toEqual({
      success: true,
      data: {
        submission_text: "Đang soạn dở...",
        external_url: null,
        updated_at: "2026-09-12T10:00:00.000Z",
      },
    });
  });
});

/**
 * `PUT /v1/me/assignments/:id/draft` (D27, `.ai/PLAN-web-hoc-vien-H.md` Task H1).
 *
 * Điều PHẢI chứng minh được ở tầng controller (gate + xoá-khi-rỗng là trách nhiệm của
 * `SubmissionsService.putMyAssignmentDraft`, kiểm ở integration test riêng):
 *  - actor/id/cohort_id truyền đúng nguồn;
 *  - trường THIẾU trong body ⇒ service nhận `null` (PUT toàn phần, không phải "giữ nguyên");
 *  - chuỗi RỖNG (sau `.trim()` của Zod) ⇒ CŨNG `null`, gộp chung với "thiếu trường".
 */
describe("MeController.putMyAssignmentDraft (PUT /v1/me/assignments/:id/draft, H1)", () => {
  it("không có session ⇒ UNAUTHORIZED, KHÔNG chạm service", async () => {
    const spy = jest.fn();
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ putMyAssignmentDraft: spy }),
    );

    await expect(
      controller.putMyAssignmentDraft(undefined, { id: 21n }, { attempts_seen: 0 }),
    ).rejects.toBeInstanceOf(HncaException);
    expect(spy).not.toHaveBeenCalled();
  });

  it("truyền ĐÚNG actor/id/cohort_id (đổi sang BigInt) + hai trường + attempts_seen xuống service", async () => {
    const spy = jest.fn().mockResolvedValue(null);
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ putMyAssignmentDraft: spy }),
    );

    await controller.putMyAssignmentDraft(SESSION, { id: 21n }, {
      cohort_id: 9,
      submission_text: "Bản nháp",
      external_url: "http://vidu.test",
      attempts_seen: 2,
    });

    expect(spy).toHaveBeenCalledWith(42n, 21n, 9n, {
      submissionText: "Bản nháp",
      externalUrl: "http://vidu.test",
      attemptsSeen: 2,
    });
  });

  it("thiếu cả hai trường nội dung ⇒ service nhận { submissionText: null, externalUrl: null } (không phải undefined), attempts_seen forward nguyên văn", async () => {
    const spy = jest.fn().mockResolvedValue(null);
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ putMyAssignmentDraft: spy }),
    );

    await controller.putMyAssignmentDraft(SESSION, { id: 21n }, { attempts_seen: 0 });

    expect(spy).toHaveBeenCalledWith(42n, 21n, null, {
      submissionText: null,
      externalUrl: null,
      attemptsSeen: 0,
    });
  });

  it("chuỗi RỖNG (sau .trim()) ⇒ CŨNG null, không phải chuỗi rỗng trần", async () => {
    const spy = jest.fn().mockResolvedValue(null);
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ putMyAssignmentDraft: spy }),
    );

    await controller.putMyAssignmentDraft(SESSION, { id: 21n }, {
      submission_text: "",
      external_url: "",
      attempts_seen: 1,
    });

    expect(spy).toHaveBeenCalledWith(42n, 21n, null, {
      submissionText: null,
      externalUrl: null,
      attemptsSeen: 1,
    });
  });

  it("service trả nháp vừa ghi ⇒ response đúng shape D27", async () => {
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({
        putMyAssignmentDraft: jest.fn().mockResolvedValue({
          submission_text: "Bản nháp",
          external_url: null,
          updated_at: "2026-09-12T10:05:00.000Z",
        }),
      }),
    );

    const res = await controller.putMyAssignmentDraft(SESSION, { id: 21n }, {
      submission_text: "Bản nháp",
      attempts_seen: 0,
    });

    expect(res).toEqual({
      success: true,
      data: {
        submission_text: "Bản nháp",
        external_url: null,
        updated_at: "2026-09-12T10:05:00.000Z",
      },
    });
  });

  it("DTO: field lạ ⇒ VALIDATION_FAILED (.strict(), không im lặng bỏ qua)", () => {
    expect(
      putAssignmentDraftBodySchema.safeParse({
        submission_text: "x",
        assignment_id: 21,
        attempts_seen: 0,
      }).success,
    ).toBe(false);
  });

  it("DTO: submission_text vượt trần 20000 ⇒ VALIDATION_FAILED", () => {
    expect(
      putAssignmentDraftBodySchema.safeParse({
        submission_text: "a".repeat(20001),
        attempts_seen: 0,
      }).success,
    ).toBe(false);
  });

  /**
   * D29 (`.ai/DR-web-hoc-vien-v1.md` §10, `.ai/PLAN-web-hoc-vien-H.md` Task H4) — `attempts_seen`
   * BẮT BUỘC, số nguyên ≥ 0. Ba ca hỏng: THIẾU trường, ÂM, và KHÔNG PHẢI SỐ NGUYÊN (thập phân) —
   * mỗi ca một test riêng để mutant "chỉ kiểm required, quên `.int()`/`.min(0)`" bị bắt đúng chỗ.
   */
  it("DTO: attempts_seen THIẾU ⇒ VALIDATION_FAILED (bắt buộc, không có .optional())", () => {
    expect(
      putAssignmentDraftBodySchema.safeParse({ submission_text: "x" }).success,
    ).toBe(false);
  });

  it("DTO: attempts_seen ÂM ⇒ VALIDATION_FAILED (.min(0))", () => {
    expect(
      putAssignmentDraftBodySchema.safeParse({ submission_text: "x", attempts_seen: -1 })
        .success,
    ).toBe(false);
  });

  it("DTO: attempts_seen THẬP PHÂN ⇒ VALIDATION_FAILED (.int())", () => {
    expect(
      putAssignmentDraftBodySchema.safeParse({ submission_text: "x", attempts_seen: 1.5 })
        .success,
    ).toBe(false);
  });

  it("DTO: attempts_seen = 0 hợp lệ (biên dưới, không bị .positive() chặn nhầm)", () => {
    expect(
      putAssignmentDraftBodySchema.safeParse({ submission_text: "x", attempts_seen: 0 }).success,
    ).toBe(true);
  });
});

/**
 * `POST /v1/me/assignments/:id/upload-intents` (B-WEB-T3, DR-web-hoc-vien-v1 D5).
 *
 * Điều PHẢI chứng minh được ở tầng controller (gate release/enrollment/MIME/size là trách nhiệm
 * của `SubmissionsService.createUploadIntentForMyAssignment`, kiểm ở integration test riêng):
 *  - actor lấy từ SESSION, assignment id lấy từ PARAM, không tham số nào của body chạm được;
 *  - response ĐÚNG literal `{ upload_id, upload_url, expires_at }` (DR D5), không kèm
 *    `max_size_bytes` dù service trả field đó;
 *  - không có session ⇒ UNAUTHORIZED, KHÔNG chạm service.
 */
describe("MeController.createUploadIntent (POST /v1/me/assignments/:id/upload-intents, B-WEB-T3)", () => {
  it("không có session ⇒ UNAUTHORIZED, KHÔNG chạm service", async () => {
    const spy = jest.fn();
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ createUploadIntentForMyAssignment: spy }),
    );

    await expect(
      controller.createUploadIntent(undefined, { id: 21n }, {
        file_name: "bai.pdf",
        mime_type: "application/pdf",
        size_bytes: 1024,
      }),
    ).rejects.toBeInstanceOf(HncaException);
    expect(spy).not.toHaveBeenCalled();
  });

  it("truyền ĐÚNG actor từ session + assignment id từ param + body xuống service (§8b.2 nguyên tắc 3)", async () => {
    const spy = jest.fn().mockResolvedValue({
      uploadId: "up-abc",
      uploadUrl: "https://r2.test.local/put/up-abc",
      expiresAt: new Date("2026-09-01T00:15:00.000Z"),
      maxSizeBytes: 26214400,
    });
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ createUploadIntentForMyAssignment: spy }),
    );

    await controller.createUploadIntent(SESSION, { id: 21n }, {
      file_name: "bai.pdf",
      mime_type: "application/pdf",
      size_bytes: 1024,
    });

    expect(spy).toHaveBeenCalledWith(42n, 21n, null, {
      fileName: "bai.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: 1024,
    });
  });

  it("D20 — truyền cohort_id (đã đổi sang BigInt) từ body xuống service khi client khai", async () => {
    const spy = jest.fn().mockResolvedValue({
      uploadId: "up-abc",
      uploadUrl: "https://r2.test.local/put/up-abc",
      expiresAt: new Date("2026-09-01T00:15:00.000Z"),
      maxSizeBytes: 26214400,
    });
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({ createUploadIntentForMyAssignment: spy }),
    );

    await controller.createUploadIntent(SESSION, { id: 21n }, {
      file_name: "bai.pdf",
      mime_type: "application/pdf",
      size_bytes: 1024,
      cohort_id: 9,
    });

    expect(spy).toHaveBeenCalledWith(42n, 21n, 9n, {
      fileName: "bai.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: 1024,
    });
  });

  it("response ĐÚNG literal DR D5 — chỉ 3 khoá, KHÔNG có max_size_bytes dù service trả về", async () => {
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      makeSubmissionsService({
        createUploadIntentForMyAssignment: jest.fn().mockResolvedValue({
          uploadId: "up-xyz",
          uploadUrl: "https://r2.test.local/put/up-xyz",
          expiresAt: new Date("2026-09-01T00:15:00.000Z"),
          maxSizeBytes: 26214400,
        }),
      }),
    );

    const res = await controller.createUploadIntent(SESSION, { id: 21n }, {
      file_name: "bai.pdf",
      mime_type: "application/pdf",
      size_bytes: 1024,
    });

    expect(res).toEqual({
      success: true,
      data: {
        upload_id: "up-xyz",
        upload_url: "https://r2.test.local/put/up-xyz",
        expires_at: "2026-09-01T00:15:00.000Z",
      },
    });
    expect(Object.keys(res.data).sort()).toEqual(
      ["expires_at", "upload_id", "upload_url"].sort(),
    );
  });

  it("DTO: field lạ ⇒ VALIDATION_FAILED (.strict(), không im lặng bỏ qua)", () => {
    expect(
      createUploadIntentBodySchema.safeParse({
        file_name: "bai.pdf",
        mime_type: "application/pdf",
        size_bytes: 1024,
        assignment_id: 21,
      }).success,
    ).toBe(false);
  });

  it("DTO: size_bytes vượt trần 26214400 ⇒ VALIDATION_FAILED", () => {
    expect(
      createUploadIntentBodySchema.safeParse({
        file_name: "bai.pdf",
        mime_type: "application/pdf",
        size_bytes: 26214401,
      }).success,
    ).toBe(false);
  });
});

const NOTIFICATION_ROW = {
  id: 501n,
  type: "submission.reviewed",
  title: "Bài đã được chấm",
  body: "Mentor A đã chấm bài Buổi 1 của bạn.",
  dataJson: { submission_id: 88 },
  createdAt: new Date("2026-09-10T03:00:00.000Z"),
  readAt: null,
};

/**
 * R-08 `GET /v1/me/notifications` (B-WEB-T4, DR-web-hoc-vien-v1 D7).
 *
 * Điều PHẢI chứng minh được ở tầng controller (gate `target_type='user'` là trách nhiệm của
 * `NotificationsRepository`, kiểm ở integration test riêng):
 *  - actor lấy từ SESSION, không từ query (§8b.2 nguyên tắc 3);
 *  - `unread_only` chỉ nhận đúng `"true"`/`"false"` — KHÔNG dùng `z.coerce.boolean()`, tránh
 *    bẫy "mọi chuỗi non-empty đều thành true";
 *  - response mang `unread_count` — mở rộng DUY NHẤT của `ListEnvelope` chuẩn trong controller
 *    này;
 *  - cursor chỉ mang `id`, không có `k` như R-03.
 */
describe("MeController.listMyNotifications (R-08)", () => {
  it("không có session ⇒ UNAUTHORIZED, KHÔNG chạm service", async () => {
    const spy = jest.fn();
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      undefined,
      makeNotificationsService({ listMyNotifications: spy }),
    );

    await expect(controller.listMyNotifications(undefined, {})).rejects.toBeInstanceOf(
      HncaException,
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it("actor từ SESSION; không truyền unread_only/limit/cursor ⇒ service nhận false/20/null", async () => {
    const spy = jest.fn().mockResolvedValue({ rows: [], nextCursor: null, unreadCount: 0 });
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      undefined,
      makeNotificationsService({ listMyNotifications: spy }),
    );

    await controller.listMyNotifications(SESSION, {});

    expect(spy).toHaveBeenCalledWith(42n, false, 20, null);
  });

  it("?unread_only=true ⇒ service nhận true; ?unread_only=false ⇒ service nhận false (không phải bỏ qua)", async () => {
    const spy = jest.fn().mockResolvedValue({ rows: [], nextCursor: null, unreadCount: 0 });
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      undefined,
      makeNotificationsService({ listMyNotifications: spy }),
    );

    await controller.listMyNotifications(SESSION, { unread_only: "true" });
    expect(spy).toHaveBeenLastCalledWith(42n, true, 20, null);

    await controller.listMyNotifications(SESSION, { unread_only: "false" });
    expect(spy).toHaveBeenLastCalledWith(42n, false, 20, null);
  });

  it("limit vắng ⇒ 20; vượt trần ⇒ KẸP LẶNG LẼ về 100, không reject (§8b.1)", async () => {
    const spy = jest.fn().mockResolvedValue({ rows: [], nextCursor: null, unreadCount: 0 });
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      undefined,
      makeNotificationsService({ listMyNotifications: spy }),
    );

    await controller.listMyNotifications(SESSION, { limit: 5000 });
    expect(spy).toHaveBeenLastCalledWith(42n, false, 100, null);
  });

  it("cursor OPAQUE mang id ⇒ giải mã đúng trước khi truyền xuống service", async () => {
    const spy = jest.fn().mockResolvedValue({ rows: [], nextCursor: null, unreadCount: 0 });
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      undefined,
      makeNotificationsService({ listMyNotifications: spy }),
    );

    await controller.listMyNotifications(SESSION, { cursor: encodeCursor({ id: 501n }) });

    expect(spy).toHaveBeenCalledWith(42n, false, 20, 501n);
  });

  it("cursor hỏng ⇒ VALIDATION_FAILED, KHÔNG chạm service", async () => {
    const spy = jest.fn();
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      undefined,
      makeNotificationsService({ listMyNotifications: spy }),
    );

    await expect(
      controller.listMyNotifications(SESSION, { cursor: "khong-phai-base64!!" }),
    ).rejects.toBeInstanceOf(HncaException);
    expect(spy).not.toHaveBeenCalled();
  });

  it("response mang unread_count + data đúng snake_case, còn trang sau ⇒ next_cursor OPAQUE", async () => {
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      undefined,
      makeNotificationsService({
        listMyNotifications: jest.fn().mockResolvedValue({
          rows: [NOTIFICATION_ROW],
          nextCursor: 501n,
          unreadCount: 3,
        }),
      }),
    );

    const res = await controller.listMyNotifications(SESSION, {});

    expect(res).toEqual({
      success: true,
      unread_count: 3,
      next_cursor: encodeCursor({ id: 501n }),
      data: [
        {
          id: 501,
          type: "submission.reviewed",
          title: "Bài đã được chấm",
          body: "Mentor A đã chấm bài Buổi 1 của bạn.",
          data_json: { submission_id: 88 },
          created_at: "2026-09-10T03:00:00.000Z",
          read_at: null,
        },
      ],
    });
  });

  it("hết trang ⇒ next_cursor = null; read_at có giá trị được serialize ISO", async () => {
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      undefined,
      makeNotificationsService({
        listMyNotifications: jest.fn().mockResolvedValue({
          rows: [{ ...NOTIFICATION_ROW, readAt: new Date("2026-09-10T05:00:00.000Z") }],
          nextCursor: null,
          unreadCount: 0,
        }),
      }),
    );

    const res = await controller.listMyNotifications(SESSION, {});

    expect(res.next_cursor).toBeNull();
    expect(res.data[0]!.read_at).toBe("2026-09-10T05:00:00.000Z");
  });

  it("DTO: unread_only ngoài {'true','false'} ⇒ VALIDATION_FAILED", () => {
    expect(myNotificationsQuerySchema.safeParse({ unread_only: "yes" }).success).toBe(false);
  });

  it("DTO: field lạ ⇒ VALIDATION_FAILED (.strict())", () => {
    expect(myNotificationsQuerySchema.safeParse({ unread_only: "true", foo: "bar" }).success).toBe(
      false,
    );
  });
});

/**
 * `POST /v1/me/notifications/:id/read` (B-WEB-T4, DR-web-hoc-vien-v1 D7).
 *
 * Gate "của mình" / "0 dòng ⇒ 404 vs 200 idempotent" là trách nhiệm của
 * `NotificationsService.markNotificationRead` (integration test riêng) — ở tầng controller chỉ
 * kiểm actor/id truyền đúng và response đúng shape.
 */
describe("MeController.markNotificationRead (POST /v1/me/notifications/:id/read)", () => {
  it("không có session ⇒ UNAUTHORIZED, KHÔNG chạm service", async () => {
    const spy = jest.fn();
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      undefined,
      makeNotificationsService({ markNotificationRead: spy }),
    );

    await expect(
      controller.markNotificationRead(undefined, { id: 501n }),
    ).rejects.toBeInstanceOf(HncaException);
    expect(spy).not.toHaveBeenCalled();
  });

  it("truyền ĐÚNG actor từ session + id từ param xuống service (§8b.2 nguyên tắc 3)", async () => {
    const spy = jest
      .fn()
      .mockResolvedValue({ readAt: new Date("2026-09-11T00:00:00.000Z") });
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      undefined,
      makeNotificationsService({ markNotificationRead: spy }),
    );

    await controller.markNotificationRead(SESSION, { id: 501n });

    expect(spy).toHaveBeenCalledWith(42n, 501n);
  });

  it("response đúng shape { success, data: { id, read_at } }", async () => {
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      undefined,
      makeNotificationsService({
        markNotificationRead: jest
          .fn()
          .mockResolvedValue({ readAt: new Date("2026-09-11T00:00:00.000Z") }),
      }),
    );

    const res = await controller.markNotificationRead(SESSION, { id: 501n });

    expect(res).toEqual({
      success: true,
      data: { id: 501, read_at: "2026-09-11T00:00:00.000Z" },
    });
  });
});

/**
 * `POST /v1/me/notifications/read-all` (B-WEB-T4, DR-web-hoc-vien-v1 D7) — response ĐÚNG literal
 * `{ updated: n }`.
 */
describe("MeController.markAllNotificationsRead (POST /v1/me/notifications/read-all)", () => {
  it("không có session ⇒ UNAUTHORIZED, KHÔNG chạm service", async () => {
    const spy = jest.fn();
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      undefined,
      makeNotificationsService({ markAllNotificationsRead: spy }),
    );

    await expect(controller.markAllNotificationsRead(undefined)).rejects.toBeInstanceOf(
      HncaException,
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it("truyền ĐÚNG actor từ session; response { success, data: { updated } }", async () => {
    const spy = jest.fn().mockResolvedValue(4);
    const controller = makeController(
      undefined,
      undefined,
      undefined,
      undefined,
      makeNotificationsService({ markAllNotificationsRead: spy }),
    );

    const res = await controller.markAllNotificationsRead(SESSION);

    expect(spy).toHaveBeenCalledWith(42n);
    expect(res).toEqual({ success: true, data: { updated: 4 } });
  });
});

describe("MeController.recordLessonVideoProgress (POST /v1/me/cohorts/:cohortId/lessons/:lessonId/progress)", () => {
  it("DTO strict: chỉ nhận integer trong miền DDL", () => {
    expect(lessonVideoProgressParamSchema.safeParse({ cohortId: "71", lessonId: "81" }).success).toBe(true);
    expect(lessonVideoProgressParamSchema.safeParse({ lessonId: "81" }).success).toBe(false);
    expect(lessonVideoProgressBodySchema.safeParse({ video_position_sec: 84, video_percent: 95 }).success).toBe(true);
    expect(lessonVideoProgressBodySchema.safeParse({ video_position_sec: 1.5, video_percent: 95 }).success).toBe(false);
    expect(lessonVideoProgressBodySchema.safeParse({ video_position_sec: 1, video_percent: 101 }).success).toBe(false);
    expect(lessonVideoProgressBodySchema.safeParse({ video_position_sec: 1, video_percent: 1, enrollment_id: 9 }).success).toBe(false);
  });

  it("lấy actor từ session, nhận cohort tường minh, và trả envelope progress", async () => {
    const spy = jest.fn().mockResolvedValue({
      status: "completed",
      video_percent: 95,
      completed_at: "2026-10-05T00:00:00.000Z",
    });
    const controller = makeController(
      undefined,
      { recordLessonVideoProgress: spy } as unknown as EnrollmentService,
    );

    const result = await controller.recordLessonVideoProgress(
      SESSION,
      { cohortId: 71n, lessonId: 81n },
      { video_position_sec: 114, video_percent: 95 },
    );

    expect(spy).toHaveBeenCalledWith(42n, 71n, 81n, { videoPositionSec: 114, videoPercent: 95 });
    expect(result).toEqual({ success: true, data: expect.objectContaining({ status: "completed", video_percent: 95 }) });
  });

  it("không có session ⇒ UNAUTHORIZED trước khi chạm service", async () => {
    const spy = jest.fn();
    const controller = makeController(
      undefined,
      { recordLessonVideoProgress: spy } as unknown as EnrollmentService,
    );
    await expect(
      controller.recordLessonVideoProgress(undefined, { cohortId: 71n, lessonId: 81n }, { video_position_sec: 1, video_percent: 1 }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" } satisfies Partial<HncaException>);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("MeController.updateGioiThieu (PATCH /v1/me/gioi-thieu, DC thư viện pr3 F4)", () => {
  function dung(coQuyen: boolean) {
    const capNhat = jest.fn().mockImplementation(async (_userId: bigint, value: string | null) => value);
    const assertCoQuyenDoc = jest.fn().mockImplementation(async () => {
      if (!coQuyen) throw new HncaException({ code: "THU_VIEN_KHONG_CO_QUYEN", message: "Mục Tài liệu dành cho học viên đã ghi danh." });
    });
    const controller = makeController(
      { capNhatGioiThieuNgan: capNhat } as unknown as UsersService,
      undefined,
      undefined,
      undefined,
      undefined,
      { assertCoQuyenDoc } as unknown as ThuVienAccessService,
    );
    return { controller, capNhat, assertCoQuyenDoc };
  }

  it("ghi cho đúng người trong session (BigInt), trả bao bì success với giá trị đã lưu", async () => {
    const { controller, capNhat, assertCoQuyenDoc } = dung(true);
    const result = await controller.updateGioiThieu(SESSION, { gioi_thieu_ngan: "Mentor mảng nội dung" });
    expect(assertCoQuyenDoc).toHaveBeenCalledWith(SESSION);
    expect(capNhat).toHaveBeenCalledWith(42n, "Mentor mảng nội dung");
    expect(result).toEqual({ success: true, data: { gioi_thieu_ngan: "Mentor mảng nội dung" } });
  });

  it("null (xoá) đi tới service nguyên vẹn", async () => {
    const { controller, capNhat } = dung(true);
    expect(await controller.updateGioiThieu(SESSION, { gioi_thieu_ngan: null })).toEqual({ success: true, data: { gioi_thieu_ngan: null } });
    expect(capNhat).toHaveBeenCalledWith(42n, null);
  });

  it("không có quyền đọc Tài liệu ⇒ THU_VIEN_KHONG_CO_QUYEN, không ghi", async () => {
    const { controller, capNhat } = dung(false);
    await expect(controller.updateGioiThieu(SESSION, { gioi_thieu_ngan: "x" })).rejects.toMatchObject({ code: "THU_VIEN_KHONG_CO_QUYEN" });
    expect(capNhat).not.toHaveBeenCalled();
  });

  it("không có session ⇒ UNAUTHORIZED trước khi chạm service", async () => {
    const { controller, capNhat, assertCoQuyenDoc } = dung(true);
    await expect(controller.updateGioiThieu(undefined, { gioi_thieu_ngan: "x" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(assertCoQuyenDoc).not.toHaveBeenCalled();
    expect(capNhat).not.toHaveBeenCalled();
  });
});
