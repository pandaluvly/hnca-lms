import { createHmac } from "node:crypto";
import type {
  AssignmentSummaryRecord,
  CurriculumVersionStatus,
  LessonResourceRecord,
  SessionResourceDto,
} from "../curriculum/curriculum.types";

/**
 * `cohorts.status` — CHECK constraint db/migrations/003 dòng 33-37. Union ép
 * compile-time, cùng pattern với `CurriculumVersionStatus` (B7).
 */
export const COHORT_STATUSES = [
  "draft",
  "enrollment_open",
  "upcoming",
  "in_progress",
  "completed",
  "archived",
] as const;
export type CohortStatus = (typeof COHORT_STATUSES)[number];

/** Enrollment state that belongs in the live staff roster and missing-work totals. */
export const ACTIVE_ENROLLMENT_STATUS = "active";
/** Trạng thái ghi danh gốc được xếp học bù và điểm danh buổi bù; cùng tập với API xếp học bù. */
export const HOC_BU_ORIGIN_STATUSES = ["active", "completed"] as const;
/** Ghi danh còn hiệu lực với lớp: cùng tập `status IN ('active','suspended')` mà INV-006 coi là đang chiếm chỗ. */
export const LIVE_ENROLLMENT_STATUSES = ["active", "suspended"] as const;
/** Trạng thái lớp được đưa về `draft` qua `POST /v1/cohorts/:id/return-to-draft`. */
export const RETURN_TO_DRAFT_FROM_STATUSES = ["enrollment_open", "upcoming"] as const;

/** `cohort_sessions.status` — CHECK constraint db/migrations/003 dòng 71-72. */
export const COHORT_SESSION_STATUSES = [
  "scheduled",
  "live",
  "completed",
  "cancelled",
] as const;
export type CohortSessionStatus = (typeof COHORT_SESSION_STATUSES)[number];

/** Public role literals của lệnh gán trainer — SPEC-web §8 v4.14. */
export const ASSIGNABLE_TRAINER_ROLES = ["trainer", "mentor"] as const;
export type AssignableTrainerRole =
  (typeof ASSIGNABLE_TRAINER_ROLES)[number];

/**
 * Một nguồn cho hai biên của `trainer_assignments.role`: public contract dùng
 * `trainer`, còn DDL v3 lưu `lead_trainer`. Đảo bảng này ở read model, không
 * chép literal ở command và query rồi để chúng lệch nhau.
 */
const TRAINER_ASSIGNMENT_STORAGE_ROLE = {
  trainer: "lead_trainer",
  mentor: "mentor",
} as const satisfies Record<AssignableTrainerRole, string>;
export type StoredTrainerAssignmentRole =
  | (typeof TRAINER_ASSIGNMENT_STORAGE_ROLE)[AssignableTrainerRole]
  | "assistant"
  | "technician";

export type PublicTrainerAssignmentRole =
  | AssignableTrainerRole
  | "assistant"
  | "technician";

export function toStoredTrainerAssignmentRole(
  role: AssignableTrainerRole,
): StoredTrainerAssignmentRole {
  return TRAINER_ASSIGNMENT_STORAGE_ROLE[role];
}

export function toPublicTrainerAssignmentRole(
  role: string | undefined,
): PublicTrainerAssignmentRole {
  if (role === "assistant" || role === "technician") return role;
  const publicRole = (Object.entries(TRAINER_ASSIGNMENT_STORAGE_ROLE) as Array<
    [AssignableTrainerRole, StoredTrainerAssignmentRole]
  >).find(([, storedRole]) => storedRole === role)?.[0];
  if (!publicRole) {
    throw new Error(
      `Unsupported trainer_assignments.role for staff contract: ${role ?? "missing"}`,
    );
  }
  return publicRole;
}

export type StaffCohortMyRole = "admin" | PublicTrainerAssignmentRole;

export const SESSION_STAFF_ROLES = ["lead", "assistant", "technician"] as const;
export type SessionStaffRole = (typeof SESSION_STAFF_ROLES)[number];

export interface CohortStaffDefaultsDto {
  lead_id: string | null;
  assistant_id: string | null;
  technician_id: string | null;
}

export interface SessionStaffingDto {
  lead: string | null;
  assistant: string | null;
  technician: string | null;
  missingLead: boolean;
  missingAssistant: boolean;
}

export interface AssignTrainerResult {
  created: boolean;
}

/** Danh sách ĐÓNG host chấp nhận, so khớp CHÍNH XÁC (không strip prefix rồi so đuôi — cách cũ
 * vô tình mở đường cho subdomain giả kiểu `m.youtube.com.evil.com`, remediation A-T5-rem).
 * `music.youtube.com` và `youtube-nocookie.com` CỐ Ý KHÔNG nằm trong danh sách — v1 chỉ nhận
 * đúng 4 host Panda chốt (D3/A-1); không có yêu cầu nào dùng hai host kia, mặc định TỪ CHỐI,
 * thêm sau nếu có yêu cầu thật thay vì đoán trước. */
const YOUTUBE_HOSTS = new Set([
  "youtu.be",
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
]);
const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

