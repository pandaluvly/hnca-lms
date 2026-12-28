import { Prisma } from "@prisma/client";

/**
 * Định nghĩa MỘT NƠI của "buổi này đòi nộp bài": cờ `bai_tap_bat_buoc` của buổi bật VÀ bài học của buổi có bài tập.
 * Dùng chung cho cổng chứng nhận (`ChungNhanService.loadState`) và khung "Sẵn sàng khai giảng"
 * (`CohortReadinessService`), nên hai nơi không thể lệch nhau về việc buổi nào cần bài.
 *
 * Yêu cầu ở câu SQL gọi: `s` = `lop_hoc.cohort_sessions`, `a` = `lop_hoc.assignments` đã `LEFT JOIN ... ON a.lesson_id = s.lesson_id`
 * (`assignments.lesson_id` là UNIQUE, nên mỗi buổi tối đa một dòng).
 */
export const BAI_HOC_CO_BAI_TAP_SQL = Prisma.sql`a.id IS NOT NULL`;

/** Buổi bật cờ bắt buộc và bài học có bài tập: học viên phải nộp bài mới đủ điều kiện. */
export const BAT_BUOC_NOP_BAI_SQL = Prisma.sql`(s.bai_tap_bat_buoc AND ${BAI_HOC_CO_BAI_TAP_SQL})`;

/** Buổi bật cờ bắt buộc nhưng bài học không có bài tập: cờ bật mà không có gì để nộp. */
export const BAT_BUOC_NHUNG_THIEU_BAI_SQL = Prisma.sql`(s.bai_tap_bat_buoc AND NOT (${BAI_HOC_CO_BAI_TAP_SQL}))`;
