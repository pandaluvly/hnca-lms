/**
 * Trình soạn bài viết (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H5–H8): tự lưu một hàng đợi, nháp trên máy khi mất mạng, chặn và nhắc khi gửi,
 * chữ nút theo vai, bản sửa của bài đã đăng, lỗi nội dung của API.
 */
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { datKhungNhin, renderInShell } from "../../../test/kit.js";
import { patchProseMirrorRangeRects } from "../../course/tiptap-test-polyfill.js";
import { KHOA_THONG_BAO_SAU_GUI, TrinhSoanBai } from "./TrinhSoanBai.js";

patchProseMirrorRangeRects();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
const loi = (status: number, code: string, details: unknown = null, message = "…") => json({ success: false, error: { code, message, details, correlation_id: "c" } }, status);

function chiTiet(tuyChon: Record<string, unknown> = {}) {
  return {
    id: "7", slug: "bai-bay", tieu_de: "Đặt tên file để nhân viên tìm được", phu_de: null, nhom: "chia-se", trang_thai: "nhap", co_ban_sua: false,
    ly_do_tu_choi: null, ly_do_go: null, la_bai_doi: false, dang_luc: null, sua_luc: "2026-12-09T10:00:00.000Z", noi_dung_md: "", goi_y_hoi_be_thong: null,
    ban_sua: null, anh: [], anh_bia: null, ...tuyChon,
  };
}

interface Cuoc { method: string; url: string; body: Record<string, unknown> | null }
type Tra = (cuoc: Cuoc) => Response | Promise<Response> | undefined;

function stubNet(tra: Tra, roles: readonly string[] = ["student"]) {
  const cuoc: Cuoc[] = [];
  const ngoai: (Cuoc & { contentType: string | null })[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const c: Cuoc = { method: init?.method ?? "GET", url, body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null };
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "hv@example.test", ho_ten: "Minh Anh", avatar_url: null, sdt: null, roles, co_quyen_thu_vien: true } });
    if (!url.startsWith("/v1/")) {
      ngoai.push({ ...c, contentType: new Headers(init?.headers).get("Content-Type") });
      return new Response(null, { status: 200 });
    }
    if (url.startsWith("/v1/thu-vien/")) {
      cuoc.push(c);
      const r = tra(c);
      if (r !== undefined) return r;
    }
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  const ghi = () => cuoc.filter((c) => c.method !== "GET");
  return { cuoc, ghi, ngoai };
}

const oThan = () => screen.findByRole("textbox", { name: "Nội dung bài viết" });
const batDau = async (idBanDau: string | null = null) => {
  const router = renderInShell(<TrinhSoanBai idBanDau={idBanDau} treTuLuuMs={30} />, "/tai-lieu/viet", "");
  await oThan();
  return router;
};
const nghi = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/tai-lieu/viet");
});
afterEach(() => cleanup());

test("tự lưu: POST đúng một lần khi tên đủ 5 ký tự, lần gõ tiếp xếp hàng thành PATCH chỉ trường đã đổi, không bao giờ song song", async () => {
  let xongPost!: () => void;
  const post = new Promise<void>((r) => { xongPost = r; });
  const { ghi } = stubNet((c) => {
    if (c.method === "POST" && c.url === "/v1/thu-vien/bai") return post.then(() => json({ success: true, data: chiTiet({ tieu_de: "Đặt tên file" }) }));
    if (c.method === "PATCH") return json({ success: true, data: chiTiet() });
    return undefined;
  });
  await batDau();
  await userEvent.type(screen.getByLabelText("Tên bài"), "Đặt tên file");
  await waitFor(() => assert.equal(ghi().length, 1));
  assert.equal(ghi()[0]!.method, "POST");
  assert.equal(ghi()[0]!.body?.tieu_de, "Đặt tên file");
  assert.equal(ghi()[0]!.body?.nhom, "chia-se", "học viên mặc định nhóm Chia sẻ từ học viên");
  await userEvent.type(await oThan(), "Chữ thân bài");
  await nghi(120);
  assert.equal(ghi().length, 1, "POST chưa xong thì chưa có lời gọi ghi thứ hai");
  assert.ok(screen.getByText("Đang lưu…"));
  await act(async () => { xongPost(); });
  await waitFor(() => assert.equal(ghi().length, 2));
  assert.deepEqual([ghi()[1]!.method, ghi()[1]!.url], ["PATCH", "/v1/thu-vien/bai/7"]);
  assert.deepEqual(Object.keys(ghi()[1]!.body ?? {}), ["noi_dung_md"], "chỉ gửi trường đã đổi");
  assert.equal(ghi()[1]!.body?.noi_dung_md, "Chữ thân bài");
  await waitFor(() => assert.match(document.body.textContent ?? "", /Đã lưu lúc \d{2}:\d{2}/));
  assert.equal(window.location.pathname, "/tai-lieu/viet/7");
  await nghi(120);
  assert.equal(ghi().filter((c) => c.method === "POST").length, 1, "không tạo bài lần hai");
});

