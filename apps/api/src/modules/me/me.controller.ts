import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import { AuthGuard } from "../../common/guards/auth.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { UsersService } from "../users/users.service";
import type { MeProfile } from "../users/users.types";
import { myEnrollmentsQuerySchema, type MyEnrollmentsQuery } from "./dto/my-enrollments.query";
import { updateGioiThieuBodySchema, type UpdateGioiThieuBody } from "./dto/update-gioi-thieu.dto";
import { updateMeBodySchema, type UpdateMeBody } from "./dto/update-me.dto";
import {
  cohortIdParamSchema,
  cohortSessionsQuerySchema,
  type CohortIdParamMe,
  type CohortSessionsQuery,
} from "./dto/cohort-sessions.query";
import {
  cohortSessionIdParamSchema,
  type CohortSessionIdParamMe,
} from "./dto/cohort-session-id.param";
import { CohortsService } from "../cohorts/cohorts.service";
import type {
  CohortSessionDetailResponseDto,
  CohortSessionLocationDto,
  SelfCheckinResponseDto,
  StudentHocBuDto,
} from "../cohorts/cohorts.types";
import {
  sessionCheckInBodySchema,
  type SessionCheckInBody,
} from "./dto/session-check-in.dto";
import { SubmissionsService } from "../submissions/submissions.service";
import { courseThumbnailUrl } from "../storage/course-thumbnail";
import { StorageService } from "../storage/storage.service";
import { ThuVienAccessService } from "../thu-vien/thu-vien-access.service";
import type {
  AssignmentSubmissionDraftResponseDto,
  MyAssignmentResponseDto,
  SubmissionHistoryResponseDto,
} from "../submissions/submission.types";
import {
  assignmentDraftQuerySchema,
  putAssignmentDraftBodySchema,
  type AssignmentDraftQuery,
  type PutAssignmentDraftBody,
} from "./dto/assignment-draft.dto";
import {
  myAssignmentsQuerySchema,
  type MyAssignmentsQuery,
} from "./dto/assignments.query";
import {
  meAssignmentIdParamSchema,
  type MeAssignmentIdParam,
} from "./dto/assignment-id.param";
import {
  meAssignmentSubmissionsQuerySchema,
  type MeAssignmentSubmissionsQuery,
} from "./dto/assignment-submissions.query";
import {
  createUploadIntentBodySchema,
  type CreateUploadIntentBody,
} from "./dto/create-upload-intent.dto";
import {
  myNotificationsQuerySchema,
  type MyNotificationsQuery,
} from "./dto/notifications.query";
import {
  notificationIdParamSchema,
  type NotificationIdParam,
} from "./dto/notification-id.param";
import { NotificationsService } from "../notifications/notifications.service";
import type { MyNotificationRecord } from "../notifications/notification.types";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { CohortScope } from "../../common/decorators/cohort-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { decodeCursor, encodeCursor } from "../../common/utils/cursor.util";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import {
  lessonVideoProgressBodySchema,
  lessonVideoProgressParamSchema,
  type LessonVideoProgressBody,
  type LessonVideoProgressParams,
} from "./dto/lesson-video-progress.dto";
import type { LessonVideoProgressResponseDto } from "../enrollment/enrollment.types";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

/**
 * Envelope của response DẠNG DANH SÁCH — §8b.1 nói rõ: *"Không có biến thể nào khác. Không trả
 * mảng trần, không trả `{ items, total }`"*. `next_cursor = null` nghĩa là hết trang.
 */
interface ListEnvelope<T> {
  success: true;
  data: T[];
  next_cursor: string | null;
}

/** §8b.1: mặc định 20, trần 100 — vượt thì KẸP LẶNG LẼ, không reject (`READ-PAGE-02`). */
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function resolveLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_LIMIT;
  return Math.min(limit, MAX_LIMIT);
}

/**
 * Giải mã cursor của R-03 — endpoint này sort theo `(session_date, id)` nên cursor BẮT BUỘC
 * mang `k` là mốc thời gian hợp lệ.
 *
 * Kiểm cả ba tầng, thiếu tầng nào cũng có đường hỏng riêng:
 *  - base64/JSON hỏng ⇒ `decodeCursor` lo (`READ-PAGE-03`);
 *  - **thiếu `k`** ⇒ cursor của endpoint khác bị dán nhầm sang, lật trang sai thứ tự âm thầm;
 *  - **`k` là chuỗi rác** (base64 hợp lệ, JSON hợp lệ) ⇒ `new Date("garbage")` ra `Invalid
 *    Date`, trôi xuống tận repository và biến thành lỗi 500 thay vì 400 — review độc lập bắt
 *    đúng ca này 2026-09-05.
 */
