import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../test/kit.js";
import { getLearnersWithoutClass } from "../../lib/api.js";
import { datThongBaoGanLop } from "./gan-lop-thong-bao.js";
import { StaffHocVienChuaCoLopScreen } from "./StaffHocVienChuaCoLopScreen.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function learner(id: string, over: Record<string, unknown> = {}) {
  return { user_id: id, ho_ten: `Học viên ${id}`, email: `hv${id}@example.test`, sdt: null, last_enrollment: null, ...over };
}

interface Stub {
  roles?: readonly string[];
  /** Mỗi phần tử là một trang; trang sau được gọi bằng cursor "c<n>". */
  pages?: unknown[][];
  listStatus?: number;
}

function stub(options: Stub = {}) {
  const calls: string[] = [];
  const pages = options.pages ?? [[]];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === "/v1/me") {
      return json({ success: true, data: { id: 1, email: "admin@example.test", ho_ten: "Admin", avatar_url: null, sdt: null, roles: options.roles ?? ["academic_admin"] } });
    }
    if (url.startsWith("/v1/admin/learners-without-class")) {
      if ((options.listStatus ?? 200) !== 200) {
        return json({ success: false, error: { code: "E", message: "…", details: null, correlation_id: "c" } }, options.listStatus);
      }
      const cursor = new URL(url, "http://x").searchParams.get("cursor");
      const index = cursor === null ? 0 : Number(cursor.slice(1));
      return json({ success: true, next_cursor: index + 1 < pages.length ? `c${index + 1}` : null, data: pages[index] });
    }
    return json({ success: false }, 404);
  }) as typeof fetch;
  return calls;
}

async function mo() {
  window.sessionStorage.clear();
  await act(async () => { renderInShell(<StaffHocVienChuaCoLopScreen />); });
}

const hang = (ten: string) => screen.getByText(ten).closest("li") as HTMLElement;

test("schema: đọc đúng item mẫu, email null, last_enrollment null, và đi hết cursor", async () => {
  stub({
    pages: [
      [learner("1", { sdt: "0901234567", last_enrollment: { cohort_id: "5", cohort_code: "CB-K01", status: "withdrawn" } })],
      [learner("2", { email: null })],
    ],
  });
  const rows = await getLearnersWithoutClass();
  assert.deepEqual(rows.map((r) => r.user_id), ["1", "2"]);
  assert.deepEqual(rows[0]?.last_enrollment, { cohort_id: "5", cohort_code: "CB-K01", status: "withdrawn" });
  assert.equal(rows[1]?.email, null);
  assert.equal(rows[1]?.last_enrollment, null);
});

test("danh sách: thẻ đầu trang, tên + email + chip ghi danh gần nhất + nút Gán lớp tới trang chọn lớp", async () => {
  stub({
    pages: [[
      learner("1", { ho_ten: "Nguyễn Văn An", last_enrollment: { cohort_id: "5", cohort_code: "CB-K01", status: "withdrawn" } }),
      learner("2", { ho_ten: "Trần Thị Bình", last_enrollment: { cohort_id: "5", cohort_code: "CB-K01", status: "suspended" } }),
      learner("3", { ho_ten: "Lê Minh Châu", last_enrollment: { cohort_id: "6", cohort_code: "ZZ-NHAP-A", status: "deferred" } }),
      learner("4", { ho_ten: "Phạm Hồng Duyên" }),
      learner("5", { ho_ten: "Đỗ Văn Em", email: null, last_enrollment: { cohort_id: "5", cohort_code: "CB-K01", status: "refunded" } }),
    ]],
  });
  await mo();
  await waitFor(() => assert.ok(screen.getByText("Nguyễn Văn An")));

  const h1 = screen.getByRole("heading", { level: 1 });
  assert.equal(h1.textContent, "Học viên chưa có lớp");
  assert.ok(h1.closest(".hn-vao-khoi") !== null, "nhánh ready mờ vào bằng ReadyMain");
  const the = h1.closest("section") as HTMLElement;
  assert.equal(within(the).getByRole("link", { name: "← Học viên" }).getAttribute("href"), "/quan-tri/hoc-vien");
  assert.ok(within(the).getByText("5 học viên · không có ghi danh đang học"));
  assert.ok(screen.getByRole("heading", { level: 2, name: "Chọn người để gán lớp" }));

  const chip = (ten: string, nhan: string) => {
    const c = within(hang(ten)).getByText(nhan);
    return c.className;
  };
  assert.match(chip("Nguyễn Văn An", "Đã rút · CB-K01"), /bg-muted/);
  assert.match(chip("Trần Thị Bình", "Tạm dừng · CB-K01"), /bg-warning-fill/);
  assert.match(chip("Lê Minh Châu", "Hoãn · ZZ-NHAP-A"), /bg-muted/);
  assert.match(chip("Phạm Hồng Duyên", "Chưa từng có lớp"), /bg-primary-fill/);
  assert.ok(within(hang("Đỗ Văn Em")).getByText("Đã hoàn tiền · CB-K01"), "trạng thái khác dùng nhãn có sẵn");

  assert.ok(within(hang("Nguyễn Văn An")).getByText("hv1@example.test"));
  assert.ok(within(hang("Đỗ Văn Em")).queryByText(/@/) === null, "không email ⇒ bỏ dòng email");

  const nut = within(hang("Trần Thị Bình")).getByRole("link", { name: /Gán lớp/ });
  assert.equal(nut.getAttribute("href"), "/quan-tri/hoc-vien/chua-co-lop/2");
  assert.ok(nut.className.split(/\s+/).includes("min-h-[var(--hnca-control-md)]"), "nút phụ cao 48px theo Figma");
});

