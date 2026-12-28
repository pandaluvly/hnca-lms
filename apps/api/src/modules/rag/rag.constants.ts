/**
 * `docs/spec/07. SPEC-rag.md` §13 Q5 — Panda chốt "để mở, chờ dữ liệu thật hnca để
 * calibrate, KHÔNG hardcode [vào spec]". Hằng số dưới đây LÀ điểm khởi đầu
 * PROPOSED bắt buộc phải có để route chạy được (code, khác spec, không thể
 * "để mở" — phải có một giá trị cụ thể tại runtime), tham khảo tiền lệ La
 * Lapine (`bge-m3` + tiếng Việt, đã đo thật production) NHƯNG model embedding
 * khác nhau (hnca dùng `gemini-embedding-2`) nên đây KHÔNG phải số đã
 * calibrate cho hnca — chỉ là điểm khởi đầu hợp lý hơn đoán mù, PHẢI đo lại
 * A/B với dữ liệu hnca thật trước khi coi là chốt (theo đúng yêu cầu §6/§13).
 *
 * Đổi 2 hằng số này KHÔNG cần sửa contract API-BOT-24 (response shape không
 * đổi) — chỉ cần cập nhật file này khi có số đo thật, hoặc chuyển sang env
 * var nếu cần tune không qua deploy.
 */
export const RAG_MIN_SIMILARITY_SCORE = 0.33;
export const RAG_TOP_K = 5;
