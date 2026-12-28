import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { dangBat, tatCoLyDo } from "../../test/nut-tat.js";
import { renderInShell, type RouterCalls } from "../../test/kit.js";
import { layThongBaoGanLop } from "./gan-lop-thong-bao.js";
import { StaffGanLopScreen } from "./StaffGanLopScreen.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const ZALO = "https://zalo.me/g/abc";

function lop(id: string, over: Record<string, unknown> = {}) {
  return {
    id, code: `L${id}`, title: `Lớp ${id}`, status: "enrollment_open", start_date: "2026-10-30", end_date: null,
    timezone: "Asia/Ho_Chi_Minh", capacity: 30, enrolled_count: 18, my_role: "admin", delivery_mode: "live",
    self_paced_pace_days: null, zalo_group_invite_url: ZALO, ...over,
  };
}

function nguoi(over: Record<string, unknown> = {}) {
  return { user_id: "7", ho_ten: "Nguyễn Văn An", email: "an@example.test", sdt: null, last_enrollment: null, ...over };
}

interface Call { url: string; method: string; body: unknown }

interface Stub {
  roles?: readonly string[];
  learners?: unknown[];
  cohorts?: unknown[];
  /** Phản hồi lệnh gán; mặc định 201 mới. */
  command?: { status: number; code?: string; data?: Record<string, unknown> };
  /** Giữ lệnh gán treo tới khi gọi `release()`. */
  hold?: boolean;
}

function stub(options: Stub = {}) {
  const calls: Call[] = [];
  let release = () => {};
  const held = options.hold ? new Promise<void>((resolve) => { release = resolve; }) : null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    if (url === "/v1/me") {
      return json({ success: true, data: { id: 1, email: "admin@example.test", ho_ten: "Admin", avatar_url: null, sdt: null, roles: options.roles ?? ["academic_admin"] } });
    }
    if (url.startsWith("/v1/admin/learners-without-class")) return json({ success: true, next_cursor: null, data: options.learners ?? [nguoi()] });
    if (url.startsWith("/v1/staff/cohorts")) return json({ success: true, next_cursor: null, data: options.cohorts ?? [lop("1")] });
    const m = /^\/v1\/cohorts\/([^/]+)\/enrollments\/existing-user$/.exec(url);
    if (m !== null && method === "POST") {
      if (held !== null) await held;
      const command = options.command ?? { status: 201 };
      if (command.status >= 400) {
        return json({ success: false, error: { code: command.code ?? "E", message: "…", details: null, correlation_id: "c" } }, command.status);
      }
      return json({
        success: true,
        data: { id: "90", user_id: "7", cohort_id: m[1], status: "active", activated_at: "2026-10-26T01:00:00.000Z", reopened: false, previous_status: null, ...command.data },
      }, command.status);
    }
    return json({ success: false }, 404);
  }) as typeof fetch;
  return { calls, release: () => release() };
}

const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST");

async function mo(userId = "7"): Promise<RouterCalls> {
  window.sessionStorage.clear();
  let router!: RouterCalls;
  await act(async () => { router = renderInShell(<StaffGanLopScreen userId={userId} />); });
  return router;
}

const NUT_GAN = (ten: string | RegExp) => screen.getByRole("button", { name: ten });
const radio = (ten: RegExp) => screen.getByRole("radio", { name: ten }) as HTMLInputElement;

