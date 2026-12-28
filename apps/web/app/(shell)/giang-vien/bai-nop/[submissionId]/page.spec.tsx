import assert from "node:assert/strict";
import test from "node:test";
import userEvent from "@testing-library/user-event";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderWithRouter } from "../../../../../test/kit.js";
import { StaffSubmissionReview } from "../../../../../components/staff/StaffSubmissionReview.js";

function detail(over: Record<string, unknown> = {}) {
  return {
    id: "501", status: "submitted", attempt_no: 2, is_late: false, submitted_at: "2026-09-14T13:00:00.000Z",
    submission_text: "<img src=x onerror=alert(1)>", external_url: "javascript:alert(1)", link_access_unverified: false,
    files: [{ file_name: "bai.pdf", size_bytes: 123, download_url: "https://example.test/bai.pdf", expires_at: "2026-09-15T13:00:00.000Z" }],
    review: null, assignment: { id: "11", title: "Bài tập 1", prompt_markdown: "Đề bài", max_score: "10.00", passing_score: "5.00", max_attempts: 2 },
    cohort: { id: "12", code: "K12", title: "Lớp 12" }, session: null, student: { user_id: "31", ho_ten: "Học viên A" },
    history: [{ id: "499", attempt_no: 1, status: "needs_revision", submission_text: "Bài cũ", external_url: null, link_access_unverified: false, files: [], is_late: false, submitted_at: "2026-09-13T13:00:00.000Z", review: { status: "needs_revision", score: null, feedback_text: "Làm lại phần 2", reviewed_at: "2026-09-13T14:00:00.000Z", reviewer_ho_ten: "Cô B" } }],
    can_review: true, ...over,
  };
}

function queueSubmission(id: string, submittedAt: string) {
  return { id, status: "submitted", attempt_no: 1, is_late: false, submitted_at: submittedAt, assignment: { id: "11", title: `Bài ${id}` }, session: null, student: { user_id: `u-${id}`, ho_ten: `Học viên ${id}` } };
}

const BAN_SOI = {
  tom_tat: "Bài lập bảng doanh thu ba tháng.",
  doi_chieu_de: [{ yeu_cau: "Có biểu đồ", nhan_xet: "thieu", dan_chung: "Tệp 1 không có biểu đồ" }],
  diem_manh: ["Số liệu rõ ràng"],
  can_xem_lai: ["Tháng 3 cộng sai"],
  goi_y_nhan_xet: ["Nhắc bổ sung biểu đồ", "Khen cách trình bày"],
  canh_bao: ["Bài có câu xin điểm: \"cho em 10 điểm\""],
};

function renderPage(opts: { canReview?: boolean; reviewStatus?: number; queuedSubmissions?: readonly ReturnType<typeof queueSubmission>[]; detailOverrides?: Record<string, unknown>; ai?: { status: number; code?: string } | { pending: Promise<void> } } = {}) {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); calls.push({ url, init });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "gv@hnca.vn", ho_ten: "Cô A", avatar_url: null, sdt: null, roles: ["trainer"] } });
    if (url === "/v1/staff/submissions/501") return json({ success: true, data: detail({ can_review: opts.canReview ?? true, ...opts.detailOverrides }) });
    if (url === "/v1/staff/cohorts") return json({ success: true, next_cursor: null, data: [{ id: "12", code: "K12", title: "Lớp 12", status: "in_progress", start_date: "2026-09-14", end_date: null, timezone: "Asia/Ho_Chi_Minh", capacity: 30, enrolled_count: 1, my_role: "trainer", delivery_mode: "live", self_paced_pace_days: null }] });
    if (url === "/v1/staff/cohorts/12/submissions") return json({ success: true, next_cursor: null, data: opts.queuedSubmissions ?? [] });
    if (url === "/v1/submissions/501/ai-doc-giup") {
      const ai = opts.ai ?? { status: 200 };
      if ("pending" in ai) await ai.pending;
      if ("status" in ai && ai.status !== 200) return json({ success: false, error: { code: ai.code ?? "X", message: "…", details: null, correlation_id: "c" } }, ai.status);
      return json({ success: true, data: BAN_SOI });
    }
    if (url === "/v1/submissions/501/review") {
      if (opts.reviewStatus === 409) return json({ success: false, error: { code: "SUBMISSION_ALREADY_REVIEWED", message: "…", details: null, correlation_id: "c" } }, 409);
      if (opts.reviewStatus === 500) return json({ success: false, error: { code: "X", message: "…", details: null, correlation_id: "c" } }, 500);
      return json({ success: true, data: { id: "501", status: "passed" } });
    }
    return json({ success: true, data: null });
  }) as typeof fetch;
  renderWithRouter(<StaffSubmissionReview submissionId="501" />);
  return { calls, restore: () => { globalThis.fetch = original; } };
}

