/**
 * Biên API — mọi response từ `/v1/*` đi qua đây trước khi vào UI.
 *
 * VÌ SAO KHÔNG TIN `as` CỦA TYPESCRIPT: `as MeProfileDto` không kiểm gì lúc
 * chạy. API đổi shape, hoặc reverse proxy trả HTML lỗi thay vì JSON, thì UI
 * nhận `undefined` và render chữ "undefined" ra màn hình — **hỏng âm thầm**,
 * đúng loại repo này đi bắt. Zod parse fail ⇒ ném lỗi ⇒ màn hình lỗi
 * (`SPEC-web-ui §6.3`), không phải màn hình trắng.
 *
 * Shape ở đây chép theo `SPEC-web.md §8b.4` (R-01/R-02/R-03) và đã đối chiếu
 * với `apps/api/src/modules/me/me.controller.ts`. Field nào API không hứa thì
 * KHÔNG khai ở đây — khai thừa là tự tạo ra hợp đồng không ai ký.
 */

import { z } from "zod";
import { aiDocGiupResultSchema } from "@hnca/assistant/doc-bai-schema";

/** Envelope thành công của mọi route đơn lẻ (`SPEC-web §8b`). */
function successEnvelope<T extends z.ZodTypeAny>(data: T) {
  return z.object({ success: z.literal(true), data });
}

/** Envelope danh sách — LUÔN có `next_cursor`, kể cả route không phân trang. */
function listEnvelope<T extends z.ZodTypeAny>(item: T) {
  return z.object({
    success: z.literal(true),
    next_cursor: z.string().nullable(),
    data: z.array(item),
  });
}

// Ba schema "khối xây" bên dưới (`meProfileSchema`/`myEnrollmentSchema`/
// `cohortSessionSchema`) CỐ Ý không export: thứ bên ngoài cần là envelope
// (`*ResponseSchema`) và kiểu suy ra (`z.infer`), cả hai đều đã export. Export
// thêm bản thân schema là bề mặt không ai dùng — `knip` bắt đúng, và §9.2 cấm
// code chết. Cần dùng ở file khác thì export lại KÈM chỗ dùng, đừng export sẵn.

// --- R-01 `GET /v1/me` ----------------------------------------------------

const meProfileSchema = z.object({
  id: z.number(),
  email: z.string(),
  ho_ten: z.string().nullable(),
  avatar_url: z.string().nullable(),
  sdt: z.string().nullable(),
  // Server luôn gửi khoá này; `.optional()` để một phản hồi thiếu khoá vẫn đọc được (coi là chưa chọn).
  danh_xung: z.enum(["anh", "chi"]).nullable().optional(),
  // Câu giới thiệu ngắn ở trang tác giả mục Tài liệu; vắng (API cũ) ⇒ coi là chưa đặt.
  gioi_thieu_ngan: z.string().nullable().optional(),
  roles: z.array(z.string()),
  // Vắng (API cũ) ⇒ coi như được hỏi, giữ hành vi trước khi có cờ lớp.
  duoc_hoi_be_thong: z.boolean().optional(),
  // Vắng (API cũ) ⇒ coi như không có quyền: ẩn mục Tài liệu thay vì mời vào một mục sẽ trả 403.
  co_quyen_thu_vien: z.boolean().optional(),
});
export type DanhXung = "anh" | "chi";
export type MeProfile = z.infer<typeof meProfileSchema>;
export const meResponseSchema = successEnvelope(meProfileSchema);

// --- Tài liệu (`GET /v1/thu-vien/bai`, `GET /v1/thu-vien/bai/:slug`) ---------------------------------

const thuVienBaiItemSchema = z.object({
  slug: z.string(),
  tieu_de: z.string(),
  phu_de: z.string().nullable(),
  nhom: z.string().nullable(),
  ghim: z.boolean(),
  anh_bia_url: z.string().nullable(),
  /** Phần đầu tên tệp bài đội (`A3`, `F10`); API chưa trả hoặc bài học viên ⇒ không có. */
  ma_bai: z.string().nullish(),
  tac_gia: z.object({ id: z.string(), ho_ten: z.string(), avatar_url: z.string().nullable() }),
  dang_luc: z.string(),
  so_thich: z.number(),
  so_binh_luan: z.number(),
});
export type ThuVienBaiItem = z.infer<typeof thuVienBaiItemSchema>;
export const thuVienBaiListResponseSchema = listEnvelope(thuVienBaiItemSchema);

const thuVienBaiDetailSchema = thuVienBaiItemSchema.extend({
  id: z.string(),
  /** Tác giả kèm cờ người xem đang theo dõi họ (`false` ở bài của chính mình). */
  tac_gia: z.object({ id: z.string(), ho_ten: z.string(), avatar_url: z.string().nullable(), da_theo_doi: z.boolean() }),
  noi_dung_md: z.string(),
  da_thich: z.boolean(),
  /** Câu điền sẵn vào ô hỏi Bé Thông; `null` hoặc vắng (API chưa trả trường này) ⇒ dùng câu chung. */
  goi_y_hoi_be_thong: z.string().nullish(),
  /** Ảnh của CHÍNH bài này; markdown trỏ `anh:<id>`, web thay bằng `url` ở đây. */
  anh: z.array(z.object({ id: z.string(), url: z.string() })),
});
export type ThuVienBaiDetail = z.infer<typeof thuVienBaiDetailSchema>;
export const thuVienBaiResponseSchema = successEnvelope(thuVienBaiDetailSchema);

const thuVienTongQuanSchema = z.object({
  nhom: z.array(z.object({ nhom: z.string(), so_bai: z.number().int() })),
  tac_gia_noi_bat: z.array(
    z.object({
      id: z.string(),
      ho_ten: z.string(),
      avatar_url: z.string().nullable(),
      so_bai: z.number().int(),
      so_nguoi_theo_doi: z.number().int().default(0),
      /** Người xem đang theo dõi tác giả này (luôn `false` ở chính họ). */
      dang_theo_doi: z.boolean().default(false),
    }),
  ),
  /** Số tác giả người xem đang theo dõi. Các trường theo dõi có mặc định: web và API deploy riêng, web phải đọc được response chưa có các trường này. */
  so_dang_theo_doi: z.number().int().default(0),
});
/** Cột phải của danh sách: số bài đang đăng theo nhóm và tác giả có nhiều bài nhất (`GET /v1/thu-vien/tong-quan`). */
export type ThuVienTongQuan = z.infer<typeof thuVienTongQuanSchema>;
export const thuVienTongQuanResponseSchema = successEnvelope(thuVienTongQuanSchema);

// --- Khảo sát cuối khoá ---------------------------------------------------

const khaoSatQuestionSchema = z.object({
  id: z.string(),
  order_index: z.number().int(),
  question_type: z.string(),
  required: z.boolean(),
  label: z.string(),
  options: z.unknown().nullable().optional(),
});

const khaoSatSessionSchema = z.object({ id: z.string(), session_date: z.string() });

const khaoSatSchema = z.object({
  assignment_id: z.string(),
  open: z.boolean(),
  submitted: z.boolean(),
  intro: z.string(),
  thank_you: z.string(),
  questions: z.array(khaoSatQuestionSchema),
  sessions: z.array(khaoSatSessionSchema),
});

export type KhaoSat = z.infer<typeof khaoSatSchema>;
export type KhaoSatQuestion = z.infer<typeof khaoSatQuestionSchema>;
export const khaoSatResponseSchema = successEnvelope(khaoSatSchema);

const khaoSatContactSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  tu_van: z.string().nullable(),
  trich_dan: z.string().nullable(),
  trich_dan_snapshot: z.unknown().nullable().optional(),
  rut_at: z.string().nullable(),
});

const khaoSatResultsSchema = z.object({
  /**
   * `cohort_code`, `enrolled_count`, `questions`, `lien_he` không bắt buộc: web và API deploy độc lập, API cũ chưa trả
   * các trường này thì thẻ vẫn hiện, chỉ thiếu sĩ số / nhãn câu / cột liên hệ.
   */
  cohort_code: z.string().optional(),
  count: z.number().int(),
  enrolled_count: z.number().int().optional(),
  questions: z.array(z.object({
    order_index: z.number().int(),
    question_type: z.string(),
    label: z.string(),
    options: z.array(z.string()),
  })).optional(),
  nps: z.number().nullable(),
  mean_rating: z.number().nullable(),
  mean_per_session: z.record(z.string(), z.number()),
  option_counts: z.record(z.string(), z.record(z.string(), z.number())),
  responses: z.array(z.object({
    id: z.string().optional(),
    submitted_at: z.string().optional(),
    name: z.string().nullable().optional(),
    anonymous: z.boolean(),
    answers: z.array(z.object({
      order_index: z.number().int(),
      number: z.string().nullable(),
      text: z.string().nullable(),
      value: z.unknown().nullable().optional(),
    })),
    /** Chỉ bài có tên. Bài ẩn danh không bao giờ có trường này. `trich_dan` là `null` khi học viên đã rút. */
    lien_he: z.object({ tu_van: z.string().nullable(), trich_dan: z.string().nullable(), trich_dan_rut: z.boolean() }).optional(),
  })),
  contacts: z.array(khaoSatContactSchema),
  quote_consents: z.array(khaoSatContactSchema),
});

export type KhaoSatResults = z.infer<typeof khaoSatResultsSchema>;
export const khaoSatResultsResponseSchema = successEnvelope(khaoSatResultsSchema);

// --- Tiến độ video bài học -------------------------------------------------

const lessonVideoProgressSchema = z.object({
  status: z.enum(["not_started", "in_progress", "completed"]),
  video_percent: z.number().int().min(0).max(100),
  completed_at: z.string().datetime().nullable(),
});
export type LessonVideoProgress = z.infer<typeof lessonVideoProgressSchema>;
export const lessonVideoProgressResponseSchema = successEnvelope(lessonVideoProgressSchema);

// --- R-02 `GET /v1/me/enrollments` ---------------------------------------

/**
 * Ảnh bìa khoá: presigned GET (sống 15 phút), `null` khi khoá chưa có ảnh. Web và API deploy độc lập:
 * API chưa trả field này (`undefined`) thì chỗ dùng coi như chưa có ảnh (bìa mặc định), không làm
 * hỏng cả trang.
 */
const thumbnailUrlSchema = z.string().nullable().optional();

