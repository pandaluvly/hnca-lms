-- NGUỒN SỰ THẬT cho quyền ĐỌC và GHI của `hnca_worker_user` trên production.
--
-- ── VÌ SAO FILE NÀY TỒN TẠI ───────────────────────────────────────────────────
-- Role và quyền ở repo này LUÔN được tạo tay ngoài migration (tiền lệ ghi trong
-- `db/migrations/010_audit_logs_immutability.sql`: migration chạy nhiều môi
-- trường, role là chuyện của từng môi trường). Hệ quả: **không có gì canh việc
-- bỏ sót**. Ngày 2026-09-09 nó đã trả giá — `session_release` ship 07/09, bước
-- cấp `UPDATE` trên `lop_hoc.cohort_sessions` bị quên, job hỏng 100% số nhịp
-- suốt hai ngày mà mọi đèn vẫn xanh (xem `.ai/KNOWN_ISSUES.md`).
--
-- File này KHÔNG tự chạy ở đâu cả. Nó là bản KHAI BÁO để
-- `scripts/check-db-grants.mjs` đối chiếu với code, và để người vận hành áp lên
-- prod. Thêm một bảng vào code mà quên thêm vào đây ⇒ **CI đỏ**.
--
-- ── VÌ SAO KHÔNG ĐỂ CI TỰ KIỂM TRÊN DB CỦA NÓ ────────────────────────────────
-- CI **cố ý** `GRANT ALL PRIVILEGES` cho `hnca_worker_user` (`.github/workflows/ci.yml`,
-- "Lô 3c-bis") để migration 010/014 còn có gì mà REVOKE trên bảng PII/audit — `hnca_api_user`
-- nhận ĐÚNG bộ quyền production đã siết ngay từ đầu, không qua đường GRANT RỘNG này (xem
-- `ci.yml`, bước "Rào least-privilege"). Nên bộ quyền WORKER trong CI vẫn KHÁC hẳn prod, và
-- một phép kiểm chạy trên DB của CI sẽ luôn xanh cho worker — đúng loại đèn xanh giả RULES
-- §V9 cấm. Vì thế nguồn sự thật cho worker là FILE này, không phải DB.
--
-- ── CÁCH DÙNG ─────────────────────────────────────────────────────────────────
--   Kiểm code vs khai báo (không cần DB, chạy trong CI):
--     node scripts/check-db-grants.mjs
--   Kiểm khai báo vs DB thật (chạy tay, cần DATABASE_URL trỏ prod):
--     node scripts/check-db-grants.mjs --against-db
--   Áp lên prod: chạy nguyên file này bằng role sở hữu schema (postgres).
--
-- Mọi câu dưới đây IDEMPOTENT — chạy lại nhiều lần không đổi kết quả.

-- ── QUYỀN ĐỌC — theo bảng, theo CỘT ở bảng dữ liệu học viên ───────────────────────────────────────────
-- Mỗi dòng SELECT dưới đây phải có một truy vấn trong `apps/worker/src` đọc thật (bảng đối chiếu đủ cột:
-- `docs/spec/09. SPEC-deployment.md` §8.1b). Bảng mới mà worker cần đọc ⇒ thêm một dòng ở đây, RỒI áp lên production;
-- `scripts/check-db-grants.mjs` đỏ khi code đọc bảng mà file này chưa khai SELECT. CI cho worker GRANT ALL
-- nên không có DB nào của CI bắt được việc thiếu.
--
-- Thứ tự là chủ ý: gỡ MỌI quyền bảng cũ TRƯỚC (SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, và quyền
-- cột đi theo), cấp lại từng bảng SAU, và cả file nằm trong một transaction ⇒ worker không có khoảnh khắc nào mất quyền
-- giữa hai bước. Mọi quyền worker có trên bốn schema đều đến từ các dòng GRANT trong file này (kể cả khối quyền ghi bên
-- dưới); quyền nào còn lại từ lần cấp rộng trước (CI `GRANT ALL`, hay lịch sử prod) bị thu. Chạy lại trên DB đã có quyền
-- rộng hay DB đã hẹp đều ra cùng một kết quả. Migration 046, 057, 062, 063, 064 cấp cho worker đúng các quyền file này cấp.
BEGIN;

