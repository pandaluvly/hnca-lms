import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderInShell } from "../../../../test/kit.js";
import QuanTriDonWebsitePage from "./page.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function order(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    ma_don_hang: `WEB-${id}`,
    ma_lop: "K01",
    ho_ten: `Người mua ${id}`,
    email: `mua${id}@gmail.com`,
    sdt: "0901234567",
    so_tien_da_thanh_toan: 3_000_000,
    trang_thai: "needs_review",
    ly_do_review: "cohort_full",
    received_at: "2026-10-02T03:00:00.000Z",
    processed_at: null,
    resolved_at: null,
    staff_notified_at: null,
    ...overrides,
  };
}

interface Call {
  url: string;
  method: string;
  body: unknown;
}

interface StubOptions {
  roles?: readonly string[];
  /** Trang đầu theo `trang_thai`; trang sau cursor "c2" luôn trả `page2`. */
  pages?: Partial<Record<string, ReturnType<typeof order>[]>>;
  nextCursor?: string | null;
  page2?: ReturnType<typeof order>[];
  listStatus?: number;
  /** Phản hồi của lệnh ghi (mặc định thành công). */
  command?: { status: number; code?: string; data?: unknown };
  /** Giữ lệnh ghi treo tới khi gọi `release()`. */
  hold?: boolean;
}

function stubNet(options: StubOptions = {}) {
  const calls: Call[] = [];
  let release = () => {};
  const held = options.hold ? new Promise<void>((resolve) => { release = resolve; }) : null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    if (url === "/v1/me") {
      return json({ success: true, data: { id: 1, email: "admin@example.test", ho_ten: "Admin", avatar_url: null, sdt: null, roles: options.roles ?? ["academic_admin"] } });
    }
    if (url.startsWith("/v1/admin/website-orders?") && method === "GET") {
      if ((options.listStatus ?? 200) !== 200) {
        return json({ success: false, error: { code: "E", message: "…", details: null, correlation_id: "c" } }, options.listStatus);
      }
      const q = new URL(url, "http://x").searchParams;
      if (q.get("cursor") === "c2") return json({ success: true, next_cursor: null, data: options.page2 ?? [] });
      const rows = options.pages?.[q.get("trang_thai") ?? ""] ?? [];
      return json({ success: true, next_cursor: options.nextCursor ?? null, data: rows });
    }
    if (/^\/v1\/admin\/website-orders\/\d+$/.test(url) && method === "GET") {
      const id = url.split("/").at(-1)!;
      return json({
        success: true,
        data: {
          ...order(id),
          payload: { ma_don_hang: `WEB-${id}`, utm_source: "facebook", gia_niem_yet: 3_500_000 },
          order_id: null,
          ghi_chu_xu_ly: null,
          resolved_by: null,
        },
      });
    }
    if (method === "POST" && url.startsWith("/v1/admin/website-orders/")) {
      if (held !== null) await held;
      const command = options.command ?? { status: 200 };
      if (command.status !== 200) {
        return json({ success: false, error: { code: command.code ?? "E", message: "…", details: null, correlation_id: "c" } }, command.status);
      }
      const id = url.split("/").at(-2)!;
      const data = command.data ?? (url.endsWith("/xu-ly-lai")
        ? { id, ma_don_hang: `WEB-${id}`, trang_thai: "processed", ly_do_review: null, order_id: "90" }
        : { id, ma_don_hang: `WEB-${id}`, trang_thai: "resolved", ly_do_review: "cohort_full", order_id: null });
      return json({ success: true, data });
    }
    return json({ success: false, error: { code: "method_not_allowed" } }, 405);
  }) as typeof fetch;
  return { calls, release: () => release(), restore: () => { globalThis.fetch = originalFetch; } };
}

async function open() {
  await act(async () => { renderInShell(<QuanTriDonWebsitePage />); });
}