const myEnrollmentSchema = z.object({
  id: z.number(),
  status: z.string(),
  enrolled_at: z.string(),
  activated_at: z.string().nullable(),
  cohort: z.object({
    id: z.number(),
    code: z.string(),
    title: z.string(),
    status: z.string(),
    /**
     * D15 (DR §7, Plan C task 6) — `'live' | 'self_paced'`. Review remediation C-T6-rem (finding 2):
     * `z.enum(["live", "self_paced"])`, KHÔNG `z.string()` như W-13 (`lib/status.ts`) — field đó CHỈ
     * quyết định một CHỮ/màu hiển thị (giá trị lạ hiện nguyên văn là an toàn), nhưng `delivery_mode`
     * GATE CẢ MỘT NHÁNH GIAO DIỆN (`lib/delivery-mode.ts::isSelfPaced` so `=== "self_paced"`, mọi
     * giá trị khác rơi về nhánh "live"). Server thêm một `delivery_mode` mới mà `z.string()` chấp
     * nhận sẽ ÂM THẦM render UI "live" (giờ học/phòng họp/recording giả — sai) thay vì báo lỗi rõ ở
     * biên (§9.2, §6.3) — `z.enum` biến ca đó thành lỗi parse hiện `ErrorState`, không phải trang
     * hỏng âm thầm.
     */
    delivery_mode: z.enum(["live", "self_paced"]),
    /** Cột DATE — API cắt phần giờ, nên đây là "YYYY-MM-DD", KHÔNG phải ISO đầy đủ. */
    start_date: z.string(),
    timezone: z.string(),
    course: z.object({ id: z.number(), slug: z.string(), title: z.string(), thumbnailUrl: thumbnailUrlSchema }),
  }),
  progress: z.object({
    lessons_total: z.number(),
    lessons_completed: z.number(),
    assignments_total: z.number(),
    assignments_passed: z.number(),
  }),
});
export type MyEnrollment = z.infer<typeof myEnrollmentSchema>;
export const enrollmentsResponseSchema = listEnvelope(myEnrollmentSchema);

// --- Địa điểm buổi offline/hybrid (DR D16, Plan F Task 4) -----------------

/**
 * `CohortSessionLocationDto` (`cohorts.types.ts:339`) — DÙNG CHUNG cho `cohortSessionSchema` (R-03)
 * và `cohortSessionDetailSchema` (chi tiết buổi) bên dưới: CÙNG một field `location`, cùng hình
 * dạng, ở cả hai response. `address`/`map_url` nullable (dữ liệu cũ/sửa tay có thể thiếu một trong
 * hai) — `name` LUÔN có khi `location` khác `null` (route ghi luôn set cả ba cùng lúc, không route
 * nào ghi lẻ từng field, xem docstring `normalizeSessionLocationInput`).
 */
const cohortSessionLocationSchema = z.object({
  name: z.string(),
  address: z.string().nullable(),
  map_url: z.string().nullable(),
});
// CỐ Ý không export kiểu suy ra riêng — chỗ dùng (`SessionLocationInfo`) đọc qua
// `NonNullable<CohortSession["location"]>`, cùng kỷ luật `cohortSessionMediaSchema` bên dưới.

// --- R-03 `GET /v1/me/cohorts/:id/sessions` ------------------------------

export const cohortSessionSchema = z.object({
  id: z.number(),
  session_date: z.string(),
  duration_minutes: z.number(),
  /** DẪN XUẤT ở server (`session_date + duration`) — client KHÔNG tự cộng lại. */
  end_time: z.string(),
  status: z.string(),
  /**
   * Cổng duy nhất quyết định học viên được thấy gì. `false` ⇒ server đã che
   * `meeting_*` và rút gọn `lesson.title` thành "Buổi N". UI KHÔNG được suy
   * ngược từ đồng hồ.
   */
  is_released: z.boolean(),
  lesson_progress: z.object({
    status: z.enum(["not_started", "in_progress", "completed"]),
    missing: z.array(z.enum(["video", "submission", "passed", "manual"])),
  }),
  lesson: z.object({ id: z.number(), order_index: z.number(), title: z.string() }),
  assignment_deadline: z.string().nullable(),
  meeting_provider: z.string().nullable(),
  meeting_url: z.string().nullable(),
  meeting_passcode: z.string().nullable(),
  /**
   * D13 (DR §7, Plan C task 2/6) — mốc staff dán/ghi lại recording, CÙNG cổng với field `recording`
   * của R-40 (đã release **và** `end_time <= now` **và** đã có `meeting_recording_id`; thiếu bất kỳ
   * vế nào ⇒ `null`). Web dùng làm cửa sổ "recording mới" (`lib/todo.ts`, 7 ngày) — KHÔNG phải mốc
   * buổi kết thúc.
   */
  recording_set_at: z.string().nullable(),
  /**
   * D16 (DR §7, Plan F Task 1) — KHÔNG qua cổng release (khác `meeting_*`/`recording_set_at` ở
   * trên): người phải đi lại cần biết địa điểm TRƯỚC khi buổi mở. `null` khi buổi thuần online.
   */
  location: cohortSessionLocationSchema.nullable(),
});
export type CohortSession = z.infer<typeof cohortSessionSchema>;
export const sessionsResponseSchema = listEnvelope(cohortSessionSchema);

// --- `GET /v1/me/cohorts/:id/hoc-bu` — lịch học bù của học viên ở lớp gốc ------

export const myHocBuSchema = z.object({
  id: z.string(),
  buoi_goc: z.object({ so_thu_tu: z.number().int(), ten_buoi: z.string() }),
  buoi_bu: z.object({
    id: z.number(),
    session_date: z.string(),
    duration_minutes: z.number(),
    end_time: z.string(),
    timezone: z.string(),
  }),
});
export type MyHocBu = z.infer<typeof myHocBuSchema>;
export const myHocBuResponseSchema = successEnvelope(z.array(myHocBuSchema));

// --- R-16 `GET /v1/staff/cohorts` -----------------------------------------

/**
 * ⚠️ `id` là **CHUỖI** ở đây (bigint serialize sang string), nhưng là **SỐ** ở
 * R-39 ngay bên dưới. Khai đúng từng cái, đừng "thống nhất cho đẹp": khai sai
 * kiểu thì Zod ném ngay ở biên và cả màn hình thành màn lỗi (`SPEC-web-ui §6.3`)
 * — hỏng to, nhưng hỏng vì một dòng khai sai chứ không phải vì API.
 * Đã đối chiếu `StaffCohortResponseDto` (`cohorts.types.ts:142`).
 *
 * `status` và `my_role` để `z.string()` chứ KHÔNG `z.enum`: cùng kỷ luật với
 * `lib/status.ts` (W-13) — giá trị lạ phải hiện NGUYÊN VĂN, không được làm cả
 * màn hình đỏ chỉ vì ai đó thêm một trạng thái mới vào DB. Ánh xạ sang nhãn
 * tiếng Việt là việc của tầng hiển thị, có nhánh mặc định.
 */
export const staffCohortSchema = z.object({
  id: z.string(),
  code: z.string(),
  title: z.string(),
  status: z.string(),
  start_date: z.string(),
  end_date: z.string().nullable(),
  timezone: z.string(),
  capacity: z.number(),
  enrolled_count: z.number(),
  my_role: z.string(),
  delivery_mode: z.enum(["live", "self_paced"]),
  self_paced_pace_days: z.number().nullable(),
  // R-16 rollout tương thích: API mới luôn trả field này, nhưng web vẫn phải
  // đọc được response từ API chưa rollout cột. Màn quản trị xem omission như
  // chưa có link, không được làm hỏng toàn bộ danh sách lớp.
  zalo_group_invite_url: z.string().nullable().optional(),
  // Cùng lý do tương thích rollout với `zalo_group_invite_url`. Vắng ⇒ màn quản trị không biết giá
  // trị thật nên không vẽ công tắc.
  cho_phep_hoi_be_thong: z.boolean().optional(),
});
export type StaffCohort = z.infer<typeof staffCohortSchema>;
export const staffCohortsResponseSchema = listEnvelope(staffCohortSchema);

// --- R-39 `GET /v1/staff/cohorts/:id/sessions` ----------------------------

/**
 * Màn staff, KHÁC R-03 của học viên ở đúng một điểm sống còn: server **không**
 * áp `INV-RAG-001`, nên buổi `is_released === false` **vẫn** mang đủ
 * `lesson.title` và `meeting_*`. Giảng viên cần thấy để đi dạy
 * (`SPEC-web.md` ~1580: chép `INV-RAG-001` sang đây "cho an toàn" sẽ làm màn
 * staff vô dụng).
 *
 * ⚠️ `meeting_provider` / `meeting_url` / `meeting_passcode` đều `null` được
 * (`cohorts.types.ts:180-182`). Tầng hiển thị PHẢI vẽ ca `null` — render nút
 * "Mở phòng Zoom" trỏ vào `null` là hỏng âm thầm: trang không đỏ, health vẫn
 * xanh, người bấm mới biết.
 *
 * `id` ở đây là **SỐ** — xem cảnh báo ở R-16 trên.
 */