GRANT USAGE ON SCHEMA he_thong, lop_hoc, dang_ky, ho_tro TO hnca_worker_user;
REVOKE ALL ON ALL TABLES IN SCHEMA he_thong, lop_hoc, dang_ky, ho_tro FROM hnca_worker_user;

-- he_thong
GRANT SELECT ON he_thong.outbox_events TO hnca_worker_user;
GRANT SELECT ON he_thong.notification_deliveries TO hnca_worker_user;
GRANT SELECT ON he_thong.notifications TO hnca_worker_user;
GRANT SELECT ON he_thong.notification_preferences TO hnca_worker_user;
GRANT SELECT ON he_thong.consumer_processed_events TO hnca_worker_user;
GRANT SELECT ON he_thong.telegram_action_receipts TO hnca_worker_user;
GRANT SELECT ON he_thong.user_roles TO hnca_worker_user;
-- Bảng học viên: chỉ đúng cột truy vấn nhắc tới. Danh xưng + họ tên + email dựng thư/tin nhắc; không sđt, avatar.
GRANT SELECT (id, email, ho_ten, danh_xung) ON he_thong.nguoi_dung TO hnca_worker_user;
GRANT SELECT (user_id, unlinked_at) ON he_thong.zalo_links TO hnca_worker_user;
GRANT SELECT (user_id, telegram_user_id) ON he_thong.telegram_accounts TO hnca_worker_user;

-- lop_hoc
GRANT SELECT ON lop_hoc.cohorts TO hnca_worker_user;
-- Buổi học: worker không đọc `checkin_secret`, `checkin_opened_at`, `meeting_recording_id`,
-- `recording_set_at`, `calendar_event_uid`, `location_map_url`, `bai_tap_bat_buoc`, `created_at`; các cột chỉ bị gán
-- (`meeting_url`, `recording_r2_key`, `zoom_sync_last_error_code`, `updated_at`) cũng không cần SELECT. Quyền ghi theo cột ở khối quyền ghi.
GRANT SELECT (id, cohort_id, lesson_id, session_date, duration_minutes, status, release_policy, released_at, assignment_deadline,
  calendar_sequence, meeting_id, meeting_provider, meeting_passcode, meeting_uuid, actual_started_at, actual_ended_at,
  attendance_status, zoom_synced_sequence, zoom_sync_attempts, zoom_sync_next_at, attendance_sync_attempts, attendance_sync_next_at,
  attendance_sync_first_failed_at, attendance_alerted_at, location_name, location_address) ON lop_hoc.cohort_sessions TO hnca_worker_user;
