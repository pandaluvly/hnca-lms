/**
 * `/lop-cua-toi/[cohortId]/lich-hoc` lớp live chia Tiếp theo / Sắp tới / Đã học (brief §15, DC 4.4b).
 * Mốc giờ tương đối qua `test/clock.ts` để chạy được dưới `test:clock-shift`.
 *
 * Spec nằm cạnh `[cohortId]/`, không bên trong — lý do ở `home-assignments-degraded.spec.tsx`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import { quaKhu, tuongLai } from "../../../test/clock.js";
import SchedulePage from "./[cohortId]/lich-hoc/page.js";
import { groupLiveSchedule } from "@/lib/schedule-groups";
import type { CohortSession } from "@/lib/schemas";

const ENROLLMENT = {
  id: 9,
  status: "active",
  enrolled_at: "2026-09-01T00:00:00.000Z",
  activated_at: "2026-09-01T00:00:00.000Z",
  cohort: {
    id: 12,
    code: "K01",
    title: "K01",
    status: "active",
    delivery_mode: "live",
    start_date: "2026-09-01",
    timezone: "Asia/Ho_Chi_Minh",
    course: { id: 1, slug: "s", title: "t" },
  },
  progress: { lessons_total: 9, lessons_completed: 2, assignments_total: 0, assignments_passed: 0 },
};

const DAY = 24 * 60;

/** Buổi thứ `n`, bắt đầu `startMin` phút so với bây giờ (âm = quá khứ), dài 120 phút. */
function session(n: number, startMin: number, over: Partial<CohortSession> = {}): CohortSession {
  const start = startMin >= 0 ? tuongLai(startMin) : quaKhu(-startMin);
  const endMin = startMin + 120;
  const end = endMin >= 0 ? tuongLai(endMin) : quaKhu(-endMin);
  return {
    id: n,
    session_date: start,
    duration_minutes: 120,
    end_time: end,
    status: "scheduled",
    is_released: true,
    lesson_progress: { status: "not_started", missing: ["video"] },
    lesson: { id: n, order_index: n, title: `Buổi ${n}` },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    meeting_recording_id: null,
    recording_set_at: null,
    location: null,
    ...over,
  } as CohortSession;
}

/** 2 buổi đã qua, 1 buổi đang diễn ra (chưa qua), 5 buổi sau đó. */
const SESSIONS = [
  session(1, -14 * DAY),
  session(2, -7 * DAY),
  session(3, -60),
  session(4, 7 * DAY),
  session(5, 14 * DAY),
  session(6, 21 * DAY),
  session(7, 28 * DAY),
  session(8, 35 * DAY),
];