const staffCohortSessionSchema = z.object({
  id: z.number(),
  session_date: z.string(),
  duration_minutes: z.number(),
  /** DẪN XUẤT ở server (`session_date + duration`) — client KHÔNG tự cộng lại. */
  end_time: z.string(),
  status: z.string(),
  is_released: z.boolean(),
  lesson: z.object({ id: z.number(), order_index: z.number(), title: z.string() }),
  assignment_deadline: z.string().nullable(),
  meeting_provider: z.string().nullable(),
  meeting_url: z.string().nullable(),
  meeting_passcode: z.string().nullable(),
  /**
   * THÊM ở Task 2 (D4) — `StaffCohortSessionResponseDto.meeting_recording_id`
   * (`cohorts.types.ts:266`) đã có sẵn ở R-39 từ Plan A, nhưng chưa từng khai ở
   * đây vì chưa có màn nào cần đọc nó. Màn staff dùng field này để biết buổi đã
   * dán recording chưa, TRƯỚC KHI gọi `POST .../recording` — hỏi lại state cũ
   * thay vì tự nhớ ở client (client tự nhớ sẽ lệch ngay khi F5 hoặc hai người
   * cùng sửa một buổi).
   */
  meeting_recording_id: z.string().nullable(),
  /**
   * Remediation F-INT-REM2 (DR §7 D16, PLAN-web-hoc-vien-F-offline Task 5) — R-39 THÊM field này để
   * `SessionLocationForm` prefill được giá trị đã lưu (trước đây ô nhập LUÔN rỗng dù buổi đã có địa
   * điểm — không có nguồn nào để đọc lại). CÙNG hình `cohortSessionLocationSchema` với R-03/R-40,
   * CÙNG luật "KHÔNG qua cổng release" (D16) — không gate theo `is_released` ở đây (R-39 vốn không
   * áp INV-RAG-001, xem cảnh báo `is_released` phía trên).
   */
  location: cohortSessionLocationSchema.nullable(),
  /** Buổi này có tính vào điều kiện cấp chứng nhận (chỉ có nghĩa khi bài học có bài tập). */
  bai_tap_bat_buoc: z.boolean(),
  /** Bài học của buổi có bài tập hay không; ô "bắt buộc" chỉ hiện khi `true`. */
  co_bai_tap: z.boolean(),
  // R-39 trả nhân sự của CHÍNH buổi. `missing*` do server tính từ `session_staff`,
  // không được suy từ mặc định lớp: mặc định chỉ là nguồn điền, không phải phân công.
  staffing: z.object({
    lead: z.object({ user_id: z.string(), ho_ten: z.string() }).nullable(),
    assistant: z.object({ user_id: z.string(), ho_ten: z.string() }).nullable(),
    technician: z.object({ user_id: z.string(), ho_ten: z.string() }).nullable(),
    missingLead: z.boolean(),
    missingAssistant: z.boolean(),
  }),
});
export type StaffCohortSession = z.infer<typeof staffCohortSessionSchema>;
export const staffCohortSessionsResponseSchema = listEnvelope(staffCohortSessionSchema);

// --- Giảng viên làm host buổi Zoom (T7) ---------------------------------------

/**
 * `GET /v1/cohort-sessions/:id/host-state`: có hiện nút vào phòng không, khung giờ mở phòng, và cách vào:
 * `host` (giảng viên chính, admin: "Bắt đầu dạy" bằng ZAK) hay `participant` (trợ giảng, kỹ thuật viên: "Vào phòng hỗ trợ").
 */
const sessionHostStateSchema = z.object({
  enabled: z.boolean(),
  opensAt: z.string(),
  closesAt: z.string(),
  mode: z.enum(["host", "participant"]),
});
export type SessionHostState = z.infer<typeof sessionHostStateSchema>;
export const sessionHostStateResponseSchema = successEnvelope(sessionHostStateSchema);

// --- Nhân sự lớp/buổi -----------------------------------------------------

const cohortStaffRosterSchema = z.object({
  user_id: z.string(),
  ho_ten: z.string(),
  role: z.string(),
});
export type CohortStaffRoster = z.infer<typeof cohortStaffRosterSchema>;
export const cohortStaffRosterResponseSchema = successEnvelope(z.array(cohortStaffRosterSchema));

const cohortStaffCandidateSchema = z.object({ user_id: z.string(), ho_ten: z.string() });
export type CohortStaffCandidate = z.infer<typeof cohortStaffCandidateSchema>;
export const cohortStaffCandidatesResponseSchema = successEnvelope(z.array(cohortStaffCandidateSchema));

const cohortStaffDefaultsSchema = z.object({
  lead_id: z.string().nullable(),
  assistant_id: z.string().nullable(),
  technician_id: z.string().nullable(),
});
export type CohortStaffDefaults = z.infer<typeof cohortStaffDefaultsSchema>;
export const cohortStaffDefaultsResponseSchema = successEnvelope(cohortStaffDefaultsSchema);

const sessionStaffingSchema = z.object({
  lead: z.string().nullable(),
  assistant: z.string().nullable(),
  technician: z.string().nullable(),
  missingLead: z.boolean(),
  missingAssistant: z.boolean(),
});
export const sessionStaffingResponseSchema = successEnvelope(sessionStaffingSchema);

// --- R-18/R-19 staff submissions -----------------------------------------

const staffSubmissionFileSchema = z.object({
  file_name: z.string(),
  size_bytes: z.number(),
  download_url: z.string(),
  expires_at: z.string(),
});

const staffSubmissionReviewSchema = z.object({
  status: z.string(),
  score: z.string().nullable(),
  feedback_text: z.string(),
  reviewed_at: z.string(),
  reviewer_ho_ten: z.string(),
});

const staffCohortSubmissionSchema = z.object({
  id: z.string(),
  status: z.string(),
  attempt_no: z.number(),
  is_late: z.boolean(),
  submitted_at: z.string(),
  assignment: z.object({ id: z.string(), title: z.string() }),
  session: z.object({ id: z.string(), session_date: z.string() }).nullable(),
  student: z.object({ user_id: z.string(), ho_ten: z.string() }),
});
export type StaffCohortSubmission = z.infer<typeof staffCohortSubmissionSchema>;
export const staffCohortSubmissionsResponseSchema = listEnvelope(staffCohortSubmissionSchema);

const staffCohortProgressSchema = z.object({
  pending_review_count: z.number(),
  students_missing_count: z.number(),
  assignments: z.array(z.object({
    assignment_id: z.string(),
    title: z.string(),
    session_id: z.string(),
    session_date: z.string(),
    deadline: z.string().nullable(),
    is_overdue: z.boolean(),
    counts: z.object({ submitted: z.number(), needs_revision: z.number(), passed: z.number(), not_submitted: z.number() }),
    missing: z.array(z.object({ user_id: z.string(), ho_ten: z.string() })),
  })),
  students: z.array(z.object({
    user_id: z.string(),
    enrollment_id: z.string(),
    ho_ten: z.string(),
    enrollment_status: z.string(),
    attended_count: z.number(),
    passed_count: z.number(),
    missing_overdue_count: z.number(),
    manual_lessons: z.array(z.object({
      lesson_id: z.string(),
      title: z.string(),
      status: z.enum(["not_started", "in_progress", "completed"]),
    })),
  })),
});
export type StaffCohortProgress = z.infer<typeof staffCohortProgressSchema>;
export const staffCohortProgressResponseSchema = successEnvelope(staffCohortProgressSchema);

/** R-46 — học viên active của lớp đã nhắn Bé Thông (liên kết Zalo) hay chưa. */
const zaloLinkStatusSchema = z.object({
  linked_count: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  students: z.array(z.object({
    enrollment_id: z.string(),
    user_id: z.string(),
    ho_ten: z.string(),
    linked: z.boolean(),
    linked_at: z.string().datetime().nullable(),
    last_reminder_sent_at: z.string().datetime().nullable(),
  })),
});
export type ZaloLinkStatus = z.infer<typeof zaloLinkStatusSchema>;
export const zaloLinkStatusResponseSchema = successEnvelope(zaloLinkStatusSchema);

/** `GET /v1/cohorts/:id/san-sang-khai-giang` — khung "Sẵn sàng khai giảng" của trang quản trị lớp. */
const SAN_SANG_MA = [
  "mo_ghi_danh",
  "lich_buoi",
  "giang_vien",
  "phu_trach_buoi",
  "zoom",
  "nhom_zalo",
  "bai_tap",
  "khao_sat",
  "tai_lieu_tro_ly",
] as const;
export type SanSangMa = (typeof SAN_SANG_MA)[number];

const sanSangKhaiGiangSchema = z.object({
  da_bat_dau: z.boolean(),
  muc: z.array(z.object({
    ma: z.enum(SAN_SANG_MA),
    trang_thai: z.enum(["dat", "thieu", "luu_y"]),
    so_luong: z.number().int().nonnegative().optional(),
    buoi: z.array(z.number().int().positive()).optional(),
  })),
});
export type SanSangKhaiGiang = z.infer<typeof sanSangKhaiGiangSchema>;
export type SanSangMuc = SanSangKhaiGiang["muc"][number];
export const sanSangKhaiGiangResponseSchema = successEnvelope(sanSangKhaiGiangSchema);

const manualLessonCompletionSchema = z.object({
  status: z.literal("completed"),
  completed_at: z.string().datetime(),
});
export const manualLessonCompletionResponseSchema = successEnvelope(manualLessonCompletionSchema);

const staffSubmissionHistorySchema = z.object({
  id: z.string(),
  attempt_no: z.number(),
  status: z.string(),
  submission_text: z.string().nullable(),
  external_url: z.string().nullable(),
  link_access_unverified: z.boolean(),
  files: z.array(staffSubmissionFileSchema),
  is_late: z.boolean(),
  submitted_at: z.string(),
  review: staffSubmissionReviewSchema.nullable(),
});
const staffSubmissionSchema = z.object({
  id: z.string(),
  status: z.string(),
  attempt_no: z.number(),
  is_late: z.boolean(),
  submitted_at: z.string(),
  submission_text: z.string().nullable(),
  external_url: z.string().nullable(),
  link_access_unverified: z.boolean(),
  files: z.array(staffSubmissionFileSchema),
  review: staffSubmissionReviewSchema.nullable(),
  assignment: z.object({
    id: z.string(),
    title: z.string(),
    prompt_markdown: z.string(),
    max_score: z.string(),
    passing_score: z.string(),
    max_attempts: z.number(),
  }),
  cohort: z.object({ id: z.string(), code: z.string(), title: z.string() }),
  session: z.object({ id: z.string(), session_date: z.string() }).nullable(),
  student: z.object({ user_id: z.string(), ho_ten: z.string() }),
  history: z.array(staffSubmissionHistorySchema),
  can_review: z.boolean(),
});
export type StaffSubmission = z.infer<typeof staffSubmissionSchema>;
export const staffSubmissionResponseSchema = successEnvelope(staffSubmissionSchema);

const reviewSubmissionResultSchema = z.object({ id: z.string(), status: z.string() });
export const reviewSubmissionResponseSchema = successEnvelope(reviewSubmissionResultSchema);

/** `POST /v1/submissions/:id/ai-doc-giup` — khuôn bản soi lấy từ `@hnca/assistant`, cùng nguồn với API. */
export type AiDocGiupResult = z.infer<typeof aiDocGiupResultSchema>;
export const aiDocGiupResponseSchema = successEnvelope(aiDocGiupResultSchema);