GRANT SELECT ON lop_hoc.enrollments TO hnca_worker_user;
GRANT SELECT ON lop_hoc.courses TO hnca_worker_user;
GRANT SELECT ON lop_hoc.lessons TO hnca_worker_user;
GRANT SELECT ON lop_hoc.assignments TO hnca_worker_user;
GRANT SELECT ON lop_hoc.trainer_assignments TO hnca_worker_user;
GRANT SELECT ON lop_hoc.session_staff TO hnca_worker_user;
GRANT SELECT ON lop_hoc.forms TO hnca_worker_user;
GRANT SELECT ON lop_hoc.form_versions TO hnca_worker_user;
GRANT SELECT ON lop_hoc.form_assignments TO hnca_worker_user;
GRANT SELECT ON lop_hoc.form_participations TO hnca_worker_user;
GRANT SELECT ON lop_hoc.hoc_bu TO hnca_worker_user;
-- Link tải bài nộp: job dọn chỉ lọc theo `expires_at`/`used_at` rồi xoá theo `id`; không đọc `token_hash`, `user_id`, `assignment_id`, `cohort_id`, `created_at`.
GRANT SELECT (id, expires_at, used_at) ON lop_hoc.submission_upload_links TO hnca_worker_user;
GRANT SELECT ON lop_hoc.zoom_registrants TO hnca_worker_user;
-- SELECT của zoom_recording_files, zoom_webhook_events, zoom_participant_intervals khai chung dòng với quyền ghi của chúng (khối Zoom bên dưới).
-- Chứng nhận: worker chỉ dựng thư gửi chứng nhận (tên, khoá, lớp, số buổi, ngày học, file PDF) và kiểm còn hiệu lực;
-- không đọc người ký, ngày cấp, thông tin thu hồi, người cấp. Migration 057 cấp đúng danh sách cột này khi chạy lại.
-- REVOKE ALL mức bảng trước (cùng việc migration 057 làm): trên prod worker chỉ có SELECT ở bảng này, còn `GRANT ALL` của CI
-- để lại INSERT/UPDATE/DELETE không code nào dùng.
REVOKE ALL ON lop_hoc.chung_nhan FROM hnca_worker_user;
GRANT SELECT (id, enrollment_id, ma, ho_ten, ten_khoa, ten_lop, so_buoi, ngay_bat_dau, ngay_ket_thuc, pdf, trang_thai) ON lop_hoc.chung_nhan TO hnca_worker_user;
-- Bài nộp: worker đi từ bài nộp tới ghi danh/bài tập để tìm người nhận thông báo, và đọc `status` để tính lại tiến độ bài học
-- sau khi điểm danh Zoom (migration 068); không đọc nội dung bài.
GRANT SELECT (id, enrollment_id, assignment_id, status) ON lop_hoc.assignment_submissions TO hnca_worker_user;

-- ho_tro: chỉ tìm người nhận thông báo "ticket đã trả lời"; không đọc câu hỏi, tóm tắt, tin nhắn.
GRANT SELECT (id, user_id) ON ho_tro.escalation_tickets TO hnca_worker_user;

-- dang_ky: chỉ cron đòi lại lease của `payment_provider_events` (payload có thông tin người chuyển tiền). Cột WHERE
-- (`processing_status`, `lease_expires_at`) và RETURNING (`id`) cần SELECT; `lease_token` chỉ bị gán NULL nên chỉ cần UPDATE.
-- Cả SELECT lẫn UPDATE theo cột khai ở khối quyền ghi bên dưới (cùng một REVOKE ALL mức bảng).

-- Bốn đối tượng Zalo worker không dùng (migration 024 cũng REVOKE). Khối trên không cấp SELECT cho chúng; REVOKE ALL
-- ở đây gỡ nốt quyền khác một lần GRANT rộng (CI `GRANT ALL`) để lại.
REVOKE ALL ON he_thong.zalo_display_names, he_thong.zalo_group_cohorts,
  he_thong.zalo_outbound_messages, he_thong.zalo_link_phone_attempts FROM hnca_worker_user;

-- Tài liệu Bé Thông theo khoá/lớp: worker không dùng (migration 031 cũng REVOKE).
REVOKE ALL ON lop_hoc.knowledge_documents FROM hnca_worker_user;

-- Hàng đợi chuyển chữ tiếng lớp: chỉ API đọc/ghi, worker không dùng (migration 065 cũng REVOKE).
REVOKE ALL ON lop_hoc.zoom_transcript_jobs FROM hnca_worker_user;

-- Registrant Zoom của trợ giảng/kỹ thuật viên: chỉ API đọc/ghi, worker không dùng (migration 069 cũng REVOKE).
REVOKE ALL ON lop_hoc.zoom_staff_registrants FROM hnca_worker_user;