test("tên bài dưới 5 ký tự: chưa gọi API, hiện câu nhắc", async () => {
  const { ghi } = stubNet(() => undefined);
  await batDau();
  await userEvent.type(screen.getByLabelText("Tên bài"), "Bốn");
  await userEvent.type(await oThan(), "Chữ");
  await nghi(120);
  assert.equal(ghi().length, 0);
  assert.ok(screen.getByText("Cần tên bài từ 5 ký tự để lưu"));
});

test("mất mạng: giữ bản nháp trên máy, banner cảnh báo, nút gửi tắt, không gọi API; có mạng lại thì tự lưu và xoá bản trong máy", async () => {
  const net = stubNet((c) => {
    if (c.method === "GET") return json({ success: true, data: chiTiet({ noi_dung_md: "Bản cũ" }) });
    if (c.method === "PATCH") return json({ success: true, data: chiTiet() });
    return undefined;
  });
  await batDau("7");
  await act(async () => { window.dispatchEvent(new window.Event("offline")); });
  await userEvent.type(await oThan(), " thêm chữ khi mất mạng");
  await nghi(150);
  assert.equal(net.ghi().length, 0, "mất mạng không gọi API ghi");
  assert.ok(screen.getByText(/Mất mạng/));
  assert.ok(screen.getByText(/Tạm thời chưa gửi duyệt được/));
  assert.ok(screen.getByText("Chưa lưu · chờ có mạng"));
  assert.equal((screen.getByRole("button", { name: "Gửi duyệt" }) as HTMLButtonElement).disabled, true);
  const nhap = JSON.parse(window.localStorage.getItem("hnca.baiviet.nhap.7") ?? "null") as { noi_dung_md: string; tieu_de: string } | null;
  assert.ok(nhap !== null, "có bản nháp trên máy");
  assert.match(nhap.noi_dung_md, /thêm chữ khi mất mạng/);
  await act(async () => { window.dispatchEvent(new window.Event("online")); });
  await waitFor(() => assert.equal(net.ghi().length, 1));
  assert.match(String(net.ghi()[0]!.body?.noi_dung_md), /thêm chữ khi mất mạng/);
  await waitFor(() => assert.equal(window.localStorage.getItem("hnca.baiviet.nhap.7"), null));
});

test("mở trang mà bản trên máy mới hơn `sua_luc` của server: dùng bản trên máy và lưu lên; cũ hơn thì bỏ", async () => {
  window.localStorage.setItem("hnca.baiviet.nhap.7", JSON.stringify({ tieu_de: "Đặt tên file để nhân viên tìm được", phu_de: "", noi_dung_md: "Bản trên máy", nhom: "chia-se", goi_y_hoi_be_thong: "", luc: Date.parse("2026-12-09T11:00:00.000Z") }));
  const net = stubNet((c) => {
    if (c.method === "GET") return json({ success: true, data: chiTiet({ noi_dung_md: "Bản server" }) });
    if (c.method === "PATCH") return json({ success: true, data: chiTiet() });
    return undefined;
  });
  await batDau("7");
  assert.match((await oThan()).textContent ?? "", /Bản trên máy/);
  await waitFor(() => assert.equal(net.ghi().length, 1));
  assert.equal(net.ghi()[0]!.body?.noi_dung_md, "Bản trên máy");
  cleanup();
  window.localStorage.setItem("hnca.baiviet.nhap.7", JSON.stringify({ tieu_de: "Cũ", phu_de: "", noi_dung_md: "Bản cũ trên máy", nhom: null, goi_y_hoi_be_thong: "", luc: Date.parse("2026-12-01T00:00:00.000Z") }));
  stubNet((c) => (c.method === "GET" ? json({ success: true, data: chiTiet({ noi_dung_md: "Bản server" }) }) : undefined));
  await batDau("7");
  assert.match((await oThan()).textContent ?? "", /Bản server/);
  assert.equal(window.localStorage.getItem("hnca.baiviet.nhap.7"), null);
});

