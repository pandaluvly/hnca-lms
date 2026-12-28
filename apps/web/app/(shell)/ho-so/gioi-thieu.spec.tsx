/** `/ho-so` — ô "Giới thiệu ngắn" (`.ai/DC-thu-vien-pr3-tuong-tac.md` W6). */
import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import ProfilePage from "./page.js";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const PROFILE = { id: 1, email: "hocvien@example.test", ho_ten: "Panda", avatar_url: null, sdt: "0900 000 880", danh_xung: null, roles: ["student"], co_quyen_thu_vien: true };

interface Goi { readonly method: string; readonly url: string; readonly body: Record<string, unknown> | null }

function stubNet(opts: { coQuyen?: boolean; hienCo?: string | null; gioiThieu?: (body: Record<string, unknown>) => Response } = {}) {
  const calls: Goi[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ method, url, body });
    if (url === "/v1/me" && method === "GET") return json({ success: true, data: { ...PROFILE, co_quyen_thu_vien: opts.coQuyen ?? true, gioi_thieu_ngan: opts.hienCo ?? null } });
    if (url === "/v1/me" && method === "PATCH") return json({ success: true, data: PROFILE });
    if (url === "/v1/me/gioi-thieu" && method === "PATCH") return (opts.gioiThieu ?? ((b) => json({ success: true, data: { gioi_thieu_ngan: b.gioi_thieu_ngan } })))(body ?? {});
    if (url.startsWith("/v1/me/notifications")) return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
    if (url === "/v1/me/zalo-link") return json({ success: true, data: null });
    return json({ success: true, data: null });
  }) as typeof fetch;
  return calls;
}

