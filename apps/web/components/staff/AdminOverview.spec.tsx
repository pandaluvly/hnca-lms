import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import { AdminOverview } from "./AdminOverview.js";

const THE = (ten: string) => screen.getByRole("heading", { level: 2, name: ten }).closest("section") as HTMLElement;

function overviewFixture(over: Record<string, unknown> = {}) {
  return {
    generated_at: "2026-10-02T00:00:00.000Z",
    running_cohorts: [
      { id: "12", code: "K12", title: "Nâng cao", course_title: "HNCA", delivery_mode: "live", status: "in_progress", capacity: 30, active_enrollments: 8 },
      { id: "13", code: "K13", title: "Cơ bản", course_title: "HNCA", delivery_mode: "live", status: "in_progress", capacity: 20, active_enrollments: 4 },
      { id: "14", code: "K14", title: "Thực hành", course_title: "HNCA", delivery_mode: "live", status: "in_progress", capacity: 16, active_enrollments: 5 },
    ],
    upcoming_sessions: [
      { id: "101", cohort_id: "12", cohort_code: "K12", session_date: "2026-10-03T13:00:00.000Z", lesson_title: "Prompt cơ bản" },
    ],
    recent_attendance: [
      { session_id: "301", cohort_id: "12", cohort_code: "K12", session_date: "2026-10-01T13:00:00.000Z", lesson_title: "Prompt nâng cao", attended_count: 7, enrolled_count: 8 },
      { session_id: "302", cohort_id: "13", cohort_code: "K13", session_date: "2026-09-30T13:00:00.000Z", lesson_title: "Bài mở đầu", attended_count: 0, enrolled_count: 4 },
    ],
    attention: {
      sessions_missing_venue: [{ session_id: "201", cohort_id: "12", cohort_code: "K12", session_date: "2026-10-03T13:00:00.000Z" }],
      open_sessions_without_deadline: [{ session_id: "202", cohort_id: "13", cohort_code: "K13", assignment_title: "Bài thực hành" }],
      learners_without_class: { count: 2, sample: [{ user_id: "1", display_name: "An" }, { user_id: "2", display_name: "Bình" }] },
      cohorts_without_documents: [{ cohort_id: "14", cohort_code: "K14", title: "Thực hành" }],
    },
    ...over,
  };
}

function stubOverview(responses: Array<{ status: number; body?: unknown }>, donCanXuLy: number | "loi" = 0) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    // Số đơn website là lời gọi riêng của hàng "Đơn website cần xử lý", không tính vào số lần gọi tổng quan.
    if (url.endsWith("/v1/admin/website-orders/summary")) {
      return donCanXuLy === "loi" ? json(500, { success: false }) : json(200, { success: true, data: { needs_review: donCanXuLy } });
    }
    calls.push(url);
    const response = responses[Math.min(calls.length - 1, responses.length - 1)]!;
    return json(response.status, response.body ?? { success: false });
  }) as typeof fetch;
  return calls;
}

const SAN_SANG = () => waitFor(() => assert.ok(screen.getByRole("heading", { level: 2, name: "Buổi trong 7 ngày tới" })));

test("Tổng quan: ba thẻ Cần chú ý → Buổi trong 7 ngày tới → Điểm danh 7 ngày qua, không còn khối Lớp", async () => {
  stubOverview([{ status: 200, body: { success: true, data: overviewFixture() } }]);
  renderWithRouter(<AdminOverview />);

  await SAN_SANG();
  assert.deepEqual(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent), ["Cần chú ý", "Buổi trong 7 ngày tới", "Điểm danh 7 ngày qua"]);
  assert.ok(screen.queryAllByRole("link", { name: /K13 · Cơ bản/ }).length === 0, "danh sách lớp đang chạy nằm ở /quan-tri/lop");
  // Số đếm lấy từ chính danh sách buổi (1 buổi của 1 lớp), không phải 3 lớp đang chạy.
  assert.ok(screen.getByText("1 buổi · 1 lớp trong 7 ngày tới"));
  const buoi = within(THE("Buổi trong 7 ngày tới")).getByRole("link", { name: /Prompt cơ bản/ });
  assert.equal(buoi.getAttribute("href"), "/quan-tri/12");
  assert.match(buoi.textContent ?? "", /Prompt cơ bản.*T7, 03\/10(\/\d{4})? · 20:00 · K12/);
});

