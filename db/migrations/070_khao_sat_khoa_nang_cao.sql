-- 070 — câu 100 của khảo sát cuối khoá Cơ bản (v1) giới thiệu khoá Nâng cao và mã giảm 20% học phí.
-- Chỉ đổi nhãn và thêm một lựa chọn đứng đầu; ba lựa chọn cũ giữ nguyên chữ để câu trả lời đã lưu vẫn hợp lệ.
-- Không đổi schema, không đổi quyền. Áp lại được: UPDATE cùng giá trị.
BEGIN;

UPDATE lop_hoc.form_questions question
SET label = 'Khoá Nâng cao khai giảng ngày 19/11/2026. Học viên khoá Cơ bản đăng ký trước 23:59 ngày 03/11/2026 được giữ mã giảm 20% học phí. Anh/chị có muốn đội ngũ Hưng Nghiệp Cùng AI liên hệ qua email của tài khoản về việc học tiếp không?',
    options_json = '["Có, tôi muốn đăng ký khoá Nâng cao và giữ mã giảm 20% học phí", "Có, vui lòng gửi thông tin về chương trình phù hợp trước", "Có, vui lòng liên hệ để trao đổi về một buổi tư vấn 1:1", "Chưa cần liên hệ lúc này"]'::jsonb
FROM lop_hoc.form_versions version
JOIN lop_hoc.forms form ON form.id = version.form_id
WHERE question.form_version_id = version.id
  AND form.code = 'khao-sat-cuoi-khoa-co-ban'
  AND version.version_code = 'v1'
  AND question.order_index = 100;

COMMIT;
