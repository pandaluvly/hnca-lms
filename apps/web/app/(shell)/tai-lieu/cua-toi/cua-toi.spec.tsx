/** `/tai-lieu/cua-toi` — Bài của tôi (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H11–H14). */
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderInShell } from "../../../../test/kit.js";
import { KHOA_THONG_BAO_SAU_GUI } from "../../../../components/tai-lieu/viet/TrinhSoanBai.js";
import CuaToiPage from "./page.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function bai(id: string, tuyChon: Record<string, unknown> = {}) {
  return {
    id, slug: `bai-${id}`, tieu_de: `Bài số ${id}`, phu_de: null, nhom: "chia-se", trang_thai: "nhap", co_ban_sua: false, ly_do_tu_choi: null, ly_do_go: null,
    la_bai_doi: false, dang_luc: null, sua_luc: "2026-12-09T12:42:00.000Z", so_thich: 0, so_binh_luan: 0, ...tuyChon,
  };
}

const DANH_SACH = [
  bai("1", { trang_thai: "da_dang", dang_luc: "2026-11-27T10:00:00.000Z", so_thich: 15, so_binh_luan: 3 }),
  bai("2", { trang_thai: "nhap", tieu_de: "Nháp của tôi" }),
  bai("3", { trang_thai: "tu_choi", tieu_de: "Bài bị trả", ly_do_tu_choi: "Dòng 12 có số điện thoại của khách." }),
  bai("4", { trang_thai: "cho_duyet" }),
  bai("5", { trang_thai: "go", ly_do_go: "Nội dung đã cũ." }),
  bai("6", { trang_thai: "da_dang", co_ban_sua: true, dang_luc: "2026-11-20T10:00:00.000Z", so_thich: 1200, so_binh_luan: 0 }),
];

function stubNet(tra: (url: string, method: string) => Response | undefined) {
  const cuoc: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "hv@example.test", ho_ten: "Minh Anh", avatar_url: null, sdt: null, roles: ["student"], co_quyen_thu_vien: true } });
    if (url.startsWith("/v1/thu-vien/")) {
      cuoc.push(`${method} ${url}`);
      const r = tra(url, method);
      if (r !== undefined) return r;
    }
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  return cuoc;
}

beforeEach(() => {
  window.sessionStorage.clear();
});

const dungLen = async (search = "") => {
  renderInShell(<CuaToiPage />, "/tai-lieu/cua-toi", search);
  await screen.findByRole("heading", { name: "Bài của tôi" });
};
const tieuDeCacDong = () => Array.from(document.querySelectorAll("li[data-trang-thai] h2")).map((h) => h.textContent);

test("gọi danh sách bài một lần; thứ tự Cần sửa, Nháp, Chờ duyệt, Đã đăng có bản sửa, Đã đăng, Đã gỡ; tab hiện số theo từng loại", async () => {
  const cuoc = stubNet((url) => (url === "/v1/thu-vien/cua-toi" ? json({ success: true, data: DANH_SACH }) : undefined));
  await dungLen();
  await screen.findByText("Bài bị trả");
  assert.deepEqual(cuoc.filter((c) => c.includes("/cua-toi")), ["GET /v1/thu-vien/cua-toi"]);
  assert.deepEqual(tieuDeCacDong(), ["Bài bị trả", "Nháp của tôi", "Bài số 4", "Bài số 6", "Bài số 1", "Bài số 5"]);
  const tab = (ten: RegExp) => screen.getByRole("link", { name: ten });
  assert.equal(tab(/^Tất cả/).textContent, "Tất cả · 6");
  assert.equal(tab(/^Nháp/).textContent, "Nháp · 1");
  assert.equal(tab(/^Chờ duyệt/).textContent, "Chờ duyệt · 1");
  assert.equal(tab(/^Đã đăng/).textContent, "Đã đăng · 2");
  assert.equal(tab(/^Cần sửa/).textContent, "Cần sửa · 1");
  assert.equal(tab(/^Tất cả/).getAttribute("aria-current"), "page");
  assert.equal(tab(/^Cần sửa/).getAttribute("href"), "/tai-lieu/cua-toi?trang_thai=tu_choi");
  cleanup();
});

