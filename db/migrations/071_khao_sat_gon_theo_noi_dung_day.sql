-- 071 — khảo sát cuối khoá Cơ bản (v1) gọn lại theo nội dung đã dạy:
--   * lời mở đầu không còn tên khoá và mã lớp;
--   * bỏ câu chấm từng buổi (21) và câu hình thức học (90);
--   * câu 30 liệt kê kết quả học viên làm được trong khoá;
--   * câu 1, 20, 30, 100 sửa chữ theo rà soát tiếng Việt; câu 100 nói rõ là đồng ý cho liên hệ, chưa phải đăng ký;
--   * câu 60 không còn mốc 72 giờ; câu 120 nhắc "phần cảm nhận và bài học ở trên" thay số câu, bỏ đoạn Note trùng với ghi chú web đã hiện.
-- Không đổi schema, không đổi quyền. Câu nào sắp xoá mà đã có câu trả lời thì dừng, không xoá.
BEGIN;

DO $$
DECLARE
  v_id BIGINT;
BEGIN
  SELECT version.id INTO v_id
  FROM lop_hoc.form_versions version
  JOIN lop_hoc.forms form ON form.id = version.form_id
  WHERE form.code = 'khao-sat-cuoi-khoa-co-ban' AND version.version_code = 'v1';
  IF v_id IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM lop_hoc.form_answers answer
    JOIN lop_hoc.form_questions question ON question.id = answer.question_id
    WHERE question.form_version_id = v_id AND question.order_index IN (21, 90)
  ) THEN
    RAISE EXCEPTION '071: câu 21 hoặc 90 đã có câu trả lời, không xoá';
  END IF;

  UPDATE lop_hoc.form_versions
  SET intro_text = 'Đội ngũ Hưng Nghiệp Cùng AI mong nhận góp ý của anh/chị để điều chỉnh chương trình. Anh/chị có thể chọn "Kèm họ tên" hoặc "Không kèm tên". Nếu chọn "Không kèm tên", giảng viên và quản trị viên sẽ không thấy họ tên của anh/chị bên cạnh câu trả lời, trừ khi anh/chị đồng ý cho liên hệ hoặc cho trích dẫn ở cuối form.'
  WHERE id = v_id;

  DELETE FROM lop_hoc.form_questions WHERE form_version_id = v_id AND order_index IN (21, 90);

  UPDATE lop_hoc.form_questions
  SET options_json = '["Câu lệnh giao việc cho AI theo khung TCREI", "Mô hình kinh doanh đã được AI phản biện, góp ý", "Sổ tay NotebookLM để tra cứu tài liệu kèm nguồn", "Cách sắp xếp tài liệu và tri thức nội bộ", "Cách kiểm tra nguồn và kết quả AI trước khi dùng", "Trang bán hàng (landing page) làm bằng AI, đưa lên Netlify, có đường dẫn công khai", "Trang sản phẩm có mô tả, giá và nút đặt hàng", "Video ngắn dựng bằng AI có cảnh phụ, phụ đề, logo", "Kết quả khác (ô nhập bắt buộc khi chọn)", "Chưa hoàn thành kết quả nào (loại trừ các mục khác)"]'::jsonb
  WHERE form_version_id = v_id AND order_index = 30;

  UPDATE lop_hoc.form_questions
  SET label = 'Trên thang điểm từ 0 đến 10, anh/chị sẵn sàng giới thiệu khoá học này cho người có nhu cầu tương tự ở mức nào? (0 = hoàn toàn không sẵn sàng; 10 = hoàn toàn sẵn sàng)'
  WHERE form_version_id = v_id AND order_index = 1;

  UPDATE lop_hoc.form_questions
  SET label = 'Nhìn chung, anh/chị hài lòng với khoá học ở mức nào? (1 = hoàn toàn không hài lòng; 5 = hoàn toàn hài lòng)'
  WHERE form_version_id = v_id AND order_index = 20;

  UPDATE lop_hoc.form_questions
  SET label = 'Tính đến thời điểm trả lời, anh/chị đã làm được hoặc nắm được những kết quả nào sau đây?'
  WHERE form_version_id = v_id AND order_index = 30;

  UPDATE lop_hoc.form_questions
  SET label = 'Khoá Nâng cao khai giảng ngày 19/11/2026. Học viên khoá Cơ bản đăng ký trước 23:59 ngày 03/11/2026 được giữ mã ưu đãi giảm 20% học phí. Anh/chị có đồng ý để đội ngũ Hưng Nghiệp Cùng AI dùng email của tài khoản để liên hệ về nhu cầu học tiếp không?',
      options_json = '["Có, tôi quan tâm khoá Nâng cao và muốn giữ mã ưu đãi giảm 20% học phí", "Có, vui lòng gửi trước thông tin về chương trình phù hợp", "Có, vui lòng liên hệ để trao đổi về tư vấn 1:1", "Chưa cần liên hệ lúc này"]'::jsonb
  WHERE form_version_id = v_id AND order_index = 100;

  UPDATE lop_hoc.form_questions
  SET label = 'Sau khoá học, anh/chị muốn áp dụng điều gì vào công việc trước tiên?'
  WHERE form_version_id = v_id AND order_index = 60;

  UPDATE lop_hoc.form_questions
  SET label = 'Đội ngũ Hưng Nghiệp Cùng AI có thể trích phần cảm nhận và bài học anh/chị viết ở trên để giới thiệu khoá học trên website, Facebook và Zalo của Hưng Nghiệp Cùng AI không?'
  WHERE form_version_id = v_id AND order_index = 120;
END
$$;

COMMIT;
