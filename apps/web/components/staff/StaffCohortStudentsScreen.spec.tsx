import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderWithRouter } from "../../test/kit.js";
import { StaffCohortStudentsScreen } from "./StaffCohortStudentsScreen.js";

function progress(deadline: string | null, isOverdue: boolean) {
  return {
    pending_review_count: 0,
    students_missing_count: 1,
    assignments: [{
      assignment_id: "11", title: "Bài tự học", session_id: "21", session_date: "2026-09-14T13:00:00.000Z",
      deadline, is_overdue: isOverdue,
      counts: { submitted: 0, needs_revision: 0, passed: 0, not_submitted: 1 },
      missing: [{ user_id: "31", ho_ten: "Học viên A" }],
    }],
    students: [{ user_id: "31", enrollment_id: "71", ho_ten: "Học viên A", enrollment_status: "active", attended_count: 2, passed_count: 1, missing_overdue_count: 0, manual_lessons: [] as Array<{ lesson_id: string; title: string; status: "not_started" | "in_progress" | "completed" }> }],
  };
}

const COHORTS = [{ id: "12", code: "K12", title: "Lớp 12", status: "active", start_date: "2026-09-14", end_date: null, timezone: "Asia/Ho_Chi_Minh", capacity: 30, enrolled_count: 1, my_role: "trainer", delivery_mode: "live", self_paced_pace_days: null }];

function stubNet(data = progress(null, false), cohorts: { status: number; data: unknown[] } = { status: 200, data: COHORTS }) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/v1/staff/cohorts") {
      return new Response(JSON.stringify({ success: cohorts.status === 200, next_cursor: null, data: cohorts.data }), { status: cohorts.status, headers: { "Content-Type": "application/json" } });
    }
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "gv@hnca.vn", ho_ten: "Cô A", avatar_url: null, sdt: null, roles: ["trainer"] } });
    if (url === "/v1/staff/cohorts/12/progress") return json({ success: true, data });
    if (url.startsWith("/v1/me/notifications")) return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
    throw new Error(`unexpected request ${url}`);
  }) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

test("C-T4: roster dùng students + missing và lớp tự học không tự hiện hạn/quá hạn", async () => {
  const restore = stubNet();
  try {
    renderWithRouter(<StaffCohortStudentsScreen cohortId="12" />);
    await waitFor(() => assert.ok(screen.getAllByText("Học viên A").length > 0));
    assert.ok(Array.from(document.querySelectorAll("li")).some((item) => item.textContent?.includes("Bài tự học")));
    assert.equal(screen.queryByText(/Quá hạn/), null);
    assert.equal(screen.queryByText(/Hạn:/), null);
  } finally {
    restore();
    cleanup();
  }
});

test("Thẻ đầu trang: link quay lại '← Lịch buổi' về trang lớp, rồi eyebrow tên lớp, rồi h1 'Học viên'", async () => {
  const restore = stubNet();
  try {
    renderWithRouter(<StaffCohortStudentsScreen cohortId="12" />);
    await waitFor(() => assert.ok(screen.getByText("K12 · Lớp 12")));
    const main = screen.getByRole("main");
    const back = within(main).getByRole("link", { name: "← Lịch buổi" });
    assert.equal(back.getAttribute("href"), "/giang-vien/12");
    const h1 = within(main).getByRole("heading", { level: 1, name: "Học viên" });
    assert.ok(back.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING);
    const eyebrow = within(main).getByText("K12 · Lớp 12");
    assert.match(eyebrow.className, /kieu-label-sm uppercase/);
    assert.ok(back.compareDocumentPosition(eyebrow) & Node.DOCUMENT_POSITION_FOLLOWING, "eyebrow dưới link quay lại");
    assert.ok(eyebrow.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING, "eyebrow trên h1");
    assert.ok(h1.parentElement === eyebrow.parentElement, "cùng một Thẻ đầu trang");
    assert.equal(h1.parentElement?.getAttribute("data-variant"), "thuong");
    assert.doesNotMatch(main.textContent ?? "", /‹/);
  } finally {
    restore();
    cleanup();
  }
});

test("tên lớp truyền sẵn ⇒ dùng luôn, không gọi lại danh sách lớp", async () => {
  const calls: string[] = [];
  const restore = stubNet();
  const stubbed = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(String(input));
    return stubbed(input, init);
  }) as typeof fetch;
  try {
    renderWithRouter(<StaffCohortStudentsScreen cohortId="12" cohortLabel="K12 · Lớp mười hai" />);
    await waitFor(() => assert.ok(screen.getByText("K12 · Lớp mười hai")));
    assert.equal(calls.includes("/v1/staff/cohorts"), false);
  } finally {
    restore();
    cleanup();
  }
});

test("danh sách lớp lỗi ⇒ trang học viên vẫn hiện, chỉ thiếu dòng tên lớp", async () => {
  const restore = stubNet(progress(null, false), { status: 500, data: [] });
  try {
    renderWithRouter(<StaffCohortStudentsScreen cohortId="12" />);
    await waitFor(() => assert.ok(screen.getAllByText("Học viên A").length > 0));
    const h1 = screen.getByRole("heading", { level: 1, name: "Học viên" });
    assert.notEqual(h1.nextElementSibling?.tagName, "P");
  } finally {
    restore();
    cleanup();
  }
});

