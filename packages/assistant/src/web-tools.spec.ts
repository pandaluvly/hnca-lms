import assert from "node:assert/strict";
import { test } from "node:test";
import {
  WEB_TOOL_DESCRIPTIONS,
  WEB_TOOL_NAMES,
  traCuuTaiLieuParameters,
  xemBaiTapParameters,
  xemLichHocParameters,
} from "./web-tools.js";

// Zero Authority (contract §3: "Không tool nào có tham số id người dùng hay cohort") — canh
// TRỰC TIẾP ở tầng schema, độc lập với việc `ai` SDK xử lý tool-call sai tham số ra sao lúc
// runtime. Một mutation thêm `cohort_id`/`user_id` vào bất kỳ schema nào ở đây phải làm nhóm
// test "reject tham số lạ" đỏ.
for (const [ten, schema] of [
  ["xemLichHocParameters", xemLichHocParameters],
  ["xemBaiTapParameters", xemBaiTapParameters],
] as const) {
  test(`${ten}: 0 tham số hợp lệ, {} pass`, () => {
    assert.equal(schema.safeParse({}).success, true);
  });

  test(`${ten}: reject cohort_id/user_id lạ (.strict())`, () => {
    assert.equal(schema.safeParse({ cohort_id: 1 }).success, false);
    assert.equal(schema.safeParse({ user_id: 1 }).success, false);
  });
}

test("traCuuTaiLieuParameters: cau_hoi hợp lệ (2..500 ký tự) pass", () => {
  assert.equal(traCuuTaiLieuParameters.safeParse({ cau_hoi: "ab" }).success, true);
  assert.equal(traCuuTaiLieuParameters.safeParse({ cau_hoi: "a".repeat(500) }).success, true);
});

test("traCuuTaiLieuParameters: reject cau_hoi quá ngắn/quá dài", () => {
  assert.equal(traCuuTaiLieuParameters.safeParse({ cau_hoi: "a" }).success, false);
  assert.equal(traCuuTaiLieuParameters.safeParse({ cau_hoi: "a".repeat(501) }).success, false);
});

test("traCuuTaiLieuParameters: reject tham số cohort_id lạ (.strict()) — Zero Authority", () => {
  assert.equal(
    traCuuTaiLieuParameters.safeParse({ cau_hoi: "câu hỏi hợp lệ", cohort_id: 1 }).success,
    false,
  );
});

test("WEB_TOOL_DESCRIPTIONS có ĐỦ và CHỈ 4 tool đã khai ở WEB_TOOL_NAMES", () => {
  const tenTool = Object.values(WEB_TOOL_NAMES);
  assert.deepEqual(Object.keys(WEB_TOOL_DESCRIPTIONS).sort(), [...tenTool].sort());
  for (const mo of Object.values(WEB_TOOL_DESCRIPTIONS)) {
    assert.ok(mo.length > 0);
  }
});
