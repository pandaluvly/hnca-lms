/** `/thong-bao` — thông báo của mục Tài liệu (`.ai/DC-thu-vien-pr3-tuong-tac.md` N6; frame 571:6712). */
import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderInShell } from "../../../test/kit.js";
import NotificationsPage from "./page.js";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const ME = { success: true, data: { id: 1, email: "a@b.c", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"], co_quyen_thu_vien: true } };

function thongBao(id: number, type: string, title: string, body: string, data: unknown) {
  return { id, type, title, body, data_json: data, created_at: "2026-12-14T02:12:00.000Z", read_at: null };
}

const NAM_KIEU = [
  thongBao(1, "thu_vien_bai_can_sua", "Bài cần sửa", "Bài “Làm menu từ một nguồn duy nhất” cần sửa: thêm ảnh chụp bước 2 cho người mới dễ theo.", { bai_id: "7", slug: "lam-menu" }),
  thongBao(2, "thu_vien_binh_luan", "3 bình luận mới", "3 bình luận mới ở bài “Ba chỗ quán hay sai khi bàn giao ca”.", { slug: "ba-cho-quan-hay-sai" }),
  thongBao(3, "thu_vien_bai_moi", "Bài mới từ người anh/chị theo dõi", "Lê Hoàng Nam vừa đăng “Mẫu file bàn giao ca cho quán nhỏ”.", { slug: "mau-file-ban-giao" }),
  thongBao(4, "thu_vien_bai_duyet", "Bài đã được đăng", "Bài “Làm menu từ một nguồn duy nhất” đã được đăng.", { slug: "lam-menu" }),
  thongBao(5, "thu_vien_bai_go", "Bài đã bị gỡ", "Bài “Bài cũ” đã bị gỡ khỏi Tài liệu.", { slug: "bai-cu" }),
];

function stubNet(items: readonly unknown[]) {
  const doc: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/v1/me") return json(ME);
    const m = /^\/v1\/me\/notifications\/(\d+)\/read$/.exec(url);
    if (m !== null && method === "POST") {
      doc.push(m[1]!);
      return json({ success: true, data: { id: Number(m[1]), read_at: "2026-12-14T03:00:00.000Z" } });
    }
    if (url.startsWith("/v1/me/notifications") && method === "GET") return json({ success: true, next_cursor: null, unread_count: items.length, data: items });
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return doc;
}

async function mo() {
  let calls!: ReturnType<typeof renderInShell>;
  await act(async () => { calls = renderInShell(<NotificationsPage />, "/thong-bao"); });
  await screen.findByRole("button", { name: /Bài cần sửa/ });
  return calls;
}

test("năm kiểu thu_vien_*: tiêu đề và câu của server hiện nguyên chữ; mỗi dòng có liên kết đích với chữ của frame", async () => {
  stubNet(NAM_KIEU);
  await mo();
  for (const t of NAM_KIEU) assert.ok(screen.getByText(t.body), `thiếu câu: ${t.title}`);
  const lienKet = (ten: string) => within(screen.getByRole("main")).getAllByRole("link", { name: ten });
  assert.equal(lienKet("Mở Bài của tôi").length, 2, "Cần sửa và Đã gỡ cùng mở Bài của tôi");
  assert.deepEqual(lienKet("Mở Bài của tôi").map((a) => a.getAttribute("href")), ["/tai-lieu/cua-toi", "/tai-lieu/cua-toi"]);
  assert.equal(lienKet("Xem bình luận")[0]!.getAttribute("href"), "/tai-lieu/ba-cho-quan-hay-sai#binh-luan");
  assert.equal(lienKet("Đọc bài")[0]!.getAttribute("href"), "/tai-lieu/mau-file-ban-giao");
  assert.equal(lienKet("Xem bài")[0]!.getAttribute("href"), "/tai-lieu/lam-menu");
  cleanup();
});

test("bấm thông báo thu_vien_binh_luan ⇒ đánh dấu đọc rồi đi tới /tai-lieu/<slug>#binh-luan", async () => {
  const doc = stubNet(NAM_KIEU);
  const router = await mo();
  await act(async () => { await userEvent.click(screen.getByRole("button", { name: /3 bình luận mới/ })); });
  await waitFor(() => assert.deepEqual(router.pushed, ["/tai-lieu/ba-cho-quan-hay-sai#binh-luan"]));
  assert.deepEqual(doc, ["2"]);
  cleanup();
});

test("bấm từng kiểu còn lại đi đúng đích: bài mới/được đăng ⇒ trang đọc; cần sửa/bị gỡ ⇒ Bài của tôi", async () => {
  const cacCa: readonly (readonly [RegExp, string])[] = [
    [/Bài mới từ người anh\/chị theo dõi/, "/tai-lieu/mau-file-ban-giao"],
    [/Bài đã được đăng/, "/tai-lieu/lam-menu"],
    [/Bài đã bị gỡ/, "/tai-lieu/cua-toi"],
    [/Bài cần sửa/, "/tai-lieu/cua-toi"],
  ];
  for (const [ten, dich] of cacCa) {
    stubNet(NAM_KIEU);
    const router = await mo();
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: ten })); });
    await waitFor(() => assert.deepEqual(router.pushed, [dich], `bấm ${String(ten)}`));
    cleanup();
  }
});

