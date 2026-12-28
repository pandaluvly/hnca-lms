/** `/tai-lieu` và `/tai-lieu/[slug]` — mục Tài liệu bản chỉ đọc (`.ai/DC-thu-vien-pr5a-web-doc.md` H2–H4). */
import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import TaiLieuPage from "./page.js";
import BaiPage from "./[slug]/page.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
const loi = (status: number, code: string) => json({ success: false, error: { code, message: "…", details: null, correlation_id: "c" } }, status);

function bai(slug: string, tuyChon: Record<string, unknown> = {}) {
  return {
    slug, tieu_de: `Bài ${slug}`, phu_de: `Phụ đề ${slug}`, nhom: "giao-viec", ghim: false, anh_bia_url: null,
    tac_gia: { id: "5", ho_ten: "Lê Hoàng Nam", avatar_url: null }, dang_luc: "2026-11-27T17:30:00.000Z", so_thich: 0, so_binh_luan: 0,
    ...tuyChon,
  };
}

type Tra = Response | ((url: string) => Response);
function stubNet(opts: { roles?: readonly string[]; coQuyen?: boolean; list?: Tra; detail?: Tra; tongQuan?: Tra } = {}) {
  const calls: string[] = [];
  const goc = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "hv@example.test", ho_ten: "Minh Anh", avatar_url: null, sdt: null, roles: opts.roles ?? ["student"], co_quyen_thu_vien: opts.coQuyen ?? true } });
    if (url === "/v1/thu-vien/tong-quan" && opts.tongQuan !== undefined) return typeof opts.tongQuan === "function" ? opts.tongQuan(url) : opts.tongQuan.clone();
    if (url.includes("/binh-luan")) return json({ success: true, next_cursor: null, data: [] });
    const tra = url.startsWith("/v1/thu-vien/bai/") ? opts.detail : url.startsWith("/v1/thu-vien/bai") ? opts.list : undefined;
    if (tra !== undefined) return typeof tra === "function" ? tra(url) : tra.clone();
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = goc; } };
}

test("danh sách: bài ghim lớn trước, dòng bài sau; ngày dd/MM/yyyy theo giờ Việt Nam; nhóm có nhãn; mỗi bài là liên kết tới /tai-lieu/<slug>", async () => {
  const { restore, calls } = stubNet({
    list: json({ success: true, next_cursor: null, data: [bai("ghim-1", { ghim: true, tieu_de: "Viết đề bài trước khi giao AI" }), bai("thuong-1", { tieu_de: "Mình dùng AI soạn thực đơn" })] }),
  });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Mình dùng AI soạn thực đơn" })));
    assert.ok(calls.includes("/v1/thu-vien/bai"), "không lọc ⇒ không có ?nhom");
    const ghim = screen.getByRole("heading", { name: "Viết đề bài trước khi giao AI" }).closest("a")!;
    assert.equal(ghim.getAttribute("href"), "/tai-lieu/ghim-1");
    assert.ok(within(ghim).getAllByText(/Bài ghim · Giao việc và bàn giao/).length >= 1);
    const dong = screen.getByRole("heading", { name: "Mình dùng AI soạn thực đơn" }).closest("a")!;
    assert.equal(dong.getAttribute("href"), "/tai-lieu/thuong-1");
    assert.ok(within(dong).getByText("28/11/2026"), "17:30 UTC ngày 27 là 00:30 ngày 28 ở Việt Nam");
    assert.ok(within(dong).getByText("Lê Hoàng Nam"));
    assert.equal(screen.getByRole("link", { name: /Tất cả/ }).getAttribute("aria-current"), "page");
  } finally { restore(); cleanup(); }
});