/**
 * `POST /v1/cohort-sessions/:id/recording` (DR-web-hoc-vien-v1 D3/A-1, D4) — tách video id
 * YouTube 11 ký tự từ link staff dán. Nhận đúng 3 dạng Panda chốt: `youtu.be/<id>`,
 * `youtube.com/watch?v=<id>`, `youtube.com/live/<id>` — có hoặc không có scheme
 * (`youtu.be/...` không bắt buộc `https://` phía trước, staff hay dán nguyên dạng rút gọn).
 * Mọi link khác (Drive, domain khác, id sai độ dài/ký tự) ⇒ `null`, Service map sang
 * `400 UNSUPPORTED_RECORDING_URL` — KHÔNG lưu thứ web không phát được (DR D3).
 *
 * **Remediation A-T5-rem (review độc lập, finding "Important")** — bản trước chỉ kiểm
 * hostname, để lọt 3 thứ: (1) scheme khác `http`/`https` (`ftp://youtube.com/watch?v=<id>`) —
 * `new URL()` parse được BẤT KỲ scheme hợp lệ nào, không tự chặn, phải kiểm `parsed.protocol`
 * tường minh; (2) path THỪA sau id hợp lệ (`youtu.be/<id>/extra`,
 * `youtube.com/live/<id>/extra`) — regex cũ không neo `$` ở cuối / chỉ lấy segment ĐẦU của
 * path nên phần thừa bị bỏ qua thay vì bị từ chối; (3) userinfo (`user@host`) và port
 * (`youtu.be:8080`) — hai dấu hiệu link bị chế, link YouTube thật không bao giờ mang. Bản này
 * kiểm cả ba, và path phải khớp CHÍNH XÁC toàn bộ chuỗi (cho phép `/` cuối, không cho phép gì
 * thêm sau nó).
 *
 * **Remediation A-T5-split (review scoped, "narrow parser gap")** — `watch?v=<A>&v=<B>` từng
 * âm thầm lấy `<A>` (`URLSearchParams.get` chỉ trả giá trị ĐẦU) dù URL đang mơ hồ; nay đòi
 * ĐÚNG một `v`, khác đi ⇒ `null`.
 *
 * Hàm THUẦN (không DB/IO) — test bảng ở `cohorts.types.spec.ts`.
 */
export function extractYoutubeVideoId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url) ? url : `https://${url}`);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.username !== "" || parsed.password !== "" || parsed.port !== "") return null;

  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return null;

  if (host === "youtu.be") {
    // Đúng MỘT segment 11 ký tự, `/` cuối tuỳ chọn — path thừa (`/extra`) làm cả regex không
    // khớp, khác bản cũ (`.split("/")[0]`) chỉ lấy segment đầu rồi bỏ qua phần còn lại.
    const match = /^\/([A-Za-z0-9_-]{11})\/?$/.exec(parsed.pathname);
    return match?.[1] ?? null;
  }

  // youtube.com | www.youtube.com | m.youtube.com — `/watch?v=<id>` phải ĐÚNG path `/watch`
  // (không nhận `/watch/...`); query khác (`t`, `si`, `feature`, ...) không bị chặn — chỉ đọc
  // `v`, `URLSearchParams` bỏ qua mọi key khác.
  if (parsed.pathname === "/watch") {
    // Remediation A-T5-split (review scoped, "narrow parser gap") — `getAll` thay `get`: `get`
    // ÂM THẦM lấy giá trị ĐẦU TIÊN khi `v` xuất hiện nhiều lần (`?v=<A>&v=<B>` từng ghi <A> dù
    // URL đang mơ hồ về việc phát video nào — không phải lỗi gõ vô hại, là link đáng ngờ/bị
    // chế). ĐÚNG một lần `v` mới hợp lệ.
    const values = parsed.searchParams.getAll("v");
    if (values.length !== 1) return null;
    const id = values[0] ?? "";
    return VIDEO_ID_PATTERN.test(id) ? id : null;
  }
  // Cùng lý do youtu.be ở trên: neo `$` (qua `\/?$`) để `/live/<id>/extra` không lọt qua —
  // bản cũ dùng `.exec` không neo cuối path nên phần thừa sau id bị bỏ qua thay vì bị từ chối.
  const liveMatch = /^\/live\/([A-Za-z0-9_-]{11})\/?$/.exec(parsed.pathname);
  return liveMatch?.[1] ?? null;
}

/**
 * `curriculumVersionStatus` join thêm từ `lop_hoc.curriculum_versions` —
 * `CohortsModule` chỉ có Read-only Dependency trên bảng này (§12 Module
 * Specifications), KHÔNG import `CurriculumRepository` — chỉ import type
 * `CurriculumVersionStatus` (không phải repository) từ `CurriculumModule`,
 * không vi phạm §3.2 ownership boundary (đó chỉ ràng buộc việc ghi dữ liệu /
 * import repository, không ràng buộc type import thuần tuý).
 */
export interface CohortWithCurriculumStatusRecord {
  id: bigint;
  code: string;
  status: CohortStatus;
  courseId: bigint;
  curriculumVersionId: bigint;
  curriculumVersionStatus: CurriculumVersionStatus;
  zaloGroupInviteUrl: string | null;
  updatedAt: Date;
}

/** Dòng lớp đã khoá `FOR UPDATE` cho `return-to-draft`. */
export interface LockedCohortStatusRecord {
  id: bigint;
  code: string;
  status: CohortStatus;
  updatedAt: Date;
}

export interface CohortSessionRecord {
  id: bigint;
  cohortId: bigint;
  sessionDate: Date;
  assignmentDeadline: Date | null;
  calendarSequence: number;
  status: CohortSessionStatus;
  updatedAt: Date;
}

export interface CreateSessionScheduleChangeInput {
  sessionId: bigint;
  oldSessionDate: Date;
  newSessionDate: Date;
  oldDeadline: Date | null;
  newDeadline: Date | null;
  reason: string;
  changedBy: bigint;
}

export interface RescheduleSessionInput {
  newSessionDate: Date;
  reason: string;
}

/** Response DTO — BigInt/Date đã serialize sang string, an toàn cho JSON. */
export interface CohortResponseDto {
  id: string;
  code: string;
  status: CohortStatus;
  updatedAt: string;
}

