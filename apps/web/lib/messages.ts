/**
 * Câu chữ của các màn "không vui" — thuộc về MÀN HÌNH, không thuộc về `lib/api.ts`.
 *
 * VÌ SAO TÁCH RA (`SPEC-web-ui-staff §6.2`): `api.ts` từng hardcode thông điệp
 * 403 là *"Tài khoản này không có quyền xem nội dung học viên."* — đúng cho màn
 * học viên, **sai** cho màn staff. Một tầng vận chuyển không thể biết màn nào
 * đang gọi nó, nên nó không được phép viết câu cho màn đó. `api.ts` nay chỉ nói
 * SỰ VIỆC (403 ở đường dẫn nào); câu chữ do màn hình chọn.
 */

/** 403 trên các màn học viên. Giữ NGUYÊN VĂN chuỗi đang chạy prod — S-16. */
export const FORBIDDEN_HOC_VIEN = "Tài khoản này không có quyền xem nội dung học viên.";

/**
 * 403 ở MÀN DANH SÁCH `/giang-vien`. Ở đây người dùng CHƯA chọn lớp nào, nên 403
 * chỉ có thể nghĩa là tài khoản thiếu vai staff — không phải chuyện phân công.
 *
 * ⚠️ Bản đầu dùng chung một câu ("không được phân công lớp này") cho cả hai màn.
 * Nó nói SAI LÝ DO ở màn danh sách, và người đọc sẽ đi hỏi quản trị viên gán lớp
 * trong khi vấn đề thật là vai. Review độc lập A3 bắt.
 */
export const FORBIDDEN_STAFF_DANH_SACH = "Tài khoản này không có quyền mở màn giảng viên.";

/** 403 ở MÀN CHI TIẾT một lớp — `CohortResourceGuard` chặn vì không có phân công (§6.2, S-24). */
export const FORBIDDEN_GIANG_VIEN = "Tài khoản này không được phân công lớp này.";

/**
 * 403 của **cổng vai** `/quan-tri/*` (`SPEC-web-ui-staff §5.2` mục 0).
 *
 * Nói về VAI, không nói về lớp: ca sinh ra câu này là giảng viên **đã được gán
 * lớp X** mở `/quan-tri/X` — họ có quyền xem lớp đó thật (R-16 và R-39 đều trả
 * 200), thứ họ không có là quyền đứng ở màn quản trị.
 */
export const FORBIDDEN_QUAN_TRI = "Tài khoản này không có quyền mở màn quản trị.";

/**
 * 403 ở `/thong-bao` (DR D7, Plan B Task 5) — GIỮ PHÒNG HỜ theo cùng khuôn mọi màn khác (§6 "mọi
 * màn xử lý đủ bốn trạng thái"), dù ĐO ĐƯỢC là 403 không thể xảy ra ở route này với cấu hình guard
 * hiện tại: `MeController.listMyNotifications` không mang `@Roles(...)` (`RbacGuard` cho qua khi
 * không có role yêu cầu) và không mang `@CohortScope` (`CohortResourceGuard` trả `true` ngay khi
 * thiếu decorator đó) — có phiên hợp lệ là đủ. Nhánh này chỉ nổ nếu cấu hình guard đổi sau này mà
 * `ForbiddenState` (đăng xuất, không "Thử lại") vẫn là lối thoát đúng hơn `ErrorState`.
 */
export const FORBIDDEN_THONG_BAO = "Tài khoản này không có quyền mở trang thông báo.";

/**
 * Bảng lời cho lỗi khi NỘP BÀI / xin upload-intent (Plan B Task 3, DR D5/D6) — khoá theo
 * `ApiError.code` (Canonical Error Format, `SPEC-web §8b.1`). Dùng ở `AssignmentSection`
 * (component DUY NHẤT gọi `submitAssignmentFlow`/`createAssignmentUploadIntent`).
 *
 * MỘT BẢNG, không phải chuỗi `if` rải trong component (khác `SessionRecordingForm` — nơi đó chỉ có
 * hai mã lỗi đặc thù, không đáng một bảng). Task 3 (Plan B) có TÁM mã khác nhau
 * (`SubmissionsService`/`StorageService`, đối chiếu `apps/api/src/common/exceptions/error-codes.ts`),
 * và Behaviour Task 3 ghi rõ *"bảng lời ở `lib/messages.ts`"*. Plan G task 3 (D21) thêm hai mã nữa
 * (`FILE_NOT_VERIFIED_ON_STORAGE`, `UPSTREAM_UNAVAILABLE`) — cùng bảng, cùng route.
 */