test("học viên thấy \"Gửi duyệt\", giảng viên thấy \"Đăng\"; staff đăng xong sang trang đọc bài", async () => {
  stubNet((c) => (c.method === "GET" ? json({ success: true, data: chiTiet() }) : undefined));
  await batDau("7");
  assert.ok(await screen.findByRole("button", { name: "Gửi duyệt" }));
  assert.ok(screen.queryByRole("button", { name: "Đăng" }) === null, "không còn phần tử");
  assert.ok(screen.getByText("Giảng viên hoặc quản trị duyệt rồi bài mới hiện trong Tài liệu. Anh/chị nhận thông báo khi bài được duyệt hoặc cần sửa."), "học viên, bài mới: câu của frame 457:3466");
  assert.ok(screen.queryByText("Bài đăng ngay khi bấm Đăng.") === null);
  cleanup();
  const net = stubNet((c) => {
    if (c.method === "GET") return json({ success: true, data: chiTiet({ noi_dung_md: "Nội dung ngắn" }) });
    if (c.url.endsWith("/gui")) return json({ success: true, data: chiTiet({ trang_thai: "da_dang", slug: "dat-ten-file" }) });
    return undefined;
  }, ["trainer"]);
  const router = await batDau("7");
  assert.ok(screen.queryByRole("button", { name: "Gửi duyệt" }) === null, "không còn phần tử");
  assert.ok(screen.getByText("Bài đăng ngay khi bấm Đăng."));
  await userEvent.click(await screen.findByRole("button", { name: "Đăng" }));
  await waitFor(() => assert.deepEqual(router.pushed, ["/tai-lieu/dat-ten-file"]));
  assert.equal(net.ghi().filter((c) => c.url.endsWith("/gui")).length, 1);
});

test("thẻ \"Sau khi gửi\": học viên sửa bài ĐÃ ĐĂNG giữ câu bản sửa, không dùng câu của bài mới", async () => {
  stubNet((c) => (c.method === "GET" ? json({ success: true, data: chiTiet({ trang_thai: "da_dang", dang_luc: "2026-12-01T10:00:00.000Z" }) }) : undefined));
  await batDau("7");
  assert.ok(await screen.findByText("Bản sửa vào hàng chờ duyệt. Bản đang hiện vẫn là bản cũ tới khi được duyệt."));
  assert.ok(screen.queryByText(/Anh\/chị nhận thông báo khi bài được duyệt/) === null);
});

test("học viên gửi thành công: về Bài của tôi, câu \"Đã gửi duyệt.\" chờ ở sessionStorage", async () => {
  stubNet((c) => {
    if (c.method === "GET") return json({ success: true, data: chiTiet({ noi_dung_md: "Nội dung ngắn" }) });
    if (c.url.endsWith("/gui")) return json({ success: true, data: chiTiet({ trang_thai: "cho_duyet" }) });
    return undefined;
  });
  const router = await batDau("7");
  await userEvent.click(await screen.findByRole("button", { name: "Gửi duyệt" }));
  await waitFor(() => assert.deepEqual(router.pushed, ["/tai-lieu/cua-toi"]));
  assert.equal(window.sessionStorage.getItem(KHOA_THONG_BAO_SAU_GUI), "Đã gửi duyệt.");
});

test("chặn gửi: ảnh chưa có chú thích ⇒ không gọi /gui, focus về ô chú thích; thiếu nhóm ⇒ lỗi dưới ô nhóm và focus vào ô nhóm", async () => {
  const net = stubNet((c) => {
    if (c.method === "GET") return json({ success: true, data: chiTiet({ noi_dung_md: "Chữ\n\n![](anh:5)", anh: [{ id: "5", url: "https://r2.example/5.png" }] }) });
    return undefined;
  });
  await batDau("7");
  await screen.findByLabelText("Chú thích ảnh (bắt buộc)");
  assert.ok(screen.getAllByText("Ảnh chưa có chú thích").length >= 1, "khối cảnh báo dưới ảnh");
  await userEvent.click(screen.getByRole("button", { name: "Gửi duyệt" }));
  await nghi(60);
  assert.equal(net.ghi().filter((c) => c.url.endsWith("/gui")).length, 0);
  assert.equal(document.activeElement, screen.getByLabelText("Chú thích ảnh (bắt buộc)"));
  assert.ok(screen.getByText("Còn ảnh chưa có chú thích"));
  cleanup();

  const net2 = stubNet((c) => (c.method === "GET" ? json({ success: true, data: chiTiet({ nhom: null, noi_dung_md: "Chữ" }) }) : undefined));
  await batDau("7");
  await userEvent.click(await screen.findByRole("button", { name: "Gửi duyệt" }));
  await nghi(60);
  assert.equal(net2.ghi().filter((c) => c.url.endsWith("/gui")).length, 0);
  assert.ok(screen.getByText("Chọn nhóm cho bài trước khi gửi."));
  assert.equal(document.activeElement?.id, "viet-nhom");
});

