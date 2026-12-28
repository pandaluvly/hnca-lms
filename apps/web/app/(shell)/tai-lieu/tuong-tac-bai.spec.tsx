/** Trang đọc `/tai-lieu/[slug]` — thích, theo dõi, bình luận (`.ai/DC-thu-vien-pr3-tuong-tac.md` W1, W2). */
import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { datKhungNhin, renderInShell } from "../../../test/kit.js";
import BaiPage from "./[slug]/page.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
const loi = (status: number, code: string) => json({ success: false, error: { code, message: "…", details: null, correlation_id: "c" } }, status);

const TAC_GIA = { id: "5", ho_ten: "Lê Hoàng Nam", avatar_url: null };
const gio = (phutTruoc: number) => new Date(Date.now() - phutTruoc * 60_000).toISOString();

function baiDoc(tuyChon: Record<string, unknown> = {}, tacGia: Record<string, unknown> = {}) {
  return {
    slug: "file-la-su-that", tieu_de: "File là sự thật", phu_de: null, nhom: "giao-viec", ghim: false, anh_bia_url: null,
    tac_gia: { ...TAC_GIA, da_theo_doi: false, ...tacGia }, dang_luc: "2026-11-27T17:30:00.000Z", so_thich: 31, so_binh_luan: 4,
    id: "11", da_thich: false, anh: [], noi_dung_md: "## Mục một\n\nĐoạn một.", ...tuyChon,
  };
}

type BinhLuanTest = {
  id: string; cha_id?: string | null; ten?: string; noi_dung?: string | null; phutTruoc?: number;
  cua_toi?: boolean; xoa_duoc?: boolean; da_sua?: boolean; da_xoa?: boolean; la_tac_gia_bai?: boolean;
};
function bl(t: BinhLuanTest) {
  const daXoa = t.da_xoa === true;
  return {
    id: t.id, cha_id: t.cha_id ?? null,
    nguoi_viet: daXoa ? null : { id: `u${t.id}`, ho_ten: t.ten ?? "Trần Minh Khoa", avatar_url: null, la_tac_gia_bai: t.la_tac_gia_bai ?? false },
    noi_dung: daXoa ? null : (t.noi_dung ?? `Nội dung ${t.id}`), tao_luc: gio(t.phutTruoc ?? 120), da_sua: t.da_sua ?? false, da_xoa: daXoa,
    cua_toi: t.cua_toi ?? false, xoa_duoc: t.xoa_duoc ?? false,
  };
}
const goc = (t: BinhLuanTest, traLoi: BinhLuanTest[] = []) => ({ ...bl(t), tra_loi: traLoi.map((r) => bl({ ...r, cha_id: t.id })) });

interface Goi { readonly method: string; readonly url: string; readonly body: Record<string, unknown> | null }
type XuLy = (goi: Goi) => Response | Promise<Response> | undefined;

/** Mạng giả: `/v1/me`, bài, bình luận mặc định; `xuLy` thắng khi trả về một Response. */
function stubNet(opts: { meId?: number; roles?: readonly string[]; bai?: unknown; binhLuan?: unknown[]; xuLy?: XuLy } = {}) {
  const calls: Goi[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    const goi = { method, url, body };
    calls.push(goi);
    const rieng = opts.xuLy?.(goi);
    if (rieng !== undefined) return rieng;
    if (url === "/v1/me") return json({ success: true, data: { id: opts.meId ?? 1, email: "hv@example.test", ho_ten: "Minh Anh", avatar_url: null, sdt: null, roles: opts.roles ?? ["student"], co_quyen_thu_vien: true } });
    if (method === "GET" && /^\/v1\/thu-vien\/bai\/11\/binh-luan/.test(url)) return json({ success: true, next_cursor: null, data: opts.binhLuan ?? [] });
    if (method === "GET" && url === "/v1/thu-vien/bai/file-la-su-that") return json({ success: true, data: opts.bai ?? baiDoc() });
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  return calls;
}

async function moTrang() {
  await act(async () => { renderInShell(<BaiPage params={Promise.resolve({ slug: "file-la-su-that" })} />, "/tai-lieu/file-la-su-that"); });
  await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "File là sự thật" })));
}
async function moTrangCoBinhLuan() {
  await moTrang();
  await waitFor(() => assert.ok(screen.getByRole("button", { name: "Gửi bình luận" })));
}

