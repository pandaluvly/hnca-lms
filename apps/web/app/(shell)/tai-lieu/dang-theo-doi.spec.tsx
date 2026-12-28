/** `/tai-lieu?dang_theo_doi=1` — tab Đang theo dõi (`.ai/DC-thu-vien-pr3-tuong-tac.md` W3). */
import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import TaiLieuPage from "./page.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function bai(slug: string, tuyChon: Record<string, unknown> = {}) {
  return {
    slug, tieu_de: `Bài ${slug}`, phu_de: null, nhom: "giao-viec", ghim: false, anh_bia_url: null,
    tac_gia: { id: "5", ho_ten: "Lê Hoàng Nam", avatar_url: null }, dang_luc: "2026-11-27T17:30:00.000Z", so_thich: 31, so_binh_luan: 4, ...tuyChon,
  };
}
function tacGiaNoiBat(id: string, hoTen: string, soBai: number, soNguoiTheoDoi: number, dangTheoDoi: boolean) {
  return { id, ho_ten: hoTen, avatar_url: null, so_bai: soBai, so_nguoi_theo_doi: soNguoiTheoDoi, dang_theo_doi: dangTheoDoi };
}
/** Người xem là id 1; đang theo dõi Trần Minh Khoa (id 7); gợi ý hợp lệ chỉ còn Lê Hoàng Nam (id 5). */
const TONG_QUAN = {
  success: true,
  data: {
    nhom: [{ nhom: "giao-viec", so_bai: 3 }],
    tac_gia_noi_bat: [
      tacGiaNoiBat("1", "Nguyễn Thị Minh Anh", 9, 3, false),
      tacGiaNoiBat("5", "Lê Hoàng Nam", 12, 86, false),
      tacGiaNoiBat("7", "Trần Minh Khoa", 3, 14, true),
    ],
    so_dang_theo_doi: 3,
  },
};

interface Goi { readonly method: string; readonly url: string }
function stubNet(opts: { list?: (url: string) => Response; xuLy?: (g: Goi) => Response | undefined; tongQuan?: unknown } = {}) {
  const calls: Goi[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const g = { method: init?.method ?? "GET", url };
    calls.push(g);
    const rieng = opts.xuLy?.(g);
    if (rieng !== undefined) return rieng;
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "hv@example.test", ho_ten: "Minh Anh", avatar_url: null, sdt: null, roles: ["student"], co_quyen_thu_vien: true } });
    if (url === "/v1/thu-vien/tong-quan") return json(opts.tongQuan ?? TONG_QUAN);
    if (g.method === "GET" && url.startsWith("/v1/thu-vien/bai")) return (opts.list ?? (() => json({ success: true, next_cursor: null, data: [] })))(url);
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  return calls;
}

test("hai tab: 'Mới nhất' là /tai-lieu, 'Đang theo dõi' là ?dang_theo_doi=1; tab đang chọn có aria-current", async () => {
  stubNet({ list: () => json({ success: true, next_cursor: null, data: [bai("a")] }) });
  await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài a" })));
  const tab = within(screen.getByRole("navigation", { name: "Danh sách tài liệu" }));
  assert.equal(tab.getByRole("link", { name: "Mới nhất" }).getAttribute("href"), "/tai-lieu");
  assert.equal(tab.getByRole("link", { name: "Mới nhất" }).getAttribute("aria-current"), "page");
  assert.equal(tab.getByRole("link", { name: "Đang theo dõi" }).getAttribute("href"), "/tai-lieu?dang_theo_doi=1");
  assert.equal(tab.getByRole("link", { name: "Đang theo dõi" }).getAttribute("aria-current"), null);
  cleanup();
});

test("?dang_theo_doi=1: gọi API với dang_theo_doi=1, hiện bài kèm số thích và bình luận, không có lọc nhóm và cột phụ; nhóm trong URL bị bỏ qua", async () => {
  const calls = stubNet({ list: () => json({ success: true, next_cursor: null, data: [bai("a", { so_thich: 1234 }), bai("b")] }) });
  await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", "?dang_theo_doi=1&nhom=giao-viec"); });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài a" })));
  const baiGoi = calls.filter((c) => c.url.startsWith("/v1/thu-vien/bai"));
  assert.deepEqual(baiGoi.map((c) => c.url), ["/v1/thu-vien/bai?dang_theo_doi=1"], "không gửi nhom, chỉ dang_theo_doi=1");
  const dong = screen.getByRole("heading", { name: "Bài a" }).closest("a")!;
  assert.match(dong.textContent ?? "", /1\.234 lượt thích/);
  assert.match(dong.textContent ?? "", /4 bình luận/);
  assert.ok(dong.querySelector("svg.lucide-heart"));
  assert.equal(screen.getByRole("link", { name: "Đang theo dõi" }).getAttribute("aria-current"), "page");
  assert.ok(screen.queryByRole("navigation", { name: "Lọc theo nhóm bài" }) === null, "tab này không lọc nhóm");
  assert.ok(screen.queryByLabelText("Thông tin danh sách tài liệu") === null, "không có cột phụ");
  await waitFor(() => assert.ok(screen.getByText("Bài mới của 3 người anh/chị theo dõi · mới nhất trước")));
  cleanup();
});

