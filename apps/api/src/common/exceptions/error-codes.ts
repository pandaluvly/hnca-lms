/**
 * Error Vocabulary Currently Safe To Use — SPEC-api §11.2 nguyên văn.
 * KHÔNG thêm code mới vào đây mà không có contract nguồn (higher SSoT hoặc
 * route đã freeze). Xem §11.3 Error Reconciliation Register cho các code
 * đang bị khoá / chưa được dùng.
 */
export const HNCA_ERROR_CODES = [
  "BAD_REQUEST",
  "VALIDATION_FAILED",
  "INVALID_OR_EXPIRED_TOKEN",
  "INVALID_MIME_TYPE",
  "FILE_SIZE_EXCEEDS_LIMIT",
  "FILE_TOO_LARGE",
  "ACTION_MISMATCH_WITH_DECISION",
  "EMPTY_CURRICULUM",
  "UNPUBLISHED_CURRICULUM",
  "INVALID_COUPON",
  "NOT_ELIGIBLE_FOR_REFUND",
  "UPLOAD_INTENT_UNVERIFIED",
  "INVALID_MAGIC_BYTES",
  "FORM_CLOSED",
  "SURVEY_NOT_OPEN",
  "UNAUTHORIZED",
  "INVALID_SERVICE_KEY",
  "INVALID_SIGNATURE",
  "FORBIDDEN",
  "NOT_ENROLLED",
  "NOT_ASSIGNED",
  "INVALID_DECISION_NONCE",
  "LOCKED_CURRICULUM_ACCESS",
  "NOT_FOUND",
  "COHORT_NOT_FOUND",
  "USER_NOT_FOUND",
  // Tài khoản đã bị vô hiệu hoá (`nguoi_dung.is_active = false`). Mã RIÊNG, không gộp vào
  // `FORBIDDEN`: bot map câu trả lời cho học viên THEO MÃ, nên gộp là học viên nhận câu "không có
  // quyền thực hiện thao tác này" — sai hướng, họ sẽ đi hỏi quyền thay vì hỏi vì sao bị dừng.
  // Panda chốt 07/09/2026.
  "ACCOUNT_DEACTIVATED",
  "ASSIGNMENT_NOT_FOUND",
  "LESSON_NOT_FOUND", // POST /v1/me/cohorts/:cohortId/lessons/:lessonId/progress — absent or outside actor cohort curriculum
  "THREAD_NOT_FOUND",
  "CONNECTION_NOT_FOUND",
  "SOURCE_NOT_FOUND",
  "OBJECT_NOT_FOUND_ON_STORAGE",
  "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD",
  "CONCURRENT_REQUEST_IN_PROGRESS",
  "LEASE_LOST",
  "TOKEN_ALREADY_USED_BY_OTHER_USER",
  "COHORT_FULL",
  "CURRICULUM_ALREADY_PUBLISHED",
  "INVALID_STATE_TRANSITION",
  "SESSION_ALREADY_COMPLETED",
  "MAX_ATTEMPTS_REACHED",
  "SUBMISSION_PENDING_REVIEW",
  "SUBMISSION_ALREADY_REVIEWED",
  "ALREADY_REFUNDED",
  "DEFERRAL_ALREADY_USED",
  "TICKET_ALREADY_CLOSED",
  "TICKET_EXPIRED_OR_CLOSED",
  "ALREADY_SUBMITTED",
  "ATTEMPT_ALREADY_ATTACHED",
  "UPLOAD_INTENT_EXPIRED",
  "UNPROCESSABLE_ENTITY",
  "INTERNAL_SERVER_ERROR",
  // Route-scoped codes từ §11.3 Reconciliation Register — dùng ĐÚNG route
  // ghi trong bảng đó, không suy diễn sang route khác:
  "CONTEXT_FORBIDDEN", // Bot/tool context gate (TOOL-01), CONTRA-15 vẫn mở
  "INSUFFICIENT_ROLE", // Bot staff-tool role denial (TOOL-05)
  // v2.6 — POST /v1/cohorts/:id/telegram-contexts (Việc 4, SPEC-web §8 /
  // SPEC-api §14, xem .ai/PLAN-telegram-contexts-write-path.md):
  "INVALID_MESSAGE_THREAD_ID", // cohort_group gửi message_thread_id != 0
  "TELEGRAM_CHAT_ALREADY_BOUND", // (chat_id, thread_id) đã bị context KHÁC chiếm
  "CONTEXT_ALREADY_PROVISIONED", // đã có context active cùng loại, thiếu replace_existing:true
  // 2026-09-03 — Account Claim, contract nguồn `.ai/DR-auth-google-bootstrap.md`
  // D3 (Panda duyệt). Hai code này THAY placeholder `UNPROCESSABLE_ENTITY` mà
  // `UsersService.claimUserAccount` tự ghi là "KHÔNG coi là đã đóng":
  "ACCOUNT_NOT_PROVISIONED", // không có nguoi_dung nào mang email đã verify -> chưa được ghi danh
  "EMAIL_ALREADY_CLAIMED", // email đã bị một auth_user_id KHÁC chiếm (xung đột danh tính)
  // 2026-09-05 — 7 lệnh khai sinh dữ liệu, contract nguồn `docs/spec/SPEC-web.md`
  // §8 v4.11 (Panda duyệt 03/09) + §8a. Mỗi code dưới đây có ĐÚNG một dòng
  // trong bảng Command Contract Matrix — không suy diễn sang route khác.
  "COURSE_SLUG_TAKEN", // POST /v1/courses — slug đã tồn tại
  "COURSE_NOT_FOUND", // POST /v1/curriculum-versions — course_id không tồn tại
  "VERSION_CODE_TAKEN", // POST /v1/curriculum-versions — UNIQUE(course_id, version_code)
  "CURRICULUM_NOT_DRAFT", // POST .../lessons (version không draft) + POST /v1/lessons/:id/assignment (version archived) — INV-002
  "ORDER_INDEX_TAKEN", // POST /v1/curriculum-versions/:id/lessons — UNIQUE(version, order_index)
  "ASSIGNMENT_ALREADY_EXISTS", // POST /v1/lessons/:id/assignment — lesson_id UNIQUE (1-1)
  "INVALID_SCORE_RANGE", // POST /v1/lessons/:id/assignment — chk_passing_le_max
  // Lát B — lệnh 5 và 6:
  "COHORT_CODE_TAKEN", // POST /v1/cohorts — cohorts.code UNIQUE
  "CURRICULUM_COURSE_MISMATCH", // POST /v1/cohorts — INV-011 (version phải thuộc đúng course)
  "INVALID_DATE_RANGE", // POST /v1/cohorts — chk_cohort_dates
  "LESSON_NOT_IN_CURRICULUM", // POST /v1/cohorts/:id/sessions — INV-002
  "SESSION_ALREADY_EXISTS", // POST /v1/cohorts/:id/sessions — UNIQUE(cohort_id, lesson_id)
  // Lệnh mở buổi bằng tay — `SPEC-web.md §8` (v4.14, 2026-09-08), DR D4.
  // Contract nguồn đã freeze ở commit baseline của delivery run, nên hai code
  // này thoả điều kiện "có contract nguồn" ở đầu file.
  "SESSION_NOT_FOUND", // POST /v1/cohort-sessions/:id/release — buổi không tồn tại
  // `.ai/DC-co-hoi-be-thong-va-han-nop-bai.md` QĐ4/QĐ6 — hạn nộp trước giờ bắt đầu buổi
  // (`chk_cohort_sessions_deadline_after_start`, migration 051): tạo buổi, dời buổi, sửa hạn nộp.
  "DEADLINE_BEFORE_SESSION",
  // `.ai/DC-zoom-buoc-1.md` QĐ5 — tạo/dời buổi hoặc bật `zoom_auto` làm hai buổi Zoom (một host) chồng giờ.
  "ZOOM_LICENSE_CONFLICT",
  // `.ai/DC-zoom-buoc-1.md` QĐ6/QĐ7 (T7) — `POST /v1/cohort-sessions/:id/host-token`, `GET .../host-key`,
  // `GET .../presence`: lớp chưa bật `zoom_auto`, buổi chưa có meeting hoặc không còn `scheduled`.
  "ZOOM_MEETING_NOT_READY",
  // Cùng nhóm route: bây giờ nằm ngoài khung `[giờ buổi − 30′, giờ buổi + thời lượng]`.
  "ZOOM_OUTSIDE_WINDOW",
  // `.ai/DC-zoom-t6-vao-hoc-web.md` — `POST /v1/me/cohort-sessions/:id/join-token` và `POST /v1/cohort-sessions/:id/staff-join-token`:
  // người gọi chưa có registrant Zoom `created` của chính mình cho buổi này (học bù, đang tạo, hoặc người nhân sự thiếu email).
  "ZOOM_REGISTRANT_NOT_READY",
  // `POST /v1/cohort-sessions/:id/host-token`, `GET .../host-key`, `GET .../cohost-candidates`: người gọi là trợ giảng hoặc
  // kỹ thuật viên của buổi, không phải giảng viên chính (`session_staff.role = 'lead'`) và không phải admin.
  "ZOOM_HOST_LEAD_ONLY",
  // `.ai/DC-zoom-buoc-1.md` T9 — `GET /v1/me/cohort-sessions/:id/transcript` và `GET /v1/cohort-sessions/:id/transcript`:
  // người gọi được xem buổi nhưng phần này chưa có bản chữ nào xong.
  "TRANSCRIPT_NOT_READY",
  // `POST /v1/stt/jobs/:id/complete`: khoá VTT dịch vụ báo không có trên R2 (khác `OBJECT_NOT_FOUND_ON_STORAGE`, 404, của nộp bài).
  "STT_OUTPUT_NOT_ON_STORAGE",
  // `.ai/DC-lop-tat-hoi-be-thong.md` H8 — `POST /v1/me/assistant/messages` khi người hỏi không còn
  // được hỏi Bé Thông (lớp tắt cờ hoặc đã hết khoá). `details.ly_do`: `lop_tat` | `het_khoa`.
  "ASSISTANT_NOT_ENABLED",
  // `.ai/DR-mcp-kho-kien-thuc.md` D4 — `GET /v1/me/knowledge/documents?title=` khớp nhiều tài liệu:
  // `details.documents` là danh sách `{ id, title }` (tối đa 20) để người gọi chọn lại.
  "KNOWLEDGE_DOCUMENT_AMBIGUOUS",
  // `.ai/DC-kho-tu-nap-tu-repo.md` D5 — `DELETE /v1/admin/knowledge-documents/:id` và `GET .../:id/download` trên bài
  // `nguon = 'repo'` (nạp tự động từ bộ tài liệu của Bé Thông): không xoá, không có tệp để tải.
  "KNOWLEDGE_DOCUMENT_REPO_MANAGED",
  "SESSION_ALREADY_RELEASED", // POST /v1/cohort-sessions/:id/release — CAS ghi 0 dòng
  "LESSON_NOT_RELEASED", // POST /v1/me/cohorts/:cohortId/lessons/:lessonId/progress — actor may access lesson but session is still closed
  "LESSON_NOT_MANUAL", // POST /v1/cohorts/:cohortId/lessons/:lessonId/progress/:enrollmentId/complete — only manual policy accepts staff completion
  // Lệnh gán giảng viên — `SPEC-web.md §8` (v4.14, 2026-09-08), DR D6.
  "NOT_A_TRAINER_OR_MENTOR", // POST /v1/cohorts/:id/trainers — người được gán chưa có role trainer/mentor/academic_admin
  "SESSION_STAFF_CONFLICT", // PUT staffing — UNIQUE session/role hoặc session/user
  "STAFF_NOT_ASSIGNED_TO_COHORT", // PUT staffing — assignee thiếu trainer_assignments của lớp
  "STAFF_HAS_OPEN_ESCALATIONS", // DELETE cohort trainer — ticket đang mở phải được chuyển trước
  "INVALID_DURATION", // POST /v1/cohorts/:id/sessions — duration_minutes BETWEEN 15 AND 600
  // Staff ghi link recording — `SPEC-web.md §8` (v4.15.2, 2026-09-11), DR-web-hoc-vien-v1 D4.
  "UNSUPPORTED_RECORDING_URL", // POST /v1/cohort-sessions/:id/recording — url không phải link YouTube hợp lệ
  "SESSION_NOT_ENDED", // POST /v1/cohort-sessions/:id/recording — CAS ghi 0 dòng vì end_time > now()
  "CHAPTER_START_TAKEN", // POST/PATCH /v1/cohort-sessions/:id/video-chapters — buổi đã có chương ở đúng giây đó
  "RECORDING_FILE_NOT_FOUND", // GET /v1/cohort-sessions/:id/recording/download — phần/loại file này chưa có để tải
  // Staff sửa địa điểm — `SPEC-web.md §8` (D16, 2026-09-11), DR-web-hoc-vien-v1 §7.
  "INVALID_LOCATION_MAP_URL", // PUT /v1/cohort-sessions/:id/location — map_url không bắt đầu https://
  // Check-in QR xoay vòng — `SPEC-web.md §8`, DR-web-hoc-vien-v1 §7 D17, PLAN-web-hoc-vien-F-offline
  // Task 3.
  "SESSION_NO_LOCATION", // POST /v1/me/cohort-sessions/:id/check-in — buổi không có địa điểm
  "CHECKIN_NOT_OPENED", // GET .../check-in/code + POST /v1/me/.../check-in — checkin_secret NULL (chưa mở)
  "CHECKIN_WINDOW_CLOSED", // POST /v1/me/cohort-sessions/:id/check-in — ngoài [giờ bắt đầu-30', giờ kết thúc]
  "INVALID_CHECKIN_CODE", // POST /v1/me/cohort-sessions/:id/check-in — mã không khớp cửa sổ hiện tại/ngay trước
  // Quản trị sửa tay điểm danh — `.ai/DC-sua-tay-diem-danh.md`.
  "KHOANG_DA_DOI", // POST .../zoom-intervals/(un)assign — số khoảng cập nhật được khác số id gửi lên
  "BUOI_KHONG_CO_ZOOM", // thao tác cần tính lại mà buổi không có actual_ended_at
  "GHI_DANH_KHONG_THUOC_LOP", // gán/ghi đè — ghi danh không thuộc lớp của buổi hoặc không ở active/completed
  "KHOANG_KHONG_BO_GAN_DUOC", // POST .../zoom-intervals/unassign — khoảng không phải gán tay (assigned_by IS NULL)
  // Lát C — lệnh 7:
  "ALREADY_ENROLLED", // POST /v1/enrollments — UNIQUE(user_id, cohort_id), INV-005
  "SDT_TAKEN", // PATCH /v1/me + POST /v1/enrollments — UNIQUE(sdt_chuan) khi số thuộc user khác
  "COHORT_NOT_ACCEPTING", // POST /v1/enrollments — cohort không ở trạng thái nhận ghi danh
  "TOO_MANY_REQUESTS", // POST /v1/staff/cohorts/:id/zalo-link-reminders — lớp đã gửi nhắc trong 1 giờ qua
  "COHORT_MISSING_ZALO_GROUP", // mở ghi danh / ghi danh tay / xoá link khi lớp chưa có hoặc sẽ mất link nhóm Zalo
  "COHORT_HAS_ENROLLMENTS", // POST /v1/cohorts/:id/return-to-draft — lớp còn ghi danh active/suspended
  "ENROLLMENT_NOT_REOPENABLE", // POST /v1/cohorts/:cohortId/enrollments/existing-user — ghi danh đã completed/refunded/transferred/deferred
  // v4.12 (Panda chốt 06/09/2026) — `SPEC-web` §8 dòng `POST /v1/cohorts`:
  "ARCHIVED_CURRICULUM", // POST /v1/cohorts — INV-001 vế hai: version archived không gán được cho cohort MỚI
  // 2026-09-06 — phát hiện khi nghiệm thu §V9 nhánh (a-runtime): cắt DB lúc app
  // đang chạy thì `GET /health/ready` trả ĐÚNG status 503, nhưng body mang
  // `code: "INTERNAL_SERVER_ERROR"` — một mã lỗi nói SAI về chính nó. Nguyên
  // nhân: `HncaExceptionFilter.fallbackCodeForStatus()` không có nhánh cho 503
  // nên rơi `default`. Cùng họ bệnh với loạt 6 mã đóng cùng ngày, chỉ khác
  // chiều: ở đó là mã THIẾU status, ở đây là status THIẾU mã.
  "SERVICE_UNAVAILABLE", // GET /health/ready — ServiceUnavailableException khi DB không với tới được
  // D21 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 3) — nộp bài
  // (`POST /v1/assignments/:id/submissions`, web + bot dùng chung `SubmissionsService`), server tự
  // xác nhận file trên R2 (HEAD object) TRƯỚC khi gắn vé, sửa giả định sai của D5.
  "FILE_NOT_VERIFIED_ON_STORAGE", // object thiếu / sai dung lượng / sai loại — gộp một mã (đã gọi được R2, chỉ là file không khớp)
  "UPSTREAM_UNAVAILABLE", // R2 lỗi mạng lúc HEAD — lỗi TẠM THỜI, KHÔNG đánh dấu hỏng vé
  // D29 (`.ai/DR-web-hoc-vien-v1.md` §10, `.ai/PLAN-web-hoc-vien-H.md` Task H4, 12/09/2026 tối) —
  // `PUT /v1/me/assignments/:id/draft` từ chối khi `attempts_seen` client gửi lệch số lượt nộp
  // thật đếm được TRONG khoá advisory (đóng race "nháp ma": PUT cũ về sau POST nộp bài tạo lại
  // nháp đã bị xoá). Không ghi, không xoá gì khi mã này ném ra.
  "DRAFT_STALE",
  // Mục 3+5 (`.ai/DC-be-thong-web-muc-3-5.md` §2/§7, `.ai/DR-be-thong-web-v1.md` §8.1) — `POST /v1/me/assistant/messages`.
  // API chỉ trả CODE; câu tiếng Việt cho học viên nằm ở `@hnca/assistant`.
  // (contract §2: "Câu hiển thị cho học viên nằm ở packages/assistant... API chỉ trả code").
  "ASSISTANT_USER_DAILY_LIMIT", // đã hỏi đủ 30 câu/ngày (ngày Asia/Ho_Chi_Minh)
  "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED", // chi phí hệ thống hôm nay ≥ $10 (trần thảm hoạ, §3)
  "ASSISTANT_UPSTREAM_ERROR", // Anthropic lỗi/timeout — vẫn tính vào 30 câu (contract §7 quyết định 4)
  "ASSISTANT_ATTACHMENT_TOO_LARGE",
  "ASSISTANT_ATTACHMENT_UNSUPPORTED",
  // "AI đọc giúp" (`.ai/DC-ai-ho-tro-kiem-bai.md` §5/§6) — `POST /v1/submissions/:id/ai-doc-giup`.
  "AI_DOC_GIUP_SUBMISSION_DAILY_LIMIT", // bài nộp đã được đọc 3 lượt trong ngày (Asia/Ho_Chi_Minh)
  "AI_DOC_GIUP_UNREADABLE", // model trả sai khuôn hoặc có trường điểm — không trả gì cho client
  "ZALO_NOT_LINKED",
  "ZALO_GROUP_NOT_ASSIGNED",
  "ZALO_GROUP_NOT_MEMBER",
  // DC-zalo-T1b Task 3 (`.ai/DC-zalo-T1b.md` §"Quyết định thiết kế" mục 6/7) — staff duyệt/từ chối
  // ca lạ, học viên/staff tự gỡ.
  "ZALO_LINK_REQUEST_NOT_PENDING", // POST /v1/admin/zalo-link-requests/:id/{approve,reject} — request đã resolved từ trước (CAS 0 dòng)
  "ZALO_ALREADY_LINKED", // POST .../approve — INSERT zalo_links vi phạm unique (user_id đích hoặc zalo_user_id đã có liên kết hoạt động, race)
  "ZALO_LINK_NOT_FOUND", // DELETE /v1/me/zalo-link, POST /v1/admin/zalo-links/:id/unlink — không có liên kết đang hoạt động để gỡ
  "ZALO_TARGET_NOT_STUDENT", // POST .../approve — `userId` staff gõ không tồn tại HOẶC không có vai student (cùng tiêu chí resolveByPhone)
  "ZALO_GROUP_ASSIGNMENT_CONFLICT",
  // Mục Tài liệu (`.ai/DR-thu-vien-tai-lieu.md` §4) — mọi route `/v1/thu-vien/*` và tool MCP `library_*`.
  "THU_VIEN_KHONG_CO_QUYEN", // chưa từng học (không có ghi danh active/completed) và không phải staff
  "THU_VIEN_VIDEO_DA_NHAP", // POST /v1/thu-vien/video — meeting Zoom này đã gắn buổi học hoặc đã nhập thành bài video
  "THU_VIEN_BAI_NGUON_REPO", // route ghi trên bài đội (có repo_path): nội dung do repo quản, không sửa qua web/API
  "THU_VIEN_QUA_SO_LAN_GUI", // POST /v1/thu-vien/bai/:id/gui — quá 10 lần gửi duyệt trong ngày (giờ Việt Nam)
  "THU_VIEN_QUA_SO_BINH_LUAN", // POST /v1/thu-vien/bai/:id/binh-luan — quá 60 bình luận trong 60 phút
  // POST /v1/integrations/website/orders/:ma_don_hang/withdraw — `.ai/GUI-WEBSITE-dau-noi-don-da-thanh-toan.md` §7.
  "WEBSITE_ORDER_NOT_FOUND", // hnca chưa nhận đơn này
  "WEBSITE_ORDER_PAID", // đơn có tiền: chỉ rút được đơn 0đ
  "WEBSITE_ORDER_IN_USE", // học viên đã có hoạt động trong lớp
  "WEBSITE_ORDER_NOT_WITHDRAWABLE", // đơn đang chờ xử lý tay, hoặc ghi danh không ở trạng thái rút được
] as const;

