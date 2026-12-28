import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/kit.js";
import type { KhaoSat } from "@/lib/schemas";
import { SurveyForm } from "./SurveyForm.js";

const survey: KhaoSat = {
  assignment_id: "1", open: true, submitted: false, intro: "Anh/chị góp ý.", thank_you: "Cảm ơn anh/chị.", sessions: [{ id: "session-1", session_date: "2026-10-09T12:00:00.000Z" }],
  questions: [
    { id: "0", order_index: 0, question_type: "single_choice", required: true, label: "Cách gửi", options: ["Kèm họ tên", "Không kèm tên"] },
    { id: "1", order_index: 1, question_type: "nps_10", required: true, label: "NPS", options: null },
    { id: "20", order_index: 20, question_type: "rating_5", required: true, label: "Hài lòng", options: null },
    { id: "30", order_index: 30, question_type: "multiple_choice", required: true, label: "Kết quả", options: ["Một kết quả", "Kết quả khác (ô nhập bắt buộc khi chọn)", "Chưa hoàn thành kết quả nào (loại trừ các mục khác)"] },
    { id: "40", order_index: 40, question_type: "long_text", required: false, label: "Cảm nhận", options: null },
    { id: "50", order_index: 50, question_type: "long_text", required: true, label: "Bài học", options: null },
    { id: "80", order_index: 80, question_type: "single_choice", required: true, label: "Học tiếp", options: ["Chưa có nhu cầu học tiếp", "AI Agent"] },
    { id: "90", order_index: 90, question_type: "single_choice", required: false, label: "Cách tham gia", options: ["Trực tuyến qua Zoom"] },
    { id: "100", order_index: 100, question_type: "single_choice", required: false, label: "Liên hệ", options: ["Chưa cần liên hệ lúc này"] },
    { id: "110", order_index: 110, question_type: "long_text", required: true, label: "Cần thay đổi", options: null },
    { id: "120", order_index: 120, question_type: "single_choice", required: false, label: "Trích dẫn", options: ["Được, không ghi tên", "Không"] },
    { id: "21", order_index: 21, question_type: "rating_5_per_session", required: false, label: "Đánh giá từng buổi", options: null },
  ],
};

test("chưa có lựa chọn gửi tên mặc định; chọn 'chưa hoàn thành' loại trừ mục khác và q9 bị ẩn", async () => {
  const user = userEvent.setup();
  try {
    await act(async () => { renderWithRouter(<SurveyForm survey={survey} onSubmit={async () => {}} />); });
    assert.equal((screen.getByLabelText("Kèm họ tên") as HTMLInputElement).checked, false);
    assert.equal((screen.getByLabelText("Không kèm tên") as HTMLInputElement).checked, false);
    await user.click(screen.getByLabelText("Một kết quả"));
    await user.click(screen.getByLabelText("Chưa hoàn thành kết quả nào (loại trừ các mục khác)"));
    assert.equal((screen.getByLabelText("Một kết quả") as HTMLInputElement).checked, false);
    assert.equal((screen.getByLabelText("Chưa hoàn thành kết quả nào (loại trừ các mục khác)") as HTMLInputElement).checked, true);
    await user.click(screen.getByLabelText("Chưa có nhu cầu học tiếp"));
    assert.ok(screen.queryByText("Cách tham gia") === null);
  } finally { cleanup(); }
});

