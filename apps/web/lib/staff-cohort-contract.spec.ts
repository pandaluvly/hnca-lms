import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { z } from "zod";
import { staffCohortSchema } from "./schemas.js";

function describeZodShape(schema: z.ZodTypeAny): string {
  if (schema instanceof z.ZodOptional) return `${describeZodShape(schema.unwrap() as z.ZodTypeAny)}|undefined`;
  if (schema instanceof z.ZodNullable) return `${describeZodShape(schema.unwrap() as z.ZodTypeAny)}|null`;
  if (schema instanceof z.ZodString) return "string";
  if (schema instanceof z.ZodNumber) return "number";
  if (schema instanceof z.ZodBoolean) return "boolean";
  if (schema instanceof z.ZodEnum) return `enum(${schema.options.join(",")})`;
  throw new Error(`Unsupported R-16 schema field: ${schema.def.type}`);
}

test("R-16 Markdown shape và Zod staff cohort khớp nhau", () => {
  const specPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "docs/spec/SPEC-web.md");
  const spec = readFileSync(specPath, "utf8");
  const start = spec.indexOf("**R-16 `GET /v1/staff/cohorts` — shape mỗi lớp**");
  const end = spec.indexOf("**R-39 `GET /v1/staff/cohorts/:id/sessions`**", start);
  assert.ok(start >= 0 && end > start, "thiếu bảng shape R-16 trong SPEC-web.md");

  const markdownShape = Object.fromEntries(
    Array.from(spec.slice(start, end).matchAll(/^\| `([^`]+)` \| `([^`]+)` \|$/gm), (match) => {
      const field = match[1];
      const shape = match[2];
      if (field === undefined || shape === undefined) throw new Error("Bảng R-16 sai định dạng");
      return [field, shape.replaceAll("\\|", "|").replaceAll(" ", "")] as const;
    }),
  );
  const zodShape = Object.fromEntries(
    Object.entries(staffCohortSchema.shape).map(([field, schema]) => [field, describeZodShape(schema)]),
  );

  assert.deepEqual(markdownShape, zodShape);
});