test("danh sách rỗng ⇒ EmptyState 'Mọi học viên đều đã có lớp'", async () => {
  stub({ pages: [[]] });
  await mo();
  await waitFor(() => assert.ok(screen.getByText("Mọi học viên đều đã có lớp")));
  assert.ok(screen.getByText("0 học viên · không có ghi danh đang học"));
  assert.equal(screen.queryAllByRole("link", { name: /Gán lớp/ }).length, 0);
});

test("API lỗi ⇒ ErrorState có Thử lại, không phải danh sách rỗng", async () => {
  stub({ listStatus: 500 });
  await mo();
  const alert = await waitFor(() => screen.getByRole("alert"));
  assert.ok(within(alert).getByRole("button", { name: "Thử lại" }));
  assert.ok(screen.queryByText("Mọi học viên đều đã có lớp") === null, "lỗi tải không được hiện như danh sách rỗng");
});

test("API trả 403 cho tài khoản quản trị ⇒ ForbiddenState, không có nút Thử lại", async () => {
  stub({ listStatus: 403 });
  await mo();
  await waitFor(() => assert.ok(screen.getByText(/không có quyền mở màn quản trị/)));
  assert.ok(screen.queryByRole("button", { name: "Thử lại" }) === null, "403 không thử lại được");
});

test("không phải quản trị ⇒ 403 ngay, không gọi danh sách", async () => {
  const calls = stub({ roles: ["trainer"], pages: [[learner("1")]] });
  await mo();
  await waitFor(() => assert.ok(screen.getByText(/không có quyền mở màn quản trị/)));
  assert.equal(calls.filter((u) => u.startsWith("/v1/admin/learners-without-class")).length, 0);
  assert.ok(screen.queryByText("Học viên 1") === null, "không lộ danh sách cho người không phải quản trị");
});

test("banner thành công từ màn chọn lớp: 'Đã gán …' / 'Đã mở lại …', chỉ hiện một lần", async () => {
  stub({ pages: [[learner("1")]] });
  window.sessionStorage.clear();
  datThongBaoGanLop({ ten: "Nguyễn Văn An", maLop: "CB-K02", moLai: false });
  await act(async () => { renderInShell(<StaffHocVienChuaCoLopScreen />); });
  await waitFor(() => assert.equal(screen.getByRole("status").textContent, "Đã gán Nguyễn Văn An vào CB-K02."));
  cleanup();

  datThongBaoGanLop({ ten: "Nguyễn Văn An", maLop: "CB-K02", moLai: true });
  await act(async () => { renderInShell(<StaffHocVienChuaCoLopScreen />); });
  await waitFor(() => assert.equal(screen.getByRole("status").textContent, "Đã mở lại ghi danh của Nguyễn Văn An ở CB-K02."));
  cleanup();

  await act(async () => { renderInShell(<StaffHocVienChuaCoLopScreen />); });
  await waitFor(() => assert.ok(screen.getByText("Học viên 1")));
  assert.ok(screen.queryByRole("status") === null, "đọc một lần rồi xoá");
});
