/**
 * Helper tạo mốc thời gian tương đối cho các fixture kiểm thử trong `apps/web`.
 *
 * ── VÌ SAO FILE NÀY TỒN TẠI (VÀ CẤM HARDCODE MỐC TUYỆT ĐỐI CHO FIXTURE PHỤ THUỘC "NOW") ──
 *
 * Bẫy time-bomb: khi một fixture dùng chuỗi thời gian tuyệt đối (ví dụ "2026-09-14T15:00:00.000Z")
 * để biểu thị một buổi học "chưa kết thúc" (tương lai) so với đồng hồ hiện tại (`Date.now()` hoặc
 * `new Date()`), mốc này sẽ dần trôi vào quá khứ khi thời gian thực trôi qua. Đến một ngày,
 * bài test đang xanh sẽ đột ngột đỏ mà không có dòng code nào thay đổi.
 *
 * Để triệt tiêu toàn bộ lớp lỗi này:
 * Mọi fixture cần biểu thị thời điểm trong tương lai hoặc quá khứ SO VỚI THỜI ĐIỂM CHẠY TEST
 * PHẢI được tính tương đối từ `Date.now()` tại thời điểm gọi qua các hàm trong file này.
 *
 * Các mốc thời gian tuyệt đối chỉ được phép giữ lại khi bài test KHÔNG so sánh chúng với "bây giờ"
 * (ví dụ: kiểm tra định dạng chuỗi hiển thị, sắp xếp thứ tự các mốc tĩnh).
 */

/**
 * Trả về chuỗi ISO cho một thời điểm trong TƯƠNG LAI, tính từ `Date.now()` tại thời điểm gọi.
 *
 * @param soPhut Số phút tính tới tương lai (mặc định 60 phút = 1 giờ).
 */
export function tuongLai(soPhut = 60): string {
  return new Date(Date.now() + soPhut * 60_000).toISOString();
}

/**
 * Trả về chuỗi ISO cho một thời điểm trong QUÁ KHỨ, tính từ `Date.now()` tại thời điểm gọi.
 *
 * @param soPhut Số phút lùi về quá khứ (mặc định 60 phút = 1 giờ).
 */
export function quaKhu(soPhut = 60): string {
  return new Date(Date.now() - soPhut * 60_000).toISOString();
}
