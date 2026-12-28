/**
 * Kiểm nút tắt có dòng lý do (`.ai/DESIGN-TOKENS.md` §5 mục Disabled): `aria-disabled="true"` thay `disabled` để nút
 * còn nhận focus, `aria-describedby` trỏ tới đúng câu lý do đang hiện trên màn.
 */
import assert from "node:assert/strict";

export function tatCoLyDo(nut: HTMLElement, cau: string): void {
  assert.equal(nut.getAttribute("aria-disabled"), "true", "nút tắt có lý do phải dùng aria-disabled");
  assert.equal(nut.hasAttribute("disabled"), false, "nút tắt có lý do vẫn phải nhận focus (không dùng disabled)");
  const id = nut.getAttribute("aria-describedby");
  assert.ok(id !== null && id !== "", "nút tắt phải nối aria-describedby tới câu lý do");
  const dong = nut.ownerDocument.getElementById(id);
  assert.ok(dong !== null, `không có phần tử #${id} cho aria-describedby`);
  assert.equal(dong.textContent, cau);
}

export function dangBat(nut: HTMLElement): void {
  assert.equal(nut.hasAttribute("aria-disabled"), false, "nút đang bật không còn aria-disabled");
  assert.equal(nut.hasAttribute("disabled"), false, "nút đang bật không còn disabled");
}