const listGets = (calls: Call[]) => calls.filter((c) => c.method === "GET" && c.url.startsWith("/v1/admin/website-orders?")).map((c) => c.url);
const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST");

test("mặc định tải tab Cần xử lý, hiện lý do tiếng Việt, số tiền và người mua", async () => {
  const { calls, restore } = stubNet({ pages: { needs_review: [order("5")] } });
  try {
    await open();
    await waitFor(() => assert.ok(screen.getByText("Đơn WEB-5")));
    assert.deepEqual(listGets(calls), ["/v1/admin/website-orders?trang_thai=needs_review"]);
    assert.ok(screen.getByText(/Trạng thái: Cần xử lý — Lớp đã đủ chỗ/));
    assert.ok(screen.getByText(/3\.000\.000 đ/));
    assert.ok(screen.getByText(/Người mua 5 · mua5@gmail.com · 0901234567/));
    const tab = screen.getByRole("tab", { name: "Cần xử lý" });
    assert.equal(tab.getAttribute("aria-selected"), "true");
    assert.equal(screen.getByRole("tab", { name: "Tất cả" }).getAttribute("aria-selected"), "false");
    assert.equal(screen.getByRole("tabpanel").getAttribute("aria-labelledby"), tab.id, "panel lấy tên từ thẻ đang chọn");
    assert.equal(tab.getAttribute("aria-controls"), screen.getByRole("tabpanel").id);
  } finally {
    restore();
    cleanup();
  }
});

test("trường trống không in '—'; giờ nhận dạng '10:00 · Thứ Sáu, 02/10/2026' như hạn nộp bài", async () => {
  const { restore } = stubNet({ pages: { needs_review: [order("6", { ma_lop: null, sdt: null, so_tien_da_thanh_toan: null }), order("7", { ho_ten: null, email: null, sdt: null })] } });
  try {
    await open();
    await waitFor(() => assert.ok(screen.getByText("Đơn WEB-6")));
    const the6 = screen.getByText("Đơn WEB-6").closest("li")!;
    assert.ok(within(the6).getByText("nhận lúc 10:00 · Thứ Sáu, 02/10/2026"), "không còn 'Lớp: —' hay '—' cho số tiền");
    assert.ok(within(the6).getByText("Người mua 6 · mua6@gmail.com"));
    assert.equal(within(the6).queryAllByText(/·\s*—|—\s*·/).length, 0);
    const the7 = screen.getByText("Đơn WEB-7").closest("li")!;
    assert.ok(within(the7).getByText("Đơn không có thông tin người mua."));
  } finally {
    restore();
    cleanup();
  }
});