// --- `POST /v1/cohort-sessions/:id/release` -------------------------------

/**
 * ⚠️ Response này dùng **camelCase**, khác mọi read-model (snake_case). Đó là
 * shape đang chạy (`ReleasedCohortSessionResponseDto`, `cohorts.types.ts:195`);
 * spec chép theo thực tế, KHÔNG sửa API cho đồng bộ ở lát A (sẽ là đổi hợp đồng
 * đã freeze).
 *
 * `releasedAt` KHÔNG nullable: `ReleasedCohortSessionRecord.releasedAt` là
 * `Date` (không `| null`) vì row này chỉ tồn tại khi CAS vừa ghi thành công.
 *
 * ⚠️ Dữ liệu parse ra ở đây **cố ý không được dùng để vẽ màn hình**. §5.3 bước 3:
 * mở buổi xong thì **tải lại danh sách từ server**, không tự lật
 * `is_released = true` ở client — làm thế là dựng một sự thật thứ hai, lệch thì
 * không có gì báo. Schema tồn tại để KIỂM hợp đồng ở biên (§9.2 "Zod ở biên,
 * không `as`"), không phải để làm nguồn hiển thị.
 */
const releasedSessionSchema = z.object({
  id: z.string(),
  cohortId: z.string(),
  sessionDate: z.string(),
  assignmentDeadline: z.string().nullable(),
  calendarSequence: z.number(),
  status: z.string(),
  releasedAt: z.string(),
  updatedAt: z.string(),
});
export const releaseSessionResponseSchema = successEnvelope(releasedSessionSchema);

// --- R-08 `GET /v1/me/notifications` (DR D7, D9, Plan B Task 5) -----------

/**
 * Một dòng thông báo đầy đủ — `MyNotificationDto` (`me.controller.ts:217`). Trước Task 5 chỗ này
 * giữ `z.unknown()` cho `data[]` có chủ đích ("lát sau khai schema đầy đủ khi có màn dùng tới",
 * bản cũ) — trang `/thong-bao` (Task 5) giờ là màn đó.
 *
 * `type` là `z.string()`, KHÔNG `z.enum` — cột `he_thong.notifications.type` là TEXT tự do, không
 * CHECK constraint (`db/migrations/006_init_outbox_notifications.sql:125`). Giá trị lạ hiện NGUYÊN
 * VĂN (cùng kỷ luật W-13); `lib/notification-target.ts` tự có nhánh mặc định cho `type` lạ.
 *
 * `data_json` giữ `z.unknown()` — hình dạng đổi theo TỪNG `type` (`notification-fanout.handler.ts`
 * ở `apps/worker`, không có schema chung cho mọi loại). Chỗ đọc field cụ thể
 * (`lib/notification-target.ts`) tự kiểm kiểu tại điểm đọc, không ép Zod đoán trước một union nó
 * không biết hình dạng.
 */
const myNotificationSchema = z.object({
  id: z.number(),
  type: z.string(),
  title: z.string(),
  body: z.string(),
  data_json: z.unknown().optional(),
  created_at: z.string(),
  read_at: z.string().nullable(),
});
export type MyNotification = z.infer<typeof myNotificationSchema>;

/**
 * Envelope ĐẦY ĐỦ của R-08 — MỘT nguồn cho cả hai chỗ gọi CÙNG route thật
 * (`GET /v1/me/notifications`): chuông (`getUnreadNotificationCount`, `limit=1`, chỉ đọc
 * `unread_count`) và trang `/thong-bao` (`getMyNotifications`, Task 5, đọc cả `data[]`). Khai hai
 * schema riêng cho cùng một response là hai cơ hội để chúng lệch nhau khi API đổi field — thay
 * `notificationsBadgeResponseSchema` cũ (chỉ dùng nội bộ file này, không export ngoài, xoá an toàn).
 */
export const notificationsResponseSchema = z.object({
  success: z.literal(true),
  next_cursor: z.string().nullable(),
  unread_count: z.number(),
  data: z.array(myNotificationSchema),
});

// --- `POST /v1/me/notifications/:id/read` — DR D7, Plan B Task 5 ---------

const markNotificationReadSchema = z.object({ id: z.number(), read_at: z.string() });
export const markNotificationReadResponseSchema = successEnvelope(markNotificationReadSchema);

// --- `POST /v1/me/notifications/read-all` — DR D7, Plan B Task 5 ---------

const markAllNotificationsReadSchema = z.object({ updated: z.number() });
export const markAllNotificationsReadResponseSchema = successEnvelope(markAllNotificationsReadSchema);

// --- `GET /v1/me/cohort-sessions/:id` — chi tiết buổi (DR D2/D3, Plan B Task 2) ---

/** R-15 shape (`SessionResourceDto`, `curriculum.types.ts:135`): file riêng hoặc link ngoài. */
const sessionResourceSchema = z.object({
  id: z.number(),
  title: z.string(),
  resource_type: z.string(),
  file_size_bytes: z.number().nullable(),
  download_url: z.string().optional(),
  external_url: z.string().optional(),
  expires_at: z.string().optional(),
});
export type SessionResource = z.infer<typeof sessionResourceSchema>;

/**
 * Hình dạng DÙNG CHUNG cho `video` và `recording` (DR D3 A-1) — `{provider, video_id}`, cùng
 * `CohortSessionDetailMediaDto` (`cohorts.types.ts:488`). MỘT component nhúng phát cho cả hai.
 */
const cohortSessionMediaSchema = z.object({
  provider: z.string(),
  video_id: z.string(),
});
// CỐ Ý không export kiểu suy ra: không chỗ nào cần "CohortSessionMedia" đứng riêng — component
// nhúng (`SessionMediaEmbed`) và `SessionRecordingForm` đều tự khai `{provider, video_id}` tại chỗ
// dùng (khớp cấu trúc, không cần import tên). Export ra là bề mặt không ai dùng (S-6, `knip`).

/**
 * `assignment` của `CohortSessionDetailResponseDto` (`cohorts.types.ts:479` +
 * `CohortSessionDetailAssignmentDto`). Khai ĐẦY ĐỦ dù Task 2 chưa render field này — review độc lập
 * B-T2 bắt: bản đầu bỏ hẳn field này ra khỏi schema (nương theo kỷ luật của envelope R-08 ở trên,
 * lúc đó còn tên `notificationsBadgeResponseSchema` — "field chưa dùng thì đừng khai"), nhưng đó là kỷ luật
 * cho field CHƯA CHỐT HÌNH DẠNG; `assignment` NGƯỢC LẠI đã có DTO cố định ở API (Plan A, đã chạy),
 * và Zod ở đây có nhiệm vụ khớp ĐÚNG hợp đồng thật — bỏ sót một field đã tồn tại là khai THIẾU, chứ
 * không phải "chưa cần". Task 3 sẽ RENDER field này; Task 2 chỉ khai để hợp đồng đủ.
 */
const cohortSessionDetailAssignmentSchema = z.object({
  id: z.number(),
  title: z.string(),
  prompt_markdown: z.string(),
  max_attempts: z.number(),
  deadline: z.string().nullable(),
});

/** Shape R-03 + phần mở rộng D2 (`CohortSessionDetailResponseDto`, `cohorts.types.ts:494`). */
export const cohortSessionDetailSchema = z.object({
  id: z.number(),
  /**
   * Lớp của ghi danh mà quyền xem buổi đi theo (`CohortSessionDetailResponseDto.cohort`): lớp chứa buổi khi ghi danh
   * thường, lớp GỐC khi học viên vào qua lịch học bù. Chỉ R-40 có, R-03 không.
   */
  cohort: z.object({ id: z.number(), code: z.string(), title: z.string() }),
  session_date: z.string(),
  duration_minutes: z.number(),
  end_time: z.string(),
  status: z.string(),
  is_released: z.boolean(),
  lesson_progress: z.object({
    status: z.enum(["not_started", "in_progress", "completed"]),
    missing: z.array(z.enum(["video", "submission", "passed", "manual"])),
  }),
  lesson: z.object({
    id: z.number(),
    order_index: z.number(),
    title: z.string(),
    /** Gate SẴN ở SQL server (`cohorts.service.ts::toSessionDetailDto`) — `null` khi chưa release. */
    description: z.string().nullable(),
  }),
  assignment_deadline: z.string().nullable(),
  meeting_provider: z.string().nullable(),
  meeting_url: z.string().nullable(),
  meeting_passcode: z.string().nullable(),
  resources: z.array(sessionResourceSchema),
  assignment: cohortSessionDetailAssignmentSchema.nullable(),
  recording: cohortSessionMediaSchema.nullable(),
  video: cohortSessionMediaSchema.nullable(),
  /** D16 (DR §7, Plan F Task 1/4) — cùng hình + cùng luật "không qua cổng release" với `location`
   * của `cohortSessionSchema` (R-03) ở trên. `null` khi buổi thuần online. */
  location: cohortSessionLocationSchema.nullable(),
});
export type CohortSessionDetail = z.infer<typeof cohortSessionDetailSchema>;
export const cohortSessionDetailResponseSchema = successEnvelope(cohortSessionDetailSchema);

// --- `GET /v1/me/cohort-sessions/:id/recording` — T8 (`.ai/DC-zoom-buoc-1.md`) -------

/**
 * Bản ghi cloud Zoom đã chép sang R2: `ready` có ít nhất một phần phát được; `processing` đang chép (hoặc sẽ thử
 * lại); `none` không có gì đang chờ. `url` là URL R2 ký hết hạn sau ~300 giây — hết hạn thì xin lại, đừng lưu.
 */
const videoChapterSchema = z.object({ start_sec: z.number().int().nonnegative(), title: z.string() });
export type VideoChapter = z.infer<typeof videoChapterSchema>;

const sessionRecordingSchema = z.object({
  status: z.enum(["ready", "processing", "none"]),
  parts: z.array(z.object({ part: z.number().int().positive(), url: z.string().url(), expires_at: z.string() })),
  /**
   * Chương đã duyệt, giây tính từ đầu phần 1 (T12). Không bắt buộc: web và API deploy độc lập, API cũ chưa trả trường
   * này thì trình phát vẫn chạy, chỉ không có chương.
   */
  chapters: z.array(videoChapterSchema).optional(),
});
export type SessionRecording = z.infer<typeof sessionRecordingSchema>;
export const sessionRecordingResponseSchema = successEnvelope(sessionRecordingSchema);

