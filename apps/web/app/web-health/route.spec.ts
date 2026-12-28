// Canh phần THÂN của `/web-health` — cụ thể là dấu nhận dạng app và dấu vết
// bản build. Hai thứ này hỏng theo hai kiểu khác nhau và cả hai đều âm thầm:
//   - mất `"hnca-web"` ⇒ monitor Kuma so keyword sẽ đỏ oan (KNOWN_ISSUES.md);
//   - mất `commit`     ⇒ quay lại tình trạng 2026-09-09, không có cách nào biết
//     bản nào đang chạy ngoài việc mở Coolify UI dò Deployments.

import assert from "node:assert/strict";
import { test } from "node:test";

async function goi(): Promise<Record<string, unknown>> {
  // Import LẠI mỗi lần: route đọc `process.env` lúc gọi, nhưng import động cho
  // phép test đổi env trước khi module chạy mà không phụ thuộc thứ tự test.
  const { GET } = await import("./route.js");
  return (await GET().json()) as Record<string, unknown>;
}

test("giữ nguyên dấu nhận dạng `hnca-web` — đổi là monitor Kuma đỏ oan", async () => {
  const body = await goi();
  assert.equal(body.app, "hnca-web");
  assert.equal(body.status, "ok");
});

test("trả `commit` từ SOURCE_COMMIT của image", async () => {
  const truoc = process.env.SOURCE_COMMIT;
  process.env.SOURCE_COMMIT = "dbd022e";
  try {
    assert.equal((await goi()).commit, "dbd022e");
  } finally {
    if (truoc === undefined) delete process.env.SOURCE_COMMIT;
    else process.env.SOURCE_COMMIT = truoc;
  }
});

test('vắng SOURCE_COMMIT ⇒ "unknown", KHÔNG phải undefined hay rỗng', async () => {
  // `unknown` hiện ra ở endpoint chính là tín hiệu "đường truyền commit đang
  // đứt". Trả `undefined` thì JSON nuốt luôn khoá — im lặng, không ai thấy.
  const truoc = process.env.SOURCE_COMMIT;
  delete process.env.SOURCE_COMMIT;
  try {
    const body = await goi();
    assert.equal(body.commit, "unknown");
    assert.ok("commit" in body, "khoá `commit` phải LUÔN có mặt, kể cả khi không biết giá trị");
  } finally {
    if (truoc !== undefined) process.env.SOURCE_COMMIT = truoc;
  }
});
