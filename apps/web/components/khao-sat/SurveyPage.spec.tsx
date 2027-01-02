import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/kit.js";
import KhaoSatPage from "@/app/(shell)/lop-cua-toi/[cohortId]/khao-sat/page.js";
import { FORBIDDEN_HOC_VIEN } from "@/lib/messages.js";

function apiSurvey(overrides: Record<string, unknown>) {
  return {
    success: true,
    data: {
      assignment_id: "1", open: false, submitted: false, intro: "Anh/chị góp ý.", thank_you: "Cảm ơn anh/chị từ dữ liệu.", questions: [], sessions: [],
      ...overrides,
    },
  };
}

function stubFetch(body: unknown, status = 200) {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

test("403 SURVEY_NOT_OPEN hiển thị trạng thái chờ thay vì form", async () => {
  const restore = stubFetch({ success: false, error: { code: "SURVEY_NOT_OPEN", message: "Khảo sát chưa mở.", details: null, correlation_id: "survey-not-open-403" } }, 403);
  try {
    await act(async () => { renderWithRouter(<KhaoSatPage params={Promise.resolve({ cohortId: "12" })} />); });
    await waitFor(() => assert.ok(screen.getByText("Khảo sát chưa mở")));
    const heading = screen.getByRole("heading", { level: 1, name: "Góp ý cuối khoá" });
    assert.equal(heading.querySelectorAll("svg").length, 0, "Thẻ đầu trang: không icon cạnh tiêu đề");
    assert.equal(heading.closest("[data-variant]")?.getAttribute("data-variant"), "thuong");
    assert.ok(screen.getByRole("heading", { level: 2, name: "Khảo sát chưa mở" }).closest("[data-variant]") !== heading.closest("[data-variant]"), "khối 'chưa mở' là một thẻ riêng");
    assert.ok(screen.queryByRole("button", { name: "Gửi góp ý" }) === null);
  } finally { restore(); cleanup(); }
});

test("403 FORBIDDEN không phải SURVEY_NOT_OPEN hiển thị ForbiddenState", async () => {
  const restore = stubFetch({ success: false, error: { code: "FORBIDDEN", message: "Không có quyền.", details: null, correlation_id: "forbidden-403" } }, 403);
  try {
    await act(async () => { renderWithRouter(<KhaoSatPage params={Promise.resolve({ cohortId: "12" })} />); });
    await waitFor(() => assert.ok(screen.getByRole("alert")));
    assert.ok(screen.getByText("Tài khoản này chưa vào được"));
    assert.ok(screen.getByText(FORBIDDEN_HOC_VIEN));
    assert.ok(screen.getByRole("button", { name: "Đăng xuất để đổi tài khoản" }));
    assert.ok(screen.queryByText("Khảo sát chưa mở") === null);
  } finally { restore(); cleanup(); }
});

test("404 NOT_FOUND (khoá không có khảo sát) → nói rõ chưa có khảo sát, không phải màn lỗi", async () => {
  const restore = stubFetch({ success: false, error: { code: "NOT_FOUND", message: "Không có khảo sát.", details: null, correlation_id: "no-survey-404" } }, 404);
  try {
    await act(async () => { renderWithRouter(<KhaoSatPage params={Promise.resolve({ cohortId: "12" })} />); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 2, name: "Lớp này chưa có khảo sát" })));
    assert.ok(screen.getByRole("heading", { level: 1, name: "Góp ý cuối khoá" }));
    assert.ok(screen.getByText("Hiện chỉ khoá Cơ bản có khảo sát cuối khoá."));
    assert.equal(screen.getByRole("link", { name: "Về lớp" }).getAttribute("href"), "/lop-cua-toi/12");
    assert.equal(screen.queryAllByRole("button", { name: "Thử lại" }).length, 0);
    assert.equal(screen.queryAllByRole("button", { name: "Gửi góp ý" }).length, 0);
    assert.equal(screen.queryAllByText("Khảo sát chưa mở").length, 0);
  } finally { restore(); cleanup(); }
});

test("404 không phải NOT_FOUND của khảo sát vẫn là màn lỗi có Thử lại", async () => {
  const restore = stubFetch({ message: "Cannot GET" }, 404);
  try {
    await act(async () => { renderWithRouter(<KhaoSatPage params={Promise.resolve({ cohortId: "12" })} />); });
    await waitFor(() => assert.ok(screen.getByRole("button", { name: "Thử lại" })));
    assert.equal(screen.queryAllByText("Lớp này chưa có khảo sát").length, 0);
  } finally { restore(); cleanup(); }
});

test("đã gửi dùng đúng thank-you text từ DB", async () => {
  const restore = stubFetch(apiSurvey({ open: true, submitted: true, thank_you: "Cảm ơn anh/chị từ dữ liệu." }));
  try {
    await act(async () => { renderWithRouter(<KhaoSatPage params={Promise.resolve({ cohortId: "12" })} />); });
    await waitFor(() => assert.ok(screen.getByText("Cảm ơn anh/chị từ dữ liệu.")));
    assert.ok(screen.queryByRole("button", { name: "Gửi góp ý" }) === null);
  } finally { restore(); cleanup(); }
});

test("gửi ẩn danh nhận acknowledgement rồi chuyển sang lời cảm ơn", async () => {
  const original = globalThis.fetch;
  const responses = [
    apiSurvey({ open: true, questions: [{ id: "0", order_index: 0, question_type: "single_choice", required: true, label: "Cách gửi", options: ["Kèm họ tên", "Không kèm tên"] }] }),
    { success: true, data: { acknowledged: true } },
    apiSurvey({ open: true, submitted: true, thank_you: "Cảm ơn phản hồi ẩn danh." }),
  ];
  globalThis.fetch = (async () => new Response(JSON.stringify(responses.shift()), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  try {
    await act(async () => { renderWithRouter(<KhaoSatPage params={Promise.resolve({ cohortId: "12" })} />); });
    await userEvent.click(await screen.findByLabelText("Không kèm tên"));
    await userEvent.click(screen.getByRole("button", { name: "Gửi góp ý" }));
    await waitFor(() => assert.ok(screen.getByText("Cảm ơn phản hồi ẩn danh.")));
    assert.ok(screen.queryByRole("button", { name: "Gửi góp ý" }) === null);
  } finally { globalThis.fetch = original; cleanup(); }
});