test("nhãn: `tu_choi` là \"Cần sửa\" (không có chữ \"từ chối\" làm nhãn), bản sửa chờ duyệt, Đã gỡ; Cần sửa có khối lý do và nút \"Sửa và gửi lại\"", async () => {
  stubNet((url) => (url === "/v1/thu-vien/cua-toi" ? json({ success: true, data: DANH_SACH }) : undefined));
  await dungLen();
  await screen.findByText("Bài bị trả");
  const dong = (ten: string) => screen.getByRole("heading", { name: ten }).closest("li") as HTMLElement;
  const canSua = dong("Bài bị trả");
  assert.ok(within(canSua).getByText("Cần sửa"));
  assert.ok(within(canSua).queryByText(/^Bị từ chối$/) === null, "không còn phần tử");
  assert.ok(within(canSua).getByText("Lý do cần sửa"));
  assert.ok(within(canSua).getByText("Dòng 12 có số điện thoại của khách."));
  assert.ok(within(canSua).getByText("Bị từ chối lúc 19:42, 09/12/2026"));
  assert.equal(within(canSua).getByRole("link", { name: "Sửa và gửi lại" }).getAttribute("href"), "/tai-lieu/viet/3");
  const nhap = dong("Nháp của tôi");
  assert.ok(within(nhap).getByText("Sửa lúc 19:42, 09/12/2026"));
  assert.equal(within(nhap).getByRole("link", { name: "Viết tiếp" }).getAttribute("href"), "/tai-lieu/viet/2");
  assert.equal(within(dong("Bài số 4")).getByRole("link", { name: "Xem bài" }).getAttribute("href"), "/tai-lieu/viet/4");
  assert.ok(within(dong("Bài số 4")).getByText("Gửi lúc 19:42, 09/12/2026"));
  assert.equal(within(dong("Bài số 1")).getByRole("link", { name: "Xem bài" }).getAttribute("href"), "/tai-lieu/bai-1");
  assert.ok(within(dong("Bài số 1")).getByText("Đăng 27/11/2026"));
  assert.ok(within(dong("Bài số 6")).getByText("Đã đăng · bản sửa chờ duyệt"));
  assert.ok(within(dong("Bài số 6")).getByText("Bản đang hiện vẫn là bản cũ tới khi được duyệt"));
  const go = dong("Bài số 5");
  assert.ok(within(go).getByText("Đã gỡ"));
  assert.ok(within(go).getByText(/Nội dung đã cũ\./));
  assert.ok(within(go).queryByRole("link") === null, "không còn phần tử");
  assert.equal(screen.getByRole("link", { name: /Viết bài/ }).getAttribute("href"), "/tai-lieu/viet");
  cleanup();
});

test("`?trang_thai=` lọc trên máy, không gọi API thêm; bài đã gỡ chỉ ở \"Tất cả\"; giá trị lạ ⇒ Tất cả", async () => {
  const cuoc = stubNet((url) => (url === "/v1/thu-vien/cua-toi" ? json({ success: true, data: DANH_SACH }) : undefined));
  await dungLen("?trang_thai=tu_choi");
  await screen.findByText("Bài bị trả");
  assert.deepEqual(tieuDeCacDong(), ["Bài bị trả"]);
  assert.equal(screen.getByRole("link", { name: /^Cần sửa/ }).getAttribute("aria-current"), "page");
  assert.equal(cuoc.filter((c) => c.includes("/cua-toi")).length, 1);
  cleanup();
  await dungLen("?trang_thai=da_dang");
  await screen.findByText("Bài số 1");
  assert.deepEqual(tieuDeCacDong(), ["Bài số 6", "Bài số 1"]);
  cleanup();
  await dungLen("?trang_thai=go");
  await screen.findByText("Bài số 5");
  assert.equal(screen.getByRole("link", { name: /^Tất cả/ }).getAttribute("aria-current"), "page");
  assert.equal(tieuDeCacDong().length, 6);
  cleanup();
});