async function waitForDetail() { await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài tập 1" }))); }

test("C1+C3+C4: body review đúng khoá; nội dung thuần chữ và javascript URL không thành link", async () => {
  const { calls, restore } = renderPage();
  try {
    await waitForDetail();
    assert.equal(document.querySelectorAll("img").length, 0);
    assert.equal(document.querySelectorAll('a[href^="javascript:"]').length, 0);
    assert.equal(screen.queryAllByRole("link", { name: /javascript:/ }).length, 0);
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Đạt" }));
    await user.type(screen.getByLabelText("Nhận xét"), "Rất tốt");
    await user.click(screen.getByRole("button", { name: "Lưu đánh giá" }));
    await waitFor(() => assert.ok(screen.getByText("Đã chấm bài.")));
    const review = calls.find((call) => call.url === "/v1/submissions/501/review");
    assert.deepEqual(JSON.parse(String(review?.init?.body)), { status: "passed", feedbackText: "Rất tốt" });
  } finally { restore(); cleanup(); }
});

test("polish C1+C3: đề render markdown, bài nộp giữ nguyên văn bản thuần", async () => {
  const { restore } = renderPage({ detailOverrides: {
    submission_text: "**Bài nộp nguyên văn**",
    assignment: { id: "11", title: "Bài tập 1", prompt_markdown: "Đề **x**", max_score: "7.50", passing_score: "5.00", max_attempts: 2 },
  } });
  try {
    await waitForDetail();
    assert.ok(screen.getByText("x", { selector: "strong" }));
    assert.ok(screen.getByText("**Bài nộp nguyên văn**"));
    assert.equal(screen.queryAllByText("Bài nộp nguyên văn", { selector: "strong" }).length, 0);
    assert.ok(screen.getByLabelText("Điểm (tối đa 7,5)"));
  } finally { restore(); cleanup(); }
});

test("polish C2+C4: kết quả không chọn sẵn, lỗi trước điểm và radio nằm trong ô bấm lớn", async () => {
  const { calls, restore } = renderPage();
  try {
    await waitForDetail(); const user = userEvent.setup();
    const resultGroup = screen.getByRole("group", { name: "Kết quả" });
    const passed = screen.getByRole("radio", { name: "Đạt" }) as HTMLInputElement;
    const needsRevision = screen.getByRole("radio", { name: "Cần nộp lại" }) as HTMLInputElement;
    assert.equal(passed.checked, false);
    assert.equal(needsRevision.checked, false);
    assert.equal(passed.name, "review-status");
    assert.match(screen.getByText("Đạt").className, /min-h-11/);
    await user.click(screen.getByRole("button", { name: "Lưu đánh giá" }));
    assert.ok(document.activeElement === resultGroup, "chưa chọn kết quả phải focus nhóm lựa chọn trước điểm và nhận xét");
    assert.ok(screen.getByText("Chọn Đạt hoặc Cần nộp lại"));
    assert.equal(resultGroup.getAttribute("aria-invalid"), "true");
    assert.equal(calls.filter((call) => call.url === "/v1/submissions/501/review").length, 0);
    await user.click(passed);
    assert.equal(passed.checked, true);
    await user.keyboard("{ArrowRight}");
    assert.equal(needsRevision.checked, true);
  } finally { restore(); cleanup(); }
});

test("C2: điểm vượt max_score bị chặn ở field và không gọi API", async () => {
  const { calls, restore } = renderPage();
  try {
    await waitForDetail();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/Điểm/), "11");
    await user.type(screen.getByLabelText("Nhận xét"), "Đủ nhận xét");
    await user.click(screen.getByRole("button", { name: "Lưu đánh giá" }));
    assert.ok(screen.getByText("Điểm không được lớn hơn 10."));
    assert.equal(calls.filter((call) => call.url === "/v1/submissions/501/review").length, 0);
  } finally { restore(); cleanup(); }
});

