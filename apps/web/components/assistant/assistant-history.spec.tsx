import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AssistantPanel } from "./AssistantPanel.js";
import { pairTurns } from "./assistant-history.js";
import { ASSISTANT_SESSION_LIST_MAX, assistantSessionDetailResponseSchema, assistantSessionsResponseSchema, type AssistantSessionSummary, type AssistantSessionTurn } from "@/lib/schemas";

const NO_ACTIONS = [] as const;
const SESSIONS = "/v1/me/assistant/sessions";
const SESSION_A = "6f1c1a52-6a3e-4b7e-9c58-1f5d5d0d2a11";
const SESSION_B = "0b2f9a4e-1d3c-4e5f-8a6b-7c8d9e0f1a22";

type Call = { readonly method: string; readonly url: string };

function ok(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ success: true, data }), { status, headers: { "Content-Type": "application/json" } });
}

function failure(status: number, code = "X"): Response {
  return new Response(JSON.stringify({ success: false, error: { code, message: "x" } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function summary(id: string, question: string, isCurrent: boolean): AssistantSessionSummary {
  return {
    id,
    started_at: "2026-09-24T01:00:00.000Z",
    last_at: "2026-09-24T02:00:00.000Z",
    is_current: isCurrent,
    first_question: question,
  };
}

function turns(question: string, reply: string): AssistantSessionTurn[] {
  return [
    { role: "user", content: question, channel: "web", created_at: "2026-09-24T01:00:00.000Z" },
    { role: "assistant", content: reply, channel: "zalo", created_at: "2026-09-24T01:00:00.000Z" },
  ];
}

/** Như `fetch` thật: huỷ bằng `AbortSignal` thì lời gọi đang treo bị từ chối bằng `AbortError`. */
function abortable(pending: Response | Promise<Response>, signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const abort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });
    Promise.resolve(pending).then(resolve, reject);
  });
}

/** Fetch giả theo route; ghi lại mọi lời gọi. Route không khai ⇒ lỗi mạng, để test không lỡ dựa vào nó. */
function installApi(routes: {
  sessions?: () => Response | Promise<Response>;
  detail?: (id: string) => Response | Promise<Response>;
  remove?: (id: string) => Response | Promise<Response>;
  post?: () => Response | Promise<Response>;
}): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    const respond = (pending: () => Response | Promise<Response>) => abortable(pending(), init?.signal);
    if (url === SESSIONS && method === "GET" && routes.sessions) return respond(routes.sessions);
    if (url.startsWith(`${SESSIONS}/`)) {
      const id = decodeURIComponent(url.slice(SESSIONS.length + 1));
      if (method === "GET" && routes.detail) return respond(() => routes.detail?.(id) as Response);
      if (method === "DELETE" && routes.remove) return respond(() => routes.remove?.(id) as Response);
    }
    if (url === "/v1/me/assistant/messages" && method === "POST" && routes.post) return respond(routes.post);
    throw new TypeError(`unrouted ${method} ${url}`);
  }) as typeof fetch;
  return calls;
}

async function historyLoaded() {
  await waitFor(() => assert.ok(screen.queryByText("Đang tải cuộc trò chuyện…") === null));
}

test("schema danh sách phiên nhận đúng trần 100 phần tử và từ chối 101", () => {
  const list = (n: number) => ({
    success: true,
    data: { sessions: Array.from({ length: n }, (_, i) => summary(`${SESSION_A.slice(0, -3)}${String(i).padStart(3, "0")}`, "q", false)) },
  });
  assert.equal(ASSISTANT_SESSION_LIST_MAX, 100);
  assert.equal(assistantSessionsResponseSchema.safeParse(list(100)).success, true);
  assert.equal(assistantSessionsResponseSchema.safeParse(list(101)).success, false);
});

