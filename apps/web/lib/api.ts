/**
 * Client gọi API — chạy Ở TRÌNH DUYỆT, không chạy trong server component.
 *
 * `SPEC-web-ui §2.1`: fetch trong SSR phải TỰ chuyển tiếp cookie từ request gốc
 * sang request nội bộ; quên một chỗ thì trang không lỗi, nó chỉ trả về dữ liệu
 * của người CHƯA đăng nhập. Hỏng âm thầm — đúng loại repo này đi bắt.
 *
 * `SPEC-web-ui §2.2` (one-origin): mọi đường dẫn là TƯƠNG ĐỐI. CẤM hardcode
 * `https://api.hungnghiepcungai.com`, CẤM `NEXT_PUBLIC_API_BASE_URL`. Khác
 * origin ⇒ cookie `__Host-` không được gửi ⇒ dựng lại đúng nợ vừa đóng.
 */

import { z } from "zod";
import {
  approveZaloLinkRequestResponseSchema,
  chungNhanAdminResponseSchema,
  chungNhanIssueResponseSchema,
  chungNhanPublicResponseSchema,
  chungNhanRevokeResponseSchema,
  type ChungNhanAdmin,
  type ChungNhanIssueResult,
  type ChungNhanPublic,
  cohortKnowledgeDocumentsResponseSchema,
  courseKnowledgeDocumentsResponseSchema,
  knowledgeDeleteResponseSchema,
  knowledgeDocumentResponseSchema,
  knowledgeDownloadResponseSchema,
  knowledgeUploadUrlResponseSchema,
  assignmentDraftResponseSchema,
  assistantMessageResponseSchema,
  assistantSessionDetailResponseSchema,
  assistantSessionsResponseSchema,
  checkinAttendeesResponseSchema,
  checkinCodeResponseSchema,
  cohortSessionDetailResponseSchema,
  sessionRecordingResponseSchema,
  recordingDownloadsResponseSchema,
  recordingRiengResponseSchema,
  staffVideoChapterResponseSchema,
  staffVideoChaptersResponseSchema,
  videoCatResponseSchema,
  type VideoCat,
  deleteAssistantSessionResponseSchema,
  enrollmentsResponseSchema,
  markAllNotificationsReadResponseSchema,
  markNotificationReadResponseSchema,
  lessonVideoProgressResponseSchema,
  meResponseSchema,
  thuVienBaiListResponseSchema,
  thuVienBaiResponseSchema,
  thuVienTongQuanResponseSchema,
  type ThuVienBaiDetail,
  type ThuVienBaiItem,
  type ThuVienTongQuan,
  myZaloLinkResponseSchema,
  unlinkByTokenResponseSchema,
  unlinkZaloLinkResponseSchema,
  myAssignmentsResponseSchema,
  notificationsResponseSchema,
  openCheckinResponseSchema,
  rejectZaloLinkRequestResponseSchema,
  releaseSessionResponseSchema,
  selfCheckinResponseSchema,
  sessionsResponseSchema,
  setSessionLocationResponseSchema,
  setSessionRecordingResponseSchema,
  staffCohortSubmissionsResponseSchema,
  staffCohortProgressResponseSchema,
  zaloLinkStatusResponseSchema,
  manualLessonCompletionResponseSchema,
  staffCohortSessionsResponseSchema,
  staffCohortsResponseSchema,
  cohortStaffRosterResponseSchema,
  cohortStaffCandidatesResponseSchema,
  cohortStaffDefaultsResponseSchema,
  sessionStaffingResponseSchema,
  sessionHostStateResponseSchema,
  type SessionHostState,
  staffSubmissionResponseSchema,
  submissionHistoryResponseSchema,
  submitAssignmentResponseSchema,
  uploadIntentResponseSchema,
  zaloLinkRequestsResponseSchema,
  agyUsageResponseSchema,
  adminCourseListedResponseSchema,
  courseThumbnailResponseSchema,
  courseThumbnailUploadUrlResponseSchema,
  adminCoursesResponseSchema,
  adminOverviewResponseSchema,
  learnersWithoutClassResponseSchema,
  assignExistingLearnerResponseSchema,
  type LearnerWithoutClass,
  type AssignExistingLearnerResult,
  catalogCoursesResponseSchema,
  zaloStaffGroupResponseSchema,
  zaloStaffGroupsResponseSchema,
  websiteOrderCommandResponseSchema,
  websiteOrderDetailResponseSchema,
  websiteOrdersResponseSchema,
  websiteOrdersSummaryResponseSchema,
  learnerHubCountsResponseSchema,
  type AgyUsage,
  type AdminCourse,
  type AdminOverview,
  type LearnerHubCounts,
  type CatalogCourse,
  type AssignmentDraft,
  type AssistantMessage,
  type AssistantSessionDetail,
  type AssistantSessionSummary,
  type CheckinAttendees,
  type CohortKnowledgeDocuments,
  type KnowledgeDocument,
  type KnowledgeUploadUrl,
  type KhaoSat,
  type KhaoSatResults,
  khaoSatResponseSchema,
  khaoSatResultsResponseSchema,
  type LessonVideoProgress,
  type CheckinCode,
  type CohortSession,
  type CohortSessionDetail,
  type SessionRecording,
  type RecordingDownloadPart,
  type RecordingRiengFile,
  type StaffVideoChapter,
  type DanhXung,
  type MeProfile,
  type MyAssignment,
  type MyHocBu,
  myHocBuResponseSchema,
  type HocBuNo,
  type HocBuUngVien,
  type HocBuGoiY,
  hocBuNoResponseSchema,
  hocBuUngVienResponseSchema,
  hocBuGoiYResponseSchema,
  hocBuGhiResponseSchema,
  withdrawEnrollmentResponseSchema,
  type MyEnrollment,
  type MyNotification,
  type MyZaloLink,
  type SelfCheckinResult,
  type StaffCohort,
  type StaffCohortSubmission,
  type StaffCohortProgress,
  type ZaloLinkStatus,
  type SanSangKhaiGiang,
  sanSangKhaiGiangResponseSchema,
  type StaffCohortSession,
  type CohortStaffRoster,
  type CohortStaffCandidate,
  type CohortStaffDefaults,
  type StaffSubmission,
  type SubmissionHistoryItem,
  type SubmitAssignmentResult,
  type UploadIntent,
  type ZaloLinkRequest,
  type ZaloStaffGroup,
  type WebsiteOrderCommandResult,
  type WebsiteOrderDetail,
  type WebsiteOrderListItem,
  reviewSubmissionResponseSchema,
  aiDocGiupResponseSchema,
  type AiDocGiupResult,
  diemDanhBoardResponseSchema,
  diemDanhGanResponseSchema,
  diemDanhSuaResponseSchema,
  type DiemDanhBoard,
} from "./schemas";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    /** `unauthorized` là trạng thái ĐIỀU HƯỚNG, không phải lỗi để hiện màn đỏ. */
    readonly kind: "unauthorized" | "forbidden" | "not_found" | "network" | "shape" | "server",
    message: string,
    /**
     * `error.code` của Canonical Error Format (`SPEC-web §8b.1`), `null` khi
     * response không có body lỗi đọc được.
     *
     * VÌ SAO CẦN: mã trạng thái KHÔNG đủ để quyết định màn hình. Lệnh mở buổi
     * trả `409 SESSION_ALREADY_RELEASED` — buổi đã mở rồi, **đúng ý người dùng**
     * — và `404 SESSION_NOT_FOUND` — lỗi thật. Hai thứ này phải hiện ra hai màn
     * KHÁC HẲN nhau (`SPEC-web-ui-staff §5.4`), mà chỉ `error.code` mới phân
     * biệt được.
     */
    readonly code: string | null = null,
    /** `error.details` của Canonical Error Format (response 403, và lỗi `requestJson` như 400 `VALIDATION_FAILED` kèm danh sách chỗ sai). */
    readonly details: unknown = null,
    /** `error.message` do API trả (câu tiếng Việt dành cho người dùng nếu API viết sẵn), `null` khi response không có. `message` giữ nguyên câu của web. */
    readonly apiMessage: string | null = null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Bóc `error.code` khỏi Canonical Error Format, KHÔNG ném khi body lạ.
 *
 * Body lỗi là thứ ít được kiểm nhất trên đường đi (reverse proxy có thể trả HTML,
 * gateway có thể trả envelope khác). Ném ở đây sẽ biến "409 đã mở rồi" thành
 * "lỗi shape" — báo sai hẳn loại sự việc. Không đọc được thì trả `null`, và chỗ
 * gọi tự có nhánh mặc định.
 */
function errorCodeOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const err = (body as { error?: unknown }).error;
  if (typeof err !== "object" || err === null) return null;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

/** Bóc `error.details` khỏi Canonical Error Format, `null` khi body lạ — cùng kỷ luật `errorCodeOf`. */
function errorDetailsOf(body: unknown): unknown {
  if (typeof body !== "object" || body === null) return null;
  const err = (body as { error?: unknown }).error;
  if (typeof err !== "object" || err === null) return null;
  return (err as { details?: unknown }).details ?? null;
}

/** Bóc `error.message` khỏi Canonical Error Format, `null` khi body lạ hoặc rỗng — cùng kỷ luật `errorCodeOf`. */
function errorMessageOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const err = (body as { error?: unknown }).error;
  if (typeof err !== "object" || err === null) return null;
  const message = (err as { message?: unknown }).message;
  return typeof message === "string" && message.trim() !== "" ? message : null;
}

/**
 * `AbortController.abort()` (D30, `.ai/DR-web-hoc-vien-v1.md` §10) làm `fetch` NÉM một lỗi tên
 * `AbortError` — CHỈ đọc `.name`, KHÔNG `instanceof Error`/`instanceof DOMException`: cả trình
 * duyệt lẫn Node đều gán đúng `.name` cho lỗi huỷ, nhưng `DOMException` không CHẮC CHẮN nằm trong
 * chuỗi prototype của `Error` ở mọi engine (đặc tả WebIDL không bắt buộc điều đó) — `instanceof`
 * là cách kiểm DỄ GÃY hơn so với đọc thẳng thuộc tính. Export để `AssignmentSection` (D30 "chờ tối
 * đa 3 giây rồi huỷ") dùng CHUNG một cách nhận diện, không viết lại logic này lần thứ hai.
 */
export function isAbortError(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { name?: unknown }).name === "AbortError";
}