// --- `/v1/cohort-sessions/:id/recording/downloads` — file bản ghi staff tải được -------

const recordingDownloadPartSchema = z.object({
  part: z.number().int().positive(),
  mp4: z.boolean(),
  m4a: z.boolean(),
  vtt: z.boolean(),
  srt: z.boolean(),
  /**
   * `recording_type` của các bản MP4 tách khung khác bản ưu tiên. Không bắt buộc: web và API deploy độc lập, API cũ
   * chưa trả trường này thì chỉ không có nhóm "Video tách khung".
   */
  mp4_variants: z.array(z.string()).optional(),
});
export type RecordingDownloadPart = z.infer<typeof recordingDownloadPartSchema>;
export const recordingDownloadsResponseSchema = successEnvelope(z.object({ parts: z.array(recordingDownloadPartSchema) }));

// --- `/v1/cohort-sessions/:id/recording/rieng` — file riêng của bản ghi (chỉ nhân sự) -------

const recordingRiengFileSchema = z.object({
  id: z.string().min(1),
  /** `tieng_rieng` | `timeline` | `chat` | `summary` | `summary_buoc_tiep`; giá trị lạ vẫn nhận để hiện nhãn chung. */
  loai: z.string(),
  ten_hien_thi: z.string().nullable(),
  la_nhan_su: z.boolean(),
  bat_dau: z.string().nullable(),
  ket_thuc: z.string().nullable(),
  dinh_dang: z.string(),
  dung_luong: z.number().nullable(),
});
export type RecordingRiengFile = z.infer<typeof recordingRiengFileSchema>;
export const recordingRiengResponseSchema = successEnvelope(z.object({ files: z.array(recordingRiengFileSchema) }));

// --- `/v1/cohort-sessions/:id/video-cat` — cắt đầu/cuối video buổi học cho quản trị -------

const giayCoTheTrong = z.number().nullable();

const videoCatSchema = z.object({
  trang_thai: z.string(),
  so_doan_ghi: z.number().int().nullable(),
  thoi_luong_dau_giay: giayCoTheTrong,
  thoi_luong_cuoi_giay: giayCoTheTrong,
  de_xuat: z.object({
    dau_giay: giayCoTheTrong,
    cuoi_giay: giayCoTheTrong,
    chac_chan_dau: z.string().nullable(),
    chac_chan_cuoi: z.string().nullable(),
    cau_dau: z.string().nullable(),
    cau_cuoi: z.string().nullable(),
  }),
  ly_do: z.array(z.object({ ma: z.string(), chu: z.string() })),
  duyet: z.object({
    dau_giay: giayCoTheTrong,
    cuoi_giay: giayCoTheTrong,
    tu_dong: z.boolean(),
    duyet_qua: z.string().nullable(),
    duyet_luc: z.string().nullable(),
  }),
  mo_luc: z.string().nullable(),
  last_error_code: z.string().nullable(),
  attempts: z.number().int(),
  khung_da_cat: z.array(z.object({ part: z.number().int(), tu_giay: z.number(), den_giay: giayCoTheTrong })),
  nghe_thu: z.object({ dau_url: z.string().nullable(), cuoi_url: z.string().nullable(), expires_at: z.string() }),
});
export type VideoCat = z.infer<typeof videoCatSchema>;
export const videoCatResponseSchema = successEnvelope(videoCatSchema);

// --- `/v1/cohort-sessions/:id/video-chapters` — chương của bản ghi cho staff (T12) -------

const staffVideoChapterSchema = videoChapterSchema.extend({
  id: z.string(),
  source: z.string(),
  /** `false` = đang ẩn, học viên không thấy. */
  visible: z.boolean(),
});
export type StaffVideoChapter = z.infer<typeof staffVideoChapterSchema>;
export const staffVideoChaptersResponseSchema = successEnvelope(z.array(staffVideoChapterSchema));
export const staffVideoChapterResponseSchema = successEnvelope(staffVideoChapterSchema);

// --- `POST /v1/cohort-sessions/:id/recording` — DR D4, Plan B Task 2 -------

/**
 * ⚠️ camelCase, KHÔNG snake_case — cùng ca `releasedSessionSchema` ở trên: shape thật của
 * `SetSessionRecordingResponseDto` (`cohorts.types.ts:314`) dùng camelCase vì nó là response của
 * MỘT lệnh ghi, không phải read-model.
 *
 * Cùng luật `releasedSessionSchema`: dữ liệu parse ra ở đây CỐ Ý không được dùng để vẽ màn hình.
 * Sau khi dán recording, màn staff tải lại R-39 (đã có `meeting_recording_id` từ Task 2) thay vì tự
 * lật state từ response lệnh ghi — client tự dựng sự thật thứ hai thì lệch đi không có gì báo,
 * đúng bài học `SPEC-web-ui-staff §5.3` bước 3. Schema tồn tại để KIỂM hợp đồng ở biên (§9.2).
 */
const setSessionRecordingSchema = z.object({
  id: z.string(),
  cohortId: z.string(),
  status: z.string(),
  recording: cohortSessionMediaSchema,
  updatedAt: z.string(),
});
export const setSessionRecordingResponseSchema = successEnvelope(setSessionRecordingSchema);

// --- `PUT /v1/cohort-sessions/:id/location` (staff) — DR D16, Plan F Task 5 -----

/**
 * ⚠️ camelCase — cùng ca `setSessionRecordingSchema` ở trên: `SetSessionLocationResponseDto`
 * (`cohorts.types.ts:426`) là response của MỘT lệnh ghi trên `CohortSessionsController`, dùng
 * camelCase như mọi response ghi khác của controller đó (khác mọi read-model, snake_case).
 *
 * ⚠️ KHÁC kỷ luật `setSessionRecordingSchema`/`releasedSessionSchema`: response NÀY ĐƯỢC PHÉP dùng
 * để vẽ màn. Lý do là KHÔNG có sự thật thứ hai để đối chiếu — R-39 (`StaffCohortSessionResponseDto`,
 * `cohorts.types.ts:253`) KHÔNG mang field `location` (chỉ R-03/R-40 phía học viên có, DR D16 mục
 * 1), nên `reload()` xong vẫn không có state danh sách nào chứa giá trị vừa lưu để đọc lại.
 * `SessionLocationForm` giữ ba ô nhập ở giá trị vừa gửi thành công thay vì đọc lại từ server, và
 * schema này chỉ tồn tại để KIỂM hợp đồng ở biên (§9.2), không đổi field nào của response được đọc
 * thêm để hiển thị.
 */
const setSessionLocationSchema = z.object({
  id: z.string(),
  cohortId: z.string(),
  location: cohortSessionLocationSchema.nullable(),
  updatedAt: z.string(),
});
export const setSessionLocationResponseSchema = successEnvelope(setSessionLocationSchema);

// --- Check-in QR xoay vòng, phía STAFF (DR D17, Plan F Task 5) ------------------
//   POST .../check-in/open · GET .../check-in/code · GET .../check-in/attendees

/** `OpenCheckinResponseDto` (`cohorts.types.ts:817`) — camelCase, cùng lý do `setSessionLocationSchema`
 * ở trên. Dữ liệu parse ra KHÔNG dùng để vẽ màn (cùng kỷ luật `releasedSessionSchema`) — chỗ gọi chỉ
 * cần biết lệnh THÀNH CÔNG rồi đi thẳng vào vòng lặp đọc mã ở `getStaffCheckinCode`. */
const openCheckinSchema = z.object({
  id: z.string(),
  cohortId: z.string(),
  checkinOpenedAt: z.string(),
});
export const openCheckinResponseSchema = successEnvelope(openCheckinSchema);

/** `CheckinCodeResponseDto` (`cohorts.types.ts:833`) — snake_case (read-model). KHÔNG mang
 * `checkin_secret` (D17: secret không bao giờ rời server) — chỉ mã đã tính + hạn. */
const checkinCodeSchema = z.object({
  code: z.string(),
  expires_at: z.string(),
});
export type CheckinCode = z.infer<typeof checkinCodeSchema>;
export const checkinCodeResponseSchema = successEnvelope(checkinCodeSchema);

/** `CheckinAttendeesResponseDto` (`cohorts.types.ts:853`) — "số + tên" (DR §7 D17), ĐÚNG hai khoá
 * (Remediation F-T3: response trước lộ `user_id`/`status`/`checked_in_at`, đã cắt). */
const checkinAttendeesSchema = z.object({
  count: z.number(),
  names: z.array(z.string()),
});
export type CheckinAttendees = z.infer<typeof checkinAttendeesSchema>;
export const checkinAttendeesResponseSchema = successEnvelope(checkinAttendeesSchema);

// --- R-06 `GET /v1/me/assignments/:id/submissions` — DR D6, Plan B Task 3 --

/** `SubmissionHistoryReviewDto` (`submission.types.ts:245`) — kết quả chấm của MỘT lần nộp. */
const submissionReviewSchema = z.object({
  /**
   * `status` là `z.string()` chứ KHÔNG `z.enum(["needs_revision", "passed"])` — cùng kỷ luật
   * `lib/status.ts` (W-13): giá trị lạ phải hiện nguyên văn, Zod không được biến một trạng thái mới
   * ở DB thành lỗi shape cho cả trang.
   */
  status: z.string(),
  /** `Decimal.toFixed(2)` ở server — CHUỖI, không phải số (giữ đúng độ chính xác điểm số). */
  score: z.string().nullable(),
  feedback_text: z.string(),
  reviewed_at: z.string(),
  reviewer: z.object({ ho_ten: z.string() }),
});

/** `SubmissionFileDto` (`submission.types.ts:238`) — file đã ký presigned GET, TTL ngắn (`INV-010`). */
const submissionFileSchema = z.object({
  file_name: z.string(),
  size_bytes: z.number(),
  download_url: z.string(),
  expires_at: z.string(),
});

/**
 * Một attempt trong lịch sử nộp bài (`SubmissionHistoryResponseDto`, `submission.types.ts:257`).
 * `status` cùng lý do `submissionReviewSchema.status` ở trên — KHÔNG `z.enum`.
 */
