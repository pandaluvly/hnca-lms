/**
 * `/buoi/[sessionId]` — link ngắn của thư và tin Zalo nhắc lịch cũ chuyển tới trang buổi trong đúng lớp.
 * Chạy đúng route thật dưới layout thật của shell; `fetch` giả trả theo URL.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import BuoiChuyenHuongPage from "./[sessionId]/page.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const loi = (status: number, code: string) => json({ success: false, error: { code, message: "x" } }, status);

function me(roles: string[]) {
  return { id: 1, email: "a@example.test", ho_ten: "Nguyễn An", avatar_url: null, sdt: null, roles };
}

function detail(cohortId: number) {
  return {
    id: 42,
    cohort: { id: cohortId, code: "K12", title: "HNCA K12" },
    session_date: "2026-09-14T13:00:00.000Z",
    duration_minutes: 120,
    end_time: "2026-09-14T15:00:00.000Z",
    status: "scheduled",
    is_released: false,
    lesson_progress: { status: "not_started", missing: [] },
    lesson: { id: 9, order_index: 5, title: "Bài", description: null },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    resources: [],
    assignment: null,
    recording: null,
    video: null,
    location: null,
  };
}

interface Cau { roles: string[]; chiTiet: () => Response }

async function render(cau: Cau, sessionId = "42") {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url === "/v1/me") return json({ success: true, data: me(cau.roles) });
    if (url.startsWith("/v1/me/cohort-sessions/")) return cau.chiTiet();
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  let calls!: ReturnType<typeof renderInShell>;
  await act(async () => {
    calls = renderInShell(
      <Suspense fallback={null}>
        <BuoiChuyenHuongPage params={Promise.resolve({ sessionId })} />
      </Suspense>,
      `/buoi/${sessionId}`,
    );
  });
  return { calls, urls };
}

test("học viên có ghi danh: chuyển tới /lop-cua-toi/<lớp của buổi>/buoi/<mã buổi>", async () => {
  const { calls, urls } = await render({ roles: ["student"], chiTiet: () => json({ success: true, data: detail(12) }) });
  await waitFor(() => assert.deepEqual(calls.replaced, ["/lop-cua-toi/12/buoi/42"]));
  assert.ok(urls.includes("/v1/me/cohort-sessions/42"));
  cleanup();
});

test("lớp lấy từ API chứ không từ URL: cùng mã buổi, lớp khác ⇒ đích khác (học bù về lớp gốc)", async () => {
  const { calls } = await render({ roles: ["student"], chiTiet: () => json({ success: true, data: detail(7) }) });
  await waitFor(() => assert.deepEqual(calls.replaced, ["/lop-cua-toi/7/buoi/42"]));
  cleanup();
});

test("không có ghi danh (404) và không phải staff ⇒ câu 'không tìm thấy', không chuyển trang", async () => {
  const { calls } = await render({ roles: ["student"], chiTiet: () => loi(404, "NOT_FOUND") });
  await waitFor(() => assert.ok(screen.getByText("Không tìm thấy buổi học này")));
  assert.ok(screen.getByRole("link", { name: "Về lớp của tôi" }));
  assert.deepEqual(calls.replaced, []);
  cleanup();
});

test("giảng viên không có ghi danh học viên (403) ⇒ về /giang-vien", async () => {
  const { calls } = await render({ roles: ["trainer"], chiTiet: () => loi(403, "FORBIDDEN") });
  await waitFor(() => assert.deepEqual(calls.replaced, ["/giang-vien"]));
  cleanup();
});

test("quản trị không có ghi danh ⇒ về /quan-tri", async () => {
  const { calls } = await render({ roles: ["academic_admin"], chiTiet: () => loi(403, "FORBIDDEN") });
  await waitFor(() => assert.deepEqual(calls.replaced, ["/quan-tri"]));
  cleanup();
});

test("mã buổi sai dạng ⇒ không gọi API chi tiết buổi, hiện 'không tìm thấy'", async () => {
  const { calls, urls } = await render({ roles: ["student"], chiTiet: () => json({ success: true, data: detail(12) }) }, "abc");
  await waitFor(() => assert.ok(screen.getByText("Không tìm thấy buổi học này")));
  assert.equal(urls.some((u) => u.startsWith("/v1/me/cohort-sessions/")), false);
  assert.deepEqual(calls.replaced, []);
  cleanup();
});

test("chưa đăng nhập (401) ⇒ về /dang-nhap kèm đường quay lại đúng /buoi/<mã>", async () => {
  const { calls } = await render({ roles: ["student"], chiTiet: () => loi(401, "UNAUTHORIZED") });
  await waitFor(() => assert.deepEqual(calls.replaced, ["/dang-nhap?next=%2Fbuoi%2F42"]));
  cleanup();
});

test("lỗi máy chủ (500) ⇒ báo lỗi có nút Thử lại, không chuyển trang", async () => {
  const { calls } = await render({ roles: ["student"], chiTiet: () => loi(500, "INTERNAL") });
  await waitFor(() => assert.ok(screen.getByRole("button", { name: "Thử lại" })));
  assert.deepEqual(calls.replaced, []);
  cleanup();
});