test("trống: \"Anh/chị chưa có bài nào.\" kèm nút Viết bài; trống theo tab: \"Chưa có bài ở mục này.\" kèm \"Xem tất cả\"", async () => {
  stubNet((url) => (url === "/v1/thu-vien/cua-toi" ? json({ success: true, data: [] }) : undefined));
  await dungLen();
  assert.ok(await screen.findByText("Anh/chị chưa có bài nào."));
  assert.equal(screen.getAllByRole("link", { name: /Viết bài/ }).every((a) => a.getAttribute("href") === "/tai-lieu/viet"), true);
  cleanup();
  stubNet((url) => (url === "/v1/thu-vien/cua-toi" ? json({ success: true, data: [bai("1")] }) : undefined));
  await dungLen("?trang_thai=tu_choi");
  assert.ok(await screen.findByText("Chưa có bài ở mục này."));
  assert.equal(screen.getByRole("link", { name: "Xem tất cả" }).getAttribute("href"), "/tai-lieu/cua-toi");
  cleanup();
});

test("lỗi tải: thông báo tại chỗ và \"Thử lại\" gọi lại API", async () => {
  let lan = 0;
  const cuoc = stubNet((url) => {
    if (url !== "/v1/thu-vien/cua-toi") return undefined;
    lan += 1;
    return lan === 1 ? json({ success: false, error: { code: "INTERNAL_ERROR", message: "x", details: null, correlation_id: "c" } }, 500) : json({ success: true, data: [bai("2", { tieu_de: "Sau khi thử lại" })] });
  });
  await dungLen();
  assert.ok(await screen.findByText("Chưa tải được danh sách bài"));
  await userEvent.click(screen.getByRole("button", { name: "Thử lại" }));
  assert.ok(await screen.findByText("Sau khi thử lại"));
  assert.equal(cuoc.length, 2);
  cleanup();
});

test("403: dùng lại câu của mục Tài liệu cho người chưa ghi danh", async () => {
  stubNet((url) => (url === "/v1/thu-vien/cua-toi" ? json({ success: false, error: { code: "FORBIDDEN", message: "x", details: null, correlation_id: "c" } }, 403) : undefined));
  await dungLen();
  assert.ok(await screen.findByText("Mục Tài liệu dành cho học viên đã ghi danh."));
  cleanup();
});

test("xoá nháp (nút Ghost trên dòng): đứng ngay trước \"Viết tiếp\"; hộp \"Xoá nháp này?\" có lời đúng, focus ban đầu ở \"Giữ lại\", Enter không xoá; Xoá nháp gọi DELETE và dòng biến mất tại chỗ", async () => {
  const cuoc = stubNet((url, method) => {
    if (url === "/v1/thu-vien/cua-toi") return json({ success: true, data: DANH_SACH });
    if (method === "DELETE" && url === "/v1/thu-vien/bai/2") return json({ success: true, data: { id: "2" } });
    return undefined;
  });
  await dungLen();
  const nutXoa = await screen.findByRole("button", { name: "Xoá nháp “Nháp của tôi”" });
  assert.equal(nutXoa.textContent, "Xoá nháp");
  assert.ok(nutXoa.nextElementSibling === screen.getByRole("link", { name: "Viết tiếp" }), "Xoá nháp đứng ngay trước Viết tiếp");
  assert.match(nutXoa.parentElement?.className ?? "", /sm:col-start-2 sm:row-start-1/, "từ 640px hành động nằm bên phải, cùng hàng khối chữ");
  await userEvent.click(nutXoa);
  const hop = await screen.findByRole("dialog", { name: "Xoá nháp này?" });
  assert.equal(
    within(hop).getByText(/^Nháp “Nháp của tôi” sẽ mất hẳn/).textContent,
    "Nháp “Nháp của tôi” sẽ mất hẳn, không khôi phục được. Bài đã gửi hay đã đăng không bị ảnh hưởng.",
  );
  const giuLai = within(hop).getByRole("button", { name: "Giữ lại" });
  await waitFor(() => assert.ok(document.activeElement === giuLai, "focus đúng chỗ"));
  assert.ok(giuLai.compareDocumentPosition(within(hop).getByRole("button", { name: "Xoá nháp" })) & Node.DOCUMENT_POSITION_FOLLOWING, "Giữ lại bên trái, Xoá nháp bên phải");
  await userEvent.keyboard("{Enter}");
  assert.ok(screen.queryByRole("dialog") === null, "Enter ở \"Giữ lại\" đóng hộp");
  assert.ok(screen.getByText("Nháp của tôi"));
  assert.equal(cuoc.filter((c) => c.startsWith("DELETE")).length, 0, "Enter không xoá nháp");
  await userEvent.click(screen.getByRole("button", { name: "Xoá nháp “Nháp của tôi”" }));
  await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Xoá nháp" }));
  await waitFor(() => assert.ok(screen.queryByText("Nháp của tôi") === null, "không còn phần tử"));
  assert.deepEqual(cuoc.filter((c) => c.startsWith("DELETE")), ["DELETE /v1/thu-vien/bai/2"]);
  assert.ok(screen.queryByRole("dialog") === null, "không còn phần tử");
  cleanup();
});

