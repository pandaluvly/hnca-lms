import assert from "node:assert/strict";
import test from "node:test";
import { COURSE_LANDING_URL_BY_SLUG, courseLandingUrl } from "./course-landing";

test("khóa Cơ bản trỏ về landing coban", () => {
  assert.equal(courseLandingUrl("co-ban"), "https://coban.hungnghiepcungai.com");
});

test("slug lạ, rỗng, hoặc trùng tên thuộc tính của Object ⇒ null", () => {
  for (const slug of ["nang-cao", "hnca-nang-cao", "", "CO-BAN", "constructor", "toString", "__proto__"]) {
    assert.equal(courseLandingUrl(slug), null, slug);
  }
});

test("bảng chỉ có khóa Cơ bản (Nâng cao chưa có domain sống)", () => {
  assert.deepEqual(Object.keys(COURSE_LANDING_URL_BY_SLUG), ["co-ban"]);
});