async function request<T>(path: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      // Không có `credentials: "include"`: same-origin nên trình duyệt tự gửi
      // cookie. Đặt "include" ở đây là ngụ ý cross-origin — sai với §2.2.
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
  } catch (err) {
    throw new ApiError(0, "network", `Không gọi được ${path}: ${String(err)}`);
  }

  // Lỗi canonical mang `error.code`; một số màn cần phân biệt các kết cục cùng
  // HTTP status (ví dụ 403 khảo sát chưa mở với 403 thiếu quyền thật).
  let errorBody: unknown;
  if (!res.ok) {
    try {
      errorBody = await res.json();
    } catch {
      errorBody = undefined;
    }
  }
  const code = errorCodeOf(errorBody);

  if (res.status === 401) throw new ApiError(401, "unauthorized", "Chưa đăng nhập.", code);
  // 403 KHÔNG phải sự cố máy chủ — nó là "phiên hợp lệ nhưng tài khoản này
  // không có role route yêu cầu" (`RbacGuard`). Trước 2026-09-08 nó rơi vào
  // nhánh `server` chung, nên màn hình hiện "API trả 403." kèm nút **Thử lại**
  // bấm bao nhiêu lần cũng vẫn 403 — màn hình cụt, không lối ra. Ca thật đã
  // gặp: tài khoản `super_admin` mở web, `/v1/me` 200 nhưng
  // `/v1/me/enrollments` (@Roles("student")) trả 403.
  // Thông điệp ở đây nói SỰ VIỆC, không nói câu của màn hình. Bản trước hardcode
  // "…không có quyền xem nội dung học viên." — đúng cho màn học viên và SAI cho
  // màn staff, mà `request()` thì không biết ai đang gọi nó. Câu chữ chuyển sang
  // `lib/messages.ts`, do màn hình chọn (`SPEC-web-ui-staff §6.2`).
  if (res.status === 403) throw new ApiError(403, "forbidden", `Không có quyền với ${path}.`, code, errorDetailsOf(errorBody));
  if (res.status === 404) throw new ApiError(404, "not_found", "Không tìm thấy.", code);
  if (!res.ok) throw new ApiError(res.status, "server", `API trả ${res.status}.`, code);

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    // Proxy trả HTML thay vì JSON là ca thật khi routing sai — phải lỗi RÕ,
    // không để `undefined` chảy xuống UI rồi render chữ "undefined".
    throw new ApiError(res.status, "shape", `${path} không trả JSON hợp lệ.`);
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(res.status, "shape", `${path} trả shape lạ: ${parsed.error.issues[0]?.message ?? "?"}`);
  }
  return parsed.data;
}

export async function getMe(): Promise<MeProfile> {
  return (await request("/v1/me", meResponseSchema)).data;
}

/** Player heartbeat — body dùng snake_case đúng hợp đồng API, URL luôn same-origin để giữ cookie. */
export async function reportLessonVideoProgress(
  cohortId: number,
  lessonId: number,
  body: { video_position_sec: number; video_percent: number },
): Promise<LessonVideoProgress> {
  return (
    await requestJson(
      `/v1/me/cohorts/${encodeURIComponent(String(cohortId))}/lessons/${encodeURIComponent(String(lessonId))}/progress`,
      "POST",
      lessonVideoProgressResponseSchema,
      body,
    )
  ).data;
}

/** `PATCH /v1/me` — chỉ cho chủ tài khoản cập nhật SĐT và danh xưng; response là profile đã được server lưu. */
export async function updateMyProfile(sdt: string | null, danhXung: DanhXung | null): Promise<MeProfile> {
  return (await requestJson("/v1/me", "PATCH", meResponseSchema, { sdt, danh_xung: danhXung })).data;
}

export async function getMyEnrollments(): Promise<MyEnrollment[]> {
  return (await request("/v1/me/enrollments", enrollmentsResponseSchema)).data;
}

/** `GET /v1/cohorts/:cohortId/hoc-bu` — nợ buổi của lớp kèm trạng thái học bù (admin). */
export async function getCohortHocBu(cohortId: string): Promise<HocBuNo[]> {
  return (await request(`/v1/cohorts/${encodeURIComponent(cohortId)}/hoc-bu`, hocBuNoResponseSchema)).data.no_buoi;
}

/** `GET /v1/cohorts/:cohortId/hoc-bu/buoi-bu` — buổi của lớp khác cùng khoá để chọn học bù cho một buổi vắng. */
export async function getHocBuUngVien(cohortId: string, buoiGocId: string): Promise<HocBuUngVien[]> {
  return (
    await request(`/v1/cohorts/${encodeURIComponent(cohortId)}/hoc-bu/buoi-bu?buoi_goc_id=${encodeURIComponent(buoiGocId)}`, hocBuUngVienResponseSchema)
  ).data.buoi;
}

/** `GET /v1/cohorts/:cohortId/hoc-bu/goi-y` — mỗi buổi sắp tới của lớp: học viên lớp khác đang nợ buổi cùng thứ tự bài. */
export async function getHocBuGoiY(cohortId: string): Promise<HocBuGoiY[]> {
  return (await request(`/v1/cohorts/${encodeURIComponent(cohortId)}/hoc-bu/goi-y`, hocBuGoiYResponseSchema)).data.buoi;
}

/** `POST /v1/cohorts/:cohortId/hoc-bu` — `cohortId` là lớp GỐC của học viên. */
export async function xepHocBu(
  cohortId: string,
  body: { enrollment_id: string; buoi_goc_id: string; buoi_bu_id: string },
): Promise<void> {
  await requestJson(`/v1/cohorts/${encodeURIComponent(cohortId)}/hoc-bu`, "POST", hocBuGhiResponseSchema, body);
}

/** `POST /v1/hoc-bu/:id/huy`. */
export async function huyHocBu(id: string): Promise<void> {
  await requestJson(`/v1/hoc-bu/${encodeURIComponent(id)}/huy`, "POST", hocBuGhiResponseSchema, {});
}

/** `POST /v1/enrollments/:id/withdraw` — rút ghi danh `active|suspended` (admin); `reason` đã trim 1–500 ký tự. */
export async function withdrawEnrollment(enrollmentId: string, reason: string): Promise<void> {
  await requestJson(`/v1/enrollments/${encodeURIComponent(enrollmentId)}/withdraw`, "POST", withdrawEnrollmentResponseSchema, { reason });
}

/** Lịch học bù đang hiệu lực của học viên ở lớp gốc `cohortId`. */
export async function getMyHocBu(cohortId: number): Promise<MyHocBu[]> {
  return (await request(`/v1/me/cohorts/${cohortId}/hoc-bu`, myHocBuResponseSchema)).data;
}

export type SubmitKhaoSatBody = {
  nameChoice: "Kèm họ tên" | "Không kèm tên";
  answers: Array<{ questionId: string; value: unknown; otherText?: string }>;
  tuVan?: string | null;
  trichDan?: string | null;
};

export async function getKhaoSat(cohortId: number): Promise<KhaoSat> {
  return (await request(`/v1/cohorts/${encodeURIComponent(String(cohortId))}/khao-sat`, khaoSatResponseSchema)).data;
}

export async function submitKhaoSat(cohortId: number, body: SubmitKhaoSatBody): Promise<void> {
  await requestJson(`/v1/cohorts/${encodeURIComponent(String(cohortId))}/khao-sat`, "POST", z.object({ success: z.literal(true), data: z.union([z.object({ acknowledged: z.literal(true) }), z.object({ response_id: z.string(), submitted_at: z.string() })]) }), body);
}

export async function getKhaoSatResults(cohortId: string): Promise<KhaoSatResults> {
  return (await request(`/v1/cohorts/${encodeURIComponent(cohortId)}/khao-sat/ket-qua`, khaoSatResultsResponseSchema)).data;
}

export async function withdrawKhaoSatQuote(cohortId: string, contactId: string): Promise<void> {
  await requestJson(`/v1/cohorts/${encodeURIComponent(cohortId)}/khao-sat/trich-dan/${encodeURIComponent(contactId)}/rut`, "POST", z.object({ success: z.literal(true), data: z.object({ id: z.string(), rut_at: z.string() }) }));
}

/**
 * R-03 có phân trang keyset. Lát cắt này lấy TẤT CẢ buổi của một lớp — 9 buổi,
 * hữu hạn và nhỏ. Cursor được đi theo cho tới hết thay vì lấy trang đầu rồi coi
 * như xong: lớp dài hơn `limit` mà chỉ đọc trang đầu thì lịch học THIẾU buổi mà
 * không có gì báo.
 */
export async function getCohortSessions(cohortId: number): Promise<CohortSession[]> {
  // Vòng lặp cursor nay ở `fetchAllPages` — MỘT bản dùng chung cho R-03, R-16,
  // R-39. Giữ ba bản sao là giữ ba cơ hội để đúng hai bản, còn bản thứ ba
  // `return` sau trang đầu và không ai biết. Thông điệp cursor-lặp giữ nguyên
  // văn chuỗi cũ.
  return fetchAllPages(
    `/v1/me/cohorts/${cohortId}/sessions`,
    sessionsResponseSchema,
    `Lịch học của lớp ${cohortId}`,
  );
}

/**
 * `GET /v1/me/cohort-sessions/:id` (DR D2, Plan B Task 2) — chi tiết một buổi: đề cương, học liệu,
 * video/recording. KHÁC `getCohortSessions`: `:id` ở đây là id CỦA BUỔI, không phải id của lớp,
 * và route không nhận tham số lớp — server tự suy cohort từ chính buổi (docstring
 * `me.controller.ts::getCohortSessionDetail`).
 *
 * Buổi không tồn tại, hoặc thuộc lớp actor không có enrollment `active` ⇒ `404 NOT_FOUND` — `request()`
 * ném `ApiError` `kind: "not_found"`, màn hình xử như lỗi thường (§6.3), không có nhánh riêng.
 */
export async function getCohortSessionDetail(sessionId: number): Promise<CohortSessionDetail> {
  return (
    await request(
      `/v1/me/cohort-sessions/${encodeURIComponent(String(sessionId))}`,
      cohortSessionDetailResponseSchema,
    )
  ).data;
}

/**
 * `GET /v1/me/cohort-sessions/:id/recording` (T8) — bản ghi cloud Zoom đã chép sang R2 của một buổi. `:id` là id CỦA
 * BUỔI. Mỗi lần gọi ra URL ký mới (~300 giây), nên gọi lại khi trình phát báo URL hết hạn. Người không đủ quyền nhận
 * `403` (`ApiError` `kind: "forbidden"`).
 */
export async function getSessionRecording(sessionId: number): Promise<SessionRecording> {
  return (
    await request(
      `/v1/me/cohort-sessions/${encodeURIComponent(String(sessionId))}/recording`,
      sessionRecordingResponseSchema,
    )
  ).data;
}

/**
 * `GET /v1/cohort-sessions/:id/recording` — như `getSessionRecording` nhưng cho staff (admin, staff của buổi, giảng viên
 * được gán lớp). URL ký `inline`, sống ~300 giây.
 */
export async function getStaffSessionRecording(sessionId: number): Promise<SessionRecording> {
  return (
    await request(`/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/recording`, sessionRecordingResponseSchema)
  ).data;
}

/**
 * `GET /v1/cohort-sessions/:id/recording/downloads` — từng phần có file nào tải được. Chỉ admin và giảng viên được gán
 * lớp; người khác `403` (`ApiError` `kind: "forbidden"`).
 */
export async function getRecordingDownloads(sessionId: number): Promise<RecordingDownloadPart[]> {
  return (
    await request(
      `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/recording/downloads`,
      recordingDownloadsResponseSchema,
    )
  ).data.parts;
}

/**
 * `GET /v1/cohort-sessions/:id/recording/rieng` — file riêng đã chép của buổi (tiếng từng người, timeline, chat, tóm tắt).
 * Chỉ admin và giảng viên được gán lớp; người khác `403` (`ApiError` `kind: "forbidden"`).
 */
