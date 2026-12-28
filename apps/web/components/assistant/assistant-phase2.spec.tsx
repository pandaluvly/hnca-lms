import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AssistantPanel, assistantFailure } from "./AssistantPanel.js";
import { AssistantEntry } from "./AssistantEntry.js";
import { AssistantSlot } from "./AssistantSlot.js";
import { ApiError } from "@/lib/api";
import { ShellSessionContext } from "@/lib/shell-session";
import { withoutHeroTodo, type TodoItem } from "@/lib/todo";

const NO_ACTIONS = [] as const;

const SESSIONS_URL = "/v1/me/assistant/sessions";

function json(data: unknown): Response {
  return new Response(JSON.stringify({ success: true, data }), { headers: { "Content-Type": "application/json" } });
}

/** Panel mở ra là tải lịch sử trước; fetch giả trả "chưa có phiên nào" cho việc đó và `reply` cho câu hỏi. */
function respond(reply: string, proposedAction: unknown = null) {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    String(input) === SESSIONS_URL
      ? json({ sessions: [] })
      : json({ reply, proposed_action: proposedAction })) as typeof fetch;
}

/** Gửi câu hỏi chỉ được nhận khi lịch sử đã tải xong. */
async function historyLoaded() {
  await waitFor(() => assert.ok(screen.queryByText("Đang tải cuộc trò chuyện…") === null));
}

test("AssistantEntry: Home mobile shows an input and JIT chips before the sheet opens", () => {
  let asked = "";
  render(
    <AssistantEntry
      openerRef={{ current: null }}
      onOpen={() => {}}
      onAsk={(prompt) => {
        asked = prompt;
      }}
      quickActions={[{ kind: "link", label: "Xem bài", href: "/lop-cua-toi/1/buoi/2" }, { kind: "ask", label: "Hỏi ngay", prompt: "Tôi cần làm gì?" }]}
    />,
  );
  assert.ok(screen.getByPlaceholderText("Hỏi Bé Thông…"));
  assert.equal(screen.getByRole("link", { name: "Xem bài" }).getAttribute("href"), "/lop-cua-toi/1/buoi/2");
  fireEvent.click(screen.getByRole("button", { name: "Hỏi ngay" }));
  assert.equal(asked, "Tôi cần làm gì?");
  cleanup();
});

test("Ô nhập Bé Thông ghi 'Hỏi Bé Thông…', không ghép tên người dùng vào placeholder", () => {
  respond("đã trả lời");
  render(
    <ShellSessionContext.Provider value={{ me: { ho_ten: "Nguyễn Văn Trường Giang Khang", danh_xung: "anh" }, error: null, reload: () => undefined, reportCohortDeliveryMode: () => undefined } as never}>
      <AssistantSlot />
    </ShellSessionContext.Provider>,
  );
  const inputs = screen.getAllByPlaceholderText("Hỏi Bé Thông…");
  assert.equal(inputs.length, 2, "ô nhập ở panel desktop và ở lối vào mobile");
  for (const input of document.querySelectorAll("input[placeholder]")) {
    assert.equal(/Khang|cần em giúp/.test(input.getAttribute("placeholder") ?? ""), false);
  }
  cleanup();
});

