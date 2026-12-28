// Liveness cho 4 cron lease-reclaim (§10.2 9001-9004) — đóng điểm mù mà
// chính `heartbeat.ts` đã tự ghi ra ở docstring (dòng 16-18): heartbeat chỉ
// phản ánh 2 poller, nên **4 cron ngưng tick mà poller vẫn chạy thì Kuma vẫn
// xanh**. Đó đúng là loại "đèn xanh giả" RULES §V9 cấm.
//
// ĐO CÁI GÌ — HAI tín hiệu, sửa 2026-09-09 sau một sự cố thật.
//
// (1) "CÒN TICK HAY KHÔNG" — tín hiệu gốc, giữ nguyên.
// Cron cố ý không có cờ "chết hẳn" như Poller.onLoopError: mỗi tick tự bắt
// lỗi và thử lại nhịp sau (§10.1), và bỏ lỡ một nhịp vì advisory lock đang
// bị instance khác giữ là **bình thường**, không phải sự cố. Tick không xảy
// ra nữa (setInterval bị dequeue / event loop bị bỏ đói / promise treo) là
// thứ không ai khác phát hiện được. Vì vậy `lastTickAt` đóng dấu trong
// `finally` — kể cả tick ném lỗi hay lỡ nhịp vì lock, miễn là nó CÓ chạy.
//
// (2) "LỖI LIÊN TIẾP N NHỊP" — MỚI. Bản trước KHÔNG đo lỗi, với lý do ghi
// nguyên văn ở đây: *"tick lỗi DB nhưng vẫn chạy -> cron còn sống (và
// `checkDb` của heartbeat đã bắt vế DB rồi, không cần bắt lần hai ở đây)"*.
//
// ⚠️ LÝ DO ĐÓ SAI, và đã trả giá thật (2026-09-09): `session_release` hỏng
// **100% số nhịp** suốt nhiều ngày với `permission denied for table
// cohort_sessions` — `hnca_worker_user` thiếu quyền UPDATE. `checkDb` của
// heartbeat chỉ thăm dò kết nối nên nó **thành công bình thường**; cron vẫn
// tick đều nên (1) cũng xanh. Kết quả: Kuma xanh, `/readyz` 200, Coolify
// "Running", trong khi đúng cái job mở link buổi học không chạy được lần
// nào. Giả định "đã có ai khác bắt vế đó rồi" chỉ đúng cho lỗi KẾT NỐI, sai
// cho lỗi PHÂN QUYỀN — và sai cho mọi lỗi mà một câu `SELECT` thăm dò không
// chạm tới.
//
// Nhưng "cứ lỗi là đỏ" sẽ phá đúng thứ đoạn (1) viết ra để tránh: một tick
// lỗi thoáng qua, hay lỡ nhịp vì lock, KHÔNG phải sự cố — báo đỏ ở đó là
// cảnh báo giả, mà cảnh báo giả làm người ta ngừng tin cảnh báo thật. Nên
// ngưỡng là **N nhịp LIÊN TIẾP đều ném lỗi**, với ba lối ra xử lý ba kiểu:
//   - tick CHẠY ĐƯỢC VIỆC (qua cửa lock, repository trả kết quả) -> reset 0;
//   - tick NÉM                                                   -> +1;
//   - tick LỠ NHỊP vì advisory lock                              -> GIỮ NGUYÊN.
//
// Vế thứ ba là chỗ bản đầu làm sai (reviewer bắt cùng ngày): nó reset. Reset ở
// đó nuốt mất cảnh báo thật khi chạy NHIỀU REPLICA — quyền thắng lock luân
// phiên thì một job hỏng vĩnh viễn sẽ không replica nào đạt nổi N nhịp liên
// tiếp, và Kuma xanh mãi. Lỡ nhịp KHÔNG mang thông tin gì về sức khoẻ, nên
// "giữ nguyên" mới đúng: nó không xoá lịch sử lỗi, cũng không tự bịa ra lỗi.
//
// KHÔNG nối tín hiệu này vào `/readyz`, CÓ CHỦ ĐÍCH: `/readyz` đỏ làm Coolify
// restart container, mà restart KHÔNG chữa được lỗi phân quyền — chỉ tạo
// restart loop đúng lúc cần đọc log nhất. Cùng tinh thần Forbidden #18. Tín
// hiệu này đi qua heartbeat -> Kuma -> Telegram: báo cho NGƯỜI, không kích
// hoạt máy tự sửa thứ nó không sửa được.
//
// CỬA SỔ CHỜ — RULES §V9: "cửa sổ chờ phải rộng hơn chu kỳ đẩy, tối thiểu
// gấp đôi". Tiền lệ đã trả giá là monitor "Dia trong VPS < 25GB" đặt bằng
// nhau ⇒ Down/Up liên tục, uptime tụt còn ~47% dù chẳng hỏng gì. Ở đây dùng
// **3×** chu kỳ của CHÍNH job đó (5 phút -> 15 phút, 10 phút -> 30 phút),
// không phải một hằng số chung — 4 cron có chu kỳ khác nhau (constants.ts
// LEASE_RECLAIM_JOBS), lấy một ngưỡng chung sẽ vừa quá chặt cho job 10 phút
// vừa quá lỏng cho job 5 phút.
//
// Đánh đổi CHẤP NHẬN CÓ Ý THỨC: cron chết sẽ mất tới ~3 chu kỳ mới chặn
// heartbeat (tối đa 30 phút với job payment). Chọn báo CHẬM MÀ ĐÚNG thay vì
// báo nhanh mà giả — cảnh báo giả làm người ta ngừng tin cảnh báo thật, và
// lease-reclaim trễ 30 phút không mất dữ liệu (job chỉ nằm chờ trong hàng
// đợi, `05. SPEC-worker-v2.0.md` §10.3).