test("Cần chú ý: mỗi nhóm có chip số (Cảnh báo) và đúng đích từng liên kết", async () => {
  stubOverview([{ status: 200, body: { success: true, data: overviewFixture() } }], 3);
  renderWithRouter(<AdminOverview />);

  await SAN_SANG();
  const khung = (ten: string) => screen.getByRole("heading", { level: 3, name: ten }).closest("section") as HTMLElement;

  const noClass = khung("Học viên chưa được gán lớp");
  assert.ok(within(noClass).getByText("2 học viên"), "số trơ thành chip");
  assert.ok(within(noClass).getByText("An · Bình"));
  assert.equal(within(noClass).getByRole("link", { name: /Gán lớp/ }).getAttribute("href"), "/quan-tri/hoc-vien/chua-co-lop");

  const missingVenue = khung("Buổi chưa có link hoặc địa điểm");
  assert.ok(within(missingVenue).getByText("1 buổi"));
  assert.equal(within(missingVenue).getByRole("link", { name: /K12/ }).getAttribute("href"), "/quan-tri/12");

  const noDeadline = khung("Bài tập đã mở chưa có hạn nộp");
  assert.ok(within(noDeadline).getByText("1 bài"));
  assert.equal(within(noDeadline).getByRole("link", { name: /Bài thực hành/ }).getAttribute("href"), "/quan-tri/13");

  const noDocuments = khung("Lớp chưa có tài liệu Bé Thông");
  assert.ok(within(noDocuments).getByText("1 lớp"));
  assert.equal(within(noDocuments).getByRole("link", { name: /Thực hành/ }).getAttribute("href"), "/quan-tri/14?the=tai-lieu");

  // Hàng "Đơn website cần xử lý" nằm trong thẻ Cần chú ý, chip "N đơn" Cảnh báo khi có đơn.
  const don = await waitFor(() => within(THE("Cần chú ý")).getByRole("link", { name: /Đơn website cần xử lý/ }));
  assert.equal(don.getAttribute("href"), "/quan-tri/don-website");
  const chipDon = await waitFor(() => within(don).getByText("3 đơn"));
  assert.ok(chipDon.className.includes("bg-warning-fill"), "có đơn ⇒ chip Cảnh báo");
});

test("Cần chú ý: không có đơn ⇒ chip '0 đơn' Trung tính; không tải được số đơn ⇒ nói ra, hàng vẫn dẫn tới danh sách", async () => {
  stubOverview([{ status: 200, body: { success: true, data: overviewFixture() } }], 0);
  renderWithRouter(<AdminOverview />);
  await SAN_SANG();
  const chip = await waitFor(() => within(THE("Cần chú ý")).getByText("0 đơn"));
  assert.ok(!chip.className.includes("bg-warning-fill"));
  cleanup();

  stubOverview([{ status: 200, body: { success: true, data: overviewFixture() } }], "loi");
  renderWithRouter(<AdminOverview />);
  await SAN_SANG();
  const don = await waitFor(() => within(THE("Cần chú ý")).getByRole("link", { name: /Đơn website cần xử lý\s*Chưa tải được số đơn/ }));
  assert.equal(don.getAttribute("href"), "/quan-tri/don-website");
});

test("Cần chú ý: mọi danh sách rỗng ⇒ EmptyState một lần, không dựng nhóm rỗng (hàng đơn website vẫn có)", async () => {
  stubOverview([{
    status: 200,
    body: {
      success: true,
      data: overviewFixture({
        attention: {
          sessions_missing_venue: [], open_sessions_without_deadline: [],
          learners_without_class: { count: 0, sample: [] }, cohorts_without_documents: [],
        },
      }),
    },
  }]);
  renderWithRouter(<AdminOverview />);

  await SAN_SANG();
  assert.equal(screen.getAllByText("Không có việc cần chú ý").length, 1);
  assert.equal(screen.queryAllByRole("heading", { level: 3 }).length, 0);
  assert.ok(within(THE("Cần chú ý")).getByRole("link", { name: /Đơn website cần xử lý/ }));
  assert.equal(screen.queryAllByRole("link", { name: /Gán lớp/ }).length, 0, "không có người chưa có lớp ⇒ không có lối vào Gán lớp");
});

test("Tổng quan: API lỗi hiện ErrorState trong thẻ Cần chú ý, Thử lại gọi lại tổng quan đúng một lần", async () => {
  const calls = stubOverview([
    { status: 500 },
    { status: 200, body: { success: true, data: overviewFixture() } },
  ]);
  renderWithRouter(<AdminOverview />);

  await waitFor(() => assert.ok(screen.getByRole("alert")));
  assert.equal(calls.length, 1);
  assert.ok(within(THE("Cần chú ý")).getByRole("alert"), "lỗi nằm trong thẻ, không trơ trên nền");
  assert.ok(within(THE("Cần chú ý")).getByRole("link", { name: /Đơn website cần xử lý/ }), "số đơn là lời gọi riêng, không phụ thuộc tổng quan");
  await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Thử lại" })); });
  await SAN_SANG();
  assert.ok(screen.getByRole("heading", { name: "Điểm danh 7 ngày qua" }));
  assert.equal(calls.length, 2);
});

