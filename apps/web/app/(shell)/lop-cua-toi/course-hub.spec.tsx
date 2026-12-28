/**
 * `MyCohortsPage` (`/lop-cua-toi`) — DC-redesign-phase4 §4.4c (H1–H4), DC-web-hoc-vien-13-10 §2 (A0/A1/B),
 * DC-hoc-bu-completed-va-lop-cua-toi Phần 2 (khối "Lịch học bù").
 * Đếm phần tử bằng `queryAll…().length`, không so phần tử DOM với `null`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import { quaKhu, tuongLai } from "../../../test/clock.js";
import MyCohortsPage from "./page.js";

const ME = { id: 1, email: "hocvien@example.test", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"] };

function enrollment(id: number, title: string, status: string, deliveryMode: string, completed: number, total = 3) {
  return {
    id,
    status: "active",
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: "2026-09-01T00:00:00.000Z",
    cohort: {
      id,
      code: `K${id}`,
      title,
      status,
      delivery_mode: deliveryMode,
      start_date: "2026-09-01",
      timezone: "Asia/Ho_Chi_Minh",
      course: { id: 1, slug: "s", title: "t" },
    },
    progress: { lessons_total: total, lessons_completed: completed, assignments_total: 0, assignments_passed: 0 },
  };
}

function session(
  id: number,
  orderIndex: number,
  progress: "not_started" | "in_progress" | "completed" = "not_started",
  isReleased = true,
) {
  return {
    id,
    session_date: "2026-09-01T00:00:00.000Z",
    duration_minutes: 60,
    end_time: "2026-09-01T01:00:00.000Z",
    status: "scheduled",
    is_released: isReleased,
    lesson_progress: { status: progress, missing: progress === "completed" ? [] : ["video"] },
    lesson: { id, order_index: orderIndex, title: `Bài ${orderIndex}` },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    recording_set_at: null,
    location: null,
  };
}

/** API trả buổi KHÔNG theo thứ tự bài — luật phải tự sắp theo `order_index`. */
const SESSIONS = [session(103, 3), session(101, 1, "completed"), session(102, 2)];

interface StubExtra {
  /** Lịch học bù theo lớp gốc: mảng ⇒ 200, `"loi"` ⇒ 500. Lớp không khai ⇒ `[]`. */
  readonly hocBu?: Readonly<Record<number, readonly unknown[] | "loi">>;
  readonly me?: Record<string, unknown>;
}

function stub(
  enrollments: readonly unknown[],
  sessionsStatus = 200,
  sessions: readonly unknown[] | Readonly<Record<number, readonly unknown[]>> = SESSIONS,
  extra: StubExtra = {},
) {
  const original = globalThis.fetch;
  const sessionCalls: string[] = [];
  const hocBuCalls: number[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const hocBuUrl = /^\/v1\/me\/cohorts\/(\d+)\/hoc-bu$/.exec(url);
    if (hocBuUrl !== null) {
      const cohortId = Number(hocBuUrl[1]);
      hocBuCalls.push(cohortId);
      const data = extra.hocBu?.[cohortId] ?? [];
      return data === "loi"
        ? json({ success: false, error: { code: "INTERNAL_ERROR", message: "hỏng", details: null, correlation_id: "c" } }, 500)
        : json({ success: true, data });
    }
    if (url.startsWith("/v1/me/cohorts/")) {
      sessionCalls.push(url);
      if (sessionsStatus !== 200) return json({ success: false, error: { code: "INTERNAL", message: "hỏng" } }, sessionsStatus);
      const cohortId = Number(/\/cohorts\/(\d+)\//.exec(url)?.[1]);
      const data = Array.isArray(sessions) ? sessions : (sessions[cohortId] ?? SESSIONS);
      return json({ success: true, next_cursor: null, data });
    }
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: enrollments });
    if (url === "/v1/me") return json({ success: true, data: { ...ME, ...extra.me } });
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return { sessionCalls, hocBuCalls, restore: () => void (globalThis.fetch = original) };
}

async function renderPage(readyText = "Vào lớp") {
  await act(async () => {
    renderInShell(<MyCohortsPage />, "/lop-cua-toi");
  });
  await waitFor(() => assert.ok(screen.queryAllByText(readyText).length > 0));
}

