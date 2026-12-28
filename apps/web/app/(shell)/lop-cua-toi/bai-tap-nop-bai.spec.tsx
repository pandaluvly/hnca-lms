/**
 * `/lop-cua-toi/[cohortId]/bai-tap/[assignmentId]` — trang nộp bài riêng (`.ai/DC-redesign-phase4.md`
 * §4.1). Spec nằm ngoài thư mục `[...]` vì `tsx --test` đọc đường dẫn file spec như glob (xem
 * docstring `lop-cua-toi.spec.tsx`).
 *
 * Khoá: đủ khối (H1), lịch sử nộp gọn (§17.4), hai ca 404 (H4), nộp thành công qua route mới, và
 * thẻ bài tập trên trang buổi trỏ sang route này (§4.2), trạng thái đứng trước đề (§17.3).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { markupOf, renderInShell } from "../../../test/kit.js";
import { patchProseMirrorRangeRects } from "../../../components/course/tiptap-test-polyfill.js";
import AssignmentSubmitPage from "./[cohortId]/bai-tap/[assignmentId]/page.js";
import SessionDetailPage from "./[cohortId]/buoi/[sessionId]/page.js";

patchProseMirrorRangeRects();

const TZ = "Asia/Ho_Chi_Minh";
const COHORT_ID = 12;
const ASSIGNMENT_ID = 501;
const SESSION_ID = 9;
const ME = { id: 1, email: "hocvien@example.test", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"] };

function enrollment(cohortId: number) {
  return {
    id: 1,
    status: "active",
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: "2026-09-01T00:00:00.000Z",
    cohort: {
      id: cohortId,
      code: "K01",
      title: "HNCA Nâng Cao K01",
      status: "in_progress",
      delivery_mode: "live",
      start_date: "2026-09-01",
      timezone: TZ,
      course: { id: 1, slug: "hnca", title: "HNCA" },
    },
    progress: { lessons_total: 9, lessons_completed: 4, assignments_total: 4, assignments_passed: 3 },
  };
}

interface LatestSubmission {
  readonly id: number;
  readonly attempt_no: number;
  readonly status: string;
  readonly submitted_at: string;
  readonly is_late: boolean;
}

function myAssignment(assignmentId: number, cohortId: number = COHORT_ID) {
  return {
    assignment_id: assignmentId,
    title: "Bài về nhà buổi 5",
    max_attempts: 3,
    cohort_id: cohortId,
    session_id: SESSION_ID,
    deadline: "2026-09-20T17:00:00.000Z",
    is_overdue: false,
    latest_submission: null as LatestSubmission | null,
    attempts_used: 0,
    attempts_remaining: 3,
  };
}

function detail(assignmentId: number) {
  return {
    id: SESSION_ID,
    cohort: { id: 12, code: "K12", title: "HNCA Nâng Cao K12" },
    session_date: "2026-09-14T13:00:00.000Z",
    duration_minutes: 120,
    end_time: "2026-09-14T15:00:00.000Z",
    status: "scheduled",
    is_released: true,
    lesson_progress: { status: "not_started", missing: ["video"] },
    lesson: { id: 9, order_index: 5, title: "Prompt nâng cao", description: "Mô tả" },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    resources: [],
    assignment: {
      id: assignmentId,
      title: "Bài về nhà buổi 5",
      prompt_markdown: "Viết một đoạn văn ngắn.",
      max_attempts: 3,
      deadline: "2026-09-20T17:00:00.000Z",
    },
    recording: null,
    video: null,
    location: null,
  };
}

function submission(id: number, attemptNo: number) {
  return {
    id,
    attempt_no: attemptNo,
    status: "needs_revision",
    submission_text: `bài lần ${attemptNo}`,
    external_url: null,
    files: [],
    is_late: false,
    submitted_at: "2026-09-15T10:00:00.000Z",
    review: null,
  };
}

interface Opts {
  readonly r05: ReadonlyArray<ReturnType<typeof myAssignment>>;
  readonly sessionAssignmentId?: number;
  readonly history?: () => unknown[];
  readonly r05Status?: number;
}

function stubNet(opts: Opts) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/enrollments")) {
      return json({ success: true, next_cursor: null, data: [enrollment(COHORT_ID)] });
    }
    if (url.startsWith("/v1/me/assignments?")) {
      if (opts.r05Status !== undefined) {
        return json({ success: false, error: { code: "INTERNAL_ERROR", message: "lỗi" } }, opts.r05Status);
      }
      return json({ success: true, next_cursor: null, data: opts.r05 });
    }
    if (url.startsWith("/v1/me/cohort-sessions/")) {
      return json({ success: true, data: detail(opts.sessionAssignmentId ?? ASSIGNMENT_ID) });
    }
    if (url === "/v1/me") return json({ success: true, data: ME });
    if (url.startsWith("/v1/me/notifications")) {
      return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
    }
    if (url.includes("/draft")) return json({ success: true, data: null });
    if (url.startsWith(`/v1/me/assignments/${ASSIGNMENT_ID}/submissions`)) {
      return json({ success: true, next_cursor: null, data: opts.history?.() ?? [] });
    }
    if (method === "POST" && url === `/v1/assignments/${ASSIGNMENT_ID}/submissions`) {
      return json({
        success: true,
        data: { submissionId: "9", attemptNo: 1, status: "submitted", isLate: false, submittedAt: "2026-09-15T10:00:00.000Z" },
      });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return calls;
}

async function renderPage(cohortId = COHORT_ID, assignmentId = ASSIGNMENT_ID) {
  const params = Promise.resolve({ cohortId: String(cohortId), assignmentId: String(assignmentId) });
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <AssignmentSubmitPage params={params} />
      </Suspense>,
    );
  });
}

test("trang nộp bài: đủ khối — quay lại buổi, tiêu đề, yêu cầu, hạn + lượt, ô soạn, link, tệp, nút nộp", async () => {
  stubNet({ r05: [myAssignment(ASSIGNMENT_ID)] });
  await renderPage();
  const h1 = await waitFor(() => screen.getByRole("heading", { level: 1, name: "Bài về nhà buổi 5" }));
  assert.ok(h1);
  const back = screen.getByRole("link", { name: "← Buổi 5" });
  assert.equal(back.getAttribute("href"), `/lop-cua-toi/${COHORT_ID}/buoi/${SESSION_ID}`);
  assert.ok(screen.getByRole("heading", { level: 2, name: "Yêu cầu" }));
  await waitFor(() => assert.ok(screen.getByText("Viết một đoạn văn ngắn.")));
  const body = document.body.textContent ?? "";
  assert.match(body, /Hạn nộp:/);
  assert.match(body, /Còn 3\/3 lượt nộp/);
  await waitFor(() => assert.ok(screen.getByLabelText("Nội dung bài làm")));
  assert.ok(screen.getByLabelText("Link bài làm"));
  assert.ok(screen.getByLabelText("Chọn file bài làm"));
  assert.ok(screen.getByRole("button", { name: /Nộp bài/ }));
});

test("trang nộp bài: lịch sử nộp gọn — 'N lần nộp' + 'Xem' trong <details> đóng sẵn", async () => {
  stubNet({ r05: [myAssignment(ASSIGNMENT_ID)], history: () => [submission(2, 2), submission(1, 1)] });
  await renderPage();
  await waitFor(() => assert.ok(screen.getByText("2 lần nộp")));
  const details = screen.getByText("2 lần nộp").closest("details");
  assert.ok(details !== null);
  assert.equal(details.open, false);
  assert.ok(screen.getByText("Xem"));
});

test("404: cohortId trong URL không khớp lớp nào đã ghi danh ⇒ 'Không tìm thấy', không gọi R-05 hay chi tiết buổi", async () => {
  const calls = stubNet({ r05: [myAssignment(ASSIGNMENT_ID)] });
  await renderPage(99);
  await waitFor(() => assert.ok(screen.getByText("Không tìm thấy bài tập này")));
  assert.equal(calls.some((c) => c.url.startsWith("/v1/me/assignments")), false);
  assert.equal(calls.some((c) => c.url.startsWith("/v1/me/cohort-sessions/")), false);
  assert.equal(screen.queryByLabelText("Chọn file bài làm"), null);
});

test("404: assignmentId không nằm trong bài tập của lớp (R-05) ⇒ 'Không tìm thấy', không mở chi tiết buổi nào", async () => {
  const calls = stubNet({ r05: [myAssignment(777)] });
  await renderPage();
  await waitFor(() => assert.ok(screen.getByText("Không tìm thấy bài tập này")));
  assert.equal(calls.some((c) => c.url.startsWith("/v1/me/cohort-sessions/")), false);
  assert.equal(screen.queryByLabelText("Chọn file bài làm"), null);
});

test("404: R-05 có đúng assignment_id nhưng cohort_id KHÁC lớp trong URL ⇒ 'Không tìm thấy', không mở chi tiết buổi", async () => {
  const calls = stubNet({ r05: [myAssignment(ASSIGNMENT_ID, 99)] });
  await renderPage();
  await waitFor(() => assert.ok(screen.getByText("Không tìm thấy bài tập này")));
  assert.equal(calls.some((c) => c.url.startsWith("/v1/me/cohort-sessions/")), false);
  assert.equal(screen.queryByLabelText("Chọn file bài làm"), null);
});

test("404: chi tiết buổi trả assignment KHÁC id trong URL ⇒ 'Không tìm thấy', không dựng form nộp", async () => {
  stubNet({ r05: [myAssignment(ASSIGNMENT_ID)], sessionAssignmentId: 888 });
  await renderPage();
  await waitFor(() => assert.ok(screen.getByText("Không tìm thấy bài tập này")));
  assert.equal(screen.queryByLabelText("Chọn file bài làm"), null);
});

test("nộp bằng chữ trên route mới ⇒ POST đúng endpoint kèm cohort_id, lịch sử tải lại", async () => {
  let luot = 0;
  const calls = stubNet({
    r05: [myAssignment(ASSIGNMENT_ID)],
    history: () => {
      luot += 1;
      return luot === 1 ? [] : [{ ...submission(9, 1), status: "submitted" }];
    },
  });
  await renderPage();
  await waitFor(() => assert.ok(screen.getByText("Chưa nộp lần nào.")));
  const box = await waitFor(() => screen.getByLabelText("Nội dung bài làm"));
  await act(async () => {
    await userEvent.type(box, "bài làm");
  });
  await act(async () => {
    await userEvent.click(screen.getByRole("button", { name: /Nộp bài/ }));
  });
  await waitFor(() => assert.ok(screen.getByText("1 lần nộp")));
  const posts = calls.filter((c) => c.method === "POST" && c.url === `/v1/assignments/${ASSIGNMENT_ID}/submissions`);
  assert.equal(posts.length, 1);
  assert.equal((posts[0]?.body as { cohort_id?: number }).cohort_id, COHORT_ID);
});

async function renderSession() {
  const params = Promise.resolve({ cohortId: String(COHORT_ID), sessionId: String(SESSION_ID) });
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <SessionDetailPage params={params} />
      </Suspense>,
    );
  });
}

test("trang buổi: thẻ bài tập (tên, hạn, trạng thái, lượt) + nút 'Làm bài' → trang nộp bài; không có đề hay ô soạn", async () => {
  const calls = stubNet({ r05: [myAssignment(ASSIGNMENT_ID)] });
  await renderSession();
  const link = await waitFor(() => screen.getByRole("link", { name: "Làm bài" }));
  assert.equal(link.getAttribute("href"), `/lop-cua-toi/${COHORT_ID}/bai-tap/${ASSIGNMENT_ID}`);
  const card = screen.getByTestId("session-assignment-card");
  const text = card.textContent ?? "";
  assert.match(text, /Bài về nhà buổi 5/);
  assert.match(text, /Hạn nộp:/);
  assert.match(text, /Chưa nộp/);
  assert.match(text, /Còn 3\/3 lượt nộp/);
  assert.equal(screen.queryByText("Viết một đoạn văn ngắn."), null);
  assert.equal(screen.queryByLabelText("Chọn file bài làm"), null);
  assert.equal(screen.queryByLabelText("Nội dung bài làm"), null);
  assert.equal(calls.some((c) => c.url.includes("/draft") || c.url.includes("/submissions")), false);
});

test("trang buổi: đã nộp ít nhất một lượt ⇒ nút 'Xem bài nộp', trạng thái và số lượt theo R-05", async () => {
  stubNet({
    r05: [
      {
        ...myAssignment(ASSIGNMENT_ID),
        latest_submission: { id: 3, attempt_no: 1, status: "needs_revision", submitted_at: "2026-09-15T10:00:00.000Z", is_late: false },
        attempts_used: 1,
        attempts_remaining: 2,
      },
    ],
  });
  await renderSession();
  const link = await waitFor(() => screen.getByRole("link", { name: "Xem bài nộp" }));
  assert.equal(link.getAttribute("href"), `/lop-cua-toi/${COHORT_ID}/bai-tap/${ASSIGNMENT_ID}`);
  const text = screen.getByTestId("session-assignment-card").textContent ?? "";
  assert.match(text, /Cần nộp lại/);
  assert.match(text, /Còn 2\/3 lượt nộp/);
  assert.equal(screen.queryByRole("link", { name: "Làm bài" }), null);
});

test("trang buổi: R-05 lỗi 500 ⇒ trang vẫn hiện, thẻ còn tên + nút 'Làm bài', không có trạng thái", async () => {
  stubNet({ r05: [], r05Status: 500 });
  await renderSession();
  const link = await waitFor(() => screen.getByRole("link", { name: "Làm bài" }));
  assert.equal(link.getAttribute("href"), `/lop-cua-toi/${COHORT_ID}/bai-tap/${ASSIGNMENT_ID}`);
  const text = screen.getByTestId("session-assignment-card").textContent ?? "";
  assert.match(text, /Bài về nhà buổi 5/);
  assert.doesNotMatch(text, /lượt nộp/);
});

test("trang nộp bài (§17.3): hạn nộp + trạng thái đứng TRƯỚC đề bài", async () => {
  stubNet({ r05: [myAssignment(ASSIGNMENT_ID)], history: () => [submission(1, 1)] });
  await renderPage();
  const prompt = await waitFor(() => screen.getByText("Viết một đoạn văn ngắn."));
  const status = await waitFor(() => screen.getByTestId("assignment-status"));
  assert.match(status.textContent ?? "", /Cần nộp lại/);
  assert.match(status.textContent ?? "", /Hạn nộp:.*Còn 2\/3 lượt nộp/);
  assert.ok(status.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING);
});

function graded(id: number, attemptNo: number, status: string, score: string | null, feedback: string) {
  return {
    ...submission(id, attemptNo),
    status,
    review: {
      status,
      score,
      feedback_text: feedback,
      reviewed_at: "2026-09-16T10:00:00.000Z",
      reviewer: { ho_ten: "Cô Lan" },
    },
  };
}

test("trang nộp bài: bài đã chấm ⇒ điểm + nhận xét của lần chấm MỚI NHẤT hiện ở đầu trang, ngoài <details> lịch sử", async () => {
  stubNet({
    r05: [myAssignment(ASSIGNMENT_ID)],
    history: () => [
      { ...submission(3, 3), status: "submitted" },
      graded(2, 2, "needs_revision", "6.50", "Thiếu ví dụ cụ thể."),
      graded(1, 1, "needs_revision", "4.00", "Nhận xét lần một."),
    ],
  });
  await renderPage();
  const box = await waitFor(() => screen.getByTestId("latest-review"));
  const text = box.textContent ?? "";
  assert.match(text, /Thiếu ví dụ cụ thể\./);
  assert.match(text, /Điểm: 6\.5(?!\d)/);
  assert.doesNotMatch(text, /6\.50/);
  assert.match(text, /Cô Lan/);
  assert.match(text, /Lần 2/);
  assert.doesNotMatch(text, /Nhận xét lần một/);
  assert.ok(box.closest("details") === null);
  const prompt = screen.getByText("Viết một đoạn văn ngắn.");
  assert.ok(box.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING);
  const history = screen.getByText("3 lần nộp").closest("details");
  assert.ok(history !== null);
  assert.equal(history.open, false);
});

test("trang nộp bài: điểm nguyên hiện '9', không '9.00' — cả khối kết quả lẫn lịch sử nộp", async () => {
  stubNet({ r05: [myAssignment(ASSIGNMENT_ID)], history: () => [graded(1, 1, "passed", "9.00", "Tốt lắm.")] });
  await renderPage();
  const box = await waitFor(() => screen.getByTestId("latest-review"));
  assert.match(box.textContent ?? "", /Điểm: 9(?![.\d])/);
  const history = screen.getByText("1 lần nộp").closest("details")!;
  assert.match(history.textContent ?? "", /Điểm: 9 · Tốt lắm\./);
  assert.doesNotMatch(document.body.textContent ?? "", /9\.00/);
});

test("trang nộp bài: bài đã Đạt ⇒ dòng hạn không kèm 'Còn N/M lượt nộp'", async () => {
  stubNet({ r05: [myAssignment(ASSIGNMENT_ID)], history: () => [graded(1, 1, "passed", "9.00", "Tốt lắm.")] });
  await renderPage();
  const status = await waitFor(() => screen.getByTestId("assignment-status"));
  await waitFor(() => assert.ok(screen.getByText("Bài này đã đạt — không nộp thêm.")));
  assert.match(status.textContent ?? "", /Hạn nộp:/);
  assert.doesNotMatch(status.textContent ?? "", /lượt nộp/);
});

function summaryPassed() {
  return {
    ...myAssignment(ASSIGNMENT_ID),
    latest_submission: { id: 1, attempt_no: 1, status: "passed", submitted_at: "2026-09-15T10:00:00.000Z", is_late: false },
    attempts_used: 1,
    attempts_remaining: 2,
  };
}

test("trang buổi: bài đã Đạt ⇒ thẻ bài tập không ghi 'Còn N/M lượt nộp'", async () => {
  stubNet({ r05: [summaryPassed()] });
  await renderSession();
  await waitFor(() => assert.ok(screen.getByRole("link", { name: "Xem bài nộp" })));
  assert.doesNotMatch(screen.getByTestId("session-assignment-card").textContent ?? "", /lượt nộp/);
});

test("trang buổi: bài chưa Đạt ⇒ thẻ bài tập vẫn ghi 'Còn 3/3 lượt nộp'", async () => {
  stubNet({ r05: [myAssignment(ASSIGNMENT_ID)] });
  await renderSession();
  await waitFor(() => assert.match(screen.getByTestId("session-assignment-card").textContent ?? "", /Còn 3\/3 lượt nộp/));
});

test("trang nộp bài: thứ tự thao tác — soạn bài, link, chọn file, rồi hàng Lưu nháp + Nộp bài ở cuối", async () => {
  stubNet({ r05: [myAssignment(ASSIGNMENT_ID)] });
  await renderPage();
  const nop = await waitFor(() => screen.getByRole("button", { name: "Nộp bài" }));
  const luuNhap = screen.getByRole("button", { name: "Lưu nháp" });
  const link = screen.getByRole("textbox", { name: "Link bài làm" });
  const file = screen.getByLabelText("Chọn file bài làm");
  const sau = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  assert.ok(sau(link, luuNhap), "Lưu nháp đứng sau ô link");
  assert.ok(sau(file, luuNhap), "Lưu nháp đứng sau ô chọn file");
  assert.equal(luuNhap.parentElement, nop.parentElement, "Lưu nháp và Nộp bài cùng một hàng");
});

test("trang nộp bài: chưa có lần nào được chấm ⇒ không có khối kết quả chấm", async () => {
  stubNet({ r05: [myAssignment(ASSIGNMENT_ID)], history: () => [{ ...submission(1, 1), status: "submitted" }] });
  await renderPage();
  await waitFor(() => assert.ok(screen.getByText("1 lần nộp")));
  assert.ok(screen.queryByTestId("latest-review") === null);
});

test("trang nộp bài: bài đã Đạt ⇒ không dựng form nộp, thay bằng trạng thái 'đã đạt'", async () => {
  stubNet({ r05: [myAssignment(ASSIGNMENT_ID)], history: () => [graded(1, 1, "passed", "9.00", "Tốt lắm.")] });
  await renderPage();
  const done = await waitFor(() => screen.getByText("Bài này đã đạt — không nộp thêm."));
  assert.ok(done);
  assert.ok(screen.queryByRole("button", { name: /Nộp bài|Nộp lại/ }) === null);
  assert.ok(screen.queryByRole("button", { name: "Lưu nháp" }) === null);
  assert.ok(screen.queryByLabelText("Link bài làm") === null);
  assert.ok(screen.queryByLabelText("Chọn file bài làm") === null);
  assert.ok(screen.queryByLabelText("Nội dung bài làm") === null);
  assert.ok(screen.queryByRole("heading", { level: 3, name: "Nộp bài" }) === null);
});

test("Thẻ đầu trang: trang nộp bài và trang buổi dùng cùng Breadcrumb (vùng chạm ≥ 44) trong thẻ, h1 không icon", async () => {
  stubNet({ r05: [myAssignment(ASSIGNMENT_ID)] });
  await renderPage();
  const h1 = await waitFor(() => screen.getByRole("heading", { level: 1, name: "Bài về nhà buổi 5" }));
  assert.equal(h1.querySelectorAll("svg").length, 0);
  const lienKet = within(h1.closest("section")!).getByRole("link", { name: /^← / });
  assert.equal(markupOf(lienKet), '<a class="mb-1 inline-flex min-h-11 min-w-11 items-center justify-center kieu-label text-primary" href="/lop-cua-toi/12/buoi/9">← Buổi 5</a>');
  cleanup();

  stubNet({ r05: [myAssignment(ASSIGNMENT_ID)] });
  await renderSession();
  await waitFor(() => screen.getByRole("link", { name: "Làm bài" }));
  assert.equal(markupOf(screen.getByRole("link", { name: /^← / })), '<a class="mb-1 inline-flex min-h-11 min-w-11 items-center justify-center kieu-label text-primary" href="/lop-cua-toi/12/lich-hoc">← Lịch học</a>');
});
