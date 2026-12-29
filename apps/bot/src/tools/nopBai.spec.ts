import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createGhiNhanNopBaiTool, OPEN_ASSIGNMENTS_PATH } from "./nopBai.js";
import type { BotActorContext } from "../apiClient.js";
import type { FlexibleSchema } from "ai";
import type { ZodType } from "zod";

/**
 * Test cho `createGhiNhanNopBaiTool` (`ghi_nhan_nop_bai`) — VIẾT LẠI HOÀN TOÀN
 * sau pivot 2026-08-29 (PLAN §4.2): tool KHÔNG còn gọi `POST /v1/bot/assignments/submit`,
 * chỉ gọi `GET /v1/bot/assignments/open` (đọc) rồi trả LINK mở trang webapp.
 * Phủ đủ PLAN §6 mục 7 (a)-(g).
 */

// `execute` của `ai@7` trả `T | AsyncIterable<T>`; các tool của bot chỉ trả `T`.
type ExecResult<Tool extends { execute?: (...args: never[]) => unknown }> = Exclude<
  Awaited<ReturnType<NonNullable<Tool["execute"]>>>,
  AsyncIterable<unknown>
>;

// `tool.inputSchema` là `FlexibleSchema` (zod | JSON Schema | lazy); các tool của bot luôn khai zod.
function parseInput(schema: FlexibleSchema<unknown> | undefined, value: unknown) {
  return (schema as unknown as ZodType<Record<string, unknown>>).parse(value);
}
function descriptionOf(tool: { description?: unknown }): string {
  return String(tool.description ?? "");
}

const toolOptions = { toolCallId: "test-call", messages: [], context: {} };
const actorCtx: BotActorContext = {
  telegramUserId: 111,
  telegramChatId: 222,
  telegramUpdateId: 333,
  messageThreadId: 0,
  correlationId: "11111111-1111-4111-8111-111111111111",
};

const originalWebBaseUrl = process.env.HNCA_WEB_BASE_URL;

beforeEach(() => {
  process.env.HNCA_WEB_BASE_URL = "https://app.hungnghiepcungai.com";
});

afterEach(() => {
  if (originalWebBaseUrl === undefined) delete process.env.HNCA_WEB_BASE_URL;
  else process.env.HNCA_WEB_BASE_URL = originalWebBaseUrl;
});

