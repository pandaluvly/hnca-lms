/**
 * Nguồn sự thật DUY NHẤT cho "role nào được DELETE bảng nào" — `db-least-privilege.test.mjs`
 * (canh QUYỀN trên Postgres) và `code-delete-allowlist.test.mjs` (canh CODE có gọi xoá đúng
 * bảng được phép không) cùng import từ đây, không tự khai Set riêng ở mỗi file.
 *
 * Lấy từ:
 *  - `db/migrations/017_assignment_submission_drafts.sql` — GRANT ... DELETE ON
 *    lop_hoc.assignment_submission_drafts TO hnca_api_user.
 *  - `db/migrations/025_assistant_turns.sql` — GRANT SELECT, INSERT, DELETE ON
 *    he_thong.assistant_turns TO hnca_api_user (học viên tự xoá phiên chat).
 *  - `db/migrations/053_session_staff.sql` — GRANT SELECT, INSERT, UPDATE, DELETE ON
 *    lop_hoc.session_staff TO hnca_api_user (quản trị bỏ phân công kỹ thuật tuỳ chọn).
 *  - `db/migrations/046_submission_upload_links_worker_cleanup.sql` + `db/grants/hnca_worker_user.sql` —
 *    GRANT DELETE ON lop_hoc.submission_upload_links TO hnca_worker_user (job dọn link hết hạn/đã dùng).
 *  - `db/migrations/062_zoom_webhook_worker.sql` + `db/grants/hnca_worker_user.sql` —
 *    GRANT DELETE ON lop_hoc.zoom_webhook_events TO hnca_worker_user (job `zoom_webhook` dọn event thô quá 90 ngày).
 *  - `db/migrations/068_zoom_diem_danh.sql` + `db/grants/hnca_worker_user.sql` —
 *    GRANT DELETE ON lop_hoc.zoom_participant_intervals TO hnca_worker_user (job `zoom_attendance` thay khoảng webhook/report
 *    của buổi bằng bản Report; khoảng staff đã gán tay `assigned_by` không bị xoá).
 *  - `db/migrations/072_thu_vien.sql` — GRANT DELETE ON lop_hoc.bai_viet_thich, lop_hoc.theo_doi_tac_gia TO hnca_api_user
 *    (bỏ thích, bỏ theo dõi tác giả là xoá dòng; bài, bình luận, ảnh, sách xoá mềm bằng xoa_luc nên không có DELETE).
 *  - `db/migrations/014_zalo_inbox_least_privilege.sql` — GRANT SELECT, DELETE ON
 *    he_thong.zalo_privacy_notices TO hnca_zalobot_user (zalo_inbox_events KHÔNG có DELETE).
 *
 * Không liệt kê TRUNCATE ở đây — không role nào trong 3 role này được TRUNCATE bất kỳ bảng nào,
 * quy tắc đó không cần allowlist, cả hai test đều coi mọi TRUNCATE là vi phạm thẳng.
 */
export const DELETE_ALLOWLIST = {
  hnca_api_user: new Set(["lop_hoc.assignment_submission_drafts", "he_thong.assistant_turns", "he_thong.tep_tro_ly_cho_xoa", "lop_hoc.cohort_curriculum_access", "lop_hoc.session_staff", "lop_hoc.trainer_assignments", "lop_hoc.bai_viet_thich", "lop_hoc.theo_doi_tac_gia"]),
  hnca_worker_user: new Set(["lop_hoc.submission_upload_links", "lop_hoc.zoom_participant_intervals", "lop_hoc.zoom_webhook_events"]),
  hnca_zalobot_user: new Set(["he_thong.zalo_privacy_notices"]),
};

/**
 * Thư mục nguồn (từ gốc repo) -> role sở hữu connection Postgres của app đó — chỉ dùng bởi
 * `code-delete-allowlist.test.mjs` để biết soi thư mục nào với allowlist nào.
 *
 * `apps/bot` không có ở đây: không mở kết nối Postgres nào (chỉ gọi HTTP tới hnca-api).
 * `apps/ingestion` cũng không có: CLI chạy tay, không thuộc mô hình 3 role trên — cần rào cho
 * nó là việc khác, chưa làm ở đây.
 */
export const APP_SOURCE_TO_ROLE = {
  "apps/api/src": "hnca_api_user",
  "apps/worker/src": "hnca_worker_user",
  "apps/zalo-bot/src": "hnca_zalobot_user",
};
