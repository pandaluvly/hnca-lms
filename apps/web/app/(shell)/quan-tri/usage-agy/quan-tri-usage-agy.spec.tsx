import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { datKhungNhin, renderInShell } from "../../../../test/kit.js";
import QuanTriUsageAgyPage from "./page.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const USAGE = {
  daily_cap: 200,
  days: [
    { ngay: "2026-09-29", so_cau: 50 },
    { ngay: "2026-09-28", so_cau: 0 },
  ],
};

function stubNet(roles: readonly string[], options: { usage?: typeof USAGE; status?: number } = {}) {
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "u@example.test", ho_ten: "U", avatar_url: null, sdt: null, roles } });
    if (url === "/v1/admin/agy-usage") {
      const status = options.status ?? 200;
      if (status !== 200) return json({ success: false, error: { code: status === 401 ? "unauthorized" : "forbidden" } }, status);
      return json({ success: true, data: options.usage ?? USAGE });
    }
    return json({ success: false, error: { code: "not_found" } }, 404);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

test("super_admin thấy bảng ngày / số câu / % giới hạn theo đúng thứ tự API trả", async () => {
  const { restore } = stubNet(["super_admin"]);
  try {
    await act(async () => { renderInShell(<QuanTriUsageAgyPage />); });
    await waitFor(() => assert.ok(screen.getByRole("table")));
    assert.ok(screen.getByText(/Giới hạn hiện tại: 200 câu\/ngày/));
    assert.ok(screen.getByText(/^Số câu Bé Thông gửi mỗi ngày so với giới hạn/));
    assert.equal(/\bagy\b/i.test(document.querySelector("main")?.textContent ?? ""), false, "trang không lộ từ nội bộ 'agy'");
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    assert.deepEqual(rows.map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent)), [
      ["29/09/2026", "50", "25%"],
      ["28/09/2026", "0", "0%"],
    ]);
  } finally {
    restore();
    cleanup();
  }
});

test("dưới lg: không có bảng, mỗi ngày là một thẻ có số câu và % giới hạn; ngày gần chạm giới hạn tô cảnh báo", async () => {
  const { restore } = stubNet(["super_admin"], { usage: { daily_cap: 200, days: [{ ngay: "2026-09-29", so_cau: 170 }, { ngay: "2026-09-28", so_cau: 0 }] } });
  const traKhung = datKhungNhin(false);
  try {
    await act(async () => { renderInShell(<QuanTriUsageAgyPage />); });
    await waitFor(() => assert.ok(screen.getByText("29/09/2026")));
    assert.equal(screen.queryAllByRole("table").length, 0);
    const the = screen.getAllByRole("listitem");
    assert.deepEqual(the.map((li) => li.querySelector("p")?.textContent), ["29/09/2026", "28/09/2026"]);
    assert.ok(within(the[0]!).getByText("170"));
    assert.ok(within(the[0]!).getByText(/85%/));
    assert.ok(within(the[0]!).getByText("(gần chạm giới hạn)"));
    assert.ok(the[0]!.firstElementChild!.classList.contains("bg-warning-fill"));
    assert.ok(within(the[1]!).getByText("0%"));
    assert.equal(the[1]!.firstElementChild!.classList.contains("bg-warning-fill"), false);
  } finally {
    traKhung();
    restore();
    cleanup();
  }
});