export async function getRecordingRieng(sessionId: number): Promise<RecordingRiengFile[]> {
  return (
    await request(
      `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/recording/rieng`,
      recordingRiengResponseSchema,
    )
  ).data.files;
}

/** Link tải một file riêng; cùng cách với `recordingDownloadPath` (API ghi nhật ký rồi chuyển sang URL R2 ký mới). */
export function recordingRiengDownloadPath(sessionId: number, fileId: string): string {
  return `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/recording/rieng/${encodeURIComponent(fileId)}/download`;
}

export type RecordingDownloadKind = "mp4" | "m4a" | "vtt" | "srt";

/**
 * Link tải một file bản ghi. Mở bằng `<a href>` cùng origin: API ghi nhật ký rồi chuyển sang URL R2 ký mới (hoặc trả
 * thẳng file SRT), nên URL ký không bao giờ nằm trong trang.
 */
export function recordingDownloadPath(
  sessionId: number,
  part: number,
  kind: RecordingDownloadKind,
  recordingType?: string,
): string {
  const base = `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/recording/download?part=${encodeURIComponent(String(part))}&kind=${kind}`;
  return recordingType === undefined ? base : `${base}&recording_type=${encodeURIComponent(recordingType)}`;
}

function videoChaptersPath(sessionId: number): string {
  return `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/video-chapters`;
}

/** `GET /v1/cohort-sessions/:id/video-chapters` (T12) — mọi chương của buổi, cả chương đang ẩn, cho màn staff. */
export async function getStaffVideoChapters(sessionId: number): Promise<StaffVideoChapter[]> {
  return (await request(videoChaptersPath(sessionId), staffVideoChaptersResponseSchema)).data;
}

/**
 * `POST /v1/cohort-sessions/:id/video-chapters` — thêm chương, hiện ngay cho học viên. `409 CHAPTER_START_TAKEN` khi buổi
 * đã có chương ở đúng giây đó; `403 NOT_ASSIGNED` khi không được gán lớp (đọc `error.code`, nên dùng `requestJson`).
 */
export async function createVideoChapter(sessionId: number, startSec: number, title: string): Promise<StaffVideoChapter> {
  return (await requestJson(videoChaptersPath(sessionId), "POST", staffVideoChapterResponseSchema, { start_sec: startSec, title })).data;
}

/** `PATCH /v1/cohort-sessions/:id/video-chapters/:chapterId` — sửa giây/tên, hoặc ẩn/hiện chương. */
export async function updateVideoChapter(
  sessionId: number,
  chapterId: string,
  patch: { start_sec?: number; title?: string; visible?: boolean },
): Promise<StaffVideoChapter> {
  return (
    await requestJson(
      `${videoChaptersPath(sessionId)}/${encodeURIComponent(chapterId)}`,
      "PATCH",
      staffVideoChapterResponseSchema,
      patch,
    )
  ).data;
}

function videoCatPath(sessionId: number): string {
  return `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/video-cat`;
}

/** `GET /v1/cohort-sessions/:id/video-cat` — việc cắt đầu/cuối video của buổi; `404` khi buổi không có hồ sơ cắt. */
export async function getVideoCat(sessionId: number): Promise<VideoCat> {
  return (await requestJson(videoCatPath(sessionId), "GET", videoCatResponseSchema)).data;
}

/**
 * `POST /v1/cohort-sessions/:id/video-cat/duyet` — mốc giữ lại (giây trên file gốc), `null` = không cắt đầu đó. Trả việc
 * cắt sau khi ghi. `400 VALIDATION_FAILED` mang `details.ly_do`; `409 INVALID_STATE_TRANSITION` khi trạng thái đã đổi.
 */
export async function duyetVideoCat(sessionId: number, dauGiay: number | null, cuoiGiay: number | null): Promise<VideoCat> {
  const body = { dau_giay: dauGiay, cuoi_giay: cuoiGiay };
  return (await requestJson(`${videoCatPath(sessionId)}/duyet`, "POST", videoCatResponseSchema, body)).data;
}

/**
 * Chữ SRT của một phần bản ghi gốc (route tải cho staff, API ghi nhật ký mỗi lần gọi). `404` khi phần đó không có phụ đề.
 */
export async function getRecordingSrt(sessionId: number, part: number): Promise<string> {
  const path = recordingDownloadPath(sessionId, part, "srt");
  let res: Response;
  try {
    res = await fetch(path, { cache: "no-store" });
  } catch (err) {
    throw new ApiError(0, "network", `Không gọi được ${path}: ${String(err)}`);
  }
  if (!res.ok) throw new ApiError(res.status, res.status === 404 ? "not_found" : "server", `API trả ${res.status}.`);
  return res.text();
}

/** Đường dẫn transcript (WebVTT) của một phần bản ghi — dùng cho cả `<track src>` lẫn `getSessionTranscript`. */
export function sessionTranscriptPath(sessionId: number, part: number): string {
  return `/v1/me/cohort-sessions/${encodeURIComponent(String(sessionId))}/transcript?part=${encodeURIComponent(String(part))}`;
}

/**
 * `GET /v1/me/cohort-sessions/:id/transcript?part=N` (T9) — NỘI DUNG WebVTT (không phải JSON envelope) của một phần
 * bản ghi. `404` (`TRANSCRIPT_NOT_READY`) nghĩa là chưa có chữ; `403` là không ghi danh lớp. Cả hai là `ApiError`.
 */
export async function getSessionTranscript(sessionId: number, part: number): Promise<string> {
  const path = sessionTranscriptPath(sessionId, part);
  let res: Response;
  try {
    res = await fetch(path, { headers: { Accept: "text/vtt" }, cache: "no-store" });
  } catch (err) {
    throw new ApiError(0, "network", `Không gọi được ${path}: ${String(err)}`);
  }
  if (res.status === 401) throw new ApiError(401, "unauthorized", "Chưa đăng nhập.");
  if (res.status === 403) throw new ApiError(403, "forbidden", `Không có quyền với ${path}.`);
  if (res.status === 404) throw new ApiError(404, "not_found", "Chưa có transcript.");
  if (!res.ok) throw new ApiError(res.status, "server", `API trả ${res.status}.`);
  return res.text();
}

/**
 * Đăng xuất — Better Auth mount ở cùng origin.
 *
 * NÉM LỖI KHI KHÔNG THÀNH CÔNG, có chủ đích. Bản đầu chỉ `await fetch(...)` rồi
 * thôi: mạng hỏng thì promise reject vào hư không, còn máy chủ trả 4xx/5xx thì
 * hàm vẫn **resolve như thể đã đăng xuất**. Chỗ gọi liền `router.replace(
 * "/dang-nhap")` ⇒ người dùng bị đưa tới trang đăng nhập trong khi **phiên vẫn
 * còn sống** — trang đó thấy có phiên lại đá về, thành vòng lặp, và không chỗ
 * nào nói cho họ biết chuyện gì đang xảy ra. Review độc lập 2026-09-08 bắt.
 *
 * Ném lỗi ở đây để chỗ gọi BUỘC phải quyết định: điều hướng CHỈ khi thành công.
 */
export async function signOut(): Promise<void> {
  let res: Response;
  try {
    res = await fetch("/api/auth/sign-out", { method: "POST" });
  } catch (err) {
    throw new ApiError(0, "network", `Không gọi được máy chủ để đăng xuất: ${String(err)}`);
  }
  if (!res.ok) {
    throw new ApiError(res.status, "server", `Đăng xuất chưa thành công (máy chủ trả ${res.status}).`);
  }
}

/**
 * Đi hết cursor của một route danh sách keyset, gom về một mảng.
 *
 * MỌI ROUTE DANH SÁCH CẦN ĐỦ HẾT DÙNG CHUNG VÒNG LẶP NÀY (R-03, R-16, R-26, R-39), và cái bẫy
 * ở đây là loại "hỏng âm thầm": dừng ở trang đầu thì danh sách THIẾU mà không có
 * gì báo — không lỗi, không đỏ, chỉ là vài lớp/vài buổi/vài khoá biến mất. Mỗi bản
 * sao của vòng lặp là thêm một cơ hội để một bản `return` sớm.
 *
 * Chốt chặn theo CURSOR LẶP, không theo số trang (`SPEC-web-ui §4.4`): trần số
 * trang là một con số đoán và sẽ báo LỖI GIẢ cho một lớp dài hợp lệ. Rủi ro thật
 * là "cursor không tiến" (server trả lại cursor cũ, hoặc A→B→A).
 */