function continueLinks(): HTMLAnchorElement[] {
  return screen.queryAllByRole("link", { name: /Tiếp tục học/ }) as HTMLAnchorElement[];
}

async function run(enrollments: readonly unknown[], body: (s: ReturnType<typeof stub>) => Promise<void>, sessionsStatus = 200, sessions: readonly unknown[] | Readonly<Record<number, readonly unknown[]>> = SESSIONS, extra: StubExtra = {}) {
  const s = stub(enrollments, sessionsStatus, sessions, extra);
  try {
    await body(s);
  } finally {
    s.restore();
    cleanup();
  }
}

test("H2: tự học, đã xong bài 1, học dở bài 2 (bài 3 chưa học) ⇒ 'Tiếp tục học' trỏ thẳng bài 2", async () => {
  await run([enrollment(12, "Tự học A", "in_progress", "self_paced", 1), enrollment(13, "Lớp live B", "in_progress", "live", 1)], async () => {
    await renderPage();
    await waitFor(() => assert.equal(continueLinks().length, 1));
    assert.equal(continueLinks()[0]?.getAttribute("href"), "/lop-cua-toi/12/buoi/102");
  });
});

test("H2: tự học, chưa xong bài nào ⇒ 'Tiếp tục học' trỏ bài 1", async () => {
  await run([enrollment(12, "Tự học A", "in_progress", "self_paced", 0)], async () => {
    await renderPage();
    await waitFor(() => assert.equal(continueLinks().length, 1));
    assert.equal(continueLinks()[0]?.getAttribute("href"), "/lop-cua-toi/12/buoi/101");
  }, 200, [session(103, 3), session(101, 1), session(102, 2)]);
});

test("H2: tự học, đã xong hết bài ⇒ không có 'Tiếp tục học', vẫn có 'Vào lớp'", async () => {
  await run([enrollment(12, "Tự học A", "in_progress", "self_paced", 3), enrollment(13, "Lớp live B", "in_progress", "live", 0)], async () => {
    await renderPage();
    assert.equal(continueLinks().length, 0);
    assert.equal(screen.getAllByRole("link", { name: /Vào lớp/ }).length, 2);
  }, 200, SESSIONS.map((item) => ({ ...item, lesson_progress: { status: "completed", missing: [] } })));
});

test("Q7: tự học xong hết bài nhưng lớp chưa kết thúc ⇒ vẫn ở danh sách chính, hiện 'Đã hoàn thành' đúng ở lớp đó", async () => {
  await run(
    [
      enrollment(12, "Tự học A", "in_progress", "self_paced", 3),
      enrollment(13, "Lớp live B", "in_progress", "live", 3),
      enrollment(14, "Tự học C", "in_progress", "self_paced", 1),
    ],
    async ({ sessionCalls }) => {
      await renderPage();
      assert.equal(screen.queryAllByText("Tự học A").length, 1);
      assert.equal(screen.queryAllByRole("button", { name: /Xem lớp đã học/ }).length, 0);
      const done = screen.queryAllByText("Đã hoàn thành");
      assert.equal(done.length, 1);
      assert.ok(done[0]?.closest("li")?.textContent?.includes("Tự học A"));
      assert.equal(sessionCalls.filter((u) => u.includes("/cohorts/12/")).length, 1);
      assert.equal(sessionCalls.filter((u) => u.includes("/cohorts/14/")).length, 1);
    }, 200, {
      12: SESSIONS.map((item) => ({ ...item, lesson_progress: { status: "completed", missing: [] } })),
      14: SESSIONS,
    },
  );
});

test("Q7: bài 1 completed nhưng bài 2 chưa release ⇒ chờ bài mới, KHÔNG gắn 'Đã hoàn thành'", async () => {
  await run(
    [enrollment(12, "Tự học đang chờ", "in_progress", "self_paced", 1, 2)],
    async () => {
      await renderPage();
      assert.equal(continueLinks().length, 0);
      assert.equal(screen.queryAllByText("Đã hoàn thành").length, 0);
      assert.equal(screen.getAllByRole("link", { name: /Vào lớp/ }).length, 1);
    },
    200,
    [session(101, 1, "completed"), session(102, 2, "not_started", false)],
  );
});