// KHÔNG export — chỉ `submitAssignmentErrorMessage` (dưới đây) đọc bảng này. Export thêm là bề mặt
// không ai dùng (S-6, `knip`) — cùng kỷ luật `meProfileSchema`/`myEnrollmentSchema` ở `lib/schemas.ts`.
const SUBMIT_ASSIGNMENT_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  MAX_ATTEMPTS_REACHED: "Đã dùng hết số lần nộp cho bài này.",
  ALREADY_SUBMITTED: "Bài này đã đạt — không nộp thêm.",
  SUBMISSION_PENDING_REVIEW: "Còn một lần nộp đang chờ chấm — nộp lại được sau khi có kết quả.",
  NOT_ENROLLED: "Bài này chưa mở, hoặc anh/chị không còn trong lớp — không nộp được.",
  ASSIGNMENT_NOT_FOUND: "Không tìm thấy bài tập này.",
  INVALID_MIME_TYPE: "Định dạng file này chưa được hỗ trợ.",
  FILE_SIZE_EXCEEDS_LIMIT: "File vượt quá dung lượng cho phép.",
  UPLOAD_INTENT_EXPIRED: "Phiên tải file đã hết hạn — thử chọn lại file rồi nộp lại.",
  UPLOAD_INTENT_UNVERIFIED: "File chưa tải lên xong — thử chọn lại file rồi nộp lại.",
  // THÊM — review remediation B-T3 (finding "messages.ts thiếu VALIDATION_FAILED"): mã chung của
  // `ZodValidationPipe` (`error-codes.ts`, 400) — có thể tới từ bất kỳ route nào trong luồng này
  // (vd cross-field refine "phải có ít nhất một trong uploadIds/submissionText/externalUrl" của
  // `submitAssignmentBodySchema`), không riêng một field nào nên câu phải chung chung nhưng vẫn nói
  // rõ hơn "lỗi hệ thống" — đây là lỗi Ở PHÍA NGƯỜI NHẬP, không phải máy chủ hỏng.
  VALIDATION_FAILED: "Thông tin gửi lên chưa hợp lệ — kiểm tra lại rồi thử nộp lại.",
  // THÊM — D21 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 3): server tự
  // xác nhận file trên R2 (HEAD object) lúc nộp, thay vì tin vé `pending` không hỏi lại kho lưu
  // trữ. `FILE_NOT_VERIFIED_ON_STORAGE` gộp cả ba lý do (thiếu object / sai dung lượng / sai loại)
  // vào một câu — người dùng cần làm lại đúng MỘT việc (chọn lại file, chờ tải xong rồi mới nộp),
  // không cần phân biệt lý do kỹ thuật nào.
  FILE_NOT_VERIFIED_ON_STORAGE:
    "Không xác nhận được file đã tải lên — kiểm tra đã tải xong đúng file chưa rồi thử nộp lại.",
  // R2 lỗi mạng lúc xác nhận — lỗi TẠM THỜI của hệ thống (vé giữ nguyên, không phải file hỏng),
  // câu phải nói "thử lại", khác hẳn câu trên (đang bảo người dùng CHỌN LẠI FILE).
  UPSTREAM_UNAVAILABLE: "Không kết nối được kho lưu trữ để xác nhận file — thử nộp lại sau ít phút.",
};

/** Câu chung khi lỗi không nằm trong bảng trên (mạng hỏng, 5xx, shape lạ, `error.code` là `null`...). */
export const SUBMIT_ASSIGNMENT_GENERIC_ERROR = "Lỗi từ hệ thống, chưa nộp được — thử lại.";

/**
 * Câu khi chính bước PUT file lên kho lưu trữ hỏng (`UploadFailedError`, `lib/submit-flow.ts`) —
 * KHÁC câu lỗi nộp bài chung: đây chưa bao giờ chạm tới `POST .../submissions` (đúng chốt "upload
 * hỏng giữa chừng không nộp bài nửa vời"), người dùng cần biết để CHỌN LẠI FILE, không phải "thử
 * lại" suông.
 */