function parseSessionCursor(
  cursor: string | undefined,
): { sessionDate: Date; id: bigint } | null {
  if (cursor === undefined) return null;

  const decoded = decodeCursor(cursor);
  const invalid = new HncaException({
    code: "VALIDATION_FAILED",
    message: "Invalid cursor.",
  });

  if (decoded.k === undefined) throw invalid;

  const sessionDate = new Date(decoded.k);
  if (Number.isNaN(sessionDate.getTime())) throw invalid;

  // KIỂM KHỨ HỒI, không chỉ kiểm `Invalid Date`. Đo thật (Node 20): `new Date()` ÂM THẦM
  // chuẩn hoá chuỗi sai thành ngày khác — `"2026-02-31T00:00:00Z"` ra 03/03, `"0"` ra năm
  // 1999, `"2026"` ra 01/01. Cả ba đều KHÔNG phải `Invalid Date` nên lọt qua nếu chỉ kiểm
  // `NaN`, và hậu quả là lật trang từ một mốc thời gian bịa ra (review độc lập bắt).
  //
  // Cursor luôn do chính API sinh bằng `toISOString()`, nên đòi khớp nguyên văn dạng chuẩn
  // là điều kiện đúng và chặt nhất — mọi thứ khác đều là cursor bị sửa tay.
  if (sessionDate.toISOString() !== decoded.k) throw invalid;

  return { sessionDate, id: decoded.id };
}

/** Hình dạng JSON trả ra — số BigInt đã đổi sang number/string trước khi rời controller. */
interface MeProfileDto {
  id: number;
  email: string;
  ho_ten: string;
  avatar_url: string | null;
  sdt: string | null;
  danh_xung: "anh" | "chi" | null;
  /** Câu giới thiệu ngắn ở trang tác giả mục Tài liệu (`PATCH /v1/me/gioi-thieu`); `null` = chưa đặt. */
  gioi_thieu_ngan: string | null;
  roles: string[];
  telegram_linked: boolean;
  telegram_username: string | null;
  /** Người này có được hỏi Bé Thông không (`.ai/DC-lop-tat-hoi-be-thong.md` T5). */
  duoc_hoi_be_thong: boolean;
  /** Được đọc mục Tài liệu (`ThuVienAccessService`); web hiện mục nav theo cờ này, không tự lặp luật quyền. */
  co_quyen_thu_vien: boolean;
}

/**
 * Một chỗ DUY NHẤT dịch `MeProfile` (domain) sang hình dạng JSON R-01.
 *
 * `GET /v1/me` và `PATCH /v1/me` bắt buộc trả CÙNG một shape (§8d mục 2). Nếu mỗi handler tự map
 * thì hai bản sao sẽ lệch nhau ở lần sửa sau — thêm một field vào R-01 mà quên handler kia là ca
 * hỏng im lặng: client đọc được field ở route này, mất ở route kia.
 */
function toMeProfileDto(profile: MeProfile, duocHoiBeThong: boolean, coQuyenThuVien: boolean): MeProfileDto {
  return {
    id: Number(profile.id),
    email: profile.email,
    ho_ten: profile.hoTen,
    avatar_url: profile.avatarUrl,
    sdt: profile.sdt,
    danh_xung: profile.danhXung,
    gioi_thieu_ngan: profile.gioiThieuNgan,
    roles: profile.roles,
    telegram_linked: profile.telegramLinked,
    telegram_username: profile.telegramUsername,
    duoc_hoi_be_thong: duocHoiBeThong,
    co_quyen_thu_vien: coQuyenThuVien,
  };
}

/** Một lớp trong "Lớp của tôi" — hình dạng theo `SPEC-web §8b.4` R-02. */
interface MyEnrollmentDto {
  id: number;
  status: string;
  enrolled_at: string;
  activated_at: string | null;
  cohort: {
    id: number;
    code: string;
    title: string;
    status: string;
    /** D15 (DR §7 D15): `'live' | 'self_paced'`. */
    delivery_mode: string;
    start_date: string;
    timezone: string;
    /** `thumbnailUrl`: presigned GET ảnh bìa course (TTL `COURSE_THUMBNAIL_URL_TTL_SECONDS`), `null` khi chưa có. */
    course: { id: number; slug: string; title: string; thumbnailUrl: string | null };
  };
  progress: {
    lessons_total: number;
    lessons_completed: number;
    assignments_total: number;
    assignments_passed: number;
  };
}

/** Một buổi học trong "Lịch học" — hình dạng theo `SPEC-web §8b.4` R-03. */
interface CohortSessionDto {
  id: number;
  session_date: string;
  duration_minutes: number;
  end_time: string;
  status: string;
  is_released: boolean;
  lesson_progress: {
    status: "not_started" | "in_progress" | "completed";
    missing: readonly ("video" | "submission" | "passed" | "manual")[];
  };
  lesson: { id: number; order_index: number; title: string };
  assignment_deadline: string | null;
  // v4.12 — đổi tên khỏi `zoom_join_url`, thêm provider + passcode
  // (`SPEC-web` §8b.4 R-03). Đây là thay đổi PHÁ VỠ contract đọc, làm được vì
  // `apps/web` chưa có commit nào ⇒ chưa consumer nào vỡ.
  meeting_provider: string | null;
  meeting_url: string | null;
  meeting_passcode: string | null;
  // D13 (DR §7, thêm 11/09/2026): cùng cổng với `recording` của R-40 — `null` trừ khi buổi đã
  // release + đã kết thúc + staff đã dán recording. Web dùng làm "recording mới" (7 ngày).
  recording_set_at: string | null;
  // D16 (DR §7, PLAN-web-hoc-vien-F-offline Task 1): KHÔNG qua cổng release (khác `meeting_*`/
  // `recording_set_at` phía trên) — người phải đi lại cần biết địa điểm TRƯỚC khi buổi mở.
  location: CohortSessionLocationDto | null;
}