test("Q7: ca biên — chưa có bài nào (0/0) thì KHÔNG 'Đã hoàn thành'; tiến độ vượt tổng (4/3) vẫn là đã xong", async () => {
  await run(
    [enrollment(12, "Tự học rỗng", "in_progress", "self_paced", 0, 0), enrollment(14, "Tự học vượt", "in_progress", "self_paced", 4, 3)],
    async () => {
      await renderPage();
      const done = screen.queryAllByText("Đã hoàn thành");
      assert.equal(done.length, 1);
      assert.ok(done[0]?.closest("li")?.textContent?.includes("Tự học vượt"));
    }, 200, {
      12: [],
      14: SESSIONS.map((item) => ({ ...item, lesson_progress: { status: "completed", missing: [] } })),
    },
  );
});

test("H3: lớp live không có 'Tiếp tục học'; lịch được tải (cho dòng 'Buổi tiếp theo'), không để làm nút; 'Vào lớp' trỏ Home lớp", async () => {
  await run([enrollment(13, "Lớp live B", "in_progress", "live", 1), enrollment(14, "Lớp live C", "upcoming", "live", 0)], async ({ sessionCalls }) => {
    await renderPage();
    assert.equal(continueLinks().length, 0);
    assert.equal(sessionCalls.length, 2, "mỗi lớp live chưa kết thúc tải lịch một lần");
    const hrefs = screen.getAllByRole("link", { name: /Vào lớp/ }).map((a) => a.getAttribute("href"));
    assert.deepEqual(hrefs, ["/lop-cua-toi/13", "/lop-cua-toi/14"]);
  });
});

test("H2: R-03 lỗi 500 ⇒ trang vẫn hiện, lớp đó không có 'Tiếp tục học'", async () => {
  await run([enrollment(12, "Tự học A", "in_progress", "self_paced", 1), enrollment(13, "Lớp live B", "in_progress", "live", 1)], async () => {
    await renderPage();
    assert.equal(screen.queryAllByText("Tự học A").length, 1);
    assert.equal(continueLinks().length, 0);
  }, 500);
});

test("H1: lớp đã kết thúc bị ẩn; bấm 'Xem lớp đã học' thì hiện tại chỗ, bấm lần nữa thì ẩn", async () => {
  await run(
    [
      enrollment(13, "Lớp live đang học", "in_progress", "live", 1),
      enrollment(15, "Lớp đã xong", "completed", "live", 3),
      enrollment(16, "Lớp lưu trữ", "archived", "self_paced", 1),
    ],
    async ({ sessionCalls }) => {
      await renderPage();
      assert.equal(screen.queryAllByText("Lớp live đang học").length, 1);
      assert.equal(screen.queryAllByText("Lớp đã xong").length, 0);
      assert.equal(screen.queryAllByText("Lớp lưu trữ").length, 0);
      // Chỉ lớp đang học (13) tải lịch; lớp đã kết thúc và lớp tự học đã lưu trữ không tải buổi.
      assert.equal(sessionCalls.length, 1);
      assert.ok(sessionCalls[0]?.startsWith("/v1/me/cohorts/13/sessions"));

      const toggle = screen.getByRole("button", { name: /Xem lớp đã học \(2\)/ });
      assert.equal(toggle.getAttribute("aria-expanded"), "false");
      fireEvent.click(toggle);
      assert.equal(screen.queryAllByText("Lớp đã xong").length, 1);
      assert.equal(screen.queryAllByText("Lớp lưu trữ").length, 1);
      assert.equal(continueLinks().length, 0);
      const opened = screen.getByRole("button", { name: /Ẩn lớp đã học/ });
      assert.equal(opened.getAttribute("aria-expanded"), "true");

      fireEvent.click(opened);
      assert.equal(screen.queryAllByText("Lớp đã xong").length, 0);
    },
  );
});

test("H1: không có lớp đã kết thúc ⇒ không có nút 'Xem lớp đã học'", async () => {
  await run([enrollment(13, "Lớp live B", "in_progress", "live", 1), enrollment(14, "Lớp live C", "upcoming", "live", 0)], async () => {
    await renderPage();
    assert.equal(screen.queryAllByRole("button", { name: /lớp đã học/ }).length, 0);
  });
});