export type HncaErrorCode = (typeof HNCA_ERROR_CODES)[number];

export const HTTP_STATUS_BY_ERROR_CODE: Partial<Record<HncaErrorCode, number>> =
  {
    BAD_REQUEST: 400,
    VALIDATION_FAILED: 400,
    INVALID_OR_EXPIRED_TOKEN: 400,
    INVALID_MIME_TYPE: 400,
    FILE_SIZE_EXCEEDS_LIMIT: 400,
    FILE_TOO_LARGE: 400,
    ACTION_MISMATCH_WITH_DECISION: 400,
    // INVALID_DECISION_NONCE thiếu ở đây trước B12 — cùng loại gap FORM_CLOSED
    // gặp ở B11 (code có trong HNCA_ERROR_CODES nhưng chưa route nào thật sự
    // throw nó nên gap không lộ ra). API-BOT-07 (`POST /v1/bot/join-requests/
    // complete`, SPEC-api §13.2) đóng băng "403 INVALID_DECISION_NONCE" —
    // thêm tường minh, không suy đoán, tránh HncaException fallback `?? 500`.
    INVALID_DECISION_NONCE: 403,
    // FORM_CLOSED thiếu ở đây từ lúc code được thêm vào HNCA_ERROR_CODES —
    // B11 (FormsModule) là route ĐẦU TIÊN thật sự throw mã này, phát hiện
    // qua review_diff độc lập: thiếu dòng này khiến HncaException fallback
    // `?? 500` thay vì `400 FORM_CLOSED` theo SPEC-api §14.
    FORM_CLOSED: 400,
    SURVEY_NOT_OPEN: 403,
    UNAUTHORIZED: 401,
    INVALID_SERVICE_KEY: 401,
    ZALO_NOT_LINKED: 403,
    ZALO_GROUP_NOT_ASSIGNED: 403,
    ZALO_GROUP_NOT_MEMBER: 403,
    ZALO_GROUP_ASSIGNMENT_CONFLICT: 409,
    INVALID_SIGNATURE: 401,
    FORBIDDEN: 403,
    NOT_ENROLLED: 403,
    NOT_ASSIGNED: 403,
    LOCKED_CURRICULUM_ACCESS: 403,
    CONTEXT_FORBIDDEN: 403,
    INSUFFICIENT_ROLE: 403,
    NOT_FOUND: 404,
    COHORT_NOT_FOUND: 404,
    USER_NOT_FOUND: 404,
    // 403 chứ không 401: danh tính XÁC ĐỊNH được, chỉ là không còn được phép dùng.
    ACCOUNT_DEACTIVATED: 403,
    ASSIGNMENT_NOT_FOUND: 404,
    LESSON_NOT_FOUND: 404,
    THREAD_NOT_FOUND: 404,
    CONNECTION_NOT_FOUND: 404,
    SOURCE_NOT_FOUND: 404,
    OBJECT_NOT_FOUND_ON_STORAGE: 404,
    IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD: 409,
    CONCURRENT_REQUEST_IN_PROGRESS: 409,
    LEASE_LOST: 409,
    TOKEN_ALREADY_USED_BY_OTHER_USER: 409,
    COHORT_FULL: 409,
    CURRICULUM_ALREADY_PUBLISHED: 409,
    INVALID_STATE_TRANSITION: 409,
    SESSION_ALREADY_COMPLETED: 409,
    SESSION_STAFF_CONFLICT: 409,
    MAX_ATTEMPTS_REACHED: 409,
    SUBMISSION_PENDING_REVIEW: 409,
    SUBMISSION_ALREADY_REVIEWED: 409,
    ALREADY_REFUNDED: 409,
    DEFERRAL_ALREADY_USED: 409,
    TICKET_ALREADY_CLOSED: 409,
    TICKET_EXPIRED_OR_CLOSED: 409,
    ALREADY_SUBMITTED: 409,
    ATTEMPT_ALREADY_ATTACHED: 409,
    UPLOAD_INTENT_EXPIRED: 409,
    UNPROCESSABLE_ENTITY: 422,
    STAFF_NOT_ASSIGNED_TO_COHORT: 422,
    STAFF_HAS_OPEN_ESCALATIONS: 409,
    // D3: "chưa được ghi danh" là 403 (đã xác thực danh tính, nhưng không có
    // quyền vào vì chưa ai tạo suất học) — KHÔNG phải 401 (401 nghĩa "đăng
    // nhập lại đi", mà đăng nhập lại bao nhiêu lần cũng không đổi kết quả).
    ACCOUNT_NOT_PROVISIONED: 403,
    EMAIL_ALREADY_CLAIMED: 409,
    // 7 lệnh khai sinh (SPEC-web §8 v4.11) — map tường minh, KHÔNG để rơi vào
    // fallback `?? 500` của HncaException (đúng lỗi đã trả giá ở FORM_CLOSED).
    COURSE_SLUG_TAKEN: 409,
    COURSE_NOT_FOUND: 404,
    VERSION_CODE_TAKEN: 409,
    CURRICULUM_NOT_DRAFT: 409,
    ORDER_INDEX_TAKEN: 409,
    ASSIGNMENT_ALREADY_EXISTS: 409,
    INVALID_SCORE_RANGE: 400,
    COHORT_CODE_TAKEN: 409,
    CURRICULUM_COURSE_MISMATCH: 400,
    INVALID_DATE_RANGE: 400,
    LESSON_NOT_IN_CURRICULUM: 400,
    SESSION_ALREADY_EXISTS: 409,
    SESSION_NOT_FOUND: 404,
    DEADLINE_BEFORE_SESSION: 400,
    ZOOM_LICENSE_CONFLICT: 409,
    ZOOM_MEETING_NOT_READY: 409,
    ZOOM_OUTSIDE_WINDOW: 409,
    ZOOM_REGISTRANT_NOT_READY: 409,
    ZOOM_HOST_LEAD_ONLY: 403,
    TRANSCRIPT_NOT_READY: 404,
    STT_OUTPUT_NOT_ON_STORAGE: 409,
    ASSISTANT_NOT_ENABLED: 403,
    KNOWLEDGE_DOCUMENT_AMBIGUOUS: 409,
    KNOWLEDGE_DOCUMENT_REPO_MANAGED: 409,
    SESSION_ALREADY_RELEASED: 409,
    LESSON_NOT_RELEASED: 409,
    LESSON_NOT_MANUAL: 409,
    NOT_A_TRAINER_OR_MENTOR: 400,
    INVALID_DURATION: 400,
    UNSUPPORTED_RECORDING_URL: 400,
    SESSION_NOT_ENDED: 409,
    CHAPTER_START_TAKEN: 409,
    RECORDING_FILE_NOT_FOUND: 404,
    INVALID_LOCATION_MAP_URL: 400,
    SESSION_NO_LOCATION: 409,
    CHECKIN_NOT_OPENED: 409,
    CHECKIN_WINDOW_CLOSED: 409,
    INVALID_CHECKIN_CODE: 400,
    KHOANG_DA_DOI: 409,
    BUOI_KHONG_CO_ZOOM: 409,
    GHI_DANH_KHONG_THUOC_LOP: 409,
    KHOANG_KHONG_BO_GAN_DUOC: 409,
    ALREADY_ENROLLED: 409,
    SDT_TAKEN: 409,
    COHORT_NOT_ACCEPTING: 409,
    COHORT_MISSING_ZALO_GROUP: 409,
    COHORT_HAS_ENROLLMENTS: 409,
    ENROLLMENT_NOT_REOPENABLE: 409,
    TOO_MANY_REQUESTS: 429,
    ARCHIVED_CURRICULUM: 400,

    // ---------------------------------------------------------------------
    // BUG CÓ SẴN — LOẠT 6 MÃ THIẾU STATUS, đóng 2026-09-06.
    // (`ARCHIVED_CURRICULUM` ngay trên KHÔNG thuộc nhóm này: nó là mã MỚI của
    //  v4.12, chưa từng tồn tại nên không thể "thiếu status".)
    //
    // Phát hiện khi thêm dòng `ARCHIVED_CURRICULUM` ngay trên, review độc lập
    // (Claude/Opus) bắt tiếp phần còn sót. Bản chất: `HTTP_STATUS_BY_ERROR_CODE`
    // là `Partial<Record<...>>`, nên mã nằm trong `HNCA_ERROR_CODES` mà THIẾU
    // dòng ở đây KHÔNG hề lỗi typecheck — nó lặng lẽ rơi vào fallback `?? 500`
    // của `HncaException` (`hnca.exception.ts:32`). Đây là loại lỗi im lặng,
    // đã cắn hai lần trước (`FORM_CLOSED` ở B11, `INVALID_DECISION_NONCE` ở
    // B12 — xem hai comment phía trên); vá lẻ từng mã là cách nó tái sinh.
    //
    // Cả 6 mã dưới đây đều được `04. SPEC-api-v2.5.md` §11.2 freeze **400**.
    // Chia hai nhóm theo mức độ đo được, KHÔNG gộp làm một:
    //
    // (a) CÓ route throw thật ⇒ đang trả 500 SAI ngay lúc này, đo được bằng
    //     grep `code: "<mã>"` trong `apps/api/src`:
    UNPUBLISHED_CURRICULUM: 400, // cohorts.service.ts — POST /v1/cohorts/:id/open-enrollment
    NOT_ELIGIBLE_FOR_REFUND: 400, // enrollment.service.ts + commercial.service.ts — ĐƯỜNG TIỀN
    EMPTY_CURRICULUM: 400, // curriculum.service.ts — POST /v1/curriculum-versions/:id/publish
    UPLOAD_INTENT_UNVERIFIED: 400, // submissions.service.ts — POST /v1/assignments/:id/submissions
    //
    // (b) CHƯA route nào throw (grep xác nhận 0 call site) ⇒ hôm nay chưa sai
    //     được. Vẫn thêm, và đây là chỗ khác với nguyên tắc "không có call site
    //     thật thì không viết" của `outbox-event-emit.schemas.ts`: ở đó thứ bị
    //     suy diễn là SHAPE PAYLOAD (đoán sai tạo an toàn giả); ở đây status đã
    //     được SPEC freeze tường minh, không có gì để đoán, và cái giá của việc
    //     bỏ trống là route tương lai im lặng trả 500. Đăng ký trước rẻ hơn.
    INVALID_COUPON: 400, // POST /v1/orders — Phase 4 Commercial, route chưa tồn tại
    INVALID_MAGIC_BYTES: 400, // xác thực magic bytes upload — chưa có call site
    INTERNAL_SERVER_ERROR: 500,
    SERVICE_UNAVAILABLE: 503, // xem chú thích ở HNCA_ERROR_CODES, mục 2026-09-06
    INVALID_MESSAGE_THREAD_ID: 400,
    TELEGRAM_CHAT_ALREADY_BOUND: 409,
    CONTEXT_ALREADY_PROVISIONED: 409,
    // D21 — xem chú thích ở HNCA_ERROR_CODES, mục Plan G task 3.
    FILE_NOT_VERIFIED_ON_STORAGE: 400,
    UPSTREAM_UNAVAILABLE: 503,
    // D29 — xem chú thích ở HNCA_ERROR_CODES, mục Plan H round 2 Task H4.
    DRAFT_STALE: 409,
    // Mục 3+5 — xem chú thích ở HNCA_ERROR_CODES, `.ai/DC-be-thong-web-muc-3-5.md` §2.
    ASSISTANT_USER_DAILY_LIMIT: 429,
    ASSISTANT_SYSTEM_BUDGET_EXHAUSTED: 503,
    ASSISTANT_UPSTREAM_ERROR: 502,
    ASSISTANT_ATTACHMENT_TOO_LARGE: 413,
    ASSISTANT_ATTACHMENT_UNSUPPORTED: 415,
    AI_DOC_GIUP_SUBMISSION_DAILY_LIMIT: 429,
    AI_DOC_GIUP_UNREADABLE: 502,
    // DC-zalo-T1b Task 3 — xem chú thích ở HNCA_ERROR_CODES.
    ZALO_LINK_REQUEST_NOT_PENDING: 409,
    ZALO_ALREADY_LINKED: 409,
    ZALO_LINK_NOT_FOUND: 404,
    ZALO_TARGET_NOT_STUDENT: 422,
    THU_VIEN_KHONG_CO_QUYEN: 403,
    THU_VIEN_VIDEO_DA_NHAP: 409,
    THU_VIEN_BAI_NGUON_REPO: 409,
    THU_VIEN_QUA_SO_LAN_GUI: 429,
    THU_VIEN_QUA_SO_BINH_LUAN: 429,
    WEBSITE_ORDER_NOT_FOUND: 404,
    WEBSITE_ORDER_PAID: 409,
    WEBSITE_ORDER_IN_USE: 409,
    WEBSITE_ORDER_NOT_WITHDRAWABLE: 409,
  };
