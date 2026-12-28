// Dữ liệu giả cố định cho ui-audit (ADR-006 C3): mọi tên người, email, mã đều bịa; không có dữ liệu khách thật.
// Mỗi phản hồi được mock-api.ts kiểm bằng đúng zod schema của `lib/schemas.ts` (biên API của web) TRƯỚC khi trang chạy,
// nên fixture lệch hợp đồng API thì cả lượt chạy đỏ, không âm thầm vẽ một màn khác.
// Đồng hồ: NOW cố định (Playwright `page.clock`), múi giờ Asia/Ho_Chi_Minh — xem ui-audit.e2e.ts.

/** Thứ Hai 30/11/2026 10:00 (giờ Việt Nam). */
export const NOW = "2026-11-30T03:00:00.000Z";

export type Role = "student" | "trainer" | "admin";

const TZ = "Asia/Ho_Chi_Minh";

/** Giờ Việt Nam (UTC+7) → chuỗi ISO UTC, để fixture đọc được theo giờ lớp. */
const vn = (date: string, time: string): string => new Date(`${date}T${time}:00+07:00`).toISOString();
const addMinutes = (iso: string, minutes: number): string => new Date(Date.parse(iso) + minutes * 60_000).toISOString();

export const ME: Record<Role, { id: number; email: string; ho_ten: string; avatar_url: null; sdt: null; danh_xung: "anh" | "chi"; roles: string[]; duoc_hoi_be_thong: boolean }> = {
  student: { id: 9001, email: "hoc.vien.mau@example.test", ho_ten: "Nguyễn Thị Minh Anh", avatar_url: null, sdt: null, danh_xung: "chi", roles: ["student"], duoc_hoi_be_thong: false },
  trainer: { id: 9002, email: "giang.vien.mau@example.test", ho_ten: "Trần Quốc Bảo", avatar_url: null, sdt: null, danh_xung: "anh", roles: ["trainer"], duoc_hoi_be_thong: false },
  admin: { id: 9003, email: "quan.tri.mau@example.test", ho_ten: "Lê Hoàng Cường", avatar_url: null, sdt: null, danh_xung: "anh", roles: ["academic_admin"], duoc_hoi_be_thong: false },
};

// ---------------------------------------------------------------------------------------------
// Lớp live 101 (đang học) và lớp tự học 102.
// ---------------------------------------------------------------------------------------------

export const COHORT_LIVE = 101;
export const COHORT_SELF_PACED = 102;
/** Bài tập chưa nộp của lớp live, gắn với buổi `SESSION_WITH_ASSIGNMENT`. */
export const ASSIGNMENT_OPEN = 501;
export const SESSION_WITH_ASSIGNMENT = 1004;
/** Mã chứng nhận công khai trong fixture. */
export const CERT_CODE = "HNCA-DEMO-0001";

export const enrollments = {
  success: true,
  next_cursor: null,
  data: [
    {
      id: 7001,
      status: "active",
      enrolled_at: vn("2026-10-20", "09:00"),
      activated_at: vn("2026-10-21", "09:00"),
      cohort: {
        id: COHORT_LIVE,
        code: "AI-K12",
        title: "AI ứng dụng cho công việc văn phòng — Khoá 12",
        status: "in_progress",
        delivery_mode: "live",
        start_date: "2026-11-02",
        timezone: TZ,
        course: { id: 11, slug: "ai-ung-dung-van-phong", title: "AI ứng dụng cho công việc văn phòng", thumbnailUrl: null },
      },
      progress: { lessons_total: 8, lessons_completed: 4, assignments_total: 4, assignments_passed: 2 },
    },
    {
      id: 7002,
      status: "active",
      enrolled_at: vn("2026-09-10", "09:00"),
      activated_at: vn("2026-09-11", "09:00"),
      cohort: {
        id: COHORT_SELF_PACED,
        code: "TH-K03",
        title: "Viết nội dung với AI — Tự học Khoá 3",
        status: "in_progress",
        delivery_mode: "self_paced",
        start_date: "2026-09-14",
        timezone: TZ,
        course: { id: 12, slug: "viet-noi-dung-voi-ai", title: "Viết nội dung với AI", thumbnailUrl: null },
      },
      progress: { lessons_total: 4, lessons_completed: 2, assignments_total: 2, assignments_passed: 1 },
    },
  ],
};