const khoiBinhLuan = () => document.getElementById("binh-luan")!;
const lanGoi = (calls: readonly Goi[], method: string, url: string) => calls.filter((c) => c.method === method && c.url === url);

// --- W1: thích ------------------------------------------------------------------------------------------------

test("thích lạc quan: bấm ⇒ số tăng NGAY (khi API chưa trả lời), aria-pressed bật, gọi PUT đúng route; API trả xong ⇒ lấy số server", async () => {
  let tra!: (r: Response) => void;
  const calls = stubNet({ xuLy: (g) => g.method === "PUT" && g.url === "/v1/thu-vien/bai/11/thich" ? new Promise<Response>((r) => { tra = r; }) : undefined });
  await moTrang();
  const nut = screen.getByRole("button", { name: "Thích · 31" });
  assert.equal(nut.getAttribute("aria-pressed"), "false");
  await act(async () => { fireEvent.click(nut); });
  assert.ok(screen.getByRole("button", { name: "Thích · 32" }), "số đổi ngay, API còn treo");
  assert.equal(screen.getByRole("button", { name: "Thích · 32" }).getAttribute("aria-pressed"), "true");
  assert.equal(lanGoi(calls, "PUT", "/v1/thu-vien/bai/11/thich").length, 1);
  await act(async () => { tra(json({ success: true, data: { da_thich: true, so_thich: 40 } })); });
  await waitFor(() => assert.ok(screen.getByRole("button", { name: "Thích · 40" })));
  cleanup();
});

test("thích lạc quan: API lỗi ⇒ số TRỞ LẠI số cũ, aria-pressed tắt, toast lỗi có 'Thử lại'; Thử lại gọi PUT lần nữa", async () => {
  let lan = 0;
  const calls = stubNet({
    xuLy: (g) => {
      if (g.method !== "PUT" || g.url !== "/v1/thu-vien/bai/11/thich") return undefined;
      lan += 1;
      return lan === 1 ? loi(500, "INTERNAL") : json({ success: true, data: { da_thich: true, so_thich: 32 } });
    },
  });
  await moTrang();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Thích · 31" })); });
  await waitFor(() => assert.ok(screen.getByRole("alert")));
  assert.ok(screen.getByRole("button", { name: "Thích · 31" }), "số về lại 31");
  assert.equal(screen.getByRole("button", { name: "Thích · 31" }).getAttribute("aria-pressed"), "false");
  const toast = screen.getByRole("alert");
  assert.match(toast.textContent ?? "", /Chưa thích được bài này/);
  assert.ok(within(toast).getByRole("button", { name: "Đóng" }));
  await act(async () => { fireEvent.click(within(toast).getByRole("button", { name: "Thử lại" })); });
  await waitFor(() => assert.ok(screen.getByRole("button", { name: "Thích · 32" })));
  assert.equal(lanGoi(calls, "PUT", "/v1/thu-vien/bai/11/thich").length, 2);
  cleanup();
});

test("bỏ thích: bài đã thích ⇒ bấm gọi DELETE, số giảm", async () => {
  const calls = stubNet({
    bai: baiDoc({ da_thich: true }),
    xuLy: (g) => g.method === "DELETE" && g.url === "/v1/thu-vien/bai/11/thich" ? json({ success: true, data: { da_thich: false, so_thich: 30 } }) : undefined,
  });
  await moTrang();
  const nut = screen.getByRole("button", { name: "Thích · 31" });
  assert.equal(nut.getAttribute("aria-pressed"), "true");
  await act(async () => { fireEvent.click(nut); });
  await waitFor(() => assert.ok(screen.getByRole("button", { name: "Thích · 30" })));
  assert.equal(lanGoi(calls, "DELETE", "/v1/thu-vien/bai/11/thich").length, 1);
  assert.equal(lanGoi(calls, "PUT", "/v1/thu-vien/bai/11/thich").length, 0);
  cleanup();
});