test("bìa: bài có ảnh ⇒ ảnh thật; bài chưa có ảnh ⇒ bìa tự dựng theo nhóm, mã từ `ma_bai`; API không trả `ma_bai` ⇒ bìa không mã", async () => {
  const { restore } = stubNet({
    list: json({
      success: true, next_cursor: null,
      data: [
        bai("co-anh", { anh_bia_url: "https://r2.example/bia.png", ma_bai: "A1" }),
        bai("co-ma", { nhom: "lam-viec-voi-ai", ma_bai: "A3" }),
        bai("khong-ma", { nhom: "van-hanh" }),
        bai("ma-null", { nhom: "ky-thuat", ma_bai: null }),
      ],
    }),
  });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài co-ma" })));
    const bia = (slug: string) => screen.getByRole("heading", { name: `Bài ${slug}` }).closest("a")!.querySelector<HTMLElement>("[data-slot='anh-bia']")!;
    assert.equal(bia("co-anh").querySelector("img")?.getAttribute("src"), "https://r2.example/bia.png");
    assert.ok(bia("co-anh").querySelector("[data-slot='bia-tu-dung']") === null, "có ảnh bìa thì không dựng bìa");
    const coMa = bia("co-ma").querySelector("[data-slot='bia-tu-dung']")!;
    assert.ok(coMa.className.includes("bg-category-5"));
    assert.equal(coMa.querySelector("[data-slot='bia-ma-chim']")?.textContent, "A3");
    const khongMa = bia("khong-ma").querySelector("[data-slot='bia-tu-dung']")!;
    assert.ok(khongMa.className.includes("bg-category-2"));
    assert.ok(khongMa.querySelector("[data-slot='bia-ma-chim']") === null && khongMa.querySelector("[data-slot='bia-ma']") === null);
    assert.ok(bia("ma-null").querySelector("[data-slot='bia-tu-dung']")!.querySelector("[data-slot='bia-ma-chim']") === null);
  } finally { restore(); cleanup(); }
});

test("?nhom= lọc: gọi API với nhom, chip đang chọn có aria-current + dấu check; giá trị lạ trong URL ⇒ coi như Tất cả", async () => {
  const { restore, calls } = stubNet({ list: json({ success: true, next_cursor: null, data: [bai("a")] }) });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", "?nhom=giao-viec"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài a" })));
    assert.ok(calls.includes("/v1/thu-vien/bai?nhom=giao-viec"));
    const chip = screen.getByRole("link", { name: "Giao việc và bàn giao" });
    assert.equal(chip.getAttribute("aria-current"), "page");
    assert.equal(chip.getAttribute("href"), "/tai-lieu?nhom=giao-viec");
    assert.equal(screen.getByRole("link", { name: "Tất cả" }).getAttribute("href"), "/tai-lieu");
  } finally { restore(); cleanup(); }
  const lop2 = stubNet({ list: json({ success: true, next_cursor: null, data: [bai("b")] }) });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", "?nhom=khong-co-nhom-nay"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài b" })));
    assert.ok(lop2.calls.includes("/v1/thu-vien/bai"));
    assert.ok(!lop2.calls.some((u) => u.includes("nhom=")), "nhóm lạ không được gửi lên API");
  } finally { lop2.restore(); cleanup(); }
});

test("Xem thêm: đi theo cursor, GIỮ nhom của bộ lọc, nối thêm bài và ẩn nút khi hết", async () => {
  const { restore, calls } = stubNet({
    list: (url) => url.includes("cursor=C2")
      ? json({ success: true, next_cursor: null, data: [bai("trang-2")] })
      : json({ success: true, next_cursor: "C2", data: [bai("trang-1")] }),
  });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", "?nhom=giao-viec"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài trang-1" })));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Xem thêm" })); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài trang-2" })));
    assert.ok(calls.includes("/v1/thu-vien/bai?nhom=giao-viec&cursor=C2"), `đã gọi: ${calls.join(" | ")}`);
    assert.ok(screen.getByRole("heading", { name: "Bài trang-1" }), "trang đầu vẫn còn");
    assert.ok(screen.queryByRole("button", { name: "Xem thêm" }) === null, "hết trang: không còn nút Xem thêm");
  } finally { restore(); cleanup(); }
});