test("schema chi tiết phiên nhận tệp đầy đủ và vẫn nhận lượt cũ không có tệp", () => {
  const detail = (tep?: { ten: string; mime: string; url: string; expires_at: string }) => ({
    success: true,
    data: {
      id: SESSION_A,
      started_at: "2026-09-24T01:00:00.000Z",
      last_at: "2026-09-24T02:00:00.000Z",
      is_current: true,
      turns: [{ role: "user", content: "Xem giúp em", channel: "web", created_at: "2026-09-24T01:00:00.000Z", ...(tep ? { tep } : {}) }],
    },
  });
  const withAttachment = assistantSessionDetailResponseSchema.safeParse(detail({
    ten: "de-bai.png",
    mime: "image/png",
    url: "https://r2.example/de-bai.png?signature=short-lived",
    expires_at: "2026-09-24T01:15:00.000Z",
  }));
  assert.equal(withAttachment.success, true);
  if (withAttachment.success) {
    assert.deepEqual(withAttachment.data.data.turns[0]?.tep, {
      ten: "de-bai.png",
      mime: "image/png",
      url: "https://r2.example/de-bai.png?signature=short-lived",
      expires_at: "2026-09-24T01:15:00.000Z",
    });
  }
  assert.equal(assistantSessionDetailResponseSchema.safeParse(detail()).success, true);
});

test("pairTurns ghép user → assistant thành cặp và bỏ lượt lẻ", () => {
  const list = [
    { role: "assistant", content: "mồ côi", channel: "web", created_at: "" },
    ...turns("hỏi 1", "đáp 1"),
    ...turns("hỏi 2", "đáp 2"),
    { role: "user", content: "chưa được đáp", channel: "web", created_at: "" },
  ] satisfies AssistantSessionTurn[];
  assert.deepEqual(pairTurns(list), [
    { question: "hỏi 1", reply: "đáp 1" },
    { question: "hỏi 2", reply: "đáp 2" },
  ]);
  assert.deepEqual(pairTurns([]), []);
});

test("mở panel ⇒ thấy lại phiên hiện tại, kể cả lượt đến từ kênh khác", async () => {
  const calls = installApi({
    sessions: () => ok({ sessions: [summary(SESSION_A, "hỏi 1", true), summary(SESSION_B, "cũ", false)] }),
    detail: (id) => ok({ ...summary(id, "", true), turns: turns("Chia nhỏ là sao", "Là tách việc lớn thành việc nhỏ") }),
  });
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await waitFor(() => assert.ok(screen.getByText("Là tách việc lớn thành việc nhỏ")));
    assert.ok(screen.getByText("Chia nhỏ là sao"));
    assert.deepEqual(calls.map((call) => `${call.method} ${call.url}`), [`GET ${SESSIONS}`, `GET ${SESSIONS}/${SESSION_A}`]);
  } finally {
    cleanup();
  }
});

test("lịch sử có tệp hiện ảnh nội tuyến và tài liệu là link mở tab mới", async () => {
  installApi({
    sessions: () => ok({ sessions: [summary(SESSION_A, "Xem giúp em", true)] }),
    detail: (id) => ok({
      ...summary(id, "", true),
      turns: [
        { role: "user", content: "Xem ảnh", channel: "web", created_at: "2026-09-24T01:00:00.000Z", tep: { ten: "de-bai.png", mime: "image/png", url: "https://r2.example/de-bai.png?signature=short-lived", expires_at: "2026-09-24T01:15:00.000Z" } },
        { role: "assistant", content: "Ảnh rõ rồi", channel: "web", created_at: "2026-09-24T01:00:01.000Z" },
        { role: "user", content: "Xem tài liệu", channel: "web", created_at: "2026-09-24T01:01:00.000Z", tep: { ten: "bai-tap.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", url: "https://r2.example/bai-tap.docx?signature=short-lived", expires_at: "2026-09-24T01:15:00.000Z" } },
        { role: "assistant", content: "Tài liệu có 3 ý", channel: "web", created_at: "2026-09-24T01:01:01.000Z" },
      ],
    }),
  });
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    const image = await screen.findByAltText("Tệp đính kèm: de-bai.png") as HTMLImageElement;
    assert.equal(image.src.includes("de-bai.png?signature=short-lived"), true);
    const document = screen.getByRole("link", { name: "Mở tệp đính kèm bai-tap.docx" });
    assert.equal(document.getAttribute("target"), "_blank");
    assert.equal(document.getAttribute("href"), "https://r2.example/bai-tap.docx?signature=short-lived");
    assert.equal(document.textContent, "bai-tap.docxWord");
  } finally {
    cleanup();
  }
});