test("thích: đang chờ API thì bấm tiếp không gọi thêm", async () => {
  const calls = stubNet({ xuLy: (g) => g.method === "PUT" ? new Promise<Response>(() => {}) : undefined });
  await moTrang();
  const nut = screen.getByRole("button", { name: "Thích · 31" });
  await act(async () => { fireEvent.click(nut); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Thích · 32" })); });
  assert.equal(calls.filter((c) => c.method === "PUT" || c.method === "DELETE").length, 1);
  cleanup();
});

test("'Bình luận · n' là liên kết cuộn tới #binh-luan; khối bình luận có id binh-luan", async () => {
  stubNet();
  await moTrang();
  assert.equal(screen.getByRole("link", { name: "Bình luận · 4" }).getAttribute("href"), "#binh-luan");
  assert.ok(khoiBinhLuan());
  cleanup();
});

test("vào bằng #binh-luan (bấm thông báo) ⇒ cuộn tới khối bình luận khi bình luận đã hiện; vào thường thì không cuộn", async () => {
  const cuon: Element[] = [];
  const goc = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) { cuon.push(this); };
  try {
    stubNet();
    window.history.replaceState(null, "", "/tai-lieu/file-la-su-that#binh-luan");
    await moTrangCoBinhLuan();
    await waitFor(() => assert.equal(cuon.length, 1));
    assert.equal(cuon[0], khoiBinhLuan());
    cleanup();
    cuon.length = 0;
    window.history.replaceState(null, "", "/tai-lieu/file-la-su-that");
    stubNet();
    await moTrangCoBinhLuan();
    await waitFor(() => assert.ok(screen.getByText("Chưa có bình luận. Anh/chị là người đầu tiên?")));
    assert.equal(cuon.length, 0);
  } finally {
    Element.prototype.scrollIntoView = goc;
    cleanup();
  }
});

// --- W1: theo dõi ---------------------------------------------------------------------------------------------

test("theo dõi: bấm gọi PUT /tac-gia/5/theo-doi rồi đổi thành 'Đang theo dõi'; bấm lại gọi DELETE", async () => {
  const calls = stubNet({
    xuLy: (g) => {
      if (g.url !== "/v1/thu-vien/tac-gia/5/theo-doi") return undefined;
      return json({ success: true, data: g.method === "PUT" ? { da_theo_doi: true, so_nguoi_theo_doi: 87 } : { da_theo_doi: false, so_nguoi_theo_doi: 86 } });
    },
  });
  await moTrang();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Theo dõi Lê Hoàng Nam/ })); });
  await waitFor(() => assert.ok(screen.getByRole("button", { name: /Đang theo dõi Lê Hoàng Nam/ })));
  assert.equal(lanGoi(calls, "PUT", "/v1/thu-vien/tac-gia/5/theo-doi").length, 1);
  assert.equal(screen.getByRole("button", { name: /Đang theo dõi Lê Hoàng Nam/ }).getAttribute("aria-pressed"), "true");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Đang theo dõi Lê Hoàng Nam/ })); });
  await waitFor(() => assert.ok(screen.getByRole("button", { name: /^Theo dõi Lê Hoàng Nam/ })));
  assert.equal(lanGoi(calls, "DELETE", "/v1/thu-vien/tac-gia/5/theo-doi").length, 1);
  cleanup();
});

test("theo dõi: bài đã theo dõi hiện 'Đang theo dõi'; theo dõi lỗi ⇒ giữ trạng thái cũ + toast 'Thử lại'", async () => {
  stubNet({ bai: baiDoc({}, { da_theo_doi: true }), xuLy: (g) => g.url === "/v1/thu-vien/tac-gia/5/theo-doi" ? loi(500, "INTERNAL") : undefined });
  await moTrang();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Đang theo dõi Lê Hoàng Nam/ })); });
  await waitFor(() => assert.ok(screen.getByRole("alert")));
  assert.ok(screen.getByRole("button", { name: /Đang theo dõi Lê Hoàng Nam/ }), "vẫn đang theo dõi");
  assert.ok(within(screen.getByRole("alert")).getByRole("button", { name: "Thử lại" }));
  cleanup();
});