test("AssistantSlot lấy cách gọi từ ShellSession cho danh xưng đã chọn và chưa chọn", async () => {
  const session = (me: unknown) => ({
    me,
    error: null,
    reload: () => undefined,
    reportCohortDeliveryMode: () => undefined,
  });

  for (const [me, loiHetLuot] of [
    [{ ho_ten: "Nguyễn Văn Khang", danh_xung: "anh" }, "Hôm nay anh Khang đã hỏi em đủ số câu cho phép."],
    [{ ho_ten: "Nguyễn Văn Khang", danh_xung: null }, "Hôm nay anh/chị Khang đã hỏi em đủ số câu cho phép."],
  ] as const) {
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      String(input) === SESSIONS_URL
        ? json({ sessions: [] })
        : new Response(JSON.stringify({ success: false, error: { code: "ASSISTANT_USER_DAILY_LIMIT", message: "…", details: null, correlation_id: "c" } }), { status: 429, headers: { "Content-Type": "application/json" } })) as typeof fetch;
    render(
      <ShellSessionContext.Provider value={session(me) as never}>
        <AssistantSlot />
      </ShellSessionContext.Provider>,
    );
    await historyLoaded();
    const panelInput = screen.getAllByPlaceholderText("Hỏi Bé Thông…")[0]!;
    fireEvent.change(panelInput, { target: { value: "Xin giúp" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Gửi câu hỏi" })[0]!);
    await screen.findByText((text) => text.startsWith(loiHetLuot));
    cleanup();
  }
});

test("AssistantSlot: me.duoc_hoi_be_thong=false ⇒ không có ô hỏi; true ⇒ có", () => {
  const session = (duoc: boolean) => ({ me: { ho_ten: "Lan", danh_xung: "chị", duoc_hoi_be_thong: duoc }, error: null, reload: () => undefined, reportCohortDeliveryMode: () => undefined });
  respond("x");
  render(<ShellSessionContext.Provider value={session(false) as never}><AssistantSlot /></ShellSessionContext.Provider>);
  assert.equal(screen.queryAllByPlaceholderText("Hỏi Bé Thông…").length, 0);
  assert.ok(screen.queryByRole("complementary", { name: "Trợ lý Bé Thông" }) === null, "không vẽ khung trợ lý");
  cleanup();
  render(<ShellSessionContext.Provider value={session(true) as never}><AssistantSlot /></ShellSessionContext.Provider>);
  assert.ok(screen.queryAllByPlaceholderText("Hỏi Bé Thông…").length > 0);
  cleanup();
});

test("AssistantPanel: 403 ASSISTANT_NOT_ENABLED hiện đúng câu theo ly_do", async () => {
  for (const [lyDo, cau] of [
    ["lop_tat", "Tính năng hỏi đáp với Bé Thông chỉ có ở khoá Nâng cao."],
    ["het_khoa", "Khoá học của anh/chị đã kết thúc nên Bé Thông tạm dừng hỏi đáp."],
  ] as const) {
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      String(input) === SESSIONS_URL
        ? json({ sessions: [] })
        : new Response(JSON.stringify({ success: false, error: { code: "ASSISTANT_NOT_ENABLED", message: "…", details: { ly_do: lyDo }, correlation_id: "c" } }), { status: 403, headers: { "Content-Type": "application/json" } })) as typeof fetch;
    render(<AssistantPanel quickActions={NO_ACTIONS} cachGoi="chị Lan" />);
    await historyLoaded();
    fireEvent.change(screen.getByPlaceholderText("Hỏi Bé Thông…"), { target: { value: "Xin giúp" } });
    fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    await screen.findByText(cau);
    cleanup();
  }
});

test("P2-9: hero deadline assignment X is excluded from Todo", () => {
  const items: readonly TodoItem[] = [
    { kind: "due-soon", key: "due-soon:41", sessionId: 7, title: "X", deadline: "2026-09-22T00:00:00.000Z", sessionDate: null },
    { kind: "due-soon", key: "due-soon:42", sessionId: 8, title: "Y", deadline: "2026-09-23T00:00:00.000Z", sessionDate: null },
  ];
  assert.deepEqual(withoutHeroTodo(items, { assignmentId: 41, sessionId: null }).map((item) => item.title), ["Y"]);
});

test("P2-11: assistant reply stays plain text; hostile markup never creates an image", async () => {
  respond('<img src="https://evil.test/x">\nDòng trả lời');
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await historyLoaded();
    fireEvent.change(screen.getByPlaceholderText("Hỏi Bé Thông…"), { target: { value: "Xin giúp" } });
    fireEvent.click(screen.getByLabelText("Gửi câu hỏi"));
    await waitFor(() => assert.ok(screen.getByText(/Dòng trả lời/)));
    assert.equal(document.querySelectorAll('img[src="https://evil.test/x"]').length, 0);
    assert.match(document.body.textContent ?? "", /<img src=/);
  } finally {
    cleanup();
  }
});