-- SEQUENCE — worker không có quyền nào trên sequence nào.
--
-- INSERT vào bảng `GENERATED ALWAYS AS IDENTITY` không đòi `USAGE` trên sequence nền, và bảng worker INSERT vào
-- (`outbox_events`, `notifications`, `notification_deliveries`, `consumer_processed_events`, `zoom_registrants`,
-- `zoom_participant_intervals`, `zoom_recording_files`) đều dùng identity: không cột nào trong bốn schema có default
-- `nextval(...)`, không hàm hay trigger nào gọi `nextval`/`setval`. `tests/invariants/db-worker-quyen-hep.test.mjs` đo
-- lại điều đó (kể cả INSERT thật dưới role worker) và đỏ khi một bảng worker ghi được có default `nextval`.
--
-- ⚠️ Bảng worker INSERT mà dùng `serial`/`nextval` thay vì identity thì phải thêm
-- `GRANT USAGE ON SEQUENCE <seq> TO hnca_worker_user;` ở đây, rồi áp lên production.
REVOKE ALL ON ALL SEQUENCES IN SCHEMA he_thong, lop_hoc, dang_ky, ho_tro FROM hnca_worker_user;

-- Bảng mới do `postgres` tạo trong 4 schema: worker KHÔNG tự có quyền nào, và sequence mới cũng không (REVOKE gỡ default
-- privilege cũ).
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA he_thong, lop_hoc, dang_ky, ho_tro
  REVOKE ALL ON TABLES FROM hnca_worker_user;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA he_thong, lop_hoc, dang_ky, ho_tro
  REVOKE ALL ON SEQUENCES FROM hnca_worker_user;

-- ── QUYỀN GHI — mỗi dòng phải có một chỗ trong code ghi thật ─────────────────

-- Outbox: poller đọc, claim (UPDATE lease/fence), và ghi event mới.
GRANT INSERT, UPDATE ON he_thong.outbox_events TO hnca_worker_user;

-- Fan-out thông báo: tạo notification + bản ghi gửi, rồi cập nhật trạng thái gửi.
GRANT INSERT ON he_thong.notifications TO hnca_worker_user;
-- Gộp thông báo bình luận Tài liệu chưa đọc trong 60 phút: chỉ sửa nội dung, số bình luận và mốc thời gian của dòng đó.
GRANT UPDATE (body, data_json, created_at) ON he_thong.notifications TO hnca_worker_user;
GRANT INSERT, UPDATE ON he_thong.notification_deliveries TO hnca_worker_user;

-- Chống xử lý trùng event giữa các consumer.
GRANT INSERT ON he_thong.consumer_processed_events TO hnca_worker_user;

-- Biên nhận hành động Telegram — đánh dấu đã xử lý.
GRANT UPDATE ON he_thong.telegram_action_receipts TO hnca_worker_user;

-- Job mở buổi học (`SPEC-worker-release-session §2.2`). CHỈ `UPDATE`: job bật
-- `released_at`/`updated_at`, không bao giờ tạo hay xoá buổi.
-- ⚠️ Đây là dòng đã bị QUÊN từ 07/09 tới 09/09. Đừng xoá.
-- UPDATE THEO CỘT, đúng tập các job ghi (`scripts/check-db-grants.mjs` đối chiếu từng cột bị `SET`):
--   session_release:          `released_at`, `updated_at`
--   zoom-meetings (060):      `meeting_id`, `meeting_provider`, `meeting_url`, `zoom_synced_sequence`, `zoom_sync_attempts`,
--                             `zoom_sync_next_at`, `zoom_sync_last_error_code`
--   zoom-meetings passcode:   `meeting_passcode` (ghi password Zoom trả về khi tạo meeting và bù cho buổi tạo từ trước;
--                             đọc `meeting_passcode` để chọn buổi chưa có, và để dựng dòng Meeting ID/Passcode của thư nhắc)
--   zoom_webhook (062):       `meeting_uuid`, `actual_started_at`, `actual_ended_at`, `attendance_status`, `updated_at`
--   zoom-recording-copy (064): `recording_r2_key`, `updated_at`
--   zoom_attendance (068):    `attendance_finalized_at`, `attendance_sync_attempts`, `attendance_sync_next_at`,
--                             `attendance_sync_first_failed_at`, `attendance_sync_last_error_code`, `attendance_alerted_at`
--                             (và `attendance_status`, `updated_at` ở dòng zoom_webhook)
-- Không UPDATE mức bảng, nên worker không sửa được `cohort_id`, `lesson_id`, `session_date`, `release_policy`, `checkin_secret`,
-- địa điểm… Lệnh `SELECT … FOR UPDATE` trên bảng này chỉ đòi UPDATE trên MỘT cột nào đó.
GRANT UPDATE (released_at, updated_at, meeting_id, meeting_provider, meeting_url, meeting_passcode, meeting_uuid,
  zoom_synced_sequence, zoom_sync_attempts, zoom_sync_next_at, zoom_sync_last_error_code, actual_started_at, actual_ended_at,
  attendance_status, recording_r2_key, attendance_finalized_at, attendance_sync_attempts, attendance_sync_next_at,
  attendance_sync_first_failed_at, attendance_sync_last_error_code, attendance_alerted_at) ON lop_hoc.cohort_sessions TO hnca_worker_user;

