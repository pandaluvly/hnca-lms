/**
 * Ảnh bìa trong danh sách khoá quản trị: xin URL PUT → PUT ảnh lên R2 → gán; gỡ ảnh; tệp sai loại /
 * quá 5 MB bị chặn ngay trên trình duyệt (không gọi API). Stub ở tầng `fetch`, không mock `lib/api`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AdminCoursesCatalog } from "./AdminCoursesCatalog.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function course(thumbnailUrl: string | null) {
  return {
    id: "2", slug: "khoa-2", title: "Khoá Nâng Cao", description: null, thumbnailKey: null, thumbnailUrl,
    programId: "1", sortOrder: 0, isPublished: true,
    createdAt: "2026-09-01T00:00:00.000Z", updatedAt: "2026-09-01T00:00:00.000Z",
    hien_tren_danh_muc: false, open_cohorts: 0, cohorts: [],
  };
}

function stub(thumbnailUrl: string | null, opts: { putStatus?: number } = {}) {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}${method === "PUT" && url.startsWith("https://") ? ` ${new Headers(init?.headers).get("Content-Type")}` : ""}`);
    if (url.startsWith("/v1/admin/courses?") || url === "/v1/admin/courses") return json({ success: true, next_cursor: null, data: [course(thumbnailUrl)] });
    if (url === "/v1/admin/courses/2/anh-bia/upload-url") {
      return json({ success: true, data: { upload_url: "https://r2.test/put/k", storage_key: "course-thumbnails/2/k.png", expires_at: "2026-10-04T10:15:00.000Z", max_size_bytes: 5242880 } });
    }
    if (url === "https://r2.test/put/k") return new Response(null, { status: opts.putStatus ?? 200 });
    if (url === "/v1/admin/courses/2/anh-bia" && method === "PUT") return json({ success: true, data: { id: 2, thumbnailUrl: "https://r2.test/get/k.png" } });
    if (url === "/v1/admin/courses/2/anh-bia" && method === "DELETE") return json({ success: true, data: { id: 2, thumbnailUrl: null } });
    return json({ success: false, error: { code: "NOT_FOUND", message: "…", details: null, correlation_id: "c" } }, 404);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

async function moDanhSach() {
  await act(async () => { render(<AdminCoursesCatalog />); });
  return within(await waitFor(() => screen.getByText("Khoá Nâng Cao").closest("li") as HTMLElement));
}

test("chưa có ảnh: bìa mặc định + 'Thêm ảnh bìa'; chọn PNG ⇒ xin URL, PUT đúng Content-Type, gán key, hiện ảnh mới", async () => {
  const { calls, restore } = stub(null);
  try {
    const row = await moDanhSach();
    assert.ok(row.getByTestId("course-cover-default"));
    assert.equal(row.queryAllByRole("button", { name: /Gỡ ảnh bìa/ }).length, 0);
    const file = new File([new Uint8Array(1000)], "bia.png", { type: "image/png" });
    await act(async () => { await userEvent.upload(row.getByLabelText("Chọn ảnh bìa cho khoá Khoá Nâng Cao"), file); });
    await waitFor(() => assert.equal(row.getByRole("img", { name: "Khoá Nâng Cao" }).getAttribute("src"), "https://r2.test/get/k.png"));
    assert.deepEqual(calls.filter((c) => !c.startsWith("GET")), [
      "POST /v1/admin/courses/2/anh-bia/upload-url",
      "PUT https://r2.test/put/k image/png",
      "PUT /v1/admin/courses/2/anh-bia",
    ]);
    assert.ok(row.getByText("Đổi ảnh bìa"));
  } finally {
    restore();
    cleanup();
  }
});

test("PUT lên R2 hỏng ⇒ báo lỗi, KHÔNG gán key cho khoá", async () => {
  const { calls, restore } = stub(null, { putStatus: 500 });
  try {
    const row = await moDanhSach();
    const file = new File([new Uint8Array(10)], "bia.webp", { type: "image/webp" });
    await act(async () => { await userEvent.upload(row.getByLabelText("Chọn ảnh bìa cho khoá Khoá Nâng Cao"), file); });
    await waitFor(() => assert.ok(row.getByRole("alert")));
    assert.equal(row.getByRole("alert").textContent, "Tải ảnh lên không thành công — thử lại.");
    assert.equal(calls.includes("PUT /v1/admin/courses/2/anh-bia"), false);
  } finally {
    restore();
    cleanup();
  }
});

test("tệp sai loại hoặc quá 5 MB ⇒ báo ngay, không gọi API nào", async () => {
  const { calls, restore } = stub(null);
  try {
    const row = await moDanhSach();
    const input = row.getByLabelText("Chọn ảnh bìa cho khoá Khoá Nâng Cao");
    await act(async () => { await userEvent.upload(input, new File(["<svg/>"], "bia.svg", { type: "image/svg+xml" }), { applyAccept: false }); });
    assert.equal(row.getByRole("alert").textContent, "Chỉ nhận ảnh JPG, PNG hoặc WebP.");
    const big = new File([new Uint8Array(5 * 1024 * 1024 + 1)], "bia.jpg", { type: "image/jpeg" });
    await act(async () => { await userEvent.upload(input, big); });
    assert.equal(row.getByRole("alert").textContent, "Ảnh lớn hơn 5 MB — chọn ảnh nhỏ hơn.");
    assert.deepEqual(calls.filter((c) => !c.startsWith("GET")), []);
  } finally {
    restore();
    cleanup();
  }
});

test("đã có ảnh: hiện ảnh; 'Gỡ ảnh bìa' gọi DELETE rồi về bìa mặc định", async () => {
  const { calls, restore } = stub("https://r2.test/get/cu.png");
  try {
    const row = await moDanhSach();
    assert.equal(row.getByRole("img", { name: "Khoá Nâng Cao" }).getAttribute("src"), "https://r2.test/get/cu.png");
    await act(async () => { await userEvent.click(row.getByRole("button", { name: /Gỡ ảnh bìa/ })); });
    await waitFor(() => assert.ok(row.getByTestId("course-cover-default")));
    assert.ok(calls.includes("DELETE /v1/admin/courses/2/anh-bia"));
    assert.ok(row.getByText("Thêm ảnh bìa"));
  } finally {
    restore();
    cleanup();
  }
});

test("tên lớp dài xuống tối đa hai dòng thay vì bị cắt một dòng", async () => {
  const original = globalThis.fetch;
  const dai = "Cơ bản K1 — Lớp tối thứ Ba, thứ Năm của nhóm học viên khối văn phòng";
  globalThis.fetch = (async () => json({
    success: true, next_cursor: null,
    data: [{ ...course(null), open_cohorts: 1, cohorts: [{ id: "7", code: "K1", title: dai, status: "in_progress", delivery_mode: "live", capacity: 30, enrolled_count: 3 }] }],
  })) as typeof fetch;
  try {
    await act(async () => { render(<AdminCoursesCatalog />); });
    const ten = await waitFor(() => screen.getByText(new RegExp(dai)));
    assert.doesNotMatch(ten.className, /\btruncate\b/);
    assert.match(ten.className, /\bline-clamp-2\b/);
    assert.match(ten.className, /\bbreak-words\b/);
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});