test("theo dõi: bài của CHÍNH MÌNH không có nút Theo dõi; tên tác giả là liên kết sang trang tác giả", async () => {
  stubNet({ meId: 5 });
  await moTrang();
  assert.ok(screen.queryByRole("button", { name: /Theo dõi/ }) === null, "bài của mình ⇒ không có nút theo dõi");
  assert.equal(screen.getByRole("link", { name: "Lê Hoàng Nam" }).getAttribute("href"), "/tai-lieu/tac-gia/5");
  cleanup();
});

// --- W2: bình luận --------------------------------------------------------------------------------------------

test("bình luận: trống ⇒ 'Chưa có bình luận. Anh/chị là người đầu tiên?'", async () => {
  stubNet({ binhLuan: [] });
  await moTrangCoBinhLuan();
  assert.ok(within(khoiBinhLuan()).getByText("Chưa có bình luận. Anh/chị là người đầu tiên?"));
  assert.ok(within(khoiBinhLuan()).getByRole("heading", { name: "Bình luận (4)" }));
  cleanup();
});

test("bình luận: giờ tương đối qua hàm chung, rê hiện ngày giờ đủ; nhãn '· Tác giả' CHỈ ở bình luận của tác giả bài; '· đã sửa'", async () => {
  stubNet({
    binhLuan: [
      goc({ id: "1", ten: "Trần Minh Khoa", phutTruoc: 120, da_sua: true }, [{ id: "2", ten: "Lê Hoàng Nam", phutTruoc: 60, la_tac_gia_bai: true }]),
      goc({ id: "3", ten: "Phạm Thu An", phutTruoc: 25 }),
    ],
  });
  await moTrangCoBinhLuan();
  const k = within(khoiBinhLuan());
  await waitFor(() => assert.ok(k.getByText("Phạm Thu An")));
  assert.ok(k.getByText("Lê Hoàng Nam · Tác giả"));
  assert.ok(k.getByText("Trần Minh Khoa"), "người thường không có nhãn Tác giả");
  assert.equal(k.queryAllByText(/· Tác giả/).length, 1);
  assert.ok(k.getByText("2 giờ trước"));
  assert.ok(k.getByText("25 phút trước"));
  assert.ok(k.getByText("· đã sửa"));
  const gioDoc = k.getByText("2 giờ trước");
  assert.equal(gioDoc.tagName, "TIME");
  assert.match(gioDoc.getAttribute("title") ?? "", /^\d{2}:\d{2} · (T[2-7]|CN), \d{2}\/\d{2}\/\d{4}$/);
  assert.ok(gioDoc.getAttribute("datetime"));
  cleanup();
});