-- Job đối soát registrant Zoom (migration 058/061, `zoom-registrants`): chèn dòng `zoom_registrants` cho mỗi
-- (buổi, ghi danh) mong muốn và cập nhật trạng thái/`registrant_id`/`join_url`/backoff. KHÔNG `DELETE`: dòng
-- huỷ giữ lại với `status = 'cancelled'`. Email/họ tên học viên đọc qua `SELECT` theo cột
-- (`id, email, ho_ten, danh_xung`) của `he_thong.nguoi_dung` ở khối đọc phía trên.
GRANT INSERT, UPDATE ON lop_hoc.zoom_registrants TO hnca_worker_user;

-- Job dọn link tải file bài nộp (migration 046). CHỈ `DELETE` link đã hết hạn/đã dùng quá 24 giờ;
-- SELECT theo cột đã có ở khối đọc phía trên.
GRANT DELETE ON lop_hoc.submission_upload_links TO hnca_worker_user;

-- Job `zoom_webhook` (migration 062): áp event Zoom thô vào buổi học và khoảng có mặt.
--   zoom_webhook_events: UPDATE đánh dấu đã xử lý / lỗi / backoff; DELETE chỉ để dọn dòng quá 90 ngày
--     theo `received_at` (`.ai/DC-zoom-buoc-1.md` T1) — payload có tên, IP người tham gia nên không giữ lâu hơn.
--   zoom_participant_intervals: INSERT khoảng vào phòng, UPDATE đóng khoảng (`leave_at`).
--   zoom_recording_files: INSERT một dòng `pending` mỗi file; UPDATE trạng thái chép là việc của job chép (064).
-- `lop_hoc.cohort_sessions` UPDATE đã có ở trên (giờ thực, `meeting_uuid`, `attendance_status`).
-- zoom_webhook_events theo cột (migration 062 cấp đúng danh sách này khi chạy lại). `payload` có tên và IP người tham gia: worker
-- đọc nó để áp event nhưng không bao giờ ghi lại. SELECT: mọi cột trừ `dedupe_key` và `last_error_code` (chỉ bị gán); UPDATE chỉ
-- bốn cột dấu xử lý. DELETE mức bảng vì xoá là xoá cả dòng.
GRANT SELECT (id, event_type, event_ts, received_at, payload, processed_at, process_attempts, next_attempt_at) ON lop_hoc.zoom_webhook_events TO hnca_worker_user;
GRANT UPDATE (processed_at, process_attempts, last_error_code, next_attempt_at) ON lop_hoc.zoom_webhook_events TO hnca_worker_user;
GRANT DELETE ON lop_hoc.zoom_webhook_events TO hnca_worker_user;
-- zoom_participant_intervals theo cột (migration 062 cấp đúng danh sách này khi chạy lại). SELECT gồm cột WHERE/ORDER BY của câu
-- đóng khoảng và cột đích `ON CONFLICT` của câu chèn; UPDATE chỉ `leave_at`. Không đọc/ghi `display_name` sau khi chèn,
-- `assigned_by`, `created_at`. REVOKE mức bảng trước để gỡ mọi quyền mức bảng và quyền cột đang có; cả khối chạy lại được.
REVOKE ALL ON lop_hoc.zoom_participant_intervals FROM hnca_worker_user;
-- Job `zoom_attendance` (068) đọc thêm `enrollment_id` + `assigned_by` để tính phút, chèn khoảng `report` kèm `leave_at`, và
-- DELETE (mức bảng) các khoảng webhook/report chưa có người gán tay của buổi khi thay bằng bản Report.
GRANT SELECT (id, cohort_session_id, meeting_uuid, participant_key, source, join_at, leave_at, enrollment_id, assigned_by) ON lop_hoc.zoom_participant_intervals TO hnca_worker_user;
GRANT INSERT (cohort_session_id, meeting_uuid, enrollment_id, registrant_id, participant_key, display_name, join_at, leave_at, source) ON lop_hoc.zoom_participant_intervals TO hnca_worker_user;
GRANT UPDATE (leave_at) ON lop_hoc.zoom_participant_intervals TO hnca_worker_user;
GRANT DELETE ON lop_hoc.zoom_participant_intervals TO hnca_worker_user;

