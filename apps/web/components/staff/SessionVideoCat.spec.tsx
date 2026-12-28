/**
 * `SessionVideoCat` — thẻ "Video cho học viên" (`.ai/figma-video-cat/SPEC-chu-va-component.md`). `fetch` giả trả hồ sơ cắt
 * và ghi lại từng lệnh, để khẳng định ĐÚNG chữ từng trạng thái và ĐÚNG thân gửi lên.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import { SessionVideoCat } from "./SessionVideoCat.js";
import type { VideoCat } from "@/lib/schemas";

const TZ = "Asia/Ho_Chi_Minh";

function hoSo(over: Partial<VideoCat> = {}): VideoCat {
  return {
    trang_thai: "cho_duyet",
    so_doan_ghi: 1,
    thoi_luong_dau_giay: 11415.4,
    thoi_luong_cuoi_giay: 11415.4,
    de_xuat: {
      dau_giay: 760,
      cuoi_giay: 10930,
      chac_chan_dau: "cao",
      chac_chan_cuoi: "trung_binh",
      cau_dau: "Rồi, mình bắt đầu buổi hôm nay nhé.",
      cau_cuoi: "Cảm ơn cả lớp, hẹn gặp mọi người buổi sau.",
    },
    ly_do: [{ ma: "che_do_luon_hoi", chu: "đang bật chế độ luôn hỏi" }],
    duyet: { dau_giay: null, cuoi_giay: null, tu_dong: false, duyet_qua: null, duyet_luc: null },
    mo_luc: null,
    last_error_code: null,
    attempts: 0,
    khung_da_cat: [],
    nghe_thu: { dau_url: "https://r2.test/goc.mp4?k=1", cuoi_url: "https://r2.test/goc.mp4?k=1", expires_at: "2099-01-01T00:00:00.000Z" },
    ...over,
  };
}

interface Goi {
  url: string;
  method: string;
  body: unknown;
}

type TraLoi = { status: number; body: unknown };

const ok = (data: VideoCat): TraLoi => ({ status: 200, body: { success: true, data } });
const loi = (status: number, code: string, details: unknown = null): TraLoi => ({
  status,
  body: { success: false, error: { code, message: "…", details, correlation_id: "c1" } },
});

/** `GET …/video-cat` trả `xem()`; `POST …/duyet` trả `duyet(body)`; phụ đề SRT trả chữ một cue. */
function stubApi(xem: () => TraLoi, duyet: (goi: Goi) => TraLoi | Promise<TraLoi> = () => ok(hoSo({ trang_thai: "cho_cat" }))) {
  const original = globalThis.fetch;
  const calls: Goi[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const goi: Goi = {
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body !== undefined ? JSON.parse(String(init.body)) : null,
    };
    calls.push(goi);
    if (goi.url.includes("kind=srt")) return new Response("1\n00:12:40,000 --> 00:12:45,000\nBắt đầu nhé.\n", { status: 200 });
    const kq = goi.method === "GET" ? xem() : await duyet(goi);
    return new Response(JSON.stringify(kq.body), { status: kq.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, gui: () => calls.filter((c) => c.method === "POST"), restore: () => { globalThis.fetch = original; } };
}

function dung(t: test.TestContext, data: VideoCat, duyet?: (goi: Goi) => TraLoi | Promise<TraLoi>) {
  const api = stubApi(() => ok(data), duyet);
  t.after(() => { cleanup(); api.restore(); });
  renderWithRouter(<SessionVideoCat sessionId={501} timeZone={TZ} />);
  return api;
}

const oMoc = () => screen.getAllByRole("textbox", { name: "Mốc (giờ:phút:giây)" }) as HTMLInputElement[];
const nut = (name: string) => screen.getByRole("button", { name });
const coChu = (chu: string) => assert.ok(screen.getByText((_, el) => el?.tagName === "P" && el.textContent === chu), chu);

for (const [ten, traLoi] of [
  ["404", loi(404, "NOT_FOUND")],
  ["bo_qua", ok(hoSo({ trang_thai: "bo_qua" }))],
] as const) {
  test(`${ten} ⇒ không có thẻ`, async (t) => {
    const api = stubApi(() => traLoi);
    t.after(() => { cleanup(); api.restore(); });
    renderWithRouter(<SessionVideoCat sessionId={501} timeZone={TZ} />);
    await waitFor(() => assert.equal(api.calls.length, 1));
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(screen.queryByText("Video cho học viên") === null, "không được có");
    assert.equal(document.body.textContent, "");
    assert.equal(api.calls[0]!.url, "/v1/cohort-sessions/501/video-cat");
  });
}

test("tải hỏng ⇒ thẻ nói rõ và cho thử lại", async (t) => {
  let lan = 0;
  const api = stubApi(() => (++lan === 1 ? loi(500, "INTERNAL") : ok(hoSo())));
  t.after(() => { cleanup(); api.restore(); });
  renderWithRouter(<SessionVideoCat sessionId={501} timeZone={TZ} />);
  await screen.findByText("Không tải được trạng thái video.");
  await userEvent.setup().click(nut("Thử lại"));
  await screen.findByText("Chờ duyệt");
});

test("cho_duyet đủ mốc: đúng chữ, giá trị ô mốc, hàng nút", async (t) => {
  dung(t, hoSo());
  await screen.findByRole("heading", { name: "Video cho học viên" });
  assert.ok(screen.getByText("Chờ duyệt"));
  coChu("Học viên chưa xem được video này. Hệ thống đề xuất bỏ 12 phút 40 giây đầu và 8 phút 05 giây cuối.");
  coChu("Cần anh duyệt vì đang bật chế độ luôn hỏi.");
  assert.ok(screen.getByRole("group", { name: "Bắt đầu học" }));
  assert.ok(screen.getByRole("group", { name: "Kết thúc" }));
  assert.ok(screen.getByText("“Rồi, mình bắt đầu buổi hôm nay nhé.”"));
  coChu("AI chắc chắn: cao");
  coChu("AI chắc chắn: trung bình");
  assert.deepEqual(oMoc().map((o) => o.value), ["00:12:40", "03:02:10"]);
  coChu("Video dài 03:10:15");
  coChu("Video giữ lại: 2 giờ 49 phút 30 giây. Bản gốc vẫn lưu, chỉ học viên thấy bản đã cắt. Cắt theo khung hình nên mốc thật có thể sớm hơn vài giây.");
  assert.ok(nut("Cắt và mở cho học viên"));
  assert.ok(nut("Mở nguyên bản, không cắt"));
  assert.equal(document.getElementById("video")?.tagName, "SECTION");
});

test("cho_duyet thiếu mốc đầu: câu mời nhập, không dòng AI ở khối đầu, không dòng lý do", async (t) => {
  const base = hoSo();
  dung(t, hoSo({ de_xuat: { ...base.de_xuat, dau_giay: null, cau_dau: null, chac_chan_dau: "thap" } }));
  await screen.findByText("Chờ duyệt");
  coChu("Học viên chưa xem được video này. Hệ thống chưa tìm thấy câu mở lớp, anh nghe thử rồi nhập mốc bắt đầu học.");
  const khoi = screen.getByRole("group", { name: "Bắt đầu học" });
  assert.ok(within(khoi).getByText("Chưa tìm thấy câu mở lớp trong 20 phút đầu."));
  assert.ok(within(khoi).queryByText(/AI chắc chắn/) === null, "không được có");
  assert.equal(oMoc()[0]!.value, "00:00:00");
  coChu("Mốc bắt đầu 00:00:00 nghĩa là không cắt đầu.");
  assert.ok(screen.queryByText(/Cần anh duyệt vì/) === null, "không được có");
  assert.ok(screen.queryByText(/Video giữ lại/) === null, "không được có");
});

test("cho_duyet thiếu mốc cuối: đối xứng, ô cuối bằng độ dài video và gửi null", async (t) => {
  const base = hoSo();
  const api = dung(t, hoSo({ de_xuat: { ...base.de_xuat, cuoi_giay: null, cau_cuoi: null } }));
  await screen.findByText("Chờ duyệt");
  assert.ok(screen.getByText("Chưa tìm thấy câu chào cuối buổi trong 20 phút cuối."));
  assert.equal(oMoc()[1]!.value, "03:10:15");
  await userEvent.setup().click(nut("Cắt và mở cho học viên"));
  await waitFor(() => assert.equal(api.gui().length, 1));
  assert.deepEqual(api.gui()[0]!.body, { dau_giay: 760, cuoi_giay: null });
});

for (const trang_thai of ["cho_file", "tim_moc", "dang_tim"]) {
  test(`${trang_thai}: Đang tìm mốc`, async (t) => {
    dung(t, hoSo({ trang_thai }));
    await screen.findByText("Đang tìm mốc");
    coChu("Học viên chưa xem được video này. Hệ thống đang đọc lời thoại để tìm câu mở lớp và câu chào cuối buổi, thường xong vài phút sau khi chép video.");
    coChu("Xong sẽ nhắn Zalo cho anh.");
    assert.ok(screen.queryByRole("button") === null, "không được có");
  });
}

test("dang_cat: mốc, kênh, giờ duyệt và nút đang tải", async (t) => {
  dung(t, hoSo({ trang_thai: "dang_cat", duyet: { dau_giay: 760, cuoi_giay: 10930, tu_dong: false, duyet_qua: "zalo", duyet_luc: "2026-12-16T01:13:00.000Z" } }));
  await screen.findByText("Đang cắt");
  coChu("Học viên chưa xem được video này. Đang cắt theo mốc 00:12:40 – 03:02:10, anh duyệt qua Zalo lúc 08:13, T4, 16/12/2026.");
  coChu("Xong sẽ tự mở cho học viên, thường mất 5–10 phút.");
  const dangCat = screen.getByRole("button", { name: "Đang cắt…" }) as HTMLButtonElement;
  assert.equal(dangCat.disabled, true);
  assert.equal(dangCat.getAttribute("aria-busy"), "true");
});

test("cho_cat với mốc NULL: đầu 00:00:00, cuối là độ dài video", async (t) => {
  dung(t, hoSo({ trang_thai: "cho_cat", duyet: { dau_giay: null, cuoi_giay: null, tu_dong: false, duyet_qua: "web", duyet_luc: "2026-12-16T01:13:00.000Z" } }));
  await screen.findByText("Đang cắt");
  coChu("Học viên chưa xem được video này. Đang cắt theo mốc 00:00:00 – 03:10:15, anh duyệt qua trang quản trị lúc 08:13, T4, 16/12/2026.");
});

test("da_mo tự cắt: khung thật và độ lệch, Sửa mốc mở lại hai khối với mốc đã duyệt", async (t) => {
  dung(
    t,
    hoSo({
      trang_thai: "da_mo",
      duyet: { dau_giay: 760, cuoi_giay: 10930, tu_dong: true, duyet_qua: null, duyet_luc: null },
      mo_luc: "2026-12-15T16:52:00.000Z",
      khung_da_cat: [{ part: 1, tu_giay: 758.2, den_giay: 10930.4 }],
    }),
  );
  await screen.findByText("Đã mở");
  coChu("Học viên đang xem bản đã cắt: 00:12:38 – 03:02:10 (sớm hơn mốc 2 giây vì cắt theo khung hình).");
  coChu("Tự cắt theo mốc rõ lúc 23:52, T3, 15/12/2026. Phụ đề và chương đã dời theo mốc mới.");
  assert.ok(screen.queryByRole("textbox") === null, "không được có");
  await userEvent.setup().click(nut("Sửa mốc"));
  assert.deepEqual(oMoc().map((o) => o.value), ["00:12:40", "03:02:10"]);
  assert.ok(nut("Cắt và mở cho học viên"));
  assert.ok(nut("Mở nguyên bản, không cắt"));
});

test("da_mo người duyệt, không lệch: bỏ ngoặc", async (t) => {
  dung(
    t,
    hoSo({
      trang_thai: "da_mo",
      duyet: { dau_giay: 760, cuoi_giay: 10930, tu_dong: false, duyet_qua: "web", duyet_luc: "2026-12-16T01:13:00.000Z" },
      khung_da_cat: [{ part: 1, tu_giay: 760, den_giay: 10930 }],
    }),
  );
  await screen.findByText("Đã mở");
  coChu("Học viên đang xem bản đã cắt: 00:12:40 – 03:02:10.");
  coChu("Anh duyệt qua trang quản trị lúc 08:13, T4, 16/12/2026. Phụ đề và chương đã dời theo mốc mới.");
});

test("da_mo mở nguyên bản sau một lần đã cắt: bản cắt cũ không được tính", async (t) => {
  dung(
    t,
    hoSo({
      trang_thai: "da_mo",
      duyet: { dau_giay: null, cuoi_giay: null, tu_dong: false, duyet_qua: "zalo", duyet_luc: "2026-12-16T01:13:00.000Z" },
      khung_da_cat: [{ part: 1, tu_giay: 758, den_giay: 10930 }],
    }),
  );
  await screen.findByText("Đã mở");
  coChu("Học viên đang xem bản gốc, không cắt.");
  coChu("Anh duyệt qua Zalo lúc 08:13, T4, 16/12/2026.");
  assert.ok(screen.queryByText(/Phụ đề và chương/) === null, "không được có");
});

test("loi_cat: số lần, lý do, không dòng AI, chỉ Thử cắt lại và gửi mốc đã duyệt", async (t) => {
  const api = dung(
    t,
    hoSo({ trang_thai: "loi_cat", attempts: 3, last_error_code: "disk_low", duyet: { dau_giay: 760, cuoi_giay: 10930, tu_dong: false, duyet_qua: "web", duyet_luc: "2026-12-16T01:13:00.000Z" } }),
  );
  await screen.findByText("Cắt lỗi");
  coChu("Cắt lỗi 3 lần nên video vẫn đang giữ, học viên chưa xem được.");
  coChu("Lần cuối: máy chủ không đủ chỗ trống để cắt. Đã nhắn Zalo và báo trên chuông.");
  assert.ok(screen.queryByText(/AI chắc chắn/) === null, "không được có");
  assert.ok(screen.queryByRole("button", { name: "Mở nguyên bản, không cắt" }) === null, "không được có");
  await userEvent.setup().click(nut("Thử cắt lại"));
  await screen.findByText("Đang cắt");
  assert.equal(api.gui()[0]!.url, "/v1/cohort-sessions/501/video-cat/duyet");
  assert.deepEqual(api.gui()[0]!.body, { dau_giay: 760, cuoi_giay: 10930 });
});

test("Sớm/Muộn 5 giây sửa ô mốc, kẹp trong [0, độ dài] và độ dài giữ lại đổi theo", async (t) => {
  dung(t, hoSo());
  await screen.findByText("Chờ duyệt");
  const user = userEvent.setup();
  const dau = screen.getByRole("group", { name: "Bắt đầu học" });
  await user.click(within(dau).getByRole("button", { name: "Sớm 5 giây" }));
  assert.equal(oMoc()[0]!.value, "00:12:35");
  await user.click(within(dau).getByRole("button", { name: "Muộn 5 giây" }));
  await user.click(within(dau).getByRole("button", { name: "Muộn 5 giây" }));
  assert.equal(oMoc()[0]!.value, "00:12:45");
  assert.ok(screen.getByText(/Video giữ lại: 2 giờ 49 phút 25 giây\./));
  await user.clear(oMoc()[0]!);
  await user.type(oMoc()[0]!, "00:00:02");
  await user.click(within(dau).getByRole("button", { name: "Sớm 5 giây" }));
  assert.equal(oMoc()[0]!.value, "00:00:00");
  await user.clear(oMoc()[1]!);
  await user.type(oMoc()[1]!, "03:10:13");
  await user.click(within(screen.getByRole("group", { name: "Kết thúc" })).getByRole("button", { name: "Muộn 5 giây" }));
  assert.equal(oMoc()[1]!.value, "03:10:15");
});

for (const [dau, cuoi, o, chu] of [
  ["00:12:40", "00:12:40", 1, "Mốc kết thúc phải sau mốc bắt đầu"],
  ["00:12:40", "00:13:39", 1, "Phần giữ lại ngắn hơn 1 phút"],
  ["12:40", "03:02:10", 0, "Nhập mốc theo giờ:phút:giây, ví dụ 00:12:40"],
  ["00:12:40", "04:00:00", 1, "Mốc vượt quá độ dài video"],
] as const) {
  test(`mốc ${dau} – ${cuoi}: lỗi dưới ô, không gửi`, async (t) => {
    const api = dung(t, hoSo());
    await screen.findByText("Chờ duyệt");
    const user = userEvent.setup();
    for (const [i, giaTri] of [dau, cuoi].entries()) {
      await user.clear(oMoc()[i]!);
      await user.type(oMoc()[i]!, giaTri);
    }
    await user.click(nut("Cắt và mở cho học viên"));
    const loiO = screen.getByRole("alert");
    assert.equal(loiO.textContent, chu);
    assert.equal(oMoc()[o]!.getAttribute("aria-invalid"), "true");
    assert.ok(oMoc()[o]!.getAttribute("aria-describedby")!.includes(loiO.id));
    assert.equal(api.gui().length, 0);
  });
}

test("Enter trong ô mốc không gửi", async (t) => {
  const api = dung(t, hoSo());
  await screen.findByText("Chờ duyệt");
  await userEvent.setup().type(oMoc()[0]!, "{Enter}");
  assert.equal(api.gui().length, 0);
});

test("thứ tự Tab: ô mốc → Sớm → Muộn → Nghe → … → nút chính", async (t) => {
  dung(t, hoSo());
  await screen.findByText("Chờ duyệt");
  const user = userEvent.setup();
  oMoc()[0]!.focus();
  const thuTu: string[] = [];
  for (let i = 0; i < 8; i += 1) {
    await user.tab();
    const el = document.activeElement as HTMLElement;
    thuTu.push(el.tagName === "INPUT" ? "ô mốc" : el.textContent!);
  }
  const khoi = ["Sớm 5 giây", "Muộn 5 giây", "Nghe 10 giây quanh mốc"];
  assert.deepEqual(thuTu, [...khoi, "ô mốc", ...khoi, "Cắt và mở cho học viên"]);
});

test("Mở nguyên bản: hỏi trước, focus ở nút an toàn, Để sau không gửi, xác nhận gửi { 0, null }", async (t) => {
  const api = dung(t, hoSo());
  await screen.findByText("Chờ duyệt");
  const user = userEvent.setup();
  await user.click(nut("Mở nguyên bản, không cắt"));
  let hop = screen.getByRole("dialog", { name: "Mở nguyên bản, không cắt?" });
  assert.ok(within(hop).getByText("Học viên sẽ nghe cả đoạn trước và sau giờ học."));
  assert.ok(document.activeElement === within(hop).getByRole("button", { name: "Để sau" }), "focus ở nút an toàn");
  await user.click(within(hop).getByRole("button", { name: "Để sau" }));
  assert.ok(screen.queryByRole("dialog") === null, "không được có");
  assert.equal(api.gui().length, 0);
  await user.click(nut("Mở nguyên bản, không cắt"));
  hop = screen.getByRole("dialog");
  await user.click(within(hop).getByRole("button", { name: "Mở nguyên bản" }));
  await screen.findByText("Đang cắt");
  assert.deepEqual(api.gui().map((g) => g.body), [{ dau_giay: 0, cuoi_giay: null }]);
  assert.ok(screen.queryByRole("dialog") === null, "không được có");
});

test("đang gửi: dialog khoá cả hai nút và Escape", async (t) => {
  const api = dung(t, hoSo(), () => new Promise<TraLoi>(() => {}));
  await screen.findByText("Chờ duyệt");
  const user = userEvent.setup();
  await user.click(nut("Mở nguyên bản, không cắt"));
  const hop = screen.getByRole("dialog");
  await user.click(within(hop).getByRole("button", { name: "Mở nguyên bản" }));
  for (const b of within(hop).getAllByRole("button")) assert.equal((b as HTMLButtonElement).disabled, true);
  await user.keyboard("{Escape}");
  assert.ok(screen.getByRole("dialog"));
  assert.equal(api.gui().length, 1);
});

for (const [ten, traLoi, chu] of [
  ["400 con_lai_qua_ngan", loi(400, "VALIDATION_FAILED", { ly_do: "con_lai_qua_ngan" }), "Phần giữ lại ngắn hơn 1 phút."],
  ["409", loi(409, "INVALID_STATE_TRANSITION"), "Video của buổi này vừa đổi trạng thái nên chưa duyệt được. Tải lại trang để xem."],
  ["500", loi(500, "INTERNAL"), "Chưa lưu được. Thử lại."],
] as const) {
  test(`server từ chối (${ten}): Alert đầu thẻ, giữ mốc đã nhập`, async (t) => {
    dung(t, hoSo(), () => traLoi);
    await screen.findByText("Chờ duyệt");
    const user = userEvent.setup();
    await user.clear(oMoc()[0]!);
    await user.type(oMoc()[0]!, "00:20:00");
    await user.click(nut("Cắt và mở cho học viên"));
    const bao = await screen.findByRole("alert");
    assert.equal(bao.textContent, chu);
    assert.equal(oMoc()[0]!.value, "00:20:00");
    assert.equal((nut("Cắt và mở cho học viên") as HTMLButtonElement).disabled, false);
  });
}

test("Nghe 10 giây: phát từ mốc − 5 tới mốc + 5 ngay trong khối, có phụ đề bản gốc", async (t) => {
  const taoUrl = URL.createObjectURL;
  const boUrl = URL.revokeObjectURL;
  const blobs: Blob[] = [];
  URL.createObjectURL = (b) => { blobs.push(b as Blob); return "blob:phu-de"; };
  URL.revokeObjectURL = () => {};
  t.after(() => { URL.createObjectURL = taoUrl; URL.revokeObjectURL = boUrl; });
  const api = dung(t, hoSo());
  await screen.findByText("Chờ duyệt");
  const user = userEvent.setup();
  const dau = screen.getByRole("group", { name: "Bắt đầu học" });
  await user.click(within(dau).getByRole("button", { name: "Nghe 10 giây quanh mốc" }));
  const video = (await within(dau).findByLabelText("Nghe thử quanh mốc bắt đầu học")) as HTMLVideoElement;
  assert.equal(video.getAttribute("src"), "https://r2.test/goc.mp4?k=1");

  let dung_ = 0;
  video.pause = () => { dung_ += 1; };
  video.play = () => Promise.resolve();
  let hienTai = 0;
  Object.defineProperty(video, "currentTime", { get: () => hienTai, set: (v: number) => { hienTai = v; }, configurable: true });
  fireEvent.loadedMetadata(video);
  assert.equal(hienTai, 755);
  hienTai = 764;
  fireEvent.timeUpdate(video);
  assert.equal(dung_, 0);
  hienTai = 765;
  fireEvent.timeUpdate(video);
  hienTai = 766;
  fireEvent.timeUpdate(video);
  assert.equal(dung_, 1);

  await waitFor(() => assert.equal(video.querySelector("track[kind=captions]")?.getAttribute("src"), "blob:phu-de"));
  assert.equal(await blobs[0]!.text(), "WEBVTT\n\n1\n00:12:40.000 --> 00:12:45.000\nBắt đầu nhé.\n");
  await user.click(within(dau).getByRole("button", { name: "Nghe 10 giây quanh mốc" }));
  const phuDe = api.calls.filter((c) => c.url.includes("kind=srt"));
  assert.deepEqual(phuDe.map((c) => c.url), ["/v1/cohort-sessions/501/recording/download?part=1&kind=srt"]);
});

test("URL nghe thử sắp hết hạn: xin URL mới rồi mới phát, không đè mốc đang nhập", async (t) => {
  let lan = 0;
  const api = stubApi(() => {
    lan += 1;
    return ok(hoSo({ nghe_thu: { dau_url: `https://r2.test/goc.mp4?k=${lan}`, cuoi_url: null, expires_at: lan === 1 ? "2000-01-01T00:00:00.000Z" : "2099-01-01T00:00:00.000Z" } }));
  });
  t.after(() => { cleanup(); api.restore(); });
  renderWithRouter(<SessionVideoCat sessionId={501} timeZone={TZ} />);
  await screen.findByText("Chờ duyệt");
  const user = userEvent.setup();
  await user.clear(oMoc()[0]!);
  await user.type(oMoc()[0]!, "00:13:00");
  await user.click(nut("Nghe 10 giây quanh mốc"));
  const video = await screen.findByLabelText("Nghe thử quanh mốc bắt đầu học");
  assert.equal(video.getAttribute("src"), "https://r2.test/goc.mp4?k=2");
  assert.equal(oMoc()[0]!.value, "00:13:00");
});

test("link #video cuộn tới thẻ khi thẻ hiện", async (t) => {
  const goc = window.HTMLElement.prototype.scrollIntoView;
  const cuon: string[] = [];
  window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { cuon.push(this.id); };
  window.location.hash = "#video";
  t.after(() => { window.HTMLElement.prototype.scrollIntoView = goc; window.location.hash = ""; });
  dung(t, hoSo());
  await screen.findByText("Chờ duyệt");
  await waitFor(() => assert.deepEqual(cuon, ["video"]));
});