/**
 * Response của `POST /v1/me/assignments/:id/upload-intents` (DR-web-hoc-vien-v1 D5) — đúng literal
 * `{ upload_id, upload_url, expires_at }`, KHÔNG có `max_size_bytes` (khác response bot API-BOT-09
 * — DR D5 chỉ freeze đúng 3 field này cho route Web).
 */
interface UploadIntentDto {
  upload_id: string;
  upload_url: string;
  expires_at: string;
}

/** Một dòng trong "R-08" — `GET /v1/me/notifications` (DR-web-hoc-vien-v1 D7). */
interface MyNotificationDto {
  id: number;
  type: string;
  title: string;
  body: string;
  data_json: unknown;
  created_at: string;
  read_at: string | null;
}

/**
 * Envelope danh sách của R-08 — cùng hình `ListEnvelope`, cộng `unread_count` (SPEC-web §8b.4
 * R-08 "kèm tổng số chưa đọc"). Đây là route DUY NHẤT trong `MeController` mở rộng envelope
 * chuẩn — ghi rõ ở đây để lần sau ai đó cần thêm field tương tự biết chỗ soi.
 */
interface MyNotificationsListEnvelope extends ListEnvelope<MyNotificationDto> {
  unread_count: number;
}

function toMyNotificationDto(row: MyNotificationRecord): MyNotificationDto {
  return {
    id: Number(row.id),
    type: row.type,
    title: row.title,
    body: row.body,
    data_json: row.dataJson,
    created_at: row.createdAt.toISOString(),
    read_at: row.readAt?.toISOString() ?? null,
  };
}

/**
 * Bề mặt học viên — `/v1/me/*` (`SPEC-web §8b.4 nhóm A`). Chủ yếu ĐỌC, cộng bốn route GHI:
 * `POST .../upload-intents` (B-WEB-T3, DR-web-hoc-vien-v1 D5) — xin presigned URL, KHÔNG tự nộp
 * bài (nộp bài vẫn đi qua `POST /v1/assignments/:id/submissions` đã có); và
 * `POST .../notifications/:id/read` + `POST .../notifications/read-all` (B-WEB-T4, D7) — đánh
 * dấu đã đọc, mỗi route MỘT câu `UPDATE` có điều kiện, không đọc-rồi-ghi.
 *
 * `GET .../notifications` (R-08) mở cho **mọi vai** — route DUY NHẤT trong controller này
 * KHÔNG `@Roles("student")`, cùng authz với R-01/R-09 (staff cũng nhận thông báo).
 *
 * Toàn bộ nhóm này **scope theo actor trong session**. SPEC nói rõ: KHÔNG có biến thể
 * `/v1/students/:id/*` cho học viên tự xem — thêm nó là đẻ ra bề mặt IDOR không cần thiết.
 *
 * Nguyên tắc §8b.2 áp cho mọi route ở đây:
 *  1. predicate nằm trong `WHERE` của chính query, KHÔNG lọc ở tầng application sau khi fetch;
 *  2. 0 row = từ chối, không bao giờ nới sang scope rộng hơn;
 *  3. không nhận `user_id` từ client — actor luôn suy ra từ session.
 */
@Controller("me")
@UseGuards(AuthGuard, RbacGuard, CohortResourceGuard)
export class MeController {
  constructor(
    private readonly usersService: UsersService,
    private readonly enrollmentService: EnrollmentService,
    private readonly cohortsService: CohortsService,
    private readonly submissionsService: SubmissionsService,
    private readonly notificationsService: NotificationsService,
    private readonly thuVienAccess: ThuVienAccessService,
    private readonly storageService?: StorageService,
  ) {}

