/**
 * Vùng chạm ≥44×44 (DESIGN-TOKENS §5) — review remediation B-int-rem (plan B integration review,
 * CHANGES_REQUESTED, ba finding "touch target"):
 *  - Home (`[cohortId]/page.tsx`): link "Xem tất cả" (Việc cần làm tiếp theo) đo được 91×20.
 *  - Chi tiết buổi (`[cohortId]/buoi/[sessionId]/page.tsx`): link `EmptyState` "← Về lịch học" đo
 *    được 85×20, cộng link quay lại bình thường "← Lịch học" cùng lỗi hình dạng.
 *
 * jsdom KHÔNG đo được layout pixel thật (không có engine render CSS) — test dưới đây khoá bằng CÁCH
 * KHÁC mà plan chỉ định: khẳng định className THẬT của phần tử chứa lớp bảo đảm kích thước
 * (`min-h-11`/`min-w-11`, cùng token `button.tsx` size="sm"/`components/ui/states.tsx` đã dùng cho
 * đúng loại link này), không đoán qua style tính toán.
 *
 * ⚠️ ĐẶT NGOÀI `[cohortId]/` — cùng lý do `home-assignments-degraded.spec.tsx`/`lop-cua-toi.spec.tsx`
 * đã ghi: `node:test` diễn giải `[...]` trong ĐƯỜNG DẪN FILE SPEC làm glob, chạy 0 test ÂM THẦM nếu
 * đặt bên trong thư mục route động.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import CohortHomePage from "./[cohortId]/page.js";
import MyCohortsPage from "./page.js";
import SessionDetailPage from "./[cohortId]/buoi/[sessionId]/page.js";
import { LessonStatusList } from "@/components/course/LessonStatusList";
import type { CohortSession } from "@/lib/schemas";
import { fireEvent } from "@testing-library/react";
import { tuongLai } from "../../../test/clock.js";
import { LiveSchedule } from "@/components/course/LiveSchedule";

const TZ = "Asia/Ho_Chi_Minh";
const ME = {
  id: 1,
  email: "hocvien@example.test",
  ho_ten: "Panda",
  avatar_url: null,
  sdt: null,
  roles: ["student"],
};

function enrollment(cohortId: number) {
  return {
    id: 9,
    status: "active",
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: null,
    cohort: {
      id: cohortId,
      code: "K01",
      title: "K01",
      status: "active",
      delivery_mode: "live",
      start_date: "2026-09-14",
      timezone: TZ,
      course: { id: 1, slug: "s", title: "t" },
    },
    progress: { lessons_total: 9, lessons_completed: 4, assignments_total: 9, assignments_passed: 3 },
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** `getByRole("link", { name })` không đọc được cả icon `<ChevronRight>` lẫn chữ — dùng `getByText` trên chính `<a>`. */
function classesOfLink(name: string | RegExp): string {
  const el = screen.getByText(name).closest("a");
  assert.ok(el, `không tìm thấy thẻ <a> chứa "${String(name)}"`);
  return el.className;
}

function assertMinHitArea(className: string, o: string) {
  assert.match(className, /\bmin-h-11\b/, `${o}: thiếu min-h-11 trong "${className}"`);
  assert.match(className, /\bmin-w-11\b/, `${o}: thiếu min-w-11 trong "${className}"`);
}

// ── Home (`[cohortId]/page.tsx`) ────────────────────────────────────────────────────────────

/** R-01/R-02/R-03 thành công, không lớp nào — tái dùng nhánh `enrollment === null` (EmptyState). */
function stubHomeKhongCoLop() {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: [] });
    if (url === "/v1/me") return json({ success: true, data: ME });
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

/** R-01/R-02/R-03 thành công, CÓ lớp — nhánh bình thường (Dynamic Primary Card + hai khối "Xem tất cả"). */
function stubHomeBinhThuong(cohortId = 12) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/v1/me/assignments")) return json({ success: true, next_cursor: null, data: [] });
    if (url.startsWith("/v1/me/cohorts/")) return json({ success: true, next_cursor: null, data: [] });
    if (url.startsWith("/v1/me/enrollments")) {
      return json({ success: true, next_cursor: null, data: [enrollment(cohortId)] });
    }
    if (url === "/v1/me") return json({ success: true, data: ME });
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

async function renderHome(cohortId = "12") {
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <CohortHomePage params={Promise.resolve({ cohortId })} />
      </Suspense>,
    );
  });
}

test("Home, không có lớp: link 'Về danh sách lớp' có min-h-11 min-w-11", async () => {
  const restore = stubHomeKhongCoLop();
  try {
    await renderHome();
    await waitFor(() => assert.ok(screen.getByText("Về danh sách lớp")));
    assertMinHitArea(classesOfLink("Về danh sách lớp"), "Home EmptyState 'Về danh sách lớp'");
  } finally {
    restore();
    cleanup();
  }
});