const submissionHistoryItemSchema = z.object({
  id: z.number(),
  attempt_no: z.number(),
  status: z.string(),
  submission_text: z.string().nullable(),
  external_url: z.string().nullable(),
  files: z.array(submissionFileSchema),
  is_late: z.boolean(),
  submitted_at: z.string(),
  review: submissionReviewSchema.nullable(),
});
export type SubmissionHistoryItem = z.infer<typeof submissionHistoryItemSchema>;
export const submissionHistoryResponseSchema = listEnvelope(submissionHistoryItemSchema);

// --- `POST /v1/me/assignments/:id/upload-intents` — DR D5, Plan B Task 3 --

/**
 * `UploadIntentDto` (`me.controller.ts:210`) — ĐÚNG BA field, KHÔNG có `max_size_bytes` (khác
 * response bot API-BOT-09, DR D5 chỉ freeze ba field này cho route Web).
 */
const uploadIntentSchema = z.object({
  upload_id: z.string(),
  upload_url: z.string(),
  expires_at: z.string(),
});
export type UploadIntent = z.infer<typeof uploadIntentSchema>;
export const uploadIntentResponseSchema = successEnvelope(uploadIntentSchema);

// --- `GET`/`PUT /v1/me/assignments/:id/draft` — DR D27, Plan H task H3 --------

/**
 * `AssignmentSubmissionDraftResponseDto` (`apps/api/src/modules/submissions/submission.types.ts:295`)
 * — nháp bài nộp CỦA CHÍNH actor. `.nullable()` ở envelope bên dưới, KHÔNG ở đây: `data` là `null`
 * khi chưa từng lưu nháp (200, không phải lỗi — D27), còn object nháp thì luôn đủ ba field.
 */
const assignmentDraftSchema = z.object({
  submission_text: z.string().nullable(),
  external_url: z.string().nullable(),
  updated_at: z.string(),
});
export type AssignmentDraft = z.infer<typeof assignmentDraftSchema>;
export const assignmentDraftResponseSchema = successEnvelope(assignmentDraftSchema.nullable());

// --- R-05 `GET /v1/me/assignments` — DR D6, Plan B Task 4 -------------------

/**
 * `MyAssignmentLatestSubmissionDto` (`submission.types.ts:193`) — attempt gần nhất của actor cho
 * bài này, `null` khi chưa nộp lần nào. `id` là SỐ ở đây (khác `submissionId` chuỗi của response
 * ghi `POST .../submissions` — quy ước riêng cho route GHI, không áp cho route ĐỌC này, đã ghi ở
 * `MyAssignmentLatestSubmissionDto` phía server).
 */
const myAssignmentLatestSubmissionSchema = z.object({
  id: z.number(),
  attempt_no: z.number(),
  /**
   * `z.string()` chứ KHÔNG `z.enum` — cùng kỷ luật W-13 (`lib/status.ts`): giá trị lạ hiện nguyên
   * văn. `lib/assignment-status.ts::computeAssignmentDisplayStatus` chỉ so khớp ba chuỗi đã biết
   * (`"passed"`/`"submitted"`/`"needs_revision"`), chuỗi lạ rơi về nhánh `open` — không vỡ trang.
   */
  status: z.string(),
  submitted_at: z.string(),
  is_late: z.boolean(),
});

/**
 * `MyAssignmentResponseDto` (`submission.types.ts:202`) — KHÔNG có field `status`: đó là dẫn xuất
 * (`lib/assignment-status.ts`), không phải cột server trả. `is_overdue` server tính sẵn (chỉ bật cho
 * bài chưa nộp lần nào mà đã qua hạn) và là nguồn của nhãn "Quá hạn" trong
 * `computeAssignmentDisplayStatus`; client không tự so `now > deadline`.
 */
const myAssignmentSchema = z.object({
  assignment_id: z.number(),
  title: z.string(),
  max_attempts: z.number(),
  cohort_id: z.number(),
  session_id: z.number(),
  deadline: z.string().nullable(),
  is_overdue: z.boolean(),
  latest_submission: myAssignmentLatestSubmissionSchema.nullable(),
  attempts_used: z.number(),
  attempts_remaining: z.number(),
});
export type MyAssignment = z.infer<typeof myAssignmentSchema>;
/** R-05 KHÔNG phân trang — `me.controller.ts::listMyAssignments` luôn trả `next_cursor: null`. */
export const myAssignmentsResponseSchema = listEnvelope(myAssignmentSchema);

const assistantMessageSchema = z.object({ reply: z.string(), proposed_action: z.unknown().nullable().optional() });
export type AssistantMessage = z.infer<typeof assistantMessageSchema>;
export const assistantMessageResponseSchema = successEnvelope(assistantMessageSchema);

// Lịch sử hội thoại của Bé Thông (R-42/R-43, `DELETE /v1/me/assistant/sessions/:id`).
const assistantSessionSummarySchema = z.object({
  id: z.string(),
  started_at: z.string(),
  last_at: z.string(),
  is_current: z.boolean(),
  first_question: z.string(),
});
export type AssistantSessionSummary = z.infer<typeof assistantSessionSummarySchema>;
/** Trần số phiên `GET /v1/me/assistant/sessions` trả về (`ASSISTANT_SESSION_LIST_LIMIT` của api). */
export const ASSISTANT_SESSION_LIST_MAX = 100;
export const assistantSessionsResponseSchema = successEnvelope(
  z.object({ sessions: z.array(assistantSessionSummarySchema).max(ASSISTANT_SESSION_LIST_MAX) }),
);

const assistantAttachmentSchema = z.object({
  ten: z.string(),
  mime: z.enum([
    "image/jpeg",
    "image/png",
    "image/webp",
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "text/plain",
    "text/csv",
  ]),
  url: z.string().url(),
  expires_at: z.string(),
});

const assistantSessionTurnSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  channel: z.enum(["web", "zalo", "zalo_group", "web_staff"]),
  created_at: z.string(),
  tep: assistantAttachmentSchema.optional(),
});
export type AssistantSessionTurn = z.infer<typeof assistantSessionTurnSchema>;
const assistantSessionDetailSchema = assistantSessionSummarySchema.omit({ first_question: true }).extend({
  turns: z.array(assistantSessionTurnSchema),
});
export type AssistantSessionDetail = z.infer<typeof assistantSessionDetailSchema>;
export const assistantSessionDetailResponseSchema = successEnvelope(assistantSessionDetailSchema);

export const deleteAssistantSessionResponseSchema = successEnvelope(z.object({ deleted: z.literal(true) }));

// --- `POST /v1/assignments/:id/submissions` — đã có ở Plan A (D5/D6), Plan B Task 3 dùng lại ----

/**
 * `SubmitAssignmentResponseDto` (`submission.types.ts:128`) — ⚠️ camelCase, cùng ca
 * `releasedSessionSchema`/`setSessionRecordingSchema` ở trên: response của MỘT lệnh ghi, khác mọi
 * read-model snake_case.
 */
const submitAssignmentResultSchema = z.object({
  submissionId: z.string(),
  attemptNo: z.number(),
  status: z.string(),
  isLate: z.boolean(),
  submittedAt: z.string(),
});
export type SubmitAssignmentResult = z.infer<typeof submitAssignmentResultSchema>;
export const submitAssignmentResponseSchema = successEnvelope(submitAssignmentResultSchema);

// --- `POST /v1/me/cohort-sessions/:id/check-in` — DR D17, Plan F Task 4 ----

/**
 * `SelfCheckinResponseDto` (`cohorts.types.ts:880`) — `status` là `z.string()` chứ KHÔNG
 * `z.enum(["present", "late"])`, cùng kỷ luật W-13 (`lib/status.ts`): giá trị lạ hiện NGUYÊN VĂN
 * thay vì biến cả trang thành lỗi shape vì server thêm một trạng thái điểm danh mới.
 */
const selfCheckinSchema = z.object({
  status: z.string(),
  checked_in_at: z.string(),
});
export type SelfCheckinResult = z.infer<typeof selfCheckinSchema>;
export const selfCheckinResponseSchema = successEnvelope(selfCheckinSchema);

// --- `POST /v1/zalo-links/unlink-by-token` — DC-zalo-T1b Task 2, trang công khai `/huy-lien-ket-zalo` ---

const unlinkByTokenResultSchema = z.object({ unlinked: z.literal(true) });
export const unlinkByTokenResponseSchema = successEnvelope(unlinkByTokenResultSchema);

// --- `/v1/me/zalo-link` + `/v1/admin/zalo-link-requests` + `/v1/admin/zalo-links` — DC-zalo-T1b Task 3 ---

const myZaloLinkSchema = z.object({
  zalo_user_id: z.string(),
  linked_at: z.string(),
  linked_via: z.string(),
});
export type MyZaloLink = z.infer<typeof myZaloLinkSchema>;
export const myZaloLinkResponseSchema = successEnvelope(myZaloLinkSchema.nullable());

const unlinkZaloLinkResultSchema = z.object({ unlinked: z.literal(true) });
export const unlinkZaloLinkResponseSchema = successEnvelope(unlinkZaloLinkResultSchema);

const zaloLinkRequestSchema = z.object({
  id: z.number(),
  zalo_user_id: z.string(),
  sdt_khai: z.string(),
  created_at: z.string(),
  zalo_display_name_suggestion: z.string().nullable().optional().default(null),
});
export type ZaloLinkRequest = z.infer<typeof zaloLinkRequestSchema>;
export const zaloLinkRequestsResponseSchema = listEnvelope(zaloLinkRequestSchema);

const approveZaloLinkRequestResultSchema = z.object({ link_id: z.number() });
export const approveZaloLinkRequestResponseSchema = successEnvelope(approveZaloLinkRequestResultSchema);

const rejectZaloLinkRequestResultSchema = z.object({ id: z.number(), status: z.literal("rejected") });
export const rejectZaloLinkRequestResponseSchema = successEnvelope(rejectZaloLinkRequestResultSchema);

// --- `/v1/admin/zalo-staff-groups` — DC-zalo-nhom-noi-bo Task T4 ---------

const zaloStaffGroupSchema = z.object({
  chat_id: z.string(),
  last_seen: z.string(),
  recent_sender_names: z.array(z.string()),
  status: z.union([z.literal("staff"), z.literal("unassigned"), z.string().regex(/^cohort:/)]),
});
export type ZaloStaffGroup = z.infer<typeof zaloStaffGroupSchema>;
export const zaloStaffGroupsResponseSchema = successEnvelope(z.array(zaloStaffGroupSchema));

