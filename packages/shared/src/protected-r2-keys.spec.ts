import assert from "node:assert/strict";
import test from "node:test";
import { assertNoProtectedR2Keys, isProtectedR2Key, ProtectedR2KeyError } from "./protected-r2-keys";

test("khoá zoom-recordings/ là được bảo vệ, kể cả có dấu / đầu; khoá khác thì không", () => {
  assert.equal(isProtectedR2Key("zoom-recordings/1/2/abc/f.mp4"), true);
  assert.equal(isProtectedR2Key("/zoom-recordings/x"), true);
  for (const key of ["tro-ly/1/a.png", "zoom-recordings-old/x", "x/zoom-recordings/y", "", "ZOOM-RECORDINGS/x"]) assert.equal(isProtectedR2Key(key), false, key);
});

test("assertNoProtectedR2Keys ném khi BẤT KỲ khoá nào được bảo vệ, im lặng khi lô sạch hoặc rỗng", () => {
  assert.throws(() => assertNoProtectedR2Keys(["a/b", "zoom-recordings/x"]), ProtectedR2KeyError);
  assert.doesNotThrow(() => assertNoProtectedR2Keys(["a/b", "c/d"]));
  assert.doesNotThrow(() => assertNoProtectedR2Keys([]));
});