test("P2-12: 429, 503, 502/network, 401 map to safe recovery behaviour", () => {
  assert.deepEqual(assistantFailure(new ApiError(429, "server", "secret server text")), {
    message: "Hôm nay anh/chị đã hỏi em đủ số câu cho phép. Mai anh/chị hỏi tiếp, em sẵn sàng trả lời nhé.",
  });
  assert.deepEqual(assistantFailure(new ApiError(503, "server", "secret server text")), {
    message: "Hôm nay em tạm nghỉ tới hết ngày. Việc gấp anh/chị gọi hotline 0900 000 000 nhé.",
  });
  assert.deepEqual(assistantFailure(new ApiError(502, "server", "secret server text")), {
    message: "Em chưa trả lời được, anh/chị thử lại sau nhé.",
  });
  assert.deepEqual(assistantFailure(new ApiError(0, "network", "secret server text")), {
    message: "Em chưa trả lời được, anh/chị thử lại sau nhé.",
  });
  assert.deepEqual(assistantFailure(new ApiError(401, "unauthorized", "secret server text")), { redirect: "/dang-nhap" });
});

test("P2-13: closing a waiting mobile panel aborts the in-flight request", async () => {
  const original = globalThis.fetch;
  let aborted = false;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === SESSIONS_URL
      ? Promise.resolve(json({ sessions: [] }))
      : new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        })) as typeof fetch;
  try {
    render(<AssistantSlot quickActions={NO_ACTIONS} />);
    fireEvent.click(screen.getByRole("button", { name: "Mở Bé Thông" }));
    const dialog = screen.getByRole("dialog", { name: "Bé Thông" });
    await waitFor(() => assert.ok(within(dialog).queryByText("Đang tải cuộc trò chuyện…") === null));
    fireEvent.change(within(dialog).getByPlaceholderText("Hỏi Bé Thông…"), { target: { value: "Xin giúp" } });
    fireEvent.click(within(dialog).getByLabelText("Gửi câu hỏi"));
    await waitFor(() => assert.ok(within(dialog).getByText("Bé Thông đang trả lời…")));
    fireEvent.click(within(dialog).getByRole("button", { name: "Đóng Bé Thông" }));
    await waitFor(() => assert.equal(screen.queryAllByRole("dialog", { name: "Bé Thông" }).length, 0));
    assert.equal(aborted, true);
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

test("P2-14: mobile sheet focuses its field, Escape closes it, and focus returns to the opener", async () => {
  render(<AssistantSlot quickActions={NO_ACTIONS} />);
  const opener = screen.getByRole("button", { name: "Mở Bé Thông" });
  fireEvent.click(opener);
  const dialog = screen.getByRole("dialog", { name: "Bé Thông" });
  await waitFor(() => assert.equal(document.activeElement, within(dialog).getByPlaceholderText("Hỏi Bé Thông…")));
  await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
  await waitFor(() => assert.equal(screen.queryAllByRole("dialog", { name: "Bé Thông" }).length, 0));
  await waitFor(() => assert.equal(document.activeElement, opener));
  cleanup();
});

test("P2-15: non-null proposed_action is ignored; no action button is rendered", async () => {
  respond("Đây là chữ thường", { label: "Lệnh không được phép", href: "/admin" });
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await historyLoaded();
    fireEvent.change(screen.getByPlaceholderText("Hỏi Bé Thông…"), { target: { value: "Xin giúp" } });
    fireEvent.click(screen.getByLabelText("Gửi câu hỏi"));
    await waitFor(() => assert.ok(screen.getByText("Đây là chữ thường")));
    assert.equal(screen.queryAllByText("Lệnh không được phép").length, 0);
  } finally {
    cleanup();
  }
});