type SessionOverrides = { status?: string; progress?: "not_started" | "in_progress" | "completed"; deadline?: string | null; released?: boolean };

function session(id: number, order: number, title: string, startIso: string, minutes: number, o: SessionOverrides = {}) {
  const released = o.released ?? true;
  return {
    id,
    session_date: startIso,
    duration_minutes: minutes,
    end_time: addMinutes(startIso, minutes),
    status: o.status ?? "scheduled",
    is_released: released,
    lesson_progress: { status: o.progress ?? "not_started", missing: [] as Array<"video" | "submission" | "passed" | "manual"> },
    lesson: { id: 200 + order, order_index: order, title: released ? title : `Buổi ${order}` },
    assignment_deadline: o.deadline ?? null,
    meeting_provider: released ? "zoom" : null,
    meeting_url: released ? "https://example.test/zoom/demo" : null,
    meeting_passcode: null,
    recording_set_at: null,
    location: null,
  };
}

const LIVE_TITLES = [
  "Làm quen với trợ lý AI",
  "Viết lời nhắc hiệu quả",
  "AI trong soạn thảo văn bản",
  "Phân tích dữ liệu bảng tính",
  "Tự động hoá việc lặp lại",
  "Làm slide cùng AI",
  "Kiểm tra và hiệu chỉnh kết quả",
  "Dự án cuối khoá",
];
const LIVE_DATES = ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21"];

export const liveSessions = {
  success: true,
  next_cursor: null,
  data: LIVE_DATES.map((date, index) =>
    session(1001 + index, index + 1, LIVE_TITLES[index] ?? `Buổi ${index + 1}`, vn(date, "19:30"), 120, {
      status: index < 4 ? "completed" : "scheduled",
      progress: index < 4 ? "completed" : "not_started",
      deadline: index === 3 ? vn("2026-12-03", "23:59") : null,
    }),
  ),
};

const SELF_TITLES = ["Chọn đề tài và giọng văn", "Dàn ý với AI", "Viết bản nháp", "Biên tập và hoàn thiện"];
export const selfPacedSessions = {
  success: true,
  next_cursor: null,
  data: SELF_TITLES.map((title, index) =>
    session(2001 + index, index + 1, title, vn("2026-09-14", "08:00"), 45, { progress: index < 2 ? "completed" : "not_started" }),
  ),
};

export const myAssignmentsLive = {
  success: true,
  next_cursor: null,
  data: [
    {
      assignment_id: ASSIGNMENT_OPEN,
      title: "Bài tập 4: Báo cáo từ bảng tính",
      max_attempts: 3,
      cohort_id: COHORT_LIVE,
      session_id: SESSION_WITH_ASSIGNMENT,
      deadline: vn("2026-12-03", "23:59"),
      is_overdue: false,
      latest_submission: null,
      attempts_used: 0,
      attempts_remaining: 3,
    },
    {
      assignment_id: 502,
      title: "Bài tập 3: Soạn email với AI",
      max_attempts: 3,
      cohort_id: COHORT_LIVE,
      session_id: 1003,
      deadline: vn("2026-11-24", "23:59"),
      is_overdue: false,
      latest_submission: { id: 3301, attempt_no: 1, status: "passed", submitted_at: vn("2026-11-22", "21:10"), is_late: false },
      attempts_used: 1,
      attempts_remaining: 2,
    },
  ],
};

export const myAssignmentsSelfPaced = {
  success: true,
  next_cursor: null,
  data: [] as unknown[],
};