test("trống không lọc ⇒ 'Chưa có bài nào.'; trống vì đang lọc ⇒ 'Nhóm này chưa có bài.' + nút Xoá bộ lọc về /tai-lieu", async () => {
  const a = stubNet({ list: json({ success: true, next_cursor: null, data: [] }) });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
    await waitFor(() => assert.ok(screen.getByText("Chưa có bài nào.")));
    assert.ok(screen.queryByRole("button", { name: "Xoá bộ lọc" }) === null, "trống mà không lọc: không có nút Xoá bộ lọc");
  } finally { a.restore(); cleanup(); }
  const b = stubNet({ list: json({ success: true, next_cursor: null, data: [] }) });
  try {
    const router = renderInShell(<TaiLieuPage />, "/tai-lieu", "?nhom=tra-cuu");
    await waitFor(() => assert.ok(screen.getByText("Nhóm này chưa có bài.")));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Xoá bộ lọc" })); });
    assert.deepEqual(router.pushed, ["/tai-lieu"]);
  } finally { b.restore(); cleanup(); }
});

test("lỗi tải ⇒ báo tại chỗ + Thử lại (gọi lại API); 403 ⇒ lời 'dành cho học viên đã ghi danh' + nút Xem khoá học, không có Thử lại", async () => {
  const lanGoi: string[] = [];
  const a = stubNet({ list: (url) => { lanGoi.push(url); return loi(500, "INTERNAL"); } });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
    await waitFor(() => assert.ok(screen.getByText("Chưa tải được danh sách bài")));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Thử lại" })); });
    await waitFor(() => assert.equal(lanGoi.length, 2));
  } finally { a.restore(); cleanup(); }
  const b = stubNet({ list: loi(403, "THU_VIEN_KHONG_CO_QUYEN") });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
    await waitFor(() => assert.ok(screen.getByText("Mục Tài liệu dành cho học viên đã ghi danh.")));
    assert.equal(screen.getByRole("link", { name: "Xem khoá học" }).getAttribute("href"), "/khoa-hoc");
    assert.ok(screen.queryByRole("button", { name: "Thử lại" }) === null, "403: không có nút Thử lại");
  } finally { b.restore(); cleanup(); }
});

test("lối vào viết bài: đầu trang có \"Bài của tôi\" (Secondary, không icon) rồi \"Viết bài\" (Primary, icon bút) cách 12 canh giữa dọc; 403 ⇒ không có hai nút", async () => {
  const a = stubNet({ list: json({ success: true, next_cursor: null, data: [bai("b1")] }) });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài b1" })));
    const cuaToi = screen.getByRole("link", { name: "Bài của tôi" });
    const viet = screen.getByRole("link", { name: "Viết bài" });
    assert.equal(cuaToi.getAttribute("href"), "/tai-lieu/cua-toi");
    assert.equal(viet.getAttribute("href"), "/tai-lieu/viet");
    assert.equal(cuaToi.querySelector("svg"), null, "Bài của tôi không icon");
    assert.ok(viet.querySelector("svg.lucide-pen-line"), "Viết bài có icon bút");
    assert.match(cuaToi.className, /bg-secondary/);
    assert.match(viet.className, /bg-primary\b/);
    assert.ok(cuaToi.nextElementSibling === viet, "Bài của tôi trước, Viết bài sau");
    assert.match(viet.parentElement!.className, /\bitems-center\b.*\bgap-3\b|\bgap-3\b.*\bitems-center\b/);
    assert.match(cuaToi.className, /\bhidden\b.*\bsm:inline-flex\b/, "dưới 640px chỉ còn Viết bài");
    assert.doesNotMatch(viet.className, /\bhidden\b/);
  } finally { a.restore(); cleanup(); }
  const b = stubNet({ list: loi(403, "THU_VIEN_KHONG_CO_QUYEN") });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
    await waitFor(() => assert.ok(screen.getByText("Mục Tài liệu dành cho học viên đã ghi danh.")));
    assert.ok(screen.queryByRole("link", { name: "Viết bài" }) === null, "không có quyền ⇒ không có nút viết bài");
    assert.ok(screen.queryByRole("link", { name: "Bài của tôi" }) === null, "không có quyền ⇒ không có nút Bài của tôi");
  } finally { b.restore(); cleanup(); }
});