test("Home bình thường: link 'Xem tất cả' của khối 'Việc cần làm' có min-h-11 min-w-11", async () => {
  const restore = stubHomeBinhThuong();
  try {
    await renderHome();
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Việc cần làm" })));
    // Một link "Xem tất cả" (việc cần làm) và hai link "Xem lịch học" (thẻ lịch mobile + desktop).
    const links = [...screen.getAllByText("Xem tất cả"), ...screen.getAllByText("Xem lịch học")];
    assert.equal(links.length, 3, "phải có đúng ba link: 'Xem tất cả' (todo) và 'Xem lịch học' (mobile, desktop)");
    for (const link of links) {
      const el = link.closest("a");
      assert.ok(el);
      assertMinHitArea(el.className, "Home 'Xem tất cả'/'Xem lịch học'");
    }
  } finally {
    restore();
    cleanup();
  }
});

// ── Chi tiết buổi (`[cohortId]/buoi/[sessionId]/page.tsx`) ─────────────────────────────────

function detail(over: Record<string, unknown> = {}) {
  return {
    id: 9,
    cohort: { id: 12, code: "K12", title: "HNCA Nâng Cao K12" },
    session_date: "2026-09-14T13:00:00.000Z",
    duration_minutes: 120,
    end_time: "2026-09-14T15:00:00.000Z",
    status: "scheduled",
    is_released: true,
    lesson_progress: { status: "not_started", missing: ["video"] },
    lesson: { id: 9, order_index: 5, title: "Buổi 5", description: "Mô tả" },
    assignment_deadline: null,
    meeting_provider: "zoom",
    meeting_url: "https://example.test/phong",
    meeting_passcode: null,
    resources: [],
    assignment: null,
    recording: null,
    video: null,
    location: null,
    ...over,
  };
}

function stubSessionDetail(sessionDetail: unknown, cohortId = 12) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/v1/me/enrollments")) {
      return json({ success: true, next_cursor: null, data: [enrollment(cohortId)] });
    }
    if (url.startsWith("/v1/me/cohort-sessions/")) return json({ success: true, data: sessionDetail });
    if (url === "/v1/me") return json({ success: true, data: ME });
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

/** `enrollment === null` (cohortId trong URL không khớp lớp nào của actor) — nhánh "Về danh sách lớp". */
function stubSessionKhongKhopLop() {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: [] });
    if (url === "/v1/me") return json({ success: true, data: ME });
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

async function renderDetail(cohortId = "12", sessionId = "9") {
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <SessionDetailPage params={Promise.resolve({ cohortId, sessionId })} />
      </Suspense>,
    );
  });
}

test("Chi tiết buổi, đã release: link quay lại '← Lịch học' có min-h-11 min-w-11", async () => {
  const restore = stubSessionDetail(detail());
  try {
    await renderDetail();
    await waitFor(() => assert.ok(screen.getByText("← Lịch học")));
    assertMinHitArea(classesOfLink("← Lịch học"), "Chi tiết buổi '← Lịch học'");
  } finally {
    restore();
    cleanup();
  }
});

