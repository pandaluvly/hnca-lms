/**
 * Thẻ "Rút học viên khỏi lớp": nút chỉ có ở ghi danh active/suspended, hộp xác nhận bắt lý do (trim 1–500), POST đúng
 * URL và body, tải lại danh sách + báo kết quả, câu lỗi theo mã, khoá khi đang gửi, focus trả về nút đã mở.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import { RutGhiDanhSection } from "./RutGhiDanhSection.js";
import { dangBat, tatCoLyDo } from "../../test/nut-tat.js";

interface Call { url: string; method: string; body: unknown }

function hocVien(id: string, ho_ten: string, enrollment_status: string) {
  return { user_id: `u${id}`, enrollment_id: id, ho_ten, enrollment_status, attended_count: 0, passed_count: 0, missing_overdue_count: 0, manual_lessons: [] };
}

const STUDENTS = [
  hocVien("9", "Lan", "active"),
  hocVien("10", "Minh", "suspended"),
  hocVien("11", "Nga", "completed"),
  hocVien("12", "Hùng", "withdrawn"),
  hocVien("13", "Bình", "pending"),
];

function progress(students: unknown[]) {
  return { success: true, data: { pending_review_count: 0, students_missing_count: 0, assignments: [], students } };
}

const LOI = (code: string) => ({ success: false, error: { code, message: "x", details: null, correlation_id: "c" } });

function stub(opts: { post?: (call: Call) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }> } = {}) {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  let students = STUDENTS;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = { url: String(input), method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined };
    calls.push(call);
    let res: { status: number; body: unknown };
    if (call.method === "POST") {
      res = await (opts.post?.(call) ?? { status: 200, body: { success: true, data: { id: "9", status: "withdrawn" } } });
      if (res.status === 200) students = students.filter((s) => s.enrollment_id !== (call.url.match(/enrollments\/(\d+)\//)?.[1] ?? ""));
    } else {
      res = { status: 200, body: progress(students) };
    }
    return new Response(JSON.stringify(res.body), { status: res.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST");

async function mount() {
  await act(async () => { renderWithRouter(<RutGhiDanhSection cohortId="12" />); });
  await screen.findByRole("button", { name: "Rút khỏi lớp Lan" });
}

async function moHop(ten = "Lan") {
  await act(async () => { await userEvent.click(screen.getByRole("button", { name: `Rút khỏi lớp ${ten}` })); });
  return screen.findByRole("dialog");
}

test("danh sách lấy từ API tiến độ của lớp; chỉ active/suspended có nút, suspended kèm nhãn 'Tạm dừng'", async () => {
  const { calls, restore } = stub();
  try {
    await mount();
    assert.equal(calls[0]!.url, "/v1/staff/cohorts/12/progress");
    assert.ok(screen.getByRole("button", { name: "Rút khỏi lớp Lan" }));
    assert.ok(screen.getByRole("button", { name: "Rút khỏi lớp Minh" }));
    assert.equal(screen.getAllByRole("button").length, 2, "completed/withdrawn/pending không có nút");
    for (const ten of ["Nga", "Hùng", "Bình"]) assert.ok(screen.queryByText(ten) === null, ten);
    assert.equal(screen.getAllByText("Tạm dừng").length, 1);
    const ten = screen.getByText("Lan");
    assert.doesNotMatch(ten.className, /\btruncate\b/, "tên học viên dài xuống dòng, không bị cắt");
    assert.match(ten.className, /\bbreak-words\b/);
    assert.match(screen.getByRole("button", { name: "Rút khỏi lớp Lan" }).className, /\bwhitespace-nowrap\b/, "nút không bị bóp thành hai dòng");
    assert.ok(within(screen.getByText("Minh").parentElement!).getByText("Tạm dừng"));
    assert.ok(within(screen.getByText("Lan").parentElement!).queryByText("Tạm dừng") === null);
  } finally {
    restore();
    cleanup();
  }
});

test("hộp xác nhận nêu tên học viên, câu cảnh báo, bộ đếm ký tự; chưa có lý do thì nút xác nhận khoá và không gửi gì", async () => {
  const { calls, restore } = stub();
  try {
    await mount();
    const dialog = await moHop();
    assert.ok(within(dialog).getByRole("heading", { name: "Rút Lan khỏi lớp?" }));
    assert.ok(within(dialog).getByText("Học viên sẽ không vào lớp được nữa và được gửi email báo đã rút. Mở lại bằng Gán lớp."));
    assert.ok(within(dialog).getByText("0/500 ký tự"));
    const xacNhan = within(dialog).getByRole("button", { name: "Xác nhận rút" }) as HTMLButtonElement;
    tatCoLyDo(xacNhan, "Nhập lý do rút để xác nhận.");
    await act(async () => { await userEvent.type(within(dialog).getByLabelText("Lý do"), "   \n  "); });
    tatCoLyDo(xacNhan, "Nhập lý do rút để xác nhận."); // chỉ khoảng trắng ⇒ vẫn khoá
    assert.ok(within(dialog).getByText("0/500 ký tự"), "bộ đếm tính sau trim");
    await act(async () => { await userEvent.click(xacNhan); });
    assert.equal(posts(calls).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("lý do dài hơn 500 ký tự sau trim ⇒ khoá và bộ đếm báo vượt; đúng 500 ⇒ cho gửi", async () => {
  const { calls, restore } = stub();
  try {
    await mount();
    const dialog = await moHop();
    const o = within(dialog).getByLabelText("Lý do") as HTMLTextAreaElement;
    const xacNhan = within(dialog).getByRole("button", { name: "Xác nhận rút" }) as HTMLButtonElement;
    await act(async () => { await userEvent.click(o); await userEvent.paste("a".repeat(501)); });
    assert.ok(within(dialog).getByText("501/500 ký tự"));
    tatCoLyDo(xacNhan, "Lý do dài hơn 500 ký tự — rút gọn lại để xác nhận.");
    await act(async () => { await userEvent.clear(o); await userEvent.paste(` ${"a".repeat(500)} `); });
    assert.ok(within(dialog).getByText("500/500 ký tự"));
    dangBat(xacNhan);
    await act(async () => { await userEvent.click(xacNhan); });
    await waitFor(() => assert.equal(posts(calls).length, 1));
    assert.deepEqual(posts(calls)[0]!.body, { reason: "a".repeat(500) });
  } finally {
    restore();
    cleanup();
  }
});

test("rút thành công: POST đúng URL và body đã trim, đóng hộp, tải lại danh sách, báo kết quả, học viên biến mất", async () => {
  const { calls, restore } = stub();
  try {
    await mount();
    const dialog = await moHop();
    await act(async () => { await userEvent.type(within(dialog).getByLabelText("Lý do"), "  Tài khoản thử, rút trước khai giảng  "); });
    await act(async () => { await userEvent.click(within(dialog).getByRole("button", { name: "Xác nhận rút" })); });
    await waitFor(() => assert.ok(screen.queryByRole("dialog") === null));
    assert.equal(posts(calls).length, 1);
    const post = posts(calls)[0]!;
    assert.equal(post.url, "/v1/enrollments/9/withdraw");
    assert.deepEqual(post.body, { reason: "Tài khoản thử, rút trước khai giảng" });
    await waitFor(() => assert.ok(screen.queryByRole("button", { name: "Rút khỏi lớp Lan" }) === null));
    assert.equal(calls.filter((c) => c.method === "GET").length, 2, "đã tải lại tiến độ");
    assert.equal(screen.getByRole("status").textContent, "Đã rút Lan khỏi lớp.");
    assert.ok(screen.getByRole("button", { name: "Rút khỏi lớp Minh" }), "học viên khác còn nguyên");
    assert.ok(document.activeElement === screen.getByRole("status"), "nút đã biến mất ⇒ focus về thông báo");
  } finally {
    restore();
    cleanup();
  }
});

test("lỗi 409 / 403 / 500 ⇒ đúng câu, hộp vẫn mở, không tải lại, không báo đã rút", async () => {
  for (const [status, code, text] of [
    [409, "INVALID_STATE_TRANSITION", "Trạng thái ghi danh đã đổi, tải lại trang."],
    [403, "FORBIDDEN", "Tài khoản này không có quyền mở màn quản trị."],
    [500, "INTERNAL", "Không rút được. Vui lòng thử lại."],
  ] as const) {
    const { calls, restore } = stub({ post: () => ({ status, body: LOI(code) }) });
    try {
      await mount();
      const dialog = await moHop();
      await act(async () => { await userEvent.type(within(dialog).getByLabelText("Lý do"), "Lý do"); });
      await act(async () => { await userEvent.click(within(dialog).getByRole("button", { name: "Xác nhận rút" })); });
      await waitFor(() => assert.equal(within(dialog).getByRole("alert").textContent, text));
      assert.ok(screen.getByRole("dialog"));
      assert.ok(screen.queryByRole("status") === null, `${status}: không báo thành công`);
      assert.equal(calls.filter((c) => c.method === "GET").length, 1, `${status}: không tải lại`);
      assert.ok(!(within(dialog).getByRole("button", { name: "Xác nhận rút" }) as HTMLButtonElement).disabled, `${status}: gửi lại được`);
      assert.ok(document.activeElement === within(dialog).getByLabelText("Lý do"), `${status}: focus về ô lý do`);
    } finally {
      restore();
      cleanup();
    }
  }
});

test("đang gửi ⇒ nút xác nhận, Giữ lại và ô lý do khoá, Escape không đóng; bấm thêm không gửi đôi", async () => {
  let thaRa!: (r: { status: number; body: unknown }) => void;
  const cho = new Promise<{ status: number; body: unknown }>((resolve) => { thaRa = resolve; });
  const { calls, restore } = stub({ post: () => cho });
  try {
    await mount();
    const dialog = await moHop();
    await act(async () => { await userEvent.type(within(dialog).getByLabelText("Lý do"), "Lý do"); });
    const xacNhan = within(dialog).getByRole("button", { name: "Xác nhận rút" }) as HTMLButtonElement;
    await act(async () => { await userEvent.click(xacNhan); });
    await waitFor(() => assert.ok(within(dialog).getByRole("button", { name: "Đang rút…" })));
    const dangGui = within(dialog).getByRole("button", { name: "Đang rút…" }) as HTMLButtonElement;
    assert.ok(dangGui.disabled);
    assert.ok((within(dialog).getByRole("button", { name: "Giữ lại" }) as HTMLButtonElement).disabled);
    assert.ok((within(dialog).getByLabelText("Lý do") as HTMLTextAreaElement).disabled);
    assert.ok(document.activeElement === dialog, "đang gửi ⇒ focus chuyển về chính hộp, không rơi ra ngoài");
    await act(async () => { await userEvent.click(dangGui); await userEvent.click(dangGui); });
    await act(async () => { await userEvent.keyboard("{Escape}"); });
    assert.ok(screen.getByRole("dialog"), "Escape không đóng khi đang gửi");
    assert.equal(posts(calls).length, 1);
    await act(async () => { thaRa({ status: 200, body: { success: true, data: { id: "9", status: "withdrawn" } } }); });
    await waitFor(() => assert.ok(screen.queryByRole("dialog") === null));
    assert.equal(posts(calls).length, 1);
  } finally {
    restore();
    cleanup();
  }
});

test("Giữ lại đóng hộp không gửi gì; Escape khi đang ở trong hộp đóng hộp và trả focus về đúng nút đã mở", async () => {
  const { calls, restore } = stub();
  try {
    await mount();
    const nut = screen.getByRole("button", { name: "Rút khỏi lớp Minh" });
    let dialog = await moHop("Minh");
    await act(async () => { await userEvent.click(within(dialog).getByRole("button", { name: "Giữ lại" })); });
    assert.ok(screen.queryByRole("dialog") === null);
    assert.ok(document.activeElement === nut, "Giữ lại trả focus về nút đã mở");

    dialog = await moHop("Minh");
    assert.ok(dialog.contains(document.activeElement), "mở hộp ⇒ focus vào trong hộp");
    // Click đã để focus sẵn trên nút ⇒ đưa focus vào hộp rồi mới Escape, nếu không test xanh dù thiếu dòng trả focus.
    await act(async () => { within(dialog).getByRole("button", { name: "Giữ lại" }).focus(); });
    assert.ok(dialog.contains(document.activeElement));
    assert.ok(document.activeElement !== nut);
    await act(async () => { await userEvent.keyboard("{Escape}"); });
    assert.ok(screen.queryByRole("dialog") === null);
    assert.ok(document.activeElement === nut, "Escape trả focus về nút đã mở");
    assert.equal(posts(calls).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("Tab xoay vòng trong hộp: từ nút cuối về ô lý do, Shift+Tab từ ô lý do về nút cuối", async () => {
  const { restore } = stub();
  try {
    await mount();
    const dialog = await moHop();
    const o = within(dialog).getByLabelText("Lý do");
    await act(async () => { await userEvent.type(o, "x"); });
    const xacNhan = within(dialog).getByRole("button", { name: "Xác nhận rút" });
    await act(async () => { xacNhan.focus(); });
    await act(async () => { await userEvent.tab(); });
    assert.ok(document.activeElement === o);
    await act(async () => { await userEvent.tab({ shift: true }); });
    assert.ok(document.activeElement === xacNhan);
  } finally {
    restore();
    cleanup();
  }
});

test("đang gửi (mọi phần tử trong hộp bị khoá): Tab và Shift+Tab không đẩy focus ra trang sau lớp phủ", async () => {
  let thaRa!: (r: { status: number; body: unknown }) => void;
  const cho = new Promise<{ status: number; body: unknown }>((resolve) => { thaRa = resolve; });
  const { restore } = stub({ post: () => cho });
  try {
    await mount();
    const dialog = await moHop();
    await act(async () => { await userEvent.type(within(dialog).getByLabelText("Lý do"), "Lý do"); });
    await act(async () => { await userEvent.click(within(dialog).getByRole("button", { name: "Xác nhận rút" })); });
    await waitFor(() => assert.ok(within(dialog).getByRole("button", { name: "Đang rút…" })));
    assert.equal(dialog.querySelectorAll("button:not([disabled]), textarea:not([disabled])").length, 0, "không còn phần tử nào focus được");
    assert.ok(document.activeElement === dialog);
    await act(async () => { await userEvent.tab(); });
    assert.ok(document.activeElement === dialog, "Tab giữ focus ở hộp");
    await act(async () => { await userEvent.tab({ shift: true }); });
    assert.ok(document.activeElement === dialog, "Shift+Tab giữ focus ở hộp");
    await act(async () => { thaRa({ status: 200, body: { success: true, data: { id: "9", status: "withdrawn" } } }); });
    await waitFor(() => assert.ok(screen.queryByRole("dialog") === null));
  } finally {
    restore();
    cleanup();
  }
});

test("mở hộp cho học viên khác khi hộp trước đang gửi ⇒ hộp mới sạch (lý do rỗng, không busy); lượt gửi cũ xong muộn không đóng hộp mới, không báo thành công, chỉ tải lại danh sách", async () => {
  let thaRa!: (r: { status: number; body: unknown }) => void;
  const cho = new Promise<{ status: number; body: unknown }>((resolve) => { thaRa = resolve; });
  const { calls, restore } = stub({ post: () => cho });
  try {
    await mount();
    const dialogA = await moHop("Lan");
    await act(async () => { await userEvent.type(within(dialogA).getByLabelText("Lý do"), "Lý do của Lan"); });
    await act(async () => { await userEvent.click(within(dialogA).getByRole("button", { name: "Xác nhận rút" })); });
    await waitFor(() => assert.ok(within(dialogA).getByRole("button", { name: "Đang rút…" })));
    // Hộp phủ kín trang nên người dùng không bấm tới nút của B bằng chuột/Tab; gọi thẳng vào DOM để giả lập tiếp cận phụ trợ.
    await act(async () => { screen.getByRole("button", { name: "Rút khỏi lớp Minh" }).click(); });
    const dialogB = await screen.findByRole("dialog");
    assert.ok(within(dialogB).getByRole("heading", { name: "Rút Minh khỏi lớp?" }));
    assert.equal((within(dialogB).getByLabelText("Lý do") as HTMLTextAreaElement).value, "", "lý do của Lan không rò sang hộp của Minh");
    assert.ok(!(within(dialogB).getByLabelText("Lý do") as HTMLTextAreaElement).disabled, "hộp của Minh không bị busy thừa kế");
    assert.ok(within(dialogB).getByRole("button", { name: "Xác nhận rút" }), "nút của hộp mới không ở trạng thái 'Đang rút…'");
    await act(async () => { thaRa({ status: 200, body: { success: true, data: { id: "9", status: "withdrawn" } } }); });
    await waitFor(() => assert.ok(screen.queryByRole("button", { name: "Rút khỏi lớp Lan" }) === null, "Lan đã rút ở server ⇒ danh sách tải lại"));
    assert.equal(calls.filter((c) => c.method === "GET").length, 2, "đã tải lại tiến độ");
    assert.ok(screen.getByRole("dialog"), "hộp của Minh vẫn mở");
    assert.ok(within(screen.getByRole("dialog")).getByRole("heading", { name: "Rút Minh khỏi lớp?" }));
    assert.ok(screen.queryByRole("status") === null, "không báo 'Đã rút Lan' trong lúc hộp của Minh đang mở");
    assert.equal(posts(calls).length, 1);
    assert.deepEqual(posts(calls)[0]!.body, { reason: "Lý do của Lan" });
  } finally {
    restore();
    cleanup();
  }
});

test("lớp không có học viên rút được ⇒ nói rõ; tải danh sách lỗi ⇒ báo lỗi và có nút tải lại", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify(progress([hocVien("11", "Nga", "completed")])), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  try {
    await act(async () => { renderWithRouter(<RutGhiDanhSection cohortId="12" />); });
    await screen.findByText("Lớp chưa có học viên nào đang học hoặc tạm dừng.");
    assert.equal(screen.queryAllByRole("button").length, 0);
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
  globalThis.fetch = (async () => new Response(JSON.stringify(LOI("E")), { status: 500, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  try {
    await act(async () => { renderWithRouter(<RutGhiDanhSection cohortId="12" />); });
    await screen.findByText("Chưa tải được danh sách học viên của lớp.");
    assert.ok(screen.getByRole("button", { name: "Tải lại danh sách" }));
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});