test("chưa có số liệu thì báo rỗng, không vẽ bảng", async () => {
  const { restore } = stubNet(["academic_admin"], { usage: { daily_cap: 200, days: [] } });
  try {
    await act(async () => { renderInShell(<QuanTriUsageAgyPage />); });
    await waitFor(() => assert.ok(screen.getByText("Bé Thông chưa gửi câu nào.")));
    assert.equal(/\bagy\b/i.test(document.querySelector("main")?.textContent ?? ""), false, "trang không lộ từ nội bộ 'agy'");
    assert.equal(screen.queryAllByRole("table").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("giảng viên không phải quản trị thì hiện ForbiddenState và không gọi API usage", async () => {
  const { calls, restore } = stubNet(["trainer"]);
  try {
    await act(async () => { renderInShell(<QuanTriUsageAgyPage />); });
    await waitFor(() => assert.ok(screen.getByText(/không có quyền/i)));
    assert.equal(calls.includes("/v1/admin/agy-usage"), false);
  } finally {
    restore();
    cleanup();
  }
});

test("admin gặp 403 từ API thì hiện ForbiddenState, không có nút thử lại", async () => {
  const { restore } = stubNet(["academic_admin"], { status: 403 });
  try {
    await act(async () => { renderInShell(<QuanTriUsageAgyPage />); });
    await waitFor(() => assert.ok(screen.getByText(/không có quyền/i)));
    assert.equal(screen.queryAllByRole("button", { name: "Thử lại" }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("admin gặp 401 từ API thì chuyển về đăng nhập", async () => {
  const { restore } = stubNet(["academic_admin"], { status: 401 });
  try {
    let routerCalls: ReturnType<typeof renderInShell>;
    await act(async () => { routerCalls = renderInShell(<QuanTriUsageAgyPage />); });
    await waitFor(() => assert.deepEqual(routerCalls.replaced, ["/dang-nhap"]));
  } finally {
    restore();
    cleanup();
  }
});

test("Thẻ đầu trang: một thẻ chứa ← Hệ thống · eyebrow 'Quản trị' · h1 'Lượt dùng Bé Thông' (không icon), link quay lại đứng trước h1", async () => {
  const { restore } = stubNet(["super_admin"]);
  try {
    await act(async () => { renderInShell(<QuanTriUsageAgyPage />); });
    await waitFor(() => assert.ok(screen.getByRole("table")));
    const main = screen.getByRole("main");
    const h1 = within(main).getByRole("heading", { level: 1 });
    assert.equal(h1.textContent, "Lượt dùng Bé Thông");
    assert.ok(h1.querySelector("svg") === null, "mẫu không có icon ở thẻ đầu trang");
    const the = h1.closest("section");
    assert.ok(the !== null);
    assert.equal(the.getAttribute("data-variant"), "thuong");
    assert.ok(within(the).getByText("Quản trị"), "eyebrow");
    const back = within(the).getByRole("link", { name: "← Hệ thống" });
    assert.equal(back.getAttribute("href"), "/quan-tri/he-thong");
    assert.match(back.className, /\bmin-h-11\b/);
    assert.ok(back.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING, "link quay lại đứng trước h1");
  } finally {
    restore();
    cleanup();
  }
});

test("ngày dùng từ 80% giới hạn trở lên tô màu cảnh báo; 79% và dưới thì không (ranh giới đúng mốc)", async () => {
  const { restore } = stubNet(["super_admin"], {
    usage: {
      daily_cap: 100,
      days: [
        { ngay: "2026-09-30", so_cau: 100 },
        { ngay: "2026-09-29", so_cau: 80 },
        { ngay: "2026-09-28", so_cau: 79 },
        { ngay: "2026-09-27", so_cau: 0 },
      ],
    },
  });
  try {
    await act(async () => { renderInShell(<QuanTriUsageAgyPage />); });
    await waitFor(() => assert.ok(screen.getByRole("table")));
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    assert.deepEqual(
      rows.map((row) => [within(row).getAllByRole("cell")[0]!.textContent, row.classList.contains("bg-warning-fill")]),
      [["30/09/2026", true], ["29/09/2026", true], ["28/09/2026", false], ["27/09/2026", false]],
    );
    const phanTram = within(rows[1]!).getAllByRole("cell")[2]!;
    assert.ok(phanTram.classList.contains("text-warning-ink"));
    assert.match(phanTram.textContent ?? "", /^80%/);
    assert.ok(within(rows[2]!).getAllByRole("cell")[2]!.classList.contains("text-warning-ink") === false);
  } finally {
    restore();
    cleanup();
  }
});

test("giới hạn ngày bằng 0 (không tính được %) thì không tô cảnh báo và hiện '—'", async () => {
  const { restore } = stubNet(["super_admin"], { usage: { daily_cap: 0, days: [{ ngay: "2026-09-29", so_cau: 50 }] } });
  try {
    await act(async () => { renderInShell(<QuanTriUsageAgyPage />); });
    await waitFor(() => assert.ok(screen.getByRole("table")));
    const row = within(screen.getByRole("table")).getAllByRole("row")[1]!;
    assert.ok(row.classList.contains("bg-warning-fill") === false);
    assert.equal(within(row).getAllByRole("cell")[2]!.textContent, "—");
  } finally {
    restore();
    cleanup();
  }
});
