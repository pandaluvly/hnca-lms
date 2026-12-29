import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

import { createCourseBodySchema } from "../../modules/curriculum/dto/create-course.dto";
import { createCurriculumVersionBodySchema } from "../../modules/curriculum/dto/create-curriculum-version.dto";
import { createLessonBodySchema } from "../../modules/curriculum/dto/create-lesson.dto";
import { createAssignmentBodySchema } from "../../modules/curriculum/dto/create-assignment.dto";
import { createCohortBodySchema } from "../../modules/cohorts/dto/create-cohort.dto";
import { createCohortSessionsBodySchema } from "../../modules/cohorts/dto/create-cohort-sessions.dto";
import { createEnrollmentBodySchema } from "../../modules/enrollment/dto/create-enrollment.dto";
import { xepHocBuBodySchema } from "../../modules/hoc-bu/hoc-bu.dto";
import { updateMeBodySchema } from "../../modules/me/dto/update-me.dto";

/**
 * CỔNG CANH LỆCH cho `SPEC-web §8c.2` — viết 2026-09-07.
 *
 * Vì sao tồn tại: §8c đóng băng cận hợp lệ của từng field cho 7 lệnh khởi sinh (+ `PATCH /v1/me`
 * của §8d), nhưng nó là **văn xuôi chép tay từ code**. Chính §8c tự khai giới hạn đó: *"ai đổi
 * một cận Zod mà quên sửa §8c thì KHÔNG CÓ GÌ ĐỎ"*. Đây là cái đỏ đó.
 *
 * Ba nguyên tắc, theo đúng thứ tự quan trọng:
 *
 * 1. **Đọc THẲNG file SPEC**, không chép bảng vào code. Chép lại là đẻ bản sao thứ ba rồi lệch
 *    tiếp — chính là bệnh đang chữa.
 * 2. **Văn phạm ĐÓNG và TOÀN PHẦN.** Mọi token trong cột "Máy kiểm" phải được hiểu; token lạ ⇒
 *    ném lỗi. Bản đầu (07/09) chỉ đòi nhận ra MỘT mảnh quen trong ô rồi cho qua — review độc lập
 *    chỉ ra đó là đường xanh giả: văn xuôi nối thêm có thể mang ràng buộc mới mà không ai kiểm.
 * 3. **So HAI CHIỀU.** Không chỉ "SPEC khai gì thì code phải có" mà cả "code có gì thì SPEC phải
 *    khai" — thêm một `.max()` trong code mà quên ghi vào bảng cũng là lệch.
 */

// --------------------------------------------------------------------------
// 1. Đọc bảng §8c.2 từ chính file SPEC
// --------------------------------------------------------------------------

const SPEC_PATH = resolve(__dirname, "../../../../..", "docs/spec/SPEC-web.md");

interface SpecRow {
  command: string;
  field: string;
  /** Cột "Máy kiểm" — cột DUY NHẤT test này đọc. Cột "Ghi chú" là của người, không phải của máy. */
  machine: string;
}

function readSpecRows(): SpecRow[] {
  const md = readFileSync(SPEC_PATH, "utf8");
  const start = md.indexOf("#### 8c.2.");
  const end = md.indexOf("#### 8c.3.");
  if (start === -1 || end === -1) {
    throw new Error(
      "Không tìm thấy mục §8c.2/§8c.3 trong SPEC-web.md — mục bị đổi tên hoặc xoá thì cổng này " +
        "phải ĐỎ, không được lặng lẽ kiểm 0 dòng.",
    );
  }

  const rows: SpecRow[] = [];
  let command = "";
  for (const line of md.slice(start, end).split("\n")) {
    if (!line.startsWith("|") || line.startsWith("|---") || line.includes("Máy kiểm")) continue;
    // `\|` trong ô là dấu gạch ĐƯỢC ESCAPE của markdown (vd `enum \`a\` \| \`b\``), KHÔNG phải
    // vách ngăn cột. Cắt ở đó là nuốt mất nửa sau của ô — đo thật 07/09: nó làm mất đúng phần
    // "mặc định …" của `videoProvider`, và cổng báo lệch giả.
    const cells = line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split(/(?<!\\)\|/)
      .map((c) => c.replace(/\\\|/g, "|").trim());
    // ĐÚNG 4 ô, không hơn không kém. Bản trước `if (cells.length < 3) continue` — dòng thiếu ô
    // bị bỏ qua IM LẶNG (mất luôn một field khỏi phép kiểm), còn dòng THỪA ô vẫn được đọc
    // `cells[2]` như thường, nên một cột chèn thêm sẽ làm cổng đọc nhầm cột mà không ai biết
    // (review độc lập vòng 3).
    if (cells.length !== 4) {
      throw new Error(
        `Dòng bảng §8c.2 phải có ĐÚNG 4 ô (Lệnh | Field | Máy kiểm | Ghi chú), thấy ` +
          `${cells.length}: "${line}"`,
      );
    }
    if (cells[0]) command = cells[0];
    rows.push({ command, field: cells[1], machine: cells[2] });
  }
  return rows;
}

