import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import { CohortStaffingSection } from "./CohortStaffingSection.js";
import { SessionStaffingForm } from "./SessionStaffingForm.js";
import type { StaffCohortSession } from "@/lib/schemas";
import { cauThieuNhanSu } from "@/lib/staff-session";
import { dangBat, tatCoLyDo } from "../../test/nut-tat.js";

const roster = [
  { user_id: "11", ho_ten: "Nguyễn An", role: "trainer" },
  { user_id: "12", ho_ten: "Trần Bình", role: "assistant" },
  { user_id: "13", ho_ten: "Lê Chi", role: "technician" },
];

function session(over: Partial<StaffCohortSession> = {}): StaffCohortSession {
  return {
    id: 501,
    session_date: "2026-10-12T13:00:00.000Z",
    duration_minutes: 120,
    end_time: "2026-10-12T15:00:00.000Z",
    status: "scheduled",
    is_released: false,
    lesson: { id: 1, order_index: 1, title: "Bài 1" },
    assignment_deadline: null,
    meeting_provider: "zoom",
    meeting_url: null,
    meeting_passcode: null,
    meeting_recording_id: null,
    bai_tap_bat_buoc: true,
    co_bai_tap: false,
    location: null,
    staffing: {
      lead: { user_id: "11", ho_ten: "Nguyễn An" },
      assistant: null,
      technician: null,
      missingLead: false,
      missingAssistant: true,
    },
    ...over,
  };
}

function success(data: unknown) { return { success: true, data }; }
function failure(code: string) { return { success: false, error: { code, message: "…", details: null, correlation_id: "c1" } }; }

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init)) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

test("cảnh báo chỉ dựa vào thiếu nhân sự của TỪNG buổi, không suy từ mặc định lớp", async () => {
  let resolveDefaults!: (defaults: { lead_id: string | null; assistant_id: string | null; technician_id: string | null }) => void;
  const defaultsResponse = new Promise<{ lead_id: string | null; assistant_id: string | null; technician_id: string | null }>((resolve) => { resolveDefaults = resolve; });
  const restore = stubFetch((url) => {
    if (url.endsWith("/staffing-defaults")) return defaultsResponse.then((defaults) => new Response(JSON.stringify(success(defaults)), { headers: { "Content-Type": "application/json" } }));
    throw new Error(`unexpected GET ${url}`);
  });
  try {
    renderWithRouter(<><CohortStaffingSection cohortId="9" roster={roster} canEdit onChanged={() => {}} /><SessionStaffingForm cohortId="9" session={session()} roster={roster} canEdit={false} onChanged={() => {}} /></>);
    assert.ok(screen.getByText("Thiếu Trợ giảng cho buổi này."));
    assert.ok(screen.queryByText("Thiếu Giảng viên chính cho buổi này.") === null, "defaults do not create a per-session warning");
    await act(async () => { resolveDefaults({ lead_id: null, assistant_id: "12", technician_id: "13" }); });
    await waitFor(() => assert.ok(screen.getByLabelText("Giảng viên chính mặc định")));
    assert.ok(screen.getByText("Thiếu Trợ giảng cho buổi này."), "warning remains after defaults load with the opposite implication");
    assert.ok(screen.queryByText("Thiếu Giảng viên chính cho buổi này.") === null, "unassigned default lead does not create a per-session lead warning");
    assert.ok(screen.queryByLabelText("Trợ giảng buổi 1") === null, "người không phải admin chỉ đọc, không có control ghi");
  } finally { restore(); cleanup(); }
});

test("409 khi gán slot → nói rõ slot đã có người hoặc người được chọn đã giữ vai khác", async () => {
  const restore = stubFetch((url, init) => {
    if (url.endsWith("/staff/assistant") && init?.method === "PUT") return new Response(JSON.stringify(failure("SESSION_STAFF_CONFLICT")), { status: 409, headers: { "Content-Type": "application/json" } });
    throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
  });
  try {
    renderWithRouter(<SessionStaffingForm cohortId="9" session={session()} roster={roster} canEdit onChanged={() => {}} />);
    await act(async () => { await userEvent.click(screen.getByLabelText("Trợ giảng buổi 1")); });
    await act(async () => { await userEvent.click(screen.getByRole("option", { name: "Trần Bình" })); });
    await waitFor(() => assert.ok(screen.getByText("Vị trí này đã có người, hoặc người này đã giữ vai khác trong buổi. Tải lại danh sách rồi thử lại.")));
    assert.equal(screen.getByLabelText("Trợ giảng buổi 1").textContent, "Chưa phân công", "409 restores the server value instead of displaying an unsaved selection");
  } finally { restore(); cleanup(); }
});

