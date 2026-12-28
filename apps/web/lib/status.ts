/**
 * NGUỒN DUY NHẤT map trạng thái nghiệp vụ → nhãn tiếng Việt + màu.
 *
 * hr-saas gọi file tương đương là `status-color.ts` và ghi rõ "nguồn duy nhất
 * cho màu ngữ nghĩa". Mỗi màn tự map là cách chắc chắn nhất để hai màn hiển thị
 * CÙNG một trạng thái bằng HAI chữ khác nhau.
 *
 * BB-2: mọi trạng thái phải có CHỮ, màu chỉ là lớp phụ. Nên hàm trả về `label`
 * trước, `tone` sau — và không có chỗ nào trả về chỉ màu.
 */

import { effectiveSessionStatus, sessionTimeFlags } from "@hnca/shared";
import type { AssignmentDisplayStatus } from "./assignment-status";

export type Tone = "neutral" | "primary" | "success" | "warning" | "danger";

export interface StatusBadge {
  readonly label: string;
  readonly tone: Tone;
}

/** Class nền/chữ cho từng tone. Đổi màu ở `globals.css`, không đổi ở đây. */
export const toneClass: Record<Tone, string> = {
  neutral: "bg-muted text-text-tertiary",
  primary: "bg-primary-fill text-primary",
  success: "bg-success-fill text-success-ink",
  warning: "bg-warning-fill text-warning-ink",
  danger: "bg-danger-fill text-danger-ink",
};

/**
 * `cohort.status` — 6 giá trị theo CHECK constraint của `lop_hoc.cohorts`.
 *
 * Giá trị LẠ thì hiện NGUYÊN VĂN, không nuốt thành nhãn quen thuộc
 * (`SPEC-web-ui §5.2` / W-13): nuốt là giấu mất một trạng thái mới ai đó vừa
 * thêm vào DB, và màn hình sẽ nói dối một cách thuyết phục.
 */
export function cohortStatusBadge(status: string): StatusBadge {
  switch (status) {
    case "draft":
      return { label: "Nháp", tone: "neutral" };
    case "enrollment_open":
      return { label: "Đang mở đăng ký", tone: "primary" };
    case "upcoming":
      return { label: "Sắp khai giảng", tone: "primary" };
    case "in_progress":
      return { label: "Đang học", tone: "success" };
    case "completed":
      return { label: "Đã kết thúc", tone: "neutral" };
    case "archived":
      return { label: "Đã lưu trữ", tone: "neutral" };
    default:
      return { label: status, tone: "warning" };
  }
}

/**
 * Trạng thái lớp mà API nhận ghi danh — chép từ `ENROLLABLE_COHORT_STATUSES` của
 * `apps/api/src/modules/enrollment/enrollment.types.ts` (web không import được từ API). Đổi một nơi phải đổi nơi kia.
 */
export const ENROLLABLE_COHORT_STATUSES: readonly string[] = ["enrollment_open", "upcoming", "in_progress"];

/**
 * Nhãn lớp cho NGƯỜI ĐÃ GHI DANH (khu học viên). `enrollment_open` là nhãn của lớp với người chưa đăng
 * ký; học viên đã `active` trong lớp còn mở đăng ký hoặc sắp khai giảng thì lớp với họ là "Sắp khai
 * giảng". Mọi trạng thái khác dùng đúng nhãn của `cohortStatusBadge`.
 */
export function myCohortBadge(cohortStatus: string, enrollmentStatus: string): StatusBadge {
  if (enrollmentStatus === "active" && (cohortStatus === "enrollment_open" || cohortStatus === "upcoming")) {
    return cohortStatusBadge("upcoming");
  }
  return cohortStatusBadge(cohortStatus);
}

/**
 * Nhãn cho một buổi trong DANH SÁCH.
 *
 * `cancelled` đi TRƯỚC `isReleased`: buổi đã huỷ luôn là "Đã huỷ", kể cả khi chưa mở (Figma 267:4198).
 * Với mọi `status` khác, `isReleased` đi trước `status`: buổi chưa mở thì học viên chưa được biết gì
 * hơn ngoài lịch, nên nhãn là "Chưa mở" bất kể `status` đang là gì.
 */
export function sessionBadge(args: { status: string; isReleased: boolean }): StatusBadge {
  if (args.status === "cancelled") return { label: "Đã huỷ", tone: "danger" };
  if (!args.isReleased) return { label: "Chưa mở", tone: "neutral" };
  switch (args.status) {
    case "scheduled":
      return { label: "Sắp diễn ra", tone: "primary" };
    case "live":
      return { label: "Đang diễn ra", tone: "success" };
    case "completed":
      return { label: "Đã học xong", tone: "success" };
    default:
      return { label: args.status, tone: "warning" };
  }
}