test("tab Đã xử lý và Tất cả gọi đúng bộ lọc; đơn không cần xử lý không có nút lệnh", async () => {
  const { calls, restore } = stubNet({
    pages: {
      needs_review: [],
      da_xu_ly: [order("6", { trang_thai: "resolved" })],
      all: [order("7", { trang_thai: "processed", ly_do_review: null })],
    },
  });
  try {
    await open();
    await waitFor(() => assert.ok(screen.getByText("Không có đơn nào cần xử lý.")));
    await userEvent.click(screen.getByRole("tab", { name: "Đã xử lý" }));
    await waitFor(() => assert.ok(screen.getByText(/Đã xử lý ngoài hệ thống — Lớp đã đủ chỗ/)));
    await userEvent.click(screen.getByRole("tab", { name: "Tất cả" }));
    await waitFor(() => assert.ok(screen.getByText("Trạng thái: Đã ghi danh")));
    assert.deepEqual(listGets(calls), [
      "/v1/admin/website-orders?trang_thai=needs_review",
      "/v1/admin/website-orders?trang_thai=da_xu_ly",
      "/v1/admin/website-orders?trang_thai=all",
    ]);
    assert.equal(screen.queryAllByRole("button", { name: "Xử lý lại" }).length, 0);
    assert.equal(screen.queryAllByRole("button", { name: "Đánh dấu đã xử lý" }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("Xử lý lại: POST đúng đơn một lần, nút khoá khi đang gửi, xong thì tải lại danh sách", async () => {
  const { calls, release, restore } = stubNet({ pages: { needs_review: [order("5")] }, hold: true });
  try {
    await open();
    const button = await waitFor(() => screen.getByRole("button", { name: "Xử lý lại" }));
    await userEvent.click(button);
    const pendingButton = await waitFor(() => screen.getByRole("button", { name: "Đang xử lý lại…" }));
    assert.equal(pendingButton.hasAttribute("disabled"), true);
    assert.equal(screen.getByRole("button", { name: "Đánh dấu đã xử lý" }).hasAttribute("disabled"), true);
    await userEvent.click(pendingButton);
    assert.deepEqual(posts(calls).map((c) => c.url), ["/v1/admin/website-orders/5/xu-ly-lai"]);
    await act(async () => { release(); });
    await waitFor(() => assert.ok(screen.getByRole("status")));
    assert.match(screen.getByRole("status").textContent ?? "", /WEB-5: đã ghi danh học viên vào lớp/);
    assert.equal(listGets(calls).length, 2);
  } finally {
    restore();
    cleanup();
  }
});

test("Xử lý lại vẫn còn xung đột ⇒ báo lý do mới", async () => {
  const { restore } = stubNet({
    pages: { needs_review: [order("5")] },
    command: { status: 200, data: { id: "5", ma_don_hang: "WEB-5", trang_thai: "needs_review", ly_do_review: "phone_taken", order_id: null } },
  });
  try {
    await open();
    await userEvent.click(await waitFor(() => screen.getByRole("button", { name: "Xử lý lại" })));
    await waitFor(() => assert.match(screen.getByRole("status").textContent ?? "", /vẫn chưa ghi danh được — Số điện thoại đã thuộc tài khoản khác/));
  } finally {
    restore();
    cleanup();
  }
});

test("Đánh dấu đã xử lý: bắt buộc ghi chú, POST đúng body, nút khoá khi đang gửi", async () => {
  const { calls, release, restore } = stubNet({ pages: { needs_review: [order("5")] }, hold: true });
  try {
    await open();
    await userEvent.click(await waitFor(() => screen.getByRole("button", { name: "Đánh dấu đã xử lý" })));
    const hop = screen.getByRole("dialog", { name: "Đánh dấu đơn WEB-5 đã xử lý?" });
    const confirm = within(hop).getByRole("button", { name: "Xác nhận đã xử lý" });
    assert.equal(confirm.hasAttribute("disabled"), true);
    const box = within(hop).getByLabelText(/Ghi chú xử lý/);
    assert.ok(document.activeElement === box, "mở hộp thì focus vào ô ghi chú");
    await userEvent.type(box, "   ");
    assert.equal(confirm.hasAttribute("disabled"), true);
    await userEvent.type(box, "Đã hoàn tiền cho khách");
    assert.equal(confirm.hasAttribute("disabled"), false);
    await userEvent.click(confirm);
    const saving = await waitFor(() => screen.getByRole("button", { name: "Đang lưu…" }));
    assert.equal(saving.hasAttribute("disabled"), true);
    assert.equal(screen.getByRole("button", { name: "Xử lý lại" }).hasAttribute("disabled"), true);
    await userEvent.click(saving);
    assert.deepEqual(posts(calls), [
      { url: "/v1/admin/website-orders/5/da-xu-ly", method: "POST", body: { ghi_chu: "Đã hoàn tiền cho khách" } },
    ]);
    await act(async () => { release(); });
    await waitFor(() => assert.match(screen.getByRole("status").textContent ?? "", /WEB-5: đã đánh dấu đã xử lý/));
    assert.equal(screen.queryAllByRole("dialog").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("Đánh dấu đã xử lý bị 409 ⇒ câu lỗi hiện trong hộp, hộp vẫn mở giữ ghi chú", async () => {
  const { restore } = stubNet({ pages: { needs_review: [order("5")] }, command: { status: 409, code: "INVALID_STATE_TRANSITION" } });
  try {
    await open();
    await userEvent.click(await waitFor(() => screen.getByRole("button", { name: "Đánh dấu đã xử lý" })));
    const hop = screen.getByRole("dialog", { name: "Đánh dấu đơn WEB-5 đã xử lý?" });
    await userEvent.type(within(hop).getByLabelText(/Ghi chú xử lý/), "Đã hoàn tiền");
    await userEvent.click(within(hop).getByRole("button", { name: "Xác nhận đã xử lý" }));
    await waitFor(() => assert.ok(within(screen.getByRole("dialog")).getByText("Đơn này vừa được xử lý ở nơi khác — tải lại danh sách.")));
    assert.equal((within(screen.getByRole("dialog")).getByLabelText(/Ghi chú xử lý/) as HTMLTextAreaElement).value, "Đã hoàn tiền");
    await userEvent.keyboard("{Escape}");
    assert.equal(screen.queryAllByRole("dialog").length, 0);
    assert.ok(document.activeElement === screen.getByRole("button", { name: "Đánh dấu đã xử lý" }), "đóng hộp thì focus về nút đã mở");
  } finally {
    restore();
    cleanup();
  }
});

test("409 khi bấm ⇒ báo đơn đã được xử lý ở nơi khác", async () => {
  const { restore } = stubNet({ pages: { needs_review: [order("5")] }, command: { status: 409, code: "INVALID_STATE_TRANSITION" } });
  try {
    await open();
    await userEvent.click(await waitFor(() => screen.getByRole("button", { name: "Xử lý lại" })));
    await waitFor(() => assert.ok(screen.getByText("Đơn này vừa được xử lý ở nơi khác — tải lại danh sách.")));
  } finally {
    restore();
    cleanup();
  }
});

test("422 khi Xử lý lại ⇒ báo dữ liệu đơn không hợp lệ, chỉ cách Đánh dấu đã xử lý", async () => {
  const { restore } = stubNet({ pages: { needs_review: [order("5")] }, command: { status: 422, code: "UNPROCESSABLE_ENTITY" } });
  try {
    await open();
    await userEvent.click(await waitFor(() => screen.getByRole("button", { name: "Xử lý lại" })));
    await waitFor(() =>
      assert.ok(
        screen.getByText(
          'Dữ liệu đơn đã lưu không còn hợp lệ nên không xử lý lại được. Hãy xử lý ngoài hệ thống rồi bấm "Đánh dấu đã xử lý".',
        ),
      ),
    );
  } finally {
    restore();
    cleanup();
  }
});

test("409 đơn đang bị giữ ⇒ báo thử lại sau vài giây", async () => {
  const { restore } = stubNet({ pages: { needs_review: [order("5")] }, command: { status: 409, code: "CONCURRENT_REQUEST_IN_PROGRESS" } });
  try {
    await open();
    await userEvent.click(await waitFor(() => screen.getByRole("button", { name: "Xử lý lại" })));
    await waitFor(() => assert.ok(screen.getByText("Đơn này đang được hệ thống xử lý — thử lại sau vài giây.")));
  } finally {
    restore();
    cleanup();
  }
});

test("Xem chi tiết tải đúng đơn và hiện mọi trường website gửi", async () => {
  const { calls, restore } = stubNet({ pages: { needs_review: [order("5")] } });
  try {
    await open();
    await userEvent.click(await waitFor(() => screen.getByRole("button", { name: "Xem chi tiết" })));
    await waitFor(() => assert.ok(screen.getByText("utm_source")));
    assert.ok(screen.getByText("facebook"));
    assert.ok(screen.getByText("3500000"));
    assert.ok(screen.getByText("Chưa báo nhóm nội bộ."));
    assert.ok(calls.some((c) => c.method === "GET" && c.url === "/v1/admin/website-orders/5"));
  } finally {
    restore();
    cleanup();
  }
});

test("Tải thêm gửi cursor của trang trước và nối đơn vào danh sách", async () => {
  const { calls, restore } = stubNet({ pages: { needs_review: [order("9")] }, nextCursor: "c2", page2: [order("4")] });
  try {
    await open();
    await userEvent.click(await waitFor(() => screen.getByRole("button", { name: "Tải thêm" })));
    await waitFor(() => assert.ok(screen.getByText("Đơn WEB-4")));
    assert.ok(screen.getByText("Đơn WEB-9"));
    assert.deepEqual(listGets(calls), [
      "/v1/admin/website-orders?trang_thai=needs_review",
      "/v1/admin/website-orders?trang_thai=needs_review&cursor=c2",
    ]);
    assert.equal(screen.queryAllByRole("button", { name: "Tải thêm" }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("student bị chặn trước khi gọi danh sách đơn", async () => {
  const { calls, restore } = stubNet({ roles: ["student"] });
  try {
    await open();
    await waitFor(() => assert.ok(screen.getByRole("alert")));
    assert.deepEqual(listGets(calls), []);
  } finally {
    restore();
    cleanup();
  }
});

test("403 khi tải danh sách ⇒ ForbiddenState, không có nút Thử lại", async () => {
  const { restore } = stubNet({ listStatus: 403 });
  try {
    await open();
    await waitFor(() => assert.ok(screen.getByText(/không có quyền/i)));
    assert.equal(screen.queryAllByRole("button", { name: "Thử lại" }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("401 khi tải danh sách ⇒ về trang đăng nhập", async () => {
  const { restore } = stubNet({ listStatus: 401 });
  try {
    let routerCalls: ReturnType<typeof renderInShell>;
    await act(async () => { routerCalls = renderInShell(<QuanTriDonWebsitePage />); });
    await waitFor(() => assert.deepEqual(routerCalls.replaced, ["/dang-nhap"]));
  } finally {
    restore();
    cleanup();
  }
});

test("500 khi tải danh sách ⇒ ErrorState có Thử lại", async () => {
  const { restore } = stubNet({ listStatus: 500 });
  try {
    await open();
    const alert = await waitFor(() => screen.getByRole("alert"));
    assert.ok(within(alert).getByRole("button", { name: "Thử lại" }));
    assert.match(alert.textContent ?? "", /chưa tải được danh sách đơn/);
  } finally {
    restore();
    cleanup();
  }
});

test("Thẻ đầu trang: một thẻ chứa ← Học viên · eyebrow 'Quản trị' · h1 'Đơn website' (không icon), link quay lại đứng trước h1", async () => {
  const { restore } = stubNet({ pages: { needs_review: [order("5")] } });
  try {
    await act(async () => { renderInShell(<QuanTriDonWebsitePage />); });
    await waitFor(() => assert.ok(screen.getByText("Đơn WEB-5")));
    const main = screen.getByRole("main");
    const h1 = within(main).getByRole("heading", { level: 1 });
    assert.equal(h1.textContent, "Đơn website");
    assert.ok(h1.querySelector("svg") === null, "mẫu không có icon ở thẻ đầu trang");
    const the = h1.closest("section");
    assert.ok(the !== null);
    assert.equal(the.getAttribute("data-variant"), "thuong");
    assert.ok(within(the).getByText("Quản trị"), "eyebrow");
    const back = within(the).getByRole("link", { name: "← Học viên" });
    assert.equal(back.getAttribute("href"), "/quan-tri/hoc-vien");
    assert.match(back.className, /\bmin-h-11\b/);
    assert.ok(back.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING, "link quay lại đứng trước h1");
    // Hàng lọc nằm trong thẻ đầu trang, như hàng tab của các màn khác.
    assert.ok(within(the).getByRole("tablist", { name: "Lọc đơn website" }));
  } finally {
    restore();
    cleanup();
  }
});