function commandNumber(command: string): string {
  const m = /^\*\*(\d+)\*\*/.exec(command);
  if (!m) throw new Error(`Không đọc được số lệnh từ ô: ${command}`);
  return m[1];
}

/** Ô `body` (lệnh 6) là ràng buộc mức MẢNG, không phải field — trả `null` để caller xử lý riêng. */
function fieldName(cell: string): string | null {
  if (cell === "body") return null;
  const m = /^`([A-Za-z0-9_]+)`$/.exec(cell);
  if (!m) throw new Error(`Ô field không đúng dạng \`tên\`: ${cell}`);
  return m[1];
}

// --------------------------------------------------------------------------
// 2. Văn phạm ĐÓNG của cột "Máy kiểm"
// --------------------------------------------------------------------------

interface Facts {
  boolean: boolean;
  optional: boolean;
  nullable: boolean;
  trim: boolean;
  regex: boolean;
  email: boolean;
  url: boolean;
  datetime: boolean;
  int: boolean;
  /** `.refine(...)` — ràng buộc bằng HÀM, không biểu diễn được bằng cận. Vẫn phải khai ra. */
  refine: boolean;
  /** Cận đã quy về dạng BAO GỒM khi kiểu là số nguyên (xem `normalizeBound`). */
  min?: number;
  max?: number;
  minInclusive?: boolean;
  maxInclusive?: boolean;
  arrayMin?: number;
  arrayMax?: number;
  enumValues?: string[];
  defaultValue?: string;
  multipleOf?: string;
}

function emptyFacts(): Facts {
  return {
    boolean: false, optional: false, nullable: false, trim: false, regex: false,
    email: false, url: false, datetime: false, int: false, refine: false,
  };
}

/**
 * `.gt(0)` trên SỐ NGUYÊN nhận đúng cùng tập giá trị với `.min(1)`, nhưng `_def` ghi `0` và `1`.
 * Quy về dạng bao gồm để so theo NGHĨA, không theo cú pháp (đo thật 07/09: `maxAttempts` và
 * `capacity` đỏ oan vì so số thô). Với số THỰC thì không quy đổi được — không có "số kế tiếp" —
 * nên giữ nguyên cả giá trị lẫn cờ `inclusive`, và bảng phải viết đúng dạng `> 0` / `>= 0`.
 */
function normalizeBound(
  value: number, inclusive: boolean, isInt: boolean, side: "min" | "max",
): { value: number; inclusive: boolean } {
  if (isInt && !inclusive) {
    return { value: side === "min" ? value + 1 : value - 1, inclusive: true };
  }
  return { value, inclusive };
}