const STALE_FACTOR = 3;

/**
 * Bao nhiêu nhịp LIÊN TIẾP đều ném lỗi thì coi là hỏng thật.
 *
 * Chọn 3 cho khớp `STALE_FACTOR`: cùng một triết lý "báo chậm mà đúng, không
 * báo nhanh mà giả". Với job 5 phút là ~15 phút mới kêu — đủ để một sự cố
 * thoáng qua (DB restart, mạng chớp) tự khỏi mà không đánh thức ai, và vẫn
 * sớm hơn nhiều so với **không bao giờ kêu**, tức trạng thái trước 2026-09-09.
 */
const FAILURE_STREAK_LIMIT = 3;

export interface CronLivenessSource {
  /** Tên job (`LEASE_RECLAIM_JOBS[].name`) — dùng để log job nào đứng hình. */
  readonly name: string;
  /** Chu kỳ đã cấu hình của job, làm cơ sở tính ngưỡng stale riêng cho job đó. */
  readonly intervalMs: number;
  /** Epoch ms của lần tick GẦN NHẤT (bất kể tick đó thành công hay lỗi). */
  lastTickAt(): number;
  /**
   * Số nhịp LIÊN TIẾP gần nhất đã ném lỗi. Reset về 0 khi một tick CHẠY ĐƯỢC
   * VIỆC; nhịp lỡ vì advisory lock giữ nguyên giá trị (không reset, không cộng).
   */
  consecutiveFailures(): number;
}

export interface CronLivenessResult {
  ok: boolean;
  /** Tên các job đã quá hạn tick, kèm số ms kể từ tick cuối — rỗng khi `ok`. */
  stale: Array<{ name: string; staleMs: number; thresholdMs: number }>;
  /**
   * Job còn tick nhưng nhịp nào cũng ném lỗi — hỏng thật, khác hẳn `stale`
   * (đứng hình). Tách riêng chứ không gộp vào `stale` vì hai thứ này đòi hai
   * cách xử lý khác nhau: `stale` là scheduler chết (restart có thể cứu),
   * `failing` là công việc bị chặn (restart vô ích, phải đọc `err` trong log).
   */
  failing: Array<{ name: string; failures: number; limit: number }>;
}

/**
 * Trả về hàm kiểm liveness của toàn bộ cron đã đăng ký — `ok` chỉ đúng khi
 * KHÔNG job nào đứng hình VÀ không job nào lỗi liên tiếp quá ngưỡng.
 *
 * `now` tiêm được để test không phải chờ thật; mặc định `Date.now`.
 * Danh sách rỗng (chưa đăng ký cron nào) ⇒ `ok: true` — không có cron thì
 * không có gì đứng hình, KHÔNG phải lỗi.
 */
export function createCronLivenessCheck(
  sources: readonly CronLivenessSource[],
  now: () => number = Date.now,
): () => CronLivenessResult {
  return () => {
    const at = now();
    const stale = sources
      .map((source) => {
        const thresholdMs = source.intervalMs * STALE_FACTOR;
        return { name: source.name, staleMs: at - source.lastTickAt(), thresholdMs };
      })
      .filter((entry) => entry.staleMs > entry.thresholdMs);

    const failing = sources
      .map((source) => ({
        name: source.name,
        failures: source.consecutiveFailures(),
        limit: FAILURE_STREAK_LIMIT,
      }))
      .filter((entry) => entry.failures >= entry.limit);

    return { ok: stale.length === 0 && failing.length === 0, stale, failing };
  };
}
