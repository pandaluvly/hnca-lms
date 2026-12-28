/** "Hỏi Bé Thông về bài này" ở `/tai-lieu/[slug]` (`.ai/DC-thu-vien-pr5b-hoi-be-thong.md` H2–H4). */
import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import BaiPage from "./[slug]/page.js";

const json = (data: unknown) => new Response(JSON.stringify({ success: true, next_cursor: null, unread_count: 0, data }), { headers: { "Content-Type": "application/json" } });
const loi = (status: number) => new Response(JSON.stringify({ success: false, error: { code: "ASSISTANT_UPSTREAM_ERROR", message: "…", details: null, correlation_id: "c" } }), { status, headers: { "Content-Type": "application/json" } });

const TIEU_DE = "Bàn giao việc trước khi nghỉ phép";
const GOI_Y = "Kể việc anh/chị sắp bàn giao, Bé Thông gợi ý file bàn giao nên có những mục nào.";
const BAI = {
  slug: "ban-giao", tieu_de: TIEU_DE, phu_de: null, nhom: "giao-viec", ghim: false, anh_bia_url: null,
  tac_gia: { id: "5", ho_ten: "Lê Hoàng Nam", avatar_url: null, da_theo_doi: false }, dang_luc: "2026-11-27T17:30:00.000Z", so_thich: 0, so_binh_luan: 0,
  id: "11", da_thich: false, anh: [], noi_dung_md: "## Một mục\n\nĐoạn.", goi_y_hoi_be_thong: GOI_Y,
};

type Gui = { readonly url: string; readonly message: string };
type Tuy = {
  readonly me?: Record<string, unknown>;
  readonly bai?: Record<string, unknown>;
  readonly traLoi?: () => Response | Promise<Response>;
};

/** Mạng giả của trang đọc; `gui` ghi mọi lượt gọi đường gửi tin của Bé Thông. */
function dung(tuy: Tuy = {}) {
  const gui: Gui[] = [];
  const goi: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    goi.push(url);
    if (url === "/v1/me") return json({ id: 1, email: "hv@example.test", ho_ten: "Nguyễn Minh Anh", avatar_url: null, sdt: null, danh_xung: "chi", roles: ["student"], co_quyen_thu_vien: true, duoc_hoi_be_thong: true, ...tuy.me });
    if (url.startsWith("/v1/thu-vien/bai/") && url.includes("/binh-luan")) return json([]);
    if (url.startsWith("/v1/thu-vien/bai/")) return json({ ...BAI, ...tuy.bai });
    if (url.endsWith("/assistant/sessions") || url.endsWith("/assistant/staff/sessions")) return json({ sessions: [] });
    if (url.endsWith("/messages")) {
      const than = init?.body;
      gui.push({ url, message: typeof than === "string" ? (JSON.parse(than) as { message: string }).message : String((than as FormData).get("message")) });
      return tuy.traLoi ? tuy.traLoi() : json({ reply: "Nên có ba mục.", proposed_action: null });
    }
    return json([]);
  }) as typeof fetch;
  return { gui, goi };
}

function manHinh(rong: number) {
  const tu = (query: string) => Number(/\(min-width: (\d+)px\)/.exec(query)?.[1] ?? Number.POSITIVE_INFINITY);
  window.matchMedia = ((query: string) => ({ matches: rong >= tu(query), media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
}
const matchMediaGoc = window.matchMedia;
test.afterEach(() => {
  cleanup();
  window.matchMedia = matchMediaGoc;
  document.body.style.overflow = "";
});

async function moTrang() {
  await act(async () => { renderInShell(<BaiPage params={Promise.resolve({ slug: "ban-giao" })} />, "/tai-lieu/ban-giao"); });
  await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: TIEU_DE })));
}
const nutHoi = () => screen.getByRole("button", { name: "Hỏi Bé Thông" });
const oHoi = () => screen.getByRole("textbox", { name: "Câu hỏi cho trợ lý", hidden: true }) as HTMLTextAreaElement;
const bang = () => document.querySelector<HTMLElement>("[aria-label='Bé Thông'][tabindex='-1']");

/** Bấm nút ở ô cuối bài và chờ bảng tải xong lịch sử (nút Gửi bật vì đã có câu điền sẵn). */
async function moBeThong() {
  await act(async () => { nutHoi().focus(); fireEvent.click(nutHoi()); });
  await waitFor(() => assert.ok(screen.queryByText("Đang tải cuộc trò chuyện…") === null));
}