async function fetchAllPages<T>(
  basePath: string,
  schema: z.ZodType<{ success: true; next_cursor: string | null; data: T[] }>,
  moTa: string,
): Promise<T[]> {
  const all: T[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;

  for (;;) {
    // Không có nhánh `?` vs `&`: mọi route dùng hàm này (R-03/R-16/R-26/R-39) đều
    // KHÔNG mang query string nào khác. Cần query string thật thì thêm cùng ca
    // nghiệm thu, đừng dựng sẵn.
    const qs: string = cursor === null ? "" : `?cursor=${encodeURIComponent(cursor)}`;
    const res = await request(`${basePath}${qs}`, schema);
    all.push(...res.data);

    if (res.next_cursor === null) return all;

    if (seen.has(res.next_cursor)) {
      throw new ApiError(200, "server", `${moTa}: máy chủ trả cursor lặp lại — dừng để không lặp vô hạn.`);
    }
    seen.add(res.next_cursor);
    cursor = res.next_cursor;
  }
}

/**
 * R-16 — danh sách lớp của staff. Admin thấy mọi lớp; trainer/mentor chỉ thấy
 * lớp mình có `trainer_assignments`.
 *
 * ĐI HẾT CURSOR, có chủ đích: `DEFAULT_LIMIT = 20` ở server, nên admin có hơn 20
 * lớp mà chỉ đọc trang đầu sẽ mất lớp ở trang sau **mà không có gì báo** (S-21).
 * Màn chi tiết còn dựa vào đây để tìm metadata lớp, nên dừng sớm ở đó sẽ hiện
 * thành "không thấy lớp" — báo sai lý do (S-25).
 */
export async function getStaffCohorts(): Promise<StaffCohort[]> {
  return fetchAllPages("/v1/staff/cohorts", staffCohortsResponseSchema, "Danh sách lớp");
}

export async function setCohortZaloGroupInviteUrl(cohortId: string, zalo_group_invite_url: string | null): Promise<void> {
  await requestJson(
    `/v1/cohorts/${encodeURIComponent(cohortId)}/zalo-group-invite-url`,
    "PATCH",
    z.object({ success: z.literal(true), data: z.object({ zalo_group_invite_url: z.string().nullable() }) }),
    { zalo_group_invite_url },
  );
}

export async function setCohortHoiBeThong(cohortId: string, cho_phep_hoi_be_thong: boolean): Promise<void> {
  await requestJson(
    `/v1/cohorts/${encodeURIComponent(cohortId)}/hoi-be-thong`,
    "PATCH",
    z.object({ success: z.literal(true), data: z.object({ cho_phep_hoi_be_thong: z.boolean() }) }),
    { cho_phep_hoi_be_thong },
  );
}

/** Sửa hạn nộp một buổi; `null` xoá hạn. `assignment_deadline` là ISO-8601 có offset. */
export async function setSessionAssignmentDeadline(sessionId: number, assignment_deadline: string | null): Promise<void> {
  await requestJson(
    `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/assignment-deadline`,
    "PATCH",
    z.object({
      success: z.literal(true),
      data: z.object({ id: z.string(), session_date: z.string(), assignment_deadline: z.string().nullable() }),
    }),
    { assignment_deadline },
  );
}

/** Bật/tắt việc bài tập của buổi tính vào điều kiện cấp chứng nhận. */
export async function setSessionBaiTapBatBuoc(sessionId: number, bat_buoc: boolean): Promise<void> {
  await requestJson(
    `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/bai-tap-bat-buoc`,
    "PATCH",
    z.object({
      success: z.literal(true),
      data: z.object({ id: z.string(), bai_tap_bat_buoc: z.boolean() }),
    }),
    { bat_buoc },
  );
}

/** R-39 — lịch buổi của một lớp, góc nhìn staff. Đi hết cursor (S-10). */
export async function getStaffCohortSessions(cohortId: string): Promise<StaffCohortSession[]> {
  return fetchAllPages(
    `/v1/staff/cohorts/${encodeURIComponent(cohortId)}/sessions`,
    staffCohortSessionsResponseSchema,
    `Lịch buổi của lớp ${cohortId}`,
  );
}

/** Nhân sự đã được phân công ở lớp; mọi staff được gán có thể đọc. */
export async function getCohortStaffRoster(cohortId: string): Promise<CohortStaffRoster[]> {
  return (await requestJson(
    `/v1/cohorts/${encodeURIComponent(cohortId)}/staff`,
    "GET",
    cohortStaffRosterResponseSchema,
  )).data;
}

/** Ứng viên chưa thuộc lớp; API tự chặn mọi actor không phải quản trị viên. */
export async function getCohortStaffCandidates(cohortId: string): Promise<CohortStaffCandidate[]> {
  return (await requestJson(
    `/v1/cohorts/${encodeURIComponent(cohortId)}/staff/candidates`,
    "GET",
    cohortStaffCandidatesResponseSchema,
  )).data;
}

export async function addCohortStaff(
  cohortId: string,
  body: { trainer_id: string; role: "trainer" | "mentor" },
): Promise<void> {
  await requestJson(
    `/v1/cohorts/${encodeURIComponent(cohortId)}/trainers`,
    "POST",
    z.object({ success: z.literal(true), data: z.object({ created: z.boolean() }) }),
    body,
  );
}

export async function removeCohortStaff(cohortId: string, userId: string): Promise<void> {
  await requestJson(
    `/v1/cohorts/${encodeURIComponent(cohortId)}/trainers/${encodeURIComponent(userId)}`,
    "DELETE",
    z.object({ success: z.literal(true), data: z.object({ removed: z.boolean() }) }),
  );
}

export async function getCohortStaffDefaults(cohortId: string): Promise<CohortStaffDefaults> {
  return (await requestJson(
    `/v1/cohorts/${encodeURIComponent(cohortId)}/staffing-defaults`,
    "GET",
    cohortStaffDefaultsResponseSchema,
  )).data;
}

export async function setCohortStaffDefaults(cohortId: string, body: CohortStaffDefaults): Promise<void> {
  await requestJson(
    `/v1/cohorts/${encodeURIComponent(cohortId)}/staffing-defaults`,
    "PUT",
    cohortStaffDefaultsResponseSchema,
    body,
  );
}

export async function applyCohortStaffDefaults(cohortId: string): Promise<number> {
  return (await requestJson(
    `/v1/cohorts/${encodeURIComponent(cohortId)}/staffing-defaults/apply`,
    "POST",
    z.object({ success: z.literal(true), data: z.object({ applied: z.number().int().nonnegative() }) }),
  )).data.applied;
}

export async function setSessionStaff(
  sessionId: number,
  role: "lead" | "assistant" | "technician",
  userId: string | null,
): Promise<void> {
  await requestJson(
    `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/staff/${role}`,
    "PUT",
    sessionStaffingResponseSchema,
    { user_id: userId },
  );
}

/**
 * Nút "Bắt đầu dạy" có hiện không và phòng mở từ lúc nào (`.ai/DC-zoom-buoc-1.md` QĐ6). 403 khi người gọi
 * không phụ trách buổi này: chỗ gọi coi như "không có nút", không phải lỗi.
 */
export async function getSessionHostState(sessionId: number): Promise<SessionHostState> {
  return (await requestJson(
    `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/host-state`,
    "GET",
    sessionHostStateResponseSchema,
  )).data;
}

/** R-18 — các bài đang chờ chấm của một lớp; server mặc định lọc `submitted`. */
export async function getStaffCohortSubmissions(cohortId: string): Promise<StaffCohortSubmission[]> {
  return fetchAllPages(
    `/v1/staff/cohorts/${encodeURIComponent(cohortId)}/submissions`,
    staffCohortSubmissionsResponseSchema,
    `Bài cần chấm của lớp ${cohortId}`,
  );
}

/** R-22 — tiến độ và học viên chưa nộp của một lớp staff. */
export async function getStaffCohortProgress(cohortId: string): Promise<StaffCohortProgress> {
  return (await request(
    `/v1/staff/cohorts/${encodeURIComponent(cohortId)}/progress`,
    staffCohortProgressResponseSchema,
  )).data;
}

/** R-46 — "Đã nhắn Bé Thông x/y" của một lớp (trainer đúng lớp, admin). */
export async function getCohortZaloLinkStatus(cohortId: string): Promise<ZaloLinkStatus> {
  return (await request(
    `/v1/staff/cohorts/${encodeURIComponent(cohortId)}/zalo-link-status`,
    zaloLinkStatusResponseSchema,
  )).data;
}

/** Khung "Sẵn sàng khai giảng" của một lớp (quản trị). */
export async function getCohortSanSangKhaiGiang(cohortId: string): Promise<SanSangKhaiGiang> {
  return (await request(
    `/v1/cohorts/${encodeURIComponent(cohortId)}/san-sang-khai-giang`,
    sanSangKhaiGiangResponseSchema,
  )).data;
}

/** Gửi email nhắc học viên chưa nhắn Bé Thông (admin). */
export async function sendZaloLinkReminders(cohortId: string): Promise<{ queued: number; skipped_recent: number }> {
  return (await requestJson(
    `/v1/staff/cohorts/${encodeURIComponent(cohortId)}/zalo-link-reminders`,
    "POST",
    z.object({ success: z.literal(true), data: z.object({ queued: z.number().int(), skipped_recent: z.number().int() }) }),
  )).data;
}

/** Staff-only confirmation for a released lesson whose completion policy is manual. */
export async function completeManualLessonProgress(
  cohortId: string,
  lessonId: string,
  enrollmentId: string,
): Promise<void> {
  await requestJson(
    `/v1/cohorts/${encodeURIComponent(cohortId)}/lessons/${encodeURIComponent(lessonId)}/progress/${encodeURIComponent(enrollmentId)}/complete`,
    "POST",
    manualLessonCompletionResponseSchema,
  );
}

/** R-19 — chi tiết bài nộp cho góc nhìn giảng viên. */
export async function getStaffSubmission(submissionId: string): Promise<StaffSubmission> {
  return (await request(`/v1/staff/submissions/${encodeURIComponent(submissionId)}`, staffSubmissionResponseSchema)).data;
}

/** `POST /v1/submissions/:id/review` — body khớp DTO `.strict()` của API. */
export async function reviewSubmission(
  submissionId: string,
  body: { status: "passed" | "needs_revision"; feedbackText: string; score?: string },
): Promise<void> {
  await requestJson(
    `/v1/submissions/${encodeURIComponent(submissionId)}/review`,
    "POST",
    reviewSubmissionResponseSchema,
    body,
  );
}

/** `POST /v1/submissions/:id/ai-doc-giup` — bản soi bài cho giảng viên, không body. */
export async function aiDocGiup(submissionId: string): Promise<AiDocGiupResult> {
  return (await requestJson(`/v1/submissions/${encodeURIComponent(submissionId)}/ai-doc-giup`, "POST", aiDocGiupResponseSchema)).data;
}

/**
 * Gửi lệnh GET/POST/PUT và ĐỌC ĐƯỢC `error.code`.
 *
 * ── VÌ SAO KHÔNG DÙNG LẠI `request()` ──
 *
 * Cùng `request()`, hàm này đọc body trước khi phân loại lỗi để giữ được
 * `error.code`. Phần riêng ở đây là serialise lệnh ghi và kiểm shape response.
 *
 * `method` THÊM ở Plan F Task 5 (`requestPost` cũ đổi tên) — màn staff QR check-in cần đọc
 * `error.code` của HAI route `GET` (`.../check-in/code` có thể trả `409 CHECKIN_NOT_OPENED`,
 * `.../check-in/attendees` có thể trả `403 NOT_ASSIGNED`), và lệnh `PUT .../location` cần đọc
 * `error.code` của `400 INVALID_LOCATION_MAP_URL`/`VALIDATION_FAILED` — cùng lý do hệt bảy chỗ gọi
 * `POST` đã có, không phải nhu cầu mới. Không đổi hành vi bảy chỗ gọi cũ: mọi lời gọi đó vẫn truyền
 * `"POST"` y hệt mặc định trước đây.
 *
 * `requestBody` TUỲ CHỌN — thêm ở Task 2 cho `setSessionRecording` (`{ url }`). Không đổi hành vi
 * của chỗ gọi cũ (`releaseCohortSession`): thiếu `requestBody` thì fetch y hệt bản trước, không có
 * `Content-Type` hay phần thân nào được gửi thêm. Đặt tên khác `body` có chủ đích — biến cục bộ
 * bên dưới đọc THÂN RESPONSE, trùng tên với tham số THÂN REQUEST là mời đọc nhầm cái này thành cái kia.
 *
 * `opts.signal` TUỲ CHỌN (D30, `.ai/DR-web-hoc-vien-v1.md` §10) — cho `putAssignmentDraft`: chỗ gọi
 * (`AssignmentSection`) cần HUỶ một `PUT` nháp đang bay khi nó treo quá 3 giây lúc đang chờ để nộp
 * bài, không để một lượt lưu nháp chậm làm nộp bài treo theo. Không đổi hành vi của MỌI chỗ gọi cũ
 * (không truyền `opts`) — `fetch` nhận `signal: undefined` y hệt không khai gì.
 */
export async function requestJson<T>(
  path: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  schema: z.ZodType<T>,
  requestBody?: Record<string, unknown> | FormData,
  opts?: { signal?: AbortSignal },
): Promise<T> {
  const multipart = requestBody instanceof FormData;
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers:
        requestBody === undefined
          ? { Accept: "application/json" }
          : multipart
            ? { Accept: "application/json" }
          : { Accept: "application/json", "Content-Type": "application/json" },
      // Browser tự thêm Content-Type kèm boundary cho FormData. Tự đặt
      // multipart/form-data ở đây sẽ làm mất boundary và server không đọc được file.
      body: requestBody === undefined ? undefined : multipart ? requestBody : JSON.stringify(requestBody),
      cache: "no-store",
      signal: opts?.signal,
    });
  } catch (err) {
    // `AbortController.abort()` (D30) — đây là HUỶ CHỦ Ý, KHÔNG PHẢI lỗi mạng thật, nên KHÔNG bọc
    // thành `ApiError` (chỗ gọi cần phân biệt bằng `isAbortError` để không hiện "Chưa lưu được — thử
    // lại." cho một lượt lưu nháp bị huỷ có chủ đích).
    if (isAbortError(err)) throw err;
    throw new ApiError(0, "network", `Không gọi được ${path}: ${String(err)}`);
  }

  // Đọc body TRƯỚC mọi nhánh ném. Body không phải JSON (proxy trả HTML) thì để
  // `undefined` chảy xuống — `errorCodeOf` trả `null` và các nhánh dưới vẫn chạy
  // đúng theo mã trạng thái. Không nuốt thành lỗi shape ở đây: 409 vẫn phải là 409.
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  const code = errorCodeOf(body);

  if (res.status === 401) throw new ApiError(401, "unauthorized", "Chưa đăng nhập.", code);
  if (res.status === 403) throw new ApiError(403, "forbidden", `Không có quyền với ${path}.`, code, errorDetailsOf(body));
  if (res.status === 404) throw new ApiError(404, "not_found", `Không tìm thấy: ${path}.`, code);
  if (!res.ok) throw new ApiError(res.status, "server", `API trả ${res.status}.`, code, errorDetailsOf(body), errorMessageOf(body));

  if (body === undefined) throw new ApiError(res.status, "shape", `${path} không trả JSON hợp lệ.`);

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(res.status, "shape", `${path} trả shape lạ: ${parsed.error.issues[0]?.message ?? "?"}`);
  }
  return parsed.data;
}