test("chỉ liệt kê lớp enrollment_open / upcoming / in_progress; thẻ đầu trang đúng mẫu", async () => {
  stub({
    cohorts: [
      lop("1", { status: "enrollment_open" }),
      lop("2", { status: "upcoming" }),
      lop("3", { status: "in_progress" }),
      lop("4", { status: "draft" }),
      lop("5", { status: "completed" }),
      lop("6", { status: "archived" }),
    ],
  });
  await mo();
  await waitFor(() => assert.ok(screen.getByRole("radio", { name: /L1 · Lớp 1/ })));
  assert.deepEqual(screen.getAllByRole("radio").map((r) => (r as HTMLInputElement).value), ["1", "2", "3"]);

  const h1 = screen.getByRole("heading", { level: 1 });
  assert.equal(h1.textContent, "Gán lớp");
  assert.ok(h1.closest(".hn-vao-khoi") !== null, "nhánh ready mờ vào bằng ReadyMain");
  const the = h1.closest("section") as HTMLElement;
  assert.equal(within(the).getByRole("link", { name: "← Học viên chưa có lớp" }).getAttribute("href"), "/quan-tri/hoc-vien/chua-co-lop");
  assert.ok(within(the).getByText("Nguyễn Văn An · an@example.test"));
  assert.ok(screen.getByText("Chỉ hiện lớp đang mở đăng ký, sắp khai giảng hoặc đang học."));
  assert.deepEqual(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent), ["Chọn lớp", "Sau khi gán"]);
});

test("mỗi lớp: mã · tên, ngày khai giảng + chỗ, chip trạng thái; vùng chạm ≥ 44", async () => {
  stub({ cohorts: [lop("1", { code: "CB-K02", title: "Cơ bản — Lớp 2", capacity: 30, enrolled_count: 18 })] });
  await mo();
  const r = await waitFor(() => radio(/CB-K02 · Cơ bản — Lớp 2/));
  const nhan = r.closest("label") as HTMLElement;
  assert.match(nhan.textContent ?? "", /Khai giảng T6, 30\/10(\/2026)? · 18\/30 chỗ/);
  assert.ok(within(nhan).getByText("Đang mở đăng ký"));
  assert.ok(nhan.className.split(/\s+/).includes("min-h-11"));
});

test("lớp đã đủ chỗ: radio disabled + 'Lớp đã đủ sĩ số.' + chip 'Đã đủ chỗ'", async () => {
  stub({ cohorts: [lop("1"), lop("3", { code: "CB-K03", capacity: 30, enrolled_count: 30 })] });
  await mo();
  const r = await waitFor(() => radio(/CB-K03/));
  assert.equal(r.disabled, true);
  const o = r.closest("li") as HTMLElement;
  assert.ok(within(o).getByText("Lớp đã đủ sĩ số."));
  assert.ok(within(o).getByText("Đã đủ chỗ"));
  assert.equal(radio(/L1 · /).disabled, false);
});

test("lớp thiếu link nhóm Zalo (null, vắng, rỗng): radio disabled + lý do + link tới trang lớp", async () => {
  stub({
    cohorts: [
      lop("1", { code: "A-NULL", zalo_group_invite_url: null }),
      lop("2", { code: "B-VANG", zalo_group_invite_url: undefined }),
      lop("3", { code: "C-RONG", zalo_group_invite_url: "  " }),
    ],
  });
  await mo();
  await waitFor(() => assert.equal(screen.getAllByRole("radio").length, 3));
  for (const [ma, id] of [["A-NULL", "1"], ["B-VANG", "2"], ["C-RONG", "3"]] as const) {
    const r = radio(new RegExp(ma));
    assert.equal(r.disabled, true, ma);
    const o = r.closest("li") as HTMLElement;
    assert.match(o.textContent ?? "", /Lớp chưa có link nhóm Zalo — thêm ở trang lớp trước\./);
    assert.equal(within(o).getByRole("link", { name: "trang lớp" }).getAttribute("href"), `/quan-tri/${id}`);
  }
});