test("chỉ có điều nhắc (bài từ 300 chữ chưa có mục H2): hiện hộp \"Gửi khi còn 1 điều cần xem?\"; Sửa tiếp không gửi, Vẫn gửi mới gửi", async () => {
  const dai = Array.from({ length: 310 }, (_, i) => `chữ${i}`).join(" ");
  const net = stubNet((c) => {
    if (c.method === "GET") return json({ success: true, data: chiTiet({ noi_dung_md: dai }) });
    if (c.url.endsWith("/gui")) return json({ success: true, data: chiTiet({ trang_thai: "cho_duyet" }) });
    return undefined;
  });
  const router = await batDau("7");
  await userEvent.click(await screen.findByRole("button", { name: "Gửi duyệt" }));
  const hop = await screen.findByRole("dialog", { name: "Gửi khi còn 1 điều cần xem?" });
  assert.match(hop.textContent ?? "", /ít nhất 2 mục H2/);
  await userEvent.click(within(hop).getByRole("button", { name: "Sửa tiếp" }));
  await nghi(40);
  assert.equal(net.ghi().filter((c) => c.url.endsWith("/gui")).length, 0);
  await userEvent.click(screen.getByRole("button", { name: "Gửi duyệt" }));
  await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Vẫn gửi" }));
  await waitFor(() => assert.deepEqual(router.pushed, ["/tai-lieu/cua-toi"]));
  assert.equal(net.ghi().filter((c) => c.url.endsWith("/gui")).length, 1);
});

test("học viên sửa bài đã đăng: PATCH không có `nhom` và `goi_y_hoi_be_thong`, hai ô khoá kèm \"Nhờ người duyệt đổi.\"", async () => {
  const net = stubNet((c) => {
    if (c.method === "GET") return json({ success: true, data: chiTiet({ trang_thai: "da_dang", dang_luc: "2026-11-27T10:00:00.000Z", noi_dung_md: "Bản đang hiện", goi_y_hoi_be_thong: "Câu gợi ý" }) });
    if (c.method === "PATCH") return json({ success: true, data: chiTiet({ trang_thai: "da_dang", co_ban_sua: true }) });
    return undefined;
  });
  await batDau("7");
  assert.ok((await screen.findAllByText("Nhờ người duyệt đổi.")).length >= 2);
  assert.equal((screen.getByLabelText("Câu gợi ý (không bắt buộc)") as HTMLTextAreaElement).disabled, true);
  await userEvent.type(await oThan(), " sửa thêm");
  await userEvent.type(screen.getByLabelText("Tên bài"), " nữa");
  await waitFor(() => assert.ok(net.ghi().length >= 1));
  await nghi(100);
  for (const c of net.ghi()) {
    assert.equal(c.method, "PATCH");
    assert.ok(!("nhom" in (c.body ?? {})) && !("goi_y_hoi_be_thong" in (c.body ?? {})), `PATCH không được mang nhóm hay câu gợi ý: ${JSON.stringify(c.body)}`);
  }
  assert.equal(screen.queryByRole("button", { name: "Gửi duyệt" }), null, "bài đã đăng lưu là vào hàng chờ, không có nút gửi");
  assert.ok(screen.getByRole("button", { name: "Xong" }));
});

test("VALIDATION_FAILED kèm details.loi: alert liệt kê dòng và loại lỗi, chữ anh/chị đã gõ vẫn còn, không chuyển trang", async () => {
  stubNet((c) => {
    if (c.method === "GET") return json({ success: true, data: chiTiet({ noi_dung_md: "Chữ của tôi" }) });
    if (c.url.endsWith("/gui")) return loi(400, "VALIDATION_FAILED", { loi: [{ dong: 3, loai: "html_tho" }, { dong: 9, loai: "lien_ket_nguy_hiem" }] });
    return undefined;
  });
  const router = await batDau("7");
  await userEvent.click(await screen.findByRole("button", { name: "Gửi duyệt" }));
  const canh = await screen.findByText("Nội dung bài có chỗ không hợp lệ.");
  assert.match(canh.closest("[role='alert']")?.textContent ?? "", /Dòng 3 có HTML thô\./);
  assert.match(canh.closest("[role='alert']")?.textContent ?? "", /Dòng 9 có link không an toàn/);
  assert.equal(router.pushed.length, 0);
  assert.match((await oThan()).textContent ?? "", /Chữ của tôi/);
  assert.equal((screen.getByLabelText("Tên bài") as HTMLInputElement).value, "Đặt tên file để nhân viên tìm được");
});

test("THU_VIEN_QUA_SO_LAN_GUI ⇒ alert; lỗi 5xx ⇒ toast lỗi không tự tắt có \"Thử lại\" và \"Đóng\"", async () => {
  let lan = 0;
  stubNet((c) => {
    if (c.method === "GET") return json({ success: true, data: chiTiet({ noi_dung_md: "Chữ" }) });
    if (c.url.endsWith("/gui")) {
      lan += 1;
      return lan === 1 ? loi(429, "THU_VIEN_QUA_SO_LAN_GUI", null, "Anh/chị đã gửi 5 bài hôm nay, ngày mai gửi tiếp nhé.") : loi(500, "INTERNAL_ERROR");
    }
    return undefined;
  });
  await batDau("7");
  await userEvent.click(await screen.findByRole("button", { name: "Gửi duyệt" }));
  assert.ok(await screen.findByText("Anh/chị đã gửi 5 bài hôm nay, ngày mai gửi tiếp nhé."), "thông điệp do API trả");
  await userEvent.click(screen.getByRole("button", { name: "Gửi duyệt" }));
  const toast = await screen.findByText("Chưa gửi được. Kết nối bị gián đoạn.");
  const hop = toast.closest("[role='alert']") as HTMLElement;
  assert.ok(within(hop).getByRole("button", { name: "Thử lại" }));
  await userEvent.click(within(hop).getByRole("button", { name: "Đóng" }));
  assert.ok(screen.queryByText("Chưa gửi được. Kết nối bị gián đoạn.") === null, "không còn phần tử");
});