export const SUBMIT_ASSIGNMENT_UPLOAD_FAILED = "Tải file lên không thành công — chưa nộp bài, thử chọn lại file.";

/**
 * Tra bảng trên; `code` không khớp gì (kể cả `null` — thân response không đọc được, hoặc lỗi không
 * mang `error.code`) ⇒ câu chung. KHÔNG có nhánh mặc định nào khác trả về `""`/`undefined` — màn
 * hình luôn có MỘT câu để hiện.
 */
export function submitAssignmentErrorMessage(code: string | null): string {
  const found = code !== null ? SUBMIT_ASSIGNMENT_ERROR_MESSAGES[code] : undefined;
  return found ?? SUBMIT_ASSIGNMENT_GENERIC_ERROR;
}

/**
 * Bảng lời cho `/check-in/[sessionId]` (DR D17, Plan F Task 4) — khoá theo `ApiError.code` của
 * `POST /v1/me/cohort-sessions/:id/check-in` (`CohortsService.selfCheckIn`,
 * `apps/api/src/common/exceptions/error-codes.ts`). CÙNG kỷ luật một bảng của
 * `SUBMIT_ASSIGNMENT_ERROR_MESSAGES`: mỗi mã một câu, không rải `if` trong component.
 *
 * `NOT_FOUND` ở route này nghĩa là "buổi không tồn tại, hoặc không thuộc lớp của anh/chị" (docstring
 * `selfCheckIn`) — CÙNG một câu cho cả hai, server không phân biệt (§8b.2 nguyên tắc 2: 0 row =
 * từ chối, không rò rỉ buổi đó có tồn tại hay không cho người ngoài lớp).
 */
const CHECKIN_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  NOT_FOUND: "Không tìm thấy buổi học này, hoặc anh/chị không có tên trong lớp.",
  SESSION_NO_LOCATION: "Buổi học này không có địa điểm — không cần check-in.",
  CHECKIN_NOT_OPENED: "Lớp chưa mở check-in cho buổi này — chờ giảng viên bấm mở trên màn hình lớp.",
  CHECKIN_WINDOW_CLOSED: "Ngoài khung giờ nhận check-in của buổi này.",
  INVALID_CHECKIN_CODE: "Mã QR này không còn hiệu lực — quét lại mã đang hiện trên màn hình lớp.",
  // Zod của `sessionCheckInBodySchema` — mã trên `?t=` rỗng/toàn khoảng trắng/quá 128 ký tự (QR
  // hỏng hoặc dán tay sai). KHÁC `CHECKIN_MISSING_TOKEN` bên dưới: đây là lỗi SERVER trả về
  // sau khi đã gọi mạng, còn `CHECKIN_MISSING_TOKEN` là `t` vắng mặt hẳn trên URL — component
  // chặn TRƯỚC khi gọi mạng, không có `error.code` nào để tra ở đây.
  VALIDATION_FAILED: "Mã check-in không hợp lệ — quét lại mã QR.",
};

/** Câu chung khi lỗi không nằm trong bảng trên (mạng hỏng, 5xx, shape lạ, `error.code` là `null`...). */
export const CHECKIN_GENERIC_ERROR = "Lỗi từ hệ thống, chưa check-in được — thử lại.";

/** Tiêu đề/câu chỉ cho mã QR đã hết hạn: khoá theo `error.code`, không theo HTTP status. */
export const CHECKIN_INVALID_CODE_TITLE = "Mã check-in đã hết hạn";
export const CHECKIN_INVALID_CODE_MESSAGE = "Vui lòng quét mã QR mới trên màn hình lớp.";

/** 403 — tài khoản có phiên hợp lệ nhưng không có role `student` (`@Roles("student")`). */
export const CHECKIN_FORBIDDEN = "Tài khoản này không có quyền tự check-in.";

/** URL QR thiếu hẳn `?t=`, hoặc `t` rỗng — phát hiện ở CLIENT, TRƯỚC khi gọi mạng (không đọc
 * `error.code` được vì chưa hề có request nào gửi đi). */
export const CHECKIN_MISSING_TOKEN_TITLE = "Không tìm thấy mã check-in";
export const CHECKIN_MISSING_TOKEN = "Vui lòng quét lại mã QR đang hiển thị tại lớp.";