test("tab Mới nhất KHÔNG hiện số thích/bình luận ở dòng bài và không gửi dang_theo_doi", async () => {
  const calls = stubNet({ list: () => json({ success: true, next_cursor: null, data: [bai("a")] }) });
  await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài a" })));
  assert.ok(!calls.some((c) => c.url.includes("dang_theo_doi")));
  assert.ok(screen.getByRole("heading", { name: "Bài a" }).closest("a")!.querySelector("svg.lucide-heart") === null);
  cleanup();
});

test("Xem thêm ở tab Đang theo dõi giữ dang_theo_doi=1 và đi theo cursor", async () => {
  const calls = stubNet({
    list: (url) => url.includes("cursor=C2") ? json({ success: true, next_cursor: null, data: [bai("trang-2")] }) : json({ success: true, next_cursor: "C2", data: [bai("trang-1")] }),
  });
  await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", "?dang_theo_doi=1"); });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài trang-1" })));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Xem thêm" })); });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài trang-2" })));
  assert.ok(calls.some((c) => c.url === "/v1/thu-vien/bai?dang_theo_doi=1&cursor=C2"), calls.map((c) => c.url).join(" | "));
  cleanup();
});

test("trống: 'Anh/chị chưa theo dõi ai' + gợi ý theo dõi từ tác giả nổi bật (trừ chính mình); bấm Theo dõi gọi PUT", async () => {
  const calls = stubNet({ xuLy: (g) => g.method === "PUT" && g.url === "/v1/thu-vien/tac-gia/5/theo-doi" ? json({ success: true, data: { da_theo_doi: true, so_nguoi_theo_doi: 87 } }) : undefined });
  await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", "?dang_theo_doi=1"); });
  await waitFor(() => assert.ok(screen.getByText("Anh/chị chưa theo dõi ai")));
  assert.ok(screen.getByText("Theo dõi một tác giả thì bài mới của họ hiện ở tab này."));
  const goiY = within(screen.getByRole("region", { name: "Gợi ý theo dõi" }));
  assert.ok(goiY.getByRole("link", { name: "Lê Hoàng Nam" }));
  assert.equal(goiY.getByRole("link", { name: "Lê Hoàng Nam" }).getAttribute("href"), "/tai-lieu/tac-gia/5");
  assert.ok(goiY.queryByText("Nguyễn Thị Minh Anh") === null, "không gợi ý chính mình (id 1)");
  assert.ok(goiY.queryByText("Trần Minh Khoa") === null, "không gợi ý người đã theo dõi (id 7)");
  assert.ok(goiY.getByText("12 bài · 86 người theo dõi"));
  await act(async () => { fireEvent.click(goiY.getByRole("button", { name: /Theo dõi Lê Hoàng Nam/ })); });
  await waitFor(() => assert.ok(goiY.getByRole("button", { name: /Đang theo dõi Lê Hoàng Nam/ })));
  assert.equal(calls.filter((c) => c.method === "PUT").length, 1);
  cleanup();
});

test("trống ở tab Mới nhất vẫn là 'Chưa có bài nào.' (không lẫn câu của tab Đang theo dõi)", async () => {
  stubNet();
  await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
  await waitFor(() => assert.ok(screen.getByText("Chưa có bài nào.")));
  assert.ok(screen.queryByText("Anh/chị chưa theo dõi ai") === null);
  cleanup();
});

const mienCot = () => screen.queryByRole("region", { name: "Gợi ý theo dõi thêm" });

