/**
 * `CohortHomePage` — khối "Lịch học bù" (DC-hoc-bu-completed-va-lop-cua-toi Phần 2): chỉ mục của lớp đang
 * xem, chỉ buổi bù chưa kết thúc, lỗi tải học bù không làm hỏng Home.
 *
 * Spec nằm cạnh `[cohortId]/`, không bên trong — lý do ở `home-assignments-degraded.spec.tsx`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import { quaKhu, tuongLai } from "../../../test/clock.js";
import CohortHomePage from "./[cohortId]/page.js";

function enrollment(cohortId: number) {
  return {
    id: 100 + cohortId,
    status: "active",
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: null,
    cohort: {
      id: cohortId,
      code: `K${cohortId}`,
      title: `Lớp ${cohortId}`,
      status: "in_progress",
      delivery_mode: "live",
      start_date: "2026-09-14",
      timezone: "Asia/Ho_Chi_Minh",
      course: { id: 1, slug: "s", title: "t" },
    },
    progress: { lessons_total: 9, lessons_completed: 4, assignments_total: 0, assignments_passed: 0 },
  };
}

function hocBu(id: string, buoiBuId: number, endOffset: number) {
  return {
    id,
    buoi_goc: { so_thu_tu: 2, ten_buoi: "Prompt cơ bản" },
    buoi_bu: {
      id: buoiBuId,
      session_date: endOffset >= 0 ? tuongLai(endOffset - 120) : quaKhu(-endOffset + 120),
      duration_minutes: 120,
      end_time: endOffset >= 0 ? tuongLai(endOffset) : quaKhu(-endOffset),
      timezone: "Asia/Ho_Chi_Minh",
    },
  };
}

function stub(hocBuTheoLop: Readonly<Record<number, readonly unknown[] | "loi">>) {
  const original = globalThis.fetch;
  const hocBuCalls: number[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const hocBuUrl = /^\/v1\/me\/cohorts\/(\d+)\/hoc-bu$/.exec(url);
    if (hocBuUrl !== null) {
      const cohortId = Number(hocBuUrl[1]);
      hocBuCalls.push(cohortId);
      const data = hocBuTheoLop[cohortId] ?? [];
      return data === "loi"
        ? json({ success: false, error: { code: "INTERNAL_ERROR", message: "hỏng", details: null, correlation_id: "c" } }, 500)
        : json({ success: true, data });
    }
    if (url.startsWith("/v1/me/assistant/sessions")) return json({ success: true, data: { sessions: [] } });
    if (url.startsWith("/v1/me/assignments") || url.startsWith("/v1/me/cohorts/")) return json({ success: true, next_cursor: null, data: [] });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: [enrollment(12), enrollment(13)] });
    if (url === "/v1/me") {
      return json({ success: true, data: { id: 1, email: "a@b.c", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"] } });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return { hocBuCalls, restore: () => void (globalThis.fetch = original) };
}

async function renderHome(cohortId: string) {
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <CohortHomePage params={Promise.resolve({ cohortId })} />
      </Suspense>,
      `/lop-cua-toi/${cohortId}`,
    );
  });
  await waitFor(() => screen.getByTestId("cohort-home-grid"));
}

function hocBuRegion(): HTMLElement[] {
  return screen.queryAllByRole("region", { name: "Lịch học bù" });
}

test("Home lớp gốc có buổi bù tương lai ⇒ hiện khối 'Lịch học bù', link tới chi tiết buổi bù, đứng trên lưới nội dung", async () => {
  const s = stub({ 12: [hocBu("7", 901, 2 * 24 * 60)] });
  try {
    await renderHome("12");
    const regions = hocBuRegion();
    assert.equal(regions.length, 1);
    const links = within(regions[0]!).getAllByRole("link");
    assert.equal(links.length, 1);
    assert.match(links[0]!.textContent ?? "", /^Học bù buổi 2: Prompt cơ bản — (T[2-7]|CN), \d{2}\/\d{2}(\/\d{4})? · \d{2}:\d{2} – \d{2}:\d{2}$/);
    assert.equal(links[0]!.getAttribute("href"), "/lop-cua-toi/12/buoi/901");
    const grid = screen.getByTestId("cohort-home-grid");
    assert.ok((regions[0]!.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
    assert.deepEqual(s.hocBuCalls, [12]);
  } finally {
    s.restore();
    cleanup();
  }
});

test("Home lớp khác (không có buổi bù) ⇒ không có khối, chỉ hỏi học bù của chính lớp đó", async () => {
  const s = stub({ 12: [hocBu("7", 901, 2 * 24 * 60)] });
  try {
    await renderHome("13");
    assert.equal(hocBuRegion().length, 0);
    assert.equal(screen.queryAllByRole("heading", { name: "Lịch học bù" }).length, 0);
    assert.deepEqual(s.hocBuCalls, [13]);
  } finally {
    s.restore();
    cleanup();
  }
});

test("Home: buổi bù đã kết thúc ⇒ không hiện khối", async () => {
  const s = stub({ 12: [hocBu("7", 901, -60)] });
  try {
    await renderHome("12");
    assert.equal(hocBuRegion().length, 0);
  } finally {
    s.restore();
    cleanup();
  }
});

test("Home: tải học bù lỗi 500 ⇒ Home vẫn hiện đủ, không có khối", async () => {
  const s = stub({ 12: "loi" });
  try {
    await renderHome("12");
    assert.equal(hocBuRegion().length, 0);
    assert.ok(screen.getByRole("heading", { name: "Việc cần làm" }));
    assert.equal(screen.queryAllByRole("alert").length, 0);
  } finally {
    s.restore();
    cleanup();
  }
});
