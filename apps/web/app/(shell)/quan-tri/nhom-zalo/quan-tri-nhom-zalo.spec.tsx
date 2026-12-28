import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderInShell } from "../../../../test/kit.js";
import QuanTriNhomZaloPage from "./page.js";
import { tatCoLyDo } from "../../../../test/nut-tat.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const GROUPS = [
  { chat_id: "zalo-internal-123456789", last_seen: "2026-09-26T04:00:00.000Z", recent_sender_names: ["Lan", "Hùng"], status: "unassigned" },
  { chat_id: "zalo-class-123456789", last_seen: "2026-09-26T03:00:00.000Z", recent_sender_names: [], status: "cohort:Lớp AI 01" },
];

function stubNet(
  roles: readonly string[] = ["academic_admin"],
  options: { groups?: typeof GROUPS; groupsStatus?: number; writeStatus?: number } = {},
) {
  const calls: Array<{ url: string; method: string }> = [];
  const groups = options.groups ?? GROUPS;
  const groupsStatus = options.groupsStatus ?? 200;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "admin@example.test", ho_ten: "Admin", avatar_url: null, sdt: null, roles } });
    if (url === "/v1/admin/zalo-staff-groups" && method === "GET") {
      if (groupsStatus !== 200) {
        return json({ success: false, error: { code: groupsStatus === 401 ? "unauthorized" : "forbidden" } }, groupsStatus);
      }
      return json({ success: true, data: groups });
    }
    if (url.startsWith("/v1/admin/zalo-staff-groups/") && (method === "POST" || method === "DELETE")) {
      if (options.writeStatus === 409) return json({ success: false, error: { code: "ZALO_GROUP_ASSIGNMENT_CONFLICT" } }, 409);
      return json({ success: true, data: { chat_id: decodeURIComponent(url.split("/").at(-1) ?? "") } });
    }
    return json({ success: false, error: { code: "method_not_allowed" } }, 405);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

test("academic_admin thấy nhóm, cảnh báo đầy đủ trước khi đặt, rồi POST đúng nhóm", async () => {
  const { calls, restore } = stubNet();
  try {
    await act(async () => { renderInShell(<QuanTriNhomZaloPage />); });
    await waitFor(() => assert.ok(screen.getByText(/zalo-int/)));
    const addButton = (screen.getAllByRole("button", { name: "Đặt làm nhóm nội bộ" }) as HTMLButtonElement[]).find((button) => !button.disabled);
    assert.ok(addButton);
    await userEvent.click(addButton);
    const hop = screen.getByRole("dialog", { name: "Đặt làm nhóm nội bộ?" });
    assert.ok(within(hop).getByText("Mọi thành viên nhóm này đọc được họ tên, SĐT, email học viên của mọi lớp. Chỉ đặt cho nhóm chỉ có đội ngũ."));
    await userEvent.click(within(hop).getByRole("button", { name: "Xác nhận đặt" }));
    await waitFor(() => assert.ok(calls.some((call) => call.method === "POST")));
    assert.equal(calls.find((call) => call.method === "POST")?.url, "/v1/admin/zalo-staff-groups/zalo-internal-123456789");
  } finally {
    restore();
    cleanup();
  }
});

test("giờ tin cuối theo giờ Việt Nam, dạng 'HH:mm · Thứ, dd/MM/yyyy', không có giây", async () => {
  const { restore } = stubNet();
  try {
    await act(async () => { renderInShell(<QuanTriNhomZaloPage />); });
    await waitFor(() => assert.ok(screen.getByText("Lần cuối có tin: 11:00 · Thứ Bảy, 26/09/2026")));
    assert.ok(screen.getByText("Lần cuối có tin: 10:00 · Thứ Bảy, 26/09/2026"));
  } finally {
    restore();
    cleanup();
  }
});