/** Lịch học bù của một ghi danh gốc; `endOffset` là phút tính từ bây giờ (âm ⇒ đã kết thúc). */
function hocBu(id: string, soThuTu: number, tenBuoi: string, buoiBuId: number, endOffset: number, timezone = "Asia/Ho_Chi_Minh") {
  const batDau = endOffset >= 0 ? tuongLai(endOffset - 120) : quaKhu(-endOffset + 120);
  return {
    id,
    buoi_goc: { so_thu_tu: soThuTu, ten_buoi: tenBuoi },
    buoi_bu: { id: buoiBuId, session_date: batDau, duration_minutes: 120, end_time: endOffset >= 0 ? tuongLai(endOffset) : quaKhu(-endOffset), timezone },
  };
}

function hocBuRegion(): HTMLElement[] {
  return screen.queryAllByRole("region", { name: "Lịch học bù" });
}

function hocBuLinks(): HTMLAnchorElement[] {
  return hocBuRegion().flatMap((region) => within(region).queryAllByRole("link")) as HTMLAnchorElement[];
}

/** Nút rộng cả thẻ ở mọi độ rộng: có `w-full` và không class nào ghi đè độ rộng theo breakpoint. */
function assertRongCaThe(el: Element) {
  const lop = el.className.split(/\s+/);
  assert.ok(lop.includes("w-full"), `thiếu w-full trong "${el.className}"`);
  const ghiDe = lop.filter((c) => /^(sm|md|lg|xl|2xl):(w|min-w|max-w)-/.test(c));
  assert.deepEqual(ghiDe, [], `class ghi đè độ rộng theo breakpoint: ${ghiDe.join(" ")}`);
}

function ketThucTruoc(a: Element, b: Element): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

// ── A0 — chưa có ghi danh ─────────────────────────────────────────────────────

test("A0: 0 ghi danh ⇒ giữ nguyên chữ §6.2 (nhắc email đăng nhập) + nút 'Xem các khoá học đang mở' trỏ /khoa-hoc", async () => {
  await run([], async ({ hocBuCalls }) => {
    await renderPage("Chưa thấy lớp nào");
    assert.match(
      document.body.textContent ?? "",
      /Tài khoản hocvien@example\.test chưa có lớp nào\. Nếu anh\/chị đã đăng ký, có thể đã đăng nhập bằng email khác với email dùng lúc đăng ký khoá học\./,
    );
    const nut = screen.getAllByRole("link", { name: "Xem các khoá học đang mở" });
    assert.equal(nut.length, 1);
    assert.equal(nut[0]?.getAttribute("href"), "/khoa-hoc");
    assert.ok(ketThucTruoc(screen.getByText("Chưa thấy lớp nào"), nut[0]!), "nút là hành động của EmptyState, không đứng lẻ trước nó");
    assert.ok(screen.getByText("Chưa thấy lớp nào").closest(".bg-background")?.closest("[data-variant]") !== null, "rỗng là khối EmptyState nằm trong một thẻ");
    assert.equal(screen.queryAllByText("Đã học xong").length, 0);
    assert.equal(hocBuCalls.length, 0);
  });
});

// ── A1 — chỉ có lớp đã học ────────────────────────────────────────────────────

const LOP_DA_XONG = () => [
  enrollment(15, "Lớp đã xong", "completed", "live", 3),
  enrollment(16, "Lớp lưu trữ", "archived", "self_paced", 1),
];

test("A1: lời chào theo danh xưng; thẻ 'Đã học xong' ghi đúng số lớp; nút trỏ /khoa-hoc; không còn dòng 'Không còn lớp nào đang học.'", async () => {
  await run(LOP_DA_XONG(), async () => {
    await renderPage("Lớp đã xong");
    assert.ok(screen.getByText("Chào chị Lan"));
    const hero = screen.getByRole("heading", { level: 2, name: "Chị Lan đã học xong 2 lớp." });
    const card = hero.parentElement!.parentElement!;
    assert.ok(within(card).getByText("Đã học xong"));
    const nut = within(card).getByRole("link", { name: "Xem các khoá học đang mở" });
    assert.equal(nut.getAttribute("href"), "/khoa-hoc");
    assertRongCaThe(nut);
    assert.equal(screen.queryAllByText("Không còn lớp nào đang học.").length, 0);
    assert.equal(screen.queryAllByRole("link", { name: "Xem các khoá học đang mở" }).length, 1);
  }, 200, SESSIONS, { me: { ho_ten: "Trần Thị Lan", danh_xung: "chi" } });
});