/** Đọc cột "Máy kiểm". Mọi token phải hiểu được, token lạ ⇒ NÉM. */
function parseMachineCell(text: string, where: string): Facts {
  const facts = emptyFacts();
  const assigned = new Set<string>();
  /**
   * Cấm GHI ĐÈ: `chuỗi 1..10, <= 99` sẽ lặng lẽ để `<= 99` đè lên `max=10` — hai token mâu
   * thuẫn mà cổng vẫn xanh (review độc lập vòng 2 bắt). Token thứ hai chạm cùng một chiều ⇒ ném.
   */
  const claim = (name: string) => {
    if (assigned.has(name)) {
      throw new Error(`${where}: hai token cùng khai "${name}" — ô mâu thuẫn với chính nó.`);
    }
    assigned.add(name);
  };

  for (const raw of text.split(",")) {
    const token = raw.trim();
    if (token === "") {
      // KHÔNG `continue`: dấu phẩy thừa (`a,,b` hay `a,`) nghĩa là ô viết ẩu, và một parser bỏ
      // qua chỗ ẩu là chỗ dễ giấu ràng buộc nhất (review độc lập vòng 2).
      throw new Error(`${where}: có token RỖNG (dấu phẩy thừa) trong ô Máy kiểm: "${text}"`);
    }

    let m: RegExpExecArray | null;
    if ((m = /^chuỗi (\d+)\.\.(\d+)$/.exec(token))) {
      claim("min"); claim("max");
      facts.min = Number(m[1]); facts.minInclusive = true;
      facts.max = Number(m[2]); facts.maxInclusive = true;
    } else if ((m = /^số nguyên (\d+)\.\.(\d+)$/.exec(token))) {
      claim("int"); claim("min"); claim("max");
      facts.int = true;
      facts.min = Number(m[1]); facts.minInclusive = true;
      facts.max = Number(m[2]); facts.maxInclusive = true;
    } else if (token === "số nguyên") {
      claim("int");
      facts.int = true;
    } else if ((m = /^mảng (\d+)\.\.(\d+)$/.exec(token))) {
      claim("mảng");
      facts.arrayMin = Number(m[1]); facts.arrayMax = Number(m[2]);
    } else if ((m = /^(>=|>|<=|<) ([\d.]+)$/.exec(token))) {
      const value = Number(m[2]);
      if (m[1] === ">" || m[1] === ">=") {
        claim("min");
        facts.min = value; facts.minInclusive = m[1] === ">=";
      } else {
        claim("max");
        facts.max = value; facts.maxInclusive = m[1] === "<=";
      }
    } else if (token === "boolean") { claim("boolean"); facts.boolean = true; }
    else if (token === "nullable") { claim("nullable"); facts.nullable = true; }
    else if (token === "tuỳ chọn") { claim("tuỳ chọn"); facts.optional = true; }
    else if (token === "trim") { claim("trim"); facts.trim = true; }
    else if (token === "regex") { claim("regex"); facts.regex = true; }
    else if (token === "email") { claim("email"); facts.email = true; }
    else if (token === "url") { claim("url"); facts.url = true; }
    else if (token === "datetime") { claim("datetime"); facts.datetime = true; }
    else if (token === "refine") { claim("refine"); facts.refine = true; }
    else if ((m = /^mặc định `(.+)`$/.exec(token))) { claim("mặc định"); facts.defaultValue = m[1]; }
    else if ((m = /^bội số `(.+)`$/.exec(token))) { claim("bội số"); facts.multipleOf = m[1]; }
    else if (token.startsWith("enum")) {
      // Khớp TRỌN token, không `startsWith` rồi hút mọi backtick: bản trước cho `enum \`a\` rác`
      // đi lọt vì nó chỉ nhặt backtick và bỏ qua phần thừa (review độc lập vòng 2).
      if (!/^enum `[^`]+`(?: \| `[^`]+`)*$/.test(token)) {
        throw new Error(
          `${where}: token \`enum\` sai dạng: "${token}". Đúng dạng: enum \`a\` | \`b\``,
        );
      }
      claim("enum");
      facts.enumValues = [...token.matchAll(/`([^`]+)`/g)].map((x) => x[1]);
    } else {
      throw new Error(
        `${where}: token LẠ "${token}" trong cột Máy kiểm. Dạy văn phạm đọc nó, hoặc chuyển câu ` +
          `đó sang cột "Ghi chú" — KHÔNG được để token lạ lọt qua im lặng.`,
      );
    }
  }
  return facts;
}

// --------------------------------------------------------------------------
// 3. Soi schema Zod đang chạy
// --------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any -- soi schema bất kỳ qua `def` nên không có một
   kiểu Zod cụ thể nào mô tả được. Phạm vi `any` được giữ trong đúng khối này. */

const WRAPPERS = ["optional", "nullable", "default"];

/**
 * `transform`/`preprocess` đổi cả GIÁ TRỊ, không chỉ chấp nhận hay không, nên chưa có token nào tả
 * được ⇒ nổ để người viết phải quyết. `pipe` nối hai schema (id ép sang bigint) thì để nguyên.
 */
function assertNoTransform(schema: any): void {
  const def = schema?.def;
  if (def?.type !== "pipe") return;
  if (def.in?.def.type === "transform" || def.out?.def.type === "transform") {
    throw new Error(`Schema có transform/preprocess, chưa có token trong văn phạm §8c.2 — đừng để nó vô hình.`);
  }
}

/** Zod gộp mọi check đổi chuỗi vào một loại `overwrite`, nên nhận ra `.trim()` bằng cách chạy thử. */
function isTrim(check: any): boolean {
  return check.tx("  Ab c  ") === "Ab c";
}

/**
 * Mọi check khai trên chính lớp này. Định dạng viết ở cấp cao nhất (`z.uuid()`, `z.int()`) tự nó là
 * một check và không nằm trong `def.checks`, nên phải đọc cả hai chỗ.
 */
function ownChecks(schema: any): any[] {
  const own = schema?.def?.check === undefined ? [] : [schema.def];
  return [...own, ...(schema?.def?.checks ?? []).map((check: any) => check._zod.def)];
}

function factsOfSchema(schema: any): Facts {
  const facts = emptyFacts();
  let s = schema;
  // `.optional().refine()` gắn check lên lớp bọc, không lên schema bên trong ⇒ gom ở mọi lớp.
  const checks: any[] = [];
  while (WRAPPERS.includes(s?.def?.type)) {
    if (s.def.type === "optional") facts.optional = true;
    else if (s.def.type === "nullable") facts.nullable = true;
    else {
      facts.defaultValue = String(s.def.defaultValue);
      facts.optional = true; // `.default()` khiến vắng mặt vẫn hợp lệ
    }
    checks.push(...ownChecks(s));
    s = s.def.innerType;
  }
  assertNoTransform(s);
  checks.push(...ownChecks(s));

  if (s?.def?.type === "boolean") facts.boolean = true;
  if (s?.def?.type === "enum") facts.enumValues = [...s.options];

  facts.int = checks.some((c) => c.check === "number_format" && c.format === "safeint");
  // Cùng kỷ luật `claim()` như phía SPEC, nhưng cho phía CODE: `.min(2).min(1)` hay hai
  // `.regex()` chồng nhau sẽ để check sau ghi đè check trước, và cổng so với bảng vẫn xanh
  // trong khi schema thật chặt/lỏng hơn bảng (review độc lập vòng 3).
  const seen = new Set<string>();
  const claimCode = (name: string) => {
    if (seen.has(name)) {
      throw new Error(
        `Schema có HAI check cùng chiều "${name}" — cổng §8c chỉ biểu diễn được một, nên nó sẽ ` +
          `so sai. Gộp lại trong DTO, hoặc mở rộng văn phạm §8c.2 để tả được cả hai.`,
      );
    }
    seen.add(name);
  };
  const isArray = s?.def?.type === "array";
  const setBound = (side: "min" | "max", value: unknown, inclusive: boolean) => {
    claimCode(side);
    if (isArray) {
      if (side === "min") facts.arrayMin = value as number;
      else facts.arrayMax = value as number;
      return;
    }
    const n = normalizeBound(value as any, inclusive, facts.int, side);
    if (side === "min") { facts.min = n.value; facts.minInclusive = n.inclusive; }
    else { facts.max = n.value; facts.maxInclusive = n.inclusive; }
  };
  for (const check of checks) {
    switch (check.check) {
      // `.refine()` là một ràng buộc THẬT (vd `startDate` phải là ngày lịch có thật): SPEC phải khai.
      case "custom": claimCode("refine"); facts.refine = true; break;
      case "min_length": setBound("min", check.minimum, true); break;
      case "max_length": setBound("max", check.maximum, true); break;
      case "greater_than": setBound("min", check.value, check.inclusive); break;
      case "less_than": setBound("max", check.value, check.inclusive); break;
      case "multiple_of": claimCode("bội số"); facts.multipleOf = String(check.value); break;
      case "number_format":
        // `int` đã được đọc ở `facts.int` phía trên (cần biết TRƯỚC khi quy đổi cận).
        if (check.format !== "safeint") throw new Error(`Định dạng số Zod LẠ "${check.format}".`);
        break;
      case "overwrite":
        if (!isTrim(check)) throw new Error("Check Zod đổi chuỗi không phải `.trim()` chưa có token trong văn phạm §8c.2.");
        claimCode("trim"); facts.trim = true;
        break;
      case "string_format":
        switch (check.format) {
          case "regex": claimCode("regex"); facts.regex = true; break;
          case "email": claimCode("email"); facts.email = true; break;
          case "url": claimCode("url"); facts.url = true; break;
          case "datetime": claimCode("datetime"); facts.datetime = true; break;
          default:
            throw new Error(`Định dạng chuỗi Zod "${check.format}" chưa có token tương ứng trong văn phạm §8c.2.`);
        }
        break;
      default:
        throw new Error(
          `Check Zod LẠ "${check.check}" — code có ràng buộc mà văn phạm §8c.2 không biểu diễn ` +
            `được. Thêm token mới vào §8c.2 + văn phạm, đừng để nó vô hình.`,
        );
    }
  }
  return facts;
}

function unwrapToCore(schema: any): any {
  let s = schema;
  while (WRAPPERS.includes(s?.def?.type)) s = s.def.innerType;
  return s;
}

function shapeOf(schema: any): Record<string, any> {
  const core = unwrapToCore(schema);
  if (core?.def?.type === "array") return shapeOf(core.def.element);
  if (core?.def?.type !== "object") {
    throw new Error(`Schema không phải ZodObject: ${core?.def?.type}`);
  }
  return core.shape;
}

function isStrict(schema: any): boolean {
  const core = unwrapToCore(schema);
  const target = core?.def?.type === "array" ? unwrapToCore(core.def.element) : core;
  return target?.def?.catchall?.def.type === "never";
}

/* eslint-enable @typescript-eslint/no-explicit-any */

const SCHEMA_BY_COMMAND: Record<string, z.ZodTypeAny> = {
  "1": createCourseBodySchema,
  "2": createCurriculumVersionBodySchema,
  "3": createLessonBodySchema,
  "4": createAssignmentBodySchema,
  "5": createCohortBodySchema,
  "6": createCohortSessionsBodySchema,
  "7": createEnrollmentBodySchema,
  "8": updateMeBodySchema,
  "9": xepHocBuBodySchema,
};

/** So HAI CHIỀU từng chiều một; trả về mô tả lệch, rỗng nghĩa là khớp. */
function diff(where: string, spec: Facts, code: Facts): string[] {
  const out: string[] = [];
  const cmp = (name: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${where}: ${name} SPEC=${a} CODE=${b}`);
  };
  cmp("min", spec.min, code.min);
  cmp("max", spec.max, code.max);
  // Cờ inclusive chỉ có nghĩa khi cận tồn tại.
  if (spec.min !== undefined || code.min !== undefined) {
    cmp("min-inclusive", spec.minInclusive, code.minInclusive);
  }
  if (spec.max !== undefined || code.max !== undefined) {
    cmp("max-inclusive", spec.maxInclusive, code.maxInclusive);
  }
  cmp("nullable", spec.nullable, code.nullable);
  cmp("boolean", spec.boolean, code.boolean);
  cmp("trim", spec.trim, code.trim);
  cmp("regex", spec.regex, code.regex);
  cmp("email", spec.email, code.email);
  cmp("url", spec.url, code.url);
  cmp("datetime", spec.datetime, code.datetime);
  cmp("refine", spec.refine, code.refine);
  cmp("số nguyên", spec.int, code.int);
  cmp("bội số", spec.multipleOf, code.multipleOf);
  cmp("enum", spec.enumValues, code.enumValues);
  cmp("mảng-min", spec.arrayMin, code.arrayMin);
  cmp("mảng-max", spec.arrayMax, code.arrayMax);
  cmp("mặc định", spec.defaultValue, code.defaultValue);
  // "tuỳ chọn" = vắng mặt vẫn hợp lệ. `.default()` cũng cho vắng mặt, nên chỉ so khi không có
  // mặc định — nếu không sẽ đòi bảng ghi thừa chữ "tuỳ chọn" ở mọi field có default.
  if (spec.defaultValue === undefined && code.defaultValue === undefined) {
    cmp("tuỳ chọn", spec.optional, code.optional);
  }
  return out;
}

