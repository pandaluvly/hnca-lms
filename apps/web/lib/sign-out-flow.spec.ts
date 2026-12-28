/**
 * Khoá THỨ TỰ của luồng đăng xuất — thứ mà ba test `signOut()` ở
 * `api.spec.ts` KHÔNG chạm tới.
 *
 * Review độc lập vòng 2 (2026-09-08) chỉ ra: mutation "bỏ `.catch`" hoặc "dời
 * điều hướng vào `finally`" vẫn làm bộ test cũ xanh — nghĩa là hai bất biến
 * quan trọng nhất đang không được canh:
 *   1. `onSuccess` (điều hướng) CHỈ chạy khi đăng xuất thành công thật;
 *   2. `onSettled` (mở khoá nút) LUÔN chạy — nếu không, nút kẹt vĩnh viễn và
 *      màn 403 mất lối thoát duy nhất.
 * Đó là lý do `signOutFlow` được tách khỏi hook: kiểm được mà không cần DOM.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { signOutFlow } from "./use-sign-out.js";

/** Ghi lại thứ tự các callback được gọi — thứ tự mới là thứ đang kiểm. */
function recorder() {
  const calls: string[] = [];
  return {
    calls,
    onSuccess: () => void calls.push("success"),
    onFailure: (m: string) => void calls.push(`failure:${m}`),
    onSettled: () => void calls.push("settled"),
  };
}

test("thành công -> onSuccess chạy, onFailure KHÔNG chạy, onSettled vẫn chạy", async () => {
  const r = recorder();
  await signOutFlow({ signOut: async () => {}, ...r });
  assert.deepEqual(r.calls, ["success", "settled"]);
});

test("thất bại -> onFailure kèm thông điệp, onSuccess TUYỆT ĐỐI không chạy", async () => {
  const r = recorder();
  await signOutFlow({
    signOut: async () => {
      throw new Error("máy chủ trả 500");
    },
    ...r,
  });
  // Khẳng định mạnh nhất của file này: dời `onSuccess` ra ngoài `try` hoặc vào
  // `finally` sẽ làm dòng này đỏ. Đó chính là mutation review vòng 2 nêu.
  assert.ok(!r.calls.includes("success"), `onSuccess KHÔNG được chạy, thực tế: ${r.calls.join(" -> ")}`);
  assert.deepEqual(r.calls, ["failure:máy chủ trả 500", "settled"]);
});

test("onSettled chạy ở CẢ hai nhánh — nút không bao giờ kẹt", async () => {
  const ok = recorder();
  await signOutFlow({ signOut: async () => {}, ...ok });
  assert.equal(ok.calls.filter((c) => c === "settled").length, 1);

  const fail = recorder();
  await signOutFlow({
    signOut: async () => {
      throw new Error("x");
    },
    ...fail,
  });
  assert.equal(fail.calls.filter((c) => c === "settled").length, 1);
});

test("lỗi không phải Error vẫn ra thông điệp đọc được, không thành 'undefined'", async () => {
  const r = recorder();
  await signOutFlow({
    signOut: async () => {
      throw "chuỗi trần";
    },
    ...r,
  });
  assert.deepEqual(r.calls, ["failure:chuỗi trần", "settled"]);
});

test("signOutFlow KHÔNG ném ra ngoài — chỗ gọi `void` nó nên không có ai bắt", async () => {
  await signOutFlow({
    signOut: async () => {
      throw new Error("nổ");
    },
    onSuccess: () => {},
    onFailure: () => {},
    onSettled: () => {},
  });
});