test("A1: danh sách 'Lớp đã học' mở sẵn (không cần bấm), mỗi lớp một dòng là link 'Xem lại lớp' trỏ /lop-cua-toi/{id}", async () => {
  await run(LOP_DA_XONG(), async ({ sessionCalls }) => {
    await renderPage("Lớp đã xong");
    assert.equal(screen.queryAllByRole("button", { name: /lớp đã học/i }).length, 0);
    assert.ok(screen.getByRole("heading", { level: 2, name: "Lớp đã học" }));
    const links = screen.getAllByRole("link", { name: /Xem lại lớp/ });
    assert.deepEqual(links.map((a) => a.getAttribute("href")), ["/lop-cua-toi/15", "/lop-cua-toi/16"]);
    assert.ok(within(links[0]!).getByText("Lớp đã xong"));
    assert.ok(within(links[0]!).getByText(/Mã lớp: K15/));
    assert.ok(within(links[0]!).getByText(/Đã học 3\/3 buổi/));
    assert.ok(within(links[0]!).getByText("Đã kết thúc"));
    assert.ok(within(links[1]!).getByText(/Đã học 1\/3 bài/));
    assert.ok(within(links[1]!).getByText("Đã lưu trữ"));
    assert.equal(sessionCalls.length, 0);
  });
});

test("A1: lời chào chưa chọn danh xưng ⇒ 'anh/chị'; thẻ chính viết hoa 'Anh/chị'", async () => {
  await run([enrollment(15, "Lớp đã xong", "completed", "live", 3)], async () => {
    await renderPage("Lớp đã xong");
    assert.ok(screen.getByText("Chào anh/chị Panda"));
    assert.ok(screen.getByRole("heading", { level: 2, name: "Anh/chị Panda đã học xong 1 lớp." }));
  });
});

// ── B — còn lớp đang học ──────────────────────────────────────────────────────

test("B: thẻ lớp đang học dùng bìa dải mỏng, ghi ngày khai giảng + mã lớp, nút hành động rộng cả thẻ", async () => {
  await run([enrollment(12, "Tự học A", "in_progress", "self_paced", 1), enrollment(13, "Lớp live B", "in_progress", "live", 1)], async () => {
    await renderPage();
    const covers = screen.getAllByTestId("course-cover");
    assert.equal(covers.length, 2);
    for (const cover of covers) assert.equal(cover.getAttribute("data-variant"), "strip");
    const theLive = screen.getByText("Lớp live B").closest("li")!;
    assert.ok(within(theLive).getByText("Khai giảng 01/09/2026"));
    assert.ok(within(theLive).getByText("Mã lớp: K13"));
    const vaoLop = within(theLive).getByRole("link", { name: /Vào lớp/ });
    assert.equal(vaoLop.getAttribute("href"), "/lop-cua-toi/13");
    assertRongCaThe(vaoLop);
    const theTuHoc = screen.getByText("Tự học A").closest("li")!;
    const tiepTuc = within(theTuHoc).getByRole("link", { name: /Tiếp tục học/ });
    assertRongCaThe(tiepTuc);
    assert.equal(within(theTuHoc).getAllByRole("link", { name: /Vào lớp/ }).length, 1);
    assert.equal(screen.queryAllByText("Đã học xong").length, 0);
  });
});

test("B: link 'Xem các khoá học đang mở' nằm CUỐI trang, sau thẻ lớp; chào đứng đầu Thẻ đầu trang", async () => {
  await run([enrollment(13, "Lớp live B", "in_progress", "live", 1)], async () => {
    await renderPage();
    const link = screen.getByRole("link", { name: "Xem các khoá học đang mở" });
    assert.equal(link.getAttribute("href"), "/khoa-hoc");
    assert.ok(ketThucTruoc(screen.getByText("Lớp live B"), link));
    const h1 = screen.getByRole("heading", { level: 1 });
    const chao = screen.getByText("Chào anh/chị Panda");
    assert.ok(ketThucTruoc(chao, h1), "lời chào đứng đầu Thẻ đầu trang, trước h1");
    assert.equal(chao.closest("section"), h1.closest("section"), "chào và h1 cùng một thẻ");
    assert.ok(ketThucTruoc(h1, screen.getByText("Lớp live B")));
  });
});

