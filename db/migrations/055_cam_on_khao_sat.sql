-- =============================================================================
-- HNCA — Migration 055: cảm ơn sau khoá, khảo sát cuối khoá, đồng ý nhận tin
-- =============================================================================
-- Chỉ thêm mới; không thu quyền hiện có của bất cứ role nào.
-- =============================================================================

BEGIN;

ALTER TABLE lop_hoc.enrollments
  ADD COLUMN IF NOT EXISTS dong_y_nhan_tin BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE lop_hoc.form_versions
  ADD COLUMN IF NOT EXISTS intro_text TEXT,
  ADD COLUMN IF NOT EXISTS thank_you_text TEXT;

-- Chỉ JSON boolean true mới là đồng ý; thiếu, false, null hoặc dữ liệu lạ đều false.
UPDATE lop_hoc.enrollments AS enrollment
SET dong_y_nhan_tin = TRUE
FROM dang_ky.website_order_inbox AS inbox
WHERE inbox.order_id = enrollment.order_id
  AND inbox.payload -> 'dong_y_nhan_tin' = 'true'::jsonb;

CREATE TABLE IF NOT EXISTS he_thong.zalo_cohort_thank_you (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_id      BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  zalo_chat_id   TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'sent', 'failed')),
  claimed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at        TIMESTAMPTZ,
  failed_at      TIMESTAMPTZ,
  failure_reason TEXT,
  CONSTRAINT zalo_cohort_thank_you_state_check CHECK (
    (status = 'pending' AND sent_at IS NULL AND failed_at IS NULL AND failure_reason IS NULL)
    OR (status = 'sent' AND sent_at IS NOT NULL AND failed_at IS NULL AND failure_reason IS NULL)
    OR (status = 'failed' AND sent_at IS NULL AND failed_at IS NOT NULL AND failure_reason IS NOT NULL)
  ),
  UNIQUE (cohort_id, zalo_chat_id)
);

CREATE INDEX IF NOT EXISTS idx_zalo_cohort_thank_you_cohort
  ON he_thong.zalo_cohort_thank_you (cohort_id);