test("tab Đang theo dõi CÓ bài: khối 'Gợi ý theo dõi thêm' — tên, 'n bài · n người theo dõi', nút Theo dõi; bỏ chính mình và người đã theo dõi; bấm Theo dõi gọi PUT", async () => {
  const calls = stubNet({
    list: () => json({ success: true, next_cursor: null, data: [bai("a")] }),
    xuLy: (g) => (g.method === "PUT" && g.url === "/v1/thu-vien/tac-gia/5/theo-doi" ? json({ success: true, data: { da_theo_doi: true, so_nguoi_theo_doi: 87 } }) : undefined),
  });
  await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", "?dang_theo_doi=1"); });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài a" })));
  await waitFor(() => assert.ok(mienCot() !== null));
  const khoi = within(mienCot()!);
  assert.ok(khoi.getByRole("heading", { name: "Gợi ý theo dõi thêm" }));
  assert.equal(khoi.getByRole("link", { name: "Lê Hoàng Nam" }).getAttribute("href"), "/tai-lieu/tac-gia/5");
  assert.ok(khoi.getByText("12 bài · 86 người theo dõi"));
  assert.ok(khoi.queryByText("Nguyễn Thị Minh Anh") === null, "không gợi ý chính mình");
  assert.ok(khoi.queryByText("Trần Minh Khoa") === null, "không gợi ý người đã theo dõi");
  assert.equal(khoi.getAllByRole("listitem").length, 1);
  await act(async () => { fireEvent.click(khoi.getByRole("button", { name: /Theo dõi Lê Hoàng Nam/ })); });
  await waitFor(() => assert.ok(khoi.getByRole("button", { name: /Đang theo dõi Lê Hoàng Nam/ })));
  assert.equal(calls.filter((c) => c.method === "PUT").length, 1);
  cleanup();
});

test("khối 'Gợi ý theo dõi thêm' nằm sau danh sách trong DOM (dưới 1024 hiện dưới danh sách) và dùng cột phải từ lg", async () => {
  stubNet({ list: () => json({ success: true, next_cursor: null, data: [bai("a")] }) });
  await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", "?dang_theo_doi=1"); });
  await waitFor(() => assert.ok(mienCot() !== null));
  const khoi = mienCot()!;
  const danhSach = screen.getByRole("heading", { name: "Bài a" });
  assert.ok(danhSach.compareDocumentPosition(khoi) & Node.DOCUMENT_POSITION_FOLLOWING, "khối đứng sau danh sách");
  assert.match(khoi.parentElement!.className, /lg:grid-cols-/);
  cleanup();
});

test("hết người để gợi ý (toàn chính mình hoặc đã theo dõi) ⇒ ẩn khối; tab Mới nhất không có khối này", async () => {
  const hetNguoi = { success: true, data: { nhom: [], tac_gia_noi_bat: [tacGiaNoiBat("1", "Nguyễn Thị Minh Anh", 9, 3, false), tacGiaNoiBat("7", "Trần Minh Khoa", 3, 14, true)], so_dang_theo_doi: 1 } };
  stubNet({ list: () => json({ success: true, next_cursor: null, data: [bai("a")] }), tongQuan: hetNguoi });
  await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", "?dang_theo_doi=1"); });
  await waitFor(() => assert.ok(screen.getByText("Bài mới của 1 người anh/chị theo dõi · mới nhất trước")));
  assert.ok(mienCot() === null);
  cleanup();
  stubNet({ list: () => json({ success: true, next_cursor: null, data: [bai("a")] }) });
  await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài a" })));
  assert.ok(mienCot() === null);
  cleanup();
});

test("không biết số người đang theo dõi (0) ⇒ giữ câu dòng phụ không ghi số", async () => {
  stubNet({ list: () => json({ success: true, next_cursor: null, data: [bai("a")] }), tongQuan: { success: true, data: { ...TONG_QUAN.data, so_dang_theo_doi: 0 } } });
  await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", "?dang_theo_doi=1"); });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài a" })));
  await waitFor(() => assert.ok(mienCot() !== null));
  assert.ok(screen.getByText("Bài mới của những người anh/chị theo dõi · mới nhất trước"));
  cleanup();
});

test("trống: người đã theo dõi không nằm trong 'Gợi ý theo dõi'", async () => {
  stubNet();
  await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", "?dang_theo_doi=1"); });
  await waitFor(() => assert.ok(screen.getByText("Anh/chị chưa theo dõi ai")));
  const goiY = within(await screen.findByRole("region", { name: "Gợi ý theo dõi" }));
  assert.equal(goiY.getAllByRole("listitem").length, 1);
  assert.ok(goiY.queryByText("Trần Minh Khoa") === null);
  cleanup();
});