test("đang tải: có vùng aria-busy với chữ 'Đang tải' cho trình đọc màn hình", async () => {
  const a = stubNet({ list: new Response(null) });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input) === "/v1/me") return json({ success: true, data: { id: 1, email: "x@y.z", ho_ten: "A", avatar_url: null, sdt: null, roles: ["student"], co_quyen_thu_vien: true } });
    return new Promise<Response>(() => {});
  }) as typeof fetch;
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
    await waitFor(() => assert.ok(screen.getByText("Đang tải danh sách bài…").closest("[aria-busy='true']")));
  } finally { a.restore(); cleanup(); }
});

const BAI_DOC = {
  ...bai("file-la-su-that", { tieu_de: "File là sự thật, chat thì trôi", nhom: "lam-viec-voi-ai" }),
  id: "11", da_thich: false, tac_gia: { id: "5", ho_ten: "Lê Hoàng Nam", avatar_url: null, da_theo_doi: false }, anh: [{ id: "7", url: "https://r2.example/anh-7.png" }],
  noi_dung_md: "## Chuyện gì hay xảy ra\n\nĐoạn một.\n\n![Hình A](anh:7)\n\n## Cách làm\n\nĐoạn hai <script>window.__x=1</script>.",
};

test("trang đọc: tiêu đề, nhóm, tác giả + ngày + số phút đọc, thân bài, ảnh của bài, mục lục; cuối bài có Thích, Bình luận, Chép link; dòng tác giả có Theo dõi", async () => {
  const { restore, calls } = stubNet({ detail: json({ success: true, data: BAI_DOC }) });
  try {
    await act(async () => { renderInShell(<BaiPage params={Promise.resolve({ slug: "file-la-su-that" })} />, "/tai-lieu/file-la-su-that"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "File là sự thật, chat thì trôi" })));
    assert.ok(calls.includes("/v1/thu-vien/bai/file-la-su-that"));
    assert.ok(screen.getByText(/làm việc với ai/i));
    assert.ok(screen.getByText("Lê Hoàng Nam"));
    assert.ok(screen.getByText(/Đọc khoảng 1 phút/));
    assert.ok(screen.getByText("28/11/2026"));
    assert.equal(document.querySelector("article img")?.getAttribute("src"), "https://r2.example/anh-7.png");
    assert.ok(document.querySelector("article script") === null, "bài không chứa thẻ script");
    assert.equal(screen.getByRole("link", { name: "Cách làm" }).getAttribute("href"), "#cach-lam");
    assert.equal(document.getElementById("cach-lam")?.tagName, "H2");
    assert.ok(screen.getByRole("button", { name: "Thích · 0" }));
    assert.ok(screen.getByRole("link", { name: "Bình luận · 0" }));
    assert.ok(screen.getByRole("button", { name: /Theo dõi Lê Hoàng Nam/ }));
    assert.equal(within(screen.getByRole("main")).getByRole("link", { name: "Tài liệu" }).getAttribute("href"), "/tai-lieu");
  } finally { restore(); cleanup(); }
});