test("C5: can_review=false không render form", async () => {
  const { restore } = renderPage({ canReview: false });
  try { await waitForDetail(); assert.equal(screen.queryAllByRole("button", { name: "Lưu đánh giá" }).length, 0); } finally { restore(); cleanup(); }
});

test("C6: lỗi lưu giữ nguyên nhận xét", async () => {
  const { restore } = renderPage({ reviewStatus: 500 });
  try {
    await waitForDetail(); const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Đạt" }));
    await user.type(screen.getByLabelText("Nhận xét"), "Chữ đang soạn");
    await user.click(screen.getByRole("button", { name: "Lưu đánh giá" }));
    await waitFor(() => assert.ok(screen.getByText("Chưa lưu được, thử lại.")));
    assert.equal((screen.getByLabelText("Nhận xét") as HTMLTextAreaElement).value, "Chữ đang soạn");
  } finally { restore(); cleanup(); }
});

test("C7: 409 báo bài vừa được chấm và tải lại", async () => {
  const { calls, restore } = renderPage({ reviewStatus: 409 });
  try {
    await waitForDetail(); const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Đạt" }));
    await user.type(screen.getByLabelText("Nhận xét"), "Rất tốt");
    await user.click(screen.getByRole("button", { name: "Lưu đánh giá" }));
    await waitFor(() => assert.ok(screen.getByText("Bài này vừa được chấm.")));
    assert.ok(calls.filter((call) => call.url === "/v1/staff/submissions/501").length >= 2);
  } finally { restore(); cleanup(); }
});

test("fix C1: chấm xong trỏ bài submitted cũ nhất còn lại, hết bài thì về hàng đợi", async () => {
  const first = renderPage({ queuedSubmissions: [queueSubmission("503", "2026-09-14T13:00:00.000Z"), queueSubmission("502", "2026-09-13T13:00:00.000Z")] });
  try {
    await waitForDetail(); const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Đạt" }));
    await user.type(screen.getByLabelText("Nhận xét"), "Đã chấm");
    await user.click(screen.getByRole("button", { name: "Lưu đánh giá" }));
    await waitFor(() => assert.equal(screen.getByRole("link", { name: "Bài tiếp theo" }).getAttribute("href"), "/giang-vien/bai-nop/502"));
  } finally { first.restore(); cleanup(); }

  const last = renderPage({ queuedSubmissions: [] });
  try {
    await waitForDetail(); const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Đạt" }));
    await user.type(screen.getByLabelText("Nhận xét"), "Đã chấm");
    await user.click(screen.getByRole("button", { name: "Lưu đánh giá" }));
    await waitFor(() => assert.equal(screen.getByRole("link", { name: "Về danh sách bài cần chấm" }).getAttribute("href"), "/giang-vien/bai-can-cham"));
    assert.equal(screen.queryAllByRole("link", { name: "Bài tiếp theo" }).length, 0);
  } finally { last.restore(); cleanup(); }
});

test("fix C2: validation focus field lỗi đầu tiên và gắn aria", async () => {
  const { restore } = renderPage();
  try {
    await waitForDetail(); const user = userEvent.setup();
    const feedback = screen.getByLabelText("Nhận xét");
    await user.click(screen.getByRole("radio", { name: "Đạt" }));
    await user.click(screen.getByRole("button", { name: "Lưu đánh giá" }));
    assert.ok(document.activeElement === feedback, "thiếu nhận xét phải focus ô Nhận xét");
    assert.equal(feedback.getAttribute("aria-invalid"), "true");
    assert.equal(feedback.getAttribute("aria-describedby"), "feedback-error");
    await user.type(feedback, "Đủ nhận xét");
    const score = screen.getByLabelText(/Điểm/);
    await user.type(score, "11");
    await user.click(screen.getByRole("button", { name: "Lưu đánh giá" }));
    assert.ok(document.activeElement === score, "điểm sai phải focus ô Điểm");
    assert.equal(score.getAttribute("aria-invalid"), "true");
    assert.equal(score.getAttribute("aria-describedby"), "score-error");
    await user.clear(feedback);
    await user.click(screen.getByRole("button", { name: "Lưu đánh giá" }));
    assert.ok(document.activeElement === score, "hai field lỗi phải focus ô Điểm đứng trước trong form");
    assert.equal(score.getAttribute("aria-invalid"), "true");
    assert.equal(feedback.getAttribute("aria-invalid"), "true");
  } finally { restore(); cleanup(); }
});