function mockOpenAssignments(t: import("node:test").TestContext, assignments: unknown[]) {
  let capturedUrl: string | undefined;
  let capturedInit: RequestInit | undefined;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    capturedUrl = url;
    capturedInit = init;
    return new Response(JSON.stringify({ assignments }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return {
    getCapturedUrl: () => capturedUrl,
    getCapturedInit: () => capturedInit,
  };
}

test("NOPBAI-SCHEMA-01: input rỗng (goi_y_bai bỏ trống) hợp lệ, KHÔNG còn hoc_vien_id/buoi/trang_thai/tom_tat", () => {
  const tool = createGhiNhanNopBaiTool(actorCtx);
  const parsed = parseInput(tool.inputSchema, {});
  assert.equal(parsed.goi_y_bai, undefined);
});

test("NOPBAI-EXEC-01a: (a) gọi GET /v1/bot/assignments/open đúng path, KHÔNG kèm cohort_id khi không lọc", async (t) => {
  const { getCapturedUrl, getCapturedInit } = mockOpenAssignments(t, [
    { assignment_id: 5, cohort_id: 7, title: "Buổi 3", deadline: "2026-09-01T00:00:00.000Z", is_overdue: false, max_attempts: 3, current_attempts: 0, status: "open" },
  ]);

  const tool = createGhiNhanNopBaiTool(actorCtx);
  await tool.execute!({}, toolOptions);

  assert.equal(getCapturedUrl(), `${process.env.HNCA_API_URL ?? "http://localhost:3001"}${OPEN_ASSIGNMENTS_PATH}`);
  assert.equal(getCapturedInit()?.method, "GET");
});

test("NOPBAI-EXEC-01b: (b) khớp đúng 1 assignment_id theo goi_y_bai (substring, không phân biệt hoa/thường) -> link tới trang BTVN của lớp", async (t) => {
  mockOpenAssignments(t, [
    { assignment_id: 5, cohort_id: 3, title: "B3 — Prompt Engineering", deadline: "2026-09-01T00:00:00.000Z", is_overdue: false, max_attempts: 3, current_attempts: 0, status: "open" },
    { assignment_id: 6, cohort_id: 3, title: "B4 — RAG cơ bản", deadline: "2026-09-08T00:00:00.000Z", is_overdue: false, max_attempts: 3, current_attempts: 0, status: "open" },
  ]);

  const tool = createGhiNhanNopBaiTool(actorCtx);
  const result = (await tool.execute!({ goi_y_bai: "b3" }, toolOptions)) as ExecResult<typeof tool>;

  assert.equal(result.link, "https://app.hungnghiepcungai.com/lop-cua-toi/3/bai-tap");
  assert.equal(result.title, "B3 — Prompt Engineering");
});

test("NOPBAI-EXEC-01c: (c) goi_y_bai rỗng, đúng 1 BTVN mở -> vẫn khớp, gửi link trang BTVN của lớp", async (t) => {
  mockOpenAssignments(t, [
    { assignment_id: 9, cohort_id: 4, title: "Buổi 5", deadline: null, is_overdue: false, max_attempts: 3, current_attempts: 0, status: "open" },
  ]);

  const tool = createGhiNhanNopBaiTool(actorCtx);
  const result = (await tool.execute!({}, toolOptions)) as ExecResult<typeof tool>;

  assert.equal(result.link, "https://app.hungnghiepcungai.com/lop-cua-toi/4/bai-tap");
});

test("NOPBAI-EXEC-01d1: (d) goi_y_bai khớp ≥2 title -> trả danh sách rút gọn + hỏi lại, KHÔNG gửi link", async (t) => {
  mockOpenAssignments(t, [
    { assignment_id: 1, cohort_id: 7, title: "Buổi 3A", deadline: "2026-09-01T00:00:00.000Z", is_overdue: false, max_attempts: 3, current_attempts: 0, status: "open" },
    { assignment_id: 2, cohort_id: 7, title: "Buổi 3B", deadline: "2026-09-02T00:00:00.000Z", is_overdue: false, max_attempts: 3, current_attempts: 0, status: "open" },
  ]);

  const tool = createGhiNhanNopBaiTool(actorCtx);
  const result = (await tool.execute!({ goi_y_bai: "buổi 3" }, toolOptions)) as ExecResult<typeof tool>;

  assert.equal(result.link, undefined);
  // Khẳng định CÓ danh sách trước khi đo độ dài: `open_assignments` là optional
  // trong kiểu trả về, nên `result.open_assignments.length` mà thiếu bước này
  // sẽ nổ TypeError lúc chạy thay vì đỏ với thông điệp nói đúng thứ sai.
  assert.ok(result.open_assignments, "phải trả open_assignments để học viên chọn bài");
  assert.equal(result.open_assignments.length, 2);
});

test("NOPBAI-EXEC-01d2: (d) goi_y_bai rỗng mà có ≥2 BTVN mở -> trả danh sách rút gọn + hỏi lại, KHÔNG gửi link", async (t) => {
  mockOpenAssignments(t, [
    { assignment_id: 1, cohort_id: 7, title: "Buổi 3", deadline: "2026-09-01T00:00:00.000Z", is_overdue: false, max_attempts: 3, current_attempts: 0, status: "open" },
    { assignment_id: 2, cohort_id: 7, title: "Buổi 4", deadline: "2026-09-08T00:00:00.000Z", is_overdue: false, max_attempts: 3, current_attempts: 0, status: "open" },
  ]);

  const tool = createGhiNhanNopBaiTool(actorCtx);
  const result = (await tool.execute!({}, toolOptions)) as ExecResult<typeof tool>;

  assert.equal(result.link, undefined);
  // Khẳng định CÓ danh sách trước khi đo độ dài: `open_assignments` là optional
  // trong kiểu trả về, nên `result.open_assignments.length` mà thiếu bước này
  // sẽ nổ TypeError lúc chạy thay vì đỏ với thông điệp nói đúng thứ sai.
  assert.ok(result.open_assignments, "phải trả open_assignments để học viên chọn bài");
  assert.equal(result.open_assignments.length, 2);
});

test("NOPBAI-EXEC-01e1: (e) danh sách rỗng hẳn -> 'không có bài mở', KHÔNG gửi link", async (t) => {
  mockOpenAssignments(t, []);

  const tool = createGhiNhanNopBaiTool(actorCtx);
  const result = (await tool.execute!({}, toolOptions)) as ExecResult<typeof tool>;

  assert.equal(result.link, undefined);
  assert.match(result.error, /không có bài tập nào đang mở/i);
});

test("NOPBAI-EXEC-01e2: (e) goi_y_bai không khớp gì cả -> báo không tìm thấy, KHÔNG gửi link", async (t) => {
  mockOpenAssignments(t, [
    { assignment_id: 1, cohort_id: 7, title: "Buổi 3", deadline: null, is_overdue: false, max_attempts: 3, current_attempts: 0, status: "open" },
  ]);

  const tool = createGhiNhanNopBaiTool(actorCtx);
  const result = (await tool.execute!({ goi_y_bai: "buổi 99" }, toolOptions)) as ExecResult<typeof tool>;

  assert.equal(result.link, undefined);
  assert.match(result.error, /không tìm thấy/i);
});

test("NOPBAI-EXEC-01f: (f) HNCA_WEB_BASE_URL chưa cấu hình -> KHÔNG gửi link rỗng/hỏng, trả lỗi rõ ràng", async (t) => {
  delete process.env.HNCA_WEB_BASE_URL;
  mockOpenAssignments(t, [
    { assignment_id: 1, cohort_id: 7, title: "Buổi 3", deadline: null, is_overdue: false, max_attempts: 3, current_attempts: 0, status: "open" },
  ]);

  const tool = createGhiNhanNopBaiTool(actorCtx);
  const result = (await tool.execute!({}, toolOptions)) as ExecResult<typeof tool>;

  assert.equal(result.link, undefined);
  assert.doesNotMatch(JSON.stringify(result), /undefined\/nop-bai/);
  assert.doesNotMatch(JSON.stringify(result), /undefined\/lop-cua-toi/);
  assert.match(result.error, /chưa sẵn sàng|cấu hình/i);
});

test("NOPBAI-EXEC-01g1: (g) build URL đúng khi HNCA_WEB_BASE_URL KHÔNG có dấu / cuối", async (t) => {
  process.env.HNCA_WEB_BASE_URL = "https://app.hungnghiepcungai.com";
  mockOpenAssignments(t, [
    { assignment_id: 3, cohort_id: 2, title: "Buổi 3", deadline: null, is_overdue: false, max_attempts: 3, current_attempts: 0, status: "open" },
  ]);

  const tool = createGhiNhanNopBaiTool(actorCtx);
  const result = (await tool.execute!({}, toolOptions)) as ExecResult<typeof tool>;

  assert.equal(result.link, "https://app.hungnghiepcungai.com/lop-cua-toi/2/bai-tap");
  assert.doesNotMatch(result.link, /\/\/lop-cua-toi/);
});

test("NOPBAI-EXEC-01g2: (g) build URL đúng khi HNCA_WEB_BASE_URL CÓ dấu / cuối — không tạo // kép", async (t) => {
  process.env.HNCA_WEB_BASE_URL = "https://app.hungnghiepcungai.com/";
  mockOpenAssignments(t, [
    { assignment_id: 3, cohort_id: 2, title: "Buổi 3", deadline: null, is_overdue: false, max_attempts: 3, current_attempts: 0, status: "open" },
  ]);

  const tool = createGhiNhanNopBaiTool(actorCtx);
  const result = (await tool.execute!({}, toolOptions)) as ExecResult<typeof tool>;

  assert.equal(result.link, "https://app.hungnghiepcungai.com/lop-cua-toi/2/bai-tap");
  assert.doesNotMatch(result.link.replace("https://", ""), /\/\//);
});

test("NOPBAI-DOC-01 (documentation lock): mô tả tool phản ánh đúng việc tool giờ CHỈ trả link, không nhận nội dung BTVN", () => {
  const tool = createGhiNhanNopBaiTool(actorCtx);
  const desc = descriptionOf(tool);
  assert.match(desc, /LINK/);
  assert.match(desc, /KHÔNG còn nhận nội dung BTVN/);
});