test("gửi bình luận: POST đúng body {noi_dung} (đã cắt khoảng trắng), hiện ở cuối danh sách, số 'Bình luận · n' tăng, ô được xoá", async () => {
  const moi = bl({ id: "9", ten: "Nguyễn Thị Minh Anh", noi_dung: "Bài rất hay", phutTruoc: 0, cua_toi: true, xoa_duoc: true });
  const calls = stubNet({
    binhLuan: [goc({ id: "1" })],
    xuLy: (g) => g.method === "POST" && g.url === "/v1/thu-vien/bai/11/binh-luan" ? json({ success: true, data: moi }, 201) : undefined,
  });
  await moTrangCoBinhLuan();
  fireEvent.change(screen.getByLabelText("Viết bình luận"), { target: { value: "  Bài rất hay  " } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Gửi bình luận" })); });
  await waitFor(() => assert.ok(within(khoiBinhLuan()).getByText("Bài rất hay")));
  const post = lanGoi(calls, "POST", "/v1/thu-vien/bai/11/binh-luan");
  assert.equal(post.length, 1);
  assert.deepEqual(post[0]!.body, { noi_dung: "Bài rất hay" });
  const muc = within(khoiBinhLuan()).getAllByRole("listitem");
  assert.ok((muc.at(-1)!.textContent ?? "").includes("Bài rất hay"), "bình luận mới ở cuối");
  assert.ok(screen.getByRole("link", { name: "Bình luận · 5" }));
  assert.equal((screen.getByLabelText("Viết bình luận") as HTMLTextAreaElement).value, "");
  cleanup();
});

test("trả lời: 'Trả lời' mở ô dưới bình luận được bấm, gửi POST kèm cha_id, hiện trong luồng của gốc", async () => {
  const moi = bl({ id: "9", cha_id: "1", ten: "Nguyễn Thị Minh Anh", noi_dung: "Cảm ơn Khoa", phutTruoc: 0, cua_toi: true, xoa_duoc: true });
  const calls = stubNet({
    binhLuan: [goc({ id: "1", ten: "Trần Minh Khoa" })],
    xuLy: (g) => g.method === "POST" ? json({ success: true, data: moi }, 201) : undefined,
  });
  await moTrangCoBinhLuan();
  await waitFor(() => assert.ok(screen.getByText("Trần Minh Khoa")));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Trả lời bình luận của Trần Minh Khoa" })); });
  fireEvent.change(screen.getByLabelText("Viết trả lời"), { target: { value: "Cảm ơn Khoa" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Gửi trả lời" })); });
  await waitFor(() => assert.ok(within(khoiBinhLuan()).getByText("Cảm ơn Khoa")));
  assert.deepEqual(lanGoi(calls, "POST", "/v1/thu-vien/bai/11/binh-luan")[0]!.body, { noi_dung: "Cảm ơn Khoa", cha_id: "1" });
  assert.ok(screen.queryByLabelText("Viết trả lời") === null, "gửi xong ô trả lời đóng");
  cleanup();
});

test("sửa: chỉ bình luận của mình có 'Sửa'; sửa tại chỗ gọi PATCH, hiện '· đã sửa'; Huỷ giữ chữ cũ", async () => {
  const sua = bl({ id: "1", ten: "Nguyễn Thị Minh Anh", noi_dung: "Chữ đã sửa", cua_toi: true, xoa_duoc: true, da_sua: true });
  const calls = stubNet({
    binhLuan: [goc({ id: "1", ten: "Nguyễn Thị Minh Anh", noi_dung: "Chữ cũ", cua_toi: true, xoa_duoc: true }), goc({ id: "2", ten: "Người khác" })],
    xuLy: (g) => g.method === "PATCH" && g.url === "/v1/thu-vien/binh-luan/1" ? json({ success: true, data: sua }) : undefined,
  });
  await moTrangCoBinhLuan();
  await waitFor(() => assert.ok(screen.getByText("Chữ cũ")));
  assert.equal(screen.getAllByRole("button", { name: /^Sửa bình luận/ }).length, 1, "chỉ một nút Sửa: bình luận của mình");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Sửa bình luận của mình" })); });
  const o = screen.getByLabelText("Sửa bình luận") as HTMLTextAreaElement;
  assert.equal(o.value, "Chữ cũ");
  fireEvent.change(o, { target: { value: "Chữ mới" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Huỷ" })); });
  assert.ok(screen.getByText("Chữ cũ"), "Huỷ ⇒ chữ cũ, không gọi API");
  assert.equal(lanGoi(calls, "PATCH", "/v1/thu-vien/binh-luan/1").length, 0);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Sửa bình luận của mình" })); });
  fireEvent.change(screen.getByLabelText("Sửa bình luận"), { target: { value: "Chữ đã sửa" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Lưu" })); });
  await waitFor(() => assert.ok(screen.getByText("Chữ đã sửa")));
  assert.deepEqual(lanGoi(calls, "PATCH", "/v1/thu-vien/binh-luan/1")[0]!.body, { noi_dung: "Chữ đã sửa" });
  assert.ok(screen.getByText("· đã sửa"));
  cleanup();
});

test("xoá: hộp 'Xoá bình luận?' — focus ban đầu ở 'Giữ lại'; Enter không xoá; bấm 'Xoá' gọi DELETE, bình luận biến mất, số giảm", async () => {
  const calls = stubNet({
    binhLuan: [goc({ id: "1", ten: "Nguyễn Thị Minh Anh", cua_toi: true, xoa_duoc: true })],
    xuLy: (g) => g.method === "DELETE" && g.url === "/v1/thu-vien/binh-luan/1" ? json({ success: true, data: { id: "1", da_xoa: true } }) : undefined,
  });
  await moTrangCoBinhLuan();
  await waitFor(() => assert.ok(screen.getByText("Nội dung 1")));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Xoá bình luận của mình" })); });
  const hop = screen.getByRole("dialog", { name: "Xoá bình luận?" });
  assert.match(hop.textContent ?? "", /Nội dung bình luận này mất hẳn, không hoàn tác được\./);
  assert.equal(document.activeElement, within(hop).getByRole("button", { name: "Giữ lại" }), "focus ban đầu ở nút an toàn");
  const nguoiDung = userEvent.setup();
  await act(async () => { await nguoiDung.keyboard("{Enter}"); });
  assert.equal(lanGoi(calls, "DELETE", "/v1/thu-vien/binh-luan/1").length, 0, "Enter không kích hoạt Xoá");
  assert.ok(screen.queryByRole("dialog") === null, "Enter trên 'Giữ lại' đóng hộp");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Xoá bình luận của mình" })); });
  await act(async () => { fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Xoá" })); });
  await waitFor(() => assert.ok(screen.queryByText("Nội dung 1") === null));
  assert.equal(lanGoi(calls, "DELETE", "/v1/thu-vien/binh-luan/1").length, 1);
  assert.ok(screen.getByRole("link", { name: "Bình luận · 3" }));
  assert.ok(screen.queryByRole("dialog") === null);
  cleanup();
});

test("xoá ở điện thoại (hai nút xếp dọc, 'Xoá' đứng trên): focus ban đầu VẪN ở 'Giữ lại'", async () => {
  const khoiPhuc = datKhungNhin(false);
  try {
    stubNet({ binhLuan: [goc({ id: "1", cua_toi: true, xoa_duoc: true })] });
    await moTrangCoBinhLuan();
    await waitFor(() => assert.ok(screen.getByText("Nội dung 1")));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Xoá bình luận của mình" })); });
    const hop = screen.getByRole("dialog", { name: "Xoá bình luận?" });
    const nut = within(hop).getAllByRole("button");
    assert.match(nut[0]!.textContent ?? "", /^Xoá/, "xếp dọc thì nút chính đứng trước trong DOM");
    assert.equal(document.activeElement, within(hop).getByRole("button", { name: "Giữ lại" }));
  } finally { khoiPhuc(); cleanup(); }
});

test("xoá: 'Giữ lại' đóng hộp và trả focus về nút đã mở, không gọi API", async () => {
  const calls = stubNet({ binhLuan: [goc({ id: "1", cua_toi: true, xoa_duoc: true })] });
  await moTrangCoBinhLuan();
  await waitFor(() => assert.ok(screen.getByText("Nội dung 1")));
  const nutMo = screen.getByRole("button", { name: "Xoá bình luận của mình" });
  nutMo.focus();
  await act(async () => { fireEvent.click(nutMo); });
  await act(async () => { fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Giữ lại" })); });
  assert.ok(screen.queryByRole("dialog") === null);
  assert.equal(document.activeElement, nutMo);
  assert.equal(calls.filter((c) => c.method === "DELETE").length, 0);
  cleanup();
});

test("xoá: đang gửi ⇒ khoá cả hai nút, Escape không đóng hộp", async () => {
  let xong!: (r: Response) => void;
  stubNet({
    binhLuan: [goc({ id: "1", cua_toi: true, xoa_duoc: true })],
    xuLy: (g) => g.method === "DELETE" ? new Promise<Response>((r) => { xong = r; }) : undefined,
  });
  await moTrangCoBinhLuan();
  await waitFor(() => assert.ok(screen.getByText("Nội dung 1")));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Xoá bình luận của mình" })); });
  const hop = screen.getByRole("dialog");
  await act(async () => { fireEvent.click(within(hop).getByRole("button", { name: "Xoá" })); });
  assert.equal((within(hop).getByRole("button", { name: "Giữ lại" }) as HTMLButtonElement).disabled, true);
  assert.equal((within(hop).getByRole("button", { name: /Đang xoá/ }) as HTMLButtonElement).disabled, true);
  await act(async () => { fireEvent.keyDown(document, { key: "Escape" }); });
  assert.ok(screen.getByRole("dialog"), "Escape không đóng khi đang gửi");
  await act(async () => { xong(json({ success: true, data: { id: "1", da_xoa: true } })); });
  await waitFor(() => assert.ok(screen.queryByRole("dialog") === null));
  cleanup();
});

test("xoá: người duyệt xoá bình luận CỦA NGƯỜI KHÁC ⇒ tiêu đề hộp có tên người viết, chữ nói hệ thống ghi lại; không có nút Sửa ở bình luận đó", async () => {
  stubNet({ roles: ["mentor"], binhLuan: [goc({ id: "1", ten: "Trần Minh Khoa", xoa_duoc: true })] });
  await moTrangCoBinhLuan();
  await waitFor(() => assert.ok(screen.getByText("Trần Minh Khoa")));
  assert.ok(screen.queryByRole("button", { name: /^Sửa bình luận/ }) === null, "người duyệt không sửa được bình luận người khác");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Xoá bình luận của Trần Minh Khoa" })); });
  const hop = screen.getByRole("dialog", { name: "Xoá bình luận của Trần Minh Khoa?" });
  assert.match(hop.textContent ?? "", /Hệ thống ghi lại ai xoá và lúc nào\./);
  cleanup();
});

test("xoá lỗi ⇒ hộp còn mở, báo lỗi trong hộp, bình luận còn nguyên", async () => {
  stubNet({ binhLuan: [goc({ id: "1", cua_toi: true, xoa_duoc: true })], xuLy: (g) => g.method === "DELETE" ? loi(500, "INTERNAL") : undefined });
  await moTrangCoBinhLuan();
  await waitFor(() => assert.ok(screen.getByText("Nội dung 1")));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Xoá bình luận của mình" })); });
  await act(async () => { fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Xoá" })); });
  await waitFor(() => assert.ok(within(screen.getByRole("dialog")).getByRole("alert")));
  assert.match(screen.getByRole("dialog").textContent ?? "", /Chưa xoá được bình luận/);
  assert.ok(screen.getByText("Nội dung 1"));
  cleanup();
});

test("'Bình luận đã xoá' giữ chỗ khi còn trả lời: không tên, không nút; trả lời bên dưới vẫn có 'Trả lời'", async () => {
  stubNet({ binhLuan: [goc({ id: "1", da_xoa: true }, [{ id: "2", ten: "Lê Hoàng Nam", la_tac_gia_bai: true }])] });
  await moTrangCoBinhLuan();
  await waitFor(() => assert.ok(screen.getByText("Bình luận đã xoá")));
  const cho = screen.getByText("Bình luận đã xoá").closest("div")!;
  assert.equal(within(cho).queryAllByRole("button").length, 0, "chỗ giữ không có nút");
  assert.ok(screen.getByRole("button", { name: "Trả lời bình luận của Lê Hoàng Nam" }));
  assert.equal(screen.queryAllByRole("button", { name: /Trả lời bình luận của/ }).length, 1);
  cleanup();
});

test("quá trần 60 bình luận/giờ (429) ⇒ alert cảnh báo 'Anh/chị gửi nhiều bình luận quá', KHÔNG có Thử lại, chữ đã gõ còn nguyên", async () => {
  stubNet({ xuLy: (g) => g.method === "POST" ? loi(429, "THU_VIEN_QUA_SO_BINH_LUAN") : undefined });
  await moTrangCoBinhLuan();
  fireEvent.change(screen.getByLabelText("Viết bình luận"), { target: { value: "Mình làm thử bước 2" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Gửi bình luận" })); });
  await waitFor(() => assert.ok(screen.getByText("Anh/chị gửi nhiều bình luận quá")));
  assert.match(khoiBinhLuan().textContent ?? "", /Mỗi người gửi tối đa 60 bình luận trong một giờ\. Thử lại sau ít phút\./);
  assert.ok(within(khoiBinhLuan()).queryByRole("button", { name: "Thử lại" }) === null);
  assert.equal((screen.getByLabelText("Viết bình luận") as HTMLTextAreaElement).value, "Mình làm thử bước 2");
  cleanup();
});

test("gửi bị server từ chối (500) ⇒ alert danger 'Chưa gửi được bình luận' đầu khối, chữ đã gõ còn nguyên, gửi lại được", async () => {
  let lan = 0;
  const calls = stubNet({
    xuLy: (g) => {
      if (g.method !== "POST") return undefined;
      lan += 1;
      return lan === 1 ? loi(500, "INTERNAL") : json({ success: true, data: bl({ id: "9", noi_dung: "Mình làm thử", phutTruoc: 0, cua_toi: true, xoa_duoc: true }) }, 201);
    },
  });
  await moTrangCoBinhLuan();
  fireEvent.change(screen.getByLabelText("Viết bình luận"), { target: { value: "Mình làm thử" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Gửi bình luận" })); });
  await waitFor(() => assert.ok(screen.getByText("Chưa gửi được bình luận")));
  assert.equal((screen.getByLabelText("Viết bình luận") as HTMLTextAreaElement).value, "Mình làm thử");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Gửi bình luận" })); });
  await waitFor(() => assert.ok(screen.queryByText("Chưa gửi được bình luận") === null));
  assert.equal(calls.filter((c) => c.method === "POST").length, 2);
  cleanup();
});

test("quá 5.000 ký tự ⇒ lỗi dưới ô '5.120/5.000 ký tự. Bớt 120 ký tự rồi gửi.', bấm gửi KHÔNG gọi API; trống ⇒ 'Anh/chị chưa viết gì.'", async () => {
  const calls = stubNet();
  await moTrangCoBinhLuan();
  const o = screen.getByLabelText("Viết bình luận");
  fireEvent.change(o, { target: { value: "a".repeat(5120) } });
  assert.ok(screen.getByText("5.120/5.000 ký tự. Bớt 120 ký tự rồi gửi."));
  assert.equal(o.getAttribute("aria-invalid"), "true");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Gửi bình luận" })); });
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  fireEvent.change(o, { target: { value: "   " } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Gửi bình luận" })); });
  assert.ok(screen.getByText("Anh/chị chưa viết gì."));
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  cleanup();
});

test("bộ đếm: dưới 4.500 ký tự gợi ý 'Tối đa 5.000 ký tự.'; từ 4.500 đổi thành 'n/5.000 ký tự.'", async () => {
  stubNet();
  await moTrangCoBinhLuan();
  const o = screen.getByLabelText("Viết bình luận");
  assert.ok(screen.getByText("Tối đa 5.000 ký tự."));
  fireEvent.change(o, { target: { value: "a".repeat(4499) } });
  assert.ok(screen.getByText("Tối đa 5.000 ký tự."));
  fireEvent.change(o, { target: { value: "a".repeat(4500) } });
  assert.ok(screen.getByText("4.500/5.000 ký tự."));
  cleanup();
});

test("phân trang: 'Xem thêm bình luận' đi theo cursor của API, nối thêm, ẩn khi hết", async () => {
  const calls = stubNet({
    xuLy: (g) => {
      if (g.method !== "GET" || !g.url.startsWith("/v1/thu-vien/bai/11/binh-luan")) return undefined;
      return g.url.includes("cursor=C2")
        ? json({ success: true, next_cursor: null, data: [goc({ id: "2", noi_dung: "Trang hai" })] })
        : json({ success: true, next_cursor: "C2", data: [goc({ id: "1", noi_dung: "Trang một" })] });
    },
  });
  await moTrangCoBinhLuan();
  await waitFor(() => assert.ok(screen.getByText("Trang một")));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Xem thêm bình luận" })); });
  await waitFor(() => assert.ok(screen.getByText("Trang hai")));
  assert.ok(calls.some((c) => c.url === "/v1/thu-vien/bai/11/binh-luan?cursor=C2"));
  assert.ok(screen.getByText("Trang một"));
  assert.ok(screen.queryByRole("button", { name: "Xem thêm bình luận" }) === null);
  cleanup();
});

test("tải bình luận lỗi ⇒ báo tại khối, có 'Thử lại'; bài vẫn đọc được", async () => {
  stubNet({ xuLy: (g) => g.method === "GET" && g.url.startsWith("/v1/thu-vien/bai/11/binh-luan") ? loi(500, "INTERNAL") : undefined });
  await moTrang();
  await waitFor(() => assert.ok(screen.getByText("Chưa tải được bình luận")));
  assert.ok(within(khoiBinhLuan()).getByRole("button", { name: "Thử lại" }));
  assert.ok(screen.getByRole("heading", { level: 1, name: "File là sự thật" }));
  cleanup();
});