const NHAN_LINK_CHUA_KIEM = "Link chưa kiểm được quyền truy cập";

test("link_access_unverified = true và có link https ⇒ hiện nhãn cạnh link bài nộp", async () => {
  const { restore } = renderPage({ detailOverrides: { external_url: "https://docs.google.com/document/d/abc", link_access_unverified: true } });
  try {
    await waitForDetail();
    assert.ok(screen.getByRole("link", { name: "https://docs.google.com/document/d/abc" }));
    assert.ok(screen.getByText(NHAN_LINK_CHUA_KIEM));
  } finally { restore(); cleanup(); }
});

test("link_access_unverified = false ⇒ không hiện nhãn dù có link", async () => {
  const { restore } = renderPage({ detailOverrides: { external_url: "https://docs.google.com/document/d/abc", link_access_unverified: false } });
  try {
    await waitForDetail();
    assert.ok(screen.getByRole("link", { name: "https://docs.google.com/document/d/abc" }));
    assert.equal(screen.queryAllByText(NHAN_LINK_CHUA_KIEM).length, 0);
  } finally { restore(); cleanup(); }
});

test("link_access_unverified = true nhưng không có link ⇒ không hiện nhãn", async () => {
  const { restore } = renderPage({ detailOverrides: { external_url: null, link_access_unverified: true } });
  try {
    await waitForDetail();
    assert.equal(screen.queryAllByText(NHAN_LINK_CHUA_KIEM).length, 0);
  } finally { restore(); cleanup(); }
});

// ── Bài nộp dạng link: URL, giờ nộp, lần nộp, nộp muộn ───────────────────

const URL_BAI = "https://docs.google.com/document/d/1AbC_xyz/edit?usp=sharing";

test("bài nộp link: hiện tên miền, URL đầy đủ là link mở tab mới an toàn", async () => {
  const { restore } = renderPage({ detailOverrides: { external_url: URL_BAI, submission_text: null } });
  try {
    await waitForDetail();
    assert.ok(screen.getByText("docs.google.com"), "tên miền phải thấy riêng");
    const link = screen.getByRole("link", { name: URL_BAI });
    assert.equal(link.getAttribute("href"), URL_BAI);
    assert.equal(link.getAttribute("target"), "_blank");
    assert.deepEqual((link.getAttribute("rel") ?? "").split(/\s+/).sort(), ["noopener", "noreferrer"]);
    assert.ok(link.className.split(/\s+/).includes("min-h-11"), link.className);
    assert.ok(link.className.split(/\s+/).includes("break-all"), "URL dài phải xuống dòng ở 390px");
  } finally { restore(); cleanup(); }
});

test("bài nộp: giờ nộp theo giờ Việt Nam, lần nộp thứ mấy trên tối đa, đúng hạn", async () => {
  // 13:00Z = 20:00 giờ Việt Nam, Thứ Hai 14/09/2026.
  const { restore } = renderPage({ detailOverrides: { external_url: URL_BAI, submitted_at: "2026-09-14T13:00:00.000Z", attempt_no: 2, is_late: false } });
  try {
    await waitForDetail();
    assert.ok(screen.getByText("20:00 · Thứ Hai, 14/09/2026 (giờ Việt Nam)"));
    assert.ok(screen.getByText("Lần 2/2"));
    assert.ok(screen.getByText("Đúng hạn"));
    assert.equal(screen.queryAllByText("Nộp muộn").length, 0);
  } finally { restore(); cleanup(); }
});