/** Tra bảng trên; `code` không khớp gì ⇒ câu chung — cùng khuôn `submitAssignmentErrorMessage`. */
export function checkInErrorMessage(code: string | null): string {
  const found = code !== null ? CHECKIN_ERROR_MESSAGES[code] : undefined;
  return found ?? CHECKIN_GENERIC_ERROR;
}

/**
 * Bảng lời cho `SessionLocationForm` (DR D16, Plan F Task 5) — khoá theo `ApiError.code` của
 * `PUT /v1/cohort-sessions/:id/location` (`CohortsService.setSessionLocation`). Chỉ HAI mã đặc thù
 * (400) — cùng lý do `SessionRecordingForm` không có bảng riêng ở đây trước Task 5: ít mã thì một
 * `if` tại chỗ dùng là đủ, nhưng hai màn staff (`/giang-vien`, `/quan-tri`) đều render component
 * này nên gom một bảng vẫn đúng kỷ luật "một nguồn câu chữ" thay vì hai bản `if` giống hệt nhau.
 */
const STAFF_LOCATION_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  INVALID_LOCATION_MAP_URL: "Link bản đồ phải bắt đầu bằng https://.",
  VALIDATION_FAILED: "Cần điền cả tên và địa chỉ — hoặc để trống cả ba ô để xoá địa điểm.",
};

/** Câu chung khi lỗi không nằm trong bảng trên (mạng hỏng, 5xx, shape lạ, `error.code` là `null`...). */
export const STAFF_LOCATION_GENERIC_ERROR = "Lỗi từ hệ thống, chưa lưu được — thử lại.";

/** 403 — trainer/mentor chưa được gán vào cohort này, hoặc thiếu vai (cùng luật `setSessionRecording`). */
export const STAFF_LOCATION_FORBIDDEN = "Tài khoản này không có quyền sửa địa điểm buổi này.";

/** Tra bảng trên; `code` không khớp gì ⇒ câu chung — cùng khuôn `checkInErrorMessage`. */
export function staffLocationErrorMessage(code: string | null): string {
  const found = code !== null ? STAFF_LOCATION_ERROR_MESSAGES[code] : undefined;
  return found ?? STAFF_LOCATION_GENERIC_ERROR;
}

/**
 * Câu cho `SessionCheckin` (DR D17, Plan F Task 5) — màn QR toàn màn hình phía staff
 * (`POST .../check-in/open`, `GET .../check-in/code`, `GET .../check-in/attendees`).
 *
 * ⚠️ KHÁC HẲN `CHECKIN_ERROR_MESSAGES` ở trên — bảng đó viết cho HỌC VIÊN đang quét mã ("chờ giảng
 * viên bấm mở"); ở đây CHÍNH NGƯỜI ĐANG ĐỌC câu này là người bấm mở, nên `CHECKIN_NOT_OPENED` (chỉ
 * có thể xảy ra do lệch nhịp — gọi `code`/`attendees` trước khi `open` kịp ghi xong) phải nói khác
 * hẳn, không phải "chờ giảng viên".
 */
const STAFF_CHECKIN_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  CHECKIN_NOT_OPENED: "Chưa mở được check-in cho buổi này — bấm Mở check-in lại.",
};

/** Câu chung khi lỗi không nằm trong bảng trên. */
export const STAFF_CHECKIN_GENERIC_ERROR = "Lỗi từ hệ thống, chưa mở được check-in — thử lại.";

/** 403 — trainer/mentor chưa được gán vào cohort này, hoặc thiếu vai (cùng luật `setSessionRecording`). */
export const STAFF_CHECKIN_FORBIDDEN = "Tài khoản này không có quyền mở check-in cho buổi này.";

/**
 * 404 — buổi biến mất giữa lúc màn QR đang chiếu (hiếm, nhưng cả ba route staff check-in đều có
 * thể trả `SESSION_NOT_FOUND`). THÊM ở remediation (review độc lập CHANGES_REQUESTED trên `c39b542`):
 * bản trước KHÔNG phân biệt 404 với lỗi mạng/5xx thoáng qua, nên một lượt tải lỗi vì buổi đã bị xoá
 * lại bị NUỐT y hệt lỗi mạng — QR cũ (trỏ vào một buổi không còn tồn tại) tiếp tục chiếu vô thời hạn.
 */