test("THU_VIEN_QUA_SO_LAN_GUI mà API không kèm thông điệp ⇒ dùng câu dự phòng của web", async () => {
  stubNet((c) => {
    if (c.method === "GET") return json({ success: true, data: chiTiet({ noi_dung_md: "Chữ" }) });
    if (c.url.endsWith("/gui")) return loi(429, "THU_VIEN_QUA_SO_LAN_GUI", null, "");
    return undefined;
  });
  await batDau("7");
  await userEvent.click(await screen.findByRole("button", { name: "Gửi duyệt" }));
  assert.ok(await screen.findByText("Hôm nay anh/chị đã gửi đủ số lần. Mai gửi tiếp nhé."));
});

test("Quy chuẩn viết bài: nút có icon tài liệu đứng trước \"Xem trước\", mở ngăn; Esc đóng và focus về nút; bài chờ duyệt không có nút", async () => {
  stubNet((c) => (c.method === "GET" ? json({ success: true, data: chiTiet() }) : undefined));
  await batDau("7");
  const nut = screen.getByRole("button", { name: "Quy chuẩn viết bài" });
  assert.ok(nut.querySelector("svg.lucide-file-text"), "icon tài liệu");
  assert.ok(nut.compareDocumentPosition(screen.getByRole("button", { name: "Xem trước" })) & Node.DOCUMENT_POSITION_FOLLOWING, "đứng trước Xem trước");
  await userEvent.click(nut);
  const ngan = await screen.findByRole("dialog", { name: "Quy chuẩn viết bài" });
  assert.ok(within(ngan).getByRole("button", { name: "Đóng" }));
  await userEvent.keyboard("{Escape}");
  await waitFor(() => assert.ok(screen.queryByRole("dialog", { name: "Quy chuẩn viết bài" }) === null, "không còn phần tử"));
  assert.ok(document.activeElement === nut, "focus/phần tử đúng chỗ");
  cleanup();
  stubNet((c) => (c.method === "GET" ? json({ success: true, data: chiTiet({ trang_thai: "cho_duyet" }) }) : undefined));
  renderInShell(<TrinhSoanBai idBanDau="7" treTuLuuMs={30} />, "/tai-lieu/viet/7", "");
  await screen.findByText("Bài đang chờ duyệt");
  assert.ok(screen.queryByRole("button", { name: "Quy chuẩn viết bài" }) === null, "không còn phần tử");
});

test("bài chờ duyệt: chỉ xem trước, không có ô soạn và không có nút gửi; bài của đội: câu giải thích", async () => {
  stubNet((c) => (c.method === "GET" ? json({ success: true, data: chiTiet({ trang_thai: "cho_duyet", noi_dung_md: "## Mục đầu tiên\n\nNội dung" }) }) : undefined));
  renderInShell(<TrinhSoanBai idBanDau="7" treTuLuuMs={30} />, "/tai-lieu/viet/7", "");
  assert.ok(await screen.findByText("Bài đang chờ duyệt"));
  assert.ok(screen.queryByRole("textbox", { name: "Nội dung bài viết" }) === null, "không còn phần tử");
  assert.ok(screen.queryByRole("button", { name: "Gửi duyệt" }) === null, "không còn phần tử");
  assert.ok(screen.getByRole("heading", { name: "Mục đầu tiên" }));
  cleanup();
  stubNet((c) => (c.method === "GET" ? json({ success: true, data: chiTiet({ la_bai_doi: true }) }) : undefined));
  renderInShell(<TrinhSoanBai idBanDau="7" treTuLuuMs={30} />, "/tai-lieu/viet/7", "");
  assert.ok(await screen.findByText("Bài của đội do kho tài liệu quản lý, không sửa ở đây."));
  assert.ok(screen.queryByRole("textbox", { name: "Nội dung bài viết" }) === null, "không còn phần tử");
});