-- Job `zoom_attendance` (migration 068): ghi điểm danh Zoom (`source = 'zoom_webhook'`) và tính lại tiến độ bài học của người
-- vừa được ghi, như đường check-in QR. Theo CỘT, không DELETE. `updated_by` không cấp: bản ghi Zoom không có người sửa.
-- REVOKE ALL mức bảng trước để gỡ quyền cấp rộng cũ; cả khối chạy lại được.
REVOKE ALL ON lop_hoc.attendance_records FROM hnca_worker_user;
GRANT SELECT (enrollment_id, cohort_session_id, status, attendance_minutes, source) ON lop_hoc.attendance_records TO hnca_worker_user;
GRANT INSERT (enrollment_id, cohort_session_id, status, attendance_minutes, source) ON lop_hoc.attendance_records TO hnca_worker_user;
GRANT UPDATE (status, attendance_minutes, updated_at) ON lop_hoc.attendance_records TO hnca_worker_user;
REVOKE ALL ON lop_hoc.lesson_progress FROM hnca_worker_user;
GRANT SELECT (id, enrollment_id, lesson_id, status, video_percent, completed_at) ON lop_hoc.lesson_progress TO hnca_worker_user;
GRANT INSERT (enrollment_id, lesson_id) ON lop_hoc.lesson_progress TO hnca_worker_user;
GRANT UPDATE (status, completed_at, last_accessed_at) ON lop_hoc.lesson_progress TO hnca_worker_user;
GRANT SELECT, INSERT ON lop_hoc.zoom_recording_files TO hnca_worker_user;

-- Job `zoom-recording-copy` (migration 064): nhận dòng (`status = 'copying'`), ghi kết quả chép. UPDATE CHỈ trên đúng
-- các cột job ghi — không cấp UPDATE mức bảng, nên job không sửa được `cohort_session_id`, `meeting_uuid`,
-- `zoom_file_id`, `file_type`. REVOKE mức bảng trước để gỡ quyền cấp rộng cũ (và mọi quyền cột cũ); cả khối chạy lại
-- được. KHÔNG `DELETE`: dòng chép và object R2 `zoom-recordings/**` giữ vĩnh viễn.
-- Job cũng UPDATE `cohort_sessions.recording_r2_key` (quyền ở trên) và INSERT `he_thong.notifications` (quyền ở trên)
-- để báo staff khi chép lỗi quá 24 giờ.
REVOKE UPDATE ON lop_hoc.zoom_recording_files FROM hnca_worker_user;
GRANT UPDATE (status, r2_key, copied_at, attempts, last_error_code, first_failed_at, next_attempt_at, file_size, recording_type, recording_start, staff_alerted_at, updated_at) ON lop_hoc.zoom_recording_files TO hnca_worker_user;

