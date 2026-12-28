import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { contentHashHex, hashMultisetEqual } from "./content-hash.js";

describe("contentHashHex", () => {
  it("cùng nội dung -> cùng hash (idempotent)", () => {
    const a = contentHashHex("Nội dung bài học 1");
    const b = contentHashHex("Nội dung bài học 1");
    assert.equal(a, b);
  });

  it("nội dung khác nhau -> hash khác nhau", () => {
    const a = contentHashHex("Nội dung A");
    const b = contentHashHex("Nội dung B");
    assert.notEqual(a, b);
  });

  it("trả về chuỗi hex 64 ký tự (SHA-256)", () => {
    const hash = contentHashHex("test");
    assert.equal(hash.length, 64);
    assert.match(hash, /^[0-9a-f]{64}$/);
  });
});

describe("hashMultisetEqual", () => {
  it("cùng multiset (kể cả thứ tự khác) -> true", () => {
    assert.equal(hashMultisetEqual(["A", "B", "C"], ["C", "A", "B"]), true);
  });

  it("khác length -> false", () => {
    assert.equal(hashMultisetEqual(["A", "B"], ["A", "B", "B"]), false);
  });

  it("BUG đã fix: cùng Set + cùng length nhưng khác multiset (số lần trùng khác nhau) -> false", () => {
    // [A,B,B] vs [A,A,B]: cùng size (3), cùng Set {A,B}, nhưng KHÔNG phải
    // cùng nội dung — so sánh kiểu Set cũ (đã bị panda-review bắt) sẽ trả
    // sai `true` ở case này.
    assert.equal(hashMultisetEqual(["A", "B", "B"], ["A", "A", "B"]), false);
  });

  it("2 mảng rỗng -> true", () => {
    assert.equal(hashMultisetEqual([], []), true);
  });
});