/**
 * Nhãn buổi theo GIỜ THẬT (staff và học viên): `cohort_sessions.status` không có tiến trình nào ghi sang `live` /
 * `completed`, nên buổi `scheduled` (hoặc `live`) đã qua `endTime` hiện như `completed`, và buổi đang trong khung giờ
 * hiện như `live`. `cancelled` luôn là "Đã huỷ" (kể cả chưa mở); mọi giá trị khác giữ nguyên nhãn của `sessionBadge`, và buổi
 * chưa mở vẫn là "Chưa mở".
 * `now` do người gọi truyền vào để hàm thuần và test được.
 */
export function sessionBadgeAt(
  args: { status: string; isReleased: boolean; startTime: string; endTime: string },
  now: Date,
): StatusBadge {
  const status = effectiveSessionStatus(args.status, sessionTimeFlags({ sessionDate: args.startTime, endTime: args.endTime }, now));
  return sessionBadge({ status, isReleased: args.isReleased });
}

/**
 * `my_role` của R-16 — vai CỦA NGƯỜI ĐANG XEM trong lớp đó.
 *
 * Đặt ở đây chứ không ở màn staff, theo đúng luật của file này: một nhãn có hai
 * bảng dịch là hai màn nói hai chữ khác nhau cho cùng một thứ.
 *
 * Hợp đồng public hiện có `trainer | mentor | assistant | technician | admin`.
 * Nhánh mặc định vẫn hiện nguyên văn giá trị lạ để màn không tự đặt tên thay API.
 */
export function staffRoleLabel(role: string): string {
  switch (role) {
    case "admin":
      return "Quản trị";
    case "trainer":
      return "Giảng viên";
    case "mentor":
      return "Mentor";
    case "assistant":
      return "Trợ giảng";
    case "technician":
      return "Kỹ thuật";
    default:
      return role;
  }
}

/**
 * `assignment_submissions.status` (R-06, Plan B Task 3) — 4 giá trị theo CHECK constraint
 * (`SUBMISSION_STATUSES`, `apps/api/.../submission.types.ts`). Cùng kỷ luật W-13: giá trị lạ hiện
 * NGUYÊN VĂN, không nuốt thành một trạng thái quen thuộc.
 */
export function submissionStatusBadge(status: string): StatusBadge {
  switch (status) {
    case "submitted":
      return { label: "Đang chờ chấm", tone: "primary" };
    case "needs_revision":
      return { label: "Cần nộp lại", tone: "warning" };
    case "passed":
      return { label: "Đạt", tone: "success" };
    case "superseded":
      return { label: "Đã thay bằng bản sau", tone: "neutral" };
    default:
      return { label: status, tone: "warning" };
  }
}

/** Bằng chứng biên dịch mọi giá trị `AssignmentDisplayStatus` đều được xử lý — cùng khuôn `jit-engine.ts`. */
function assertNeverAssignmentStatus(x: never): never {
  throw new Error(`Trạng thái bài tập chưa xử lý: ${String(x)}`);
}

/**
 * `AssignmentDisplayStatus` (R-05, `lib/assignment-status.ts`) — 5 giá trị dẫn xuất ở CLIENT, KHÔNG
 * phải chuỗi thô từ DB. Khác `submissionStatusBadge`/`cohortStatusBadge` (W-13, giá trị lạ hiện
 * nguyên văn vì đọc thẳng cột DB): union này do CHÍNH `computeAssignmentDisplayStatus` tính ra, nên
 * TypeScript đã đóng kín — `switch` vét cạn qua `assertNeverAssignmentStatus`, không cần nhánh
 * "giá trị lạ".
 *
 * Nhãn "Đang chờ chấm" / "Cần nộp lại" / "Đạt" dùng LẠI ĐÚNG chữ của `submissionStatusBadge` — cùng
 * ý nghĩa nghiệp vụ (CHECK constraint `assignment_submissions.status`), khác màn nói khác chữ là hai
 * bảng dịch cho một trạng thái (đúng lý do file này tồn tại — xem đầu file).
 */
export function assignmentStatusBadge(status: AssignmentDisplayStatus): StatusBadge {
  switch (status) {
    case "overdue":
      return { label: "Quá hạn", tone: "danger" };
    case "needs_revision":
      return { label: "Cần nộp lại", tone: "warning" };
    case "submitted":
      return { label: "Đang chờ chấm", tone: "primary" };
    case "passed":
      return { label: "Đạt", tone: "success" };
    case "open":
      return { label: "Chưa nộp", tone: "neutral" };
    default:
      return assertNeverAssignmentStatus(status);
  }
}

export type EnrollmentAccess = "vao_duoc" | "cho" | "da_roi";

/**
 * NGUỒN DUY NHẤT phân `enrollment.status` theo quyền vào lớp (khớp tập trạng thái API cho xem buổi
 * học: `active | completed | suspended`).
 *
 *  - `vao_duoc`: vào được lớp.
 *  - `cho`: `pending | deferred` — chưa vào lớp, giữ trong danh sách đang học kèm lời giải thích.
 *  - `da_roi`: `withdrawn | refunded | transferred` và MỌI giá trị lạ — không bao giờ có lối vào lớp.
 */