export interface CohortSessionResponseDto {
  id: string;
  cohortId: string;
  sessionDate: string;
  assignmentDeadline: string | null;
  calendarSequence: number;
  status: CohortSessionStatus;
  updatedAt: string;
}

export interface StaffCohortRecord {
  id: bigint;
  code: string;
  title: string;
  status: CohortStatus;
  startDate: Date;
  endDate: Date | null;
  timezone: string;
  capacity: number;
  enrolledCount: number;
  myRole: StaffCohortMyRole;
  deliveryMode: "live" | "self_paced";
  selfPacedPaceDays: number | null;
  zaloGroupInviteUrl: string | null;
  choPhepHoiBeThong: boolean;
}
export interface StaffCohortResponseDto {
  id: string;
  code: string;
  title: string;
  status: CohortStatus;
  start_date: string;
  end_date: string | null;
  timezone: string;
  capacity: number;
  enrolled_count: number;
  my_role: StaffCohortMyRole;
  delivery_mode: "live" | "self_paced";
  self_paced_pace_days: number | null;
  zalo_group_invite_url: string | null;
  cho_phep_hoi_be_thong: boolean;
}

export interface StaffCohortSessionRecord {
  id: bigint;
  sessionDate: Date;
  durationMinutes: number;
  status: CohortSessionStatus;
  releasedAt: Date | null;
  assignmentDeadline: Date | null;
  meetingProvider: string | null;
  meetingUrl: string | null;
  meetingPasscode: string | null;
  /** D4/Việc 5 — staff cần thấy link đã dán để biết buổi nào còn thiếu. R-39 KHÔNG áp
   * `INV-RAG-001` (docstring `listCohortSessions` staff.controller.ts), nên field này KHÔNG
   * gate theo `is_released`/`end_time` như phía học viên (R-40 `recording.video_id`). */
  meetingRecordingId: string | null;
  lesson: { id: bigint; orderIndex: number; title: string };
  /** Remediation F-INT-REM2 (DR §7 D16, PLAN-web-hoc-vien-F-offline Task 5) — staff sửa địa điểm
   * (`SessionLocationForm`) nhưng R-39 chưa từng trả field này, nên ô nhập LUÔN rỗng dù buổi đã có
   * địa điểm. CÙNG ba cột `location_*` với R-03/R-40 (`cohorts.repository.ts::findStudentSessions`),
   * CÙNG luật "KHÔNG qua cổng release" (D16) — staff cần thấy giá trị hiện tại để sửa, không phải
   * để quyết định hiện/ẩn gì thêm (R-39 vốn đã không áp INV-RAG-001). */
  locationName: string | null;
  locationAddress: string | null;
  locationMapUrl: string | null;
  /** Cờ bắt buộc nộp bài của buổi và việc bài học của buổi có bài tập hay không. */
  baiTapBatBuoc: boolean;
  coBaiTap: boolean;
  staffing: Array<{ role: SessionStaffRole; userId: bigint; hoTen: string }>;
}

export interface StaffCohortSessionResponseDto {
  id: number;
  session_date: string;
  duration_minutes: number;
  end_time: string;
  status: CohortSessionStatus;
  is_released: boolean;
  lesson: { id: number; order_index: number; title: string };
  assignment_deadline: string | null;
  meeting_provider: string | null;
  meeting_url: string | null;
  meeting_passcode: string | null;
  meeting_recording_id: string | null;
  /** Remediation F-INT-REM2 — cùng hình `CohortSessionLocationDto` với R-03/R-40 (`toLocationDto`,
   * một nguồn duy nhất cho luật "location_name null = null"). */
  location: CohortSessionLocationDto | null;
  bai_tap_bat_buoc: boolean;
  co_bai_tap: boolean;
  staffing: {
    lead: { user_id: string; ho_ten: string } | null;
    assistant: { user_id: string; ho_ten: string } | null;
    technician: { user_id: string; ho_ten: string } | null;
    missingLead: boolean;
    missingAssistant: boolean;
  };
}

export interface CohortStaffRosterDto {
  user_id: string;
  ho_ten: string;
  role: PublicTrainerAssignmentRole;
}

export interface CohortStaffCandidateDto {
  user_id: string;
  ho_ten: string;
}

/** Row trả về từ CAS mở buổi; chỉ mang tập cột được phép trả cho admin. */
export interface ReleasedCohortSessionRecord {
  id: bigint;
  cohortId: bigint;
  sessionDate: Date;
  assignmentDeadline: Date | null;
  calendarSequence: number;
  status: CohortSessionStatus;
  releasedAt: Date;
  updatedAt: Date;
}