test("không có phiên hiện tại ⇒ khung trò chuyện trống và không tải chi tiết phiên cũ", async () => {
  const calls = installApi({ sessions: () => ok({ sessions: [summary(SESSION_B, "hỏi cũ", false)] }) });
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await historyLoaded();
    assert.equal(screen.queryAllByText("hỏi cũ").length, 0);
    assert.deepEqual(calls.map((call) => call.url), [SESSIONS]);
  } finally {
    cleanup();
  }
});

test("chưa tải xong lịch sử thì chưa gửi được; tải xong mới gửi", async () => {
  let release: (response: Response) => void = () => {};
  const calls = installApi({
    sessions: () => new Promise<Response>((resolve) => (release = resolve)),
    post: () => ok({ reply: "Đã nhận", proposed_action: null }),
  });
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    fireEvent.change(screen.getByPlaceholderText("Hỏi Bé Thông…"), { target: { value: "Xin giúp" } });
    const send = screen.getByLabelText("Gửi câu hỏi") as HTMLButtonElement;
    assert.equal(send.disabled, true);
    fireEvent.submit(send.closest("form") as HTMLFormElement);
    assert.equal(calls.filter((call) => call.method === "POST").length, 0);

    release(ok({ sessions: [] }));
    await historyLoaded();
    assert.equal((screen.getByLabelText("Gửi câu hỏi") as HTMLButtonElement).disabled, false);
    fireEvent.click(screen.getByLabelText("Gửi câu hỏi"));
    await waitFor(() => assert.ok(screen.getByText("Đã nhận")));
  } finally {
    cleanup();
  }
});

test("lỗi tải lịch sử: báo nhẹ, có Tải lại, và vẫn hỏi được", async () => {
  let failing = true;
  installApi({
    sessions: () => (failing ? failure(502) : ok({ sessions: [summary(SESSION_A, "q", true)] })),
    detail: (id) => ok({ ...summary(id, "", true), turns: turns("Câu cũ", "Đáp cũ") }),
  });
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await waitFor(() => assert.ok(screen.getByText("Chưa tải được cuộc trò chuyện trước.")));
    assert.equal((screen.getByPlaceholderText("Hỏi Bé Thông…") as HTMLInputElement).disabled, false);
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Tải lại" }));
    await waitFor(() => assert.ok(screen.getByText("Đáp cũ")));
    assert.equal(screen.queryAllByText("Chưa tải được cuộc trò chuyện trước.").length, 0);
  } finally {
    cleanup();
  }
});

test("lịch sử không trả lời kịp ⇒ coi như lỗi tải, panel không treo và vẫn hỏi được", async () => {
  installApi({
    sessions: () => new Promise<Response>(() => {}),
    post: () => ok({ reply: "Đã nhận", proposed_action: null }),
  });
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} historyTimeoutMs={30} />);
    await waitFor(() => assert.ok(screen.getByText("Chưa tải được cuộc trò chuyện trước.")));
    fireEvent.change(screen.getByPlaceholderText("Hỏi Bé Thông…"), { target: { value: "Xin giúp" } });
    fireEvent.click(screen.getByLabelText("Gửi câu hỏi"));
    await waitFor(() => assert.ok(screen.getByText("Đã nhận")));
  } finally {
    cleanup();
  }
});