test("P2-16: link chip navigates by href and ask chip sends its prompt through the API", async () => {
  const original = globalThis.fetch;
  let body = "";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === SESSIONS_URL) return json({ sessions: [] });
    body = String(init?.body);
    return json({ reply: "Đã nhận", proposed_action: null });
  }) as typeof fetch;
  try {
    render(<AssistantPanel quickActions={[{ kind: "link", label: "Xem bài", href: "/lop-cua-toi/1/buoi/2" }, { kind: "ask", label: "Hỏi Bé Thông", prompt: "Tôi cần làm gì?" }]} />);
    assert.equal(screen.getByRole("link", { name: "Xem bài" }).getAttribute("href"), "/lop-cua-toi/1/buoi/2");
    await historyLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Hỏi Bé Thông" }));
    await waitFor(() => assert.deepEqual(JSON.parse(body), { message: "Tôi cần làm gì?" }));
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

test("P2-polish-3: chip ask hiện label là câu hỏi, rồi mới hiện trả lời trong sheet toàn màn hình", async () => {
  respond("Trả lời A");
  try {
    render(<AssistantSlot quickActions={[{ kind: "ask", label: "Hỏi A", prompt: "Prompt nội bộ A" }]} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Hỏi A" }).at(-1)!);
    const dialog = screen.getByRole("dialog", { name: "Bé Thông" });
    await waitFor(() => assert.ok(within(dialog).getByText("Trả lời A")));
    const question = within(dialog).getAllByText("Hỏi A").find((element) => /ml-auto/.test(element.className));
    const reply = within(dialog).getByText("Trả lời A");
    assert.ok(question, "câu hỏi của lượt chat phải căn phải, không chỉ còn chip");
    assert.ok(Boolean(question.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING));
    assert.doesNotMatch(dialog.textContent ?? "", /Prompt nội bộ A/);
    assert.match(dialog.className, /fixed/);
    assert.match(dialog.className, /inset-0/);
    assert.match(dialog.className, /h-\[100dvh\]/);
    assert.match(dialog.className, /safe-area-inset-top/);
    assert.match(dialog.className, /safe-area-inset-bottom/);
  } finally {
    cleanup();
  }
});

/** Vi phạm P2-17 trong một file nguồn: `fixed` ngoài `role="dialog"`, hoặc import icon `Bot`. */
function assistantSourceViolations(source: string): string[] {
  const violations: string[] = [];
  for (const tag of source.match(/<[A-Za-z][^>]*>/g) ?? []) {
    if (/className=["'][^"']*\bfixed\b/.test(tag) && !/role=["']dialog["']/.test(tag)) violations.push(tag);
  }
  if (/import\s*\{[^}]*\bBot\b/.test(source)) violations.push("import Bot");
  return violations;
}

test("P2-17: bộ soi bắt widget nổi và icon Bot, cho qua dialog", () => {
  assert.deepEqual(assistantSourceViolations('<div className="fixed bottom-4 right-4">'), [
    '<div className="fixed bottom-4 right-4">',
  ]);
  assert.deepEqual(assistantSourceViolations('import { Bot } from "lucide-react";'), ["import Bot"]);
  assert.deepEqual(assistantSourceViolations('<div role="dialog" className="fixed inset-0">'), []);
});

test("P2-17: fixed chỉ được phép trên phần tử role=dialog; không import Bot", () => {
  const assistantDir = dirname(fileURLToPath(import.meta.url));
  const sources = readdirSync(assistantDir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".tsx") && !entry.name.endsWith(".spec.tsx"))
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"));
  assert.ok(sources.length >= 4, "phải quét toàn bộ component production của Bé Thông");
  for (const source of sources) assert.deepEqual(assistantSourceViolations(source), []);
});

test("AssistantPanel desktop: danh sách tin lấp phần còn lại của khung, cuộn bên trong và tự cuộn xuống câu trả lời mới", async () => {
  respond("câu trả lời mới");
  render(<AssistantPanel quickActions={NO_ACTIONS} />);
  await historyLoaded();
  const list = screen.getByTestId("assistant-messages");
  assert.match(list.className, /\bmin-h-0\b/);
  assert.match(list.className, /\bflex-1\b/);
  assert.match(screen.getByRole("region", { name: "Bé Thông" }).className, /\bh-full\b/);
  assert.match(list.className, /overflow-y-auto/);
  Object.defineProperty(list, "scrollHeight", { configurable: true, value: 900 });
  list.scrollTop = 0;
  fireEvent.change(screen.getByPlaceholderText("Hỏi Bé Thông…"), { target: { value: "hỏi" } });
  fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
  await screen.findByText("câu trả lời mới");
  assert.equal(list.scrollTop, 900);
  cleanup();
});

test("AssistantPanel mobile: không tự đặt scrollTop của danh sách tin", async () => {
  respond("trả lời mobile");
  render(<AssistantPanel quickActions={NO_ACTIONS} mobile />);
  await historyLoaded();
  const list = screen.getByTestId("assistant-messages");
  assert.doesNotMatch(list.className, /max-h-/);
  Object.defineProperty(list, "scrollHeight", { configurable: true, value: 900 });
  list.scrollTop = 0;
  fireEvent.change(screen.getByPlaceholderText("Hỏi Bé Thông…"), { target: { value: "hỏi" } });
  fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
  await screen.findByText("trả lời mobile");
  assert.equal(list.scrollTop, 0);
  cleanup();
});

test("AssistantPanel: câu hỏi hiện ngay khi gửi, trước khi có câu trả lời, và chỉ hiện một lần sau khi trả lời", async () => {
  let release: (response: Response) => void = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    String(input) === SESSIONS_URL
      ? json({ sessions: [] })
      : new Promise<Response>((resolve) => {
          release = resolve;
        })) as typeof fetch;
  render(<AssistantPanel quickActions={NO_ACTIONS} />);
  await historyLoaded();
  fireEvent.change(screen.getByPlaceholderText("Hỏi Bé Thông…"), { target: { value: "câu hỏi đang chờ" } });
  fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
  await screen.findByText("câu hỏi đang chờ");
  assert.ok(screen.getByText("Bé Thông đang trả lời…"));
  await act(async () => release(json({ reply: "đã có trả lời", proposed_action: null })));
  await screen.findByText("đã có trả lời");
  assert.equal(screen.getAllByText("câu hỏi đang chờ").length, 1);
  cleanup();
});

test("AssistantPanel: gửi lỗi thì câu hỏi vẫn còn trong khung chat cạnh lời báo lỗi", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    String(input) === SESSIONS_URL ? json({ sessions: [] }) : new Response("{}", { status: 500 })) as typeof fetch;
  render(<AssistantPanel quickActions={NO_ACTIONS} />);
  await historyLoaded();
  fireEvent.change(screen.getByPlaceholderText("Hỏi Bé Thông…"), { target: { value: "câu hỏi bị lỗi" } });
  fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
  await screen.findByRole("button", { name: "Thử lại" });
  assert.equal(screen.getAllByText("câu hỏi bị lỗi").length, 1);
  cleanup();
});

