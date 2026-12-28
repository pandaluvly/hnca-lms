/**
 * Hạ tầng test cho `apps/web` — NẠP MỘT LẦN, mọi spec sau đó không phải dựng gì.
 *
 * Nạp bằng `node --import` (xem script `test` trong `package.json`) chứ không
 * bằng `import` trong từng spec: `@testing-library/react` kéo theo
 * `react-dom/client`, và thứ đó đọc `document` NGAY LÚC nạp module. Đặt trong
 * spec thì thứ tự hoisting của ESM không bảo đảm nó chạy trước — lúc xanh lúc
 * đỏ tuỳ thứ tự import. `--import` chạy trước toàn bộ đồ thị module của file
 * test nên không có cửa sổ đó.
 *
 * `node:test` chạy MỖI FILE trong một tiến trình riêng ⇒ mỗi spec có DOM sạch
 * của riêng nó. File này lo nốt phần dọn GIỮA CÁC TEST trong cùng một file.
 */

import "global-jsdom/register";
import { afterEach } from "node:test";

/**
 * `@testing-library/react` tự gọi `cleanup()` sau mỗi test, nhưng nó dò bằng
 * `typeof afterEach === "function"` trên GLOBAL — thứ mà Jest/Vitest bơm sẵn
 * còn `node:test` thì KHÔNG (ở đây `afterEach` phải import). Không có dòng dưới
 * thì mỗi spec phải tự nhớ gọi `cleanup()`; quên một chỗ là hai lần render
 * chồng nhau trong cùng `document`, và `getBy*` ném "found multiple elements"
 * ở một test CHẲNG LIÊN QUAN — lỗi khó lần nhất trong loại này.
 *
 * Đã đo (2026-09-08): gỡ dòng này ra ⇒ 3 test đăng xuất đỏ ngay.
 */
(globalThis as unknown as { afterEach: typeof afterEach }).afterEach = afterEach;

/**
 * Trả `globalThis.fetch` về nguyên trạng sau MỖI test.
 *
 * Test nào đụng mạng đều phải thay `fetch`; bắt từng spec tự khôi phục là đặt
 * một cái bẫy: quên một lần thì stub rò sang test sau và test sau hỏng vì lý do
 * hoàn toàn không liên quan tới nó. Dọn tập trung ở đây để spec chỉ việc thay,
 * không phải nhớ dọn.
 */
const pristineFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = pristineFetch;
});

/**
 * Cơ chế dịch chuyển đồng hồ kiểm thử (rail clock-shift).
 *
 * Khi biến môi trường `HNCA_TEST_CLOCK_SHIFT_DAYS` được đặt (vd: 400 ngày),
 * `Date.now()` và `new Date()` (không tham số) trả về thời điểm đã cộng thêm
 * số ngày dịch chuyển. Mọi cách khởi tạo có tham số (`new Date(ts)`, `new Date(str)`),
 * `Date.parse`, `Date.UTC`... đều giữ nguyên của Date gốc.
 *
 * Mục đích: phát hiện các fixture dùng mốc thời gian tuyệt đối ("2026-09-14")
 * bị so sánh với "bây giờ" — các time-bomb sẽ nổ khi đồng hồ dịch tới tương lai.
 *
 * Khi biến môi trường vắng mặt (hoặc rỗng): không có bất kỳ can thiệp nào lên Date.
 *
 * Khi biến môi trường được đặt nhưng KHÔNG phải số hữu hạn ≥ 390: NÉM LỖI ngay,
 * không âm thầm bỏ qua. `--import` chạy lỗi này sẽ làm cả tiến trình `node --test`
 * thoát khác 0 — một rail xanh mà đồng hồ chẳng dịch đi đâu còn tệ hơn không có
 * rail, vì nó báo an toàn giả.
 */
const shiftDaysEnv = process.env.HNCA_TEST_CLOCK_SHIFT_DAYS;
if (shiftDaysEnv) {
  const shiftDays = Number(shiftDaysEnv);
  if (!Number.isFinite(shiftDays) || shiftDays < 390) {
    throw new Error(
      `[test-clock] HNCA_TEST_CLOCK_SHIFT_DAYS="${shiftDaysEnv}" không hợp lệ: ` +
        "phải là một số hữu hạn ≥ 390 ngày (đủ xa để lộ fixture dùng mốc thời gian " +
        "tuyệt đối). Bỏ qua giá trị này và chạy suite không dịch chuyển đồng hồ sẽ " +
        "báo XANH mà chẳng kiểm tra gì — tệ hơn không có rail.",
    );
  }
  const shiftMs = shiftDays * 86_400_000;
  const OriginalDate = globalThis.Date;

  function PatchedDate(this: unknown, ...args: unknown[]) {
    if (!new.target) {
      return new OriginalDate(OriginalDate.now() + shiftMs).toString();
    }
    if (args.length === 0) {
      return new OriginalDate(OriginalDate.now() + shiftMs);
    }
    // @ts-expect-error chuyển tiếp tham số tường minh cho OriginalDate
    return new OriginalDate(...args);
  }

  Object.setPrototypeOf(PatchedDate, OriginalDate);
  PatchedDate.prototype = OriginalDate.prototype;
  PatchedDate.prototype.constructor = PatchedDate;
  PatchedDate.now = () => OriginalDate.now() + shiftMs;
  PatchedDate.parse = OriginalDate.parse;
  PatchedDate.UTC = OriginalDate.UTC;

  globalThis.Date = PatchedDate as unknown as DateConstructor;
  if (typeof window !== "undefined") {
    window.Date = PatchedDate as unknown as DateConstructor;
  }

  // Số ngày in ra là `shiftDays` THẬT (đã qua kiểm ≥ 390 ở trên) — không phải
  // literal cố định, để banner không nói dối khi ai đó nới ngưỡng validate.
  console.log(`[test-clock] Dịch chuyển đồng hồ: +${shiftDays} ngày`);
}