-- File riêng của bản ghi Zoom (migration 080): job `zoom_webhook` INSERT một dòng `pending` mỗi file (tiếng từng người, timeline,
-- chat, tóm tắt AI); job `zoom-recording-copy` giành dòng, chép sang R2 và ghi kết quả, đồng thời gắn `nhan_su_user_id` khi tên
-- hiển thị khớp đúng một nhân sự của buổi. UPDATE chỉ trên đúng các cột job ghi — không sửa `cohort_session_id`, `meeting_uuid`,
-- `zoom_file_id`, `loai`. KHÔNG DELETE: dòng và object R2 `zoom-recordings/**/rieng/**` giữ lâu dài. `hnca_api_user` chỉ SELECT.
GRANT SELECT, INSERT ON lop_hoc.zoom_recording_rieng TO hnca_worker_user;
GRANT UPDATE (status, r2_key, copied_at, attempts, last_error_code, first_failed_at, next_attempt_at, file_size, recording_type, recording_start, recording_end, ten_hien_thi, file_extension, nhan_su_user_id, staff_alerted_at, updated_at) ON lop_hoc.zoom_recording_rieng TO hnca_worker_user;

-- Nhịp quét lại danh sách file Zoom (migration 083): job `zoom-recording-copy` mở một dòng mỗi lượt họp có bản ghi (INSERT),
-- ghi kết quả từng lượt quét theo cột; không sửa `meeting_uuid`, chủ (`cohort_session_id`, `bai_viet_id`), `moc_ghi`. Lượt
-- quét INSERT dòng `pending` vào `zoom_recording_rieng` (quyền ở trên, kể cả dòng của bài video qua `bai_viet_id`) và chỉ
-- ĐỌC `zoom_recording_files`. KHÔNG DELETE. API, bot Zalo, ingestion không có quyền nào trên bảng này.
REVOKE ALL ON lop_hoc.zoom_recording_quet FROM hnca_worker_user;
GRANT SELECT, INSERT ON lop_hoc.zoom_recording_quet TO hnca_worker_user;
GRANT UPDATE (lan_quet, quet_luc, quet_tiep_luc, xong_luc, ket_thuc, loi_lien_tiep, last_error_code, updated_at) ON lop_hoc.zoom_recording_quet TO hnca_worker_user;

-- Cắt đầu/cuối video buổi học (migration 081): job `zoom_video_cat` mở hồ sơ (INSERT), chuyển trạng thái, ghi mốc đề xuất và
-- mốc tự duyệt (chỉ khi `tu_dong`), ghi bản cắt vào `zoom_video_cat_file`. KHÔNG có quyền cột người duyệt (`duyet_boi`,
-- `duyet_qua`, `duyet_luc`): duyệt chỉ đi qua API. KHÔNG DELETE: file gốc và bản cắt cũ giữ lâu dài. Bảng tin Zalo
-- `he_thong.zalo_video_cat_tin` là của zalo-bot, worker không có quyền nào.
GRANT SELECT ON lop_hoc.zoom_video_cat TO hnca_worker_user;
GRANT INSERT (cohort_session_id) ON lop_hoc.zoom_video_cat TO hnca_worker_user;
GRANT UPDATE (trang_thai, so_doan_ghi, thoi_luong_dau_giay, thoi_luong_cuoi_giay, de_xuat_dau_giay, de_xuat_cuoi_giay, chac_chan_dau, chac_chan_cuoi, cau_dau, cau_cuoi, ly_do_khong_ro, duyet_dau_giay, duyet_cuoi_giay, tu_dong, mo_luc, attempts, next_attempt_at, last_error_code, staff_alerted_at, updated_at) ON lop_hoc.zoom_video_cat TO hnca_worker_user;
GRANT SELECT, INSERT ON lop_hoc.zoom_video_cat_file TO hnca_worker_user;
GRANT UPDATE (r2_key, tu_giay, den_giay, updated_at) ON lop_hoc.zoom_video_cat_file TO hnca_worker_user;

