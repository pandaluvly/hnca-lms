/**
 * Đích của link ngắn `/buoi/<mã buổi>`: `timDichBuoi` hỏi API chi tiết buổi rồi dựng đường dẫn trong lớp.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "./api.js";
import { maBuoiHopLe, timDichBuoi } from "./buoi-chuyen-huong.js";

const coLop = (id: number) => async () => ({ cohort: { id, code: "K1", title: "K1" } });
const loi = (kind: ApiError["kind"], status: number) => async (): Promise<never> => {
  throw new ApiError(status, kind, "x");
};

test("mã buổi: chỉ số nguyên dương tối đa 15 chữ số", () => {
  for (const ok of ["1", "42", "999999999999999"]) assert.equal(maBuoiHopLe(ok), true, ok);
  for (const bad of ["", "0", "-1", "07", "4a", "1e3", "../x", "1000000000000000", " 42"]) assert.equal(maBuoiHopLe(bad), false, bad);
});

test("có lớp ⇒ /lop-cua-toi/<lớp>/buoi/<mã>", async () => {
  assert.deepEqual(await timDichBuoi("42", coLop(12)), { kind: "chuyen-toi", href: "/lop-cua-toi/12/buoi/42" });
});

test("mã sai dạng ⇒ không thấy, không gọi API", async () => {
  let called = 0;
  const result = await timDichBuoi("../x", async () => {
    called += 1;
    return { cohort: { id: 1, code: "K", title: "K" } };
  });
  assert.deepEqual(result, { kind: "khong-thay" });
  assert.equal(called, 0);
});

test("404 và 403 ⇒ không thấy; 401, 5xx và mất mạng ném tiếp", async () => {
  assert.deepEqual(await timDichBuoi("42", loi("not_found", 404)), { kind: "khong-thay" });
  assert.deepEqual(await timDichBuoi("42", loi("forbidden", 403)), { kind: "khong-thay" });
  await assert.rejects(timDichBuoi("42", loi("unauthorized", 401)), (e: unknown) => e instanceof ApiError && e.kind === "unauthorized");
  await assert.rejects(timDichBuoi("42", loi("server", 500)), (e: unknown) => e instanceof ApiError && e.kind === "server");
  await assert.rejects(timDichBuoi("42", loi("network", 0)), (e: unknown) => e instanceof ApiError && e.kind === "network");
});
