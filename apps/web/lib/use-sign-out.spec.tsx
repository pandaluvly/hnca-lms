/**
 * Khoá DÂY NỐI của `useSignOut` — phần mà `sign-out-flow.spec.ts` KHÔNG chạm.
 *
 * `sign-out-flow.spec.ts` khoá *quyết định* bên trong `signOutFlow()` (hàm
 * thuần): thứ tự `onSuccess`/`onFailure`/`onSettled`. Nhưng review độc lập vòng
 * 3 (2026-09-08) chỉ đúng chỗ còn hở: hook nối các callback đó vào `router`,
 * `setError`, `setPending` — và chính ĐOẠN NỐI ấy chưa có gì canh. Nguyên văn:
 *
 *   > xóa `onFailure: setError`, đổi sai route / đưa `router.replace` vào
 *   > `onSettled`, hoặc bỏ `if (pending) return` vẫn không làm 5 test đỏ.
 *
 * Ba thứ đó là ba test dưới đây. Không kiểm lại thứ tự — đã có file kia.
 *
 * CÁCH DỰNG — hai lựa chọn có chủ đích, không phải tiện tay:
 *
 * 1. `globalThis.fetch` bị thay, KHÔNG mock module `./api`. Nhờ vậy `signOut()`
 *    THẬT chạy, kể cả nhánh "HTTP non-2xx thì ném lỗi" — đúng lỗi vòng 1. Mock
 *    `./api` sẽ thay mất chính đoạn code đang cần canh (xem `api.spec.ts`, cùng
 *    lối stub).
 * 2. `useRouter` được cấp qua `AppRouterContext` THẬT của Next, không mock
 *    `next/navigation`. Hook gọi `useRouter()` thật, ta chỉ thay cái router nó
 *    nhận. Mock cả module sẽ làm test xanh kể cả khi hook đổi sang một API điều
 *    hướng khác hẳn.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { deferredFetch, renderWithRouter } from "../test/kit.js";
import { signOut } from "./api.js";
import { useSignOut } from "./use-sign-out.js";

function Harness() {
  const { signOutNow, pending, error } = useSignOut();
  return (
    <div>
      <button onClick={signOutNow}>Đăng xuất</button>
      <span data-testid="pending">{pending ? "dang-cho" : "ranh"}</span>
      <span data-testid="error">{error ?? ""}</span>
    </div>
  );
}

function renderHarness() {
  const { replaced } = renderWithRouter(<Harness />);
  return { replaced, button: screen.getByText("Đăng xuất") };
}

test("đăng xuất thành công -> điều hướng ĐÚNG tới /dang-nhap", async () => {
  const stub = deferredFetch();
  const { replaced, button } = renderHarness();

  await userEvent.click(button);
  assert.deepEqual(replaced, [], "chưa được điều hướng khi máy chủ chưa trả lời");

  await act(async () => {
    stub.finish(200);
  });

  // Khẳng định đường dẫn CỤ THỂ, không chỉ "có gọi replace": đổi
  // `/dang-nhap` thành đường khác thì dòng này đỏ, còn `replaced.length === 1`
  // thì vẫn xanh.
  assert.deepEqual(replaced, ["/dang-nhap"]);
  assert.equal(screen.getByTestId("pending").textContent, "ranh", "nút phải mở khoá lại");
});

test("đăng xuất THẤT BẠI -> KHÔNG điều hướng (điều hướng nằm ở onSuccess, không phải onSettled)", async () => {
  const stub = deferredFetch();
  const { replaced, button } = renderHarness();

  await userEvent.click(button);
  await act(async () => {
    stub.finish(500);
  });

  // Đây là lỗi vòng 1 sống lại nếu ai dời `router.replace` xuống `onSettled`:
  // đá người dùng sang trang đăng nhập trong khi phiên VẪN CÒN.
  assert.deepEqual(
    replaced,
    [],
    "máy chủ trả 500 mà vẫn điều hướng — phiên còn sống, người dùng sẽ bị đá vòng lặp",
  );
  assert.equal(screen.getByTestId("pending").textContent, "ranh", "nút phải mở khoá lại kể cả khi lỗi");
});

/**
 * Thông điệp mà `signOut()` THẬT ném ra với mã trạng thái này — lấy bằng cách
 * gọi chính nó, không chép tay chuỗi kỳ vọng vào test.
 */