test("thêm người, áp mặc định và gỡ bị ticket mở đều có luồng phân biệt", async () => {
  let addBody: unknown = null;
  const restore = stubFetch((url, init) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.endsWith("/staffing-defaults")) return json(success({ lead_id: "11", assistant_id: null, technician_id: null }));
    if (url.endsWith("/staff/candidates")) return json(success([{ user_id: "20", ho_ten: "Phạm Dung" }]));
    if (url.endsWith("/trainers") && init?.method === "POST") { addBody = JSON.parse(String(init.body)); return json(success({ created: true }), 201); }
    if (url.endsWith("/staffing-defaults/apply")) return json(success({ applied: 2 }));
    if (url.endsWith("/trainers/11") && init?.method === "DELETE") return json(failure("STAFF_HAS_OPEN_ESCALATIONS"), 409);
    throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
  });
  let changed = 0;
  try {
    renderWithRouter(<CohortStaffingSection cohortId="9" roster={roster} canEdit onChanged={() => { changed += 1; }} />);
    await waitFor(() => assert.ok(screen.getByText("Nguyễn An")));
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Thêm người vào lớp" })); });
    tatCoLyDo(screen.getByRole("button", { name: "Thêm vào lớp" }), "Chọn người cần thêm để thêm vào lớp.");
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Thêm vào lớp" })); });
    assert.equal(addBody, null, "chưa chọn người thì bấm không gửi gì");
    await act(async () => { await userEvent.click(screen.getByLabelText("Người cần thêm")); });
    await act(async () => { await userEvent.click(screen.getByRole("option", { name: "Phạm Dung" })); });
    dangBat(screen.getByRole("button", { name: "Thêm vào lớp" }));
    assert.equal(screen.queryAllByText("Chọn người cần thêm để thêm vào lớp.").length, 0);
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Thêm vào lớp" })); });
    await waitFor(() => assert.deepEqual(addBody, { trainer_id: "20", role: "trainer" }));
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Lưu và áp cho các buổi" })); });
    await waitFor(() => assert.ok(screen.getByText("Đã áp mặc định vào 2 vị trí còn trống.")));
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Gỡ Nguyễn An khỏi lớp" })); });
    const hop = screen.getByRole("dialog", { name: "Gỡ Nguyễn An khỏi lớp?" });
    assert.equal(hop.getAttribute("aria-modal"), "true");
    assert.ok(within(hop).getByText("Chỉ các buổi đã lên lịch trong tương lai sẽ mất người này; các buổi đã qua, đang diễn ra, đã hoàn tất hoặc đã huỷ được giữ nguyên. Mặc định của lớp đang trỏ tới người này sẽ được xoá. Không thể gỡ khi người này còn ticket hỗ trợ đang mở trong lớp này."));
    await act(async () => { await userEvent.click(within(hop).getByRole("button", { name: "Xác nhận gỡ" })); });
    // Lỗi hiện TRONG hộp, hộp vẫn mở để người bấm đọc lý do.
    await waitFor(() => assert.ok(within(screen.getByRole("dialog")).getByText("Chưa thể gỡ vì người này còn ticket hỗ trợ đang mở trong lớp này. Hãy chuyển ticket trước.")));
    assert.equal(changed, 2);
  } finally { restore(); cleanup(); }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Ghi lại từng lệnh PUT/POST của "Lưu và áp", theo đúng thứ tự gọi. */