-- Video của mục Tài liệu (migration 073): job `zoom-recording-copy` đọc `bai_viet_video` để biết dòng chép nào thuộc video và
-- job `zoom_webhook` đọc để bỏ qua meeting đã gắn bài video; job chép ghi kết quả CHỈ hai cột `xu_ly`, `loi_ma`. Không INSERT,
-- không DELETE: bài và dòng video do API tạo. REVOKE ALL mức bảng trước để gỡ `GRANT ALL` rộng; cả khối chạy lại được.
REVOKE ALL ON lop_hoc.bai_viet_video FROM hnca_worker_user;
GRANT SELECT ON lop_hoc.bai_viet_video TO hnca_worker_user;
GRANT UPDATE (xu_ly, loi_ma) ON lop_hoc.bai_viet_video TO hnca_worker_user;

-- `dang_ky.payment_provider_events`: cron `payment_lease_reclaim` (LEASE_RECLAIM_JOBS,
-- config/constants.ts — lease-reclaim.repository.ts) UPDATE `processing_status` về
-- 'received' và nhả `lease_token`/`lease_expires_at` khi lease hết hạn. Đúng ba cột đó; không UPDATE mức bảng, nên cron
-- không sửa được `attempts`, `payload_json`, `raw_body`… REVOKE ALL mức bảng trước để gỡ quyền mức bảng (UPDATE mức bảng,
-- `GRANT ALL` của CI) cùng mọi quyền cột đang có; trên prod worker không có quyền nào khác trên bảng này, và hai
-- dòng GRANT cột (SELECT ở khối đọc phía trên, UPDATE ở đây) cấp lại đúng phần cần. Chạy lại được.
-- Bỏ quyền nào ở đây thì cron lỗi quyền mỗi 10 phút. `UPDATE (lease_token)` còn làm cột hiện ra với
-- `information_schema.columns` dưới role worker, mà schema guard (`db/schema-guard.ts`) đọc để kiểm cột.
REVOKE ALL ON dang_ky.payment_provider_events FROM hnca_worker_user;
GRANT SELECT (id, processing_status, lease_expires_at) ON dang_ky.payment_provider_events TO hnca_worker_user;
GRANT UPDATE (processing_status, lease_token, lease_expires_at) ON dang_ky.payment_provider_events TO hnca_worker_user;

-- Lịch sử hội thoại của học viên (migration 025, mở rộng 028): worker KHÔNG đọc/ghi bảng và không có quyền gì trên sequence
-- identity của nó, chỉ gọi hàm quét quá hạn. Khối đọc ở trên không cấp SELECT cho bảng này; REVOKE ALL gỡ nốt quyền một lần
-- GRANT rộng (CI `GRANT ALL`) để lại.
REVOKE ALL ON he_thong.assistant_turns FROM hnca_worker_user;
REVOKE ALL ON SEQUENCE he_thong.assistant_turns_id_seq FROM hnca_worker_user;
GRANT EXECUTE ON FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han() TO hnca_worker_user;
REVOKE ALL ON he_thong.tep_tro_ly_cho_xoa FROM hnca_worker_user;
GRANT EXECUTE ON FUNCTION he_thong.liet_ke_tep_tro_ly_cho_xoa() TO hnca_worker_user;
GRANT EXECUTE ON FUNCTION he_thong.chuyen_tep_tro_ly_qua_han_vao_hang_cho() TO hnca_worker_user;
GRANT EXECUTE ON FUNCTION he_thong.xoa_tep_tro_ly_cho_xoa(TEXT[]) TO hnca_worker_user;

REVOKE ALL ON he_thong.zalo_staff_groups FROM hnca_worker_user;
REVOKE ALL ON he_thong.v_zalo_seen_groups FROM hnca_worker_user;

COMMIT;