export function enrollmentAccess(status: string): EnrollmentAccess {
  switch (status) {
    case "active":
    case "completed":
    case "suspended":
      return "vao_duoc";
    case "pending":
    case "deferred":
      return "cho";
    default:
      return "da_roi";
  }
}

/**
 * `enrollment.status` — nhãn cho ghi danh KHÔNG ở trạng thái học bình thường. `active` và `completed`
 * không có nhãn riêng (màn hình nói bằng nhãn của lớp), nên rơi vào nhánh mặc định: đừng gọi hàm này
 * cho hai giá trị đó. Giá trị LẠ hiện NGUYÊN VĂN, cùng kỷ luật W-13.
 */
export function enrollmentStatusBadge(status: string): StatusBadge {
  switch (status) {
    case "pending":
      return { label: "Chờ xác nhận", tone: "primary" };
    case "suspended":
      return { label: "Tạm dừng", tone: "warning" };
    case "deferred":
      return { label: "Bảo lưu", tone: "neutral" };
    case "withdrawn":
      return { label: "Đã rút", tone: "neutral" };
    case "transferred":
      return { label: "Đã chuyển lớp", tone: "neutral" };
    case "refunded":
      return { label: "Đã hoàn tiền", tone: "neutral" };
    default:
      return { label: status, tone: "warning" };
  }
}

/** Thẻ của trang gom `/quan-tri/hoc-vien` có số việc đang chờ (R-52 `GET /v1/admin/learner-hub-counts`). */
export type LearnerHubCountKind = "don_website" | "chua_co_lop" | "zalo";

const LEARNER_HUB_COUNT_COPY: Record<LearnerHubCountKind, { some: (n: number) => string; none: string }> = {
  don_website: { some: (n) => `${n} đơn cần xử lý`, none: "Không có đơn cần xử lý" },
  chua_co_lop: { some: (n) => `${n} học viên chưa có lớp`, none: "Không có học viên chưa có lớp" },
  zalo: { some: (n) => `${n} yêu cầu chờ duyệt`, none: "Không có yêu cầu chờ duyệt" },
};

/** Có việc ⇒ số + chữ, tone `warning`; 0 việc ⇒ ghi rõ "Không có …", tone `neutral`. */
export function learnerHubCountBadge(kind: LearnerHubCountKind, count: number): StatusBadge {
  const copy = LEARNER_HUB_COUNT_COPY[kind];
  return count > 0 ? { label: copy.some(count), tone: "warning" } : { label: copy.none, tone: "neutral" };
}

/**
 * Chip điểm danh một học viên trong một buổi (`GET …/diem-danh`, `hoc_vien[].status`). `null` là chưa có dòng điểm danh nào; màn
 * quyết định vẽ nó là "Vắng" (buổi tại chỗ đã kết thúc, Figma 248:805) hay "Chưa rõ" trước khi gọi hàm này.
 */
export function diemDanhBadge(status: "present" | "late" | "absent" | "excused" | "unknown" | null): StatusBadge {
  switch (status) {
    case "present":
      return { label: "Có mặt", tone: "success" };
    case "late":
      return { label: "Muộn", tone: "warning" };
    case "absent":
      return { label: "Vắng", tone: "danger" };
    case "excused":
      return { label: "Có phép", tone: "primary" };
    case "unknown":
    case null:
      return { label: "Chưa rõ", tone: "neutral" };
  }
}

/**
 * Chip của thẻ "Video cho học viên" (`zoom_video_cat.trang_thai`). `null` ⇒ không có thẻ: `bo_qua` (buổi không đi luồng
 * cắt) và giá trị thẻ không biết vẽ.
 */
export function videoCatBadge(trangThai: string): StatusBadge | null {
  switch (trangThai) {
    case "cho_file":
    case "tim_moc":
    case "dang_tim":
      return { label: "Đang tìm mốc", tone: "primary" };
    case "cho_duyet":
      return { label: "Chờ duyệt", tone: "warning" };
    case "cho_cat":
    case "dang_cat":
      return { label: "Đang cắt", tone: "primary" };
    case "da_mo":
      return { label: "Đã mở", tone: "success" };
    case "loi_cat":
      return { label: "Cắt lỗi", tone: "danger" };
    default:
      return null;
  }
}

/**
 * Chip kết quả điểm danh của CẢ buổi (`cohort_sessions.attendance_status`). `null` ⇒ buổi chưa có kết quả nào, không chip.
 * Buổi chưa kết thúc (`daKetThuc = false`) luôn là "Chưa có" (Figma 248:943), bất kể `attendance_status`.
 */
export function diemDanhBuoiBadge(status: "pending" | "provisional" | "final" | null, daKetThuc = true): StatusBadge | null {
  if (!daKetThuc) return { label: "Chưa có", tone: "neutral" };
  switch (status) {
    case "final":
      return { label: "Đã chốt", tone: "success" };
    case "provisional":
      return { label: "Tạm tính", tone: "warning" };
    case "pending":
      return { label: "Đang tính lại", tone: "primary" };
    case null:
      return null;
  }
}