/**
 * Mở buổi bằng tay — đường DỰ PHÒNG, không phải đường chính (cron
 * `session_release` mới là đường chính, `SPEC-web-ui-staff §2` Q3 hệ quả 1).
 *
 * KHÔNG trả gì cho màn hình dùng, có chủ đích: §5.3 bước 3 bắt **tải lại danh
 * sách từ server** sau khi mở, thay vì tự lật `is_released` ở client. Trả về
 * `void` để chỗ gọi KHÔNG THỂ dùng response làm nguồn hiển thị — sự thật thứ hai
 * lệch đi thì không có gì báo. Response vẫn được Zod kiểm ở biên (§9.2).
 */
export async function releaseCohortSession(sessionId: number): Promise<void> {
  await requestJson(
    `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/release`,
    "POST",
    releaseSessionResponseSchema,
  );
}

/**
 * `POST /v1/cohort-sessions/:id/recording` (DR D4, Plan B Task 2) — staff dán link YouTube
 * recording cho buổi đã kết thúc. `academic_admin`/`super_admin` mọi lớp; `trainer`/`mentor` chỉ
 * lớp được gán — cả hai lỗi phân quyền đó cùng ra `ApiError kind: "forbidden"`, màn hình chọn câu.
 *
 * Trả `void`, CÙNG kỷ luật `releaseCohortSession`: KHÔNG dùng response để vẽ màn — chỗ gọi phải
 * `reload()` R-39 để đọc lại `meeting_recording_id` từ server, không tự lật state ở client.
 *
 * `error.code` đọc được nguyên vẹn (409 `SESSION_NOT_ENDED`, 400 `UNSUPPORTED_RECORDING_URL`) —
 * đúng lý do dùng `requestJson` (đọc body trước khi phân loại) thay vì `request()`.
 */
export async function setSessionRecording(sessionId: number, url: string): Promise<void> {
  await requestJson(
    `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/recording`,
    "POST",
    setSessionRecordingResponseSchema,
    { url },
  );
}

/**
 * `PUT /v1/cohort-sessions/:id/location` (DR D16, Plan F Task 5) — staff sửa/xoá địa điểm buổi
 * offline/hybrid. Cùng luật quyền `setSessionRecording`: AA/SA mọi lớp; trainer/mentor chỉ lớp
 * được gán — cả hai lỗi phân quyền ra `ApiError kind: "forbidden"`.
 *
 * `body` là ĐÚNG MỘT trong hai hình `normalizeSessionLocationInput` (`cohorts.types.ts:387`) chấp
 * nhận: `{name, address, map_url}` cả ba non-null (set) hoặc cả ba `null` (clear, D16 "đổi được").
 * Chỗ gọi (`SessionLocationForm`) chịu trách nhiệm không gửi hình lai — server vẫn kiểm lại
 * (`400 VALIDATION_FAILED`) nếu chỗ gọi gửi sai.
 *
 * Trả `void` nhưng KHÁC kỷ luật `setSessionRecording`/`releaseCohortSession` — quyết định GIỮ
 * NGUYÊN sau remediation F-INT-REM2 dù lý do ban đầu ("R-39 không mang field `location`") đã hết
 * (R-39 nay trả field này, `staffCohortSessionSchema`). Lý do MỚI: `SessionLocationForm` chỉ đọc
 * `session.location` (từ R-39, qua prop) ở LẦN MOUNT ĐẦU, không đồng bộ lại theo mỗi lượt
 * `StaffSessionsScreen` tải lại danh sách — gọi `reload()` ở đây rồi để nó ghi đè state cục bộ mỗi
 * lần lưu sẽ mất chữ đang gõ dở nếu một lượt tải nền chen vào giữa (S-06). `SessionLocationForm` tự
 * giữ giá trị vừa gửi thành công ở state cục bộ thay vì tải lại từ danh sách.
 */
export async function setStaffSessionLocation(
  sessionId: number,
  body: { name: string | null; address: string | null; map_url: string | null },
): Promise<void> {
  await requestJson(
    `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/location`,
    "PUT",
    setSessionLocationResponseSchema,
    body,
  );
}

/**
 * `POST /v1/cohort-sessions/:id/check-in/open` (DR D17, Plan F Task 5) — staff mở màn check-in.
 * Cùng luật quyền `setSessionRecording`. Idempotent phía server (sinh `checkin_secret` CHỈ khi
 * chưa có — "mở lại" không đổi mã đang chiếu), nên `SessionCheckin` gọi lại an toàn mỗi lần bấm
 * "Mở check-in", kể cả khi đã mở từ trước.
 *
 * Trả `void` — response không mang gì màn QR cần vẽ (`checkinOpenedAt` không hiện ở đâu); bước kế
 * tiếp luôn là gọi `getStaffCheckinCode`.
 */
export async function openStaffCheckin(sessionId: number): Promise<void> {
  await requestJson(
    `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/check-in/open`,
    "POST",
    openCheckinResponseSchema,
  );
}

/**
 * `GET /v1/cohort-sessions/:id/check-in/code` (DR D17, Plan F Task 5) — mã hiện tại + hạn, để staff
 * dựng URL QR (`<origin>/check-in/<sessionId>?t=<code>`, cùng URL `CheckInScreen` phía học viên
 * đọc). `SessionCheckin` gọi lại mỗi ~25 giây — ngắn hơn cửa sổ 30 giây của mã (`CHECKIN_WINDOW_SECONDS`,
 * `cohorts.types.ts:750`) để mã hiện trên màn hình staff không bao giờ hết hạn giữa hai lượt tải.
 *
 * Dùng `requestJson` (đọc body TRƯỚC khi phân loại) — KHÁC mọi route `GET` khác của file này —
 * vì `409 CHECKIN_NOT_OPENED` (staff chưa từng bấm "Mở check-in", hoặc gọi `code` trước khi `open`
 * kịp chạy xong) cần `error.code` để `SessionCheckin` hiện đúng câu, không phải câu lỗi hệ thống
 * chung của `request()`.
 */
export async function getStaffCheckinCode(sessionId: number): Promise<CheckinCode> {
  return (
    await requestJson(
      `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/check-in/code`,
      "GET",
      checkinCodeResponseSchema,
    )
  ).data;
}

/**
 * `GET /v1/cohort-sessions/:id/check-in/attendees` (DR D17, Plan F Task 5) — số + tên người đã
 * check-in, để staff so với số người trong phòng (D17: mã QR không chặn được gửi ảnh trực tiếp).
 * `SessionCheckin` gọi cùng nhịp `getStaffCheckinCode`.
 *
 * `requestJson` (không phải `request()`) cùng lý do `getStaffCheckinCode`: quyền ở route này CÙNG
 * predicate `isTrainerAssignedToCohort`, nên `403 NOT_ASSIGNED` cần đọc được `error.code` y hệt.
 */
export async function getStaffCheckinAttendees(sessionId: number): Promise<CheckinAttendees> {
  return (
    await requestJson(
      `/v1/cohort-sessions/${encodeURIComponent(String(sessionId))}/check-in/attendees`,
      "GET",
      checkinAttendeesResponseSchema,
    )
  ).data;
}

/**
 * Số thông báo CHƯA ĐỌC cho chuông trên `AppShell` (D9, R-08). `limit=1` vì
 * chuông chỉ cần `unread_count` — server tính số này ĐỘC LẬP với trang hiện
 * tại, nên không cần tải nhiều dòng chỉ để đọc một con số.
 *
 * Ném `ApiError` như mọi hàm `request()` khác — đây KHÔNG phải chỗ nuốt lỗi.
 * `AppShell` (chỗ gọi DUY NHẤT) mới là nơi nuốt: giữ badge ẩn thay vì dựng
 * `ErrorState` cho một con số ở góc header, cùng triết lý dung sai của `ShellLayout` với `/v1/me`.
 */
export async function getUnreadNotificationCount(): Promise<number> {
  const res = await request("/v1/me/notifications?limit=1", notificationsResponseSchema);
  return res.unread_count;
}

/**
 * R-08 `GET /v1/me/notifications` (DR D7, Plan B Task 5) — TOÀN BỘ item cho trang `/thong-bao`,
 * KHÔNG chỉ `unread_count` (khác `getUnreadNotificationCount` ở trên — CÙNG route thật, khác chỗ
 * cần bao nhiêu dữ liệu từ nó).
 *
 * `limit=50` MỘT TRANG mỗi lượt gọi, KHÔNG đi hết cursor qua `fetchAllPages` — khác
 * `getCohortSessions`/`getStaffCohorts`/`getStaffCohortSessions`. Ba danh sách đó HỮU HẠN theo một
 * lớp/một người (vài chục dòng cùng lắm); thông báo TÍCH LUỸ MÃI theo thời gian sống của tài khoản,
 * nên "đi hết cursor NGAY LÚC MỞ TRANG" vẫn sai (tải toàn bộ lịch sử mỗi lần mở trang, không có gì
 * chặn lại).
 *
 * ⚠️ SỬA Ở REVIEW REMEDIATION B-T5-rem (finding "Blocking" — bản đầu KHÔNG trả `next_cursor` ra
 * ngoài, và trang chỉ gọi hàm này ĐÚNG MỘT LẦN lúc tải: lịch sử quá 50 dòng trở nên KHÔNG BAO GIỜ
 * đọc được, không có gì báo lỗi, cũng không có nút nào để đi tiếp). Hàm này giờ nhận `cursor` TUỲ
 * CHỌN và trả `nextCursor` — component (`NotificationList`) tự quyết định gọi lại với cursor đó khi
 * người dùng bấm "Xem thêm" (`lib/api.ts` không tự vòng lặp cursor ở đây, khác `fetchAllPages`, vì
 * mục đích khác nhau: `fetchAllPages` gom TOÀN BỘ về một mảng cho một danh sách hữu hạn; ở đây MỘT
 * LƯỢT GỌI = MỘT TRANG người dùng thấy, để UI có chỗ hiện "Đang tải…"/dừng khi hết).
 */