test("q9 ẩn không xuất hiện trong payload gửi đi", async () => {
  const user = userEvent.setup();
  let sent: unknown = null;
  try {
    await act(async () => { renderWithRouter(<SurveyForm survey={survey} onSubmit={async (body) => { sent = body; }} />); });
    await user.click(screen.getByLabelText("Không kèm tên"));
    await user.click(screen.getByRole("radio", { name: "10" }));
    await user.click(screen.getAllByRole("radio", { name: "5" })[1]!);
    await user.click(screen.getByLabelText("Chưa hoàn thành kết quả nào (loại trừ các mục khác)"));
    await user.type(screen.getByRole("textbox", { name: "Bài học" }), "Bài học rõ ràng");
    await user.click(screen.getByLabelText("Chưa có nhu cầu học tiếp"));
    await user.type(screen.getByRole("textbox", { name: "Cần thay đổi" }), "Thêm ví dụ");
    await user.click(screen.getByRole("button", { name: "Gửi góp ý" }));
    await waitFor(() => assert.ok(sent !== null, screen.queryByRole("alert")?.textContent));
    const body = sent as { nameChoice: string; answers: Array<{ questionId: string }> };
    assert.equal(body.nameChoice, "Không kèm tên");
    assert.equal(body.answers.some((answer) => answer.questionId === "90"), false);
    assert.equal(body.answers.some((answer) => answer.questionId === "0"), true);
    assert.equal(body.answers.some((answer) => answer.questionId === "21"), false, "đánh giá từng buổi là không bắt buộc");
  } finally { cleanup(); }
});

test("chỉ hiện đồng ý trích dẫn khi có cảm nhận; lỗi có summary và ô khác đi vào payload", async () => {
  const user = userEvent.setup();
  let sent: unknown = null;
  try {
    await act(async () => { renderWithRouter(<SurveyForm survey={survey} onSubmit={async (body) => { sent = body; }} />); });
    assert.ok(screen.queryByRole("group", { name: "Trích dẫn" }) === null);
    await user.click(screen.getByRole("button", { name: "Gửi góp ý" }));
    await waitFor(() => assert.ok(screen.getByRole("alert").textContent?.includes("cần chọn cách gửi")));
    assert.equal(document.activeElement, screen.getByRole("alert"));
    assert.ok(screen.getByRole("group", { name: "Cách gửi" }));
    assert.ok(screen.getByRole("group", { name: "Đánh giá từng buổi" }));
    await user.click(screen.getByLabelText("Không kèm tên"));
    await user.click(screen.getByRole("radio", { name: "10" }));
    await user.click(screen.getAllByRole("radio", { name: "5" })[1]!);
    await user.click(screen.getByLabelText("Kết quả khác (ô nhập bắt buộc khi chọn)"));
    await user.type(screen.getByLabelText("Nội dung khác: Kết quả"), "Xây quy trình chăm sóc khách hàng");
    await user.type(screen.getByRole("textbox", { name: "Cảm nhận" }), "Có thể áp dụng ngay");
    assert.ok(screen.getByRole("group", { name: "Trích dẫn" }));
    await user.type(screen.getByRole("textbox", { name: "Bài học" }), "Bài học rõ ràng");
    await user.click(screen.getByLabelText("AI Agent"));
    await user.type(screen.getByRole("textbox", { name: "Cần thay đổi" }), "Thêm ví dụ");
    await user.click(screen.getByRole("button", { name: "Gửi góp ý" }));
    await waitFor(() => assert.ok(sent !== null));
    const answer = (sent as { answers: Array<{ questionId: string; otherText?: string }> }).answers.find((item) => item.questionId === "30");
    assert.deepEqual(answer, { questionId: "30", value: ["Kết quả khác (ô nhập bắt buộc khi chọn)"], otherText: "Xây quy trình chăm sóc khách hàng" });
  } finally { cleanup(); }
});