test("AssistantPanel: đính kèm ảnh xem trước, gửi xong hiện ngay trong bubble và 415 giữ nguyên câu đã gõ", async () => {
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const revoked: string[] = [];
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:de-bai" });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: (url: string) => revoked.push(url) });
  let postCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input) === SESSIONS_URL) return json({ sessions: [] });
    postCalls += 1;
    return postCalls === 1
      ? json({ reply: "Em đã xem ảnh", proposed_action: null })
      : new Response(JSON.stringify({ success: false, error: { code: "ASSISTANT_ATTACHMENT_UNSUPPORTED" } }), { status: 415, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await historyLoaded();
    const image = new File(["ảnh"], "de-bai.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Đính kèm tệp"), { target: { files: [image] } });
    assert.equal((screen.getByAltText("Xem trước tệp đính kèm") as HTMLImageElement).src.endsWith("blob:de-bai"), true);
    fireEvent.change(screen.getByPlaceholderText("Hỏi Bé Thông…"), { target: { value: "Đọc giúp em" } });
    fireEvent.click(screen.getByLabelText("Gửi câu hỏi"));
    await screen.findByText("Em đã xem ảnh");
    assert.equal((screen.getByAltText("Tệp đính kèm: de-bai.png") as HTMLImageElement).src.endsWith("blob:de-bai"), true);

    fireEvent.change(screen.getByLabelText("Đính kèm tệp"), { target: { files: [image] } });
    fireEvent.change(screen.getByPlaceholderText("Hỏi Bé Thông…"), { target: { value: "Gửi lại ảnh này" } });
    fireEvent.click(screen.getByLabelText("Gửi câu hỏi"));
    await screen.findByText("Em chưa đọc được định dạng tệp này. Anh/chị gửi ảnh, PDF, Word, Excel, TXT hoặc CSV nhé.");
    assert.equal((screen.getByPlaceholderText("Hỏi Bé Thông…") as HTMLInputElement).value, "Gửi lại ảnh này");
  } finally {
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: originalCreate });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: originalRevoke });
    cleanup();
  }
});