export async function getMyNotifications(
  cursor?: string | null,
): Promise<{ notifications: MyNotification[]; unreadCount: number; nextCursor: string | null }> {
  const qs = cursor === undefined || cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
  const res = await request(`/v1/me/notifications?limit=50${qs}`, notificationsResponseSchema);
  return { notifications: res.data, unreadCount: res.unread_count, nextCursor: res.next_cursor };
}

/**
 * `POST /v1/me/notifications/:id/read` (DR D7, Plan B Task 5) — đánh dấu MỘT thông báo của actor đã
 * đọc. Của actor ⇒ `200` (idempotent kể cả đã đọc từ trước). Không phải của mình / không tồn tại ⇒
 * `404 NOT_FOUND`, `requestJson` ném `ApiError kind: "not_found"` như mọi lỗi 404 khác.
 *
 * `requestJson` KHÔNG truyền `requestBody` — cùng khuôn `releaseCohortSession`: route này không
 * nhận thân request, chỉ `:id` trên đường dẫn. Trả `void` (component chọn đọc `read_at` từ RESPONSE
 * hay tải lại danh sách — Task 5 dùng cách sau, cùng kỷ luật `releaseCohortSession`).
 */
export async function markNotificationRead(id: number): Promise<void> {
  await requestJson(
    `/v1/me/notifications/${encodeURIComponent(String(id))}/read`,
    "POST",
    markNotificationReadResponseSchema,
  );
}

/**
 * `POST /v1/me/notifications/read-all` (DR D7, Plan B Task 5) — đánh dấu TOÀN BỘ thông báo chưa đọc
 * của actor. Trả `void`, CÙNG kỷ luật `releaseCohortSession`/`setSessionRecording`: KHÔNG dùng
 * response để vẽ màn — chỗ gọi phải `reload()` để đọc lại danh sách + `unread_count` từ server.
 */
export async function markAllNotificationsRead(): Promise<void> {
  await requestJson("/v1/me/notifications/read-all", "POST", markAllNotificationsReadResponseSchema);
}

/**
 * R-06 `GET /v1/me/assignments/:id/submissions` (DR D6, Plan B Task 3) — toàn bộ attempt (mọi lần
 * nộp) của actor cho MỘT assignment, kèm điểm/nhận xét nếu đã chấm.
 *
 * KHÔNG đi hết cursor (khác `getCohortSessions`/`getStaffCohorts`/`getStaffCohortSessions`): route
 * này LUÔN trả `next_cursor: null` (`me.controller.ts::listMyAssignmentSubmissions` không phân
 * trang — một actor không thể có hàng nghìn lần nộp cho MỘT assignment), nên một lượt gọi là đủ;
 * đi qua `fetchAllPages` ở đây chỉ thêm một request thừa không bao giờ tiến cursor.
 *
 * `:id` là id của `assignments` — assignment không thuộc lớp actor (hoặc không tồn tại) ⇒
 * `404 ASSIGNMENT_NOT_FOUND`, `request()` ném `ApiError kind: "not_found"` như mọi route đọc khác.
 */
/**
 * D20 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) — `cohortId` BẮT BUỘC (không còn optional):
 * một học viên có thể có hai enrollment active cùng giáo trình (một lớp live, một lớp tự học),
 * route server `?cohort_id=` mới thêm để hết đoán lớp nào. Web LUÔN biết `cohortId` từ URL
 * (`/lop-cua-toi/:cohortId/...`) tại chỗ gọi hàm này — không có ca hợp lệ nào thiếu giá trị.
 */
export async function getAssignmentSubmissions(
  assignmentId: number,
  cohortId: number,
): Promise<SubmissionHistoryItem[]> {
  return (
    await request(
      `/v1/me/assignments/${encodeURIComponent(String(assignmentId))}/submissions?cohort_id=${encodeURIComponent(String(cohortId))}`,
      submissionHistoryResponseSchema,
    )
  ).data;
}

/**
 * R-05 `GET /v1/me/assignments` (DR D6, Plan B Task 4) — mọi bài tập của lớp `cohortId` thuộc về
 * actor (Home "việc cần làm tiếp theo" + trang `/bai-tap`).
 *
 * KHÔNG đi qua `fetchAllPages` (khác `getCohortSessions`/`getStaffCohorts`/`getStaffCohortSessions`)
 * — cùng lý do `getAssignmentSubmissions`: `me.controller.ts::listMyAssignments` LUÔN trả
 * `next_cursor: null` (route này không phân trang), một lượt gọi là đủ.
 *
 * `?status=` KHÔNG được truyền — cả Home lẫn trang Bài tập đều cần TOÀN BỘ bài của lớp để tự phân
 * hạng (`lib/todo.ts`) / tự hiện huy hiệu (`lib/assignment-status.ts`), lọc phía server chỉ hợp cho
 * một màn cần ĐÚNG một trạng thái — chưa có màn nào ở Plan B cần vậy.
 */
export async function getMyAssignments(cohortId: number): Promise<MyAssignment[]> {
  return (
    await request(
      `/v1/me/assignments?cohort_id=${encodeURIComponent(String(cohortId))}`,
      myAssignmentsResponseSchema,
    )
  ).data;
}

/** Must outlive the API's 55-second agy/Claude question deadline. */
export const ASSISTANT_MESSAGE_TIMEOUT_MS = 60_000;

/** `workspace: "staff"` gửi tới Bé Thông của workspace giảng viên (`/v1/me/assistant/staff/messages`,
 * chỉ văn bản, server tự lọc lớp theo vai trò). */
export type SendAssistantMessageOptions = { readonly file?: File; readonly signal?: AbortSignal; readonly workspace?: "staff" };