test("học viên đã nộp đủ ⇒ thẻ mobile chỉ ghi 'Đã nộp đủ bài.', không kèm nhãn 'Bài chưa nộp'", async () => {
  const data = progress(null, false);
  data.assignments[0]!.missing = [];
  const restore = stubNet(data);
  try {
    renderWithRouter(<StaffCohortStudentsScreen cohortId="12" />);
    const card = await waitFor(() => screen.getByRole("heading", { level: 2, name: "Học viên A" }).closest("article")!);
    assert.match(card.textContent ?? "", /Đã nộp đủ bài\./);
    assert.doesNotMatch(card.textContent ?? "", /Bài chưa nộp/);
  } finally {
    restore();
    cleanup();
  }
});

test("học viên còn bài chưa nộp ⇒ thẻ mobile có nhãn 'Bài chưa nộp' và tên bài", async () => {
  const restore = stubNet();
  try {
    renderWithRouter(<StaffCohortStudentsScreen cohortId="12" />);
    const card = await waitFor(() => screen.getByRole("heading", { level: 2, name: "Học viên A" }).closest("article")!);
    assert.match(card.textContent ?? "", /Bài chưa nộp/);
    assert.match(card.textContent ?? "", /Bài tự học/);
  } finally {
    restore();
    cleanup();
  }
});

test("T5: chỉ bài manual chưa hoàn thành hiện nút, click gửi đúng route và khoá nút khi đang gửi", async () => {
  const data = progress(null, false);
  data.students[0]!.manual_lessons = [
    { lesson_id: "41", title: "Thực hành", status: "not_started" as const },
    { lesson_id: "42", title: "Đã xong", status: "completed" as const },
  ];
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let resolveCompletion: ((response: Response) => void) | undefined;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } }));
    if (url === "/v1/staff/cohorts") return json({ success: true, next_cursor: null, data: COHORTS });
    if (url === "/v1/staff/cohorts/12/progress") return json({ success: true, data });
    if (url === "/v1/me" || url.startsWith("/v1/me/notifications")) return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
    if (url === "/v1/cohorts/12/lessons/41/progress/71/complete") {
      return new Promise<Response>((resolve) => { resolveCompletion = resolve; });
    }
    throw new Error(`unexpected request ${url}`);
  }) as typeof fetch;
  try {
    renderWithRouter(<StaffCohortStudentsScreen cohortId="12" />);
    const button = await screen.findByRole("button", { name: "Đánh dấu đã học: Học viên A — Thực hành" });
    assert.ok(screen.queryByRole("button", { name: /Đã xong/ }) === null, "bài đã completed không có nút");
    button.click();
    await waitFor(() => assert.equal(button.hasAttribute("disabled"), true));
    const completion = calls.find((call) => call.url === "/v1/cohorts/12/lessons/41/progress/71/complete");
    assert.equal(completion?.init?.method, "POST");
    assert.equal(completion?.init?.body, undefined);
    resolveCompletion?.(new Response(JSON.stringify({ success: true, data: { status: "completed", completed_at: "2026-10-06T00:00:00.000Z" } }), { headers: { "Content-Type": "application/json" } }));
    await waitFor(() => assert.equal(button.hasAttribute("disabled"), false));
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

async function hanHienTrenMan(deadline: string): Promise<string> {
  const restore = stubNet(progress(deadline, false));
  try {
    renderWithRouter(<StaffCohortStudentsScreen cohortId="12" />);
    const card = await waitFor(() => screen.getByRole("heading", { level: 2, name: "Học viên A" }).closest("article")!);
    return card.textContent ?? "";
  } finally {
    restore();
    cleanup();
  }
}

test("hạn nộp in theo giờ Việt Nam kèm thứ, ngày/tháng/năm — không in dạng ISO", async () => {
  const text = await hanHienTrenMan("2026-10-28T16:59:59.000Z");
  assert.match(text, /Hạn: 23:59 · Thứ Tư, 28\/10\/2026/);
  assert.doesNotMatch(text, /2026-10-28/);
});

test("hạn nộp sát nửa đêm UTC: sang ngày kế theo giờ Việt Nam, không lấy ngày UTC", async () => {
  const text = await hanHienTrenMan("2026-10-28T18:30:00.000Z");
  assert.match(text, /Hạn: 01:30 · Thứ Năm, 29\/10\/2026/);
  assert.doesNotMatch(text, /28\/10\/2026/);
});

test("hạn nộp cuối năm: 31/12 lúc 23:30 UTC là 01/01 năm sau theo giờ Việt Nam", async () => {
  const text = await hanHienTrenMan("2026-12-31T23:30:00.000Z");
  assert.match(text, /Hạn: 06:30 · Thứ Sáu, 01\/01\/2027/);
});

test("hạn nộp không phải thời điểm hợp lệ ⇒ trang vẫn hiện, giữ nguyên chuỗi, không ném lỗi", async () => {
  const text = await hanHienTrenMan("khong-phai-ngay");
  assert.match(text, /Hạn: khong-phai-ngay/);
});