test("AssistantPanel: bấm gửi là xoá ô nhập và tệp xem trước ngay; 415 trả lại cả câu lẫn tệp", async () => {
  const originalCreate = URL.createObjectURL;
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:de-bai" });
  let release: (response: Response) => void = () => undefined;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input) === SESSIONS_URL) return json({ sessions: [] });
    return new Promise<Response>((resolve) => { release = resolve; });
  }) as typeof fetch;
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await historyLoaded();
    const box = () => screen.getByPlaceholderText("Hỏi Bé Thông…") as HTMLInputElement;
    fireEvent.change(screen.getByLabelText("Đính kèm tệp"), { target: { files: [new File(["ảnh"], "de-bai.png", { type: "image/png" })] } });
    fireEvent.change(box(), { target: { value: "ảnh này có gì" } });
    fireEvent.click(screen.getByLabelText("Gửi câu hỏi"));
    await screen.findByText("Bé Thông đang trả lời…");
    assert.equal(box().value, "");
    assert.equal(screen.queryByAltText("Xem trước tệp đính kèm") === null, true);

    release(new Response(JSON.stringify({ success: false, error: { code: "ASSISTANT_ATTACHMENT_UNSUPPORTED" } }), { status: 415, headers: { "Content-Type": "application/json" } }));
    await screen.findByText("Em chưa đọc được định dạng tệp này. Anh/chị gửi ảnh, PDF, Word, Excel, TXT hoặc CSV nhé.");
    assert.equal(box().value, "ảnh này có gì");
    assert.equal(screen.queryByAltText("Xem trước tệp đính kèm") !== null, true);
    assert.equal(screen.queryByAltText("Tệp đính kèm: de-bai.png") === null, true);
  } finally {
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: originalCreate });
    cleanup();
  }
});

test("AssistantPanel: bỏ tệp và unmount đều thu hồi object URL", async () => {
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const revoked: string[] = [];
  let nextUrl = 0;
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => `blob:attachment-${++nextUrl}` });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: (url: string) => revoked.push(url) });
  respond("không gửi trong test này");
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await historyLoaded();
    const file = new File(["ảnh"], "de-bai.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Đính kèm tệp"), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Bỏ tệp đính kèm" }));
    assert.deepEqual(revoked, ["blob:attachment-1"]);

    fireEvent.change(screen.getByLabelText("Đính kèm tệp"), { target: { files: [file] } });
    cleanup();
    assert.deepEqual(revoked, ["blob:attachment-1", "blob:attachment-2"]);
  } finally {
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: originalCreate });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: originalRevoke });
    cleanup();
  }
});

test("AssistantPanel: server 413 và 415 dùng đúng copy chung, giữ nguyên câu đã gõ", async () => {
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:server-error" });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => {} });
  try {
    for (const scenario of [
      { status: 413, code: "ASSISTANT_ATTACHMENT_TOO_LARGE", copy: "Tệp này hơi lớn, anh/chị gửi ảnh tối đa 5 MB hoặc tài liệu tối đa 10 MB nhé." },
      { status: 415, code: "ASSISTANT_ATTACHMENT_UNSUPPORTED", copy: "Em chưa đọc được định dạng tệp này. Anh/chị gửi ảnh, PDF, Word, Excel, TXT hoặc CSV nhé." },
    ] as const) {
      globalThis.fetch = (async (input: RequestInfo | URL) =>
        String(input) === SESSIONS_URL
          ? json({ sessions: [] })
          : new Response(JSON.stringify({ success: false, error: { code: scenario.code } }), { status: scenario.status, headers: { "Content-Type": "application/json" } })) as typeof fetch;
      render(<AssistantPanel quickActions={NO_ACTIONS} />);
      await historyLoaded();
      fireEvent.change(screen.getByLabelText("Đính kèm tệp"), { target: { files: [new File(["ảnh"], "de-bai.png", { type: "image/png" })] } });
      fireEvent.change(screen.getByPlaceholderText("Hỏi Bé Thông…"), { target: { value: `Giữ lại ${scenario.status}` } });
      fireEvent.click(screen.getByLabelText("Gửi câu hỏi"));
      await screen.findByText(scenario.copy);
      assert.equal((screen.getByPlaceholderText("Hỏi Bé Thông…") as HTMLInputElement).value, `Giữ lại ${scenario.status}`);
      cleanup();
    }
  } finally {
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: originalCreate });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: originalRevoke });
    cleanup();
  }
});