test("xoá nháp (menu \"⋮\" cho 390): mở cùng hộp; Giữ lại không gọi API", async () => {
  const cuoc = stubNet((url) => (url === "/v1/thu-vien/cua-toi" ? json({ success: true, data: DANH_SACH }) : undefined));
  await dungLen();
  await userEvent.click(await screen.findByRole("button", { name: "Thêm hành động cho bài Nháp của tôi" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Xoá nháp" }));
  const hop = await screen.findByRole("dialog", { name: "Xoá nháp này?" });
  await waitFor(() => assert.ok(document.activeElement === within(hop).getByRole("button", { name: "Giữ lại" }), "focus đúng chỗ"));
  await userEvent.click(within(hop).getByRole("button", { name: "Giữ lại" }));
  assert.ok(screen.queryByRole("dialog") === null, "không còn phần tử");
  assert.equal(cuoc.filter((c) => c.startsWith("DELETE")).length, 0);
  cleanup();
});

test("xoá nháp ở màn hẹp (< 640px, nút Xoá đứng đầu DOM): focus ban đầu vẫn ở \"Giữ lại\" và Enter không xoá nháp", async () => {
  const goc = window.matchMedia;
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  try {
    const cuoc = stubNet((url, method) => {
      if (url === "/v1/thu-vien/cua-toi") return json({ success: true, data: DANH_SACH });
      if (method === "DELETE") return json({ success: true, data: { id: "2" } });
      return undefined;
    });
    await dungLen();
    await userEvent.click(await screen.findByRole("button", { name: "Thêm hành động cho bài Nháp của tôi" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Xoá nháp" }));
    const hop = await screen.findByRole("dialog", { name: "Xoá nháp này?" });
    const nut = within(hop).getAllByRole("button").map((b) => b.textContent?.trim());
    assert.equal(nut[0]?.startsWith("Xoá nháp"), true, "xếp dọc: nút Xoá đứng trước trong DOM");
    await waitFor(() => assert.ok(document.activeElement === within(hop).getByRole("button", { name: "Giữ lại" }), "focus đúng chỗ"));
    await userEvent.keyboard("{Enter}");
    assert.ok(screen.queryByRole("dialog") === null, "không còn phần tử");
    assert.equal(cuoc.filter((c) => c.startsWith("DELETE")).length, 0, "Enter không xoá nháp");
  } finally {
    window.matchMedia = goc;
    cleanup();
  }
});

test("chỉ nháp mới có nút xoá và menu xoá", async () => {
  stubNet((url) => (url === "/v1/thu-vien/cua-toi" ? json({ success: true, data: DANH_SACH }) : undefined));
  await dungLen();
  await screen.findByText("Bài bị trả");
  assert.equal(screen.getAllByRole("button", { name: /^Thêm hành động/ }).length, 1);
  assert.equal(screen.getAllByRole("button", { name: /^Xoá nháp/ }).length, 1);
  cleanup();
});

test("sau khi gửi duyệt: câu \"Đã gửi duyệt.\" hiện một lần rồi không còn trong sessionStorage", async () => {
  window.sessionStorage.setItem(KHOA_THONG_BAO_SAU_GUI, "Đã gửi duyệt.");
  stubNet((url) => (url === "/v1/thu-vien/cua-toi" ? json({ success: true, data: DANH_SACH }) : undefined));
  await dungLen();
  await waitFor(() => assert.ok(screen.getAllByText("Đã gửi duyệt.").length >= 1));
  assert.equal(window.sessionStorage.getItem(KHOA_THONG_BAO_SAU_GUI), null);
  cleanup();
});

test("W4: bài ĐÃ ĐĂNG có số thích và số bình luận lấy từ chính dòng cua-toi, kèm icon heart, message-circle; nháp, chờ duyệt, cần sửa, đã gỡ không có", async () => {
  const cuoc = stubNet((url) => (url === "/v1/thu-vien/cua-toi" ? json({ success: true, data: DANH_SACH }) : undefined));
  await dungLen();
  await screen.findByText("Bài bị trả");
  assert.equal(document.querySelectorAll("svg.lucide-heart").length, 2);
  assert.ok(!cuoc.some((c) => c.includes("/tac-gia/")), "không đọc trang tác giả để lấy số");
  const dong1 = screen.getByRole("heading", { name: "Bài số 1" }).closest("li")!;
  assert.match(dong1.textContent ?? "", /15 lượt thích/);
  assert.match(dong1.textContent ?? "", /3 bình luận/);
  assert.ok(dong1.querySelector("svg.lucide-heart") && dong1.querySelector("svg.lucide-message-circle"));
  assert.match(screen.getByRole("heading", { name: "Bài số 6" }).closest("li")!.textContent ?? "", /1\.200 lượt thích/);
  for (const ten of ["Nháp của tôi", "Bài bị trả", "Bài số 4", "Bài số 5"]) {
    assert.equal(screen.getByRole("heading", { name: ten }).closest("li")!.querySelector("svg.lucide-heart"), null, `${ten} không có số thích`);
  }
  cleanup();
});

test("W4: bài chưa đăng có số lớn hơn 0 trong dữ liệu vẫn KHÔNG hiện hai số", async () => {
  stubNet((url) => (url === "/v1/thu-vien/cua-toi" ? json({ success: true, data: [bai("2", { trang_thai: "nhap", tieu_de: "Nháp có số", so_thich: 9, so_binh_luan: 4 })] }) : undefined));
  await dungLen();
  await screen.findByText("Nháp có số");
  assert.equal(document.querySelectorAll("svg.lucide-heart").length, 0);
  assert.equal(document.querySelectorAll("svg.lucide-message-circle").length, 0);
  cleanup();
});

test("W4: bài đã đăng thứ 101 (cũ nhất) vẫn có số thích và bình luận — không còn trần 5 trang của trang tác giả", async () => {
  const nhieu = Array.from({ length: 100 }, (_, i) => bai(String(i + 10), { trang_thai: "da_dang", dang_luc: "2026-11-27T10:00:00.000Z", sua_luc: `2026-12-09T12:${String(i % 60).padStart(2, "0")}:00.000Z`, so_thich: 1, so_binh_luan: 1 }));
  const cuNhat = bai("1", { trang_thai: "da_dang", tieu_de: "Bài thứ 101", dang_luc: "2026-01-01T10:00:00.000Z", sua_luc: "2026-01-01T10:00:00.000Z", so_thich: 7, so_binh_luan: 2 });
  const cuoc = stubNet((url) => (url === "/v1/thu-vien/cua-toi" ? json({ success: true, data: [...nhieu, cuNhat] }) : undefined));
  await dungLen();
  const dong = (await screen.findByRole("heading", { name: "Bài thứ 101" })).closest("li")!;
  assert.match(dong.textContent ?? "", /7 lượt thích/);
  assert.match(dong.textContent ?? "", /2 bình luận/);
  assert.deepEqual(cuoc.filter((c) => c.includes("/v1/thu-vien/")), ["GET /v1/thu-vien/cua-toi"], "chỉ một lời gọi API");
  cleanup();
});