export const STAFF_CHECKIN_NOT_FOUND = "Không tìm thấy buổi học này — có thể đã bị xoá.";

/**
 * Lỗi mạng/5xx THOÁNG QUA khi ĐÃ có QR đang chiếu (remediation `c39b542`) — KHÁC hẳn
 * `STAFF_CHECKIN_GENERIC_ERROR`: câu đó dựng cả MÀN LỖI (không QR, có nút Thử lại); câu này chỉ là
 * MỘT DÒNG PHỤ đặt cạnh QR cũ vẫn đang hiện — QR không biến mất chỉ vì một lượt tải lại mạng chập
 * chờn, miễn mã đó CHƯA HẾT HẠN (`SessionCheckin.tsx` tự kiểm hạn bằng `expires_at` so với đồng hồ).
 */
export const STAFF_CHECKIN_RETRYING = "Mạng chập chờn — đang thử lại…";

/**
 * Mã đã hết hạn mà lượt tải mới CHƯA VỀ KỊP (remediation `c39b542`) — finding bắt: bản trước không
 * đọc `expires_at` ở đâu cả, nên QR có thể đứng nguyên trên màn QUÁ HẠN DÙNG vô thời hạn nếu mọi
 * lượt tải sau đó đều lỗi. Ẩn QR, nói rõ đang lấy mã mới — KHÔNG bao giờ hiện một mã đã hết hạn.
 */
export const STAFF_CHECKIN_CODE_EXPIRED = "Mã đã hết hạn — đang lấy mã mới…";

/**
 * D30 (`.ai/DR-web-hoc-vien-v1.md` §10, Plan H "Vòng 2" task H5) — `PUT .../draft` (nháp bài nộp)
 * trả `409 DRAFT_STALE` mà KHÔNG PHẢI PUT gửi TRƯỚC lúc bấm nộp của chính trang này (trường hợp đó
 * server đã đúng, `AssignmentSection` bỏ qua im lặng) ⇒ nghĩa là bài này đã được nộp ở NƠI KHÁC
 * (thiết bị/tab khác) trong lúc đang gõ dở ở đây. GIỮ NGUYÊN VĂN chuỗi trong DR.
 */
/** Bài tập: ghi danh đã kết thúc — server không cho lưu nháp lẫn nộp bài (ghi danh tạm dừng không mở được trang bài tập). */
export const ASSIGNMENT_ENROLLMENT_NOT_ACTIVE = "Khoá học của anh/chị đã kết thúc nên không nộp thêm bài được.";

export const DRAFT_STALE_ELSEWHERE_MESSAGE = "Bài này vừa được nộp ở nơi khác — tải lại trang để xem.";

/** 409 khi số đã được chuẩn hoá về số của một tài khoản khác. */
export const SDT_TAKEN_MESSAGE = "Số điện thoại này đã được một tài khoản khác dùng. Nếu đây là số của anh/chị, hãy liên hệ ban tổ chức.";

// --- `/huy-lien-ket-zalo` — DC-zalo-T1b Task 2 -----------------------------

/** Không có `?t=` trên đường dẫn — mở trang qua nút trong email mới có mã này. */
export const ZALO_UNLINK_MISSING_TOKEN = "Thiếu mã huỷ liên kết trên đường dẫn — mở lại từ đúng nút trong email.";

/**
 * `400 INVALID_OR_EXPIRED_TOKEN` — DC §"Quyết định thiết kế" mục 4: chữ ký sai / hết hạn / đã
 * dùng / id lạ ĐỀU cùng một câu, không phân biệt lý do (không thành máy dò).
 */
export const ZALO_UNLINK_INVALID_OR_EXPIRED = "Đường dẫn này không còn dùng được — có thể đã hết hạn hoặc đã được dùng trước đó.";

export const ZALO_UNLINK_GENERIC_ERROR = "Lỗi từ hệ thống, chưa huỷ được — thử lại.";

// --- `/ho-so` mục Zalo + `/quan-tri/zalo` — DC-zalo-T1b Task 3 ------------