test("B: lớp đã xong ẩn sau nút; mở ra là các dòng 'Xem lại lớp', nút giữ aria-expanded", async () => {
  await run([enrollment(13, "Lớp live B", "in_progress", "live", 1), enrollment(15, "Lớp đã xong", "completed", "live", 3)], async () => {
    await renderPage();
    assert.equal(screen.queryAllByRole("link", { name: /Xem lại lớp/ }).length, 0);
    assert.equal(screen.queryAllByRole("heading", { level: 2, name: "Lớp đã học" }).length, 0);
    fireEvent.click(screen.getByRole("button", { name: /Xem lớp đã học \(1\)/ }));
    const links = screen.getAllByRole("link", { name: /Xem lại lớp/ });
    assert.deepEqual(links.map((a) => a.getAttribute("href")), ["/lop-cua-toi/15"]);
    assert.equal(screen.getByRole("button", { name: /Ẩn lớp đã học/ }).getAttribute("aria-expanded"), "true");
  });
});

// ── Lịch học bù (DC học bù Phần 2) ────────────────────────────────────────────

test("học bù: chỉ có 1 lớp lưu trữ + 1 buổi bù tương lai ⇒ dòng 'Học bù buổi 1' hiện sẵn, link qua lớp gốc, đứng trên thẻ 'Đã học xong'", async () => {
  const bu = hocBu("7", 1, "Khởi động", 901, 3 * 24 * 60);
  await run([enrollment(16, "Lớp lưu trữ", "archived", "live", 3)], async ({ hocBuCalls }) => {
    await renderPage("Lớp lưu trữ");
    assert.deepEqual(hocBuCalls, [16]);
    assert.equal(screen.queryAllByRole("button", { name: /lớp đã học/i }).length, 0);
    const links = hocBuLinks();
    assert.equal(links.length, 1);
    assert.match(links[0]!.textContent ?? "", /^Học bù buổi 1: Khởi động — (T[2-7]|CN), \d{2}\/\d{2}(\/\d{4})? · \d{2}:\d{2} – \d{2}:\d{2}$/);
    assert.equal(links[0]!.getAttribute("href"), "/lop-cua-toi/16/buoi/901");
    assert.ok(ketThucTruoc(hocBuRegion()[0]!, screen.getByRole("heading", { level: 2, name: /đã học xong 1 lớp/ })));
  }, 200, SESSIONS, { hocBu: { 16: [bu] } });
});

test("học bù: buổi bù đã kết thúc ⇒ không hiện; không có học bù ⇒ không có khối, không có tiêu đề rỗng", async () => {
  await run([enrollment(16, "Lớp lưu trữ", "archived", "live", 3)], async () => {
    await renderPage("Lớp lưu trữ");
    assert.equal(hocBuRegion().length, 0);
    assert.equal(screen.queryAllByRole("heading", { name: "Lịch học bù" }).length, 0);
  }, 200, SESSIONS, { hocBu: { 16: [hocBu("7", 1, "Khởi động", 901, -60)] } });
  cleanup();
  await run([enrollment(16, "Lớp lưu trữ", "archived", "live", 3)], async () => {
    await renderPage("Lớp lưu trữ");
    assert.equal(hocBuRegion().length, 0);
    assert.equal(screen.queryAllByRole("heading", { name: "Lịch học bù" }).length, 0);
  });
});

test("học bù: một lớp tải học bù lỗi 500 ⇒ trang vẫn hiện, lớp khác vẫn có dòng học bù; các dòng sắp theo giờ buổi bù", async () => {
  await run(
    [enrollment(15, "Lớp đã xong", "completed", "live", 3), enrollment(16, "Lớp lưu trữ", "archived", "live", 3), enrollment(17, "Lớp lưu trữ nữa", "archived", "live", 3)],
    async () => {
      await renderPage("Lớp đã xong");
      assert.equal(screen.queryAllByText("Lớp lưu trữ").length, 1);
      const links = hocBuLinks();
      assert.deepEqual(links.map((a) => a.getAttribute("href")), ["/lop-cua-toi/17/buoi/903", "/lop-cua-toi/16/buoi/902"]);
    },
    200,
    SESSIONS,
    { hocBu: { 15: "loi", 16: [hocBu("8", 2, "Prompt", 902, 5 * 24 * 60)], 17: [hocBu("9", 3, "Dữ liệu", 903, 2 * 24 * 60)] } },
  );
});