test("AssistantPanel: chặn trước ảnh quá 5 MiB và tài liệu quá 10 MiB, không POST", async () => {
  for (const scenario of [
    { file: new File([new Uint8Array(5 * 1024 * 1024 + 1)], "lon.png", { type: "image/png" }), label: "ảnh" },
    { file: new File([new Uint8Array(10 * 1024 * 1024 + 1)], "lon.pdf", { type: "application/pdf" }), label: "tài liệu" },
  ] as const) {
    let posts = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === SESSIONS_URL) return json({ sessions: [] });
      if (init?.method === "POST") posts += 1;
      return json({ reply: "không được gọi", proposed_action: null });
    }) as typeof fetch;
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await historyLoaded();
    fireEvent.change(screen.getByLabelText("Đính kèm tệp"), { target: { files: [scenario.file] } });
    await screen.findByText("Tệp này hơi lớn, anh/chị gửi ảnh tối đa 5 MB hoặc tài liệu tối đa 10 MB nhé.");
    assert.equal(posts, 0, `${scenario.label} quá cỡ không được POST`);
    cleanup();
  }
});

test("AssistantPanel: tệp .zip, tệp quá 10 MB bị chặn tại chỗ với lời báo tiếng Việt, giữ chữ đã gõ, không POST", async () => {
  for (const scenario of [
    { file: new File([new Uint8Array([0x50, 0x4b, 3, 4])], "bai-tap.zip", { type: "application/zip" }), copy: "Em chưa đọc được định dạng tệp này. Anh/chị gửi ảnh, PDF, Word, Excel, TXT hoặc CSV nhé." },
    { file: new File([new Uint8Array([0x50, 0x4b, 3, 4])], "khong-duoi", { type: "" }), copy: "Em chưa đọc được định dạng tệp này. Anh/chị gửi ảnh, PDF, Word, Excel, TXT hoặc CSV nhé." },
    { file: new File([new Uint8Array(10 * 1024 * 1024 + 1)], "lon.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }), copy: "Tệp này hơi lớn, anh/chị gửi ảnh tối đa 5 MB hoặc tài liệu tối đa 10 MB nhé." },
  ] as const) {
    let posts = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === SESSIONS_URL) return json({ sessions: [] });
      if (init?.method === "POST") posts += 1;
      return json({ reply: "không được gọi", proposed_action: null });
    }) as typeof fetch;
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await historyLoaded();
    const field = screen.getByPlaceholderText("Hỏi Bé Thông…") as HTMLInputElement;
    fireEvent.change(field, { target: { value: `Câu đã gõ ${scenario.file.name}` } });
    fireEvent.change(screen.getByLabelText("Đính kèm tệp"), { target: { files: [scenario.file] } });
    await screen.findByText(scenario.copy);
    assert.equal(field.value, `Câu đã gõ ${scenario.file.name}`, `${scenario.file.name}: chữ đã gõ phải còn`);
    assert.equal(screen.queryByText(scenario.file.name), null, `${scenario.file.name}: không được thành tệp đính kèm`);
    assert.equal(posts, 0, `${scenario.file.name}: không được POST`);
    cleanup();
  }
});

test("AssistantPanel: .csv hệ điều hành báo MIME lạ vẫn đính kèm được theo đuôi", async () => {
  const originalCreate = URL.createObjectURL;
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:csv" });
  respond("không cần gửi");
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await historyLoaded();
    fireEvent.change(screen.getByLabelText("Đính kèm tệp"), { target: { files: [new File(["a,b"], "diem.csv", { type: "application/vnd.ms-excel" })] } });
    await screen.findByText("diem.csv");
    assert.equal(screen.queryByText("Em chưa đọc được định dạng tệp này. Anh/chị gửi ảnh, PDF, Word, Excel, TXT hoặc CSV nhé."), null);
  } finally {
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: originalCreate });
    cleanup();
  }
});

