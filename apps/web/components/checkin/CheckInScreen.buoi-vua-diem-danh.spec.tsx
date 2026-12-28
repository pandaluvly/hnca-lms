/**
 * Màn check-in thành công hiện tên buổi và lớp vừa điểm danh (từ MỘT lời gọi chi tiết buổi, R-40, mang `cohort`) và nút
 * "Vào trang buổi học". API lỗi thì vẫn báo điểm danh thành công, chỉ thiếu phần tên/lớp/nút.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { screen, waitFor } from "@testing-library/react";
import { renderWithRouter } from "../../test/kit.js";
import { CheckInScreen } from "./CheckInScreen.js";

const SESSION_ID = 9;
const COHORT_ID = 12;
const LOP = { id: COHORT_ID, code: "K12", title: "HNCA Nâng Cao K12" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
const loi = (status = 500) => json({ success: false, error: { code: "INTERNAL", message: "…", details: null, correlation_id: "c" } }, status);

function detail(cohort: { id: number; code: string; title: string }) {
  return {
    id: SESSION_ID,
    cohort,
    session_date: "2026-10-27T12:00:00.000Z",
    duration_minutes: 90,
    end_time: "2026-10-27T13:30:00.000Z",
    status: "scheduled",
    is_released: true,
    lesson_progress: { status: "not_started", missing: [] },
    lesson: { id: 5, order_index: 5, title: "Buổi 5 — Prompt nâng cao", description: null },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    resources: [],
    assignment: null,
    recording: null,
    video: null,
    location: { name: "Phòng A", address: null, map_url: null },
  };
}

type Stub = { readonly detail?: "loi"; readonly cohort?: { id: number; code: string; title: string } };

function stub(opts: Stub = {}): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === `/v1/me/cohort-sessions/${SESSION_ID}/check-in`) {
      return json({ success: true, data: { status: "present", checked_in_at: "2026-10-27T12:05:00.000Z" } });
    }
    if (url === `/v1/me/cohort-sessions/${SESSION_ID}`) {
      return opts.detail === "loi" ? loi() : json({ success: true, data: detail(opts.cohort ?? LOP) });
    }
    return loi(404);
  }) as typeof fetch;
  return calls;
}

async function diemDanh() {
  window.history.pushState(null, "", `/check-in/${SESSION_ID}?t=abc`);
  renderWithRouter(<CheckInScreen sessionId={SESSION_ID} />);
  await waitFor(() => assert.ok(screen.getByText("Check-in thành công")));
}

test("CIB-1: thành công ⇒ hiện tên buổi, tên + mã lớp và nút 'Vào trang buổi học' tới đúng trang buổi, chỉ MỘT lời gọi chi tiết buổi", async () => {
  const calls = stub();
  await diemDanh();
  await waitFor(() => assert.ok(screen.getByText("Buổi 5 — Prompt nâng cao")));
  assert.ok(screen.getByText(/HNCA Nâng Cao K12 · Mã lớp: K12/));
  assert.equal(
    screen.getByRole("link", { name: "Vào trang buổi học" }).getAttribute("href"),
    `/lop-cua-toi/${COHORT_ID}/buoi/${SESSION_ID}`,
  );
  assert.deepEqual(
    calls.filter((u) => !u.endsWith("/check-in")),
    [`/v1/me/cohort-sessions/${SESSION_ID}`],
    "chỉ gọi chi tiết buổi, không tra ghi danh/lịch từng lớp",
  );
});

test("CIB-2: buổi học bù ⇒ lớp và link theo `cohort` của response (lớp gốc), không suy từ danh sách ghi danh", async () => {
  const calls = stub({ cohort: { id: 5, code: "K05", title: "HNCA Cơ Bản K05" } });
  await diemDanh();
  await waitFor(() => assert.ok(screen.getByText(/HNCA Cơ Bản K05 · Mã lớp: K05/)));
  assert.equal(screen.getByRole("link", { name: "Vào trang buổi học" }).getAttribute("href"), `/lop-cua-toi/5/buoi/${SESSION_ID}`);
  assert.equal(calls.filter((u) => u.startsWith("/v1/me/enrollments") || u.startsWith("/v1/me/cohorts/")).length, 0);
});

test("CIB-3: API chi tiết buổi lỗi ⇒ vẫn báo thành công, ẩn tên buổi, lớp và nút; lối ra 'Quay về khoá học' còn", async () => {
  const calls = stub({ detail: "loi" });
  await diemDanh();
  await waitFor(() => assert.ok(calls.includes(`/v1/me/cohort-sessions/${SESSION_ID}`)));
  assert.ok(screen.getByText(/Có mặt đúng giờ/));
  assert.ok(screen.queryAllByText("Buổi 5 — Prompt nâng cao").length === 0);
  assert.ok(screen.queryAllByText(/Mã lớp:/).length === 0);
  assert.ok(screen.queryAllByRole("link", { name: "Vào trang buổi học" }).length === 0);
  assert.equal(screen.getByRole("link", { name: "Quay về khoá học" }).getAttribute("href"), "/lop-cua-toi");
});