async function mo() {
  await act(async () => { renderInShell(<ProfilePage />); });
  return screen.findByLabelText("Số điện thoại");
}
const luu = async () => { await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Lưu hồ sơ" })); }); };
const gioiThieuGoi = (calls: readonly Goi[]) => calls.filter((c) => c.url === "/v1/me/gioi-thieu");

test("ô 'Giới thiệu ngắn (không bắt buộc)': nhãn, gợi ý 'Hiện trên trang tác giả ở mục Tài liệu. Tối đa 300 ký tự.', placeholder của frame; không có quyền Tài liệu ⇒ không có ô", async () => {
  stubNet();
  await mo();
  const o = screen.getByLabelText("Giới thiệu ngắn (không bắt buộc)") as HTMLTextAreaElement;
  assert.equal(o.placeholder, "Chủ quán cà phê nhỏ ở Đà Lạt, đang chuẩn hoá quy trình bàn giao ca.");
  assert.ok(screen.getByText("Hiện trên trang tác giả ở mục Tài liệu. Tối đa 300 ký tự."));
  assert.ok(o.getAttribute("aria-describedby"));
  cleanup();
  stubNet({ coQuyen: false });
  await mo();
  assert.ok(screen.queryByLabelText("Giới thiệu ngắn (không bắt buộc)") === null);
  cleanup();
});

test("điền sẵn câu đã lưu từ GET /v1/me, không đọc trang tác giả", async () => {
  const calls = stubNet({ hienCo: "Dạy lớp Cơ bản." });
  await mo();
  await waitFor(() => assert.equal((screen.getByLabelText("Giới thiệu ngắn (không bắt buộc)") as HTMLTextAreaElement).value, "Dạy lớp Cơ bản."));
  assert.ok(!calls.some((c) => c.url.startsWith("/v1/thu-vien/")), "không gọi API Tài liệu nào");
  cleanup();
});

test("lưu: gõ câu mới ⇒ PATCH /v1/me/gioi-thieu { gioi_thieu_ngan } (đã cắt khoảng trắng) và PATCH /v1/me; xong báo 'Đã lưu hồ sơ.'", async () => {
  const calls = stubNet();
  await mo();
  fireEvent.change(screen.getByLabelText("Giới thiệu ngắn (không bắt buộc)"), { target: { value: "  Chủ quán cà phê nhỏ.  " } });
  await luu();
  await waitFor(() => assert.ok(screen.getByText("Đã lưu hồ sơ.")));
  assert.deepEqual(gioiThieuGoi(calls).map((c) => c.body), [{ gioi_thieu_ngan: "Chủ quán cà phê nhỏ." }]);
  assert.equal(calls.filter((c) => c.method === "PATCH" && c.url === "/v1/me").length, 1);
  cleanup();
});

test("xoá hết chữ ⇒ gửi gioi_thieu_ngan: null; ô hiện trống sau khi lưu", async () => {
  const calls = stubNet({ hienCo: "Câu cũ." });
  await mo();
  await waitFor(() => assert.equal((screen.getByLabelText("Giới thiệu ngắn (không bắt buộc)") as HTMLTextAreaElement).value, "Câu cũ."));
  fireEvent.change(screen.getByLabelText("Giới thiệu ngắn (không bắt buộc)"), { target: { value: "   " } });
  await luu();
  await waitFor(() => assert.ok(screen.getByText("Đã lưu hồ sơ.")));
  assert.deepEqual(gioiThieuGoi(calls).map((c) => c.body), [{ gioi_thieu_ngan: null }]);
  assert.equal((screen.getByLabelText("Giới thiệu ngắn (không bắt buộc)") as HTMLTextAreaElement).value, "");
  cleanup();
});

test("không đổi ô ⇒ không gọi PATCH gioi-thieu (chỉ sửa SĐT thì câu đã lưu giữ nguyên)", async () => {
  const a = stubNet({ hienCo: "Câu cũ." });
  await mo();
  await waitFor(() => assert.equal((screen.getByLabelText("Giới thiệu ngắn (không bắt buộc)") as HTMLTextAreaElement).value, "Câu cũ."));
  await luu();
  await waitFor(() => assert.ok(screen.getByText("Đã lưu hồ sơ.")));
  assert.equal(gioiThieuGoi(a).length, 0);
  assert.equal(a.filter((c) => c.method === "PATCH" && c.url === "/v1/me").length, 1);
  cleanup();
});

test("chưa có câu nào + không gõ gì ⇒ không gọi PATCH gioi-thieu", async () => {
  const calls = stubNet({ hienCo: null });
  await mo();
  await luu();
  await waitFor(() => assert.ok(screen.getByText("Đã lưu hồ sơ.")));
  assert.equal(gioiThieuGoi(calls).length, 0);
  cleanup();
});

test("đếm ký tự: dưới 250 gợi ý 'Tối đa 300 ký tự.'; từ 250 đổi thành 'n/300 ký tự.'", async () => {
  stubNet();
  await mo();
  const o = screen.getByLabelText("Giới thiệu ngắn (không bắt buộc)");
  fireEvent.change(o, { target: { value: "a".repeat(249) } });
  assert.ok(screen.getByText("Hiện trên trang tác giả ở mục Tài liệu. Tối đa 300 ký tự."));
  fireEvent.change(o, { target: { value: "a".repeat(250) } });
  assert.ok(screen.getByText("Hiện trên trang tác giả ở mục Tài liệu. 250/300 ký tự."));
  cleanup();
});

test("quá 300 ký tự ⇒ lỗi dưới ô '320/300 ký tự. Bớt 20 ký tự rồi lưu.', bấm Lưu không gọi API nào", async () => {
  const calls = stubNet();
  await mo();
  const o = screen.getByLabelText("Giới thiệu ngắn (không bắt buộc)");
  fireEvent.change(o, { target: { value: "a".repeat(320) } });
  assert.ok(screen.getByText("320/300 ký tự. Bớt 20 ký tự rồi lưu."));
  assert.equal(o.getAttribute("aria-invalid"), "true");
  const truoc = calls.length;
  await luu();
  assert.equal(calls.length, truoc, "không PATCH nào");
  cleanup();
});

test("server từ chối giới thiệu ⇒ lỗi inline dưới ô, chữ còn nguyên, không báo 'Đã lưu hồ sơ.'", async () => {
  stubNet({ gioiThieu: () => json({ success: false, error: { code: "INTERNAL", message: "x", details: null, correlation_id: "c" } }, 500) });
  await mo();
  fireEvent.change(screen.getByLabelText("Giới thiệu ngắn (không bắt buộc)"), { target: { value: "Câu mới" } });
  await luu();
  await waitFor(() => assert.ok(screen.getByText("Chưa lưu được giới thiệu ngắn. Anh/chị thử lại.")));
  assert.equal((screen.getByLabelText("Giới thiệu ngắn (không bắt buộc)") as HTMLTextAreaElement).value, "Câu mới");
  assert.ok(screen.queryByText("Đã lưu hồ sơ.") === null);
  cleanup();
});