async function realSignOutMessage(status: number): Promise<string> {
  const saved = globalThis.fetch;
  globalThis.fetch = (async () => new Response(null, { status })) as typeof fetch;
  try {
    await signOut();
    return "(signOut không ném lỗi — sai giả định của test)";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  } finally {
    globalThis.fetch = saved;
  }
}

/** Bấm đăng xuất, để máy chủ trả `status`, trả về chữ ĐANG HIỆN trên màn hình. */
async function shownErrorFor(status: number): Promise<string> {
  cleanup();
  const stub = deferredFetch();
  const { button } = renderHarness();
  await userEvent.click(button);
  await act(async () => {
    stub.finish(status);
  });
  return screen.getByTestId("error").textContent ?? "";
}

test("đăng xuất THẤT BẠI -> hiện NGUYÊN VĂN lỗi thật, không phải chữ chế sẵn", async () => {

  // `onFailure: setError` là thứ duy nhất nối lỗi ra màn hình. Thay nó bằng
  // no-op thì `error` mãi là `null`: nút 403 bấm không ăn gì, không báo gì.
  //
  // So NGUYÊN VĂN với thông điệp `signOut()` thật ném ra, chứ không `match(/500/)`:
  // review độc lập chỉ đúng rằng một `onFailure` bỏ thông điệp thật rồi chế cứng
  // một chuỗi có chứa "500" vẫn qua được assert lỏng đó.
  const shown500 = await shownErrorFor(500);
  assert.equal(shown500, await realSignOutMessage(500));
  assert.notEqual(shown500, "", "đăng xuất hỏng mà màn hình không hiện lý do nào");

  // Và phải ĐỔI theo lỗi. Một chuỗi chế cứng không thể vừa đúng cho 500 vừa
  // đúng cho 503 — đây là phần bịt nốt kẽ "hardcode chuỗi chứa 500".
  const shown503 = await shownErrorFor(503);
  assert.equal(shown503, await realSignOutMessage(503));
  assert.notEqual(
    shown503,
    shown500,
    `thông điệp phải bám theo lỗi thật, không phải hằng số: cả hai đều là "${shown500}"`,
  );
});

test("bấm lại sau khi lỗi -> lỗi CŨ biến mất, không dính lại màn hình", async () => {
  const stub = deferredFetch();
  const { button } = renderHarness();

  await userEvent.click(button);
  await act(async () => {
    stub.finish(500);
  });
  assert.notEqual(screen.getByTestId("error").textContent, "", "chuẩn bị: phải có lỗi đã");

  await userEvent.click(button);

  // `setError(null)` ở đầu `signOutNow` là thứ DUY NHẤT xoá lỗi cũ. Bỏ nó đi thì
  // người dùng bấm lại vẫn thấy y nguyên thông báo hỏng của lần trước — và nếu
  // lần này THÀNH CÔNG, thông báo hỏng đó vẫn nằm lại trên màn 403.
  assert.equal(screen.getByTestId("pending").textContent, "dang-cho");
  assert.equal(
    screen.getByTestId("error").textContent,
    "",
    "lỗi của lần trước phải được xoá ngay khi thử lại",
  );

  await act(async () => {
    stub.finish(200);
  });
});

test("bấm liên tiếp lúc đang chờ -> CHỈ một request đăng xuất", async () => {
  const stub = deferredFetch();
  const { button } = renderHarness();

  // CỐ Ý dùng `fireEvent` chứ không `userEvent` ở ĐÚNG test này: `userEvent`
  // chèn độ trễ và các bước pointer giữa hai cú bấm, tức nó mô phỏng người bấm
  // *thong thả*. Thứ đang kiểm lại là bấm DỒN — hai cú vào cùng một nhịp, trước
  // khi máy chủ kịp trả lời. `fireEvent` bắn thẳng sự kiện nên tái hiện đúng ca
  // đó. Các test khác trong file vẫn dùng `userEvent` vì chúng kiểm hành vi
  // người dùng bình thường.
  fireEvent.click(button);
  assert.equal(screen.getByTestId("pending").textContent, "dang-cho");

  fireEvent.click(button);
  fireEvent.click(button);

  // Đếm REQUEST THẬT, không đếm số lần `signOutNow` chạy: chốt `if (pending)
  // return` tồn tại là để không có hai request đăng xuất song song.
  assert.deepEqual(stub.calls, ["/api/auth/sign-out"]);

  await act(async () => {
    stub.finish(200);
  });
});
