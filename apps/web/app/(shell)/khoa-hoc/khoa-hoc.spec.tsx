/** `/khoa-hoc` — trang Khóa học của học viên (`.ai/DC-khoa-hoc-danh-muc.md`). */
import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import KhoaHocPage from "./page.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const COURSES = [
  {
    id: 2, title: "Khoá Nâng Cao", description: "Dùng AI cho công việc hằng ngày.", my_cohort_id: 7,
    cohorts: [
      { id: 7, code: "NC-K2", title: "Nâng Cao K2", delivery_mode: "live", start_date: "2026-11-02", timezone: "Asia/Ho_Chi_Minh", status: "enrollment_open", price: { amount: "1990000.00", currency: "VND" } },
      { id: 8, code: "NC-TH", title: "Nâng Cao tự học", delivery_mode: "self_paced", start_date: "2026-10-01", timezone: "Asia/Ho_Chi_Minh", status: "upcoming", price: null },
    ],
  },
  { id: 3, title: "Khoá Cơ Bản", description: null, my_cohort_id: null, cohorts: [] },
];

function stubNet(roles: readonly string[], catalog: { status?: number; data?: unknown } = {}) {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "hv@example.test", ho_ten: "HV", avatar_url: null, sdt: null, roles } });
    if (url === "/v1/catalog/courses") {
      const status = catalog.status ?? 200;
      if (status !== 200) return json({ success: false, error: { code: status === 403 ? "FORBIDDEN" : "E", message: "…", details: null, correlation_id: "c" } }, status);
      return json({ success: true, data: catalog.data ?? COURSES });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("thẻ course: giới thiệu, lớp đang mở với ngày khai giảng và giá; chưa có giá ⇒ 'Liên hệ'", async () => {
  const { restore } = stubNet(["student"]);
  try {
    await act(async () => { renderInShell(<KhoaHocPage />, "/khoa-hoc"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Khoá Nâng Cao" })));
    const card = screen.getByRole("heading", { name: "Khoá Nâng Cao" }).closest("li")!;
    assert.ok(within(card).getByText("Dùng AI cho công việc hằng ngày."));
    assert.ok(within(card).getByText("Khai giảng 02/11/2026"));
    assert.ok(within(card).getByText("1.990.000 ₫"));
    assert.ok(within(card).getByText("Học ngay khi kích hoạt"));
    assert.ok(within(card).getByText("Liên hệ"));
    assert.equal(within(card).getAllByText(/₫$/).length, 1, "chỉ lớp có giá mới hiện số tiền");
  } finally {
    restore();
    cleanup();
  }
});

test("đã ghi danh ⇒ nhãn 'Đã đăng ký' + link vào lớp; course chưa học thì không có", async () => {
  const { restore } = stubNet(["student"]);
  try {
    await act(async () => { renderInShell(<KhoaHocPage />, "/khoa-hoc"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Khoá Cơ Bản" })));
    const nangCao = screen.getByRole("heading", { name: "Khoá Nâng Cao" }).closest("li")!;
    const coBan = screen.getByRole("heading", { name: "Khoá Cơ Bản" }).closest("li")!;
    assert.ok(within(nangCao).getByText("Đã đăng ký"));
    assert.equal(within(nangCao).getByRole("link", { name: "Vào lớp của tôi" }).getAttribute("href"), "/lop-cua-toi/7");
    assert.ok(within(coBan).queryByText("Đã đăng ký") === null, "course chưa học không được gắn 'Đã đăng ký'");
    assert.ok(within(coBan).getByText("Chưa mở lớp mới."));
  } finally {
    restore();
    cleanup();
  }
});

test("rỗng ⇒ câu 'Hiện chưa có khoá học nào đang mở'", async () => {
  const { restore } = stubNet(["student"], { data: [] });
  try {
    await act(async () => { renderInShell(<KhoaHocPage />, "/khoa-hoc"); });
    await waitFor(() => assert.ok(screen.getByText("Hiện chưa có khoá học nào đang mở")));
    assert.ok(screen.getByText("Hiện chưa có khoá học nào đang mở").closest(".bg-background") !== null, "rỗng là khối EmptyState trong thẻ");
  } finally {
    restore();
    cleanup();
  }
});

test("server 403 (không có vai học viên) ⇒ 'Trang này dành cho học viên', không phải màn lỗi có Thử lại", async () => {
  const { restore } = stubNet(["trainer"], { status: 403 });
  try {
    await act(async () => { renderInShell(<KhoaHocPage />, "/khoa-hoc"); });
    await waitFor(() => assert.ok(screen.getByText("Trang này dành cho học viên")));
    assert.equal(screen.queryAllByText("Tài khoản này chưa vào được").length, 0);
    assert.equal(screen.queryAllByText("Thử lại").length, 0);
    assert.ok(screen.queryByText("Khoá Nâng Cao") === null, "không hiện dữ liệu khi 403");
    assert.equal(screen.getByRole("link", { name: "Về khu giảng viên" }).getAttribute("href"), "/giang-vien");
  } finally {
    restore();
    cleanup();
  }
});

test("server 403 với quản trị ⇒ link về /quan-tri; không biết vai ⇒ chỉ câu chung, không link", async () => {
  for (const [roles, href] of [[["academic_admin"], "/quan-tri"], [[], null]] as const) {
    const { restore } = stubNet(roles, { status: 403 });
    try {
      await act(async () => { renderInShell(<KhoaHocPage />, "/khoa-hoc"); });
      await waitFor(() => assert.ok(screen.getByText("Trang này dành cho học viên")));
      const link = screen.queryAllByRole("link", { name: /^Về khu / });
      if (href === null) assert.equal(link.length, 0);
      else assert.equal(link[0]?.getAttribute("href"), href);
    } finally {
      restore();
      cleanup();
    }
  }
});

test("Thẻ đầu trang: h1 'Khoá học' không icon, phụ đề trong cùng thẻ; mỗi khoá là một thẻ", async () => {
  const { restore } = stubNet(["student"]);
  try {
    await act(async () => { renderInShell(<KhoaHocPage />, "/khoa-hoc"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Khoá Nâng Cao" })));
    const h1 = screen.getByRole("heading", { level: 1, name: "Khoá học" });
    assert.equal(h1.querySelectorAll("svg").length, 0);
    const the = h1.closest("section")!;
    assert.ok(within(the).getByText("Các khoá học Hưng Nghiệp Cùng AI đang mở."));
    assert.ok(screen.getByRole("heading", { name: "Khoá Nâng Cao" }).closest("[data-variant]") !== the);
  } finally {
    restore();
    cleanup();
  }
});

test("ảnh bìa: thẻ course có ảnh hiện <img alt=tên khoá> lazy; course chưa có ảnh hoặc API chưa trả field ⇒ bìa mặc định", async () => {
  const data = [
    { ...COURSES[0], thumbnailUrl: "https://r2.test/get/nc.png" },
    { ...COURSES[1], thumbnailUrl: null },
  ];
  const { restore } = stubNet(["student"], { data });
  try {
    await act(async () => { renderInShell(<KhoaHocPage />, "/khoa-hoc"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Khoá Nâng Cao" })));
    const coAnh = screen.getByRole("heading", { name: "Khoá Nâng Cao" }).closest("li")!;
    const img = within(coAnh).getByRole("img", { name: "Khoá Nâng Cao" });
    assert.equal(img.getAttribute("src"), "https://r2.test/get/nc.png");
    assert.equal(img.getAttribute("loading"), "lazy");
    const chuaAnh = screen.getByRole("heading", { name: "Khoá Cơ Bản" }).closest("li")!;
    assert.ok(within(chuaAnh).getByTestId("course-cover-default"));
  } finally {
    restore();
    cleanup();
  }
  const cu = stubNet(["student"]);
  try {
    await act(async () => { renderInShell(<KhoaHocPage />, "/khoa-hoc"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Khoá Nâng Cao" })));
    assert.equal(screen.getAllByTestId("course-cover-default").length, 2, "API chưa có field thumbnailUrl vẫn vẽ được trang");
  } finally {
    cu.restore();
    cleanup();
  }
});

const LANDING_COBAN = "https://coban.hungnghiepcungai.com";

test("landing_url ⇒ mỗi dòng lớp là link mở tab mới tới landing; null ⇒ dòng lớp không có link; 'Vào lớp của tôi' giữ nguyên", async () => {
  const data = [
    { ...COURSES[0], landing_url: null },
    { id: 3, title: "Khoá Cơ Bản", description: null, my_cohort_id: 9, landing_url: LANDING_COBAN, cohorts: [
      { id: 9, code: "CB-K2", title: "Cơ bản — Lớp 2", delivery_mode: "live", start_date: "2026-11-09", timezone: "Asia/Ho_Chi_Minh", status: "upcoming", price: { amount: "990000.00", currency: "VND" } },
      { id: 10, code: "CB-K3", title: "Cơ bản — Lớp 3", delivery_mode: "live", start_date: "2026-12-07", timezone: "Asia/Ho_Chi_Minh", status: "upcoming", price: null },
    ] },
  ];
  const { restore } = stubNet(["student"], { data });
  try {
    await act(async () => { renderInShell(<KhoaHocPage />, "/khoa-hoc"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Khoá Cơ Bản" })));

    const coBan = screen.getByRole("heading", { name: "Khoá Cơ Bản" }).closest("li")!;
    const dongLop = within(coBan).getAllByRole("link").filter((a) => a.getAttribute("href") === LANDING_COBAN);
    assert.equal(dongLop.length, 2, "mỗi lớp một link tới landing");
    for (const a of dongLop) {
      assert.equal(a.getAttribute("target"), "_blank");
      const rel = (a.getAttribute("rel") ?? "").split(/\s+/);
      assert.ok(rel.includes("noopener") && rel.includes("noreferrer"), `rel=${a.getAttribute("rel")}`);
      assert.ok(a.querySelector("svg[aria-hidden='true']") !== null, "icon mở ngoài");
    }
    assert.ok(within(coBan).getByRole("link", { name: "Cơ bản — Lớp 2, xem trang giới thiệu" }));
    assert.ok(within(coBan).getByRole("link", { name: "Cơ bản — Lớp 3, xem trang giới thiệu" }));
    assert.ok(within(dongLop[0]!).getByText("Khai giảng 09/11/2026"), "dòng lớp vẫn đủ ngày khai giảng");
    assert.equal(within(coBan).getByRole("link", { name: "Vào lớp của tôi" }).getAttribute("href"), "/lop-cua-toi/9");

    const nangCao = screen.getByRole("heading", { name: "Khoá Nâng Cao" }).closest("li")!;
    assert.deepEqual(
      within(nangCao).getAllByRole("link").map((a) => a.getAttribute("href")),
      ["/lop-cua-toi/7"],
      "landing_url null ⇒ chỉ còn link 'Vào lớp của tôi'",
    );
    assert.ok(within(nangCao).getByText("Nâng Cao K2"), "dòng lớp vẫn hiện");
    assert.equal(within(nangCao).queryAllByText(/sắp mở/i).length, 0, "không hứa ngày mở");
  } finally {
    restore();
    cleanup();
  }
});

test("API chưa trả landing_url (web deploy trước) ⇒ trang vẫn vẽ, dòng lớp không có link", async () => {
  const { restore } = stubNet(["student"]);
  try {
    await act(async () => { renderInShell(<KhoaHocPage />, "/khoa-hoc"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Khoá Nâng Cao" })));
    const nangCao = screen.getByRole("heading", { name: "Khoá Nâng Cao" }).closest("li")!;
    assert.deepEqual(within(nangCao).getAllByRole("link").map((a) => a.getAttribute("href")), ["/lop-cua-toi/7"]);
  } finally {
    restore();
    cleanup();
  }
});