export async function sendAssistantMessage(
  message: string,
  { file, signal, workspace }: SendAssistantMessageOptions = {},
): Promise<AssistantMessage> {
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", abortFromCaller, { once: true });
  const timer = setTimeout(() => controller.abort(), ASSISTANT_MESSAGE_TIMEOUT_MS);
  try {
    const body = file === undefined ? { message } : (() => {
      const form = new FormData();
      form.set("message", message);
      form.set("file", file);
      return form;
    })();
    const path = workspace === "staff" ? "/v1/me/assistant/staff/messages" : "/v1/me/assistant/messages";
    return (await requestJson(path, "POST", assistantMessageResponseSchema, body, { signal: controller.signal })).data;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}

/** Luồng lịch sử Bé Thông: học viên (`/v1/me/assistant/sessions`, R-42/R-43) hoặc workspace giảng viên
 * (`/v1/me/assistant/staff/sessions`). Hai luồng tách nhau ở server. */
export type AssistantWorkspace = "hoc_vien" | "staff";

function assistantSessionsPath(workspace: AssistantWorkspace): string {
  return workspace === "staff" ? "/v1/me/assistant/staff/sessions" : "/v1/me/assistant/sessions";
}

/** Các phiên hội thoại của chính người dùng trong `workspace`, mới nhất trước. */
export async function listAssistantSessions(signal?: AbortSignal, workspace: AssistantWorkspace = "hoc_vien"): Promise<AssistantSessionSummary[]> {
  return (await requestJson(assistantSessionsPath(workspace), "GET", assistantSessionsResponseSchema, undefined, { signal })).data
    .sessions;
}

/** Các lượt của một phiên trong `workspace`, cũ → mới. */
export async function getAssistantSession(id: string, signal?: AbortSignal, workspace: AssistantWorkspace = "hoc_vien"): Promise<AssistantSessionDetail> {
  return (
    await requestJson(
      `${assistantSessionsPath(workspace)}/${encodeURIComponent(id)}`,
      "GET",
      assistantSessionDetailResponseSchema,
      undefined,
      { signal },
    )
  ).data;
}

/** Xoá một phiên của chính người dùng trong `workspace` (phiên học viên: mọi kênh). */
export async function deleteAssistantSession(id: string, workspace: AssistantWorkspace = "hoc_vien"): Promise<void> {
  await requestJson(
    `${assistantSessionsPath(workspace)}/${encodeURIComponent(id)}`,
    "DELETE",
    deleteAssistantSessionResponseSchema,
  );
}

/**
 * `POST /v1/me/assignments/:id/upload-intents` (DR D5, Plan B Task 3) — xin presigned PUT URL để
 * nộp bài có file. Hàm này KHÔNG tự PUT file lên kho lưu trữ — bước đó thuộc về
 * `lib/submit-flow.ts::submitAssignmentFlow` (PUT tới `upload_url` là một origin KHÁC, ngoài
 * `/v1/*`, nên không đi qua `request()`/`requestJson()` — hai hàm đó giả định same-origin, §2.2).
 */
export async function createAssignmentUploadIntent(
  assignmentId: number,
  meta: { file_name: string; mime_type: string; size_bytes: number; cohort_id: number },
): Promise<UploadIntent> {
  return (
    await requestJson(
      `/v1/me/assignments/${encodeURIComponent(String(assignmentId))}/upload-intents`,
      "POST",
      uploadIntentResponseSchema,
      meta,
    )
  ).data;
}

/**
 * `GET /v1/me/assignments/:id/draft` (D27, Plan H task H3) — nháp bài nộp CỦA CHÍNH actor cho một
 * assignment + lớp. `cohort_id` LUÔN gửi (D20, cùng luật `getAssignmentSubmissions`). `null` khi
 * chưa từng lưu nháp — KHÔNG phải lỗi, mở trang lần đầu là ca bình thường (docstring server,
 * `me.controller.ts::getMyAssignmentDraft`).
 */
export async function getAssignmentDraft(assignmentId: number, cohortId: number): Promise<AssignmentDraft | null> {
  return (
    await request(
      `/v1/me/assignments/${encodeURIComponent(String(assignmentId))}/draft?cohort_id=${encodeURIComponent(String(cohortId))}`,
      assignmentDraftResponseSchema,
    )
  ).data;
}

/**
 * `PUT /v1/me/assignments/:id/draft` (D27, sửa 12/09 tối D29/D30) — ghi đè TOÀN BỘ nháp, NHƯNG
 * KHOÁ TUẦN TỰ với `writeSubmission` theo `(enrollment_id, assignment_id)` (D29) — không còn đúng
 * nghĩa "ai lưu sau thắng" đơn thuần của D27 gốc: một `PUT` có `attempts_seen` LỆCH với số lượt thật
 * (một nơi khác vừa nộp bài trong lúc PUT này đang bay) bị TỪ CHỐI bằng `409 DRAFT_STALE`, không ghi
 * gì — xem `attempts_seen` ngay dưới. Thiếu hoặc rỗng CẢ HAI trường `submission_text`/`external_url`
 * (và `attempts_seen` khớp) ⇒ server xoá nháp, trả `data: null`.
 *
 * `attempts_seen` BẮT BUỘC (D29) — số lượt trong lịch sử nộp (R-06) mà trang ĐANG HIỂN THỊ lúc gọi;
 * server so trong CÙNG khoá với `writeSubmission` để chặn "nháp ma" (PUT nháp cũ về SAU khi một nơi
 * khác đã nộp bài) — lệch số ⇒ `409 DRAFT_STALE`, không ghi.
 *
 * `requestJson` (đọc body TRƯỚC khi phân loại, cùng lý do `setSessionRecording`) — chỗ gọi
 * (`AssignmentSection`) cần phân biệt `401` (điều hướng `/dang-nhap`, cùng luật mọi lệnh ghi khác)
 * khỏi `409 DRAFT_STALE` (D30) khỏi lỗi khác (hiện "Chưa lưu được — thử lại", D27, KHÔNG chặn nộp bài).
 *
 * `opts.signal` (D30) — `AssignmentSection` truyền `AbortController.signal` riêng cho MỖI lượt PUT,
 * để huỷ được đúng lượt đang bay khi nó treo quá 3 giây lúc đang chờ nộp bài.
 */
export async function putAssignmentDraft(
  assignmentId: number,
  body: { cohort_id: number; submission_text?: string; external_url?: string; attempts_seen: number },
  opts?: { signal?: AbortSignal },
): Promise<AssignmentDraft | null> {
  return (
    await requestJson(
      `/v1/me/assignments/${encodeURIComponent(String(assignmentId))}/draft`,
      "PUT",
      assignmentDraftResponseSchema,
      body,
      opts,
    )
  ).data;
}

/**
 * `POST /v1/assignments/:id/submissions` (đã chạy từ Plan A, DR D5/D6) — nộp bài. `uploadIds` dùng
 * NGAY `upload_id` vừa nhận từ `createAssignmentUploadIntent` — không có route "complete-upload"
 * riêng, `SubmissionsService.submitAssignment` tự verify lại qua `upload_intents`.
 *
 * ⚠️ KHÔNG nằm dưới `/v1/me/*` — path thật là `/v1/assignments/:id/submissions`
 * (`submissions.controller.ts`), khác `getAssignmentSubmissions`/`createAssignmentUploadIntent` ở
 * trên. Dùng `requestJson` (đọc body TRƯỚC khi phân loại, cùng lý do `setSessionRecording`):
 * `error.code` phải đọc được nguyên vẹn để màn hình chọn đúng câu (`lib/messages.ts`) cho
 * `409 MAX_ATTEMPTS_REACHED`/`SUBMISSION_PENDING_REVIEW`, `400 UPLOAD_INTENT_UNVERIFIED`,
 * `403 NOT_ENROLLED`, v.v.
 */
export async function submitAssignment(
  assignmentId: number,
  body: { uploadIds: string[]; submissionText?: string; externalUrl?: string; cohort_id: number },
): Promise<SubmitAssignmentResult> {
  return (
    await requestJson(
      `/v1/assignments/${encodeURIComponent(String(assignmentId))}/submissions`,
      "POST",
      submitAssignmentResponseSchema,
      body,
    )
  ).data;
}

/**
 * `POST /v1/me/cohort-sessions/:id/check-in` (DR D17, Plan F Task 4) — học viên tự check-in bằng
 * mã quét từ QR xoay vòng (`/check-in/[sessionId]?t=`). Dùng `requestJson` (đọc body TRƯỚC khi
 * phân loại, cùng lý do `setSessionRecording`): `error.code` phải đọc được nguyên vẹn để
 * `CheckInScreen` chọn đúng câu (`lib/messages.ts`) cho từng mã trong số NĂM mã 400/409/404 mà
 * `CohortsService.selfCheckIn` có thể ném (`SESSION_NO_LOCATION`, `CHECKIN_NOT_OPENED`,
 * `CHECKIN_WINDOW_CLOSED`, `INVALID_CHECKIN_CODE`, `NOT_FOUND`).
 */
export async function checkInToSession(sessionId: number, token: string): Promise<SelfCheckinResult> {
  return (
    await requestJson(
      `/v1/me/cohort-sessions/${encodeURIComponent(String(sessionId))}/check-in`,
      "POST",
      selfCheckinResponseSchema,
      { token },
    )
  ).data;
}

/**
 * `POST /v1/zalo-links/unlink-by-token` (DC-zalo-T1b Task 2) — `@Public()`, KHÔNG có session.
 * `requestJson` (đọc body TRƯỚC khi phân loại theo status) vì `400 INVALID_OR_EXPIRED_TOKEN` cần
 * đọc được `error.code` để trang chọn đúng câu — mọi lý do thất bại (chữ ký sai/hết hạn/đã
 * dùng/id lạ) đều cùng một mã, cùng một câu hiển thị (DC §"Quyết định thiết kế" mục 4).
 *
 * Route này KHÔNG đi qua `request()`/`requestJson()` với 401 — nó không cần phiên, nên `401` sẽ
 * không bao giờ tới từ chính route này (guard cấp class của `ZaloLinkPublicController` không áp
 * dụng cho route `@Public()`).
 */
export async function unlinkZaloLinkByToken(token: string): Promise<void> {
  await requestJson("/v1/zalo-links/unlink-by-token", "POST", unlinkByTokenResponseSchema, { token });
}

/** `GET /v1/me/zalo-link` (DC-zalo-T1b Task 3) — `null` khi chưa liên kết, KHÔNG phải lỗi. */
export async function getMyZaloLink(): Promise<MyZaloLink | null> {
  return (await request("/v1/me/zalo-link", myZaloLinkResponseSchema)).data;
}

/** `DELETE /v1/me/zalo-link` — actor CHỈ gỡ được liên kết của chính mình (không có tham số `id`). */
export async function unlinkMyZaloLink(): Promise<void> {
  await requestJson("/v1/me/zalo-link", "DELETE", unlinkZaloLinkResponseSchema);
}

/** `GET /v1/admin/zalo-link-requests?status=pending` — danh sách ca lạ cho staff xử lý. */
export async function getZaloLinkRequests(): Promise<ZaloLinkRequest[]> {
  const data = (await request("/v1/admin/zalo-link-requests?status=pending", zaloLinkRequestsResponseSchema)).data;
  return data.map((request) => ({ ...request, zalo_display_name_suggestion: request.zalo_display_name_suggestion ?? null }));
}

/**
 * `POST /v1/admin/zalo-link-requests/:id/approve` — staff xác nhận tên hiển thị Zalo và chọn đúng học viên.
 */
export async function approveZaloLinkRequest(id: number, body: { userId: number; zaloDisplayName: string }): Promise<void> {
  await requestJson(`/v1/admin/zalo-link-requests/${encodeURIComponent(String(id))}/approve`, "POST", approveZaloLinkRequestResponseSchema, body);
}

export async function rejectZaloLinkRequest(id: number): Promise<void> {
  await requestJson(`/v1/admin/zalo-link-requests/${encodeURIComponent(String(id))}/reject`, "POST", rejectZaloLinkRequestResponseSchema);
}

/** `GET /v1/admin/zalo-staff-groups` — only groups observed by the bot. */
export async function getZaloStaffGroups(): Promise<ZaloStaffGroup[]> {
  return (await request("/v1/admin/zalo-staff-groups", zaloStaffGroupsResponseSchema)).data;
}

export async function addZaloStaffGroup(chatId: string): Promise<void> {
  await requestJson(`/v1/admin/zalo-staff-groups/${encodeURIComponent(chatId)}`, "POST", zaloStaffGroupResponseSchema);
}

export async function removeZaloStaffGroup(chatId: string): Promise<void> {
  await requestJson(`/v1/admin/zalo-staff-groups/${encodeURIComponent(chatId)}`, "DELETE", zaloStaffGroupResponseSchema);
}

/**
 * Filter of `GET /v1/admin/website-orders` (`.ai/DR-website-orders-needs-review.md` §3, §4);
 * `da_xu_ly` = `processed` or `resolved`.
 */
export type WebsiteOrderFilter = "needs_review" | "processed" | "resolved" | "da_xu_ly" | "all";

/** `GET /v1/admin/website-orders` — newest first; `cursor` = `next_cursor` of the previous page. */
export async function getWebsiteOrders(
  trangThai: WebsiteOrderFilter,
  cursor: string | null = null,
): Promise<{ rows: WebsiteOrderListItem[]; nextCursor: string | null }> {
  const query = new URLSearchParams({ trang_thai: trangThai });
  if (cursor !== null) query.set("cursor", cursor);
  const page = await request(`/v1/admin/website-orders?${query.toString()}`, websiteOrdersResponseSchema);
  return { rows: page.data, nextCursor: page.next_cursor };
}

/** `GET /v1/admin/website-orders/summary` — number of `needs_review` orders. */
export async function getWebsiteOrdersNeedsReviewCount(): Promise<number> {
  return (await request("/v1/admin/website-orders/summary", websiteOrdersSummaryResponseSchema)).data.needs_review;
}

export async function getWebsiteOrder(id: string): Promise<WebsiteOrderDetail> {
  return (await request(`/v1/admin/website-orders/${encodeURIComponent(id)}`, websiteOrderDetailResponseSchema)).data;
}

/** `POST /v1/admin/website-orders/:id/xu-ly-lai` — re-runs automatic processing on the stored order. */
export async function reprocessWebsiteOrder(id: string): Promise<WebsiteOrderCommandResult> {
  return (await requestJson(`/v1/admin/website-orders/${encodeURIComponent(id)}/xu-ly-lai`, "POST", websiteOrderCommandResponseSchema)).data;
}

/** `POST /v1/admin/website-orders/:id/da-xu-ly` — staff handled the order outside the system. */
export async function resolveWebsiteOrder(id: string, ghiChu: string): Promise<WebsiteOrderCommandResult> {
  return (
    await requestJson(`/v1/admin/website-orders/${encodeURIComponent(id)}/da-xu-ly`, "POST", websiteOrderCommandResponseSchema, {
      ghi_chu: ghiChu,
    })
  ).data;
}

/** `GET /v1/admin/agy-usage` — số câu Bé Thông gửi qua agy theo ngày, mới nhất trước. */
export async function getAgyUsage(): Promise<AgyUsage> {
  return (await request("/v1/admin/agy-usage", agyUsageResponseSchema)).data;
}

/** Một trang bài của mục Tài liệu (20 bài, ghim trước, mới nhất trước); `dangTheoDoi` chỉ lấy bài của tác giả người gọi theo dõi; `cursor` do API trả ở trang trước. */
export async function getThuVienBaiPage(
  params: { readonly nhom?: string; readonly dangTheoDoi?: boolean; readonly cursor?: string },
): Promise<{ items: ThuVienBaiItem[]; nextCursor: string | null }> {
  const query = new URLSearchParams();
  if (params.nhom !== undefined) query.set("nhom", params.nhom);
  if (params.dangTheoDoi === true) query.set("dang_theo_doi", "1");
  if (params.cursor !== undefined) query.set("cursor", params.cursor);
  const qs = query.toString();
  const res = await request(`/v1/thu-vien/bai${qs === "" ? "" : `?${qs}`}`, thuVienBaiListResponseSchema);
  return { items: res.data, nextCursor: res.next_cursor };
}

/** Số bài theo nhóm và tác giả nổi bật, cho cột phải của danh sách. */
export async function getThuVienTongQuan(): Promise<ThuVienTongQuan> {
  return (await request("/v1/thu-vien/tong-quan", thuVienTongQuanResponseSchema)).data;
}

export async function getThuVienBai(slug: string): Promise<ThuVienBaiDetail> {
  return (await request(`/v1/thu-vien/bai/${encodeURIComponent(slug)}`, thuVienBaiResponseSchema)).data;
}

/** Trang "Khóa học" của học viên (`.ai/DC-khoa-hoc-danh-muc.md`): chỉ course quản trị đã bật. */
export async function getCatalogCourses(): Promise<CatalogCourse[]> {
  return (await request("/v1/catalog/courses", catalogCoursesResponseSchema)).data;
}

/**
 * R-26 — MỌI course kèm công tắc "hiện trên trang Khóa học", chỉ quản trị. Đi hết cursor: server
 * trả trang mặc định 20, dừng ở trang đầu thì course thứ 21 trở đi không bật/tắt được.
 */
export async function getAdminCourses(): Promise<AdminCourse[]> {
  return fetchAllPages("/v1/admin/courses", adminCoursesResponseSchema, "Danh sách khoá học");
}

/** `GET /v1/admin/learner-hub-counts` — số việc đang chờ trên các thẻ của `/quan-tri/hoc-vien`, chỉ AA/SA. */
export async function getLearnerHubCounts(): Promise<LearnerHubCounts> {
  return (await request("/v1/admin/learner-hub-counts", learnerHubCountsResponseSchema)).data;
}

/** `GET /v1/admin/overview` — read model trang chủ quản trị, chỉ AA/SA. */
export async function getAdminOverview(): Promise<AdminOverview> {
  return (await request("/v1/admin/overview", adminOverviewResponseSchema)).data;
}

/**
 * `GET /v1/admin/learners-without-class` — học viên không có ghi danh đang học, chỉ AA/SA. Đi hết cursor: dừng ở trang đầu
 * thì người ở các trang sau không gán lớp được mà không có gì báo.
 */
export async function getLearnersWithoutClass(): Promise<LearnerWithoutClass[]> {
  return fetchAllPages("/v1/admin/learners-without-class", learnersWithoutClassResponseSchema, "Học viên chưa có lớp");
}

/**
 * `POST /v1/cohorts/:cohortId/enrollments/existing-user` — gán một học viên đã có tài khoản vào lớp (201), hoặc mở lại ghi
 * danh cũ của họ ở lớp đó (200, `reopened`). Lỗi nghiệp vụ nằm ở `ApiError.code` (`COHORT_FULL`, `ALREADY_ENROLLED`…).
 */
export async function assignExistingLearner(cohortId: string, userId: string): Promise<AssignExistingLearnerResult> {
  return (
    await requestJson(`/v1/cohorts/${encodeURIComponent(cohortId)}/enrollments/existing-user`, "POST", assignExistingLearnerResponseSchema, {
      user_id: userId,
    })
  ).data;
}

export async function setCourseListed(courseId: string, listed: boolean): Promise<boolean> {
  return (
    await requestJson(`/v1/admin/courses/${courseId}/danh-muc`, "PATCH", adminCourseListedResponseSchema, {
      hien_tren_danh_muc: listed,
    })
  ).data.hien_tren_danh_muc;
}

/** Ảnh bìa khoá (chỉ quản trị): xin URL PUT lên R2 cho một ảnh jpeg/png/webp. */
export async function createCourseThumbnailUploadUrl(
  courseId: string,
  meta: { mime_type: string; size_bytes: number },
): Promise<{ upload_url: string; storage_key: string; expires_at: string; max_size_bytes: number }> {
  return (await requestJson(`/v1/admin/courses/${courseId}/anh-bia/upload-url`, "POST", courseThumbnailUploadUrlResponseSchema, meta)).data;
}

/** Gán ảnh đã PUT lên R2 làm ảnh bìa khoá; trả URL đọc ảnh mới. */
export async function setCourseThumbnail(courseId: string, storageKey: string): Promise<string | null> {
  return (
    await requestJson(`/v1/admin/courses/${courseId}/anh-bia`, "PUT", courseThumbnailResponseSchema, { storage_key: storageKey })
  ).data.thumbnailUrl;
}

export async function removeCourseThumbnail(courseId: string): Promise<void> {
  await requestJson(`/v1/admin/courses/${courseId}/anh-bia`, "DELETE", courseThumbnailResponseSchema);
}

/**
 * Tài liệu cho Bé Thông (DC §3.4). `KnowledgeScope` chọn bộ route: tài liệu khoá
 * (`/v1/courses/:id/knowledge-documents`, chỉ quản trị), tài liệu lớp
 * (`/v1/staff/cohorts/:id/knowledge-documents`, quản trị + giảng viên lớp đó) hoặc kiến thức chung
 * mọi khoá (`/v1/admin/knowledge-documents`, chỉ quản trị — `.ai/DC-tai-lieu-kien-thuc-chung.md`).
 */
export type KnowledgeScope =
  | { kind: "course"; courseId: string }
  | { kind: "cohort"; cohortId: string }
  | { kind: "global" };

function knowledgeBase(scope: KnowledgeScope): string {
  if (scope.kind === "global") return "/v1/admin/knowledge-documents";
  return scope.kind === "course"
    ? `/v1/courses/${encodeURIComponent(scope.courseId)}/knowledge-documents`
    : `/v1/staff/cohorts/${encodeURIComponent(scope.cohortId)}/knowledge-documents`;
}

export async function getCourseKnowledgeDocuments(courseId: string): Promise<KnowledgeDocument[]> {
  return (await request(knowledgeBase({ kind: "course", courseId }), courseKnowledgeDocumentsResponseSchema)).data;
}

export async function getGlobalKnowledgeDocuments(): Promise<KnowledgeDocument[]> {
  return (await request(knowledgeBase({ kind: "global" }), courseKnowledgeDocumentsResponseSchema)).data;
}

export async function getCohortKnowledgeDocuments(cohortId: string): Promise<CohortKnowledgeDocuments> {
  return (await request(knowledgeBase({ kind: "cohort", cohortId }), cohortKnowledgeDocumentsResponseSchema)).data;
}

export async function createKnowledgeUploadUrl(
  scope: KnowledgeScope,
  meta: { file_name: string; size_bytes: number },
): Promise<KnowledgeUploadUrl> {
  return (await requestJson(`${knowledgeBase(scope)}/upload-url`, "POST", knowledgeUploadUrlResponseSchema, meta)).data;
}

export async function confirmKnowledgeUpload(
  scope: KnowledgeScope,
  body: { upload_id: string; format: string; title: string },
): Promise<KnowledgeDocument> {
  return (await requestJson(knowledgeBase(scope), "POST", knowledgeDocumentResponseSchema, body)).data;
}

export async function getKnowledgeDownloadUrl(scope: KnowledgeScope, documentId: string): Promise<string> {
  return (
    await request(`${knowledgeBase(scope)}/${encodeURIComponent(documentId)}/download`, knowledgeDownloadResponseSchema)
  ).data.url;
}

export async function deleteKnowledgeDocument(scope: KnowledgeScope, documentId: string): Promise<void> {
  await requestJson(`${knowledgeBase(scope)}/${encodeURIComponent(documentId)}`, "DELETE", knowledgeDeleteResponseSchema);
}

/** `GET /v1/cohorts/:cohortId/chung-nhan` — điều kiện từng học viên và chứng nhận đã cấp (admin). */
export async function getCohortChungNhan(cohortId: string): Promise<ChungNhanAdmin> {
  return (await request(`/v1/cohorts/${encodeURIComponent(cohortId)}/chung-nhan`, chungNhanAdminResponseSchema)).data;
}

/** `POST /v1/cohorts/:cohortId/chung-nhan` — cấp cho mọi học viên đủ điều kiện chưa có chứng nhận. */
export async function issueCohortChungNhan(cohortId: string): Promise<ChungNhanIssueResult> {
  return (await requestJson(`/v1/cohorts/${encodeURIComponent(cohortId)}/chung-nhan`, "POST", chungNhanIssueResponseSchema, {})).data;
}

/** `POST /v1/chung-nhan/:id/thu-hoi` — thu hồi, bắt buộc lý do. */
export async function revokeChungNhan(id: string, lyDo: string): Promise<void> {
  await requestJson(`/v1/chung-nhan/${encodeURIComponent(id)}/thu-hoi`, "POST", chungNhanRevokeResponseSchema, { lyDo });
}

/** `GET /v1/chung-nhan/:ma` — tra cứu công khai, không đăng nhập; mã không có ⇒ `ApiError` `not_found`. */
export async function lookupChungNhan(ma: string): Promise<ChungNhanPublic> {
  return (await request(`/v1/chung-nhan/${encodeURIComponent(ma)}`, chungNhanPublicResponseSchema)).data;
}

/**
 * `GET /v1/cohort-sessions/:id/diem-danh` — một lần tải cho thẻ "Điểm danh" của trang buổi quản trị.
 * Dùng `requestJson` để đọc được `error.code` như ba lệnh ghi bên dưới.
 */
export async function getDiemDanhBoard(sessionId: string): Promise<DiemDanhBoard> {
  return (
    await requestJson(`/v1/cohort-sessions/${encodeURIComponent(sessionId)}/diem-danh`, "GET", diemDanhBoardResponseSchema)
  ).data;
}

/**
 * `POST …/zoom-intervals/assign` — gán các khoảng Zoom chưa khớp cho một ghi danh của lớp rồi đưa buổi về tính lại.
 * `409 KHOANG_DA_DOI` khi một khoảng đã được người khác gán/đổi trước đó (màn phải bắt `ApiError.code`).
 */
export async function assignZoomIntervals(sessionId: string, intervalIds: string[], enrollmentId: string): Promise<void> {
  await requestJson(
    `/v1/cohort-sessions/${encodeURIComponent(sessionId)}/zoom-intervals/assign`,
    "POST",
    diemDanhGanResponseSchema,
    { interval_ids: intervalIds, enrollment_id: enrollmentId },
  );
}

/** `POST …/zoom-intervals/unassign` — bỏ gán các khoảng gán tay (khoảng khớp bằng đăng ký Zoom thì API từ chối). */
export async function unassignZoomIntervals(sessionId: string, intervalIds: string[]): Promise<void> {
  await requestJson(
    `/v1/cohort-sessions/${encodeURIComponent(sessionId)}/zoom-intervals/unassign`,
    "POST",
    diemDanhGanResponseSchema,
    { interval_ids: intervalIds },
  );
}

/** `PUT …/attendance/:enrollmentId` — đặt trạng thái kèm lý do, hoặc `{ tra_ve_zoom: true }`: trả dòng sửa tay về cho Zoom, hoặc (dòng đang theo Zoom / chưa có dòng) chỉ đưa buổi về tính lại. */
export async function overrideAttendance(
  sessionId: string,
  enrollmentId: string,
  body: { status: "present" | "late" | "absent" | "excused"; ly_do: string } | { tra_ve_zoom: true },
): Promise<void> {
  await requestJson(
    `/v1/cohort-sessions/${encodeURIComponent(sessionId)}/attendance/${encodeURIComponent(enrollmentId)}`,
    "PUT",
    diemDanhSuaResponseSchema,
    body,
  );
}