function stubLuuVaAp(opts: { put: "ok" | "loi"; post: Array<"ok" | "loi"> }) {
  const lenh: string[] = [];
  let postLanThu = 0;
  const restore = stubFetch((url, init) => {
    const method = init?.method ?? "GET";
    if (url.endsWith("/staffing-defaults/apply") && method === "POST") {
      lenh.push("POST");
      const ketQua = opts.post[Math.min(postLanThu, opts.post.length - 1)];
      postLanThu += 1;
      return ketQua === "ok" ? json(success({ applied: 5 })) : json(failure("INTERNAL"), 500);
    }
    if (url.endsWith("/staffing-defaults") && method === "PUT") {
      lenh.push("PUT");
      return opts.put === "ok" ? json(success({ lead_id: "11", assistant_id: null, technician_id: null })) : json(failure("INTERNAL"), 500);
    }
    if (url.endsWith("/staffing-defaults")) return json(success({ lead_id: "11", assistant_id: null, technician_id: null }));
    throw new Error(`unexpected ${method} ${url}`);
  });
  return { lenh, restore };
}

const BA_BUOI = [
  session({ id: 1, lesson: { id: 1, order_index: 1, title: "Bài 1" } }),
  session({ id: 2, lesson: { id: 2, order_index: 2, title: "Bài 2" } }),
  session({ id: 3, lesson: { id: 3, order_index: 3, title: "Bài 3" } }),
  session({ id: 4, status: "cancelled", lesson: { id: 4, order_index: 4, title: "Bài 4" } }),
];

const thieuTro = { lead: { user_id: "11", ho_ten: "Nguyễn An" }, assistant: null, technician: null, missingLead: false, missingAssistant: true };
const thieuCaHai = { lead: null, assistant: null, technician: null, missingLead: true, missingAssistant: true };
const dayDu = { lead: { user_id: "11", ho_ten: "Nguyễn An" }, assistant: { user_id: "12", ho_ten: "Trần Bình" }, technician: null, missingLead: false, missingAssistant: false };

/** Một buổi huỷ (thiếu cả hai vai) + ba buổi chưa huỷ (hai thiếu Trợ giảng, một đủ). */
const MOT_HUY_BA_CHUA_HUY = [
  session({ id: 11, status: "cancelled", staffing: thieuCaHai, lesson: { id: 11, order_index: 1, title: "Bài 1" } }),
  session({ id: 12, staffing: thieuTro, lesson: { id: 12, order_index: 2, title: "Bài 2" } }),
  session({ id: 13, staffing: thieuTro, lesson: { id: 13, order_index: 3, title: "Bài 3" } }),
  session({ id: 14, staffing: dayDu, lesson: { id: 14, order_index: 4, title: "Bài 4" } }),
];

test("cùng một bộ buổi: câu 'Thiếu nhân sự' đếm 3 buổi chưa huỷ và nút nói 'áp cho 3 buổi'", async () => {
  assert.equal(cauThieuNhanSu(MOT_HUY_BA_CHUA_HUY), "2 trong 3 buổi chưa có Trợ giảng.");
  const { restore } = stubLuuVaAp({ put: "ok", post: ["ok"] });
  try {
    renderWithRouter(<CohortStaffingSection cohortId="9" roster={roster} canEdit sessions={MOT_HUY_BA_CHUA_HUY} onChanged={() => {}} />);
    await waitFor(() => assert.ok(screen.getByLabelText("Giảng viên chính mặc định")));
    assert.match(screen.getByRole("button", { name: "Lưu và áp cho 3 buổi" }).className, /\bsm:w-auto\b/, "nút cỡ lg từ sm không kéo rộng cả thẻ");
  } finally { restore(); cleanup(); }
});

async function bamLuuVaAp(ten: string) {
  await waitFor(() => assert.ok(screen.getByLabelText("Giảng viên chính mặc định")));
  await act(async () => { await userEvent.click(screen.getByRole("button", { name: ten })); });
}

test("Lưu và áp: nhãn đếm đúng số buổi chưa huỷ; lưu OK + áp OK ⇒ PUT rồi POST, mỗi lệnh một lần", async () => {
  const { lenh, restore } = stubLuuVaAp({ put: "ok", post: ["ok"] });
  let changed = 0;
  try {
    renderWithRouter(<CohortStaffingSection cohortId="9" roster={roster} canEdit sessions={BA_BUOI} onChanged={() => { changed += 1; }} />);
    await bamLuuVaAp("Lưu và áp cho 3 buổi");
    await waitFor(() => assert.ok(screen.getByText("Đã áp mặc định vào 5 vị trí còn trống.")));
    assert.deepEqual(lenh, ["PUT", "POST"]);
    assert.equal(changed, 1);
    assert.ok(screen.queryByRole("button", { name: "Thử áp lại" }) === null);
    assert.ok(screen.getByText("Chỉ áp cho buổi chưa phân công riêng. Buổi đã phân công riêng giữ nguyên."));
  } finally { restore(); cleanup(); }
});

