import assert from "node:assert/strict";
import test from "node:test";
import { duocHoiBeThong } from "./be-thong.js";
import type { MeProfile } from "./schemas";

const me = (over: Partial<MeProfile>): MeProfile => ({ id: 1, email: "a@b.c", ho_ten: "A", avatar_url: null, sdt: null, roles: ["student"], ...over });

test("cờ false ⇒ không được hỏi; true, vắng cờ hoặc chưa có me ⇒ được hỏi", () => {
  assert.equal(duocHoiBeThong(me({ duoc_hoi_be_thong: false })), false);
  assert.equal(duocHoiBeThong(me({ duoc_hoi_be_thong: true })), true);
  assert.equal(duocHoiBeThong(me({})), true);
  assert.equal(duocHoiBeThong(null), true);
});