test("AssistantPanel: .exe đổi đuôi .png qua được nút chọn nhưng server 415 ⇒ báo tiếng Việt, trả lại cả câu lẫn tệp", async () => {
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:exe-png" });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => {} });
  let posted: FormData | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === SESSIONS_URL) return json({ sessions: [] });
    posted = init?.body as FormData;
    return new Response(JSON.stringify({ success: false, error: { code: "ASSISTANT_ATTACHMENT_UNSUPPORTED" } }), { status: 415, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await historyLoaded();
    fireEvent.change(screen.getByLabelText("Đính kèm tệp"), { target: { files: [new File([new Uint8Array([0x4d, 0x5a, 0x90, 0])], "anh.png", { type: "image/png" })] } });
    const field = screen.getByPlaceholderText("Hỏi Bé Thông…") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "Xem ảnh giúp em" } });
    fireEvent.click(screen.getByLabelText("Gửi câu hỏi"));
    await screen.findByText("Em chưa đọc được định dạng tệp này. Anh/chị gửi ảnh, PDF, Word, Excel, TXT hoặc CSV nhé.");
    assert.ok(posted instanceof FormData, "tệp phải được gửi lên server để kiểm magic bytes");
    assert.equal(field.value, "Xem ảnh giúp em");
    assert.ok(screen.getByAltText("Xem trước tệp đính kèm"), "tệp được trả lại ô soạn");
  } finally {
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: originalCreate });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: originalRevoke });
    cleanup();
  }
});

test("AssistantPanel: input accept chứa đúng toàn bộ MIME cho phép", async () => {
  respond("không cần gửi");
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await historyLoaded();
    const accept = (screen.getByLabelText("Đính kèm tệp") as HTMLInputElement).accept.split(",");
    assert.deepEqual(new Set(accept), new Set([
      "image/jpeg", "image/png", "image/webp", "application/pdf",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/plain", "text/csv",
    ]));
  } finally {
    cleanup();
  }
});

test("AssistantPanel: thử lại câu hỏi nhanh vẫn hiện nhãn nút, không lộ prompt nội bộ", async () => {
  let calls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input) === SESSIONS_URL) return json({ sessions: [] });
    calls += 1;
    return calls === 1 ? new Response("{}", { status: 500 }) : json({ reply: "trả lời sau khi thử lại", proposed_action: null });
  }) as typeof fetch;
  render(<AssistantPanel quickActions={[{ kind: "ask", label: "Nhãn hỏi nhanh", prompt: "Prompt nội bộ bí mật" }]} />);
  await historyLoaded();
  fireEvent.click(screen.getByRole("button", { name: "Nhãn hỏi nhanh" }));
  fireEvent.click(await screen.findByRole("button", { name: "Thử lại" }));
  await screen.findByText("trả lời sau khi thử lại");
  assert.ok(screen.queryByText("Prompt nội bộ bí mật") === null, "không được hiện prompt nội bộ");
  assert.equal(screen.getAllByText("Nhãn hỏi nhanh").length, 2);
  cleanup();
});

test("Bé Thông là thẻ thường có đầu thẻ chữ thường ở khung desktop và thẻ trang chủ mobile, không dải màu; sheet mobile giữ tiêu đề thường", async () => {
  respond("ok");
  const desktop = render(<AssistantPanel quickActions={NO_ACTIONS} />);
  await historyLoaded();
  const panel = desktop.container.querySelector('section[aria-label="Bé Thông"]') as HTMLElement;
  assert.equal(panel.getAttribute("data-variant"), "thuong");
  const desktopHeader = within(desktop.container).getByTestId("assistant-header");
  assert.doesNotMatch(desktopHeader.className, /bg-primary/);
  assert.match(within(desktopHeader).getByRole("heading", { name: "Bé Thông" }).className, /kieu-title-sm/);
  cleanup();

  respond("ok");
  const sheet = render(<AssistantPanel quickActions={NO_ACTIONS} mobile />);
  await historyLoaded();
  assert.doesNotMatch(within(sheet.container).getByTestId("assistant-header").className, /bg-primary/);
  cleanup();

  const entry = render(<AssistantEntry openerRef={{ current: null }} onOpen={() => {}} onAsk={() => {}} quickActions={NO_ACTIONS} />);
  const heading = within(entry.container).getByRole("heading", { name: "Bé Thông" });
  assert.match(heading.className, /kieu-title-sm/);
  assert.doesNotMatch(within(entry.container).getByTestId("assistant-header").className, /bg-primary/);
  assert.equal(entry.container.querySelector('section[aria-label="Bé Thông"]')?.getAttribute("data-variant"), "thuong");
  cleanup();
});