const dongCua = (ten: RegExp) => screen.getByRole("button", { name: ten }).closest("li") as HTMLElement;

test("mỗi loại thu_vien_* có đúng chip loại (nhãn + tông) đứng TRƯỚC tiêu đề, và đúng nút đích bên phải", async () => {
  stubNet(NAM_KIEU);
  await mo();
  const cacCa: readonly (readonly [string, string, string, string, string])[] = [
    ["Bài cần sửa", "Cần sửa", "warning", "Mở Bài của tôi", "/tai-lieu/cua-toi"],
    ["3 bình luận mới", "Bình luận", "primary", "Xem bình luận", "/tai-lieu/ba-cho-quan-hay-sai#binh-luan"],
    ["Bài mới từ người anh/chị theo dõi", "Bài mới", "primary", "Đọc bài", "/tai-lieu/mau-file-ban-giao"],
    ["Bài đã được đăng", "Đã đăng", "success", "Xem bài", "/tai-lieu/lam-menu"],
    ["Bài đã bị gỡ", "Đã gỡ", "neutral", "Mở Bài của tôi", "/tai-lieu/cua-toi"],
  ];
  for (const [ten, nhan, tone, nut, dich] of cacCa) {
    const li = dongCua(new RegExp(ten.replace(/[/]/g, "\\/")));
    const chip = within(li).getByText(nhan, { selector: "span" });
    assert.match(chip.className, new RegExp(tone === "neutral" ? "bg-muted" : `bg-${tone}-fill`), `${nhan}: tông ${tone}`);
    const tieuDe = within(li).getByText(ten, { selector: "p" });
    assert.ok(chip.compareDocumentPosition(tieuDe) & Node.DOCUMENT_POSITION_FOLLOWING, `${nhan}: chip đứng trước tiêu đề`);
    const nutDich = within(li).getByRole("link", { name: nut });
    assert.equal(nutDich.getAttribute("href"), dich);
    const nutDong = within(li).getByRole("button", { name: new RegExp(ten.replace(/[/]/g, "\\/")) });
    assert.ok(nutDong.compareDocumentPosition(nutDich) & Node.DOCUMENT_POSITION_FOLLOWING, `${nhan}: nút đích bên phải khối chữ`);
  }
  cleanup();
});

test("dòng thu_vien_* chưa đọc có khung nền nhạt; đã đọc thì viền, không nền; giờ ghi '09:12 · T2, 14/12'", async () => {
  const daDoc = { ...thongBao(6, "thu_vien_bai_duyet", "Bài đã được đăng lần hai", "Bài “B” đã được đăng.", { slug: "b" }), read_at: "2026-12-14T03:00:00.000Z" };
  stubNet([NAM_KIEU[0], daDoc]);
  await mo();
  const chuaDoc = dongCua(/Bài cần sửa/);
  assert.ok(chuaDoc.querySelector('[class~="bg-primary-fill"]'), "chưa đọc: nền nhạt");
  assert.ok(within(chuaDoc).getByText("Chưa đọc"), "chưa đọc còn có chữ cho trình đọc");
  assert.ok(within(chuaDoc).getByText("09:12 · T2, 14/12"));
  const dong = dongCua(/Bài đã được đăng lần hai/);
  assert.equal(dong.querySelector('[class~="bg-primary-fill"]'), null, "đã đọc: không nền nhạt");
  assert.ok(dong.querySelector('[class~="border"]'), "đã đọc: có viền");
  cleanup();
});

test("loại thông báo khác (không phải thu_vien_*) cùng khung dòng và nút đích, nhưng không có chip", async () => {
  stubNet([thongBao(9, "session_rescheduled", "Buổi học đổi lịch", "Buổi 3 chuyển sang thứ Bảy.", { cohort_id: 4, cohort_session_id: 12 })]);
  await act(async () => { renderInShell(<NotificationsPage />, "/thong-bao"); });
  await screen.findByRole("button", { name: /Buổi học đổi lịch/ });
  const li = dongCua(/Buổi học đổi lịch/);
  for (const nhan of ["Cần sửa", "Bình luận", "Bài mới", "Đã đăng", "Đã gỡ"]) assert.equal(within(li).queryByText(nhan), null, `không chip ${nhan}`);
  assert.ok(li.querySelector('[class~="bg-primary-fill"]') !== null, "chưa đọc ⇒ khung nền nhạt như dòng mục Tài liệu");
  assert.ok(within(li).getByRole("link", { name: "Xem chi tiết" }));
  cleanup();
});