  /**
   * R-01 `GET /v1/me` — hồ sơ của chính mình. Mọi role đều gọi được (authz = có session).
   */
  @Get()
  @Header("Cache-Control", "private, no-store")
  async getMe(
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<MeProfileDto>> {
    if (!user) {
      // AuthGuard lẽ ra đã chặn. Giữ nhánh này để nếu ai đó gắn @Public() nhầm lên route
      // thì lỗi lộ ra ngay dưới dạng 401, thay vì `undefined` chảy xuống tầng dưới.
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    const profile = await this.usersService.getMeProfile(BigInt(user.userId));
    return { success: true, data: await this.buildMeDto(user, profile) };
  }

  /**
   * `PATCH /v1/me` — chính chủ tự đặt/xoá số điện thoại và chọn danh xưng của mình (SPEC-web §8 + §8d).
   *
   * KHÔNG có `@Roles(...)`: đúng như R-01, authz của route này là *có session*. Số điện thoại
   * thuộc về người sở hữu tài khoản, không thuộc về vai trò nào — mentor/trainer/admin cũng là
   * người và cũng cần đặt số của chính họ.
   *
   * Target ghi là `user.userId` từ session, KHÔNG có tham số nào trong body hay URL trỏ được
   * sang row khác (§8b.2 nguyên tắc 3) — nên route này không mở bề mặt IDOR nào, và cũng không
   * phải đường để admin sửa hồ sơ học viên (§2 cấm).
   *
   * Trả ĐÚNG shape R-01 với giá trị đọc lại từ DB — client không phải gọi thêm `GET /v1/me`,
   * và cái nó thấy là thứ DB đang giữ chứ không phải tiếng vọng của body vừa gửi.
   */
  @Patch()
  @Header("Cache-Control", "private, no-store")
  async updateMe(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Body(new ZodValidationPipe(updateMeBodySchema)) body: UpdateMeBody,
  ): Promise<SuccessEnvelope<MeProfileDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    const profile = await this.usersService.updateMyProfile(
      BigInt(user.userId),
      body.sdt,
      body.danh_xung,
    );
    return { success: true, data: await this.buildMeDto(user, profile) };
  }

  /**
   * `PATCH /v1/me/gioi-thieu` — chính chủ tự đặt hoặc xoá câu giới thiệu ngắn ở trang tác giả của mục Tài liệu
   * (`.ai/DC-thu-vien-pr3-tuong-tac.md` F4). Cổng là quyền đọc Tài liệu: người chưa được vào mục này không có trang tác giả.
   * Target ghi là `user.userId` của session, không có tham số nào trỏ sang người khác.
   */
  @Patch("gioi-thieu")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  @Header("Cache-Control", "private, no-store")
  async updateGioiThieu(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Body(new ZodValidationPipe(updateGioiThieuBodySchema)) body: UpdateGioiThieuBody,
  ): Promise<SuccessEnvelope<{ gioi_thieu_ngan: string | null }>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }
    await this.thuVienAccess.assertCoQuyenDoc(user);
    const gioiThieuNgan = await this.usersService.capNhatGioiThieuNgan(BigInt(user.userId), body.gioi_thieu_ngan);
    return { success: true, data: { gioi_thieu_ngan: gioiThieuNgan } };
  }

  /** Cả `GET` lẫn `PATCH /v1/me` đi qua đây để hai route luôn trả cùng một shape, kể cả các cờ tính từ DB. */
  private async buildMeDto(user: ResolvedWebUser, profile: MeProfile): Promise<MeProfileDto> {
    const quyen = await this.usersService.quyenHoiBeThong(BigInt(user.userId));
    const coQuyenThuVien = await this.thuVienAccess.coQuyenDoc(user);
    return toMeProfileDto(profile, quyen === "duoc_hoi", coQuyenThuVien);
  }

  /**
   * R-02 `GET /v1/me/enrollments` — "Lớp của tôi".
   *
   * ⚠️ Checkpoint 04/09 gọi endpoint này là `GET /v1/me/cohorts` — **SPEC không có route đó**.
   * Tên đúng theo `SPEC-web §8b.4 nhóm A` là `/v1/me/enrollments`.
   *
   * `status` là bộ lọc THU HẸP trong phạm vi của chính actor, không phải cách mở rộng quyền —
   * `user_id` luôn đến từ session (§8b.2 nguyên tắc 3).
   */
  @Get("enrollments")
  @Roles("student")
  @Header("Cache-Control", "private, no-store")
  async listEnrollments(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Query(new ZodValidationPipe(myEnrollmentsQuerySchema)) query: MyEnrollmentsQuery,
  ): Promise<ListEnvelope<MyEnrollmentDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    const rows = await this.enrollmentService.listMyEnrollments(
      BigInt(user.userId),
      query.status ?? null,
    );
    const thumbnailUrls = await Promise.all(
      rows.map((r) => courseThumbnailUrl(this.storageService, r.cohort.course.id, r.cohort.course.thumbnailKey)),
    );

    return {
      success: true,
      // R-02 không có tham số phân trang trong §8b.4 — danh sách lớp của một học viên nhỏ và
      // hữu hạn. Vẫn trả `next_cursor: null` để envelope danh sách chỉ có MỘT hình dạng duy
      // nhất trên toàn API; client không phải viết hai nhánh đọc.
      next_cursor: null,
      data: rows.map((r, index) => ({
        id: Number(r.id),
        status: r.status,
        enrolled_at: r.enrolledAt.toISOString(),
        activated_at: r.activatedAt?.toISOString() ?? null,
        cohort: {
          id: Number(r.cohort.id),
          code: r.cohort.code,
          title: r.cohort.title,
          status: r.cohort.status,
          delivery_mode: r.cohort.deliveryMode,
          // `start_date` là cột DATE — cắt phần giờ để không hứa độ chính xác không có thật.
          start_date: r.cohort.startDate.toISOString().slice(0, 10),
          timezone: r.cohort.timezone,
          course: {
            id: Number(r.cohort.course.id),
            slug: r.cohort.course.slug,
            title: r.cohort.course.title,
            thumbnailUrl: thumbnailUrls[index] ?? null,
          },
        },
        progress: {
          lessons_total: r.progress.lessonsTotal,
          lessons_completed: r.progress.lessonsCompleted,
          assignments_total: r.progress.assignmentsTotal,
          assignments_passed: r.progress.assignmentsPassed,
        },
      })),
    };
  }

  /**
   * R-03 `GET /v1/me/cohorts/:id/sessions` — "Lịch học".
   *
   * **Buổi CHƯA release vẫn xuất hiện** (SPEC nói rõ: ẩn hẳn thì học viên không biết lịch học
   * của chính mình), nhưng bị che hai thứ:
   *  - `meeting_url` / `meeting_passcode` / `meeting_provider` = `null` — thông tin vào lớp
   *    chưa tới giờ thì không được phát trước. Passcode che CÙNG url: che mỗi url mà để lộ
   *    passcode thì vẫn là rò một nửa bí mật của phòng học. Học viên có enrollment `suspended`
   *    cũng nhận `null` ba field này kể cả buổi đã release (repository che trong SQL); lịch,
   *    deadline, địa điểm và tên bài của buổi đã mở vẫn trả như thường;
   *  - `lesson.title` **rút gọn** thành "Buổi N" — tên bài lộ trước là lộ nội dung sắp học.
   * `assignment_deadline` VẪN trả: đó là thông tin lịch, học viên cần để sắp xếp thời gian.
   */
  @Get("cohorts/:id/sessions")
  @Roles("student")
  @CohortScope({ param: "id", audience: "student" })
  @Header("Cache-Control", "private, no-store")
  async listCohortSessions(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: CohortIdParamMe,
    @Query(new ZodValidationPipe(cohortSessionsQuerySchema)) query: CohortSessionsQuery,
  ): Promise<ListEnvelope<CohortSessionDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    // Cursor là chuỗi OPAQUE — giải mã bằng codec dùng chung, không tự parse. Cursor hỏng ⇒
    // `decodeCursor` ném `VALIDATION_FAILED` (`READ-PAGE-03`), không để lộ lỗi parse thô ra 500.
    const cursor = parseSessionCursor(query.cursor);

    const { rows, nextCursor } = await this.cohortsService.listStudentSessions(
      BigInt(user.userId),
      params.id,
      resolveLimit(query.limit),
      cursor,
    );

    return {
      success: true,
      next_cursor:
        nextCursor === null
          ? null
          : encodeCursor({
              id: nextCursor.id,
              k: nextCursor.sessionDate.toISOString(),
            }),
      data: rows.map((r) => ({
        id: Number(r.id),
        session_date: r.sessionDate.toISOString(),
        duration_minutes: r.durationMinutes,
        // `end_time` là DẪN XUẤT, không lưu trong DB (SPEC ghi rõ) — tính ở đây để mọi client
        // không phải tự cộng và tự lệch nhau.
        end_time: new Date(
          r.sessionDate.getTime() + r.durationMinutes * 60_000,
        ).toISOString(),
        status: r.status,
        is_released: r.isReleased,
        lesson_progress: r.lessonProgress,
        lesson: {
          id: Number(r.lesson.id),
          order_index: r.lesson.orderIndex,
          title: r.isReleased ? r.lesson.title : `Buổi ${r.lesson.orderIndex}`,
        },
        assignment_deadline: r.assignmentDeadline?.toISOString() ?? null,
        // Gate đã nằm trong SQL của `findStudentSessions` (buổi đã release VÀ enrollment không
        // `suspended`) — không che lại ở đây bằng `r.isReleased`: `is_released` không biết
        // `suspended`, che lại lần hai là bản copy lệch cổng.
        meeting_provider: r.meetingProvider,
        meeting_url: r.meetingUrl,
        meeting_passcode: r.meetingPasscode,
        // Gate đã tính SẴN trong SQL của `findStudentSessions` (is_released AND is_ended AND
        // meeting_recording_id IS NOT NULL) — không che lại lần hai ở đây bằng `r.isReleased`
        // (khác `meeting_*`: field này còn cần cả vế `is_ended`, tầng controller không có đủ dữ
        // liệu để tự tính lại đúng, và tính lại là đúng thứ "divergent copy" review bar cấm).
        recording_set_at: r.recordingSetAt?.toISOString() ?? null,
        // D16: KHÔNG gate theo `r.isReleased` (khác `meeting_*` ở trên) — repository đã trả field
        // này ungated (docstring `findStudentSessions`). `location_name` là cổng hiện diện.
        location:
          r.locationName === null
            ? null
            : { name: r.locationName, address: r.locationAddress, map_url: r.locationMapUrl },
      })),
    };
  }

  /**
   * `GET /v1/me/cohorts/:id/hoc-bu` — các buổi học bù đang hiệu lực của học viên ở lớp gốc
   * (`.ai/DR-hoc-bu-bat-buoc.md` §B6). Mỗi mục trỏ tới buổi bù để mở chi tiết qua
   * `GET /v1/me/cohort-sessions/:id`; không lộ gì khác của lớp sau.
   */
  @Get("cohorts/:id/hoc-bu")
  @Roles("student")
  @CohortScope({ param: "id", audience: "student" })
  @Header("Cache-Control", "private, no-store")
  async listCohortHocBu(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: CohortIdParamMe,
  ): Promise<{ success: true; data: StudentHocBuDto[] }> {
    if (!user) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }
    return { success: true, data: await this.cohortsService.listStudentHocBu(BigInt(user.userId), BigInt(params.id)) };
  }

  /**
   * `GET /v1/me/cohort-sessions/:id` (DR-web-hoc-vien-v1 D2/D11, PLAN-web-hoc-vien-A-api Việc 1) —
   * chi tiết một buổi của lớp mình: shape R-03 + `lesson.description`, `resources[]`,
   * `assignment`, `recording`, `video`.
   *
   * `:id` ở đây là id của BUỔI (`cohort_sessions.id`), KHÔNG phải id của lớp — khác
   * `cohorts/:id/sessions` phía trên. Không có `@CohortScope`: gate enrollment `active` HOẶC
   * `completed` (D11 — sửa D2/D3, HẸP HƠN P-STUDENT của R-03 vì vẫn chặn `suspended`, xem
   * docstring `CohortsRepository.findStudentSessionDetail`) + release nằm NGUYÊN trong câu SQL
   * của `CohortsService.getStudentSessionDetail` (§8b.2 nguyên tắc 1), không có cohort id tách
   * rời trên URL để guard resolve trước khi vào handler.
   *
   * Buổi thuộc lớp actor không có enrollment `active`/`completed` (đã học xong vẫn xem lại
   * được — D11; `suspended` vẫn bị chặn), hoặc không tồn tại (kể cả buổi trỏ nhầm curriculum
   * version) ⇒ `404 NOT_FOUND` — `CohortsService` ném lỗi này khi repository trả 0 row.
   */
  @Get("cohort-sessions/:id")
  @Roles("student")
  @Header("Cache-Control", "private, no-store")
  async getCohortSessionDetail(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema))
    params: CohortSessionIdParamMe,
  ): Promise<SuccessEnvelope<CohortSessionDetailResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    const data = await this.cohortsService.getStudentSessionDetail(
      BigInt(user.userId),
      params.id,
    );

    return { success: true, data };
  }

  /**
   * `POST /v1/me/cohort-sessions/:id/check-in` (DR-web-hoc-vien-v1 §7 D17,
   * PLAN-web-hoc-vien-F-offline Task 3) — học viên tự check-in bằng mã QR xoay vòng.
   *
   * Toàn bộ gate (enrollment `active` trên cohort của buổi, hoặc lịch học bù `da_xep` của ghi danh gốc
   * `active|completed`; buổi có địa điểm, check-in đã mở, khung giờ, khớp mã) nằm
   * trong `CohortsService.selfCheckIn` — controller chỉ chuyển actor + `:id` + `token`, cộng `now`
   * (`new Date()` thật — docstring Service giải thích vì sao tham số này BẮT BUỘC tồn tại: test
   * gọi thẳng Service với đồng hồ cố định, không đợi `sleep` qua ranh giới cửa sổ 30 giây).
   */
  @Post("cohort-sessions/:id/check-in")
  @Roles("student")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async checkInToCohortSession(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema))
    params: CohortSessionIdParamMe,
    @Body(new ZodValidationPipe(sessionCheckInBodySchema)) body: SessionCheckInBody,
  ): Promise<SuccessEnvelope<SelfCheckinResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    const data = await this.cohortsService.selfCheckIn(
      BigInt(user.userId),
      params.id,
      body.token,
      new Date(),
    );

    return { success: true, data };
  }

  /** Player heartbeat for a released lesson visible to the current student. */
  @Post("cohorts/:cohortId/lessons/:lessonId/progress")
  @Roles("student")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async recordLessonVideoProgress(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(lessonVideoProgressParamSchema))
    params: LessonVideoProgressParams,
    @Body(new ZodValidationPipe(lessonVideoProgressBodySchema)) body: LessonVideoProgressBody,
  ): Promise<SuccessEnvelope<LessonVideoProgressResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }
    const data = await this.enrollmentService.recordLessonVideoProgress(
      BigInt(user.userId),
      params.cohortId,
      params.lessonId,
      {
        videoPositionSec: body.video_position_sec,
        videoPercent: body.video_percent,
      },
    );
    return { success: true, data };
  }

  /**
   * R-05 `GET /v1/me/assignments` (`SPEC-web §8b.4`, DR-web-hoc-vien-v1 D6,
   * PLAN-web-hoc-vien-A-api Việc 2) — bài tập của lớp mình, lọc `?cohort_id=` (không truyền =
   * mọi lớp đang active) + `?status=` (trạng thái DẪN XUẤT, xem `assignments.query.ts`).
   *
   * Toàn bộ authz/gate (Release Policy, enrollment active) nằm trong
   * `SubmissionsService.getMyAssignments` → `findOpenAssignmentsForUser` — controller chỉ chuyển
   * tham số, không tự lọc thêm gì (§8b.2 nguyên tắc 1).
   */
  @Get("assignments")
  @Roles("student")
  @Header("Cache-Control", "private, no-store")
  async listMyAssignments(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Query(new ZodValidationPipe(myAssignmentsQuerySchema)) query: MyAssignmentsQuery,
  ): Promise<ListEnvelope<MyAssignmentResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    const data = await this.submissionsService.getMyAssignments(
      BigInt(user.userId),
      query.cohort_id ?? null,
      query.status ?? null,
    );

    return { success: true, next_cursor: null, data };
  }

  /**
   * R-06 `GET /v1/me/assignments/:id/submissions` (`SPEC-web §8b.4`, DR-web-hoc-vien-v1 D6,
   * PLAN-web-hoc-vien-A-api Việc 2) — toàn bộ attempt (mọi lần nộp) của actor cho MỘT assignment.
   *
   * `:id` là id của `assignments`. Assignment không thuộc lớp actor (hoặc không tồn tại) ⇒
   * `404 ASSIGNMENT_NOT_FOUND`, đồng nhất — xem docstring
   * `SubmissionsService.getMySubmissionHistory`.
   *
   * D20 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) — `?cohort_id=` thêm cho route này (trước
   * đó không nhận tham số nào). Có ⇒ chỉ lịch sử của đúng lớp đó; không có ⇒ luật tất định. Web
   * LUÔN gửi (biết lớp từ URL `/lop-cua-toi/:cohortId/...`).
   */
  @Get("assignments/:id/submissions")
  @Roles("student")
  @Header("Cache-Control", "private, no-store")
  async listMyAssignmentSubmissions(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(meAssignmentIdParamSchema))
    params: MeAssignmentIdParam,
    @Query(new ZodValidationPipe(meAssignmentSubmissionsQuerySchema))
    query: MeAssignmentSubmissionsQuery,
  ): Promise<ListEnvelope<SubmissionHistoryResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    const data = await this.submissionsService.getMySubmissionHistory(
      BigInt(user.userId),
      params.id,
      query.cohort_id ?? null,
    );

    return { success: true, next_cursor: null, data };
  }

  /**
   * `GET /v1/me/assignments/:id/draft` (`.ai/DR-web-hoc-vien-v1.md` §9 D27,
   * `.ai/PLAN-web-hoc-vien-H.md` Task H1) — nháp bài nộp CỦA CHÍNH actor cho MỘT assignment.
   *
   * Toàn bộ authz/gate (enrollment active khớp curriculum + `cohort_id` D20, assignment thuộc
   * buổi ĐÃ RELEASE) nằm trong `SubmissionsService.getMyAssignmentDraft` →
   * `resolveOpenAssignmentAccess` — CÙNG gate `POST .../upload-intents` dùng (§8b.2 nguyên tắc
   * 1, controller chỉ chuyển tham số).
   *
   * Chưa từng lưu nháp ⇒ `data: null` (`200`, không phải lỗi — mở trang lần đầu là ca bình
   * thường).
   */
  @Get("assignments/:id/draft")
  @Roles("student")
  @Header("Cache-Control", "private, no-store")
  async getMyAssignmentDraft(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(meAssignmentIdParamSchema))
    params: MeAssignmentIdParam,
    @Query(new ZodValidationPipe(assignmentDraftQuerySchema))
    query: AssignmentDraftQuery,
  ): Promise<SuccessEnvelope<AssignmentSubmissionDraftResponseDto | null>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    const data = await this.submissionsService.getMyAssignmentDraft(
      BigInt(user.userId),
      params.id,
      query.cohort_id ?? null,
    );

    return { success: true, data };
  }

  /**
   * `PUT /v1/me/assignments/:id/draft` (D27, sửa D29) — ghi đè nháp bài nộp của actor (PUT toàn
   * phần). Trường `submission_text`/`external_url` thiếu trong body được CHUẨN HOÁ thành `null`
   * NGAY Ở ĐÂY (không phải "giữ giá trị cũ" như PATCH) trước khi truyền xuống Service — cả hai đều
   * `.trim()` sẵn ở Zod, chuỗi rỗng sau trim cũng gộp về `null` cùng "thiếu trường" khi xét "cả hai
   * trường rỗng ⇒ xoá nháp" (D27).
   *
   * `attempts_seen` (D29, BẮT BUỘC ở Zod — không chuẩn hoá gì thêm ở đây) forward THẲNG xuống
   * `SubmissionsService.putMyAssignmentDraft` — nơi DUY NHẤT so với số lượt thật, TRONG khoá
   * advisory dùng chung với `writeSubmission` (đóng race "nháp ma", xem docstring Service). Lệch
   * ⇒ Service ném `409 DRAFT_STALE`, controller không bắt riêng, để `HncaExceptionFilter` map như
   * mọi `HncaException` khác.
   *
   * Cùng gate `getMyAssignmentDraft` ở trên. Cả hai trường nội dung rỗng VÀ `attempts_seen` khớp
   * ⇒ Service xoá nháp và trả `data: null`; ngược lại (khớp, có nội dung) trả nháp vừa ghi, đọc lại
   * từ DB.
   */
  @Put("assignments/:id/draft")
  @Roles("student")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async putMyAssignmentDraft(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(meAssignmentIdParamSchema))
    params: MeAssignmentIdParam,
    @Body(new ZodValidationPipe(putAssignmentDraftBodySchema))
    body: PutAssignmentDraftBody,
  ): Promise<SuccessEnvelope<AssignmentSubmissionDraftResponseDto | null>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    const data = await this.submissionsService.putMyAssignmentDraft(
      BigInt(user.userId),
      params.id,
      body.cohort_id !== undefined ? BigInt(body.cohort_id) : null,
      {
        submissionText:
          body.submission_text !== undefined && body.submission_text.length > 0
            ? body.submission_text
            : null,
        externalUrl:
          body.external_url !== undefined && body.external_url.length > 0
            ? body.external_url
            : null,
        attemptsSeen: body.attempts_seen,
      },
    );

    return { success: true, data };
  }

  /**
   * `POST /v1/me/assignments/:id/upload-intents` (`SPEC-web.md §8`, DR-web-hoc-vien-v1 D5,
   * PLAN-web-hoc-vien-A-api Việc 3) — xin presigned PUT URL để nộp bài của mình từ web.
   *
   * Toàn bộ authz/gate (enrollment active, curriculum-version khớp, session ĐÃ release, MIME/size)
   * nằm trong `SubmissionsService.createUploadIntentForMyAssignment` → `StorageService
   * .createUploadIntent` — controller chỉ chuyển tham số (§8b.2 nguyên tắc 1). `upload_id` trả về
   * dùng được NGAY trong `POST /v1/assignments/:id/submissions` đã có (route đó tự verify lại qua
   * `upload_intents`, không cần route "complete-upload" riêng).
   *
   * `201 Created` — route này tạo một row `upload_intents` mới, cùng convention bot API-BOT-09.
   *
   * D20 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) — body nhận thêm `cohort_id?` (trước D20
   * SPEC-web ghi rõ route này "KHÔNG nhận cohort_id từ client", đã sửa cùng commit này). Có ⇒ chỉ
   * enrollment của đúng lớp đó; không có ⇒ luật tất định. Web LUÔN gửi.
   */
  @Post("assignments/:id/upload-intents")
  @Roles("student")
  @HttpCode(HttpStatus.CREATED)
  @Header("Cache-Control", "private, no-store")
  async createUploadIntent(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(meAssignmentIdParamSchema))
    params: MeAssignmentIdParam,
    @Body(new ZodValidationPipe(createUploadIntentBodySchema))
    body: CreateUploadIntentBody,
  ): Promise<SuccessEnvelope<UploadIntentDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    const result = await this.submissionsService.createUploadIntentForMyAssignment(
      BigInt(user.userId),
      params.id,
      body.cohort_id !== undefined ? BigInt(body.cohort_id) : null,
      {
        fileName: body.file_name,
        mimeType: body.mime_type,
        fileSizeBytes: body.size_bytes,
      },
    );

    return {
      success: true,
      data: {
        upload_id: result.uploadId,
        upload_url: result.uploadUrl,
        expires_at: result.expiresAt.toISOString(),
      },
    };
  }

  /**
   * R-08 `GET /v1/me/notifications` (`SPEC-web §8b.4`, DR-web-hoc-vien-v1 D7,
   * PLAN-web-hoc-vien-A-api Việc 4) — chuông cá nhân của actor, `target_type='user'`. Mở cho
   * **mọi vai** (không `@Roles(...)`) — staff cũng nhận thông báo (`submission_created` v.v.),
   * cùng authz với R-01/R-09: có session là đủ.
   *
   * Cursor CHỈ mang `id` (không có `k`) — khác R-03: sort duy nhất `ORDER BY id DESC`, `id` tự
   * tăng nên đồng biến với `created_at`, không cần mốc phụ.
   */
  @Get("notifications")
  @Header("Cache-Control", "private, no-store")
  async listMyNotifications(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Query(new ZodValidationPipe(myNotificationsQuerySchema)) query: MyNotificationsQuery,
  ): Promise<MyNotificationsListEnvelope> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    const cursorId = query.cursor === undefined ? null : decodeCursor(query.cursor).id;

    const { rows, nextCursor, unreadCount } = await this.notificationsService.listMyNotifications(
      BigInt(user.userId),
      query.unread_only === "true",
      resolveLimit(query.limit),
      cursorId,
    );

    return {
      success: true,
      next_cursor: nextCursor === null ? null : encodeCursor({ id: nextCursor }),
      unread_count: unreadCount,
      data: rows.map(toMyNotificationDto),
    };
  }

  /**
   * `POST /v1/me/notifications/:id/read` (DR-web-hoc-vien-v1 D7, PLAN-web-hoc-vien-A-api Việc
   * 4) — đánh dấu MỘT thông báo của chính actor đã đọc. Của mình ⇒ `200` (idempotent khi đã
   * đọc trước đó); không phải của mình hoặc không tồn tại ⇒ `404 NOT_FOUND` — hai ca đó gộp
   * chung một mã, không phân biệt (§8b.2 nguyên tắc 2, tránh lộ "id này CÓ tồn tại nhưng không
   * phải của bạn").
   *
   * Toàn bộ gate nằm trong `NotificationsService.markNotificationRead` → một câu `UPDATE`
   * (`NotificationsRepository.markRead`) — controller chỉ chuyển actor + id.
   */
  @Post("notifications/:id/read")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async markNotificationRead(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(notificationIdParamSchema)) params: NotificationIdParam,
  ): Promise<SuccessEnvelope<{ id: number; read_at: string }>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    const result = await this.notificationsService.markNotificationRead(
      BigInt(user.userId),
      params.id,
    );

    return {
      success: true,
      data: { id: Number(params.id), read_at: result.readAt.toISOString() },
    };
  }

  /**
   * `POST /v1/me/notifications/read-all` (DR-web-hoc-vien-v1 D7, PLAN-web-hoc-vien-A-api Việc
   * 4) — đánh dấu TOÀN BỘ thông báo chưa đọc của actor. `{ updated: n }` đúng shape DR D7. Chỉ
   * đụng dòng của actor — một câu `UPDATE` (`NotificationsRepository.markAllRead`), không bao
   * giờ chạm dòng người khác hay dòng `target_type='telegram_context'`.
   */
  @Post("notifications/read-all")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async markAllNotificationsRead(
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<{ updated: number }>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    const updated = await this.notificationsService.markAllNotificationsRead(
      BigInt(user.userId),
    );

    return { success: true, data: { updated } };
  }
}