const zaloStaffGroupResultSchema = z.object({ chat_id: z.string() });
export const zaloStaffGroupResponseSchema = successEnvelope(zaloStaffGroupResultSchema);

// --- `/v1/admin/website-orders` — DR-website-orders-needs-review §3 ------

const websiteOrderStatusSchema = z.enum(["received", "processed", "needs_review", "resolved"]);
const websiteOrderReviewReasonSchema = z
  .enum(["cohort_not_found", "cohort_not_enrollable", "cohort_full", "phone_taken", "already_enrolled"])
  .nullable();

const websiteOrderListItemSchema = z.object({
  id: z.string(),
  ma_don_hang: z.string(),
  ma_lop: z.string().nullable(),
  ho_ten: z.string().nullable(),
  email: z.string().nullable(),
  sdt: z.string().nullable(),
  so_tien_da_thanh_toan: z.number().nullable(),
  trang_thai: websiteOrderStatusSchema,
  ly_do_review: websiteOrderReviewReasonSchema,
  received_at: z.string(),
  processed_at: z.string().nullable(),
  resolved_at: z.string().nullable(),
  staff_notified_at: z.string().nullable(),
});
export type WebsiteOrderListItem = z.infer<typeof websiteOrderListItemSchema>;
export const websiteOrdersResponseSchema = listEnvelope(websiteOrderListItemSchema);

const websiteOrderDetailSchema = websiteOrderListItemSchema.extend({
  payload: z.record(z.string(), z.unknown()),
  order_id: z.string().nullable(),
  ghi_chu_xu_ly: z.string().nullable(),
  resolved_by: z.object({ id: z.string(), ho_ten: z.string() }).nullable(),
});
export type WebsiteOrderDetail = z.infer<typeof websiteOrderDetailSchema>;
export const websiteOrderDetailResponseSchema = successEnvelope(websiteOrderDetailSchema);

export const websiteOrdersSummaryResponseSchema = successEnvelope(
  z.object({ needs_review: z.number().int().nonnegative() }),
);

/** R-52 `GET /v1/admin/learner-hub-counts` — số việc đang chờ trên các thẻ của `/quan-tri/hoc-vien`. */
export const learnerHubCountsSchema = z.object({
  website_orders_needs_review: z.number().int().nonnegative(),
  learners_without_class: z.number().int().nonnegative(),
  zalo_link_requests_pending: z.number().int().nonnegative(),
});
export type LearnerHubCounts = z.infer<typeof learnerHubCountsSchema>;
export const learnerHubCountsResponseSchema = successEnvelope(learnerHubCountsSchema);

const websiteOrderCommandResultSchema = z.object({
  id: z.string(),
  ma_don_hang: z.string(),
  trang_thai: websiteOrderStatusSchema,
  ly_do_review: websiteOrderReviewReasonSchema,
  order_id: z.string().nullable(),
});
export type WebsiteOrderCommandResult = z.infer<typeof websiteOrderCommandResultSchema>;
export const websiteOrderCommandResponseSchema = successEnvelope(websiteOrderCommandResultSchema);

// --- `/v1/admin/agy-usage` — bộ đếm câu Bé Thông gửi qua agy theo ngày ----

const agyUsageDaySchema = z.object({
  ngay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  so_cau: z.number().int().nonnegative(),
});
const agyUsageSchema = z.object({
  daily_cap: z.number().int().nonnegative(),
  days: z.array(agyUsageDaySchema),
});
export type AgyUsage = z.infer<typeof agyUsageSchema>;
export const agyUsageResponseSchema = successEnvelope(agyUsageSchema);

// --- Tài liệu cho Bé Thông theo khoá/lớp (`.ai/DC-be-thong-tai-lieu-khoa-lop.md` §3.4) ---------
// `KnowledgeDocumentDto` (`apps/api/src/modules/knowledge-documents/knowledge-documents.types.ts`).
// Không có `storage_key` — server không bao giờ trả (H8).

const knowledgeDocumentSchema = z.object({
  id: z.string(),
  title: z.string(),
  format: z.enum(["pdf", "docx", "txt", "md"]).nullable(),
  mime_type: z.string(),
  size_bytes: z.number(),
  ingest_status: z.enum(["pending", "ingested", "failed"]),
  ingested_at: z.string().nullable(),
  created_at: z.string(),
  uploaded_by_name: z.string().nullable(),
});
export type KnowledgeDocument = z.infer<typeof knowledgeDocumentSchema>;

export const courseKnowledgeDocumentsResponseSchema = successEnvelope(z.array(knowledgeDocumentSchema));
export const cohortKnowledgeDocumentsResponseSchema = successEnvelope(
  z.object({ course_id: z.string(), course_title: z.string(), documents: z.array(knowledgeDocumentSchema) }),
);
export type CohortKnowledgeDocuments = z.infer<typeof cohortKnowledgeDocumentsResponseSchema>["data"];
export const knowledgeDocumentResponseSchema = successEnvelope(knowledgeDocumentSchema);
export const knowledgeUploadUrlResponseSchema = successEnvelope(
  z.object({
    upload_id: z.string(),
    upload_url: z.string().url(),
    content_type: z.string(),
    expires_at: z.string(),
    max_size_bytes: z.number(),
  }),
);
export type KnowledgeUploadUrl = z.infer<typeof knowledgeUploadUrlResponseSchema>["data"];
export const knowledgeDownloadResponseSchema = successEnvelope(z.object({ url: z.string().url(), expires_at: z.string() }));
export const knowledgeDeleteResponseSchema = successEnvelope(z.object({ id: z.string() }));

// --- Trang "Khóa học" (`.ai/DC-khoa-hoc-danh-muc.md`) -----------------------------------------
// `CatalogCourseDto` (`apps/api/src/modules/catalog/catalog.controller.ts`); dòng R-26
// `AdminCourseResponseDto` (`apps/api/src/modules/curriculum/curriculum.types.ts`).

const catalogCohortSchema = z.object({
  id: z.number(),
  code: z.string(),
  title: z.string(),
  delivery_mode: z.enum(["live", "self_paced"]),
  start_date: z.string(),
  timezone: z.string(),
  status: z.string(),
  price: z.object({ amount: z.string(), currency: z.string() }).nullable(),
});
export type CatalogCohort = z.infer<typeof catalogCohortSchema>;

const catalogCourseSchema = z.object({
  id: z.number(),
  title: z.string(),
  description: z.string().nullable(),
  thumbnailUrl: thumbnailUrlSchema,
  my_cohort_id: z.number().nullable(),
  /** Web và API deploy độc lập: API chưa trả field (`undefined`) thì dòng lớp không có link, trang vẫn vẽ được. */
  landing_url: z.string().url().startsWith("https://").nullable().optional(),
  cohorts: z.array(catalogCohortSchema),
});
export type CatalogCourse = z.infer<typeof catalogCourseSchema>;
export const catalogCoursesResponseSchema = successEnvelope(z.array(catalogCourseSchema));

const adminCourseCohortSchema = z.object({
  id: z.string(),
  code: z.string(),
  title: z.string(),
  status: z.string(),
  delivery_mode: z.enum(["live", "self_paced"]),
  capacity: z.number(),
  enrolled_count: z.number(),
});
export type AdminCourseCohort = z.infer<typeof adminCourseCohortSchema>;

const adminCourseSchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  thumbnailKey: z.string().nullable(),
  thumbnailUrl: thumbnailUrlSchema,
  programId: z.string().nullable(),
  sortOrder: z.number(),
  isPublished: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  hien_tren_danh_muc: z.boolean(),
  open_cohorts: z.number(),
  cohorts: z.array(adminCourseCohortSchema),
});
export type AdminCourse = z.infer<typeof adminCourseSchema>;
export const adminCoursesResponseSchema = listEnvelope(adminCourseSchema);
export const adminCourseListedResponseSchema = successEnvelope(
  z.object({ id: z.number(), hien_tren_danh_muc: z.boolean() }),
);
export const courseThumbnailUploadUrlResponseSchema = successEnvelope(
  z.object({ upload_url: z.string(), storage_key: z.string(), expires_at: z.string(), max_size_bytes: z.number() }),
);
export const courseThumbnailResponseSchema = successEnvelope(
  z.object({ id: z.number(), thumbnailUrl: z.string().nullable() }),
);

// --- Tổng quan quản trị (`GET /v1/admin/overview`) -------------------------

const adminOverviewCohortSchema = z.object({
  id: z.string(),
  code: z.string(),
  title: z.string(),
  course_title: z.string(),
  delivery_mode: z.enum(["live", "self_paced"]),
  status: z.string(),
  capacity: z.number(),
  active_enrollments: z.number(),
});

const adminOverviewSchema = z.object({
  generated_at: z.string(),
  running_cohorts: z.array(adminOverviewCohortSchema),
  upcoming_sessions: z.array(z.object({
    id: z.string(),
    cohort_id: z.string(),
    cohort_code: z.string(),
    session_date: z.string(),
    lesson_title: z.string(),
  })),
  recent_attendance: z.array(z.object({
    session_id: z.string(),
    cohort_id: z.string(),
    cohort_code: z.string(),
    session_date: z.string(),
    lesson_title: z.string(),
    attended_count: z.number(),
    enrolled_count: z.number(),
  })),
  attention: z.object({
    sessions_missing_venue: z.array(z.object({
      session_id: z.string(), cohort_id: z.string(), cohort_code: z.string(), session_date: z.string(),
    })),
    open_sessions_without_deadline: z.array(z.object({
      session_id: z.string(), cohort_id: z.string(), cohort_code: z.string(), assignment_title: z.string(),
    })),
    learners_without_class: z.object({
      count: z.number(),
      sample: z.array(z.object({ user_id: z.string(), display_name: z.string() })),
    }),
    cohorts_without_documents: z.array(z.object({ cohort_id: z.string(), cohort_code: z.string(), title: z.string() })),
  }),
});
export type AdminOverview = z.infer<typeof adminOverviewSchema>;
export const adminOverviewResponseSchema = successEnvelope(adminOverviewSchema);

// --- Gán lớp cho học viên chưa có lớp — `GET /v1/admin/learners-without-class`, `POST /v1/cohorts/:id/enrollments/existing-user` ---

