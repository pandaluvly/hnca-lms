import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { ShellSessionContext, type ShellSession } from "@/lib/shell-session";
import { SurveyResults } from "./SurveyResults.js";

function session(roles: string[]): ShellSession {
  return { me: { roles } as never, error: null, reload: () => {}, reportCohortDeliveryMode: () => {} };
}

function stubResults(data: unknown): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

function stubError(status: number, code?: string): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify(code === undefined ? {} : { success: false, error: { code, message: "x" } }), { status, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

const emptyResults = { count: 0, nps: null, mean_rating: null, mean_per_session: {}, option_counts: {}, responses: [], contacts: [], quote_consents: [] };
const sessions = [{ id: 1, session_date: "2026-10-01T12:00:00.000Z", duration_minutes: 120, end_time: "2026-10-01T14:00:00.000Z", status: "completed", is_released: true, lesson: { id: 1, order_index: 1, title: "Nền tảng AI" }, assignment_deadline: null, meeting_provider: null, meeting_url: null, meeting_passcode: null, meeting_recording_id: null, bai_tap_bat_buoc: true, co_bai_tap: false, location: null, staffing: { lead: null, assistant: null, technician: null, missingLead: false, missingAssistant: false } }];

test("staff mở được kết quả khi chưa có học viên gửi", async () => {
  const restore = stubResults(emptyResults);
  try {
    render(<ShellSessionContext.Provider value={session(["trainer"])}><SurveyResults cohortId="12" sessions={sessions} /></ShellSessionContext.Provider>);
    await waitFor(() => assert.ok(screen.getByText("Đã nộp")));
    assert.ok(screen.getByText("Chưa có dữ liệu."));
    assert.ok(screen.getByText("Chưa có bài nộp."));
  } finally { restore(); cleanup(); }
});

test("tách liên hệ và trích dẫn, hiện nội dung khác, chỉ admin được rút đồng ý", async () => {
  const restore = stubResults({
    ...emptyResults,
    count: 1,
    responses: [{ anonymous: true, answers: [{ order_index: 30, number: null, value: ["Kết quả khác (ô nhập bắt buộc khi chọn)"], text: "Quy trình riêng" }] }],
    contacts: [{ id: "contact-1", name: "Lan", tu_van: "Có, vui lòng liên hệ để trao đổi về một buổi tư vấn 1:1", trich_dan: null, trich_dan_snapshot: null, rut_at: null }],
    quote_consents: [{ id: "quote-1", name: "Minh", tu_van: null, trich_dan: "Được, không ghi tên", trich_dan_snapshot: { "4": "Cảm nhận đã chốt" }, rut_at: null }],
  });
  try {
    render(<ShellSessionContext.Provider value={session(["trainer"])}><SurveyResults cohortId="12" sessions={sessions} /></ShellSessionContext.Provider>);
    await waitFor(() => assert.ok(screen.getByText("Người muốn được liên hệ")));
    assert.ok(screen.getByText("Đồng ý trích dẫn"));
    assert.ok(screen.getByText("Câu 3"));
    assert.ok(screen.getByText("Kết quả khác (ô nhập bắt buộc khi chọn) — Khác: Quy trình riêng"));
    assert.ok(screen.getByText(/Cảm nhận đã chốt/));
    assert.ok(screen.queryByRole("button", { name: "Rút đồng ý trích dẫn" }) === null);
  } finally { restore(); cleanup(); }
});

test("admin được rút đồng ý trích dẫn", async () => {
  const restore = stubResults({
    ...emptyResults,
    quote_consents: [{ id: "quote-1", name: "Minh", tu_van: null, trich_dan: "Được, không ghi tên", trich_dan_snapshot: { "4": "Cảm nhận đã chốt" }, rut_at: null }],
  });
  try {
    render(<ShellSessionContext.Provider value={session(["academic_admin"])}><SurveyResults cohortId="12" sessions={sessions} /></ShellSessionContext.Provider>);
    await waitFor(() => assert.ok(screen.getByRole("button", { name: "Rút đồng ý trích dẫn" })));
  } finally { restore(); cleanup(); }
});

test("hiển thị trung bình theo đúng thứ tự và tên buổi", async () => {
  const restore = stubResults({ ...emptyResults, mean_per_session: { "1": 4.5 } });
  try {
    render(<ShellSessionContext.Provider value={session(["trainer"])}><SurveyResults cohortId="12" sessions={sessions} /></ShellSessionContext.Provider>);
    await waitFor(() => assert.ok(screen.getByText("Hài lòng theo buổi")));
    assert.ok(screen.getByText("Buổi 1: Nền tảng AI: 4.5"));
  } finally { restore(); cleanup(); }
});

const questions = [
  { order_index: 1, question_type: "nps_10", label: "Giới thiệu khoá học?", options: [] },
  { order_index: 20, question_type: "rating_5", label: "Hài lòng?", options: [] },
  { order_index: 30, question_type: "multiple_choice", label: "Đã làm được gì?", options: ["TCREI", "Landing page"] },
  { order_index: 40, question_type: "long_text", label: "Cảm nhận nổi bật?", options: [] },
  { order_index: 100, question_type: "single_choice", label: "Liên hệ?", options: ["Có, giữ mã 20%", "Chưa cần liên hệ lúc này"] },
  { order_index: 120, question_type: "single_choice", label: "Trích dẫn?", options: ["Được, ghi họ tên đầy đủ", "Không"] },
];

test("hàng số, nút CSV, đếm lựa chọn cả câu 10/12, bài có tên hiện liên hệ, bài ẩn danh hiện Ẩn danh", async () => {
  const restore = stubResults({
    ...emptyResults,
    cohort_code: "CB-K02",
    count: 3,
    enrolled_count: 12,
    nps: 75,
    mean_rating: 4.25,
    questions,
    option_counts: { "30": { "Landing page": 3, "TCREI": 1 }, "100": { "Có, giữ mã 20%": 2 }, "120": { "Không": 1 } },
    responses: [
      { id: "1", submitted_at: "2026-11-02T02:52:33.491Z", name: "Tuyết Sương", anonymous: false, answers: [{ order_index: 1, number: "10.00", text: null, value: null }, { order_index: 20, number: "5.00", text: null, value: null }, { order_index: 40, number: null, text: "Hiểu AI vận hành", value: null }], lien_he: { tu_van: "Có, giữ mã 20%", trich_dan: null, trich_dan_rut: true } },
      { anonymous: true, answers: [{ order_index: 1, number: "8.00", text: null, value: null }] },
    ],
    contacts: [{ id: "c1", name: "Tuyết Sương", tu_van: "Có, giữ mã 20%", trich_dan: null, trich_dan_snapshot: null, rut_at: null }],
  });
  try {
    render(<ShellSessionContext.Provider value={session(["trainer"])}><SurveyResults cohortId="12" sessions={sessions} /></ShellSessionContext.Provider>);
    await waitFor(() => assert.ok(screen.getByText("3/12")));
    assert.ok(screen.getByText("+75"));
    assert.ok(screen.getByText("4,3/5"));
    assert.equal(screen.getByRole("link", { name: "Tải CSV (Excel)" }).getAttribute("href"), "/v1/cohorts/12/khao-sat/ket-qua.csv");
    // Một lần ở khối đếm, mỗi bài nộp một lần trong phần mở rộng.
    assert.equal(screen.getAllByText("Câu 3. Đã làm được gì?").length, 3);
    assert.ok(screen.getByText("Câu 10. Liên hệ?"));
    assert.ok(screen.getByText("Câu 12. Trích dẫn?"));
    assert.ok(screen.getByText("Bài nộp (2)"));
    assert.ok(screen.getByText("Liên hệ: Có, giữ mã 20%"));
    assert.ok(screen.getByText("Trích dẫn: Đã rút"));
    assert.ok(screen.getByText("Hiểu AI vận hành"));
    assert.ok(screen.getByText("Ẩn danh"));
    assert.equal(screen.getAllByText("Liên hệ: —").length, 1);
    assert.equal(screen.getAllByText("Trích dẫn: —").length, 1);
    assert.ok(screen.getByText("NPS 8"));
  } finally { restore(); cleanup(); }
});

test("khoá chưa có khảo sát (404 NOT_FOUND) hiện trạng thái trống, không có Thử lại và nút CSV", async () => {
  const restore = stubError(404, "NOT_FOUND");
  try {
    render(<ShellSessionContext.Provider value={session(["trainer"])}><SurveyResults cohortId="12" sessions={sessions} /></ShellSessionContext.Provider>);
    await waitFor(() => assert.ok(screen.getByText("Lớp này chưa có khảo sát")));
    assert.ok(screen.getByRole("heading", { name: "Kết quả khảo sát cuối khoá" }));
    assert.equal(screen.queryByText("Không tải được dữ liệu") === null, true);
    assert.equal(screen.queryByRole("button", { name: "Thử lại" }) === null, true);
    assert.equal(screen.queryByRole("link", { name: "Tải CSV (Excel)" }) === null, true);
  } finally { restore(); cleanup(); }
});

for (const [status, code] of [[500, "INTERNAL_SERVER_ERROR"], [404, undefined]] as const) {
  test(`lỗi thật (${status} ${code ?? "không có mã"}) vẫn hiện màn lỗi kèm Thử lại`, async () => {
    const restore = stubError(status, code);
    try {
      render(<ShellSessionContext.Provider value={session(["trainer"])}><SurveyResults cohortId="12" sessions={sessions} /></ShellSessionContext.Provider>);
      await waitFor(() => assert.ok(screen.getByRole("button", { name: "Thử lại" })));
      assert.equal(screen.queryByText("Lớp này chưa có khảo sát") === null, true);
    } finally { restore(); cleanup(); }
  });
}
