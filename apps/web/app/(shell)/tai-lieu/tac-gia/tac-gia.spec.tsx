/** `/tai-lieu/tac-gia/[id]` — trang tác giả (`.ai/DC-thu-vien-pr3-tuong-tac.md` W3). */
import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../../test/kit.js";
import TacGiaPage from "./[id]/page.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
const loi = (status: number, code: string) => json({ success: false, error: { code, message: "…", details: null, correlation_id: "c" } }, status);

function bai(slug: string, tuyChon: Record<string, unknown> = {}) {
  return {
    slug, tieu_de: `Bài ${slug}`, phu_de: `Phụ đề ${slug}`, nhom: "giao-viec", ghim: false, anh_bia_url: null,
    tac_gia: { id: "5", ho_ten: "Lê Hoàng Nam", avatar_url: null }, dang_luc: "2026-11-27T17:30:00.000Z", so_thich: 31, so_binh_luan: 4, ...tuyChon,
  };
}
function trang(tuyChon: { gioiThieu?: string | null; soTheoDoi?: number; daTheoDoi?: boolean; bai?: unknown[]; next?: string | null } = {}) {
  return json({
    success: true, next_cursor: tuyChon.next ?? null,
    data: {
      tac_gia: { id: "5", ho_ten: "Lê Hoàng Nam", avatar_url: null, gioi_thieu_ngan: tuyChon.gioiThieu === undefined ? "Dạy lớp Cơ bản." : tuyChon.gioiThieu },
      so_nguoi_theo_doi: tuyChon.soTheoDoi ?? 86, da_theo_doi: tuyChon.daTheoDoi ?? false, bai: tuyChon.bai ?? [bai("a")],
    },
  });
}

interface Goi { readonly method: string; readonly url: string }
function stubNet(opts: { meId?: number; tacGia?: (url: string) => Response; xuLy?: (g: Goi) => Response | undefined } = {}) {
  const calls: Goi[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const g = { method: init?.method ?? "GET", url };
    calls.push(g);
    const rieng = opts.xuLy?.(g);
    if (rieng !== undefined) return rieng;
    if (url === "/v1/me") return json({ success: true, data: { id: opts.meId ?? 1, email: "hv@example.test", ho_ten: "Minh Anh", avatar_url: null, sdt: null, roles: ["student"], co_quyen_thu_vien: true } });
    if (g.method === "GET" && url.startsWith("/v1/thu-vien/tac-gia/5")) return (opts.tacGia ?? (() => trang()))(url);
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  return calls;
}
async function mo() {
  await act(async () => { renderInShell(<TacGiaPage params={Promise.resolve({ id: "5" })} />, "/tai-lieu/tac-gia/5"); });
  await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "Lê Hoàng Nam" })));
}

test("trang tác giả: tên, số người theo dõi, số bài, giới thiệu ngắn, 'Bài đã đăng' với ngày dd/MM/yyyy kèm số thích và số bình luận", async () => {
  const calls = stubNet({ tacGia: () => trang({ bai: [bai("a", { so_thich: 1234, so_binh_luan: 6 }), bai("b")] }) });
  await mo();
  assert.ok(calls.some((c) => c.url === "/v1/thu-vien/tac-gia/5"));
  assert.ok(screen.getByText("2 bài · 86 người theo dõi"));
  assert.ok(screen.getByText("Dạy lớp Cơ bản."));
  assert.ok(screen.getByRole("heading", { level: 2, name: "Bài đã đăng" }));
  const dong = screen.getByRole("heading", { name: "Bài a" }).closest("a")!;
  assert.equal(dong.getAttribute("href"), "/tai-lieu/a");
  assert.ok(within(dong).getByText("28/11/2026"), "17:30 UTC ngày 27 là 00:30 ngày 28 ở Việt Nam");
  assert.ok(dong.querySelector("svg.lucide-heart") && dong.querySelector("svg.lucide-message-circle"), "mỗi số kèm icon lucide");
  assert.match(dong.textContent ?? "", /1\.234 lượt thích/);
  assert.match(dong.textContent ?? "", /6 bình luận/);
  assert.equal(within(screen.getByRole("main")).getByRole("link", { name: "Tài liệu" }).getAttribute("href"), "/tai-lieu");
  cleanup();
});