test("ô cuối bài: câu gợi ý của bài, nằm sau hàng Chép link; bài không có câu thì câu chung theo cách gọi; video cũng có ô", async () => {
  manHinh(1440);
  dung();
  await moTrang();
  const o = screen.getByRole("heading", { name: "Hỏi Bé Thông về bài này" }).closest("section")!;
  assert.ok(within(o).getByText(GOI_Y));
  const chepLink = screen.getByRole("button", { name: "Chép link" });
  assert.ok(chepLink.compareDocumentPosition(o) & Node.DOCUMENT_POSITION_FOLLOWING, "ô đứng sau hàng Chép link");
  assert.ok(screen.getByRole("article").contains(o));
  cleanup();

  dung({ bai: { goi_y_hoi_be_thong: null, loai: "video" } });
  await moTrang();
  assert.ok(screen.getByText("Hỏi Bé Thông cách áp dụng bài này vào việc của chị Anh."));
});

test("cờ duoc_hoi_be_thong false ⇒ không có ô", async () => {
  manHinh(1440);
  dung({ me: { duoc_hoi_be_thong: false } });
  await moTrang();
  assert.ok(screen.queryByRole("button", { name: "Hỏi Bé Thông" }) === null);
  assert.ok(screen.queryByRole("heading", { name: "Hỏi Bé Thông về bài này" }) === null);
});

test("từ 1280: ngăn complementary cạnh bài, câu điền sẵn có focus, con trỏ cuối câu, không tự gửi, không khoá cuộn, không nút Xem bài lớp phủ", async () => {
  manHinh(1440);
  const mang = dung();
  await moTrang();
  await moBeThong();
  const ngan = screen.getByRole("complementary", { name: "Bé Thông" });
  assert.ok(screen.queryByRole("dialog") === null);
  assert.equal(ngan.getAttribute("data-be-thong"), "mo");
  assert.ok(within(ngan).getByText(`Đang hỏi về bài: ${TIEU_DE}`));
  assert.equal(oHoi().value, GOI_Y);
  assert.ok(document.activeElement === oHoi(), "focus vào ô hỏi");
  assert.equal(oHoi().selectionStart, GOI_Y.length);
  assert.equal(document.body.style.overflow, "");
  assert.deepEqual(mang.gui, [], "không tự gửi");
});

test("từ 1280: Escape khi focus ở ngoài ngăn không đóng; focus trong ngăn rồi Escape ⇒ đóng, focus về nút Hỏi Bé Thông", async () => {
  manHinh(1440);
  dung();
  await moTrang();
  await moBeThong();
  const chepLink = screen.getByRole("button", { name: "Chép link" });
  act(() => chepLink.focus());
  fireEvent.keyDown(chepLink, { key: "Escape" });
  assert.ok(screen.queryByRole("complementary", { name: "Bé Thông" }) !== null);

  act(() => oHoi().focus());
  await act(async () => { fireEvent.keyDown(oHoi(), { key: "Escape" }); });
  assert.ok(bang()?.getAttribute("data-be-thong") == null, "khung trang thôi chừa chỗ ngay");
  assert.ok(document.activeElement === nutHoi());
});

test("từ 1280: nút X đóng, focus về nút Hỏi Bé Thông", async () => {
  manHinh(1440);
  dung();
  await moTrang();
  await moBeThong();
  const x = screen.getByRole("button", { name: "Đóng Bé Thông" });
  act(() => x.focus());
  await act(async () => { fireEvent.click(x); });
  assert.ok(document.activeElement === nutHoi());
});

test("câu điền sẵn dài hơn khung: ô cuộn tới cuối để thấy con trỏ", async () => {
  // jsdom không dàn trang nên chiều cao chữ phải giả.
  Object.defineProperty(window.HTMLTextAreaElement.prototype, "scrollHeight", { configurable: true, get: () => 168 });
  try {
    manHinh(1440);
    dung();
    await moTrang();
    await moBeThong();
    assert.equal(oHoi().scrollTop, 168);
  } finally {
    delete (window.HTMLTextAreaElement.prototype as { scrollHeight?: number }).scrollHeight;
  }
});