test("Buổi trong 7 ngày tới: rỗng ⇒ EmptyState 'Không có buổi nào trong 7 ngày tới', không link", async () => {
  stubOverview([{ status: 200, body: { success: true, data: overviewFixture({ upcoming_sessions: [] }) } }]);
  renderWithRouter(<AdminOverview />);

  await SAN_SANG();
  const the = THE("Buổi trong 7 ngày tới");
  assert.ok(within(the).getByText("Không có buổi nào trong 7 ngày tới"));
  assert.ok(within(the).getByText("Buổi của lớp đang học sẽ hiện ở đây."));
  assert.equal(within(the).queryAllByRole("link").length, 0);
});

test("Buổi trong 7 ngày tới: quá 8 buổi ⇒ 'Xem thêm (N)', bấm thì đưa focus tới buổi đầu vừa hiện", async () => {
  const buoi = Array.from({ length: 10 }, (_, i) => ({
    id: String(100 + i), cohort_id: "12", cohort_code: "K12",
    session_date: `2026-10-0${(i % 9) + 1}T13:00:00.000Z`, lesson_title: `Bài ${i + 1}`,
  }));
  stubOverview([{ status: 200, body: { success: true, data: overviewFixture({ upcoming_sessions: buoi }) } }]);
  renderWithRouter(<AdminOverview />);

  await SAN_SANG();
  const the = THE("Buổi trong 7 ngày tới");
  assert.equal(within(the).getAllByRole("link").length, 8);
  await act(async () => { await userEvent.click(within(the).getByRole("button", { name: "Xem thêm (2)" })); });
  assert.equal(within(the).getAllByRole("link").length, 10);
  assert.ok(within(the).queryByRole("button", { name: /Xem thêm/ }) === null);
  assert.ok(document.activeElement === within(the).getAllByRole("link")[8], "focus tới buổi đầu tiên mới hiện");
});

test("Điểm danh: mỗi buổi hiện tên buổi, mã lớp · ngày, chip số có mặt trên sĩ số, link tới đúng buổi", async () => {
  stubOverview([{ status: 200, body: { success: true, data: overviewFixture() } }]);
  renderWithRouter(<AdminOverview />);

  await SAN_SANG();
  const links = within(THE("Điểm danh 7 ngày qua")).getAllByRole("link");
  assert.equal(links.length, 2);
  assert.match(links[0]!.textContent ?? "", /Prompt nâng cao.*K12 · T5, 01\/10(\/\d{4})?/);
  assert.equal(links[0]!.getAttribute("href"), "/quan-tri/12/buoi/301");
  assert.ok(within(links[0]!).getByText("7/8 có mặt"));
  assert.equal(links[1]!.getAttribute("href"), "/quan-tri/13/buoi/302");
});

test("Điểm danh: buổi chưa ai check-in ghi 'Chưa ai điểm danh', không ghi 0/y", async () => {
  stubOverview([{ status: 200, body: { success: true, data: overviewFixture() } }]);
  renderWithRouter(<AdminOverview />);

  await SAN_SANG();
  const row = within(THE("Điểm danh 7 ngày qua")).getByRole("link", { name: /Bài mở đầu/ });
  assert.ok(within(row).getByText("Chưa ai điểm danh"));
  assert.equal(within(row).queryAllByText(/có mặt/).length, 0);
});

test("Điểm danh: không có buổi nào ⇒ EmptyState, không có link", async () => {
  stubOverview([{ status: 200, body: { success: true, data: overviewFixture({ recent_attendance: [] }) } }]);
  renderWithRouter(<AdminOverview />);

  await SAN_SANG();
  const the = THE("Điểm danh 7 ngày qua");
  assert.ok(within(the).getByText("Chưa có buổi nào trong 7 ngày qua"));
  assert.ok(within(the).getByText("Tỉ lệ điểm danh từng lớp sẽ hiện sau buổi đầu tiên."));
  assert.equal(within(the).queryAllByRole("link").length, 0);
});

test("Điểm danh: API lỗi ⇒ không dựng thẻ điểm danh, chỉ ErrorState", async () => {
  stubOverview([{ status: 500 }]);
  renderWithRouter(<AdminOverview />);

  await waitFor(() => assert.ok(screen.getByRole("alert")));
  assert.equal(screen.queryAllByRole("heading", { name: "Điểm danh 7 ngày qua" }).length, 0);
  assert.equal(screen.queryAllByText("Chưa có buổi nào trong 7 ngày qua").length, 0);
});