test("trang tác giả: không có giới thiệu ngắn ⇒ không có đoạn giới thiệu; chưa có bài ⇒ câu trống", async () => {
  stubNet({ tacGia: () => trang({ gioiThieu: null, bai: [] }) });
  await mo();
  assert.ok(screen.getByText("Chưa có bài đăng."));
  assert.ok(screen.queryByText("Dạy lớp Cơ bản.") === null);
  cleanup();
});

test("nút Theo dõi: gọi PUT rồi 'Đang theo dõi' và số người theo dõi lấy từ server; trang của CHÍNH MÌNH không có nút", async () => {
  const calls = stubNet({ xuLy: (g) => g.url === "/v1/thu-vien/tac-gia/5/theo-doi" ? json({ success: true, data: { da_theo_doi: true, so_nguoi_theo_doi: 87 } }) : undefined });
  await mo();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Theo dõi Lê Hoàng Nam/ })); });
  await waitFor(() => assert.ok(screen.getByRole("button", { name: /Đang theo dõi Lê Hoàng Nam/ })));
  assert.ok(calls.some((c) => c.method === "PUT" && c.url === "/v1/thu-vien/tac-gia/5/theo-doi"));
  assert.ok(screen.getByText(/87 người theo dõi$/));
  cleanup();
  stubNet({ meId: 5 });
  await mo();
  assert.ok(screen.queryByRole("button", { name: /Theo dõi/ }) === null);
  cleanup();
});

test("đã theo dõi ⇒ 'Đang theo dõi' ngay khi mở", async () => {
  stubNet({ tacGia: () => trang({ daTheoDoi: true }) });
  await mo();
  assert.equal(screen.getByRole("button", { name: /Đang theo dõi Lê Hoàng Nam/ }).getAttribute("aria-pressed"), "true");
  cleanup();
});

test("Xem thêm: đi theo cursor, nối bài, ẩn khi hết; còn trang sau thì chưa ghi số bài", async () => {
  const calls = stubNet({
    tacGia: (url) => url.includes("cursor=C2") ? trang({ bai: [bai("trang-2")], next: null }) : trang({ bai: [bai("trang-1")], next: "C2" }),
  });
  await mo();
  assert.ok(screen.getByText("86 người theo dõi"), "còn trang sau ⇒ chưa biết tổng số bài");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Xem thêm" })); });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài trang-2" })));
  assert.ok(calls.some((c) => c.url === "/v1/thu-vien/tac-gia/5?cursor=C2"));
  assert.ok(screen.getByRole("heading", { name: "Bài trang-1" }));
  assert.ok(screen.queryByRole("button", { name: "Xem thêm" }) === null);
  assert.ok(screen.getByText("2 bài · 86 người theo dõi"));
  cleanup();
});

test("404 ⇒ 'Không tìm thấy tác giả' kèm lối về /tai-lieu; 403 ⇒ lời dành cho học viên đã ghi danh; 500 ⇒ báo lỗi + Thử lại", async () => {
  stubNet({ tacGia: () => loi(404, "NOT_FOUND") });
  await act(async () => { renderInShell(<TacGiaPage params={Promise.resolve({ id: "5" })} />, "/tai-lieu/tac-gia/5"); });
  await waitFor(() => assert.ok(screen.getByText("Không tìm thấy tác giả")));
  assert.equal(screen.getByRole("link", { name: "Về danh sách tài liệu" }).getAttribute("href"), "/tai-lieu");
  cleanup();
  stubNet({ tacGia: () => loi(403, "THU_VIEN_KHONG_CO_QUYEN") });
  await act(async () => { renderInShell(<TacGiaPage params={Promise.resolve({ id: "5" })} />, "/tai-lieu/tac-gia/5"); });
  await waitFor(() => assert.ok(screen.getByText("Mục Tài liệu dành cho học viên đã ghi danh.")));
  assert.ok(screen.queryByRole("button", { name: "Thử lại" }) === null);
  cleanup();
  stubNet({ tacGia: () => loi(500, "INTERNAL") });
  await act(async () => { renderInShell(<TacGiaPage params={Promise.resolve({ id: "5" })} />, "/tai-lieu/tac-gia/5"); });
  await waitFor(() => assert.ok(screen.getByText("Chưa tải được trang tác giả")));
  assert.ok(screen.getByRole("button", { name: "Thử lại" }));
  cleanup();
});