test("Enter gửi câu kèm tiêu đề + slug, bong bóng chỉ hiện chữ đã gõ; Shift+Enter và Enter lúc đang ghép chữ không gửi", async () => {
  manHinh(1440);
  const mang = dung();
  await moTrang();
  await moBeThong();
  fireEvent.change(oHoi(), { target: { value: "File bàn giao nên có mục nào?" } });
  fireEvent.keyDown(oHoi(), { key: "Enter", shiftKey: true });
  fireEvent.keyDown(oHoi(), { key: "Enter", isComposing: true });
  assert.deepEqual(mang.gui, []);
  await act(async () => { fireEvent.keyDown(oHoi(), { key: "Enter" }); });
  await waitFor(() => assert.ok(screen.getByText("Nên có ba mục.")));
  assert.deepEqual(mang.gui, [{ url: "/v1/me/assistant/messages", message: `File bàn giao nên có mục nào?\n\n[Đang đọc bài "${TIEU_DE}" trong mục Tài liệu, mã bài ban-giao]` }]);
  assert.ok(screen.getByText("File bàn giao nên có mục nào?"));
  assert.equal(oHoi().value, "");
});

const NGU_CANH = `\n\n[Đang đọc bài "${TIEU_DE}" trong mục Tài liệu, mã bài ban-giao]`;

test("câu dài quá trần: báo ngay dưới ô, không gửi, không cắt chữ; vừa đúng trần thì gửi đủ 2000 ký tự kèm ngữ cảnh", async () => {
  manHinh(1440);
  const mang = dung();
  await moTrang();
  await moBeThong();
  const tran = 2000 - NGU_CANH.length;
  const dai = "a".repeat(tran + 1);
  fireEvent.change(oHoi(), { target: { value: dai } });
  assert.ok(screen.getByRole("alert").textContent?.includes(`Câu hỏi dài hơn ${tran.toLocaleString("vi-VN")} ký tự`));
  assert.equal(oHoi().getAttribute("aria-invalid"), "true");
  assert.equal((screen.getByRole("button", { name: "Gửi câu hỏi" }) as HTMLButtonElement).disabled, true);
  await act(async () => { fireEvent.keyDown(oHoi(), { key: "Enter" }); });
  assert.equal(mang.gui.length, 0);
  assert.equal(oHoi().value, dai);

  fireEvent.change(oHoi(), { target: { value: "a".repeat(tran) } });
  assert.ok(screen.queryByRole("alert") === null, "vừa đúng trần thì không báo quá dài");
  await act(async () => { fireEvent.keyDown(oHoi(), { key: "Enter" }); });
  await waitFor(() => assert.equal(mang.gui.length, 1));
  assert.equal(mang.gui[0]!.message.length, 2000);
  assert.ok(mang.gui[0]!.message.endsWith(NGU_CANH));
});

test("gửi tệp không kèm chữ vẫn gửi ngữ cảnh bài", async () => {
  manHinh(1440);
  const taoGoc = URL.createObjectURL;
  const huyGoc = URL.revokeObjectURL;
  URL.createObjectURL = () => "blob:tep";
  URL.revokeObjectURL = () => {};
  try {
    const mang = dung();
    await moTrang();
    await moBeThong();
    fireEvent.change(oHoi(), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Đính kèm tệp", { selector: "input" }), { target: { files: [new File(["x"], "ghi-chu.txt", { type: "text/plain" })] } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" })); });
    await waitFor(() => assert.equal(mang.gui.length, 1));
    assert.equal(mang.gui[0]!.message.trim(), NGU_CANH.trim());
  } finally {
    cleanup();
    URL.createObjectURL = taoGoc;
    URL.revokeObjectURL = huyGoc;
  }
});

