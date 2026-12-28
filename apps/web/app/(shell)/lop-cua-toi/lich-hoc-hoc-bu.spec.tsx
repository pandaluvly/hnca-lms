/**
 * `/lop-cua-toi/[cohortId]/lich-hoc` — mục "Lịch học bù" (DR hoc-bu §B6): mỗi lịch học bù đang hiệu lực
 * là một dòng "Học bù buổi {n}: {tên buổi}" trỏ tới chi tiết buổi học bù; không có lịch ⇒ không có mục.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import { tuongLai } from "../../../test/clock.js";
import SchedulePage from "./[cohortId]/lich-hoc/page.js";
import { formatSessionWhen } from "@/lib/format";
import { HocBuList } from "@/components/course/HocBuList.js";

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

const SESSION = {
  id: 3,
  session_date: tuongLai(60),
  duration_minutes: 120,
  end_time: tuongLai(180),
  status: "scheduled",
  is_released: true,
  lesson_progress: { status: "not_started", missing: ["video"] },
  lesson: { id: 3, order_index: 3, title: "Buổi 3" },
  assignment_deadline: null,
  meeting_provider: null,
  meeting_url: null,
  meeting_passcode: null,
  meeting_recording_id: null,
  recording_set_at: null,
  location: null,
};

const HOC_BU = [
  {
    id: "7",
    buoi_goc: { so_thu_tu: 2, ten_buoi: "Prompt cơ bản" },
    buoi_bu: { id: 901, session_date: tuongLai(2 * 24 * 60), duration_minutes: 120, end_time: tuongLai(2 * 24 * 60 + 120), timezone: "Asia/Tokyo" },
  },
];

function stub(hocBu: unknown[] | "loi") {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: [ENROLLMENT] });
    if (url === "/v1/me/cohorts/12/hoc-bu") {
      return hocBu === "loi"
        ? json({ success: false, error: { code: "INTERNAL_ERROR", message: "x", details: null, correlation_id: "c" } }, 500)
        : json({ success: true, data: hocBu });
    }
    if (url.startsWith("/v1/me/cohorts/")) return json({ success: true, next_cursor: null, data: [SESSION] });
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

test("trang lịch học hiện mục học bù: tên buổi gốc, link tới chi tiết buổi học bù", async () => {
  const restore = stub(HOC_BU);
  try {
    await renderPage();
    const muc = screen.getByRole("region", { name: "Lịch học bù" });
    const link = within(muc).getByRole("link");
    const ngayGio = formatSessionWhen(HOC_BU[0]!.buoi_bu.session_date, HOC_BU[0]!.buoi_bu.end_time, "Asia/Tokyo", new Date());
    assert.equal(link.textContent, `Học bù buổi 2: Prompt cơ bản — ${ngayGio}`);
    assert.equal(link.getAttribute("href"), "/lop-cua-toi/12/buoi/901");
  } finally {
    restore();
    cleanup();
  }
});

test("không có lịch học bù ⇒ không có mục; lỗi tải học bù không làm hỏng lịch học", async () => {
  for (const hocBu of [[], "loi"] as const) {
    const restore = stub(hocBu as unknown[] | "loi");
    try {
      await renderPage();
      assert.ok(screen.queryByRole("region", { name: "Lịch học bù" }) === null, "không vẽ mục học bù");
      assert.ok(screen.getByText("Buổi 3"), "lịch học vẫn hiện");
    } finally {
      restore();
      cleanup();
    }
  }
});

test("HocBuList: giờ theo múi giờ của lớp chứa buổi bù, không theo lớp gốc", async () => {
  await act(async () => {
    renderInShell(
      <HocBuList
        items={[{ cohortId: 12, hocBu: { ...HOC_BU[0]!, buoi_bu: { ...HOC_BU[0]!.buoi_bu, session_date: "2026-10-20T12:00:00.000Z", end_time: "2026-10-20T14:00:00.000Z", timezone: "Asia/Tokyo" } } }]}
        now={new Date("2026-10-01T00:00:00.000Z")}
      />,
      "/x",
    );
  });
  assert.equal(within(screen.getByRole("region", { name: "Lịch học bù" })).getByRole("link").textContent, "Học bù buổi 2: Prompt cơ bản — T3, 20/10 · 21:00 – 23:00", "12:00Z = 21:00 Tokyo (lớp gốc ở Việt Nam sẽ ra 19:00)");
  cleanup();
});