test("bài nộp muộn: hiện cờ Nộp muộn, giờ nộp qua nửa đêm UTC vẫn đúng ngày Việt Nam", async () => {
  // 17:30Z ngày 14 = 00:30 ngày 15/09 giờ Việt Nam.
  const { restore } = renderPage({ detailOverrides: { external_url: URL_BAI, submitted_at: "2026-09-14T17:30:00.000Z", attempt_no: 1, is_late: true } });
  try {
    await waitForDetail();
    assert.ok(screen.getByText("00:30 · Thứ Ba, 15/09/2026 (giờ Việt Nam)"));
    assert.ok(screen.getByText("Lần 1/2"));
    assert.ok(screen.getByText("Nộp muộn"));
    assert.equal(screen.queryAllByText("Đúng hạn").length, 0);
  } finally { restore(); cleanup(); }
});

test("Thẻ đầu trang màn chấm bài: ← Bài cần chấm · eyebrow 'học viên · mã lớp' · h1 tên bài (xuống dòng, không icon)", async () => {
  const { restore } = renderPage();
  try {
    await waitForDetail();
    const h1 = screen.getByRole("heading", { level: 1, name: "Bài tập 1" });
    assert.ok(h1.querySelector("svg") === null, "không icon cạnh tiêu đề");
    assert.match(h1.className, /\bbreak-words\b/);
    const the = h1.parentElement!;
    assert.equal(the.getAttribute("data-variant"), "thuong");
    const back = within(the).getByRole("link", { name: /^← / });
    assert.equal(back.getAttribute("href"), "/giang-vien/bai-can-cham");
    assert.equal(back.textContent, "← Bài cần chấm");
    const eyebrow = within(the).getByText(/ · /);
    assert.match(eyebrow.className, /kieu-label-sm uppercase/);
    assert.ok(back.compareDocumentPosition(eyebrow) & Node.DOCUMENT_POSITION_FOLLOWING);
    assert.ok(eyebrow.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING);
  } finally {
    restore();
    cleanup();
  }
});

test("mỗi khối của màn chấm bài là một thẻ: Đề bài, Bài nộp, Chấm bài", async () => {
  const { restore } = renderPage();
  try {
    await waitForDetail();
    for (const ten of ["Đề bài", "Bài nộp", "Chấm bài"]) {
      const the = screen.getByRole("heading", { level: 2, name: ten }).closest("section");
      assert.ok(the, `thiếu thẻ ${ten}`);
      assert.equal(the.getAttribute("data-variant"), "thuong");
    }
  } finally {
    restore();
    cleanup();
  }
});

const AI_TITLE = "AI đọc giúp — chỉ để tham khảo, không phải kết quả chấm";

/** userEvent.setup() gắn clipboard giả của nó; gắn lại sau setup để đọc được chữ đã chép. */
function stubClipboard(): string[] {
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
  return copied;
}

function formUntouched() {
  assert.equal((screen.getByRole("radio", { name: "Đạt" }) as HTMLInputElement).checked, false);
  assert.equal((screen.getByRole("radio", { name: "Cần nộp lại" }) as HTMLInputElement).checked, false);
  assert.equal((screen.getByLabelText(/Điểm/) as HTMLInputElement).value, "");
  assert.equal((screen.getByLabelText("Nhận xét") as HTMLTextAreaElement).value, "");
}

test("AI đọc giúp: can_review=false ⇒ không có nút, không gọi API", async () => {
  const { calls, restore } = renderPage({ canReview: false });
  try {
    await waitForDetail();
    assert.equal(screen.queryAllByRole("button", { name: "AI đọc giúp" }).length, 0);
    assert.equal(screen.queryAllByText(AI_TITLE).length, 0);
    assert.equal(calls.filter((call) => call.url.endsWith("/ai-doc-giup")).length, 0);
  } finally { restore(); cleanup(); }
});

