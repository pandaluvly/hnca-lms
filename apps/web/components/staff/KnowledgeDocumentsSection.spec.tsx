/**
 * "Tài liệu cho Bé Thông" trên trang lớp: danh sách + trạng thái nạp, tải lên ba bước, xoá phải
 * xác nhận, lỗi server hiện câu tiếng Việt đúng lý do.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CohortKnowledgeDocuments, KNOWLEDGE_MESSAGES } from "./KnowledgeDocumentsSection.js";

type Call = { method: string; url: string; body: unknown; contentType: string | null };

function doc(id: string, title: string, ingest_status: "pending" | "ingested" | "failed") {
  return {
    id, title, format: "pdf", mime_type: "application/pdf", size_bytes: 2048, ingest_status,
    ingested_at: null, created_at: "2026-09-01T00:00:00.000Z", uploaded_by_name: "Cô Lan",
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Router `fetch` giả theo method + đường dẫn; `confirmStatus` điều khiển bước xác nhận. */
function stubApi(opts: { documents?: ReturnType<typeof doc>[]; confirm?: Response; put?: number; deleteStatus?: number; repoManaged?: boolean } = {}) {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  const cohortBase = "/v1/staff/cohorts/7/knowledge-documents";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body ?? null;
    calls.push({ method, url, body, contentType: headers.get("Content-Type") });
    if (url.startsWith("https://r2.test/")) return new Response(null, { status: opts.put ?? 200 });
    if (method === "GET" && url === cohortBase) {
      return json(200, { success: true, data: { course_id: "3", course_title: "AI cơ bản", documents: opts.documents ?? [] } });
    }
    if (method === "GET" && url === "/v1/courses/3/knowledge-documents") return json(200, { success: true, data: [] });
    if (method === "POST" && url === `${cohortBase}/upload-url`) {
      return json(201, { success: true, data: { upload_id: "11111111-1111-4111-8111-111111111111", upload_url: "https://r2.test/put?sig=1", content_type: "application/pdf", expires_at: "2026-09-01T00:15:00.000Z", max_size_bytes: 20971520 } });
    }
    if (method === "POST" && url === cohortBase) return opts.confirm ?? json(201, { success: true, data: doc("9", "Sổ tay", "pending") });
    const repoManaged = json(409, { success: false, error: { code: "KNOWLEDGE_DOCUMENT_REPO_MANAGED", message: "server" } });
    if (opts.repoManaged && method === "DELETE") return repoManaged;
    if (opts.repoManaged && method === "GET" && url.endsWith("/download")) return repoManaged;
    if (method === "DELETE" && (opts.deleteStatus ?? 200) !== 200) return json(opts.deleteStatus ?? 500, { success: false, error: { code: "INTERNAL" } });
    if (method === "DELETE") return json(200, { success: true, data: { id: url.split("/").pop() } });
    return json(404, { success: false, error: { code: "NOT_FOUND" } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

async function mount(includeCourse = false) {
  await act(async () => { render(<CohortKnowledgeDocuments cohortId="7" includeCourse={includeCourse} />); });
}

test("hiện danh sách kèm trạng thái nạp: Đang chờ nạp / Đã nạp / Lỗi nạp", async () => {
  const api = stubApi({ documents: [doc("1", "Bài A", "pending"), doc("2", "Bài B", "ingested"), doc("3", "Bài C", "failed")] });
  try {
    await mount();
    await waitFor(() => assert.ok(screen.getByText("Bài A")));
    assert.ok(screen.getByText("Đang chờ nạp"));
    assert.ok(screen.getByText("Đã nạp"));
    assert.ok(screen.getByText("Lỗi nạp"));
    assert.equal(api.calls.some((c) => c.url.startsWith("/v1/courses/")), false, "giảng viên không gọi route khoá");
  } finally { api.restore(); cleanup(); }
});

test("tải lên: xin link → PUT đúng Content-Type server trả → xác nhận với format + tên, rồi tải lại danh sách", async () => {
  const api = stubApi();
  try {
    await mount();
    await waitFor(() => assert.ok(screen.getByText("Chưa có tài liệu nào.")));
    const file = new File(["%PDF-1.4"], "So tay khoa.pdf", { type: "application/pdf" });
    await act(async () => { await userEvent.upload(screen.getByLabelText(/Chọn tệp/), file); });
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Tải lên" })); });
    await waitFor(() => assert.ok(screen.getByText(/Đã tải lên “So tay khoa”/)));
    const intent = api.calls.find((c) => c.url.endsWith("/upload-url"))!;
    assert.deepEqual(intent.body, { file_name: "So tay khoa.pdf", size_bytes: file.size });
    const put = api.calls.find((c) => c.url.startsWith("https://r2.test/"))!;
    assert.equal(put.method, "PUT");
    assert.equal(put.contentType, "application/pdf");
    const confirm = api.calls.find((c) => c.method === "POST" && c.url === "/v1/staff/cohorts/7/knowledge-documents")!;
    assert.deepEqual(confirm.body, { upload_id: "11111111-1111-4111-8111-111111111111", format: "pdf", title: "So tay khoa" });
    assert.equal(api.calls.filter((c) => c.method === "GET").length, 2, "danh sách tải lại sau khi xác nhận");
  } finally { api.restore(); cleanup(); }
});

test("PUT lên kho hỏng ⇒ DỪNG, không xác nhận, hiện câu lỗi kho", async () => {
  const api = stubApi({ put: 403 });
  try {
    await mount();
    await waitFor(() => assert.ok(screen.getByText("Chưa có tài liệu nào.")));
    await act(async () => { await userEvent.upload(screen.getByLabelText(/Chọn tệp/), new File(["x"], "a.pdf")); });
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Tải lên" })); });
    await waitFor(() => assert.ok(screen.getByText(KNOWLEDGE_MESSAGES.putFailed)));
    assert.equal(api.calls.some((c) => c.method === "POST" && c.url === "/v1/staff/cohorts/7/knowledge-documents"), false);
  } finally { api.restore(); cleanup(); }
});

test("server từ chối nội dung (INVALID_MIME_TYPE) ⇒ câu tiếng Việt về định dạng, không phải lỗi hệ thống chung", async () => {
  const api = stubApi({ confirm: json(400, { success: false, error: { code: "INVALID_MIME_TYPE" } }) });
  try {
    await mount();
    await waitFor(() => assert.ok(screen.getByText("Chưa có tài liệu nào.")));
    await act(async () => { await userEvent.upload(screen.getByLabelText(/Chọn tệp/), new File(["x"], "a.txt")); });
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Tải lên" })); });
    await waitFor(() => assert.ok(screen.getByText(KNOWLEDGE_MESSAGES.wrongType)));
    assert.equal(screen.queryAllByText(/Lỗi từ hệ thống/).length, 0);
  } finally { api.restore(); cleanup(); }
});

test("chọn ảnh ⇒ báo sai loại ngay, bấm Tải lên không gọi API nào", async () => {
  const api = stubApi();
  try {
    await mount();
    await waitFor(() => assert.ok(screen.getByText("Chưa có tài liệu nào.")));
    const user = userEvent.setup({ applyAccept: false });
    await act(async () => { await user.upload(screen.getByLabelText(/Chọn tệp/), new File(["x"], "anh.png", { type: "image/png" })); });
    assert.ok(screen.getByText(KNOWLEDGE_MESSAGES.wrongType));
    await act(async () => { await user.click(screen.getByRole("button", { name: "Tải lên" })); });
    assert.equal(api.calls.filter((c) => c.method !== "GET").length, 0);
  } finally { api.restore(); cleanup(); }
});

test("xoá phải qua bước xác nhận; Huỷ không gửi DELETE", async () => {
  const api = stubApi({ documents: [doc("5", "Bài xoá", "ingested")] });
  try {
    await mount();
    await waitFor(() => assert.ok(screen.getByText("Bài xoá")));
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xoá" })); });
    const hop = screen.getByRole("dialog", { name: "Xoá tài liệu “Bài xoá”?" });
    assert.ok(within(hop).getByText("Bé Thông sẽ không tra được tài liệu này nữa sau lượt nạp kế tiếp."));
    assert.equal(api.calls.some((c) => c.method === "DELETE"), false);
    await act(async () => { await userEvent.click(within(hop).getByRole("button", { name: "Huỷ" })); });
    assert.equal(screen.queryAllByRole("dialog").length, 0);
    assert.equal(api.calls.some((c) => c.method === "DELETE"), false);
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xoá" })); });
    await act(async () => { await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Xác nhận xoá" })); });
    await waitFor(() => assert.ok(api.calls.some((c) => c.method === "DELETE" && c.url === "/v1/staff/cohorts/7/knowledge-documents/5")));
    await waitFor(() => assert.equal(screen.queryAllByRole("dialog").length, 0));
  } finally { api.restore(); cleanup(); }
});

test("xoá lỗi: câu lỗi hiện trong hộp xác nhận, hộp vẫn mở", async () => {
  const api = stubApi({ documents: [doc("5", "Bài xoá", "ingested")], deleteStatus: 500 });
  try {
    await mount();
    await waitFor(() => assert.ok(screen.getByText("Bài xoá")));
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xoá" })); });
    await act(async () => { await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Xác nhận xoá" })); });
    await waitFor(() => assert.equal(within(screen.getByRole("dialog")).queryAllByRole("alert").length, 1));
    assert.equal(screen.getAllByRole("dialog").length, 1);
  } finally { api.restore(); cleanup(); }
});

test("bài nạp từ bộ tài liệu (409 KNOWLEDGE_DOCUMENT_REPO_MANAGED): xoá và tải về hiện đúng câu lý do, không phải câu lỗi chung", async () => {
  const api = stubApi({ documents: [doc("5", "Bài repo", "ingested")], repoManaged: true });
  try {
    await mount();
    await waitFor(() => assert.ok(screen.getByText("Bài repo")));
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xoá" })); });
    await act(async () => { await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Xác nhận xoá" })); });
    await waitFor(() => assert.ok(within(screen.getByRole("dialog")).getByText(KNOWLEDGE_MESSAGES.repoManagedDelete)));
    await act(async () => { await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Huỷ" })); });
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Tải về" })); });
    await waitFor(() => assert.ok(screen.getByText(KNOWLEDGE_MESSAGES.repoManagedDownload)));
    assert.equal(screen.queryAllByText(KNOWLEDGE_MESSAGES.generic).length, 0);
  } finally { api.restore(); cleanup(); }
});

test("trang quản trị (includeCourse) thêm mục tài liệu cả khoá, gọi route khoá theo course_id của lớp", async () => {
  const api = stubApi();
  try {
    await mount(true);
    await waitFor(() => assert.ok(screen.getByText(/cả khoá AI cơ bản/)));
    assert.ok(api.calls.some((c) => c.method === "GET" && c.url === "/v1/courses/3/knowledge-documents"));
  } finally { api.restore(); cleanup(); }
});

test("nút 'Chọn tệp' là nút thật mở hộp chọn; ô bên cạnh hiện tên tệp, về 'Chưa chọn tệp' sau khi tải lên", async () => {
  const api = stubApi();
  try {
    await mount();
    await waitFor(() => assert.ok(screen.getByText("Chưa có tài liệu nào.")));
    const input = screen.getByLabelText(/Chọn tệp/) as HTMLInputElement;
    assert.equal(input.type, "file");
    assert.ok(input.classList.contains("sr-only"), "input gốc ẩn khỏi mắt, không phải nút 'Choose File' trần");
    assert.equal(input.tabIndex, -1, "bàn phím vào nút thật, không dừng hai lần");
    const nut = screen.getByRole("button", { name: "Chọn tệp" });
    const tenTep = screen.getByTestId("ten-tep");
    assert.equal(tenTep.textContent, "Chưa chọn tệp");

    let moHop = 0;
    const goc = input.click.bind(input);
    input.click = () => { moHop += 1; };
    await act(async () => { await userEvent.click(nut); });
    assert.equal(moHop, 1, "bấm nút phải mở hộp chọn của input");
    input.click = goc;

    await act(async () => { await userEvent.upload(input, new File(["%PDF"], "Giao trinh.pdf", { type: "application/pdf" })); });
    assert.equal(tenTep.textContent, "Giao trinh.pdf");
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Tải lên" })); });
    await waitFor(() => assert.ok(screen.getByText(/Đã tải lên “Giao trinh”/)));
    assert.equal(screen.getByTestId("ten-tep").textContent, "Chưa chọn tệp");
  } finally { api.restore(); cleanup(); }
});
