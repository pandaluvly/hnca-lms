import { Prisma } from "@prisma/client";

/**
 * D15 (DR §7, `.dely-dispatch/prompt-C-T3.md`) — hạn mềm theo nhịp cho lớp tự học, MỘT biểu thức
 * SQL DÙNG CHUNG cho R-05 (`SubmissionsRepository.findOpenAssignmentsForUser`), R-40
 * (`CohortsRepository.findStudentSessionDetail`, field `assignment_deadline`/`assignment.deadline`)
 * và luồng nộp bài — `is_late` (`SubmissionsRepository.findActiveEnrollmentForAssignment`, dùng bởi
 * `SubmissionsService.resolveSubmissionContext` — dùng chung cho `submitAssignment` Web lẫn
 * `BotGatewayIngressService.submitAssignmentViaBot`, D23 — tức CẢ web lẫn bot). "No migration" là
 * ranh giới
 * của dispatch này (`016` đã đóng ở task 1) nên đây KHÔNG phải hàm Postgres thật (không thể thêm
 * migration `017`) — là một `Prisma.Sql` DÙNG CHUNG, nội suy y hệt vào ba câu `$queryRaw` — một chỗ
 * sửa công thức, ba nơi cùng đổi theo, không có bản sao rời rạc nào lệch nhau.
 *
 * Yêu cầu ở CÂU SQL gọi nó: bốn alias CỐ ĐỊNH đã JOIN sẵn trong FROM/JOIN của chính câu đó —
 *  - `c`  = `lop_hoc.cohorts`      (đọc `delivery_mode`, `self_paced_pace_days`)
 *  - `cs` = `lop_hoc.cohort_sessions` (đọc `assignment_deadline` — nhánh `live`)
 *  - `e`  = `lop_hoc.enrollments`  (đọc `activated_at` — mốc riêng TỪNG học viên)
 *  - `l`  = `lop_hoc.lessons`      (đọc `order_index` — bậc *k* của D15)
 *
 * Công thức (D15, Panda DUYỆT 11/09/2026):
 *  - `delivery_mode = 'live'` -> `cs.assignment_deadline` (KHÔNG đổi hành vi lớp live nào — Plan C
 *    specifics: "Bot behaviour for live cohorts phải giữ nguyên").
 *  - `delivery_mode = 'self_paced'` VÀ `self_paced_pace_days IS NULL` -> `NULL` (khoá không đặt
 *    hạn — KHÔNG bao giờ `is_late`/`overdue`; `computeAssignmentStatus`/`doSubmitAssignment` đã tự
 *    coi `deadline: null` là "không hạn", không cần sửa gì thêm ở hai nơi đó).
 *  - `delivery_mode = 'self_paced'` VÀ pace có giá trị -> `e.activated_at + order_index * pace *
 *    interval '1 day'` — hạn TÍNH RIÊNG từng học viên theo mốc kích hoạt CỦA CHÍNH HỌ, không phải
 *    `cohorts.start_date` (Acceptance row T3 counterexample: "Tính theo cohorts.start_date").
 */
export const EFFECTIVE_ASSIGNMENT_DEADLINE_SQL = Prisma.sql`
  CASE
    WHEN c.delivery_mode = 'self_paced' THEN
      CASE
        WHEN c.self_paced_pace_days IS NULL THEN NULL
        ELSE e.activated_at + (l.order_index * c.self_paced_pace_days) * INTERVAL '1 day'
      END
    ELSE cs.assignment_deadline
  END
`;