export const ZALO_ME_GENERIC_ERROR = "Lỗi từ hệ thống, chưa gỡ được — thử lại.";
export const ZALO_ME_NOT_FOUND = "Không tìm thấy liên kết Zalo đang hoạt động — có thể vừa được gỡ ở nơi khác.";

export const ZALO_ADMIN_LIST_ERROR = "Lỗi từ hệ thống, chưa tải được danh sách — thử lại.";
export const ZALO_ADMIN_APPROVE_GENERIC_ERROR = "Lỗi từ hệ thống, chưa duyệt được — thử lại.";
export const ZALO_ADMIN_APPROVE_NOT_PENDING = "Yêu cầu này vừa được xử lý ở nơi khác — tải lại danh sách.";
export const ZALO_ADMIN_APPROVE_ALREADY_LINKED = "Học viên này hoặc tài khoản Zalo này đã có liên kết đang hoạt động.";
export const ZALO_ADMIN_REJECT_GENERIC_ERROR = "Lỗi từ hệ thống, chưa từ chối được — thử lại.";

/** Tra bảng trên; `code` không khớp gì ⇒ câu chung — cùng khuôn `checkInErrorMessage`. */
export function staffCheckinErrorMessage(code: string | null): string {
  const found = code !== null ? STAFF_CHECKIN_ERROR_MESSAGES[code] : undefined;
  return found ?? STAFF_CHECKIN_GENERIC_ERROR;
}

// --- Chứng nhận hoàn thành: tab quản trị và trang tra cứu `/chung-nhan/[ma]` ---------------------

export const CHUNG_NHAN_GATE_LY_DO: Record<string, string> = {
  lop_da_luu_tru: "Lớp đã lưu trữ.",
  khong_co_buoi_hoc: "Lớp chưa có buổi học nào.",
  con_buoi_chua_ket_thuc: "Lớp còn buổi học chưa kết thúc.",
  chua_co_giang_vien: "Lớp chưa có giảng viên để ký chứng nhận.",
};

export const CHUNG_NHAN_ISSUE_ERROR = "Chưa cấp được chứng nhận. Hãy tải lại danh sách rồi thử lại.";
export const CHUNG_NHAN_REVOKE_ERROR = "Chưa thu hồi được chứng nhận. Hãy thử lại.";
export const CHUNG_NHAN_REVOKE_NEED_REASON = "Hãy nhập lý do thu hồi.";
// --- Học bù: quản trị --------------------------------------------------------------------------

export const HOC_BU_TRANG_THAI_LABEL: Record<string, string> = {
  chua_xep: "Chưa xếp học bù",
  da_xep: "Đã xếp học bù",
  da_hoc: "Đã học bù",
  vang_buoi_bu: "Vắng cả buổi học bù",
  buoi_bu_bi_huy: "Buổi học bù đã bị huỷ",
};
export const HOC_BU_GOI_Y_LOADING = "Đang tải gợi ý học bù…";
export const HOC_BU_GOI_Y_ERROR = "Chưa tải được gợi ý học bù.";

/** Khối "Ghi hình buổi học": bản ghi chép từ Zoom sang kho lưu trữ (T8). */
export const GHI_HINH_DANG_TAI = "Đang tải ghi hình…";
export const GHI_HINH_DANG_CHUAN_BI = "Bản ghi đang được chuẩn bị, thường có trong vài giờ sau buổi học.";
export const GHI_HINH_CHUA_XEM_DUOC = "Bạn chưa xem được ghi hình buổi học này. Nếu cần, hãy liên hệ đội ngũ giảng viên HNCA.";
export const GHI_HINH_LOI_PHAT = "Không phát được ghi hình này. Hãy tải lại trang; nếu vẫn lỗi, liên hệ đội ngũ giảng viên HNCA.";

/** Khung chữ chạy theo video (T9): tiêu đề vùng và tên đường phụ đề trong `<video>`. */
export const PHU_DE_VUNG_LABEL = "Chữ của buổi học, bấm một dòng để tua tới đó";
export const PHU_DE_TRACK_LABEL = "Tiếng Việt";