test("trang đọc: mở bằng link ngắn theo mã (/tai-lieu/a1) ⇒ thay địa chỉ sang slug của bài; mở bằng slug ⇒ giữ nguyên", async () => {
  const a = stubNet({ detail: json({ success: true, data: BAI_DOC }) });
  try {
    let router!: ReturnType<typeof renderInShell>;
    await act(async () => { router = renderInShell(<BaiPage params={Promise.resolve({ slug: "a1" })} />, "/tai-lieu/a1"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "File là sự thật, chat thì trôi" })));
    assert.ok(a.calls.includes("/v1/thu-vien/bai/a1"));
    await waitFor(() => assert.deepEqual(router.replaced, ["/tai-lieu/file-la-su-that"]));
  } finally { a.restore(); cleanup(); }
  const b = stubNet({ detail: json({ success: true, data: BAI_DOC }) });
  try {
    let router!: ReturnType<typeof renderInShell>;
    await act(async () => { router = renderInShell(<BaiPage params={Promise.resolve({ slug: "file-la-su-that" })} />, "/tai-lieu/file-la-su-that"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "File là sự thật, chat thì trôi" })));
    assert.deepEqual(router.replaced, []);
  } finally { b.restore(); cleanup(); }
});

test("trang đọc: 404 ⇒ 'Không tìm thấy bài' có liên kết về /tai-lieu; 403 ⇒ lời dành cho học viên đã ghi danh", async () => {
  const a = stubNet({ detail: loi(404, "NOT_FOUND") });
  try {
    await act(async () => { renderInShell(<BaiPage params={Promise.resolve({ slug: "khong-co" })} />, "/tai-lieu/khong-co"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Không tìm thấy bài" })));
    assert.equal(screen.getByRole("link", { name: "Về danh sách tài liệu" }).getAttribute("href"), "/tai-lieu");
  } finally { a.restore(); cleanup(); }
  const b = stubNet({ detail: loi(403, "THU_VIEN_KHONG_CO_QUYEN") });
  try {
    await act(async () => { renderInShell(<BaiPage params={Promise.resolve({ slug: "x" })} />, "/tai-lieu/x"); });
    await waitFor(() => assert.ok(screen.getByText("Mục Tài liệu dành cho học viên đã ghi danh.")));
  } finally { b.restore(); cleanup(); }
});

test("nav: học viên có quyền thấy 'Tài liệu' trong sidebar, ☰ (390) và thanh dưới từ 768; không có quyền thì không có mục nào", async () => {
  const a = stubNet({ coQuyen: true, list: json({ success: true, next_cursor: null, data: [] }) });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
    await waitFor(() => assert.ok(screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" })));
    const sidebar = screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" });
    const muc = within(sidebar).getByRole("link", { name: "Tài liệu" });
    assert.equal(muc.getAttribute("aria-current"), "page");
    assert.equal(muc.getAttribute("href"), "/tai-lieu");
    fireEvent.click(screen.getByRole("button", { name: /Tài khoản/ }));
    assert.ok(within(screen.getByRole("navigation", { name: "Điều hướng thêm" })).getByRole("link", { name: "Tài liệu" }));
    const duoi = screen.getByRole("navigation", { name: "Điều hướng chính" });
    const muc768 = within(duoi).getByRole("link", { name: "Tài liệu" });
    assert.ok(muc768.hasAttribute("data-chi-tu-md"), "Tài liệu ở thanh dưới chỉ từ 768 (ẩn ở 390)");
    assert.match(muc768.className, /\bmax-md:hidden\b/);
    assert.deepEqual(within(duoi).getAllByRole("link").filter((l) => !l.hasAttribute("data-chi-tu-md")).map((l) => l.textContent), ["Tổng quan", "Lịch học", "Bài tập"], "ở 390 thanh dưới giữ ba mục");
  } finally { a.restore(); cleanup(); }
  const b = stubNet({ coQuyen: false, list: loi(403, "THU_VIEN_KHONG_CO_QUYEN") });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
    await waitFor(() => assert.ok(screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" })));
    assert.ok(within(screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" })).queryByRole("link", { name: "Tài liệu" }) === null, "không có quyền: sidebar không có mục Tài liệu");
  } finally { b.restore(); cleanup(); }
});

const TONG_QUAN = {
  nhom: [
    { nhom: "giao-viec", so_bai: 12 },
    { nhom: "lam-viec-voi-ai", so_bai: 7 },
    { nhom: "buoi-mentor", so_bai: 4 },
  ],
  tac_gia_noi_bat: [
    { id: "5", ho_ten: "Lê Hoàng Nam", avatar_url: null, so_bai: 9, so_nguoi_theo_doi: 86, dang_theo_doi: false },
    { id: "6", ho_ten: "Trần Thu Hà", avatar_url: null, so_bai: 5, so_nguoi_theo_doi: 4, dang_theo_doi: true },
  ],
  so_dang_theo_doi: 1,
};

test("cột phải: 'Tác giả nổi bật' (tên + số bài, không nút Theo dõi) và 'Nhóm bài' kèm số bài, mỗi nhóm là liên kết lọc; nhóm không lọc được thì bỏ", async () => {
  const { restore, calls } = stubNet({ list: json({ success: true, next_cursor: null, data: [bai("a")] }), tongQuan: json({ success: true, data: TONG_QUAN }) });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", "?nhom=giao-viec"); });
    const cot = await waitFor(() => screen.getByRole("complementary", { name: "Thông tin danh sách tài liệu" }));
    assert.ok(calls.includes("/v1/thu-vien/tong-quan"));
    assert.match(cot.className, /\bhidden\b/);
    assert.match(cot.className, /\bxl:flex\b/, "chỉ hiện từ xl");
    assert.ok(within(cot).getByRole("heading", { level: 2, name: "Tác giả nổi bật" }));
    assert.ok(within(cot).getByText("Lê Hoàng Nam") && within(cot).getByText("9 bài"));
    assert.ok(within(cot).getByText("Trần Thu Hà") && within(cot).getByText("5 bài"));
    assert.ok(within(cot).queryByRole("button", { name: /Theo dõi/ }) === null, "bản đọc không có nút Theo dõi");
    assert.ok(within(cot).getByRole("heading", { level: 2, name: "Nhóm bài" }));
    const giaoViec = within(cot).getByRole("link", { name: /Giao việc và bàn giao/ });
    assert.equal(giaoViec.getAttribute("href"), "/tai-lieu?nhom=giao-viec");
    assert.equal(giaoViec.getAttribute("aria-current"), "page", "nhóm đang lọc được đánh dấu");
    assert.ok(within(giaoViec).getByText("12"));
    const lamViec = within(cot).getByRole("link", { name: /Làm việc với AI/i });
    assert.ok(within(lamViec).getByText("7"));
    assert.ok(lamViec.getAttribute("aria-current") === null);
    assert.ok(within(cot).queryByRole("link", { name: /mentor/i }) === null, "nhóm video (buoi-mentor) không phải nhóm lọc ở bản đọc");
  } finally { restore(); cleanup(); }
});

test("cột phải: chưa tải xong hoặc tải tổng quan lỗi ⇒ danh sách bài vẫn hiện đủ, không có cột và không báo lỗi", async () => {
  const { restore } = stubNet({ list: json({ success: true, next_cursor: null, data: [bai("a")] }), tongQuan: loi(500, "INTERNAL") });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài a" })));
    assert.ok(screen.queryByRole("complementary", { name: "Thông tin danh sách tài liệu" }) === null);
    assert.ok(screen.queryByText("Chưa tải được danh sách bài") === null, "lỗi tổng quan không làm hỏng danh sách");
  } finally { restore(); cleanup(); }
});

test("cột phải: danh sách trống ⇒ không có cột", async () => {
  const { restore } = stubNet({ list: json({ success: true, next_cursor: null, data: [] }), tongQuan: json({ success: true, data: TONG_QUAN }) });
  try {
    await act(async () => { renderInShell(<TaiLieuPage />, "/tai-lieu", ""); });
    await waitFor(() => assert.ok(screen.getByText("Chưa có bài nào.")));
    assert.ok(screen.queryByRole("complementary", { name: "Thông tin danh sách tài liệu" }) === null);
  } finally { restore(); cleanup(); }
});