test("nút Gán tắt kèm lý do khi chưa chọn; chọn lớp ⇒ nhãn 'Gán vào <mã>' và bấm được; lớp mờ không chọn được", async () => {
  stub({ cohorts: [lop("1", { code: "CB-K02" }), lop("3", { code: "CB-K03", enrolled_count: 30 })] });
  await mo();
  await waitFor(() => assert.ok(radio(/CB-K02/)));
  const truoc = NUT_GAN("Gán vào lớp") as HTMLButtonElement;
  tatCoLyDo(truoc, 'Chọn một lớp ở thẻ "Chọn lớp" để gán.');
  assert.ok(screen.getByText(/Học viên vào lớp ngay \(ghi danh "đang học"\), nhận email vào học và lời mời nhóm Zalo của lớp\. Không gỡ được bằng nút trên web\./));

  await userEvent.click(radio(/CB-K03/));
  assert.equal(radio(/CB-K03/).checked, false, "lớp đủ chỗ không chọn được");
  tatCoLyDo(NUT_GAN("Gán vào lớp") as HTMLElement, 'Chọn một lớp ở thẻ "Chọn lớp" để gán.');

  await userEvent.click(radio(/CB-K02/));
  assert.equal(radio(/CB-K02/).checked, true);
  dangBat(NUT_GAN("Gán vào CB-K02") as HTMLElement);
  assert.equal(screen.queryAllByText('Chọn một lớp ở thẻ "Chọn lớp" để gán.').length, 0, "đã chọn lớp thì câu lý do biến mất");
  assert.equal(screen.getByRole("link", { name: "Huỷ" }).getAttribute("href"), "/quan-tri/hoc-vien/chua-co-lop");
});

test("hai nút cỡ lg: full-width ở 390, từ sm thôi kéo rộng và xếp ngang trong một hàng", async () => {
  stub({ cohorts: [lop("1", { code: "CB-K02" })] });
  await mo();
  await waitFor(() => assert.ok(radio(/CB-K02/)));
  const gan = NUT_GAN("Gán vào lớp");
  const huy = screen.getByRole("link", { name: "Huỷ" });
  assert.match(gan.className, /\bsm:w-auto\b/);
  assert.match(huy.className, /\bsm:w-auto\b/);
  assert.equal(gan.parentElement, huy.parentElement, "hai nút chung một hàng");
  assert.match(gan.parentElement!.className, /\bsm:flex-row\b/);
});

test("bấm Gán: gọi đúng một POST tới đúng lớp với đúng user_id, rồi về danh sách kèm banner 'Đã gán'", async () => {
  const { calls } = stub({ cohorts: [lop("1", { code: "CB-K01" }), lop("2", { code: "CB-K02" })] });
  const router = await mo();
  await waitFor(() => assert.ok(radio(/CB-K02/)));
  await userEvent.click(radio(/CB-K02/));
  await userEvent.click(NUT_GAN("Gán vào CB-K02"));
  await waitFor(() => assert.deepEqual(router.pushed, ["/quan-tri/hoc-vien/chua-co-lop"]));
  assert.deepEqual(posts(calls).map((c) => [c.url, c.body]), [["/v1/cohorts/2/enrollments/existing-user", { user_id: "7" }]]);
  assert.deepEqual(layThongBaoGanLop(), { ten: "Nguyễn Văn An", maLop: "CB-K02", moLai: false });
});

test("người khác ⇒ user_id của người đó (không lấy cứng)", async () => {
  const { calls } = stub({ learners: [nguoi({ user_id: "7" }), nguoi({ user_id: "42", ho_ten: "Trần Thị Bình" })] });
  await mo("42");
  await waitFor(() => assert.ok(screen.getByText(/Trần Thị Bình · an@example.test/)));
  await userEvent.click(radio(/L1/));
  await userEvent.click(NUT_GAN("Gán vào L1"));
  await waitFor(() => assert.equal(posts(calls).length, 1));
  assert.deepEqual(posts(calls)[0]?.body, { user_id: "42" });
});

test("mở lại ghi danh cũ: câu phụ ở lớp khớp; thành công ⇒ banner 'Đã mở lại …'", async () => {
  const { calls } = stub({
    learners: [nguoi({ last_enrollment: { cohort_id: "2", cohort_code: "L2", status: "withdrawn" } })],
    cohorts: [lop("1"), lop("2", { code: "CB-K02" })],
    command: { status: 200, data: { reopened: true, previous_status: "withdrawn" } },
  });
  const router = await mo();
  await waitFor(() => assert.ok(radio(/CB-K02/)));
  assert.ok(within(radio(/CB-K02/).closest("li") as HTMLElement).getByText("Mở lại ghi danh cũ (Đã rút)"));
  assert.ok(within(radio(/L1 · /).closest("li") as HTMLElement).queryByText(/Mở lại ghi danh cũ/) === null, "lớp khác không có câu này");
  await userEvent.click(radio(/CB-K02/));
  await userEvent.click(NUT_GAN("Gán vào CB-K02"));
  await waitFor(() => assert.equal(router.pushed.length, 1));
  assert.equal(posts(calls).length, 1);
  assert.deepEqual(layThongBaoGanLop(), { ten: "Nguyễn Văn An", maLop: "CB-K02", moLai: true });
});