test("học bù: còn lớp đang học ⇒ khối học bù đứng trên danh sách lớp, hiện cả buổi bù của lớp gốc đã xong", async () => {
  await run(
    [enrollment(13, "Lớp live B", "in_progress", "live", 1), enrollment(15, "Lớp đã xong", "completed", "live", 3)],
    async ({ hocBuCalls }) => {
      await renderPage("Lớp live B");
      assert.deepEqual([...hocBuCalls].sort(), [13, 15]);
      assert.deepEqual(hocBuLinks().map((a) => a.getAttribute("href")), ["/lop-cua-toi/15/buoi/904"]);
      assert.ok(ketThucTruoc(hocBuRegion()[0]!, screen.getByText("Lớp live B")));
    },
    200,
    SESSIONS,
    { hocBu: { 15: [hocBu("10", 1, "Khởi động", 904, 24 * 60)] } },
  );
});

test("Thẻ đầu trang: h1 'Lớp của tôi' không icon; thẻ lớp live là một <a> cả thẻ kèm chevron, vùng chạm ≥ 44", async () => {
  await run([enrollment(13, "Lớp live B", "in_progress", "live", 1)], async () => {
    await renderPage();
    const h1 = screen.getByRole("heading", { level: 1, name: "Lớp của tôi" });
    assert.equal(h1.querySelectorAll("svg").length, 0);
    assert.equal(h1.closest("[data-variant]")?.getAttribute("data-variant"), "thuong");
    const link = screen.getByRole("link", { name: /Vào lớp/ });
    const the = link.closest("[data-variant]")!;
    assert.ok(the.contains(screen.getByText("Lớp live B")) && link.contains(screen.getByText("Lớp live B")), "tên lớp nằm trong link cả thẻ");
    assert.ok(link.contains(screen.getByText("Mã lớp: K13")));
    assert.ok(link.querySelector("svg.lucide-chevron-right"), "chevron phải");
    assert.match(link.className, /\bmin-h-11\b/);
    const main = screen.getByRole("main");
    assert.ok(Array.from(main.children).every((c) => c.getAttribute("data-variant") !== null || c.tagName === "UL"), "mỗi khối là một Card");
  });
});

test("C7: tiến độ lớp tự học đếm theo 'bài', lớp live vẫn đếm theo 'buổi'", async () => {
  await run([enrollment(12, "Tự học A", "in_progress", "self_paced", 1), enrollment(13, "Lớp live B", "in_progress", "live", 2)], async () => {
    await renderPage();
    assert.ok(screen.getByText("Đã học 1/3 bài"));
    assert.ok(screen.getByText("Đã học 2/3 buổi"));
    assert.equal(screen.queryAllByText("Đã học 1/3 buổi").length, 0);
    assert.ok(screen.getByRole("progressbar", { name: "Đã học 1 trên 3 bài" }));
  });
});

test("ảnh bìa: thẻ lớp hiện ảnh bìa của khoá (alt = tên khoá); khoá chưa có ảnh ⇒ bìa mặc định", async () => {
  const coAnh = enrollment(12, "Lớp có ảnh", "in_progress", "live", 0);
  const chuaAnh = enrollment(13, "Lớp chưa ảnh", "in_progress", "live", 0);
  (coAnh.cohort as { course: unknown }).course = { id: 1, slug: "ai", title: "AI văn phòng", thumbnailUrl: "https://r2.test/get/ai.png" };
  (chuaAnh.cohort as { course: unknown }).course = { id: 2, slug: "ql", title: "AI lãnh đạo", thumbnailUrl: null };
  await run([coAnh, chuaAnh], async () => {
    await renderPage();
    const the1 = screen.getByText("Lớp có ảnh").closest("li")!;
    assert.equal(within(the1).getByRole("img", { name: "AI văn phòng" }).getAttribute("src"), "https://r2.test/get/ai.png");
    const the2 = screen.getByText("Lớp chưa ảnh").closest("li")!;
    assert.ok(within(the2).getByTestId("course-cover-default"));
    assert.equal(within(the2).queryAllByRole("img").length, 0);
  });
});
