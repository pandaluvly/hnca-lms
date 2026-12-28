// =============================================================================
// Allowlist ĐÓNG của các route được phép mang `@Public()` (đứng ngoài AuthGuard).
//
// CỐ Ý không suy ra danh sách này từ code (kiểu "route nào có @Public() thì coi như được
// phép") — làm thế thì rule tự miễn cho mọi vi phạm và vĩnh viễn xanh, đúng cái bẫy "rào câm"
// RULES đã cảnh báo (cùng tinh thần `MIEN_TRU` của `auth-guard.test.mjs`). Thêm một dòng vào
// đây là một quyết định an ninh, phải đi qua diff và có người đọc — không phải chỗ để "tiện
// tay mở route".
//
// Key = `<đường dẫn tương đối apps/api/src>::<tên method>` (từ
// `public-routes-scan.mjs::quetPublicTrongFile`) — một route, không phải một file: một
// controller có thể có nhiều `@Public()` trên nhiều method, mỗi route phải tự đứng ở đây.
//
// Dùng CHUNG bởi cả L2 (`scripts/check-public-routes.mjs`, cổng diff) và L3
// (`tests/invariants/auth-guard.test.mjs`, cổng toàn repo) — một nguồn, hai cổng.
// =============================================================================
export const PUBLIC_ROUTES = new Map([
  [
    "modules/zalo-link/zalo-link-public.controller.ts::unlinkByToken",
    {
      route: "POST /v1/zalo-links/unlink-by-token",
      reason:
        "Người bấm nút hủy liên kết Zalo trong email báo chính chủ CHƯA BAO GIỜ đăng nhập trên " +
        "trình duyệt đó — không có session để AuthGuard xác thực (DC-zalo-T1b §\"Quyết định " +
        "thiết kế\" mục 4/5). Xác thực thay thế: token HMAC ký sẵn trong link (ZaloUnlinkTokenService), " +
        "hạn 7 ngày, dùng một lần (CAS unlinked_at IS NULL).",
    },
  ],
  [
    "modules/website-orders/website-orders.controller.ts::receive",
    {
      route: "POST /v1/integrations/website/orders",
      reason:
        "Server website đối tác báo đơn đã thanh toán — máy gọi máy, không có phiên người dùng để " +
        "AuthGuard xác thực (.ai/DR-website-paid-orders.md §4). Xác thực thay thế: WebsiteOrderSignatureGuard " +
        "cấp class — HMAC-SHA256 trên raw body + timestamp lệch ≤ 300 s, so timing-safe; chưa đặt " +
        "WEBSITE_WEBHOOK_SECRET thì trả 503, không nhận gì.",
    },
  ],
  [
    "modules/website-orders/website-orders.controller.ts::withdraw",
    {
      route: "POST /v1/integrations/website/orders/:maDonHang/withdraw",
      reason:
        "Server website đối tác rút ghi danh của đơn 0đ khi xoá đơn — máy gọi máy, không có phiên người " +
        "dùng (.ai/GUI-WEBSITE-dau-noi-don-da-thanh-toan.md §7). Xác thực thay thế: cùng WebsiteOrderSignatureGuard " +
        "cấp class với route nhận đơn (HMAC-SHA256 trên raw body + timestamp ≤ 300 s, timing-safe; chưa đặt " +
        "secret thì 503).",
    },
  ],
  [
    "modules/zoom-webhook/zoom-webhook.controller.ts::receive",
    {
      route: "POST /v1/zoom/webhook",
      reason:
        "Máy chủ Zoom đẩy sự kiện (meeting.started/ended, participant, recording.completed) và kiểm " +
        "endpoint.url_validation — máy gọi máy, không có phiên người dùng để AuthGuard xác thực " +
        "(.ai/DC-zoom-buoc-1.md QĐ2). Xác thực thay thế: ZoomWebhookSignatureGuard cấp class — HMAC-SHA256 " +
        "trên raw body `v0:{ts}:{body}` + timestamp lệch ≤ 300 s, so timing-safe, kiểm trước mọi xử lý; " +
        "chưa đặt ZOOM_WEBHOOK_SECRET_TOKEN thì trả 503, không ghi gì.",
    },
  ],
  [
    "modules/stt/stt-jobs.controller.ts::claim",
    {
      route: "POST /v1/stt/jobs/claim",
      reason:
        "Dịch vụ chuyển chữ apps/stt (container riêng, chạy PhoWhisper) nhận việc và báo kết quả — máy gọi máy, không " +
        "có phiên người dùng để AuthGuard xác thực (.ai/DC-zoom-buoc-1.md T9). Xác thực thay thế: SttServiceTokenGuard " +
        "cấp class — `Authorization: Bearer STT_SERVICE_TOKEN` so timing-safe, kiểm trước mọi xử lý; chưa đặt " +
        "STT_SERVICE_TOKEN thì trả 503, không ghi gì. Chỉ trả id việc, khoá R2 và mã giành việc; không có chữ chuyển được.",
    },
  ],
  [
    "modules/stt/stt-jobs.controller.ts::heartbeat",
    {
      route: "POST /v1/stt/jobs/:id/heartbeat",
      reason:
        "Dịch vụ chuyển chữ apps/stt (container riêng, chạy PhoWhisper) nhận việc và báo kết quả — máy gọi máy, không " +
        "có phiên người dùng để AuthGuard xác thực (.ai/DC-zoom-buoc-1.md T9). Xác thực thay thế: SttServiceTokenGuard " +
        "cấp class — `Authorization: Bearer STT_SERVICE_TOKEN` so timing-safe, kiểm trước mọi xử lý; chưa đặt " +
        "STT_SERVICE_TOKEN thì trả 503, không ghi gì. Thêm `lease_token` của lần giành việc trong thân; việc đã đổi tay ⇒ 409.",
    },
  ],
  [
    "modules/stt/stt-jobs.controller.ts::complete",
    {
      route: "POST /v1/stt/jobs/:id/complete",
      reason:
        "Dịch vụ chuyển chữ apps/stt (container riêng, chạy PhoWhisper) nhận việc và báo kết quả — máy gọi máy, không " +
        "có phiên người dùng để AuthGuard xác thực (.ai/DC-zoom-buoc-1.md T9). Xác thực thay thế: SttServiceTokenGuard " +
        "cấp class — `Authorization: Bearer STT_SERVICE_TOKEN` so timing-safe, kiểm trước mọi xử lý; chưa đặt " +
        "STT_SERVICE_TOKEN thì trả 503, không ghi gì. Thêm `lease_token`; khoá VTT phải đúng thư mục ghi của việc và có thật trên R2.",
    },
  ],
  [
    "modules/stt/stt-jobs.controller.ts::fail",
    {
      route: "POST /v1/stt/jobs/:id/fail",
      reason:
        "Dịch vụ chuyển chữ apps/stt (container riêng, chạy PhoWhisper) nhận việc và báo kết quả — máy gọi máy, không " +
        "có phiên người dùng để AuthGuard xác thực (.ai/DC-zoom-buoc-1.md T9). Xác thực thay thế: SttServiceTokenGuard " +
        "cấp class — `Authorization: Bearer STT_SERVICE_TOKEN` so timing-safe, kiểm trước mọi xử lý; chưa đặt " +
        "STT_SERVICE_TOKEN thì trả 503, không ghi gì. Thêm `lease_token`; thân chỉ nhận mã lỗi ngắn, không nhận chữ tự do.",
    },
  ],
  [
    "modules/stt/stt-jobs.controller.ts::chapters",
    {
      route: "POST /v1/stt/jobs/:id/chapters",
      reason:
        "Dịch vụ chuyển chữ apps/stt nộp chương AI gợi ý cho video — máy gọi máy, không có phiên người dùng để AuthGuard " +
        "xác thực (.ai/DC-thu-vien-pr7-video.md H10). Xác thực thay thế: SttServiceTokenGuard cấp class — `Authorization: " +
        "Bearer STT_SERVICE_TOKEN` so timing-safe, kiểm trước mọi xử lý; chưa đặt STT_SERVICE_TOKEN thì trả 503, không ghi " +
        "gì. Thêm `lease_token`; chỉ nhận việc của video (việc buổi học ⇒ 422); chương vào ở trạng thái chưa duyệt, tiêu " +
        "đề qua Zod (không ký tự điều khiển) và không bao giờ vào log.",
    },
  ],
  [
    "modules/chung-nhan/chung-nhan.controller.ts::lookup",
    {
      route: "GET /v1/chung-nhan/:ma",
      reason:
        "Người nhận chứng nhận, nhà tuyển dụng hoặc người xem link chia sẻ tra cứu bằng mã in trên " +
        "chứng nhận, không có tài khoản (.ai/DR-chung-nhan.md §F). Xác thực thay thế: mã ngẫu nhiên " +
        "60 bit. Chỉ trả trường hiển thị trên chứng nhận; mã sai dạng và mã không có cùng một 404; " +
        "chứng nhận đã thu hồi không trả tên.",
    },
  ],
  [
    "modules/chung-nhan/chung-nhan.controller.ts::pdf",
    {
      route: "GET /v1/chung-nhan/:ma/pdf",
      reason:
        "Tải lại đúng file PDF đã gửi qua email từ trang tra cứu công khai (.ai/DR-chung-nhan.md §F2). " +
        "Xác thực thay thế: mã ngẫu nhiên 60 bit; chứng nhận thu hồi hoặc mã không có trả cùng một 404.",
    },
  ],
]);