test("chống bấm đôi: đang chờ máy chủ thì bấm tiếp không gọi lần hai, nút disabled", async () => {
  const { calls, release } = stub({ hold: true });
  const router = await mo();
  await waitFor(() => assert.ok(radio(/L1/)));
  await userEvent.click(radio(/L1/));
  const nut = NUT_GAN("Gán vào L1");
  await userEvent.click(nut);
  await waitFor(() => assert.equal(posts(calls).length, 1));
  const dang = NUT_GAN("Đang gán…") as HTMLButtonElement;
  await userEvent.click(dang);
  await userEvent.click(dang);
  assert.equal(posts(calls).length, 1, "bấm đôi khi đang chờ không gọi lần hai");
  assert.equal(dang.disabled, true);
  assert.ok(radio(/L1/).matches(":disabled"), "đang chờ thì không đổi lớp (fieldset disabled)");
  await act(async () => { release(); });
  await waitFor(() => assert.equal(router.pushed.length, 1));
  assert.equal(posts(calls).length, 1);
});

const LOI: ReadonlyArray<{ status: number; code: string; khop: RegExp }> = [
  { status: 404, code: "COHORT_NOT_FOUND", khop: /Không tìm thấy lớp này/ },
  { status: 404, code: "USER_NOT_FOUND", khop: /Không tìm thấy học viên này/ },
  { status: 409, code: "COHORT_NOT_ACCEPTING", khop: /không còn nhận ghi danh/ },
  { status: 409, code: "COHORT_MISSING_ZALO_GROUP", khop: /Lớp chưa có link nhóm Zalo — thêm ở trang lớp trước, rồi gán lại\./ },
  { status: 409, code: "COHORT_FULL", khop: /Lớp vừa đủ sĩ số — chọn lớp khác\./ },
  { status: 409, code: "ALREADY_ENROLLED", khop: /đã ở trong lớp này rồi/ },
  { status: 409, code: "ENROLLMENT_NOT_REOPENABLE", khop: /không mở lại được — chọn lớp khác\./ },
  { status: 409, code: "INVALID_STATE_TRANSITION", khop: /vừa đổi trạng thái ở nơi khác/ },
  { status: 500, code: "INTERNAL", khop: /Lỗi từ hệ thống, chưa gán được — thử lại\./ },
  { status: 403, code: "FORBIDDEN", khop: /không có quyền mở màn quản trị/ },
];

for (const ca of LOI) {
  test(`lỗi ${ca.status} ${ca.code}: câu tiếng Việt riêng, không điều hướng, không banner, nút bấm lại được`, async () => {
    const { calls } = stub({ command: { status: ca.status, code: ca.code } });
    const router = await mo();
    await waitFor(() => assert.ok(radio(/L1/)));
    await userEvent.click(radio(/L1/));
    await userEvent.click(NUT_GAN("Gán vào L1"));
    const alert = await waitFor(() => screen.getByRole("alert"));
    assert.match(alert.textContent ?? "", ca.khop);
    assert.deepEqual(router.pushed, []);
    assert.deepEqual(router.replaced, []);
    assert.equal(layThongBaoGanLop(), null);
    assert.equal(posts(calls).length, 1);
    assert.equal((NUT_GAN("Gán vào L1") as HTMLButtonElement).disabled, false, "thử lại được");
  });
}