/** Chi tiết buổi 1004 — nguồn đề bài cho trang nộp bài. */
export const sessionDetailWithAssignment = {
  success: true,
  data: {
    id: SESSION_WITH_ASSIGNMENT,
    cohort: { id: COHORT_LIVE, code: "AI-K12", title: "AI ứng dụng cho công việc văn phòng — Khoá 12" },
    session_date: vn("2026-11-23", "19:30"),
    duration_minutes: 120,
    end_time: addMinutes(vn("2026-11-23", "19:30"), 120),
    status: "completed",
    is_released: true,
    lesson_progress: { status: "completed", missing: [] },
    lesson: { id: 204, order_index: 4, title: "Phân tích dữ liệu bảng tính", description: "Dùng AI đọc bảng tính, tóm tắt số liệu và chỉ ra điểm bất thường." },
    assignment_deadline: vn("2026-12-03", "23:59"),
    meeting_provider: "zoom",
    meeting_url: "https://example.test/zoom/demo",
    meeting_passcode: null,
    resources: [],
    assignment: {
      id: ASSIGNMENT_OPEN,
      title: "Bài tập 4: Báo cáo từ bảng tính",
      prompt_markdown: "Chọn một bảng số liệu của đơn vị, nhờ trợ lý AI tóm tắt trong năm dòng, rồi tự kiểm lại hai con số bất kỳ.\n\nNộp bản tóm tắt và ghi rõ hai con số đã kiểm.",
      max_attempts: 3,
      deadline: vn("2026-12-03", "23:59"),
    },
    recording: null,
    video: null,
    location: null,
  },
};

export const notificationsAll = [
  { id: 801, type: "assignment_due", title: "Bài tập 4 sắp đến hạn", body: "Hạn nộp 23:59 ngày 03/12/2026.", data_json: { cohort_id: COHORT_LIVE, assignment_id: ASSIGNMENT_OPEN }, created_at: vn("2026-11-29", "08:00"), read_at: null },
  { id: 802, type: "submission_reviewed", title: "Bài tập 3 đã được chấm", body: "Kết quả: đạt.", data_json: { cohort_id: COHORT_LIVE }, created_at: vn("2026-11-24", "10:30"), read_at: vn("2026-11-24", "11:00") },
];

// ---------------------------------------------------------------------------------------------
// Giảng viên / quản trị
// ---------------------------------------------------------------------------------------------

const staffCohort = (id: string, code: string, title: string, mode: "live" | "self_paced", enrolled: number) => ({
  id,
  code,
  title,
  status: "in_progress",
  start_date: mode === "live" ? "2026-11-02" : "2026-09-14",
  end_date: null,
  timezone: TZ,
  capacity: 30,
  enrolled_count: enrolled,
  my_role: "trainer",
  delivery_mode: mode,
  self_paced_pace_days: mode === "self_paced" ? 7 : null,
  zalo_group_invite_url: null,
  cho_phep_hoi_be_thong: false,
});

export const staffCohorts = {
  success: true,
  next_cursor: null,
  data: [
    staffCohort("101", "AI-K12", "AI ứng dụng cho công việc văn phòng — Khoá 12", "live", 24),
    staffCohort("102", "TH-K03", "Viết nội dung với AI — Tự học Khoá 3", "self_paced", 12),
  ],
};

const staffSession = (id: number, order: number, title: string, startIso: string, status: string) => ({
  id,
  session_date: startIso,
  duration_minutes: 120,
  end_time: addMinutes(startIso, 120),
  status,
  is_released: true,
  lesson: { id: 200 + order, order_index: order, title },
  assignment_deadline: null,
  meeting_provider: "zoom",
  meeting_url: "https://example.test/zoom/demo",
  meeting_passcode: null,
  meeting_recording_id: null,
  location: null,
  bai_tap_bat_buoc: false,
  co_bai_tap: false,
  staffing: {
    lead: { user_id: "9002", ho_ten: "Trần Quốc Bảo" },
    assistant: null,
    technician: null,
    missingLead: false,
    missingAssistant: true,
  },
});

export const staffSessionsByCohort: Record<string, unknown> = {
  "101": {
    success: true,
    next_cursor: null,
    data: LIVE_DATES.map((date, index) => staffSession(1001 + index, index + 1, LIVE_TITLES[index] ?? `Buổi ${index + 1}`, vn(date, "19:30"), index < 4 ? "completed" : "scheduled")),
  },
  "102": { success: true, next_cursor: null, data: [] },
};

export const staffProgressByCohort: Record<string, unknown> = {
  "101": {
    success: true,
    data: {
      pending_review_count: 2,
      students_missing_count: 3,
      assignments: [
        {
          assignment_id: "501",
          title: "Bài tập 4: Báo cáo từ bảng tính",
          session_id: "1004",
          session_date: vn("2026-11-23", "19:30"),
          deadline: vn("2026-12-03", "23:59"),
          is_overdue: false,
          counts: { submitted: 2, needs_revision: 0, passed: 19, not_submitted: 3 },
          missing: [{ user_id: "9103", ho_ten: "Đỗ Gia Huy" }],
        },
      ],
      students: [],
    },
  },
  "102": { success: true, data: { pending_review_count: 0, students_missing_count: 0, assignments: [], students: [] } },
};