function stub(sessions: readonly CohortSession[]) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: [ENROLLMENT] });
    if (url.startsWith("/v1/me/cohorts/")) return json({ success: true, next_cursor: null, data: sessions });
    if (url === "/v1/me") {
      return json({ success: true, data: { id: 1, email: "a@b.c", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"] } });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

async function renderPage() {
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <SchedulePage params={Promise.resolve({ cohortId: "12" })} />
      </Suspense>,
      "/lop-cua-toi/12/lich-hoc",
    );
  });
  await waitFor(() => screen.getByRole("heading", { level: 1, name: "Lịch học" }));
}

const titlesIn = (region: HTMLElement) =>
  within(region).queryAllByRole("link").map((l) => l.querySelector("p")?.textContent).filter((t) => t != null);

test("ba nhóm theo thứ tự Tiếp theo → Sắp tới → Đã học, mỗi buổi đúng nhóm", async () => {
  const restore = stub(SESSIONS);
  try {
    await renderPage();
    assert.deepEqual(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
      ["Tiếp theo", "Sắp tới", "Đã học"],
    );
    const next = screen.getByRole("region", { name: "Tiếp theo" });
    assert.ok(within(next).getByText("Buổi 3"), "buổi đang diễn ra (chưa kết thúc) là Tiếp theo");
    const cta = within(next).getByRole("link", { name: /Xem buổi học/ });
    assert.equal(cta.getAttribute("href"), "/lop-cua-toi/12/buoi/3");

    const upcoming = screen.getByRole("region", { name: "Sắp tới" });
    assert.deepEqual(titlesIn(upcoming), ["Buổi 4", "Buổi 5", "Buổi 6"]);
    assert.equal(within(upcoming).getByRole("link", { name: /Buổi 4/ }).getAttribute("href"), "/lop-cua-toi/12/buoi/4");

    const past = screen.getByRole("region", { name: "Đã học" });
    assert.deepEqual(titlesIn(past), ["Buổi 2", "Buổi 1"], "buổi mới nhất lên đầu");
    const details = screen.getByTestId("lich-da-hoc") as HTMLDetailsElement;
    assert.equal(details.open, true, "Đã học mở sẵn để thấy ngay buổi vừa học");
    assert.ok(within(past).getByText("2 buổi đã qua"));
  } finally {
    restore();
    cleanup();
  }
});

test("Đã học: dòng tóm tắt có dấu hiệu bấm được — mũi tên xoay khi mở, chữ màu link", async () => {
  const restore = stub(SESSIONS);
  try {
    await renderPage();
    const details = screen.getByTestId("lich-da-hoc") as HTMLDetailsElement;
    const summary = details.querySelector("summary")!;
    const muiTen = summary.querySelector("svg.lucide-chevron-down");
    assert.ok(muiTen !== null, "summary phải có mũi tên");
    assert.equal(muiTen.getAttribute("aria-hidden"), "true");
    assert.match(muiTen.getAttribute("class") ?? "", /group-open:rotate-180/);
    assert.match(details.className, /\bgroup\b/);
    assert.match(summary.className, /\btext-primary\b/);
    assert.match(summary.className, /\bmin-h-11\b/);
    await act(async () => {
      fireEvent.click(summary);
    });
    assert.equal(details.open, false, "đang mở sẵn: bấm dòng tóm tắt thì gập lại");
  } finally {
    restore();
    cleanup();
  }
});

test("Sắp tới tối đa 3 buổi; 'Xem toàn bộ lịch' hiện phần còn lại", async () => {
  const restore = stub(SESSIONS);
  try {
    await renderPage();
    const upcoming = screen.getByRole("region", { name: "Sắp tới" });
    const more = within(upcoming).getByRole("button", { name: /Xem toàn bộ lịch/ });
    await act(async () => {
      fireEvent.click(more);
    });
    assert.deepEqual(titlesIn(upcoming), ["Buổi 4", "Buổi 5", "Buổi 6", "Buổi 7", "Buổi 8"]);
    assert.equal(within(upcoming).queryAllByRole("button", { name: /Xem toàn bộ lịch/ }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("không quá 3 buổi sắp tới ⇒ không có nút Xem toàn bộ lịch; không buổi đã qua ⇒ không nhóm Đã học", async () => {
  const restore = stub([session(4, 7 * DAY), session(5, 14 * DAY)]);
  try {
    await renderPage();
    assert.equal(screen.queryAllByRole("button", { name: /Xem toàn bộ lịch/ }).length, 0);
    assert.equal(screen.queryAllByRole("region", { name: "Đã học" }).length, 0);
    assert.deepEqual(titlesIn(screen.getByRole("region", { name: "Sắp tới" })), ["Buổi 5"]);
  } finally {
    restore();
    cleanup();
  }
});

test("groupLiveSchedule: buổi huỷ không làm Tiếp theo; buổi vừa kết thúc tính là đã qua", () => {
  const now = new Date();
  const ended = session(1, -120);
  const cancelled = session(2, DAY, { status: "cancelled" });
  const later = session(3, 2 * DAY);
  const g = groupLiveSchedule([{ ...ended, end_time: now.toISOString() }, cancelled, later], now);
  assert.equal(g.next?.id, 3);
  assert.deepEqual(g.upcoming.map((s) => s.id), [2]);
  assert.deepEqual(g.past.map((s) => s.id), [1]);
});

test("groupLiveSchedule: chưa tới end_time thì chưa qua — kể cả status 'live' hay 'completed' — và vẫn là Tiếp theo", () => {
  const now = new Date();
  for (const status of ["live", "completed"]) {
    const dangDienRa = session(1, -60, { status });
    const later = session(2, 2 * DAY);
    const g = groupLiveSchedule([dangDienRa, later], now);
    assert.deepEqual(g.past.map((s) => s.id), [], status);
    assert.equal(g.next?.id, 1, status);
    assert.deepEqual(g.upcoming.map((s) => s.id), [2], status);
  }
});

test("trang Lịch học: buổi đang diễn ra (live, chưa hết giờ) là Tiếp theo, không nằm ở Đã học", async () => {
  const restore = stub([session(1, -14 * DAY), session(2, -60, { status: "live" }), session(3, 7 * DAY)]);
  try {
    await renderPage();
    const next = screen.getByRole("region", { name: "Tiếp theo" });
    assert.ok(within(next).getByText("Buổi 2"));
    const past = screen.getByRole("region", { name: "Đã học" });
    assert.deepEqual(titlesIn(past), ["Buổi 1"]);
  } finally {
    restore();
    cleanup();
  }
});

test("Đã học: buổi đã kết thúc không hiện 'Vào phòng học' hay mật khẩu", async () => {
  const meeting = { meeting_provider: "zoom", meeting_url: "https://zoom.example/j/1", meeting_passcode: "123456" };
  const restore = stub([session(1, -14 * DAY, meeting), session(2, -7 * DAY, meeting), session(4, 7 * DAY, meeting)]);
  try {
    await renderPage();
    const past = screen.getByRole("region", { name: "Đã học" });
    assert.deepEqual(titlesIn(past), ["Buổi 2", "Buổi 1"]);
    assert.equal(within(past).queryAllByRole("link", { name: /Vào phòng học/ }).length, 0);
    assert.doesNotMatch(past.textContent ?? "", /Mật khẩu|123456|chưa có link phòng học/);
  } finally {
    restore();
    cleanup();
  }
});

test("Sắp tới: buổi chưa diễn ra vẫn giữ 'Vào phòng học' + mật khẩu", async () => {
  const meeting = { meeting_provider: "zoom", meeting_url: "https://zoom.example/j/1", meeting_passcode: "123456" };
  const restore = stub([session(4, 7 * DAY, meeting), session(5, 14 * DAY, meeting)]);
  try {
    await renderPage();
    const upcoming = screen.getByRole("region", { name: "Sắp tới" });
    assert.equal(within(upcoming).getAllByRole("link", { name: /Vào phòng học/ }).length, 1);
    assert.match(upcoming.textContent ?? "", /Mật khẩu: 123456/);
  } finally {
    restore();
    cleanup();
  }
});

test("Thẻ đầu trang: ← tên lớp, h1 'Lịch học' không icon; mọi khối là thẻ; câu múi giờ đúng một lần ở chân thẻ lịch", async () => {
  const restore = stub(SESSIONS);
  try {
    await renderPage();
    const h1 = screen.getByRole("heading", { level: 1, name: "Lịch học" });
    assert.equal(h1.querySelectorAll("svg").length, 0);
    const the = h1.closest("section")!;
    assert.equal(within(the).getByRole("link", { name: /^← K01$/ }).getAttribute("href"), "/lop-cua-toi/12");
    const main = screen.getByRole("main");
    assert.ok(Array.from(main.children).every((c) => c.getAttribute("data-variant") !== null), "mỗi con trực tiếp của main là một Card");
    const cau = screen.getAllByText(/^Tất cả giờ theo /);
    assert.equal(cau.length, 1, "một câu múi giờ cho cả màn");
    assert.equal(cau[0]!.textContent, "Tất cả giờ theo Giờ Việt Nam (GMT+7).");
    assert.ok(cau[0]!.closest("[data-variant]") !== the, "câu múi giờ ở chân thẻ lịch, không ở thẻ đầu trang");
  } finally {
    restore();
    cleanup();
  }
});

test("lớp live chưa có buổi nào ⇒ EmptyState 'Chưa có buổi học nào trong lớp này.' trong thẻ 'Danh sách buổi học'", async () => {
  const restore = stub([]);
  try {
    await renderPage();
    const cau = await waitFor(() => screen.getByText("Chưa có buổi học nào trong lớp này."));
    assert.ok(cau.closest(".bg-background") !== null, "khối EmptyState");
    assert.equal(within(cau.closest("section")!).getByRole("heading", { level: 2 }).textContent, "Danh sách buổi học");
  } finally {
    restore();
    cleanup();
  }
});