test("ghi danh cũ ở lớp này không mở lại được (bảo lưu / hoàn tiền / học xong / chuyển lớp): radio disabled + lý do, lớp khác vẫn chọn được", async () => {
  for (const [status, cau] of [["deferred", "đang bảo lưu"], ["refunded", "đã hoàn tiền"], ["completed", "đã học xong"], ["transferred", "đã chuyển lớp"]] as const) {
    stub({
      learners: [nguoi({ last_enrollment: { cohort_id: "2", cohort_code: "L2", status } })],
      cohorts: [lop("1"), lop("2")],
    });
    await mo();
    const r = await waitFor(() => radio(/L2 · /));
    assert.equal(r.disabled, true, status);
    const o = r.closest("li") as HTMLElement;
    assert.ok(within(o).getByText(`Ghi danh cũ ở lớp này ${cau} nên không mở lại được.`), status);
    assert.ok(within(o).queryByText(/Mở lại ghi danh cũ/) === null, status);
    assert.equal(radio(/L1 · /).disabled, false, status);
    cleanup();
  }
});

test("suspended ở lớp đã đủ chỗ: vẫn chọn được (suất đã tính trong sĩ số), có câu 'Mở lại ghi danh cũ'", async () => {
  stub({
    learners: [nguoi({ last_enrollment: { cohort_id: "2", cohort_code: "L2", status: "suspended" } })],
    cohorts: [lop("2", { capacity: 30, enrolled_count: 30 })],
  });
  await mo();
  const r = await waitFor(() => radio(/L2 · /));
  assert.equal(r.disabled, false);
  const o = r.closest("li") as HTMLElement;
  assert.ok(within(o).queryByText("Lớp đã đủ sĩ số.") === null);
  assert.ok(within(o).getByText(/^Mở lại ghi danh cũ \(/));
});

test("ENROLLMENT_NOT_REOPENABLE từ máy chủ (dữ liệu đổi sau khi tải): nêu lý do theo trạng thái cũ nếu biết, không thì câu chung", async () => {
  const { ganLopErrorMessage } = await import("../../lib/messages.js");
  assert.match(ganLopErrorMessage("ENROLLMENT_NOT_REOPENABLE", "deferred"), /đang bảo lưu nên không mở lại được/);
  assert.match(ganLopErrorMessage("ENROLLMENT_NOT_REOPENABLE", "refunded"), /đã hoàn tiền nên không mở lại được/);
  assert.match(ganLopErrorMessage("ENROLLMENT_NOT_REOPENABLE", null), /không mở lại được — chọn lớp khác/);
});

test("người không còn trong danh sách (đã có lớp) ⇒ báo và link về danh sách, không có lệnh gán", async () => {
  const { calls } = stub({ learners: [nguoi({ user_id: "9" })] });
  await mo("7");
  await waitFor(() => assert.ok(screen.getByText("Học viên này không còn trong danh sách chưa có lớp")));
  assert.equal(screen.getByRole("link", { name: "Về danh sách" }).getAttribute("href"), "/quan-tri/hoc-vien/chua-co-lop");
  assert.equal(screen.queryAllByRole("radio").length, 0);
  assert.equal(posts(calls).length, 0);
});

test("không có lớp nào nhận ghi danh ⇒ EmptyState, nút Gán disabled", async () => {
  stub({ cohorts: [lop("1", { status: "completed" })] });
  await mo();
  await waitFor(() => assert.ok(screen.getByText("Chưa có lớp nào nhận ghi danh")));
  assert.equal((NUT_GAN("Gán vào lớp") as HTMLButtonElement).disabled, true);
  assert.equal(screen.queryAllByText('Chọn một lớp ở thẻ "Chọn lớp" để gán.').length, 0, "không có lớp thì EmptyState đã nói, không thêm câu");
});

test("không phải quản trị ⇒ 403 ngay, không tải danh sách", async () => {
  const { calls } = stub({ roles: ["trainer"] });
  await mo();
  await waitFor(() => assert.ok(screen.getByText(/không có quyền mở màn quản trị/)));
  assert.equal(calls.filter((c) => c.url.startsWith("/v1/admin/learners-without-class") || c.url.startsWith("/v1/staff/cohorts")).length, 0);
  assert.equal(screen.queryAllByRole("radio").length, 0);
});
