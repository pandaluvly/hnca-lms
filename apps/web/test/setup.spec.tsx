/**
 * Canh chính HAI LỜI HỨA của `test/setup.ts` — thứ mà mọi spec khác ngầm dựa vào
 * mà không khai ra: "DOM được dọn giữa các test" và "`fetch` được trả về nguyên
 * trạng giữa các test".
 *
 * VÌ SAO PHẢI CÓ FILE NÀY: hai lời hứa đó là hạ tầng, nên khi chúng hỏng thì thứ
 * ĐỎ lại là một spec khác chẳng liên quan, với thông điệp chẳng liên quan
 * ("found multiple elements", hoặc một stub `fetch` lạ trả dữ liệu của bài test
 * trước). Người sửa sẽ đi tìm ở sai chỗ. Canh tại gốc thì thông điệp chỉ thẳng
 * vào `test/setup.ts`.
 *
 * Đã đo (2026-09-08): gỡ `globalThis.afterEach` ⇒ cặp 2/2 đỏ; gỡ `afterEach`
 * khôi phục `fetch` ⇒ cặp 4/4 đỏ. TRƯỚC KHI CÓ FILE NÀY, mutation thứ hai không
 * làm test nào đỏ cả — tức lời hứa đó chưa từng được canh.
 *
 * Các test đi theo CẶP và phụ thuộc THỨ TỰ khai báo (`node:test` chạy tuần tự
 * trong một file): test trước bày bừa, test sau kiểm đã được dọn chưa. Đừng chèn
 * test khác vào giữa một cặp.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { render, screen } from "@testing-library/react";

const DAU_NHAN = "dau-nhan-cua-setup-spec";

/**
 * `fetch` nguyên bản, chụp lại lúc NẠP MODULE — trước khi bất kỳ test nào chạy,
 * nên đây chắc chắn là bản `test/setup.ts` sẽ khôi phục về.
 *
 * Phải so ĐÚNG THAM CHIẾU này, không chỉ "dấu đã biến mất": review độc lập chỉ
 * đúng rằng một `afterEach` khôi phục về *một hàm bất kỳ nào khác* (không mang
 * dấu) vẫn qua được phép kiểm theo dấu — mà như thế thì `fetch` thật vẫn mất,
 * và test sau vẫn gọi phải hàm lạ.
 */
const FETCH_GOC = globalThis.fetch;

test("[cặp 1/2] render một cây React rồi bỏ đó, KHÔNG dọn tay", () => {
  render(<div data-testid={DAU_NHAN}>x</div>);
  assert.equal(screen.queryAllByTestId(DAU_NHAN).length, 1, "chuẩn bị: phải render được");
});

test("[cặp 2/2] cây React của test trước phải BIẾN MẤT — auto-cleanup", () => {
  assert.equal(
    screen.queryAllByTestId(DAU_NHAN).length,
    0,
    "DOM của test trước còn sót — `globalThis.afterEach` trong test/setup.ts đã mất",
  );
});

test("[cặp 3/4] thay globalThis.fetch bằng một bản CÓ DẤU", () => {
  const stub = (async () => new Response(null, { status: 418 })) as unknown as typeof fetch &
    Record<string, unknown>;
  stub[DAU_NHAN] = true;
  globalThis.fetch = stub;
  assert.ok(
    (globalThis.fetch as unknown as Record<string, unknown>)[DAU_NHAN],
    "chuẩn bị: phải gắn được dấu",
  );
});

test("[cặp 4/4] fetch phải được TRẢ VỀ ĐÚNG BẢN GỐC — không chỉ là 'khác stub cũ'", () => {
  assert.equal(
    (globalThis.fetch as unknown as Record<string, unknown>)[DAU_NHAN],
    undefined,
    "stub `fetch` của test trước còn sót — `afterEach` khôi phục fetch trong test/setup.ts đã mất",
  );
  // Khẳng định mạnh hơn, và là phần có sức phân biệt thật: phải đúng CHÍNH hàm
  // ban đầu, không phải một hàm nào đó tình cờ không mang dấu.
  assert.equal(
    globalThis.fetch,
    FETCH_GOC,
    "`fetch` không còn là bản gốc — khôi phục sai đối tượng thì test sau vẫn gọi phải hàm lạ",
  );
});