test("danh sách phiên cũ: mở ra đọc lại được, có nút quay lại", async () => {
  installApi({
    sessions: () => ok({ sessions: [summary(SESSION_A, "Hỏi phiên nay", true), summary(SESSION_B, "Hỏi phiên cũ", false)] }),
    detail: (id) =>
      ok({ ...summary(id, "", id === SESSION_A), turns: id === SESSION_B ? turns("Hỏi phiên cũ", "Đáp phiên cũ") : turns("Hỏi phiên nay", "Đáp phiên nay") }),
  });
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await waitFor(() => assert.ok(screen.getByText("Đáp phiên nay")));
    fireEvent.click(screen.getByRole("button", { name: "Các cuộc trò chuyện trước" }));
    const list = await screen.findByRole("list", { name: "Các cuộc trò chuyện" });
    assert.equal(within(list).getAllByRole("listitem").length, 2);
    fireEvent.click(within(list).getByRole("button", { name: /Hỏi phiên cũ/ }));
    await waitFor(() => assert.ok(screen.getByText("Đáp phiên cũ")));
    fireEvent.click(screen.getByRole("button", { name: /Các cuộc trò chuyện$/ }));
    await screen.findByRole("list", { name: "Các cuộc trò chuyện" });
    fireEvent.click(screen.getByRole("button", { name: "Quay lại trò chuyện" }));
    assert.ok(screen.getByText("Đáp phiên nay"));
  } finally {
    cleanup();
  }
});

test("xoá phiên cũ có xác nhận: gọi DELETE đúng phiên, phiên biến khỏi danh sách, chat hiện tại còn nguyên", async () => {
  let sessions = [summary(SESSION_A, "Hỏi phiên nay", true), summary(SESSION_B, "Hỏi phiên cũ", false)];
  const calls = installApi({
    sessions: () => ok({ sessions }),
    detail: (id) => ok({ ...summary(id, "", id === SESSION_A), turns: turns(id === SESSION_B ? "Hỏi phiên cũ" : "Hỏi phiên nay", id === SESSION_B ? "Đáp phiên cũ" : "Đáp phiên nay") }),
    remove: (id) => {
      sessions = sessions.filter((session) => session.id !== id);
      return ok({ deleted: true });
    },
  });
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await waitFor(() => assert.ok(screen.getByText("Đáp phiên nay")));
    fireEvent.click(screen.getByRole("button", { name: "Các cuộc trò chuyện trước" }));
    const list = await screen.findByRole("list", { name: "Các cuộc trò chuyện" });
    fireEvent.click(within(list).getByRole("button", { name: /Hỏi phiên cũ/ }));
    await waitFor(() => assert.ok(screen.getByText("Đáp phiên cũ")));

    fireEvent.click(screen.getByRole("button", { name: "Xoá cuộc trò chuyện này" }));
    const hop = screen.getByRole("dialog", { name: "Xoá cuộc trò chuyện này?" });
    assert.ok(within(hop).getByText("Xoá rồi không khôi phục được."));
    assert.equal(calls.filter((call) => call.method === "DELETE").length, 0, "chưa xác nhận thì chưa xoá");
    fireEvent.click(within(hop).getByRole("button", { name: "Xoá" }));

    await waitFor(() => assert.equal(calls.filter((call) => call.method === "DELETE").length, 1));
    assert.deepEqual(calls.find((call) => call.method === "DELETE"), { method: "DELETE", url: `${SESSIONS}/${SESSION_B}` });
    const after = await screen.findByRole("list", { name: "Các cuộc trò chuyện" });
    await waitFor(() => assert.equal(within(after).getAllByRole("listitem").length, 1));
    assert.equal(screen.queryAllByText("Hỏi phiên cũ").length, 0);
    fireEvent.click(screen.getByRole("button", { name: "Quay lại trò chuyện" }));
    assert.ok(screen.getByText("Đáp phiên nay"), "xoá phiên cũ không đụng cuộc trò chuyện đang hiện");
  } finally {
    cleanup();
  }
});