CREATE TABLE IF NOT EXISTS lop_hoc.khao_sat_lien_he (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_assignment_id BIGINT NOT NULL REFERENCES lop_hoc.form_assignments(id),
  user_id            BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  tu_van             TEXT,
  trich_dan          TEXT,
  trich_dan_snapshot JSONB,
  copy_version       TEXT NOT NULL DEFAULT 'v1',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  rut_at             TIMESTAMPTZ,
  rut_by             BIGINT REFERENCES he_thong.nguoi_dung(id),
  UNIQUE (form_assignment_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_khao_sat_lien_he_assignment
  ON lop_hoc.khao_sat_lien_he (form_assignment_id);

DO $$
DECLARE
  constraint_row RECORD;
BEGIN
  FOR constraint_row IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'he_thong.zalo_outbound_messages'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%loai%'
  LOOP
    EXECUTE format('ALTER TABLE he_thong.zalo_outbound_messages DROP CONSTRAINT %I', constraint_row.conname);
  END LOOP;

  ALTER TABLE he_thong.zalo_outbound_messages
    ADD CONSTRAINT zalo_outbound_messages_loai_check
    CHECK (loai IN ('reply', 'group_reply', 'notice', 'echo', 'notification', 'typing', 'session_reminder', 'thank_you'));
END
$$;

DO $$
DECLARE
  constraint_row RECORD;
BEGIN
  FOR constraint_row IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'lop_hoc.form_assignments'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%response_mode%'
  LOOP
    EXECUTE format('ALTER TABLE lop_hoc.form_assignments DROP CONSTRAINT %I', constraint_row.conname);
  END LOOP;

  ALTER TABLE lop_hoc.form_assignments
    ADD CONSTRAINT form_assignments_response_mode_check
    CHECK (response_mode IN ('identified', 'anonymous_to_staff', 'student_choice'));
END
$$;

DO $$
DECLARE
  constraint_row RECORD;
BEGIN
  FOR constraint_row IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'lop_hoc.form_questions'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%question_type%'
  LOOP
    EXECUTE format('ALTER TABLE lop_hoc.form_questions DROP CONSTRAINT %I', constraint_row.conname);
  END LOOP;

  ALTER TABLE lop_hoc.form_questions
    ADD CONSTRAINT form_questions_question_type_check
    CHECK (question_type IN ('rating_5', 'rating_5_per_session', 'nps_10', 'short_text', 'long_text', 'single_choice', 'multiple_choice'));
END
$$;

WITH seeded_form AS (
  INSERT INTO lop_hoc.forms (code, title)
  VALUES ('khao-sat-cuoi-khoa-co-ban', 'Góp ý cuối khoá')
  ON CONFLICT (code) DO UPDATE SET title = EXCLUDED.title
  RETURNING id
), seeded_version AS (
  INSERT INTO lop_hoc.form_versions (form_id, version_code, status, intro_text, thank_you_text)
  SELECT
    id,
    'v1',
    'published',
    'Góp ý cuối khoá — {tên khoá}, lớp {mã lớp}. Đội ngũ Hưng Nghiệp Cùng AI mong nhận góp ý của anh/chị để điều chỉnh chương trình. Anh/chị chọn gửi kèm họ tên hoặc không; nếu không kèm tên, giảng viên và quản trị không thấy tên anh/chị cạnh câu trả lời.',
    'Cảm ơn anh/chị đã dành thời gian góp ý. Đội ngũ Hưng Nghiệp Cùng AI sẽ đọc phản hồi để điều chỉnh chương trình.'
  FROM seeded_form
  ON CONFLICT (form_id, version_code) DO UPDATE
  SET status = EXCLUDED.status,
      intro_text = EXCLUDED.intro_text,
      thank_you_text = EXCLUDED.thank_you_text
  RETURNING id
)
INSERT INTO lop_hoc.form_questions (form_version_id, order_index, question_type, label, is_required, options_json)
SELECT seeded_version.id, question.order_index, question.question_type, question.label, question.is_required, question.options_json
FROM seeded_version
CROSS JOIN (
  VALUES
    (0, 'single_choice', 'Anh/chị muốn gửi góp ý này:', TRUE, '["Kèm họ tên", "Không kèm tên"]'::jsonb),
    (1, 'nps_10', 'Anh/chị sẵn sàng giới thiệu khoá học này cho người có nhu cầu học tương tự ở mức nào? (0 = hoàn toàn không, 10 = hoàn toàn sẵn sàng)', TRUE, NULL::jsonb),
    (20, 'rating_5', 'Nhìn chung, anh/chị hài lòng với khoá học ở mức nào? (1 Rất không hài lòng … 5 Rất hài lòng)', TRUE, NULL::jsonb),
    (21, 'rating_5_per_session', 'Anh/chị hài lòng với từng buổi ở mức nào? (có thể bỏ qua buổi chưa tham gia)', FALSE, NULL::jsonb),
    (30, 'multiple_choice', 'Tính đến lúc trả lời, anh/chị đã hoàn thành những kết quả nào?', TRUE, '["Bản đồ ứng dụng AI cho công việc/doanh nghiệp", "Bản thử nghiệm trợ lý AI cho một việc lặp lại", "Bản yêu cầu cụ thể giao việc cho AI", "Khung nội dung đào tạo hoặc sản phẩm chuyên môn", "Hướng tổ chức tài liệu, tri thức nội bộ", "Cách kiểm tra kết quả AI trước khi dùng", "Phác thảo quy trình trang bán hàng với AI", "Kế hoạch áp dụng AI trong 72 giờ", "Kết quả khác (ô nhập bắt buộc khi chọn)", "Chưa hoàn thành kết quả nào (loại trừ các mục khác)"]'::jsonb),
    (40, 'long_text', 'Cảm nhận nổi bật nhất của anh/chị sau khoá học là gì?', FALSE, NULL::jsonb),
    (50, 'long_text', 'Bài học hoặc góc nhìn nào đọng lại rõ nhất với anh/chị sau khoá học? (Nếu chưa có điều nào rõ ràng, anh/chị cứ ghi như vậy.)', TRUE, NULL::jsonb),
    (60, 'long_text', 'Trong 72 giờ tới, anh/chị muốn thử áp dụng điều gì từ khoá học vào công việc?', FALSE, NULL::jsonb),
    (80, 'single_choice', 'Nếu học tiếp, anh/chị muốn ưu tiên chủ đề nào nhất?', TRUE, '["Trợ lý AI và AI Agent cho công việc", "Quản lý tri thức và chuẩn hoá tài liệu", "Tự động hoá công việc bằng n8n, Make hoặc Zapier", "Xây dựng ứng dụng với AI hỗ trợ viết mã", "AI cho bán hàng và chăm sóc khách hàng", "AI cho tiếp thị và sáng tạo nội dung", "AI cho nhân sự và đào tạo", "AI cho tài chính và phân tích dữ liệu", "Sử dụng AI an toàn và bảo vệ dữ liệu", "Xây dựng lộ trình ứng dụng AI cho doanh nghiệp", "Chủ đề khác (ô nhập bắt buộc)", "Chưa xác định được chủ đề ưu tiên", "Chưa có nhu cầu học tiếp"]'::jsonb),
    (90, 'single_choice', 'Nếu học tiếp, anh/chị muốn ưu tiên cách tham gia nào?', FALSE, '["Trực tuyến qua Zoom", "Trực tiếp tại lớp", "Kết hợp trực tuyến và trực tiếp", "Chưa có ưu tiên", "Cách khác (ô nhập bắt buộc)"]'::jsonb),
    (100, 'single_choice', 'Anh/chị có muốn đội ngũ Hưng Nghiệp Cùng AI liên hệ qua email của tài khoản về việc học tiếp không?', FALSE, '["Có, vui lòng gửi thông tin về chương trình phù hợp trước", "Có, vui lòng liên hệ để trao đổi về một buổi tư vấn 1:1", "Chưa cần liên hệ lúc này"]'::jsonb),
    (110, 'long_text', 'Nếu chỉ chọn một điều cần thay đổi để khoá học phù hợp hơn với nhu cầu của anh/chị, đó là điều gì? (Nếu chưa có đề xuất, anh/chị có thể ghi "Chưa có đề xuất".)', TRUE, NULL::jsonb),
    (120, 'single_choice', 'Đội ngũ Hưng Nghiệp Cùng AI có thể trích cảm nhận của anh/chị ở câu 4 và 5 để giới thiệu khoá học trên website, Facebook và Zalo của Hưng Nghiệp Cùng AI không? Note: "Đội ngũ có thể rút gọn câu chữ nhưng không đổi ý. Anh/chị rút lại đồng ý bất cứ lúc nào qua support@hungnghiepcungai.com; nội dung sẽ được gỡ trong 7 ngày."', FALSE, '["Được, ghi họ tên đầy đủ", "Được, chỉ ghi tên gọi (ví dụ \"anh Huy\")", "Được, không ghi tên", "Không"]'::jsonb)
) AS question(order_index, question_type, label, is_required, options_json)
ON CONFLICT (form_version_id, order_index) DO UPDATE
SET question_type = EXCLUDED.question_type,
    label = EXCLUDED.label,
    is_required = EXCLUDED.is_required,
    options_json = EXCLUDED.options_json;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_api_user;
    GRANT SELECT, INSERT, UPDATE ON lop_hoc.khao_sat_lien_he TO hnca_api_user;
    GRANT USAGE, SELECT ON SEQUENCE lop_hoc.khao_sat_lien_he_id_seq TO hnca_api_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_zalobot_user;
    GRANT SELECT (course_id) ON lop_hoc.cohorts TO hnca_zalobot_user;
    GRANT SELECT (id, slug) ON lop_hoc.courses TO hnca_zalobot_user;
    GRANT USAGE ON SCHEMA he_thong TO hnca_zalobot_user;
    GRANT SELECT, INSERT, UPDATE (status, sent_at, failed_at, failure_reason)
      ON he_thong.zalo_cohort_thank_you TO hnca_zalobot_user;
    GRANT USAGE, SELECT ON SEQUENCE he_thong.zalo_cohort_thank_you_id_seq TO hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
