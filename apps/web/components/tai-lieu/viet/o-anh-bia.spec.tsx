/**
 * Ô ảnh bìa trong trình soạn (`.ai/DC-thu-vien-anh-bia.md` W1–W5): đặt, đổi, bỏ, tải lỗi, tệp không hợp lệ, huỷ, khoá theo vai, mất mạng,
 * xem trước. Chạy qua `TrinhSoanBai` để canh cả dây nối PATCH `anh_bia_id`.
 */
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderInShell } from "../../../test/kit.js";
import { patchProseMirrorRangeRects } from "../../course/tiptap-test-polyfill.js";
import { TrinhSoanBai } from "./TrinhSoanBai.js";

patchProseMirrorRangeRects();

const URL_BIA = "https://r2.example/bia-42.png";
const URL_BIA_CU = "https://r2.example/bia-9.png";
const CHU_THEM = "Thêm ảnh bìa (16:9, jpg/png/webp, tối đa 5 MB)";
const CHU_LOI_TAI = "Chưa tải được ảnh mới. Kiểm mạng rồi thử lại.";
const CHU_KHOA = "Ảnh bìa của bài đã đăng do người duyệt đổi. Nhờ người duyệt đổi.";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function chiTiet(tuyChon: Record<string, unknown> = {}) {
  return {
    id: "7", slug: "bai-bay", tieu_de: "Đặt tên file để nhân viên tìm được", phu_de: null, nhom: "chia-se", trang_thai: "nhap", co_ban_sua: false,
    ly_do_tu_choi: null, ly_do_go: null, la_bai_doi: false, dang_luc: null, sua_luc: "2026-12-09T10:00:00.000Z", noi_dung_md: "", goi_y_hoi_be_thong: null,
    ban_sua: null, anh: [], anh_bia: null, ...tuyChon,
  };
}

const coAnhCu = { anh_bia: { id: "9", url: URL_BIA_CU } };

interface Cuoc { method: string; url: string; body: Record<string, unknown> | null }

/** `XMLHttpRequest` giả: ghi lại lời gọi PUT, báo 62% rồi trả theo `cheDo`. */
class XhrGia {
  static luot: XhrGia[] = [];
  static cheDo: "xong" | "loi" | "treo" = "xong";
  static phanTram = 62;
  method = "";
  url = "";
  headers: Record<string, string> = {};
  body: unknown = null;
  status = 0;
  daHuy = false;
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  open(method: string, url: string) { this.method = method; this.url = url; }
  setRequestHeader(k: string, v: string) { this.headers[k] = v; }
  send(body: unknown) {
    this.body = body;
    XhrGia.luot.push(this);
    queueMicrotask(() => {
      this.upload.onprogress?.({ lengthComputable: true, loaded: XhrGia.phanTram, total: 100 });
      if (XhrGia.cheDo === "treo" || this.daHuy) return;
      if (XhrGia.cheDo === "loi") { this.onerror?.(); return; }
      this.status = 200;
      this.onload?.();
    });
  }
  abort() { this.daHuy = true; this.onabort?.(); }
}