/** Giảng viên chính của buổi: cửa sổ mở phòng bắt đầu trước giờ học 15 phút nên giờ giả lập (10:00) chưa tới. */
export const hostState = { success: true, data: { enabled: false, opensAt: vn("2026-11-30", "19:15"), closesAt: vn("2026-11-30", "22:00"), mode: "host" } };

export const assistantSessionsEmpty = { success: true, data: { sessions: [] as unknown[] } };

export const staffSubmissionsByCohort: Record<string, unknown> = {
  "101": {
    success: true,
    next_cursor: null,
    data: [
      { id: "4401", status: "submitted", attempt_no: 1, is_late: false, submitted_at: vn("2026-11-29", "20:15"), assignment: { id: "501", title: "Bài tập 4: Báo cáo từ bảng tính" }, session: { id: "1004", session_date: vn("2026-11-23", "19:30") }, student: { user_id: "9101", ho_ten: "Phạm Thu Hà" } },
      { id: "4402", status: "submitted", attempt_no: 2, is_late: true, submitted_at: vn("2026-11-29", "22:40"), assignment: { id: "501", title: "Bài tập 4: Báo cáo từ bảng tính" }, session: { id: "1004", session_date: vn("2026-11-23", "19:30") }, student: { user_id: "9102", ho_ten: "Võ Minh Khoa" } },
    ],
  },
  "102": { success: true, next_cursor: null, data: [] },
};

export const adminOverview = {
  success: true,
  data: {
    generated_at: NOW,
    running_cohorts: [
      { id: "101", code: "AI-K12", title: "AI ứng dụng cho công việc văn phòng — Khoá 12", course_title: "AI ứng dụng cho công việc văn phòng", delivery_mode: "live", status: "in_progress", capacity: 30, active_enrollments: 24 },
      { id: "102", code: "TH-K03", title: "Viết nội dung với AI — Tự học Khoá 3", course_title: "Viết nội dung với AI", delivery_mode: "self_paced", status: "in_progress", capacity: 30, active_enrollments: 12 },
    ],
    upcoming_sessions: [{ id: "1005", cohort_id: "101", cohort_code: "AI-K12", session_date: vn("2026-11-30", "19:30"), lesson_title: "Tự động hoá việc lặp lại" }],
    recent_attendance: [{ session_id: "1004", cohort_id: "101", cohort_code: "AI-K12", session_date: vn("2026-11-23", "19:30"), lesson_title: "Phân tích dữ liệu bảng tính", attended_count: 21, enrolled_count: 24 }],
    attention: {
      sessions_missing_venue: [],
      open_sessions_without_deadline: [],
      learners_without_class: { count: 2, sample: [{ user_id: "9201", display_name: "Đặng Thanh Tâm" }, { user_id: "9202", display_name: "Huỳnh Ngọc Lan" }] },
      cohorts_without_documents: [{ cohort_id: "102", cohort_code: "TH-K03", title: "Viết nội dung với AI — Tự học Khoá 3" }],
    },
  },
};

export const khaoSatClosed = {
  success: true,
  data: { assignment_id: "601", open: false, submitted: false, intro: "", thank_you: "", questions: [], sessions: [] },
};

export const websiteOrdersSummary = { success: true, data: { needs_review: 1 } };

export const learnerHubCounts = { success: true, data: { website_orders_needs_review: 1, learners_without_class: 2, zalo_link_requests_pending: 0 } };

export const certificatePublic = {
  success: true,
  data: {
    ma: CERT_CODE,
    trang_thai: "hieu_luc",
    ho_ten: "Nguyễn Thị Minh Anh",
    ten_khoa: "AI ứng dụng cho công việc văn phòng",
    ten_lop: "Khoá 11",
    so_buoi: 8,
    ngay_bat_dau: "2026-09-07",
    ngay_ket_thuc: "2026-10-26",
    ngay_cap: "2026-10-30",
    nguoi_ky: [{ ho_ten: "Lê Hoàng Cường", chuc_danh: "Giám đốc đào tạo" }],
  },
};
