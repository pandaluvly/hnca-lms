import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  TELEGRAM_API_ERROR_COPY,
  TELEGRAM_DEFAULT_API_ERROR_COPY,
  TELEGRAM_UNKNOWN_ERROR_COPY,
  buildAssistantErrorCopy,
} from "./errors.js";
import { dinhDangHotline } from "./copy.js";

const CODES = [
  "UNAUTHORIZED",
  "ACCOUNT_DEACTIVATED",
  "FORBIDDEN",
  "CONTEXT_FORBIDDEN",
  "NOT_ENROLLED",
  "INVALID_SERVICE_KEY",
] as const;

// Khoá cứng bằng sha256 — regex theo mã ở `apps/bot/src/agent.spec.ts` (AGENT-ERR-01..06)
// chỉ bắt từ khoá (`/quyền/`, `/lớp học/`...), không bắt được một câu chữ đổi mà vẫn giữ đúng
// từ khoá đó (ví dụ bỏ một tiếng "nhé"). Nối 6 câu theo `CODES` + default + unknown, hash một
// lần cho cả bộ.
const COPY_SET_SHA256 = "878449fb15b8512926cedc7e852549fb485fac85ff6c638f49cef513af963d99";

test("TELEGRAM_API_ERROR_COPY có đủ 6 mã lỗi, mỗi mã một câu KHÁC NHAU", () => {
  const messages = CODES.map((code) => TELEGRAM_API_ERROR_COPY[code]);
  for (const msg of messages) assert.ok(msg.length > 0);
  assert.equal(new Set(messages).size, messages.length, "6 mã lỗi phải có 6 câu trả lời khác nhau");
});

test("ACCOUNT_DEACTIVATED không bảo học viên gõ /start (khác UNAUTHORIZED)", () => {
  assert.match(TELEGRAM_API_ERROR_COPY.ACCOUNT_DEACTIVATED, /tạm dừng/);
  assert.doesNotMatch(TELEGRAM_API_ERROR_COPY.ACCOUNT_DEACTIVATED, /\/start/);
});

test("TELEGRAM_DEFAULT_API_ERROR_COPY và TELEGRAM_UNKNOWN_ERROR_COPY khác các câu theo mã, không leak chi tiết kỹ thuật", () => {
  assert.ok(TELEGRAM_DEFAULT_API_ERROR_COPY.length > 0);
  assert.ok(TELEGRAM_UNKNOWN_ERROR_COPY.length > 0);
  assert.equal(new Set([...Object.values(TELEGRAM_API_ERROR_COPY), TELEGRAM_DEFAULT_API_ERROR_COPY, TELEGRAM_UNKNOWN_ERROR_COPY]).size, CODES.length + 2);
});

test("khoá cứng NGUYÊN VĂN cả bộ câu trả lời bằng sha256 — đổi một chữ (kể cả giữ đúng từ khoá regex) là test này đỏ", () => {
  const concat = [...CODES.map((code) => TELEGRAM_API_ERROR_COPY[code]), TELEGRAM_DEFAULT_API_ERROR_COPY, TELEGRAM_UNKNOWN_ERROR_COPY].join(
    "\n",
  );
  assert.equal(createHash("sha256").update(concat).digest("hex"), COPY_SET_SHA256);
});

// Web (mục 3+5, `.ai/DC-be-thong-web-muc-3-5.md` §5/§7.3) — chữ ĐÃ DUYỆT Panda 17/09, nguyên văn.
const WEB_CODES = [
  "ASSISTANT_USER_DAILY_LIMIT",
  "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED",
  "ASSISTANT_STEP_LIMIT",
  "ASSISTANT_UPSTREAM_ERROR",
] as const;

const WEB_COPY_SET_SHA256 = "12d375a4c625da6a29986d52a758da0858e41004e4039c3c2e98b77a2a77a254";

test("copy lỗi trợ lý có đủ 4 mã, mỗi mã một câu KHÁC NHAU", () => {
  const messages = WEB_CODES.map((code) => buildAssistantErrorCopy(code, "anh Khang"));
  for (const msg of messages) assert.ok(msg.length > 0);
  assert.equal(new Set(messages).size, messages.length, "4 mã phải có 4 câu trả lời khác nhau");
});

test("khoá cứng NGUYÊN VĂN cả bộ copy lỗi trợ lý bằng sha256", () => {
  const concat = WEB_CODES.map((code) => buildAssistantErrorCopy(code, "anh Khang")).join("\n");
  assert.equal(createHash("sha256").update(concat).digest("hex"), WEB_COPY_SET_SHA256);
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "dist" || entry.name === "node_modules" ? [] : sourceFiles(path);
    return /\.(?:ts|tsx|js|jsx)$/.test(entry.name) && !/\.(?:spec|test)\./.test(entry.name) ? [path] : [];
  });
}

test("dinhDangHotline: nhận số viết liền, có dấu cách hoặc dấu chấm; vắng, rỗng, sai dạng ⇒ null", () => {
  for (const raw of ["0900000000", "0900 000 000", "0900.000.000"]) assert.equal(dinhDangHotline(raw), "0900 000 000");
  for (const raw of [undefined, null, "", "12345", "09000000001", "+84900000000"]) assert.equal(dinhDangHotline(raw), null);
});

test("không có hotline ⇒ câu mời liên hệ đội ngũ, không in null", () => {
  const cau = buildAssistantErrorCopy("ASSISTANT_SYSTEM_BUDGET_EXHAUSTED", "chị Lan", null);
  assert.equal(cau, "Hôm nay em tạm nghỉ tới hết ngày. Việc gấp chị Lan liên hệ đội ngũ hỗ trợ nhé.");
});

test("HNCA_HOTLINE chỉ được định nghĩa một lần trong mã nguồn", () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const definitions = [join(root, "apps"), join(root, "packages")]
    .flatMap(sourceFiles)
    .flatMap((path) => [...readFileSync(path, "utf8").matchAll(/\bHNCA_HOTLINE\s*=/g)].map(() => path));
  assert.deepEqual(definitions, [join(root, "packages/assistant/src/copy.ts")]);
});