function stubNet(tra: (c: Cuoc) => Response | undefined, roles: readonly string[] = ["student"]) {
  const cuoc: Cuoc[] = [];
  const ngoai: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const c: Cuoc = { method: init?.method ?? "GET", url, body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null };
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "hv@example.test", ho_ten: "Minh Anh", avatar_url: null, sdt: null, roles, co_quyen_thu_vien: true } });
    if (!url.startsWith("/v1/")) {
      ngoai.push(`${c.method} ${url}`);
      return new Response(null, { status: 200 });
    }
    if (url.startsWith("/v1/thu-vien/")) {
      cuoc.push(c);
      const r = tra(c);
      if (r !== undefined) return r;
    }
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  const ghi = () => cuoc.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.url}`);
  return { cuoc, ghi, ngoai };
}

/** API mặc định của bài 7: GET trả `chiTiet(bai)`, tải ảnh bìa ra ảnh 42, PATCH trả bài mang `anh_bia` theo body. */
function apiBai(bai: Record<string, unknown> = {}) {
  return (c: Cuoc): Response | undefined => {
    if (c.method === "GET" && c.url === "/v1/thu-vien/bai/7/ban-cua-toi") return json({ success: true, data: chiTiet(bai) });
    if (c.method === "POST" && c.url === "/v1/thu-vien/bai/7/anh") {
      return json({ success: true, data: { anh_id: "42.png", upload_url: "https://r2.example/put?sig=1", content_type: "image/png", expires_at: "2026-12-14T12:00:00.000Z", max_size_bytes: 5242880 } });
    }
    if (c.url === "/v1/thu-vien/bai/7/anh/42.png/xong") return json({ success: true, data: { id: "42", url: URL_BIA } });
    if (c.method === "PATCH" && c.url === "/v1/thu-vien/bai/7") {
      const dat = c.body?.anh_bia_id;
      return json({ success: true, data: chiTiet({ ...bai, anh_bia: typeof dat === "string" ? { id: dat, url: URL_BIA } : null }) });
    }
    return undefined;
  };
}

const oBia = () => document.querySelector<HTMLInputElement>("input[data-anh-bia]");
const tepPng = () => new File([new Uint8Array([137, 80, 78, 71])], "bia.png", { type: "image/png" });
const nghi = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

async function batDau(idBanDau: string | null = "7") {
  const router = renderInShell(<TrinhSoanBai idBanDau={idBanDau} treTuLuuMs={30} />, "/tai-lieu/viet", "");
  await screen.findByRole("textbox", { name: "Nội dung bài viết" });
  return router;
}

const nutTheoTen = (ten: string | RegExp) => screen.queryByRole("button", { name: ten });
const vungTrangThaiBia = () => document.querySelector<HTMLElement>('section[aria-label="Ảnh bìa"] [role="status"]');
const anhBiaTrongO = () => document.querySelector<HTMLImageElement>('section[aria-label="Ảnh bìa"] img');

const xmlGoc = globalThis.XMLHttpRequest;
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/tai-lieu/viet");
  XhrGia.luot = [];
  XhrGia.cheDo = "xong";
  XhrGia.phanTram = 62;
  globalThis.XMLHttpRequest = XhrGia as unknown as typeof XMLHttpRequest;
});
afterEach(() => {
  cleanup();
  globalThis.XMLHttpRequest = xmlGoc;
});

test("chọn PNG hợp lệ: xin URL, PUT, xác nhận, rồi PATCH đúng { anh_bia_id }; hiện ảnh cùng nút Đổi ảnh và Bỏ ảnh bìa", async () => {
  const net = stubNet(apiBai());
  await batDau();
  assert.ok(nutTheoTen(CHU_THEM), "chưa có ảnh: ô thêm ảnh bìa");
  await userEvent.upload(oBia()!, tepPng());
  await waitFor(() => assert.ok(nutTheoTen("Đổi ảnh")));
  assert.deepEqual(net.ghi(), ["POST /v1/thu-vien/bai/7/anh", "POST /v1/thu-vien/bai/7/anh/42.png/xong", "PATCH /v1/thu-vien/bai/7"]);
  assert.deepEqual(net.cuoc.find((c) => c.method === "POST" && c.url === "/v1/thu-vien/bai/7/anh")?.body, { mime: "image/png", size_bytes: 4 });
  assert.equal(XhrGia.luot.length, 1);
  assert.deepEqual([XhrGia.luot[0]!.method, XhrGia.luot[0]!.url, XhrGia.luot[0]!.headers["Content-Type"]], ["PUT", "https://r2.example/put?sig=1", "image/png"]);
  assert.deepEqual(net.cuoc.find((c) => c.method === "PATCH")?.body, { anh_bia_id: "42" });
  assert.equal(anhBiaTrongO()?.getAttribute("src"), URL_BIA);
  assert.ok(nutTheoTen("Bỏ ảnh bìa"));
});

test("đang tải: hiện phần trăm và nút Huỷ; Huỷ dừng PUT, không PATCH, ô về trạng thái trước", async () => {
  XhrGia.cheDo = "treo";
  const net = stubNet(apiBai());
  await batDau();
  await userEvent.upload(oBia()!, tepPng());
  await waitFor(() => assert.equal(screen.getByRole("progressbar").getAttribute("aria-valuenow"), "62"));
  assert.match(document.body.textContent ?? "", /Đang tải ảnh bìa… 62%/);
  await userEvent.click(screen.getByRole("button", { name: "Huỷ" }));
  await waitFor(() => assert.ok(nutTheoTen(CHU_THEM)));
  assert.equal(XhrGia.luot[0]!.daHuy, true);
  assert.equal(net.ghi().filter((g) => g.startsWith("PATCH")).length, 0);
  assert.ok(!net.ghi().some((g) => g.endsWith("/xong")), "huỷ thì không xác nhận ảnh");
});

test("Bỏ ảnh bìa: PATCH { anh_bia_id: null }, về trạng thái chưa có ảnh, không có hộp xác nhận", async () => {
  const net = stubNet(apiBai(coAnhCu));
  await batDau();
  assert.equal(anhBiaTrongO()?.getAttribute("src"), URL_BIA_CU);
  await userEvent.click(screen.getByRole("button", { name: "Bỏ ảnh bìa" }));
  await waitFor(() => assert.ok(nutTheoTen(CHU_THEM)));
  assert.deepEqual(net.cuoc.filter((c) => c.method === "PATCH").map((c) => c.body), [{ anh_bia_id: null }]);
  assert.ok(document.querySelector('[role="dialog"], [role="alertdialog"], dialog') === null, "bỏ ảnh bìa không hỏi xác nhận");
  assert.ok(anhBiaTrongO() === null, "bỏ xong thì không còn ảnh");
});

test("tệp GIF hoặc quá 5 MB: câu lỗi đúng frame, không có request mạng nào", async () => {
  const net = stubNet(apiBai());
  await batDau();
  const truoc = net.cuoc.length;
  fireEvent.change(oBia()!, { target: { files: [new File(["x"], "a.gif", { type: "image/gif" })] } });
  assert.equal((await screen.findByRole("alert")).textContent, "Ảnh bìa chỉ nhận JPG, PNG, WEBP.");
  const lon = new File(["x"], "lon.png", { type: "image/png" });
  Object.defineProperty(lon, "size", { value: 5 * 1024 * 1024 + 1 });
  fireEvent.change(oBia()!, { target: { files: [lon] } });
  await waitFor(() => assert.equal(screen.getByRole("alert").textContent, "Ảnh lớn hơn 5 MB. Chọn ảnh nhỏ hơn."));
  assert.equal(net.cuoc.length, truoc, "không gọi API");
  assert.equal(net.ngoai.length, 0);
  assert.equal(XhrGia.luot.length, 0);
  assert.ok(nutTheoTen(CHU_THEM), "ô vẫn chọn lại được");
});

test("tải lỗi khi đã có ảnh: ảnh cũ vẫn hiện, có Thử lại gửi lại đúng tệp đó; Bỏ qua về trạng thái trước", async () => {
  XhrGia.cheDo = "loi";
  const net = stubNet(apiBai(coAnhCu));
  await batDau();
  const tep = tepPng();
  await userEvent.upload(oBia()!, tep);
  await waitFor(() => assert.equal(screen.getByRole("alert").textContent, CHU_LOI_TAI));
  assert.equal(anhBiaTrongO()?.getAttribute("src"), URL_BIA_CU, "giữ ảnh cũ");
  assert.ok(nutTheoTen("Đổi ảnh") === null, "trạng thái lỗi chỉ có Thử lại và Bỏ qua");
  assert.equal(net.ghi().filter((g) => g.startsWith("PATCH")).length, 0);

  XhrGia.cheDo = "xong";
  await userEvent.click(screen.getByRole("button", { name: "Thử lại" }));
  await waitFor(() => assert.equal(anhBiaTrongO()?.getAttribute("src"), URL_BIA));
  assert.equal(XhrGia.luot.length, 2);
  assert.equal(XhrGia.luot[1]!.body, tep, "gửi lại đúng tệp vừa chọn");
  assert.deepEqual(net.cuoc.filter((c) => c.method === "PATCH").map((c) => c.body), [{ anh_bia_id: "42" }]);

  XhrGia.cheDo = "loi";
  await userEvent.upload(oBia()!, tepPng());
  await waitFor(() => assert.ok(nutTheoTen("Bỏ qua")));
  await userEvent.click(screen.getByRole("button", { name: "Bỏ qua" }));
  assert.ok(nutTheoTen("Đổi ảnh"));
  assert.ok(screen.queryByText(CHU_LOI_TAI) === null, "Bỏ qua xoá câu lỗi");
});

test("học viên mở bài đã đăng: ô khoá, không có nút hay ô chọn tệp, có câu giải thích", async () => {
  stubNet(apiBai({ trang_thai: "da_dang", dang_luc: "2026-11-27T10:00:00.000Z", ...coAnhCu }), ["student"]);
  await batDau();
  assert.ok(screen.getByText(CHU_KHOA));
  assert.ok(oBia() === null, "khoá: không có ô chọn tệp");
  assert.ok(nutTheoTen("Đổi ảnh") === null, "khoá: không có Đổi ảnh");
  assert.ok(nutTheoTen("Bỏ ảnh bìa") === null, "khoá: không có Bỏ ảnh bìa");
  assert.ok(nutTheoTen(CHU_THEM) === null, "khoá: không có ô thêm ảnh bìa");
  assert.equal(anhBiaTrongO()?.getAttribute("src"), URL_BIA_CU, "vẫn thấy ảnh đang đặt");
});

test("quản trị mở bài đã đăng: vẫn đổi được ảnh bìa, PATCH đúng { anh_bia_id }", async () => {
  const net = stubNet(apiBai({ trang_thai: "da_dang", dang_luc: "2026-11-27T10:00:00.000Z", ...coAnhCu }), ["academic_admin"]);
  await batDau();
  assert.ok(screen.queryByText(CHU_KHOA) === null, "quản trị không thấy câu khoá");
  assert.ok(nutTheoTen("Đổi ảnh"));
  await userEvent.upload(oBia()!, tepPng());
  await waitFor(() => assert.equal(anhBiaTrongO()?.getAttribute("src"), URL_BIA));
  assert.deepEqual(net.cuoc.filter((c) => c.method === "PATCH").map((c) => c.body), [{ anh_bia_id: "42" }]);
});

test("mất mạng: nút trong ô tắt, ảnh đang có vẫn hiện; có mạng lại thì bật", async () => {
  stubNet(apiBai(coAnhCu));
  await batDau();
  await act(async () => { window.dispatchEvent(new window.Event("offline")); });
  assert.equal((nutTheoTen("Đổi ảnh") as HTMLButtonElement).disabled, true);
  assert.equal((nutTheoTen("Bỏ ảnh bìa") as HTMLButtonElement).disabled, true);
  assert.equal(anhBiaTrongO()?.getAttribute("src"), URL_BIA_CU);
  await act(async () => { window.dispatchEvent(new window.Event("online")); });
  assert.equal((nutTheoTen("Đổi ảnh") as HTMLButtonElement).disabled, false);
});

test("mất mạng khi chưa có ảnh: ô thêm ảnh bìa tắt", async () => {
  stubNet(apiBai());
  await batDau();
  await act(async () => { window.dispatchEvent(new window.Event("offline")); });
  assert.equal((nutTheoTen(CHU_THEM) as HTMLButtonElement).disabled, true);
});

test("bài mới chưa có id: lưu nháp trước rồi mới tải ảnh bìa; tên bài chưa đủ dài thì báo, không gọi API", async () => {
  const net = stubNet((c) => {
    if (c.method === "POST" && c.url === "/v1/thu-vien/bai") return json({ success: true, data: chiTiet({ tieu_de: "Đặt tên file" }) });
    return apiBai()(c);
  });
  await batDau(null);
  fireEvent.change(oBia()!, { target: { files: [tepPng()] } });
  await waitFor(() => assert.equal(screen.getByRole("alert").textContent, "Cần tên bài từ 5 ký tự để tải ảnh lên."));
  assert.equal(net.ghi().length, 0);

  await userEvent.type(screen.getByLabelText("Tên bài"), "Đặt tên file");
  await userEvent.upload(oBia()!, tepPng());
  await waitFor(() => assert.ok(nutTheoTen("Đổi ảnh")));
  const ghi = net.ghi();
  assert.equal(ghi[0], "POST /v1/thu-vien/bai");
  assert.ok(ghi.indexOf("POST /v1/thu-vien/bai") < ghi.indexOf("POST /v1/thu-vien/bai/7/anh"));
  assert.deepEqual(net.cuoc.find((c) => c.method === "PATCH" && c.body?.anh_bia_id !== undefined)?.body, { anh_bia_id: "42" });
});

test("xem trước hiện ảnh bìa trên đầu bài; bài chưa có ảnh bìa thì không có ảnh", async () => {
  stubNet(apiBai(coAnhCu));
  await batDau();
  await userEvent.click(screen.getByRole("button", { name: "Xem trước" }));
  assert.equal(document.querySelector('[data-slot="xem-truoc"] img')?.getAttribute("src"), URL_BIA_CU);
  cleanup();

  stubNet(apiBai());
  await batDau();
  await userEvent.click(screen.getByRole("button", { name: "Xem trước" }));
  assert.ok(document.querySelector('[data-slot="xem-truoc"] img') === null, "chưa có ảnh bìa thì xem trước không có ảnh");
});

test("Enter trên ô thêm ảnh bìa mở chọn tệp bằng bàn phím", async () => {
  stubNet(apiBai());
  await batDau();
  let moChon = 0;
  oBia()!.addEventListener("click", () => { moChon += 1; });
  const nut = screen.getByRole("button", { name: CHU_THEM });
  nut.focus();
  await userEvent.keyboard("{Enter}");
  assert.equal(moChon, 1);
  assert.equal(oBia()!.getAttribute("aria-label"), "Chọn ảnh bìa");
  await nghi(0);
});

test("đã tải xong 100% mà đang xác nhận: nút Huỷ vẫn còn; Huỷ lúc đó thì không PATCH, ô về trạng thái trước", async () => {
  XhrGia.phanTram = 100;
  const net = stubNet(apiBai());
  const fetchGoc = globalThis.fetch;
  let thaXong: () => void = () => {};
  const choXong = new Promise<void>((r) => { thaXong = r; });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/xong")) await choXong;
    return fetchGoc(input, init);
  }) as typeof fetch;
  await batDau();
  await userEvent.upload(oBia()!, tepPng());
  await waitFor(() => assert.equal(screen.getByRole("progressbar").getAttribute("aria-valuenow"), "100"));
  assert.match(vungTrangThaiBia()?.textContent ?? "", /đã tải 100%/);
  await userEvent.click(screen.getByRole("button", { name: "Huỷ" }));
  thaXong();
  await waitFor(() => assert.ok(nutTheoTen(CHU_THEM)));
  await nghi(60);
  assert.equal(net.ghi().filter((g) => g.startsWith("PATCH")).length, 0, "huỷ trước PATCH thì không đặt ảnh bìa");
  assert.ok(anhBiaTrongO() === null, "không hiện ảnh vừa huỷ");
});

test("vùng trạng thái đọc tiến độ theo bậc 25% cho trình đọc màn hình", async () => {
  XhrGia.cheDo = "treo";
  stubNet(apiBai());
  await batDau();
  await userEvent.upload(oBia()!, tepPng());
  await waitFor(() => assert.match(vungTrangThaiBia()?.textContent ?? "", /đã tải 50%/));
});