test("Lưu và áp: lưu OK nhưng áp lỗi ⇒ báo 'Đã lưu mặc định, chưa áp được…'; Thử áp lại chỉ gọi lại POST", async () => {
  const { lenh, restore } = stubLuuVaAp({ put: "ok", post: ["loi", "ok"] });
  let changed = 0;
  try {
    renderWithRouter(<CohortStaffingSection cohortId="9" roster={roster} canEdit sessions={BA_BUOI} onChanged={() => { changed += 1; }} />);
    await bamLuuVaAp("Lưu và áp cho 3 buổi");
    await waitFor(() => assert.ok(screen.getByText("Đã lưu mặc định, chưa áp được cho các buổi.")));
    assert.deepEqual(lenh, ["PUT", "POST"]);
    assert.equal(changed, 0, "áp chưa được ⇒ chưa báo màn tải lại");
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Thử áp lại" })); });
    await waitFor(() => assert.ok(screen.getByText("Đã áp mặc định vào 5 vị trí còn trống.")));
    assert.deepEqual(lenh, ["PUT", "POST", "POST"], "thử lại KHÔNG lưu lần nữa");
    assert.equal(changed, 1);
    assert.ok(screen.queryByRole("button", { name: "Thử áp lại" }) === null);
  } finally { restore(); cleanup(); }
});

test("Lưu và áp: lưu lỗi ⇒ không gọi POST, báo lỗi lưu, không có nút Thử áp lại", async () => {
  const { lenh, restore } = stubLuuVaAp({ put: "loi", post: ["ok"] });
  try {
    renderWithRouter(<CohortStaffingSection cohortId="9" roster={roster} canEdit sessions={BA_BUOI} onChanged={() => {}} />);
    await bamLuuVaAp("Lưu và áp cho 3 buổi");
    await waitFor(() => assert.ok(screen.getByText("Chưa lưu được mặc định nhân sự — hãy thử lại.")));
    assert.deepEqual(lenh, ["PUT"]);
    assert.ok(screen.queryByRole("button", { name: "Thử áp lại" }) === null);
    assert.ok(screen.queryByText(/Đã lưu mặc định, chưa áp được/) === null);
  } finally { restore(); cleanup(); }
});

test("Bước 2: bốn buổi đầu + 'Xem thêm N buổi →'; mỗi buổi là dòng 'ngày · Chưa phân công', bấm mở ô phân công của buổi đó", async () => {
  const nhieuBuoi = Array.from({ length: 6 }, (_, i) =>
    session({
      id: 600 + i,
      lesson: { id: 60 + i, order_index: i + 1, title: `Chủ đề ${i + 1}` },
      staffing: { lead: null, assistant: null, technician: null, missingLead: true, missingAssistant: true },
    }));
  const restore = stubFetch((url) => {
    if (url.endsWith("/staffing-defaults")) return json(success({ lead_id: null, assistant_id: null, technician_id: null }));
    throw new Error(`unexpected GET ${url}`);
  });
  try {
    renderWithRouter(<CohortStaffingSection cohortId="9" roster={roster} canEdit sessions={nhieuBuoi} timeZone="Asia/Ho_Chi_Minh" onChanged={() => {}} />);
    const the = screen.getByRole("heading", { level: 2, name: "Phân công riêng từng buổi" }).closest("section") as HTMLElement;
    assert.ok(within(the).getByText("Bước 2 · Tuỳ chọn"));
    const hang = within(the).getAllByRole("button", { expanded: false });
    assert.equal(hang.length, 4);
    assert.match(hang[0]!.textContent ?? "", /Buổi 1 · Chủ đề 1.*T2, 12\/10(\/\d{4})? · Chưa phân công/);
    assert.ok(within(the).queryByLabelText("Trợ giảng buổi 1") === null, "ô phân công chỉ hiện khi mở buổi");
    await act(async () => { await userEvent.click(hang[0]!); });
    assert.ok(within(the).getByLabelText("Trợ giảng buổi 1"));
    await act(async () => { await userEvent.click(within(the).getByRole("button", { name: "Xem thêm 2 buổi →" })); });
    assert.equal(within(the).getAllByRole("button", { expanded: false }).filter((b) => b.getAttribute("aria-haspopup") === null).length, 5, "6 buổi, một buổi đang mở (không tính ba ô chọn nhân sự)");
    assert.ok(within(the).queryByRole("button", { name: /Xem thêm/ }) === null);
  } finally { restore(); cleanup(); }
});