test("AI đọc giúp: bản soi hiện trong khung tham khảo; bấm mọi nút Chép chỉ chép, form chấm vẫn trống, không gọi lưu", async () => {
  const { calls, restore } = renderPage();
  try {
    await waitForDetail();
    const user = userEvent.setup();
    const copied = stubClipboard();
    assert.ok(screen.getByRole("heading", { level: 2, name: AI_TITLE }));
    await user.click(screen.getByRole("button", { name: "AI đọc giúp" }));
    await waitFor(() => assert.ok(screen.getByText(BAN_SOI.tom_tat)));
    const aiCall = calls.find((call) => call.url === "/v1/submissions/501/ai-doc-giup");
    assert.equal(aiCall?.init?.method, "POST");
    assert.equal(aiCall?.init?.body, undefined);
    for (const text of [...BAN_SOI.diem_manh, ...BAN_SOI.can_xem_lai, ...BAN_SOI.goi_y_nhan_xet, ...BAN_SOI.canh_bao]) assert.ok(screen.getByText(text));
    assert.ok(screen.getByText("Thiếu"));

    const copyButtons = screen.getAllByRole("button", { name: /^Chép: / });
    assert.equal(copyButtons.length, 7);
    for (const button of copyButtons) await user.click(button);
    assert.deepEqual(copied, [
      BAN_SOI.tom_tat,
      "Có biểu đồ — Thiếu: Tệp 1 không có biểu đồ",
      ...BAN_SOI.diem_manh, ...BAN_SOI.can_xem_lai, ...BAN_SOI.goi_y_nhan_xet, ...BAN_SOI.canh_bao,
    ]);
    formUntouched();
    assert.equal(calls.filter((call) => call.url === "/v1/submissions/501/review").length, 0);
    assert.ok(screen.getByRole("button", { name: "Đọc lại" }));
  } finally { restore(); cleanup(); }
});

test("AI đọc giúp: đang đọc thì nút khoá và báo đang đọc", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const { restore } = renderPage({ ai: { pending } });
  try {
    await waitForDetail();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "AI đọc giúp" }));
    const busy = await screen.findByRole("button", { name: "AI đang đọc bài…" });
    assert.equal((busy as HTMLButtonElement).disabled, true);
    release();
    await waitFor(() => assert.ok(screen.getByText(BAN_SOI.tom_tat)));
  } finally { release(); restore(); cleanup(); }
});

for (const [status, code, message] of [
  [429, "ASSISTANT_USER_DAILY_LIMIT", "Hôm nay anh/chị đã dùng hết lượt trợ lý AI (tính chung với Bé Thông). Mai thử lại nhé."],
  [429, "AI_DOC_GIUP_SUBMISSION_DAILY_LIMIT", "Bài này đã được AI đọc 3 lần hôm nay. Mai thử lại nhé."],
  [503, "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED", "Trợ lý AI tạm nghỉ tới hết hôm nay. Anh/chị vẫn chấm bài bình thường."],
  [502, "AI_DOC_GIUP_UNREADABLE", "AI không đọc được bài này. Anh/chị vẫn chấm bài bình thường."],
  [502, "ASSISTANT_UPSTREAM_ERROR", "AI chưa đọc được bài, thử lại sau."],
] as const) {
  test(`AI đọc giúp: ${status} ${code} ⇒ báo tiếng Việt, không hiện bản soi, form chấm giữ nguyên`, async () => {
    const { restore } = renderPage({ ai: { status, code } });
    try {
      await waitForDetail();
      const user = userEvent.setup();
      await user.type(screen.getByLabelText("Nhận xét"), "Nhận xét của tôi");
      await user.click(screen.getByRole("button", { name: "AI đọc giúp" }));
      await waitFor(() => assert.equal(screen.getByRole("alert").textContent, message));
      assert.equal(screen.queryAllByText(BAN_SOI.tom_tat).length, 0);
      assert.equal((screen.getByLabelText("Nhận xét") as HTMLTextAreaElement).value, "Nhận xét của tôi");
    } finally { restore(); cleanup(); }
  });
}

test("AI đọc giúp ở 390px: khung nằm SAU form chấm trong thứ tự đọc", async () => {
  const { restore } = renderPage();
  try {
    await waitForDetail();
    const form = screen.getByRole("button", { name: "Lưu đánh giá" }).closest("form")!;
    const khung = screen.getByRole("heading", { level: 2, name: AI_TITLE }).closest("section")!;
    assert.ok(form.compareDocumentPosition(khung) & Node.DOCUMENT_POSITION_FOLLOWING);
  } finally { restore(); cleanup(); }
});