test("xem trước: đổi sang chế độ đọc trên markdown hiện tại, nút thành \"Sửa tiếp\", không gọi API", async () => {
  const net = stubNet((c) => (c.method === "GET" ? json({ success: true, data: chiTiet({ noi_dung_md: "## Mục xem thử\n\nChữ" }) }) : undefined));
  await batDau("7");
  const truoc = net.cuoc.length;
  await userEvent.click(screen.getByRole("button", { name: "Xem trước" }));
  assert.ok(screen.getByRole("heading", { name: "Mục xem thử", level: 2 }));
  assert.ok(screen.getByRole("button", { name: "Sửa tiếp" }));
  assert.equal(net.cuoc.length, truoc);
  fireEvent.click(screen.getByRole("button", { name: "Sửa tiếp" }));
  assert.ok(screen.getByRole("button", { name: "Xem trước" }));
});

test("tải ảnh: bài chưa có id thì lưu trước; rồi xin URL, PUT lên kho, xác nhận, chèn node ảnh `anh:<id>` với ô chú thích trống và cảnh báo", async () => {
  const net = stubNet((c) => {
    if (c.method === "POST" && c.url === "/v1/thu-vien/bai") return json({ success: true, data: chiTiet({ tieu_de: "Đặt tên file" }) });
    if (c.url === "/v1/thu-vien/bai/7/anh") return json({ success: true, data: { anh_id: "11111111-1111-1111-1111-111111111111.png", upload_url: "https://r2.example/put?sig=1", content_type: "image/png", expires_at: "2026-12-09T12:00:00.000Z", max_size_bytes: 5242880 } });
    if (c.url.endsWith("/xong")) return json({ success: true, data: { id: "42", url: "https://r2.example/42.png" } });
    if (c.method === "PATCH") return json({ success: true, data: chiTiet() });
    return undefined;
  });
  await batDau();
  await userEvent.type(screen.getByLabelText("Tên bài"), "Đặt tên file");
  const tep = new File([new Uint8Array([137, 80, 78, 71])], "so-do.png", { type: "image/png" });
  await userEvent.upload(document.querySelector<HTMLInputElement>('input[type="file"]:not([data-anh-bia])')!, tep);
  await waitFor(() => assert.ok(document.querySelector("figure img")));
  const duongDi = net.cuoc.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.url}`);
  assert.deepEqual(duongDi.slice(0, 3), ["POST /v1/thu-vien/bai", "POST /v1/thu-vien/bai/7/anh", "POST /v1/thu-vien/bai/7/anh/11111111-1111-1111-1111-111111111111.png/xong"]);
  assert.deepEqual(net.cuoc.find((c) => c.url === "/v1/thu-vien/bai/7/anh")?.body, { mime: "image/png", size_bytes: 4 });
  assert.equal(net.ngoai.length, 1);
  assert.deepEqual([net.ngoai[0]!.method, net.ngoai[0]!.url, net.ngoai[0]!.contentType], ["PUT", "https://r2.example/put?sig=1", "image/png"]);
  assert.equal(document.querySelector("figure img")?.getAttribute("src"), "https://r2.example/42.png");
  assert.ok(screen.getAllByText("Ảnh chưa có chú thích").length >= 1);
  await userEvent.type(screen.getByLabelText("Chú thích ảnh (bắt buộc)"), "Sơ đồ");
  await waitFor(() => assert.ok(net.ghi().some((c) => c.method === "PATCH" && /!\[Sơ đồ\]\(anh:42\)/.test(String(c.body?.noi_dung_md)))));
});

test("tải ảnh: tệp sai loại hoặc quá 5 MB bị chặn ở máy, không gọi API; bài chưa có tên đủ dài thì báo cần tên bài", async () => {
  const net = stubNet(() => undefined);
  await batDau();
  const o = () => document.querySelector<HTMLInputElement>('input[type="file"]:not([data-anh-bia])')!;
  fireEvent.change(o(), { target: { files: [new File(["x"], "a.svg", { type: "image/svg+xml" })] } });
  assert.equal((await screen.findByRole("alert")).textContent, "Chỉ nhận ảnh JPG, PNG, WEBP, GIF.");
  const lon = new File(["x"], "lon.png", { type: "image/png" });
  Object.defineProperty(lon, "size", { value: 5 * 1024 * 1024 + 1 });
  fireEvent.change(o(), { target: { files: [lon] } });
  await waitFor(() => assert.ok(screen.getByText("Ảnh tối đa 5 MB.")));
  fireEvent.change(o(), { target: { files: [new File(["x"], "b.png", { type: "image/png" })] } });
  await waitFor(() => assert.ok(screen.getByText("Cần tên bài từ 5 ký tự để tải ảnh lên.")));
  assert.equal(net.cuoc.length, 0);
});

test("bản nháp trên máy của bài đã đăng có nhóm và câu gợi ý khác server: tự lưu vẫn không gửi hai trường đó (API trả 400)", async () => {
  window.localStorage.setItem(
    "hnca.baiviet.nhap.7",
    JSON.stringify({ tieu_de: "Đặt tên file để nhân viên tìm được", phu_de: "", noi_dung_md: "Bản sửa trên máy", nhom: "khach-hang", goi_y_hoi_be_thong: "Câu gợi ý mới", luc: Date.parse("2026-12-09T11:00:00.000Z") }),
  );
  const net = stubNet((c) => {
    if (c.method === "GET") return json({ success: true, data: chiTiet({ trang_thai: "da_dang", dang_luc: "2026-11-27T10:00:00.000Z", noi_dung_md: "Bản đang hiện" }) });
    if (c.method === "PATCH") return json({ success: true, data: chiTiet({ trang_thai: "da_dang", co_ban_sua: true }) });
    return undefined;
  });
  await batDau("7");
  await waitFor(() => assert.equal(net.ghi().length, 1));
  assert.deepEqual(net.ghi()[0]!.body, { noi_dung_md: "Bản sửa trên máy" });
});

test("toast lỗi gửi: \"Thử lại\" đi lại luồng Gửi đầy đủ; xoá chú thích ảnh rồi Thử lại ⇒ không gọi /gui, focus về ô chú thích", async () => {
  const net = stubNet((c) => {
    if (c.method === "GET") return json({ success: true, data: chiTiet({ noi_dung_md: "Chữ\n\n![Sơ đồ](anh:5)", anh: [{ id: "5", url: "https://r2.example/5.png" }] }) });
    if (c.method === "PATCH") return json({ success: true, data: chiTiet() });
    if (c.url.endsWith("/gui")) return loi(500, "INTERNAL_ERROR");
    return undefined;
  });
  await batDau("7");
  const soGui = () => net.ghi().filter((c) => c.url.endsWith("/gui")).length;
  await userEvent.click(await screen.findByRole("button", { name: "Gửi duyệt" }));
  const toast = await screen.findByText("Chưa gửi được. Kết nối bị gián đoạn.");
  await userEvent.click(within(toast.closest("[role='alert']") as HTMLElement).getByRole("button", { name: "Thử lại" }));
  await waitFor(() => assert.equal(soGui(), 2, "bài còn hợp lệ thì Thử lại gửi lại"));
  const toast2 = await screen.findByText("Chưa gửi được. Kết nối bị gián đoạn.");
  await userEvent.clear(screen.getByLabelText("Chú thích ảnh (bắt buộc)"));
  await userEvent.click(within(toast2.closest("[role='alert']") as HTMLElement).getByRole("button", { name: "Thử lại" }));
  await nghi(80);
  assert.equal(soGui(), 2, "ảnh thiếu chú thích ⇒ Thử lại không gọi /gui");
  assert.ok(net.ghi().some((c) => c.method === "PATCH" && /!\[\]\(anh:5\)/.test(String(c.body?.noi_dung_md))), "lưu nốt trước khi kiểm chặn");
  assert.ok(document.activeElement === screen.getByLabelText("Chú thích ảnh (bắt buộc)"));
});

test("gõ thêm trong lúc POST đầu đang chờ: sau POST khoá máy `<id>` giữ chữ mới, khoá `moi` không còn, PATCH tiếp mang chữ mới", async () => {
  let xongPost!: () => void;
  const post = new Promise<void>((r) => { xongPost = r; });
  let xongPatch!: () => void;
  const patch = new Promise<void>((r) => { xongPatch = r; });
  const { ghi } = stubNet((c) => {
    if (c.method === "POST" && c.url === "/v1/thu-vien/bai") return post.then(() => json({ success: true, data: chiTiet({ tieu_de: "Đặt tên file" }) }));
    if (c.method === "PATCH") return patch.then(() => json({ success: true, data: chiTiet() }));
    return undefined;
  });
  await batDau();
  await userEvent.type(screen.getByLabelText("Tên bài"), "Đặt tên file");
  await waitFor(() => assert.equal(ghi().length, 1));
  await userEvent.type(await oThan(), "Chữ gõ lúc chờ");
  await nghi(500);
  const docKhoa = (k: string) => JSON.parse(window.localStorage.getItem(`hnca.baiviet.nhap.${k}`) ?? "null") as { noi_dung_md: string } | null;
  assert.equal(docKhoa("moi")?.noi_dung_md, "Chữ gõ lúc chờ", "lúc POST đang chờ, chữ mới nằm ở khoá moi");
  await act(async () => { xongPost(); });
  await waitFor(() => assert.equal(ghi().length, 2));
  assert.equal(window.localStorage.getItem("hnca.baiviet.nhap.moi"), null, "khoá moi đã xoá");
  assert.equal(docKhoa("7")?.noi_dung_md, "Chữ gõ lúc chờ", "chữ chưa lên server phải nằm ở khoá 7");
  assert.deepEqual([ghi()[1]!.method, ghi()[1]!.url, ghi()[1]!.body?.noi_dung_md], ["PATCH", "/v1/thu-vien/bai/7", "Chữ gõ lúc chờ"]);
  await act(async () => { xongPatch(); });
  await waitFor(() => assert.equal(window.localStorage.getItem("hnca.baiviet.nhap.7"), null));
});

test("đầu trang dính ngay dưới topbar: `top` lấy chiều cao đo thật của topbar, không phải 0", async () => {
  stubNet((c) => (c.method === "GET" ? json({ success: true, data: chiTiet() }) : undefined));
  const topbar = document.createElement("header");
  topbar.style.position = "sticky";
  topbar.getBoundingClientRect = () => ({ height: 71, width: 1440, top: 0, left: 0, right: 1440, bottom: 71, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  document.body.prepend(topbar);
  try {
    await batDau("7");
    const dau = document.querySelector<HTMLElement>("[data-dau-soan]");
    assert.ok(dau !== null, "có dải đầu trang");
    assert.match(dau.className, /\bsticky\b/);
    assert.match(dau.className, /top-\[var\(--hnca-topbar-cao\)\]/);
    assert.equal(dau.parentElement?.style.getPropertyValue("--hnca-topbar-cao"), "71px");
  } finally {
    topbar.remove();
  }
});

test("từ 640px: thanh công cụ nằm trong dải dính đầu trang; tên bài là ô chữ lớn không nhãn hiện, không còn bộ đếm n/150; trạng thái lưu luôn thấy", async () => {
  stubNet((c) => (c.method === "GET" ? json({ success: true, data: chiTiet() }) : undefined));
  await batDau("7");
  const dau = document.querySelector<HTMLElement>("[data-dau-soan]");
  assert.ok(dau !== null);
  assert.ok(within(dau).getByRole("toolbar", { name: "Định dạng bài viết" }), "thanh công cụ trong dải dính");
  assert.ok(within(dau).getByRole("link", { name: "Bài của tôi" }));
  assert.ok(within(dau).getByText("Nháp"));
  assert.match(within(dau).getByRole("status").textContent ?? "", /^Đã lưu lúc \d{2}:\d{2}/);
  const ten = screen.getByRole("textbox", { name: "Tên bài" });
  assert.equal(ten.getAttribute("aria-label"), "Tên bài");
  assert.ok(document.querySelector(`label[for="${ten.id}"]`) === null, "không có nhãn hiện");
  assert.ok(screen.queryByText(/Nói rõ bài giúp làm việc gì/) === null, "bộ đếm ở thẻ Kiểm theo quy chuẩn, không ở dưới tên bài");
});

test("dưới 640px: đầu trang gọn (quay lại, nhãn bài, trạng thái lưu tối đa hai dòng, Thêm thao tác, Gửi duyệt); menu có Xem trước và Quy chuẩn viết bài; thanh công cụ dính đáy", async () => {
  const khoiPhuc = datKhungNhin(false);
  try {
    stubNet((c) => (c.method === "GET" ? json({ success: true, data: chiTiet() }) : undefined));
    await batDau("7");
    const dau = document.querySelector<HTMLElement>("[data-dau-soan]");
    assert.ok(dau !== null);
    assert.ok(within(dau).getByRole("link", { name: "Bài của tôi" }).querySelector("svg.lucide-arrow-left"), "nút mũi tên quay lại");
    assert.ok(within(dau).queryByRole("toolbar") === null, "thanh công cụ không ở đầu trang");
    assert.ok(screen.queryByRole("button", { name: "Quy chuẩn viết bài" }) === null, "nút nằm trong menu Thêm thao tác");
    assert.ok(within(dau).getByRole("button", { name: "Gửi duyệt" }));
    assert.match(within(dau).getByRole("status").querySelector("span")?.className ?? "", /\bline-clamp-2\b/, "trạng thái lưu tối đa hai dòng");
    const thanhDay = document.querySelector<HTMLElement>("[data-thanh-day]");
    assert.ok(thanhDay !== null && within(thanhDay).getByRole("toolbar", { name: "Định dạng bài viết" }), "thanh công cụ dính đáy");
    assert.match(thanhDay.className, /\bfixed\b/);
    assert.match(thanhDay.className, /bottom-\[calc\(var\(--bottom-nav-height\)\+env\(safe-area-inset-bottom\)\)\]/);
    const nutThem = within(dau).getByRole("button", { name: "Thêm thao tác" });
    await userEvent.click(nutThem);
    await userEvent.click(screen.getByRole("menuitem", { name: "Quy chuẩn viết bài" }));
    await screen.findByRole("dialog", { name: "Quy chuẩn viết bài" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => assert.ok(document.activeElement === nutThem, "focus về nút Thêm thao tác"));
    await userEvent.click(nutThem);
    await userEvent.click(screen.getByRole("menuitem", { name: "Xem trước" }));
    assert.ok(document.querySelector("[data-slot=xem-truoc]"), "đang xem trước");
  } finally {
    khoiPhuc();
  }
});
