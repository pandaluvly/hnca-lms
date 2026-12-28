import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ingestionEnvSchema } from "./env.js";

const khoRepoDir = ingestionEnvSchema.shape.KHO_REPO_DIR;

describe("KHO_REPO_DIR", () => {
  it("không đặt hoặc để rỗng ⇒ undefined (bỏ bước đồng bộ thư mục)", () => {
    assert.equal(khoRepoDir.parse(undefined), undefined);
    assert.equal(khoRepoDir.parse(""), undefined);
  });

  it("có đặt ⇒ giữ nguyên đường dẫn", () => {
    assert.equal(khoRepoDir.parse("/srv/bai"), "/srv/bai");
  });
});
