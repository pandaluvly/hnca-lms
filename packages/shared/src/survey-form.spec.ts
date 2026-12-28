import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { SURVEY_FORM_BY_COURSE_SLUG, surveyFormForCourseSlug } from "./survey-form";

test("survey form mapping only exposes Cơ bản", () => {
  assert.equal(surveyFormForCourseSlug("co-ban"), "khao-sat-cuoi-khoa-co-ban");
  assert.equal(surveyFormForCourseSlug("nang-cao"), null);
});

test("Zalo copy mapping stays equal to the shared source", () => {
  const root = [process.cwd(), resolve(process.cwd(), ".."), resolve(process.cwd(), "../..")]
    .find((candidate) => existsSync(resolve(candidate, "apps/zalo-bot/src/thank-you.ts")));
  assert.ok(root, "test must run from this repository or a package inside it");
  const source = readFileSync(resolve(root, "apps/zalo-bot/src/thank-you.ts"), "utf8");
  const match = source.match(/export const ZALO_SURVEY_FORM_BY_COURSE_SLUG = (\{[\s\S]*?\}) as const;/);
  assert.ok(match?.[1], "Zalo must retain a parseable mapping copy in thank-you.ts");
  assert.deepEqual(JSON.parse(match[1]), SURVEY_FORM_BY_COURSE_SLUG);
});
