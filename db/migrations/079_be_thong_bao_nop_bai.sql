-- =============================================================================
-- HNCA — Migration 079: Bé Thông báo nhóm nội bộ khi học viên nộp bài, gửi khảo sát
-- =============================================================================
-- `.ai/DC-be-thong-bao-nop-bai.md`. Chỉ thêm mới; không đổi bảng cũ, không thu quyền hiện có trên bảng cũ.
--
--  * `he_thong.zalo_staff_alerts` — một dòng cho mỗi sự kiện phải báo của vòng `apps/zalo-bot/src/submission-alert.ts`.
--    `loai` / `ref_id`:
--      bai_nop      → id của bản nộp ĐẦU TIÊN của cặp (enrollment, assignment);
--      khao_sat     → id dòng `lop_hoc.form_participations` của form có tên;
--      khao_sat_gom → id `lop_hoc.form_assignments`, kèm `ngay` là ngày VN của mốc gom 21:00.
--    `pending` = chưa thử gửi; `failed` = đã thử mà không nhóm nào nhận, nhịp sau thử lại; `sent` = đã báo.
--    Bảng chỉ giữ id, trạng thái, thời điểm: không nội dung bài, không câu trả lời, không tên người.
--  * `he_thong.zalo_staff_alert_moc` — đúng một dòng. `bat_tu` = lúc áp migration lần đầu; bài và khảo sát gửi
--    trước mốc này không được báo.
--
-- Quyền `hnca_zalobot_user`: SELECT theo cột đúng những gì vòng báo đọc; SELECT/INSERT/UPDATE trên hai bảng mới.
-- KHÔNG quyền nào trên `lop_hoc.form_responses` / `lop_hoc.form_answers` (INV-016), không đọc nội dung bài nộp.
-- Migration 026 chạy lại thu quyền `zalo_staff_groups`, 054/067 `REVOKE ALL` bảng của chúng: quyền ở đây trên
-- bảng cũ chỉ là GRANT theo cột, chạy lại 079 sau các file đó là đủ.
--
-- Idempotent: runner chạy lại mọi file mỗi lần; dòng mốc đã có thì giữ nguyên.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS he_thong.zalo_staff_alerts (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  loai         TEXT NOT NULL CHECK (loai IN ('bai_nop', 'khao_sat', 'khao_sat_gom')),
  ref_id       BIGINT NOT NULL,
  ngay         DATE,
  trang_thai   TEXT NOT NULL DEFAULT 'pending' CHECK (trang_thai IN ('pending', 'sent', 'failed')),
  attempted_at TIMESTAMPTZ,
  sent_at      TIMESTAMPTZ,
  CONSTRAINT zalo_staff_alerts_state_check CHECK (
    (trang_thai = 'pending' AND attempted_at IS NULL AND sent_at IS NULL)
    OR (trang_thai = 'failed' AND attempted_at IS NOT NULL AND sent_at IS NULL)
    OR (trang_thai = 'sent' AND sent_at IS NOT NULL)
  ),
  CONSTRAINT zalo_staff_alerts_ngay_check CHECK ((loai = 'khao_sat_gom') = (ngay IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_zalo_staff_alerts_su_kien
  ON he_thong.zalo_staff_alerts (loai, ref_id) WHERE loai <> 'khao_sat_gom';
CREATE UNIQUE INDEX IF NOT EXISTS uq_zalo_staff_alerts_gom_ngay
  ON he_thong.zalo_staff_alerts (loai, ref_id, ngay) WHERE loai = 'khao_sat_gom';
CREATE INDEX IF NOT EXISTS idx_zalo_staff_alerts_cho_gui
  ON he_thong.zalo_staff_alerts (attempted_at NULLS FIRST, id) WHERE trang_thai <> 'sent';

CREATE TABLE IF NOT EXISTS he_thong.zalo_staff_alert_moc (
  mot_dong BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (mot_dong),
  bat_tu   TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO he_thong.zalo_staff_alert_moc (mot_dong) VALUES (TRUE) ON CONFLICT (mot_dong) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    GRANT USAGE ON SCHEMA he_thong, lop_hoc TO hnca_zalobot_user;

    REVOKE ALL ON he_thong.zalo_staff_alerts, he_thong.zalo_staff_alert_moc FROM hnca_zalobot_user;
    GRANT SELECT, INSERT, UPDATE ON he_thong.zalo_staff_alerts, he_thong.zalo_staff_alert_moc TO hnca_zalobot_user;

    GRANT SELECT (id, enrollment_id, assignment_id, attempt_no, status, is_late, submitted_at)
      ON lop_hoc.assignment_submissions TO hnca_zalobot_user;
    GRANT SELECT (id, title, lesson_id) ON lop_hoc.assignments TO hnca_zalobot_user;

    GRANT SELECT (id, form_assignment_id, user_id, submitted_at) ON lop_hoc.form_participations TO hnca_zalobot_user;
    GRANT SELECT (id, form_version_id, target_type, target_id, response_mode) ON lop_hoc.form_assignments TO hnca_zalobot_user;
    GRANT SELECT (id, form_id) ON lop_hoc.form_versions TO hnca_zalobot_user;
    GRANT SELECT (id, title) ON lop_hoc.forms TO hnca_zalobot_user;

    GRANT SELECT (id, cohort_id, user_id, status) ON lop_hoc.enrollments TO hnca_zalobot_user;
    GRANT SELECT (id, code, course_id) ON lop_hoc.cohorts TO hnca_zalobot_user;
    GRANT SELECT (id, slug) ON lop_hoc.courses TO hnca_zalobot_user;
    GRANT SELECT (id, cohort_id, lesson_id) ON lop_hoc.cohort_sessions TO hnca_zalobot_user;
    GRANT SELECT (id, title) ON lop_hoc.lessons TO hnca_zalobot_user;
    GRANT SELECT (id, ho_ten, danh_xung) ON he_thong.nguoi_dung TO hnca_zalobot_user;
    GRANT SELECT (zalo_chat_id, removed_at) ON he_thong.zalo_staff_groups TO hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