test("admin gặp 403 khi tải nhóm thì hiện ForbiddenState, không hiện ErrorState hay thử lại", async () => {
  const { restore } = stubNet(["academic_admin"], { groupsStatus: 403 });
  try {
    await act(async () => { renderInShell(<QuanTriNhomZaloPage />); });
    await waitFor(() => assert.ok(screen.getByText(/không có quyền/i)));
    assert.equal(screen.queryAllByRole("button", { name: "Thử lại" }).length, 0);
    assert.equal(screen.queryAllByText(/Không tải được dữ liệu/i).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("admin gặp 401 khi tải nhóm thì chuyển về đăng nhập", async () => {
  const { restore } = stubNet(["academic_admin"], { groupsStatus: 401 });
  try {
    let routerCalls: ReturnType<typeof renderInShell>;
    await act(async () => { routerCalls = renderInShell(<QuanTriNhomZaloPage />); });
    await waitFor(() => assert.deepEqual(routerCalls.replaced, ["/dang-nhap"]));
  } finally {
    restore();
    cleanup();
  }
});

test("nhóm nội bộ mở xác nhận gỡ và DELETE đúng chat_id", async () => {
  const staffGroup = {
    chat_id: "zalo-staff-123456789",
    last_seen: "2026-09-26T04:00:00.000Z",
    recent_sender_names: ["Lan"],
    status: "staff",
  };
  const { calls, restore } = stubNet(["academic_admin"], { groups: [staffGroup] });
  try {
    await act(async () => { renderInShell(<QuanTriNhomZaloPage />); });
    await waitFor(() => assert.ok(screen.getByRole("button", { name: "Gỡ" })));
    await userEvent.click(screen.getByRole("button", { name: "Gỡ" }));
    const hop = screen.getByRole("dialog", { name: "Gỡ nhóm nội bộ này?" });
    assert.ok(within(hop).getByText("Bé Thông sẽ không còn trả lời trong nhóm sau khi gỡ."));
    await userEvent.click(within(hop).getByRole("button", { name: "Xác nhận gỡ" }));
    await waitFor(() => {
      assert.deepEqual(calls.filter((call) => call.method === "DELETE"), [{
        url: `/v1/admin/zalo-staff-groups/${staffGroup.chat_id}`,
        method: "DELETE",
      }]);
    });
  } finally {
    restore();
    cleanup();
  }
});

test("nút đặt nhóm nội bộ của nhóm lớp bị khoá và không mở xác nhận", async () => {
  const { restore } = stubNet();
  try {
    await act(async () => { renderInShell(<QuanTriNhomZaloPage />); });
    await waitFor(() => assert.ok(screen.getByText(/Nhóm lớp Lớp AI 01/)));
    const classRow = screen.getByText(/Nhóm lớp Lớp AI 01/).closest("li");
    assert.ok(classRow);
    const button = within(classRow).getByRole("button", { name: "Đặt làm nhóm nội bộ" });
    tatCoLyDo(button, "Nhóm lớp không thể đặt làm nhóm nội bộ.");
    await userEvent.click(button);
    assert.equal(screen.queryAllByText(/Chỉ đặt cho nhóm chỉ có đội ngũ/i).length, 0);
    assert.equal(screen.queryAllByRole("button", { name: /Xác nhận đặt/i }).length, 0);
    assert.ok(screen.getByText("Nhóm lớp không thể đặt làm nhóm nội bộ."));
  } finally {
    restore();
    cleanup();
  }
});

test("student bị chặn trước khi gọi danh sách nhóm", async () => {
  const { calls, restore } = stubNet(["student"]);
  try {
    await act(async () => { renderInShell(<QuanTriNhomZaloPage />); });
    await waitFor(() => assert.ok(screen.getByRole("alert")));
    assert.equal(calls.some((call) => call.url === "/v1/admin/zalo-staff-groups"), false);
  } finally {
    restore();
    cleanup();
  }
});

test("Thẻ đầu trang: một thẻ chứa ← Hệ thống · eyebrow 'Quản trị' · h1 'Nhóm Zalo' (không icon), link quay lại đứng trước h1", async () => {
  const { restore } = stubNet();
  try {
    await act(async () => { renderInShell(<QuanTriNhomZaloPage />); });
    await waitFor(() => assert.ok(screen.getByText(/zalo-int/)));
    const main = screen.getByRole("main");
    const h1 = within(main).getByRole("heading", { level: 1 });
    assert.equal(h1.textContent, "Nhóm Zalo");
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

test("đặt nhóm bị xung đột: câu lỗi hiện trong hộp xác nhận, Huỷ đóng hộp và focus về nút đã mở", async () => {
  const { restore } = stubNet(["academic_admin"], { writeStatus: 409 });
  try {
    await act(async () => { renderInShell(<QuanTriNhomZaloPage />); });
    await waitFor(() => assert.ok(screen.getByText(/zalo-int/)));
    const addButton = (screen.getAllByRole("button", { name: "Đặt làm nhóm nội bộ" }) as HTMLButtonElement[]).find((button) => !button.disabled);
    assert.ok(addButton);
    await userEvent.click(addButton);
    const hop = screen.getByRole("dialog", { name: "Đặt làm nhóm nội bộ?" });
    await userEvent.click(within(hop).getByRole("button", { name: "Xác nhận đặt" }));
    await waitFor(() => assert.ok(within(screen.getByRole("dialog")).getByText("Nhóm này vừa được gắn theo một phạm vi khác — tải lại danh sách.")));
    assert.ok(screen.getByRole("dialog").contains(document.activeElement), "focus còn trong hộp");
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Huỷ" }));
    assert.equal(screen.queryAllByRole("dialog").length, 0);
    assert.ok(document.activeElement === addButton, "đóng hộp thì focus về nút đã mở");
  } finally {
    restore();
    cleanup();
  }
});