test("bỏ lựa chọn khác không gửi otherText cũ", async () => {
  const user = userEvent.setup();
  let sent: unknown = null;
  try {
    await act(async () => { renderWithRouter(<SurveyForm survey={survey} onSubmit={async (body) => { sent = body; }} />); });
    await user.click(screen.getByLabelText("Không kèm tên"));
    await user.click(screen.getByRole("radio", { name: "10" }));
    await user.click(screen.getAllByRole("radio", { name: "5" })[1]!);
    await user.click(screen.getByLabelText("Kết quả khác (ô nhập bắt buộc khi chọn)"));
    await user.type(screen.getByLabelText("Nội dung khác: Kết quả"), "Nội dung cũ");
    await user.click(screen.getByLabelText("Chưa hoàn thành kết quả nào (loại trừ các mục khác)"));
    await user.type(screen.getByRole("textbox", { name: "Bài học" }), "Bài học rõ ràng");
    await user.click(screen.getByLabelText("Chưa có nhu cầu học tiếp"));
    await user.type(screen.getByRole("textbox", { name: "Cần thay đổi" }), "Thêm ví dụ");
    await user.click(screen.getByRole("button", { name: "Gửi góp ý" }));
    await waitFor(() => assert.ok(sent !== null));
    const answer = (sent as { answers: Array<{ questionId: string; value: unknown; otherText?: string }> }).answers.find((item) => item.questionId === "30");
    assert.deepEqual(answer, { questionId: "30", value: ["Chưa hoàn thành kết quả nào (loại trừ các mục khác)"] });
  } finally { cleanup(); }
});

test("câu liên hệ báo rõ đội ngũ sẽ thấy họ tên và email kể cả khi gửi không kèm tên", async () => {
  const user = userEvent.setup();
  try {
    await act(async () => { renderWithRouter(<SurveyForm survey={survey} onSubmit={async () => {}} />); });
    const contact = screen.getByText("Liên hệ").closest("fieldset")!;
    assert.match(contact.textContent ?? "", /đội ngũ sẽ dùng họ tên và email của tài khoản để liên hệ về nhu cầu học tiếp, kể cả khi anh\/chị chọn "Không kèm tên" ở trên/);
    await user.type(screen.getByRole("textbox", { name: "Cảm nhận" }), "Rất hữu ích");
    const quote = screen.getByText("Trích dẫn").closest("fieldset")!;
    assert.match(quote.textContent ?? "", /rút gọn câu chữ nhưng không làm thay đổi ý nghĩa/);
    assert.match(quote.textContent ?? "", /đội ngũ sẽ thấy họ tên của anh\/chị cạnh phần cảm nhận và bài học được trích/);
    assert.doesNotMatch(contact.textContent ?? "", /không gắn với các câu góp ý khác/);
    assert.match(contact.textContent ?? "", /Các câu góp ý còn lại vẫn không kèm tên, trừ phần anh\/chị đồng ý cho trích dẫn ở câu cuối/);
  } finally { cleanup(); }
});

test("ô số đã chọn ở câu thang điểm được tô nổi, các ô khác giữ nguyên", async () => {
  const user = userEvent.setup();
  try {
    await act(async () => { renderWithRouter(<SurveyForm survey={survey} onSubmit={async () => {}} />); });
    const nps = screen.getByText("NPS").closest("fieldset")!;
    const satisfaction = screen.getByText("Hài lòng").closest("fieldset")!;
    const option = (group: Element, label: string) => within(group as HTMLElement).getByLabelText(label).closest("label")!;
    await user.click(option(nps, "7"));
    await user.click(option(satisfaction, "4"));
    assert.equal((within(nps as HTMLElement).getByLabelText("7") as HTMLInputElement).checked, true);
    assert.match(option(nps, "7").className, /\bbg-primary\b/);
    assert.doesNotMatch(option(nps, "6").className, /\bbg-primary\b/);
    assert.match(option(satisfaction, "4").className, /\bbg-primary\b/);
    assert.doesNotMatch(option(satisfaction, "5").className, /\bbg-primary\b/);
    await user.click(option(nps, "9"));
    assert.doesNotMatch(option(nps, "7").className, /\bbg-primary\b/);
    assert.match(option(nps, "9").className, /\bbg-primary\b/);
    assert.match(option(nps, "9").className, /focus-within:outline-ring\b/);
    assert.match(option(nps, "6").className, /focus-within:outline-ring\b/);
  } finally { cleanup(); }
});
