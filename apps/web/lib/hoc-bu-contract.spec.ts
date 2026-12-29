import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { z } from "zod";
import { hocBuGoiYSchema, hocBuNoSchema, hocBuUngVienSchema, learnerHubCountsSchema, myHocBuSchema } from "./schemas.js";

/** Phẳng hoá shape Zod thành `đường.dẫn → kiểu`; mảng viết `tên[]`, đối tượng nullable cũng được khai chính nó. */
function describeShape(schema: z.ZodTypeAny, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  for (const [key, child] of Object.entries((schema as z.ZodObject<z.ZodRawShape>).shape)) {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    let inner: z.ZodTypeAny = child as z.ZodTypeAny;
    let suffix = "";
    for (;;) {
      if (inner instanceof z.ZodNullable) suffix += "|null";
      else if (inner instanceof z.ZodOptional) suffix += "|undefined";
      else break;
      inner = inner.unwrap() as z.ZodTypeAny;
    }
    if (inner instanceof z.ZodObject) {
      if (suffix !== "") out[path] = `object${suffix}`;
      describeShape(inner, path, out);
    } else if (inner instanceof z.ZodArray) {
      const element = inner.element as z.ZodTypeAny;
      assert.ok(element instanceof z.ZodObject, `${path}: chỉ hỗ trợ mảng đối tượng`);
      describeShape(element, `${path}[]`, out);
    } else if (inner instanceof z.ZodString) out[path] = `string${suffix}`;
    else if (inner instanceof z.ZodNumber) out[path] = `number${suffix}`;
    else if (inner instanceof z.ZodBoolean) out[path] = `boolean${suffix}`;
    else if (inner instanceof z.ZodEnum) out[path] = `enum(${inner.options.join(",")})${suffix}`;
    else throw new Error(`${path}: kiểu Zod chưa hỗ trợ: ${inner.def.type}`);
  }
  return out;
}

const specPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "docs/spec/SPEC-web.md");

function specShape(marker: string): Record<string, string> {
  const spec = readFileSync(specPath, "utf8");
  const start = spec.indexOf(marker);
  assert.ok(start >= 0, `thiếu bảng shape "${marker}" trong SPEC-web.md`);
  const rows: Record<string, string> = {};
  let inTable = false;
  for (const line of spec.slice(start).split("\n").slice(1)) {
    const match = /^\| `([^`]+)` \| `([^`]+)` \|$/.exec(line);
    if (match) {
      inTable = true;
      rows[match[1]!] = match[2]!.replaceAll("\\|", "|").replaceAll(" ", "");
    } else if (inTable) break;
  }
  assert.ok(Object.keys(rows).length > 0, `bảng "${marker}" rỗng`);
  return rows;
}

const CASES: Array<[string, z.ZodTypeAny]> = [
  ["**R-47 `GET /v1/me/cohorts/:id/hoc-bu`", myHocBuSchema],
  ["**R-48 `GET /v1/cohorts/:id/hoc-bu`", hocBuNoSchema],
  ["**R-49 `GET /v1/cohorts/:id/hoc-bu/buoi-bu", hocBuUngVienSchema],
  ["**R-50 `GET /v1/cohorts/:id/hoc-bu/goi-y`", hocBuGoiYSchema],
  ["**R-52 `GET /v1/admin/learner-hub-counts`", learnerHubCountsSchema],
];

for (const [marker, schema] of CASES) {
  test(`${marker.slice(2, 6)}: shape trong SPEC-web.md và Zod phía web khớp nhau`, () => {
    assert.deepEqual(specShape(marker), describeShape(schema));
  });
}