test("Chi tiết buổi, 404 (buổi không tồn tại/không thuộc lớp): link EmptyState '← Về lịch học' có min-h-11 min-w-11", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/v1/me/enrollments")) {
      return json({ success: true, next_cursor: null, data: [enrollment(12)] });
    }
    if (url.startsWith("/v1/me/cohort-sessions/")) return json({ success: false, error: { code: "NOT_FOUND", message: "…", details: null, correlation_id: "c" } }, 404);
    if (url === "/v1/me") return json({ success: true, data: ME });
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  try {
    await renderDetail();
    await waitFor(() => assert.ok(screen.getByText("← Về lịch học")));
    assertMinHitArea(classesOfLink("← Về lịch học"), "Chi tiết buổi EmptyState '← Về lịch học'");
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

test("Chi tiết buổi, cohortId không khớp lớp nào: link EmptyState 'Về danh sách lớp' có min-h-11 min-w-11", async () => {
  const restore = stubSessionKhongKhopLop();
  try {
    await renderDetail();
    await waitFor(() => assert.ok(screen.getByText("Về danh sách lớp")));
    assertMinHitArea(classesOfLink("Về danh sách lớp"), "Chi tiết buổi EmptyState 'Về danh sách lớp'");
  } finally {
    restore();
    cleanup();
  }
});

// ── Nút hành động chính ≥48px (brief §42 gạch 18) ──────────────────────────────────────────
// Link/nút phụ giữ ngưỡng 44px (`min-h-11`) ở trên; nút hành động chính của màn dùng `min-h-[var(--hnca-control-md)]`.
// "Nộp bài" (`AssignmentSection`) canh ở `components/course/AssignmentSection.spec.tsx`.

function assertMinPrimary(className: string, o: string) {
  assert.match(className, /min-h-\[var\(--hnca-control-lg\)\]/, `${o}: nút chính (primary) thiếu min-h-[var(--hnca-control-lg)] theo Figma trong "${className}"`);
  assert.doesNotMatch(className, /\bmin-h-11\b/, `${o}: còn min-h-11 (44px) trong "${className}"`);
}

function buoiLich(id: number, startIso: string) {
  const start = new Date(startIso);
  return {
    ...detail({ id, session_date: start.toISOString(), end_time: new Date(start.getTime() + 7_200_000).toISOString() }),
    lesson: { id, order_index: id, title: `Buổi ${id}` },
    lesson_progress: { status: "not_started", missing: ["video"] },
    recording_set_at: null,
  } as CohortSession;
}

test("Lịch học: nút 'Xem buổi học' của buổi tiếp theo cao 52px (primary theo Figma)", () => {
  render(<LiveSchedule sessions={[buoiLich(1, "2999-01-01T13:00:00.000Z")]} timeZone={TZ} cohortId={12} now={new Date("2998-12-31T00:00:00.000Z")} />);
  assertMinPrimary(classesOfLink(/Xem buổi học/), "Lịch học 'Xem buổi học'");
  cleanup();
});

test("Bài học tự học: nút 'Tiếp tục' cao 52px (primary theo Figma)", () => {
  render(<LessonStatusList sessions={[{ ...buoiLich(1, "2026-09-01T13:00:00.000Z"), lesson_progress: { status: "completed", missing: [] } }, { ...buoiLich(2, "2026-09-01T13:00:00.000Z"), lesson_progress: { status: "not_started", missing: ["video"] } }]} cohortId={12} />);
  assertMinPrimary(classesOfLink("Tiếp tục"), "Bài học 'Tiếp tục'");
  cleanup();
});

// ── `/lop-cua-toi` (A0 / A1 / B + học bù): mọi link và nút trong <main> ≥44px ────────────────

function lop(id: number, status: string) {
  return { ...enrollment(id), id: 200 + id, cohort: { ...enrollment(id).cohort, id, code: `K${id}`, title: `Lớp ${id}`, status } };
}

function stubDanhSachLop(enrollments: readonly unknown[]) {
  const original = globalThis.fetch;
  const hocBu = {
    id: "7",
    buoi_goc: { so_thu_tu: 1, ten_buoi: "Khởi động" },
    buoi_bu: { id: 901, session_date: tuongLai(24 * 60), duration_minutes: 120, end_time: tuongLai(24 * 60 + 120), timezone: TZ },
  };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/hoc-bu")) return json({ success: true, data: enrollments.length === 0 ? [] : [hocBu] });
    if (url.startsWith("/v1/me/cohorts/")) return json({ success: true, next_cursor: null, data: [] });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: enrollments });
    if (url === "/v1/me") return json({ success: true, data: ME });
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

function assertMoiLienKetDuCao(o: string) {
  const main = screen.getByRole("heading", { level: 1 }).closest("main");
  assert.ok(main, `${o}: không thấy <main>`);
  const dieuKhien = Array.from(main.querySelectorAll("a, button"));
  assert.ok(dieuKhien.length > 0, `${o}: không có link/nút nào`);
  for (const el of dieuKhien) {
    assert.match(el.className, /(^|\s)min-h-(11|12|\[var\(--hnca-control-(md|lg)\)\])(\s|$)/, `${o}: "${el.textContent ?? ""}" thiếu min-h ≥44px trong "${el.className}"`);
  }
}

for (const [ten, dsLop, mongDoi] of [
  ["A0", [], "Chưa thấy lớp nào"],
  ["A1", [lop(15, "completed")], "Lớp 15"],
  ["B", [lop(13, "in_progress"), lop(15, "completed")], "Lớp 13"],
] as const) {
  test(`/lop-cua-toi ${ten}: mọi link và nút có min-h ≥44px`, async () => {
    const restore = stubDanhSachLop(dsLop);
    try {
      await act(async () => {
        renderInShell(<MyCohortsPage />, "/lop-cua-toi");
      });
      await waitFor(() => assert.ok(screen.queryAllByText(mongDoi).length > 0));
      if (ten === "B") fireEvent.click(screen.getByRole("button", { name: /Xem lớp đã học/ }));
      if (dsLop.length > 0) await waitFor(() => assert.equal(screen.queryAllByRole("region", { name: "Lịch học bù" }).length, 1));
      assertMoiLienKetDuCao(`/lop-cua-toi ${ten}`);
    } finally {
      restore();
      cleanup();
    }
  });
}
