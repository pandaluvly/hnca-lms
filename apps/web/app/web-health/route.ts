/**
 * `GET /web-health` — endpoint để Uptime Kuma canh (RULES §V9).
 *
 * VÌ SAO KHÔNG PHẢI `/health`: dưới one-origin (`DR-auth-one-origin.md`), tiền
 * tố `/health*` trên `app.hungnghiepcungai.com` được reverse proxy đẩy sang
 * `hnca-api`. Đặt tên `/health` ở đây thì route này KHÔNG BAO GIỜ được gọi tới —
 * và monitor sẽ xanh nhờ câu trả lời của api, tức xanh mà chẳng canh gì cả.
 * Cũng không dùng `/_health`: app router coi thư mục bắt đầu bằng `_` là private
 * folder và không sinh route.
 *
 * ĐO CÁI GÌ — và vì sao KHÔNG chỉ trả "ok":
 * `apps/web` chỉ phục vụ vỏ; mọi lời gọi dữ liệu chạy Ở TRÌNH DUYỆT bằng đường
 * dẫn TƯƠNG ĐỐI (`lib/api.ts`). Nên server này không có dependency backend nào
 * để "chạm vào" theo kiểu `/health/db`. Thứ THẬT SỰ hỏng được, và hỏng âm thầm,
 * là **routing one-origin tách sai**: nếu `hnca-api` nuốt luôn `PathPrefix(/)`
 * thì học viên mở web ra nhận JSON của api; nếu `hnca-web` nuốt `/v1` thì
 * `lib/api.ts` nhận HTML và ném `ApiError("shape")` — cả hai đều là màn hình
 * hỏng, và cả hai đều làm một monitor "ping trang chủ thấy 200" XANH Y NGUYÊN.
 *
 * Nên body mang **dấu nhận dạng ứng dụng**, để Kuma so keyword `"hnca-web"`:
 * đúng app trả lời thì xanh, api trả lời thay thì keyword lệch ⇒ đỏ. Monitor
 * này phải đi CẶP với một monitor trỏ `https://app.hungnghiepcungai.com/v1/...`
 * so keyword của phía api — một mình nó chỉ canh được nửa đường tách.
 *
 * `dynamic = "force-dynamic"`: prerender thành file tĩnh thì endpoint trả 200 kể
 * cả khi tiến trình Node đã treo — đúng loại đèn xanh giả §V9 cấm. Nó cũng là
 * điều kiện để `commit` bên dưới đọc được giá trị LÚC CHẠY thay vì bị đóng
 * băng vào HTML lúc build.
 *
 * `commit`: thêm 2026-09-09. Trước đó body chỉ có `app`/`status`, nên không có
 * cách nào biết bản nào đang chạy ngoài việc mở Coolify UI dò Deployments —
 * đúng khoảng trống đã cắn hôm đó khi cần xác nhận một lần deploy. `"unknown"`
 * nghĩa là `SOURCE_COMMIT` không tới được image (xem `apps/web/Dockerfile`).
 *
 * ⚠️ Thêm trường thì KHÔNG được đổi/xoá `"hnca-web"`: monitor Kuma so đúng
 * keyword đó (`KNOWN_ISSUES.md`), đổi là monitor đỏ oan.
 */
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(
    { app: "hnca-web", status: "ok", commit: process.env.SOURCE_COMMIT ?? "unknown" },
    { headers: { "Cache-Control": "no-store" } },
  );
}