test("Huỷ: không xoá gì", async () => {
  const calls = installApi({
    sessions: () => ok({ sessions: [summary(SESSION_B, "Hỏi phiên cũ", false)] }),
    detail: (id) => ok({ ...summary(id, "", false), turns: turns("Hỏi phiên cũ", "Đáp phiên cũ") }),
  });
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await historyLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Các cuộc trò chuyện trước" }));
    fireEvent.click(await screen.findByRole("button", { name: /Hỏi phiên cũ/ }));
    await waitFor(() => assert.ok(screen.getByText("Đáp phiên cũ")));
    fireEvent.click(screen.getByRole("button", { name: "Xoá cuộc trò chuyện này" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Huỷ" }));
    assert.equal(screen.queryAllByRole("dialog").length, 0);
    assert.equal(calls.filter((call) => call.method === "DELETE").length, 0);
    assert.ok(screen.getByRole("button", { name: "Xoá cuộc trò chuyện này" }));
  } finally {
    cleanup();
  }
});

test("xoá phiên đang trò chuyện ⇒ khung trò chuyện trống", async () => {
  let sessions = [summary(SESSION_A, "Hỏi phiên nay", true)];
  installApi({
    sessions: () => ok({ sessions }),
    detail: (id) => ok({ ...summary(id, "", true), turns: turns("Hỏi phiên nay", "Đáp phiên nay") }),
    remove: () => {
      sessions = [];
      return ok({ deleted: true });
    },
  });
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await waitFor(() => assert.ok(screen.getByText("Đáp phiên nay")));
    fireEvent.click(screen.getByRole("button", { name: "Các cuộc trò chuyện trước" }));
    fireEvent.click(await screen.findByRole("button", { name: /Hỏi phiên nay/ }));
    await waitFor(() => assert.ok(screen.getAllByText("Đáp phiên nay").length > 0));
    fireEvent.click(screen.getByRole("button", { name: "Xoá cuộc trò chuyện này" }));
    fireEvent.click(screen.getByRole("button", { name: "Xoá" }));
    await waitFor(() => assert.ok(screen.getByText("Chưa có cuộc trò chuyện nào.")));
    fireEvent.click(screen.getByRole("button", { name: "Quay lại trò chuyện" }));
    assert.equal(screen.queryAllByText("Đáp phiên nay").length, 0);
  } finally {
    cleanup();
  }
});

test("xoá lỗi: báo lỗi và giữ nguyên phiên; 404 mã khác vẫn là lỗi; chỉ 404 NOT_FOUND coi như đã xoá", async () => {
  let remove: () => Response = () => failure(502);
  installApi({
    sessions: () => ok({ sessions: [summary(SESSION_B, "Hỏi phiên cũ", false)] }),
    detail: (id) => ok({ ...summary(id, "", false), turns: turns("Hỏi phiên cũ", "Đáp phiên cũ") }),
    remove: () => remove(),
  });
  try {
    render(<AssistantPanel quickActions={NO_ACTIONS} />);
    await historyLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Các cuộc trò chuyện trước" }));
    fireEvent.click(await screen.findByRole("button", { name: /Hỏi phiên cũ/ }));
    await waitFor(() => assert.ok(screen.getByText("Đáp phiên cũ")));

    fireEvent.click(screen.getByRole("button", { name: "Xoá cuộc trò chuyện này" }));
    fireEvent.click(screen.getByRole("button", { name: "Xoá" }));
    await waitFor(() => assert.ok(within(screen.getByRole("dialog")).getByText("Chưa xoá được, thử lại nhé.")));
    assert.ok(screen.getByText("Đáp phiên cũ"));

    remove = () => failure(404, "SESSION_NOT_FOUND");
    fireEvent.click(screen.getByRole("button", { name: "Xoá" }));
    await waitFor(() => assert.ok(screen.getByText("Chưa xoá được, thử lại nhé.")));
    assert.ok(screen.getByText("Đáp phiên cũ"), "404 mã khác không được coi là đã xoá");

    remove = () => failure(404, "NOT_FOUND");
    fireEvent.click(screen.getByRole("button", { name: "Xoá" }));
    await waitFor(() => assert.ok(screen.queryByText("Đáp phiên cũ") === null));
  } finally {
    cleanup();
  }
});