test("Bước 2: khung xám của panel nằm ở chỗ gọi (CohortStaffingSection), form bên trong không mang khung", async () => {
  const restore = stubFetch((url) => {
    if (url.endsWith("/staffing-defaults")) return new Response(JSON.stringify(success({ lead_id: null, assistant_id: null, technician_id: null })), { headers: { "Content-Type": "application/json" } });
    throw new Error(`unexpected GET ${url}`);
  });
  try {
    renderWithRouter(<CohortStaffingSection cohortId="9" roster={roster} canEdit onChanged={() => {}} sessions={[session()]} timeZone="Asia/Ho_Chi_Minh" />);
    const the = screen.getByRole("heading", { level: 2, name: "Phân công riêng từng buổi" }).closest("section") as HTMLElement;
    await act(async () => { await userEvent.click(within(the).getAllByRole("button", { expanded: false })[0]!); });
    const form = screen.getByLabelText("Nhân sự buổi 1");
    const khung = form.parentElement;
    assert.ok(khung !== null);
    assert.match(khung.className, /(^|\s)bg-muted(\s|$)/, "khung xám ở chỗ gọi");
    assert.match(khung.className, /(^|\s)p-3(\s|$)/);
    assert.match(khung.className, /rounded-\[var\(--radius\)\]/);
    assert.equal(form.className, "", "form không tự mang khung");
  } finally { restore(); cleanup(); }
});

test("gỡ khỏi lớp: hộp xác nhận nhận focus, Escape đóng mà không gọi API, focus về nút Gỡ", async () => {
  let deletes = 0;
  const restore = stubFetch((url, init) => {
    if (url.endsWith("/staffing-defaults")) return json(success({ lead_id: null, assistant_id: null, technician_id: null }));
    if (init?.method === "DELETE") { deletes += 1; return json(success({ removed: true })); }
    throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
  });
  try {
    renderWithRouter(<CohortStaffingSection cohortId="9" roster={roster} canEdit onChanged={() => {}} />);
    const nut = await screen.findByRole("button", { name: "Gỡ Trần Bình khỏi lớp" });
    await act(async () => { await userEvent.click(nut); });
    const hop = screen.getByRole("dialog", { name: "Gỡ Trần Bình khỏi lớp?" });
    assert.ok(hop.contains(document.activeElement), "mở hộp thì focus phải vào trong hộp");
    await act(async () => { await userEvent.keyboard("{Escape}"); });
    assert.equal(screen.queryAllByRole("dialog").length, 0);
    assert.ok(document.activeElement === nut, "đóng hộp thì focus về nút đã mở");
    assert.equal(deletes, 0);
  } finally { restore(); cleanup(); }
});

test("thẻ Nhân sự buổi: ba ô chọn người (kể cả 'Chưa phân công') cao 48 theo Figma Input 244:1718", async () => {
  const restore = stubFetch((url) => {
    throw new Error(`unexpected GET ${url}`);
  });
  try {
    renderWithRouter(<SessionStaffingForm cohortId="9" session={session()} roster={roster} canEdit onChanged={() => {}} />);
    const o = ["Giảng viên chính buổi 1", "Trợ giảng buổi 1", "Kỹ thuật buổi 1"].map((ten) => screen.getByLabelText(ten));
    for (const nut of o) {
      assert.ok(nut.classList.contains("min-h-[var(--hnca-control-md)]"), "ô nhân sự buổi cao 48");
      assert.ok(!nut.classList.contains("min-h-11"), "không còn 44 (twMerge nhường lớp sau)");
    }
  } finally { restore(); cleanup(); }
});