/** Response của `POST /v1/cohort-sessions/:id/release` — exact allowlist. */
export interface ReleasedCohortSessionResponseDto {
  id: string;
  cohortId: string;
  sessionDate: string;
  assignmentDeadline: string | null;
  calendarSequence: number;
  status: CohortSessionStatus;
  releasedAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// POST /v1/cohort-sessions/:id/recording (DR-web-hoc-vien-v1 D4, PLAN-web-hoc-vien-A-api Việc 5).
// ---------------------------------------------------------------------------

/** Lookup tối thiểu để Service quyết định 404/403 TRƯỚC khi chạm CAS UPDATE. */
export interface SessionRecordingLookupRecord {
  id: bigint;
  cohortId: bigint;
  meetingRecordingId: string | null;
}

/** Row trả về từ CAS ghi recording — chỉ mang tập cột cần cho response + audit `after_state`. */
export interface RecordedCohortSessionRecord {
  id: bigint;
  cohortId: bigint;
  status: CohortSessionStatus;
  meetingRecordingId: string;
  /** D13 (DR §7): ghi CÙNG câu UPDATE với `meetingRecordingId` — không đi vào response D4
   * hiện tại (chỉ R-03/R-40 trả field này ra client), nhưng giữ ở đây để test đọc lại được
   * qua CAS thay vì phải SELECT riêng. */
  recordingSetAt: Date;
  updatedAt: Date;
}

/** Response của `POST /v1/cohort-sessions/:id/recording` — cùng hình `recording` với R-40 (D3). */
export interface SetSessionRecordingResponseDto {
  id: string;
  cohortId: string;
  status: CohortSessionStatus;
  recording: CohortSessionDetailMediaDto;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// PUT /v1/cohort-sessions/:id/location (DR-web-hoc-vien-v1 D16, PLAN-web-hoc-vien-F-offline
// Task 1).
// ---------------------------------------------------------------------------

/**
 * `location {name, address, map_url}` của R-03/R-40 (D16) — KHÔNG qua cổng release (khác
 * `meeting_url`): người phải đi lại cần biết địa điểm trước khi buổi mở. `null` khi buổi
 * không có phần tại chỗ (thuần online). `address`/`map_url` nullable phòng dữ liệu cũ/sửa tay
 * thiếu một trong hai — route ghi (`setSessionLocation`) luôn set cả ba cùng lúc, không route nào
 * ghi lẻ từng field.
 */
export interface CohortSessionLocationDto {
  name: string;
  address: string | null;
  map_url: string | null;
}

/** Lookup tối thiểu để Service quyết định 404/403 TRƯỚC khi chạm CAS UPDATE (cùng khuôn
 * `SessionRecordingLookupRecord`). */
export interface SessionLocationLookupRecord {
  id: bigint;
  cohortId: bigint;
  locationName: string | null;
  locationAddress: string | null;
  locationMapUrl: string | null;
}

/**
 * Body thô của `PUT /v1/cohort-sessions/:id/location` sau Zod (`set-location.dto.ts`) — Zod chỉ
 * kiểm kiểu/độ dài, KHÔNG kiểm hình dạng nghiệp vụ. Mọi field bắt buộc hiện diện, mỗi field
 * `string | null` độc lập.
 */
export interface SetSessionLocationBodyInput {
  name: string | null;
  address: string | null;
  mapUrl: string | null;
}

/**
 * Kết quả `normalizeSessionLocationInput` — ĐÚNG một trong hai hình hợp lệ (Control ruling,
 * remediation review CHANGES_REQUESTED trên `56b070e`).
 */
export type NormalizedSessionLocationInput =
  | { kind: "clear" }
  | { kind: "set"; name: string; address: string; mapUrl: string | null };

/**
 * Chuẩn hoá (trim) + kiểm thân body khớp ĐÚNG MỘT trong hai hình Control đã chốt:
 *   - **set**: `name`/`address` non-empty SAU trim, `mapUrl` NULL hoặc một chuỗi (Service kiểm
 *     tiếp `https://` — KHÔNG kiểm ở đây, giữ `400 INVALID_LOCATION_MAP_URL` tách biệt khỏi
 *     `400 VALIDATION_FAILED` của hàm này, đặc tả hơn cho client biết đúng chỗ sai).
 *   - **clear**: CẢ BA field null ⇒ cột `location_*` về NULL, buổi trở lại thuần online.
 * Bất kỳ tổ hợp nào khác — null lẫn giá trị (`name` null nhưng `address` có), `name`/`address`
 * rỗng hoặc toàn khoảng trắng sau trim, dù `mapUrl` hợp lệ hay không — trả về `null`; Service map
 * sang `400 VALIDATION_FAILED` (D16, "đổi được": xoá phải là XOÁ CẢ BA, không có "xoá nửa vời"
 * để lại dữ liệu mồ côi).
 *
 * Hàm THUẦN (không DB/IO) — test bảng ở `cohorts.types.spec.ts`, cùng pattern `extractYoutubeVideoId`.
 */
export function normalizeSessionLocationInput(
  input: SetSessionLocationBodyInput,
): NormalizedSessionLocationInput | null {
  const name = input.name === null ? null : input.name.trim();
  const address = input.address === null ? null : input.address.trim();
  const mapUrl = input.mapUrl === null ? null : input.mapUrl.trim();

  if (name === null && address === null && mapUrl === null) {
    return { kind: "clear" };
  }
  if (name !== null && name.length > 0 && address !== null && address.length > 0) {
    return { kind: "set", name, address, mapUrl };
  }
  return null;
}

/** Input đã chuẩn hoá truyền xuống `CohortsRepository.setLocationCas` — ba cột trần, mỗi cột
 * `string | null` độc lập (khác `SetSessionLocationBodyInput`: đây là giá trị SẼ GHI, không phải
 * body thô — Service dựng object này từ `NormalizedSessionLocationInput` sau khi đã biết chắc là
 * "set" hay "clear"). */
export interface SetSessionLocationInput {
  name: string | null;
  address: string | null;
  mapUrl: string | null;
}

/** Row trả về từ CAS ghi địa điểm — chỉ mang tập cột cần cho response + audit `after_state`. Cả
 * ba field `null` sau một lệnh "clear" thành công (D16 remediation). */
export interface UpdatedSessionLocationRecord {
  id: bigint;
  cohortId: bigint;
  locationName: string | null;
  locationAddress: string | null;
  locationMapUrl: string | null;
  updatedAt: Date;
}

/** Response của `PUT /v1/cohort-sessions/:id/location` — `location: null` sau một lệnh "clear"
 * (D16 remediation, cùng shape R-03/R-40 trả cho buổi thuần online). */
export interface SetSessionLocationResponseDto {
  id: string;
  cohortId: string;
  location: CohortSessionLocationDto | null;
  updatedAt: string;
}

export interface UpcomingSessionRecord {
  cohortSessionId: bigint;
  cohortId: bigint;
  cohortCode: string;
  sessionNumber: number;
  title: string;
  sessionDate: Date;
  durationMinutes: number;
  meetingUrl: string | null;
  isRescheduled: boolean;
}

export interface UpcomingSessionDto {
  cohort_session_id: number;
  cohort_id: number;
  cohort_code: string;
  session_number: number;
  title: string;
  start_time: string;
  end_time: string;
  meeting_url?: string;
  is_rescheduled: boolean;
}

/** Buổi đã diễn ra (`session_date < now`, không bị huỷ) cho tool "xem buổi đã học" của trợ lý. */
export interface PastSessionRecord {
  cohortSessionId: bigint;
  cohortId: bigint;
  cohortCode: string;
  sessionNumber: number;
  title: string;
  sessionDate: Date;
  /** Buổi đã mở (`release_policy <> 'locked'`, `released_at <= now()`) VÀ đã kết thúc theo `now()` của DB — cùng cổng với trang chi tiết buổi. */
  recordingVisible: boolean;
}

/** Một dòng MP4 của buổi trong `zoom_recording_files`, đủ để tính trạng thái bản ghi. */
export interface SessionRecordingFileRecord {
  cohortSessionId: bigint;
  fileId: bigint;
  meetingUuid: string | null;
  recordingType: string | null;
  recordingStart: Date | null;
  status: string;
  r2Key: string | null;
  /** Dòng `failed` còn giờ thử lại. */
  retriable: boolean;
  /** Buổi có dòng `zoom_video_cat` ở `da_mo|bo_qua` (đã qua bước cắt đầu/cuối, học viên xem được). */
  videoMo: boolean;
}

export type PastSessionRecordingState = "co" | "dang_xu_ly" | "chua_co";

export interface PastSessionDto {
  cohort_session_id: number;
  cohort_id: number;
  cohort_code: string;
  session_number: number;
  title: string;
  start_time: string;
  recording: PastSessionRecordingState;
}

export interface StaffCohortSummaryRecord {
  cohortId: bigint;
  cohortCode: string;
  activeStudentsCount: number;
  submissionsPendingReviewCount: number;
  nextSessionTime: Date | null;
}

export interface StaffCohortSummaryResult {
  cohort_id: number;
  cohort_code: string;
  active_students_count: number;
  submissions_pending_review_count: number;
  open_escalations_count: number;
  next_session_time?: string;
}

// ---------------------------------------------------------------------------
// POST /v1/cohorts/:id/telegram-contexts (v2.6, Việc 4) — xem
// `.ai/PLAN-telegram-contexts-write-path.md §2`.
// ---------------------------------------------------------------------------

export const PROVISIONABLE_TELEGRAM_CONTEXT_TYPES = [
  "cohort_group",
  "staff_operations",
] as const;
export type ProvisionableTelegramContextType =
  (typeof PROVISIONABLE_TELEGRAM_CONTEXT_TYPES)[number];

export interface TelegramContextByKeyRecord {
  id: bigint;
  cohortId: bigint | null;
  contextType: string;
  isActive: boolean;
}

export interface TelegramContextForCohortTypeRecord {
  id: bigint;
  telegramChatId: bigint;
  messageThreadId: bigint;
}

export interface UpsertCohortTelegramContextInput {
  telegramChatId: bigint;
  messageThreadId: bigint;
  contextType: ProvisionableTelegramContextType;
  cohortId: bigint;
  title: string | null;
}

export interface ProvisionTelegramContextInput {
  telegramChatId: bigint;
  messageThreadId: bigint;
  title: string | null;
  replaceExisting: boolean;
}

export interface ProvisionTelegramContextResult {
  cohort_id: string;
  context_type: ProvisionableTelegramContextType;
  telegram_chat_id: string;
  message_thread_id: string;
  title: string | null;
}

/**
 * Một buổi học trong R-03 `GET /v1/me/cohorts/:id/sessions` (`SPEC-web §8b.4`).
 *
 * `isReleased` là DẪN XUẤT theo đúng predicate của `INV-RAG-001`:
 * `release_policy <> 'locked' AND released_at IS NOT NULL AND released_at <= now()`.
 * Tính ở SQL chứ không ở JS — `now()` phải là đồng hồ của database, không phải đồng hồ
 * của tiến trình API (hai cái lệch nhau là buổi học mở sớm/muộn không ai giải thích được).
 */
export interface StudentCohortSessionRecord {
  id: bigint;
  sessionDate: Date;
  durationMinutes: number;
  status: string;
  isReleased: boolean;
  assignmentDeadline: Date | null;
  meetingProvider: string | null;
  meetingUrl: string | null;
  meetingPasscode: string | null;
  /** D13 (DR §7): cùng cổng với `recording` của R-40 — `null` trừ khi đã release + đã kết
   * thúc + `meeting_recording_id` đã có (docstring `findStudentSessions`). */
  recordingSetAt: Date | null;
  /** D16: KHÔNG qua cổng release (khác `meetingUrl`/`recordingSetAt` phía trên) — dựng nested
   * `location` DTO ở tầng response (`me.controller.ts`). */
  locationName: string | null;
  locationAddress: string | null;
  locationMapUrl: string | null;
  lessonProgress: {
    status: "not_started" | "in_progress" | "completed";
    missing: readonly ("video" | "submission" | "passed" | "manual")[];
  };
  lesson: { id: bigint; orderIndex: number; title: string };
}

// ---------------------------------------------------------------------------
// GET /v1/me/cohort-sessions/:id (DR-web-hoc-vien-v1 D2, PLAN-web-hoc-vien-A-api Việc 1).
// ---------------------------------------------------------------------------

/**
 * Row DUY NHẤT trả về từ `findStudentSessionDetail` — gate release + P-STUDENT nằm CẢ HAI
 * trong chính câu SQL (§8b.2 nguyên tắc 1): `JOIN lessons ... ON l.curriculum_version_id =
 * c.curriculum_version_id` (predicate `SPEC-web §8b.4` B vế ba) + `EXISTS(enrollments active)`.
 * Không có row nào thoả cả hai ⇒ 0 row ⇒ Service trả `404 NOT_FOUND` — không phân biệt "session
 * không tồn tại" với "session của lớp khác/version khác" (cùng lý do `listStudentSessions`
 * không phân biệt hai ca đó ở trang đầu, §8b.2 nguyên tắc 2: không tự xây oracle dò quyền).
 */
/**
 * Remediation (review độc lập `34fba98` CHANGES_REQUESTED): mọi field nội dung dưới đây
 * (`lesson.description`, `lesson.videoProvider`/`videoId`, `meetingProvider`/`meetingUrl`/
 * `meetingPasscode`/`meetingRecordingId`, `resources`, `assignment`) đã được `CASE WHEN`/JOIN có
 * điều kiện trong `CohortsRepository.findStudentSessionDetail` GATE SẴN — `null`/`[]` khi buổi
 * chưa release (`resources`/`meetingRecordingId` còn thêm điều kiện, xem docstring hàm đó). Tầng
 * Service KHÔNG còn tự che field nào ở đây — chỉ đọc thẳng giá trị đã đúng.
 */
export interface StudentSessionDetailRecord {
  id: bigint;
  /** Lớp CHỨA buổi (`cohort_sessions.cohort_id`). Không phải lớp trả ra response — xem `enrollmentCohort`. */
  cohortId: bigint;
  /**
   * Lớp của ghi danh đã mở cổng xem buổi: lớp chứa buổi khi ghi danh thường, lớp GỐC khi quyền đi
   * theo lịch học bù `da_xep`.
   */
  enrollmentCohort: { id: bigint; code: string; title: string };
  sessionDate: Date;
  durationMinutes: number;
  status: string;
  isReleased: boolean;
  /** `session_date + duration_minutes <= now()` của DATABASE — gate của `recording` (DR D2). */
  isEnded: boolean;
  assignmentDeadline: Date | null;
  meetingProvider: string | null;
  meetingUrl: string | null;
  meetingPasscode: string | null;
  /** D3/A-1: đã là video id YouTube 11 ký tự (route ghi — Việc 5 — tách từ URL trước khi lưu). */
  meetingRecordingId: string | null;
  /** D16: KHÔNG qua cổng release (khác bốn field `meeting_*` phía trên). */
  locationName: string | null;
  locationAddress: string | null;
  locationMapUrl: string | null;
  lessonProgress: {
    status: "not_started" | "in_progress" | "completed";
    missing: readonly ("video" | "submission" | "passed" | "manual")[];
  };
  lesson: {
    id: bigint;
    orderIndex: number;
    title: string;
    description: string | null;
    videoProvider: string | null;
    videoId: string | null;
  };
  resources: LessonResourceRecord[];
  assignment: AssignmentSummaryRecord | null;
}

export interface CohortSessionDetailAssignmentDto {
  id: number;
  title: string;
  prompt_markdown: string;
  max_attempts: number;
  deadline: string | null;
}

/** D3: `recording` (buổi trực tiếp, YouTube unlisted) và `video` (lớp có sẵn video) CÙNG hình dạng — một component phát cho cả hai nền. */
export interface CohortSessionDetailMediaDto {
  provider: string;
  video_id: string;
}

/** Response của R-03 + phần mở rộng D2 — shape đầy đủ `GET /v1/me/cohort-sessions/:id`. */
export interface CohortSessionDetailResponseDto {
  id: number;
  /** Lớp của ghi danh mà quyền xem buổi đi theo (lớp gốc khi vào qua lịch học bù). Luôn có. */
  cohort: { id: number; code: string; title: string };
  session_date: string;
  duration_minutes: number;
  end_time: string;
  status: CohortSessionStatus;
  is_released: boolean;
  lesson_progress: {
    status: "not_started" | "in_progress" | "completed";
    missing: readonly ("video" | "submission" | "passed" | "manual")[];
  };
  lesson: {
    id: number;
    order_index: number;
    title: string;
    description: string | null;
  };
  assignment_deadline: string | null;
  meeting_provider: string | null;
  meeting_url: string | null;
  meeting_passcode: string | null;
  resources: SessionResourceDto[];
  assignment: CohortSessionDetailAssignmentDto | null;
  recording: CohortSessionDetailMediaDto | null;
  video: CohortSessionDetailMediaDto | null;
  /** D16: `null` khi buổi không có phần tại chỗ (thuần online). KHÔNG qua cổng release. */
  location: CohortSessionLocationDto | null;
}

// ---------------------------------------------------------------------------
// 7 lệnh khai sinh dữ liệu — lát B (lệnh 5-6), SPEC-web §8 v4.11 + §8a.
// ---------------------------------------------------------------------------

export interface CreateCohortInput {
  courseId: bigint;
  curriculumVersionId: bigint;
  code: string;
  title: string;
  capacity: number;
  startDate: Date;
  endDate: Date | null;
  timezone: string;
  /** `undefined` ⇒ để DB dùng DEFAULT của cột. */
  choPhepHoiBeThong?: boolean;
}

export interface CohortRecord {
  id: bigint;
  courseId: bigint;
  curriculumVersionId: bigint;
  code: string;
  title: string;
  capacity: number;
  startDate: Date;
  endDate: Date | null;
  timezone: string;
  status: CohortStatus;
  choPhepHoiBeThong: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * `startDate`/`endDate` trả về dạng `YYYY-MM-DD`, KHÔNG phải ISO đầy đủ: cột
 * là `DATE`, không có giờ và không có timezone. Trả
 * `"2026-03-01T00:00:00.000Z"` là bịa ra một thời điểm mà DB không hề lưu, và
 * client ở múi giờ âm sẽ hiển thị lùi một ngày.
 */
export interface CreatedCohortResponseDto {
  id: string;
  courseId: string;
  curriculumVersionId: string;
  code: string;
  title: string;
  capacity: number;
  startDate: string;
  endDate: string | null;
  timezone: string;
  status: CohortStatus;
  choPhepHoiBeThong: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCohortSessionInput {
  cohortId: bigint;
  lessonId: bigint;
  sessionDate: Date;
  durationMinutes: number;
  calendarEventUid: string;
  // v4.12 — §8 lệnh 6 mở thêm 5 field tuỳ chọn. `null` là "không truyền", KHÔNG
  // phải "xoá": lệnh này chỉ tạo mới, chưa có route sửa (§8a mục 4).
  meetingProvider: string | null;
  meetingId: string | null;
  meetingUrl: string | null;
  meetingPasscode: string | null;
  assignmentDeadline: Date | null;
}

export interface CreatedCohortSessionRecord {
  id: bigint;
  cohortId: bigint;
  lessonId: bigint;
  sessionDate: Date;
  durationMinutes: number;
  meetingProvider: string | null;
  meetingUrl: string | null;
  assignmentDeadline: Date | null;
  calendarEventUid: string;
  calendarSequence: number;
  releasePolicy: string;
  status: CohortSessionStatus;
  createdAt: Date;
}

export interface CreatedCohortSessionResponseDto {
  id: string;
  cohortId: string;
  lessonId: string;
  sessionDate: string;
  durationMinutes: number;
  // `meetingPasscode` và `meetingId` CỐ Ý không nằm trong response: mật khẩu
  // phòng không cần dội lại cho chính người vừa gửi nó, và §8b.3 (tinh thần
  // "chỉ trả thứ màn hình cần") không có lý do nào để trả.
  meetingProvider: string | null;
  meetingUrl: string | null;
  assignmentDeadline: string | null;
  calendarEventUid: string;
  calendarSequence: number;
  releasePolicy: string;
  status: CohortSessionStatus;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// D17 (DR-web-hoc-vien-v1 §7) — Check-in QR xoay vòng, PLAN-web-hoc-vien-F-offline Task 3.
//   Staff: POST .../check-in/open · GET .../check-in/code · GET .../check-in/attendees
//   Học viên: POST /v1/me/cohort-sessions/:id/check-in { token }
// ---------------------------------------------------------------------------

/** Cửa sổ xoay mã — DR §7 D17 "mã đổi mỗi 30 giây". */
export const CHECKIN_WINDOW_SECONDS = 30;
/** Độ dài mã đã rút gọn (hex) — đủ để chống đoán mò trong một cửa sổ 30s, đủ ngắn để nhét vào
 * query string của URL QR (`/check-in/<session>?t=<mã>`). */
export const CHECKIN_CODE_LENGTH = 8;
/** "Trễ hơn giờ bắt đầu 15 phút ⇒ late" (DR §7 D17). */
export const CHECKIN_LATE_THRESHOLD_MINUTES = 15;
/** Cận dưới khung giờ nhận check-in — "[giờ bắt đầu − 30 phút, giờ kết thúc]" (DR §7 D17). */
export const CHECKIN_OPEN_BEFORE_MINUTES = 30;

/**
 * Cửa sổ 30 giây hiện tại, tính theo epoch UTC — hàm THUẦN, dùng CHUNG cho staff (sinh mã ở
 * `GET .../check-in/code`) và học viên (kiểm mã ở `POST .../check-in`). Cố ý neo vào epoch
 * (không neo vào `checkin_opened_at` hay bất kỳ mốc nào khác) để hai phía độc lập tính RA CÙNG
 * chỉ số cửa sổ chỉ từ đồng hồ hệ thống — không cần trạng thái dùng chung nào khác ngoài
 * `checkin_secret`.
 *
 * Nhận `now` làm tham số (không tự gọi `Date.now()`) — Control notes plan F: "inject the clock
 * (service-level `now`) so window tests are deterministic — never sleep". Test bảng ở
 * `cohorts.types.spec.ts`.
 */
export function checkinWindowIndex(now: Date): number {
  return Math.floor(now.getTime() / 1000 / CHECKIN_WINDOW_SECONDS);
}

/** Mốc kết thúc (hạn) của MỘT chỉ số cửa sổ — dùng làm `expires_at` cho `GET .../check-in/code`. */
export function checkinWindowEnd(windowIndex: number): Date {
  return new Date((windowIndex + 1) * CHECKIN_WINDOW_SECONDS * 1000);
}

/**
 * `token = truncated HMAC-SHA256(checkin_secret, session_id ‖ window)` — DR §7 D17 nguyên văn.
 * Hàm THUẦN (không DB/IO), test bảng ở `cohorts.types.spec.ts`, cùng pattern
 * `extractYoutubeVideoId`/`normalizeSessionLocationInput`.
 *
 * So khớp mã do client gửi lên PHẢI đi qua `timingSafeStringEqual` (common/utils/timing-safe.util)
 * ở call site, KHÔNG so `===` chuỗi trần — hàm này chỉ SINH mã, không so sánh.
 */
export function computeCheckinCode(
  secret: string,
  sessionId: bigint,
  windowIndex: number,
): string {
  return createHmac("sha256", secret)
    .update(`${sessionId.toString()}:${windowIndex}`, "utf8")
    .digest("hex")
    .slice(0, CHECKIN_CODE_LENGTH);
}

/** Lookup tối thiểu để staff `open`/CAS ghi `checkin_secret` (cùng khuôn `SessionLocationLookupRecord`). */
export interface CheckinSessionLookupRecord {
  id: bigint;
  cohortId: bigint;
  checkinSecret: string | null;
  checkinOpenedAt: Date | null;
}

/** Row trả về từ CAS mở check-in — chỉ mang tập cột cần cho response + audit `after_state`.
 * KHÔNG mang `checkinSecret` — secret không rời khỏi Repository/Service (D17: "không bao giờ rời
 * server", áp cả cho object nội bộ đi ngang qua audit/response builder). */
export interface OpenedCheckinRecord {
  id: bigint;
  cohortId: bigint;
  checkinOpenedAt: Date;
  updatedAt: Date;
}

/** Response của `POST /v1/cohort-sessions/:id/check-in/open`. */
export interface OpenCheckinResponseDto {
  id: string;
  cohortId: string;
  checkinOpenedAt: string;
}

/** Lookup cho `GET .../check-in/code` — READ thuần, không `FOR UPDATE` (không có CAS write nào
 * ở route này). */
export interface CheckinCodeLookupRecord {
  id: bigint;
  cohortId: bigint;
  checkinSecret: string | null;
}

/** Response của `GET /v1/cohort-sessions/:id/check-in/code` — CHỈ mã đã tính + hạn, KHÔNG có
 * `checkin_secret` (D17: secret không bao giờ rời server). */
export interface CheckinCodeResponseDto {
  code: string;
  expires_at: string;
}

/**
 * Một dòng `attendance_records` JOIN tên học viên cho `GET .../check-in/attendees` — CHỈ `hoTen`
 * (Remediation F-T3, Control ruling trên `80bc345`: contract D17/T3 là "số + tên", không id/
 * status/thời gian — repository không mang lên field nào response không cần).
 */
export interface CheckinAttendeeRecord {
  hoTen: string;
}

/**
 * Response của `GET /v1/cohort-sessions/:id/check-in/attendees` — "số + tên" (DR §7 D17), ĐÚNG
 * hai khoá, không hơn (Remediation F-T3: bản trước lộ `user_id`/`status`/`checked_in_at` — nội
 * bộ, không phải phần D17 xin). `names` xếp theo thứ tự check-in (`ORDER BY ar.updated_at ASC` ở
 * repository) — CHỈ `ho_ten`, KHÔNG có id/email/số điện thoại.
 */
export interface CheckinAttendeesResponseDto {
  count: number;
  names: string[];
}

/**
 * Lookup gate cho `POST /v1/me/cohort-sessions/:id/check-in`, suy thẳng từ `cs.id` — không nhận
 * `cohortId` từ client (§8b.2 nguyên tắc 3). Hai nhánh:
 * - buổi thường: enrollment `active` của actor trên đúng cohort của session (KHÔNG `completed`,
 *   khác `findStudentSessionDetail`/D11: check-in là hành động TẠI CHỖ của một buổi đang diễn ra,
 *   không phải xem lại buổi cũ);
 * - học bù: lịch `hoc_bu` `da_xep` trỏ buổi này của ghi danh gốc `active|completed` ở cohort khác;
 *   `enrollmentId` là ghi danh gốc và `viaHocBu` là `true`.
 */
export interface CheckinGateRecord {
  enrollmentId: bigint;
  lessonId: bigint;
  sessionDate: Date;
  durationMinutes: number;
  checkinSecret: string | null;
  locationName: string | null;
  /** `true` khi quyền vào buổi đến từ một lịch học bù đang hiệu lực, không từ ghi danh của lớp chứa buổi. */
  viaHocBu: boolean;
}

/** Một lịch học bù đang hiệu lực của học viên, nhìn từ lớp gốc. */
export interface StudentHocBuRecord {
  id: bigint;
  buoiGoc: { soThuTu: number; tenBuoi: string };
  buoiBu: { id: bigint; sessionDate: Date; durationMinutes: number; timezone: string };
}

export interface StudentHocBuDto {
  id: string;
  buoi_goc: { so_thu_tu: number; ten_buoi: string };
  buoi_bu: { id: number; session_date: string; duration_minutes: number; end_time: string; timezone: string };
}

/** Row `attendance_records` sau `INSERT ... ON CONFLICT DO NOTHING` (hoặc dòng đã có từ trước —
 * xem docstring `CohortsRepository.recordSelfCheckin`). */
export interface AttendanceRecordRow {
  status: string;
  updatedAt: Date;
}

/** Response của `POST /v1/me/cohort-sessions/:id/check-in`. */
export interface SelfCheckinResponseDto {
  status: string;
  checked_in_at: string;
}

/** Buổi khoá dòng để sửa hạn nộp (`SELECT ... FOR UPDATE`). */
export interface SessionDeadlineLockRecord {
  id: bigint;
  cohortId: bigint;
  sessionDate: Date;
  assignmentDeadline: Date | null;
}

/** Buổi khoá dòng để đổi cờ bài tập bắt buộc (`SELECT ... FOR UPDATE`). */
export interface SessionBaiTapBatBuocLockRecord {
  id: bigint;
  cohortId: bigint;
  baiTapBatBuoc: boolean;
}

export interface SetBaiTapBatBuocResponseDto {
  id: string;
  bai_tap_bat_buoc: boolean;
}

export interface SetAssignmentDeadlineResponseDto {
  id: string;
  session_date: string;
  assignment_deadline: string | null;
}