/** Không xác định được múi giờ của buổi (lịch học bù không tải được) nên không hiện giờ. */
export const BUOI_GIO_LOI = "Chưa tải được giờ của buổi này. Hãy tải lại để xem giờ học đúng.";
export const HOC_BU_LOAD_ERROR = "Chưa tải được danh sách học bù của lớp.";
export const HOC_BU_ASSIGN_ERROR = "Chưa xếp được học bù. Hãy tải lại danh sách rồi thử lại.";
export const HOC_BU_ASSIGN_CONFLICT = "Buổi vắng này đã có lịch học bù. Hãy tải lại danh sách.";
export const HOC_BU_CANCEL_ERROR = "Chưa huỷ được lịch học bù. Hãy thử lại.";
export const HOC_BU_NO_CANDIDATES = "Chưa có buổi nào của lớp khác trong khoá này để xếp học bù.";

export const RUT_GHI_DANH_CONFLICT = "Trạng thái ghi danh đã đổi, tải lại trang.";
export const RUT_GHI_DANH_ERROR = "Không rút được. Vui lòng thử lại.";
export const RUT_GHI_DANH_LOAD_ERROR = "Chưa tải được danh sách học viên của lớp.";

export const CHUNG_NHAN_LOOKUP_NOT_FOUND = "Không tìm thấy chứng nhận với mã này. Hãy kiểm tra lại mã trên chứng nhận.";
export const CHUNG_NHAN_LOOKUP_ERROR = "Chưa tra cứu được chứng nhận lúc này. Hãy thử lại sau.";

/**
 * Lời cho lỗi của lệnh GÁN LỚP (`POST /v1/cohorts/:id/enrollments/existing-user`) — khoá theo `ApiError.code`.
 * `trangThaiGhiDanhCu` là trạng thái ghi danh gần nhất của người đó Ở CHÍNH LỚP ĐƯỢC CHỌN (nếu có): API không trả lý do
 * trong `ApiError`, nên lời "đã hoàn tiền/đã học xong/đã chuyển lớp" lấy từ dữ liệu danh sách đã có.
 */
const GAN_LOP_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  COHORT_NOT_FOUND: "Không tìm thấy lớp này — tải lại trang rồi chọn lớp khác.",
  USER_NOT_FOUND: "Không tìm thấy học viên này — quay lại danh sách rồi tải lại.",
  COHORT_NOT_ACCEPTING: "Lớp này không còn nhận ghi danh — tải lại trang rồi chọn lớp khác.",
  COHORT_MISSING_ZALO_GROUP: "Lớp chưa có link nhóm Zalo — thêm ở trang lớp trước, rồi gán lại.",
  COHORT_FULL: "Lớp vừa đủ sĩ số — chọn lớp khác.",
  ALREADY_ENROLLED: "Học viên đã ở trong lớp này rồi — quay lại danh sách để kiểm tra.",
  INVALID_STATE_TRANSITION: "Ghi danh cũ của học viên vừa đổi trạng thái ở nơi khác — tải lại trang rồi thử lại.",
};

/**
 * Ghi danh cũ ở chính lớp được chọn mà lệnh gán không mở lại được (API trả `ENROLLMENT_NOT_REOPENABLE`), kèm lý do.
 * `deferred`: bảo lưu đã cấp tín dụng học phí.
 */
const GAN_LOP_KHONG_MO_LAI: Readonly<Record<string, string>> = {
  deferred: "đang bảo lưu",
  refunded: "đã hoàn tiền",
  completed: "đã học xong",
  transferred: "đã chuyển lớp",
};

/** Lý do ghi danh cũ (trạng thái `status`) không mở lại được; `null` khi trạng thái đó mở lại được hoặc không chặn. */
export function lyDoKhongMoLai(status: string): string | null {
  return GAN_LOP_KHONG_MO_LAI[status] ?? null;
}

export function ganLopErrorMessage(code: string | null, trangThaiGhiDanhCu: string | null): string {
  if (code === "ENROLLMENT_NOT_REOPENABLE") {
    const ly = trangThaiGhiDanhCu === null ? undefined : GAN_LOP_KHONG_MO_LAI[trangThaiGhiDanhCu];
    return `Ghi danh cũ của học viên ở lớp này ${ly === undefined ? "không mở lại được" : `${ly} nên không mở lại được`} — chọn lớp khác.`;
  }
  return (code === null ? undefined : GAN_LOP_ERROR_MESSAGES[code]) ?? "Lỗi từ hệ thống, chưa gán được — thử lại.";
}