// --------------------------------------------------------------------------
// 4. Test
// --------------------------------------------------------------------------

describe("SPEC-web §8c.2 — cận request KHỚP schema Zod đang chạy", () => {
  const rows = readSpecRows();

  it("đọc được bảng và bảng KHÔNG rỗng", () => {
    // Lưới cho ca đổi tiêu đề mục/đổi định dạng bảng: lúc đó mọi test dưới đây chạy 0 vòng lặp
    // và xanh hết — xanh vì không kiểm gì, đúng thứ file này sinh ra để chống.
    expect(rows.length).toBeGreaterThanOrEqual(40);
    expect(new Set(rows.map((r) => commandNumber(r.command))).size).toBe(9);
  });

  it("mọi lệnh trong bảng đều có schema thật để đối chiếu", () => {
    const unmapped = [...new Set(rows.map((r) => commandNumber(r.command)))].filter(
      (n) => SCHEMA_BY_COMMAND[n] === undefined,
    );
    expect(unmapped).toEqual([]);
  });

  it("TẬP TÊN FIELD khớp tuyệt đối hai chiều — thừa hay thiếu đều đỏ", () => {
    const mismatches: string[] = [];
    for (const [num, schema] of Object.entries(SCHEMA_BY_COMMAND)) {
      const specFields = rows
        .filter((r) => commandNumber(r.command) === num)
        .map((r) => fieldName(r.field))
        .filter((f): f is string => f !== null)
        .sort();
      const codeFields = Object.keys(shapeOf(schema)).sort();
      if (JSON.stringify(specFields) !== JSON.stringify(codeFields)) {
        mismatches.push(`lệnh ${num}: SPEC=[${specFields.join(",")}] CODE=[${codeFields.join(",")}]`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("MỌI ràng buộc khớp hai chiều — SPEC khai gì code phải có, VÀ code có gì SPEC phải khai", () => {
    const mismatches: string[] = [];
    for (const row of rows) {
      const num = commandNumber(row.command);
      const schema = SCHEMA_BY_COMMAND[num];
      const field = fieldName(row.field);
      const where = `lệnh ${num}.${field ?? "body"}`;
      const spec = parseMachineCell(row.machine, where);

      // Ô `body` của lệnh 6: ràng buộc mức MẢNG. Bản đầu bỏ qua hẳn dòng này, nên đổi/xoá cận
      // `1..100` KHÔNG đỏ — review độc lập bắt đúng lỗ đó (07/09).
      if (field === null) {
        mismatches.push(...diff(where, spec, factsOfSchema(schema)));
        continue;
      }

      const shape = shapeOf(schema);
      if (!shape[field]) continue; // test tập-tên-field ở trên đã báo ca này
      mismatches.push(...diff(where, spec, factsOfSchema(shape[field])));
    }
    expect(mismatches).toEqual([]);
  });

  it("§8c.1 nói `.strict()` ở MỌI body — kiểm đúng câu đó", () => {
    const notStrict = Object.entries(SCHEMA_BY_COMMAND)
      .filter(([, schema]) => !isStrict(schema))
      .map(([num]) => `lệnh ${num}`);
    expect(notStrict).toEqual([]);
  });

  it("`PATCH /v1/me` (lệnh 8) BẮT BUỘC có khoá `sdt`; lệnh 7 cũng bắt staff nêu consent", () => {
    // Chốt riêng cho §8d mục 3 bằng PARSE THẬT, không suy từ metadata: đây là chỗ `.nullable()`
    // vs `.nullish()` quyết định có tồn tại ca "gọi thành công mà không ghi gì" hay không.
    expect(updateMeBodySchema.safeParse({}).success).toBe(false);
    expect(updateMeBodySchema.safeParse({ sdt: null }).success).toBe(true);
    expect(
      createEnrollmentBodySchema.safeParse({ cohortId: "1", email: "a@b.com", hoTen: "A" }).success,
    ).toBe(false);
    expect(
      createEnrollmentBodySchema.safeParse({ cohortId: "1", email: "a@b.com", hoTen: "A", dongYNhanTin: false }).success,
    ).toBe(true);
  });
});

describe("factsOfSchema không để ràng buộc nào vô hình", () => {
  it.each([
    ["trong", z.string().refine(() => true)],
    ["sau optional", z.string().optional().refine(() => true)],
    ["sau nullable", z.string().nullable().refine(() => true)],
    ["sau default", z.string().default("x").refine(() => true)],
  ])("thấy `.refine()` đặt %s", (_label, schema) => {
    expect(factsOfSchema(schema).refine).toBe(true);
  });

  it.each([
    ["hai refine ở hai lớp", z.string().refine(() => true).optional().refine(() => true)],
    ["hai regex", z.string().regex(/a/).regex(/b/)],
    ["uuid trên chuỗi", z.string().uuid()],
    ["uuid cấp cao nhất", z.uuid().optional()],
    ["đổi chữ thường", z.string().toLowerCase()],
    ["preprocess", z.preprocess((value) => value, z.string())],
    ["transform", z.string().transform((value) => value)],
    ["độ dài cố định", z.array(z.string()).length(2)],
  ])("ném lỗi khi gặp %s", (_label, schema) => {
    expect(() => factsOfSchema(schema)).toThrow();
  });

  it("đọc định dạng viết ở cấp cao nhất", () => {
    expect(factsOfSchema(z.email()).email).toBe(true);
    expect(factsOfSchema(z.int().min(1))).toMatchObject({ int: true, min: 1 });
  });
});