const learnerWithoutClassSchema = z.object({
  user_id: z.string(),
  ho_ten: z.string(),
  email: z.string().nullable(),
  sdt: z.string().nullable(),
  // Ghi danh gần nhất; `status` để chuỗi — giá trị lạ hiện nguyên văn (W-13), xem `lib/status.ts`.
  last_enrollment: z.object({ cohort_id: z.string(), cohort_code: z.string(), status: z.string() }).nullable(),
});
export type LearnerWithoutClass = z.infer<typeof learnerWithoutClassSchema>;
export const learnersWithoutClassResponseSchema = listEnvelope(learnerWithoutClassSchema);

const assignExistingLearnerResultSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  cohort_id: z.string(),
  status: z.string(),
  activated_at: z.string().nullable(),
  /** `true` khi lệnh mở lại một ghi danh cũ thay vì tạo mới (API trả 200 thay vì 201). */
  reopened: z.boolean(),
  previous_status: z.string().nullable(),
});
export type AssignExistingLearnerResult = z.infer<typeof assignExistingLearnerResultSchema>;
export const assignExistingLearnerResponseSchema = successEnvelope(assignExistingLearnerResultSchema);

// --- Chứng nhận hoàn thành — `.ai/DR-chung-nhan.md` §C, §F, §G ---

// --- Học bù — `.ai/DR-hoc-bu-bat-buoc.md` §B, §D ---

const hocBuTrangThaiSchema = z.enum(["chua_xep", "da_xep", "da_hoc", "vang_buoi_bu", "buoi_bu_bi_huy"]);

export const hocBuNoSchema = z.object({
  enrollment_id: z.string(),
  ho_ten: z.string(),
  email: z.string(),
  buoi_goc: z.object({ id: z.string(), so_thu_tu: z.number().int(), ten_buoi: z.string(), ngay: z.string() }),
  trang_thai: hocBuTrangThaiSchema,
  hoc_bu: z
    .object({ id: z.string(), buoi_bu_id: z.string(), lop_id: z.string(), ten_lop: z.string(), timezone: z.string(), ngay: z.string() })
    .nullable(),
});
export type HocBuNo = z.infer<typeof hocBuNoSchema>;
export const hocBuNoResponseSchema = successEnvelope(z.object({ no_buoi: z.array(hocBuNoSchema) }));

export const hocBuUngVienSchema = z.object({
  id: z.string(),
  lop_id: z.string(),
  ten_lop: z.string(),
  timezone: z.string(),
  ngay: z.string(),
  thoi_luong_phut: z.number().int(),
  so_thu_tu: z.number().int(),
  ten_buoi: z.string(),
  goi_y: z.boolean(),
});
export type HocBuUngVien = z.infer<typeof hocBuUngVienSchema>;
export const hocBuUngVienResponseSchema = successEnvelope(z.object({ buoi: z.array(hocBuUngVienSchema) }));

export const hocBuGoiYSchema = z.object({
  buoi_id: z.string(),
  so_thu_tu: z.number().int(),
  so_hoc_vien: z.number().int(),
  hoc_vien: z.array(
    z.object({
      enrollment_id: z.string(),
      ho_ten: z.string(),
      lop_id: z.string(),
      ten_lop: z.string(),
      buoi_goc_id: z.string(),
    }),
  ),
});
export type HocBuGoiY = z.infer<typeof hocBuGoiYSchema>;
export const hocBuGoiYResponseSchema = successEnvelope(z.object({ buoi: z.array(hocBuGoiYSchema) }));

export const hocBuGhiResponseSchema = successEnvelope(z.object({ id: z.string(), trang_thai: z.string() }).passthrough());

/** `POST /v1/enrollments/:id/withdraw` — ghi danh sau khi rút. */
export const withdrawEnrollmentResponseSchema = successEnvelope(z.object({ id: z.string(), status: z.literal("withdrawn") }).passthrough());

const chungNhanLyDoSchema = z.discriminatedUnion("code", [
  z.object({
    code: z.literal("thieu_diem_danh"),
    buoi: z.number().int(),
    ten_buoi: z.string(),
    trang_thai: z.string(),
    hoc_bu: hocBuTrangThaiSchema,
    hoc_bu_buoi: z.object({ lop_id: z.string(), ten_lop: z.string(), thoi_diem: z.string(), timezone: z.string() }).nullable(),
  }),
  z.object({ code: z.literal("chua_nop_bai"), buoi: z.number().int() }),
  z.object({ code: z.literal("ghi_danh_khong_hop_le"), trang_thai: z.string() }),
]);
export type ChungNhanLyDo = z.infer<typeof chungNhanLyDoSchema>;

const chungNhanAdminSchema = z.object({
  cohort: z.object({ ten_khoa: z.string(), ten_lop: z.string(), so_buoi: z.number().int() }),
  gate: z.object({ open: z.boolean(), ly_do: z.array(z.string()) }),
  so_du_dieu_kien: z.number().int(),
  learners: z.array(
    z.object({
      enrollment_id: z.string(),
      ho_ten: z.string(),
      email: z.string(),
      trang_thai_ghi_danh: z.string(),
      du_dieu_kien: z.boolean(),
      ly_do: z.array(chungNhanLyDoSchema),
      chung_nhan: z
        .object({ id: z.string(), ma: z.string(), trang_thai: z.string(), ngay_cap: z.string() })
        .nullable(),
    }),
  ),
});
export type ChungNhanAdmin = z.infer<typeof chungNhanAdminSchema>;
export const chungNhanAdminResponseSchema = successEnvelope(chungNhanAdminSchema);

export const chungNhanIssueResponseSchema = successEnvelope(
  z.object({
    issued: z.array(z.object({ enrollment_id: z.string(), ma: z.string() })),
    skipped_already_issued: z.number().int(),
  }),
);
export type ChungNhanIssueResult = z.infer<typeof chungNhanIssueResponseSchema>["data"];

export const chungNhanRevokeResponseSchema = successEnvelope(
  z.object({ id: z.string(), ma: z.string(), trang_thai: z.literal("da_thu_hoi") }),
);

const chungNhanPublicSchema = z.discriminatedUnion("trang_thai", [
  z.object({
    ma: z.string(),
    trang_thai: z.literal("hieu_luc"),
    ho_ten: z.string(),
    ten_khoa: z.string(),
    ten_lop: z.string(),
    so_buoi: z.number().int(),
    ngay_bat_dau: z.string(),
    ngay_ket_thuc: z.string(),
    ngay_cap: z.string(),
    nguoi_ky: z.array(z.object({ ho_ten: z.string(), chuc_danh: z.string() })),
  }),
  z.object({ ma: z.string(), trang_thai: z.literal("da_thu_hoi"), thu_hoi_ngay: z.string().nullable() }),
]);
export type ChungNhanPublic = z.infer<typeof chungNhanPublicSchema>;
export const chungNhanPublicResponseSchema = successEnvelope(chungNhanPublicSchema);

/**
 * `GET /v1/cohort-sessions/:id/diem-danh` — khớp `AttendanceBoard` ở `apps/api/src/modules/cohorts/attendance-board.service.ts`.
 * Chỉ quản trị gọi được; một lần tải cho thẻ "Điểm danh" ở trang buổi.
 */
const diemDanhTrangThaiSchema = z.enum(["present", "late", "absent", "excused", "unknown"]);
const diemDanhNguonSchema = z.enum(["manual", "zoom_webhook", "csv_import", "self_checkin"]);
const khoangZoomSchema = z.object({
  id: z.string(),
  display_name: z.string().nullable(),
  join_at: z.string(),
  leave_at: z.string().nullable(),
});
const diemDanhHocVienSchema = z.object({
  enrollment_id: z.string(),
  ho_ten: z.string(),
  status: diemDanhTrangThaiSchema.nullable(),
  source: diemDanhNguonSchema.nullable(),
  attendance_minutes: z.number().nullable(),
  vao_luc: z.string().nullable(),
  checkin_luc: z.string().nullable(),
  sua_tay: z.object({ boi: z.string(), ly_do: z.string().nullable(), luc: z.string() }).nullable(),
  chung_nhan: z.object({
    da_cap: z.boolean(),
    khong_con_du_dieu_kien: z.boolean(),
    mat_dieu_kien_neu: z.array(z.enum(["present", "late", "absent", "excused"])),
  }),
});
const diemDanhBoardSchema = z.object({
  buoi: z.object({
    id: z.string(),
    da_ket_thuc: z.boolean(),
    ket_thuc_luc: z.string(),
    co_zoom: z.boolean(),
    hoc_qua_zoom: z.boolean(),
    attendance_status: z.enum(["pending", "provisional", "final"]).nullable(),
  }),
  tong_hop: z.object({
    so_hoc_vien: z.number(),
    co_mat: z.number(),
    muon: z.number(),
    vang: z.number(),
    co_phep: z.number(),
    chua_ro: z.number(),
  }),
  hoc_vien: z.array(diemDanhHocVienSchema),
  khoang_chua_khop: z.array(khoangZoomSchema),
  khoang_da_khop: z.array(
    khoangZoomSchema.extend({
      enrollment_id: z.string(),
      ho_ten: z.string(),
      gan_tay: z.object({ boi: z.string() }).nullable(),
    }),
  ),
});
export type DiemDanhBoard = z.infer<typeof diemDanhBoardSchema>;
export type DiemDanhHocVien = z.infer<typeof diemDanhHocVienSchema>;
export const diemDanhBoardResponseSchema = successEnvelope(diemDanhBoardSchema);

/** Kết quả gán / bỏ gán: buổi được đưa về hàng đợi tính lại (`AssignZoomIntervalsResult`, T1). */
export const diemDanhGanResponseSchema = successEnvelope(z.object({ attendance_status: z.literal("pending") }));

/**
 * Kết quả sửa tay / trả về Zoom / tính lại (`AttendanceOverrideResult`). `status` và `source` là `null` khi thao tác "tính lại"
 * rơi vào học viên chưa có dòng điểm danh.
 */
export const diemDanhSuaResponseSchema = successEnvelope(
  z.object({
    enrollment_id: z.string(),
    status: z.enum(["present", "late", "absent", "excused", "unknown"]).nullable(),
    source: z.enum(["manual", "zoom_webhook", "csv_import", "self_checkin"]).nullable(),
    attendance_status: z.enum(["pending", "provisional", "final"]).nullable(),
  }),
);