test("1024–1279 (vd 1024): vẫn toàn màn khoá cuộn; Xem bài thu thành thanh nổi, mở lại vẫn còn tin nhắn, chữ đang gõ và câu trả lời đang chờ", async () => {
  manHinh(1024);
  let traCau!: (r: Response) => void;
  let lan = 0;
  dung({ traLoi: () => (lan++ === 0 ? json({ reply: "Trả lời thứ nhất", proposed_action: null }) : new Promise<Response>((ok) => { traCau = ok; })) });
  await moTrang();
  await moBeThong();
  const hop = screen.getByRole("dialog", { name: "Bé Thông" });
  assert.equal(document.body.style.overflow, "hidden");
  await act(async () => { fireEvent.keyDown(oHoi(), { key: "Enter" }); });
  await waitFor(() => assert.ok(screen.getByText("Trả lời thứ nhất")));
  fireEvent.change(oHoi(), { target: { value: "Câu thứ hai" } });
  await act(async () => { fireEvent.keyDown(oHoi(), { key: "Enter" }); });
  fireEvent.change(oHoi(), { target: { value: "đang gõ dở" } });

  await act(async () => { fireEvent.click(within(hop).getByRole("button", { name: "Xem bài" })); });
  assert.equal(hop.getAttribute("data-be-thong"), "thu");
  assert.equal(hop.hasAttribute("inert"), true);
  assert.match(hop.className, /\bmax-xl:invisible\b/);
  assert.equal(document.body.style.overflow, "", "đọc bài thì cuộn được");
  const thanh = screen.getByRole("button", { name: /Đang hỏi về: / });
  assert.match(thanh.textContent ?? "", new RegExp(`Bé ThôngĐang hỏi về: ${TIEU_DE}Mở`));
  assert.ok(document.activeElement === thanh, "focus sang thanh nổi");

  await act(async () => traCau(json({ reply: "Trả lời thứ hai", proposed_action: null })));
  await act(async () => { fireEvent.click(thanh); });
  assert.ok(screen.getByRole("dialog", { name: "Bé Thông" }) === hop, "cùng một bảng, không dựng lại");
  assert.equal(hop.hasAttribute("inert"), false);
  assert.ok(screen.getByText("Trả lời thứ nhất"));
  await waitFor(() => assert.ok(screen.getByText("Trả lời thứ hai")));
  assert.equal(oHoi().value, "đang gõ dở");
  assert.ok(document.activeElement === oHoi());
  assert.ok(screen.queryByRole("button", { name: /Đang hỏi về: / }) === null);
});

test("dưới 1280 (vd 768): Escape thu xuống thanh nổi; nút X mới đóng hẳn, mở lại là bảng mới với câu điền sẵn", async () => {
  manHinh(768);
  dung();
  await moTrang();
  await moBeThong();
  fireEvent.change(oHoi(), { target: { value: "nháp" } });
  await act(async () => { fireEvent.keyDown(window, { key: "Escape" }); });
  const thanh = screen.getByRole("button", { name: /Đang hỏi về: / });
  await act(async () => { fireEvent.click(thanh); });
  assert.equal(oHoi().value, "nháp");

  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Đóng Bé Thông" })); });
  assert.ok(screen.queryByRole("button", { name: /Đang hỏi về: / }) === null);
  assert.ok(document.activeElement === nutHoi());
  await moBeThong();
  assert.equal(oHoi().value, GOI_Y);
});

test("Bé Thông lỗi: chữ lỗi có icon cảnh báo, nút Thử lại, câu đã gửi còn nguyên", async () => {
  manHinh(768);
  const mang = dung({ traLoi: () => loi(502) });
  await moTrang();
  await moBeThong();
  await act(async () => { fireEvent.keyDown(oHoi(), { key: "Enter" }); });
  await waitFor(() => assert.ok(screen.getByRole("button", { name: "Thử lại" })));
  assert.ok(screen.getByRole("button", { name: "Thử lại" }).parentElement!.querySelector("svg.lucide-circle-alert") !== null);
  assert.ok(screen.getByText(GOI_Y, { selector: "[data-testid='assistant-messages'] p" }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Thử lại" })); });
  assert.equal(mang.gui.length, 2);
  assert.equal(mang.gui[1]!.message, mang.gui[0]!.message);
});

test("tài khoản không có vai học viên dùng đường Bé Thông của giảng viên", async () => {
  manHinh(1440);
  const mang = dung({ me: { roles: ["trainer"] } });
  await moTrang();
  await moBeThong();
  await act(async () => { fireEvent.keyDown(oHoi(), { key: "Enter" }); });
  await waitFor(() => assert.equal(mang.gui.length, 1));
  assert.equal(mang.gui[0]!.url, "/v1/me/assistant/staff/messages");
  assert.ok(mang.goi.includes("/v1/me/assistant/staff/sessions"));
  assert.ok(!mang.goi.includes("/v1/me/assistant/sessions"));
});
