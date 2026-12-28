// Mốc thời gian dùng chung giữa `apps/worker` (job mở buổi) và `apps/web`
// (Dynamic Primary Card). MỘT nguồn, không phải hai bản sao — xem R-09.
//
// TẠI SAO LÀ HẰNG SỐ, KHÔNG PHẢI BIẾN MÔI TRƯỜNG (quyết định Panda 2026-09-09):
// trước đây worker đọc mốc này từ env `RELEASE_LEAD_MINUTES` còn web chép cứng
// số 60 lúc build. Bất đối xứng đó chính là cái nợ: prod đổi env thành 45 thì
// worker mở buổi ở mốc 45 còn web — đã build với 60 — vẫn hiện "BẮT ĐẦU SAU
// 45 PHÚT" kèm nút TẮT, và KHÔNG test nào đỏ. Gom vào một hằng số chung mà vẫn
// giữ env thì chỉ khoá được *giá trị mặc định*, không khoá *giá trị đang chạy*.
// Nên khả năng chỉnh lúc chạy bị bỏ hẳn: đổi mốc mở buổi là việc hiếm và đáng
// phải deploy có kiểm soát, không phải thứ sửa nóng bằng env.
//
// ⚠️ Đổi số ở đây là đổi HAI hành vi cùng lúc — worker mở link sớm bao lâu, và
// web bắt đầu hiện trạng thái "sắp bắt đầu" từ lúc nào. Đó là chủ đích: hai
// thứ đó PHẢI bằng nhau (`SPEC-worker-release-session §2.1`, `SPEC-web-ui
// §4.2.1`). Sửa kèm cả hai spec.
export const SESSION_RELEASE_LEAD_MINUTES = 60;
