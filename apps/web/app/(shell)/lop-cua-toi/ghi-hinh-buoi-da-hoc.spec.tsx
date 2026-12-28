/**
 * Trang lớp `/lop-cua-toi/[cohortId]` của lớp live: trạng thái hiển thị suy từ GIỜ THẬT chứ không từ cột `status`
 * (DB không tự đổi `cohort_sessions.status` hay `cohorts.status`), và ghi hình buổi đã học tới được ngay từ trang lớp.
 *
 * Mọi fixture giữ đúng trạng thái prod: buổi `scheduled`, lớp `enrollment_open`; chỉ giờ khác nhau.
 * Spec nằm cạnh `[cohortId]/`, không bên trong — lý do ở `home-assignments-degraded.spec.tsx`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import { quaKhu, tuongLai } from "../../../test/clock.js";
import CohortHomePage from "./[cohortId]/page.js";
import type { CohortSession } from "@/lib/schemas";

const DAY = 24 * 60;

function enrollment(over: { cohortStatus?: string; lessonsCompleted?: number } = {}) {
  return {
    id: 9,
    status: "active",
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: "2026-09-01T00:00:00.000Z",
    cohort: {
      id: 12,
      code: "K07",
      title: "Lớp K07",
      status: over.cohortStatus ?? "enrollment_open",
      delivery_mode: "live",
      start_date: "2026-09-01",
      timezone: "Asia/Ho_Chi_Minh",
      course: { id: 1, slug: "s", title: "t" },
    },
    progress: { lessons_total: 3, lessons_completed: over.lessonsCompleted ?? 0, assignments_total: 0, assignments_passed: 0 },
  };
}

/** Buổi thứ `n`, bắt đầu `startMin` phút so với bây giờ (âm = quá khứ), dài 120 phút, luôn `scheduled` như trong DB. */
function session(n: number, startMin: number, over: Partial<CohortSession> = {}): CohortSession {
  const start = startMin >= 0 ? tuongLai(startMin) : quaKhu(-startMin);
  const endMin = startMin + 120;
  const end = endMin >= 0 ? tuongLai(endMin) : quaKhu(-endMin);
  return {
    id: 100 + n,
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
    recording_set_at: null,
    location: null,
    ...over,
  } as CohortSession;
}

function stub(sessions: readonly CohortSession[], cohort: ReturnType<typeof enrollment> = enrollment()) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: [cohort] });
    if (/^\/v1\/me\/cohorts\/\d+\/sessions/.test(url)) return json({ success: true, next_cursor: null, data: sessions });
    if (url === "/v1/me") {
      return json({ success: true, data: { id: 1, email: "a@b.c", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"] } });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

async function moTrang() {
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <CohortHomePage params={Promise.resolve({ cohortId: "12" })} />
      </Suspense>,
      "/lop-cua-toi/12",
    );
  });
  await waitFor(() => screen.getByRole("heading", { level: 1, name: "Lớp K07" }));
}

test("buổi đã dạy xong dù DB còn 'scheduled': đầu trang ghi 'Đã học 2/3 buổi' và 'Đang học', không còn 'Đã học 0/3' hay 'Sắp khai giảng'", async () => {
  const restore = stub([session(1, -3 * DAY), session(2, -1 * DAY), session(3, 7 * DAY)]);
  try {
    await moTrang();
    const dauTrang = screen.getByRole("heading", { level: 1, name: "Lớp K07" }).closest("header") ?? document.body;
    assert.ok(within(dauTrang as HTMLElement).getByText("Đã học 2/3 buổi"));
    assert.equal(screen.queryAllByText("Sắp khai giảng").length, 0);
    assert.equal(screen.queryAllByText("Đang mở đăng ký").length, 0);
    assert.ok(within(dauTrang as HTMLElement).getByText("Đang học"));
  } finally {
    restore();
    cleanup();
  }
});

test("tới ghi hình buổi đã học trong một lần bấm từ trang lớp: nút 'Xem lại ghi hình' dẫn thẳng tới khối ghi hình của buổi mới nhất", async () => {
  const restore = stub([session(1, -3 * DAY), session(2, -1 * DAY), session(3, 7 * DAY)]);
  try {
    await moTrang();
    const the = screen.getByRole("region", { name: "Buổi đã học gần nhất" });
    assert.ok(within(the).getByText("Buổi 2"), "buổi gần nhất là buổi 2, không phải buổi 1");
    const nut = within(the).getByRole("link", { name: /Xem lại ghi hình/ });
    assert.equal(nut.getAttribute("href"), "/lop-cua-toi/12/buoi/102#ghi-hinh");
    assert.ok(nut.classList.contains("bg-secondary") && !nut.classList.contains("bg-primary"), "nút phụ: nút chính của trang lớp thuộc thẻ việc tiếp theo");
    const tatCa = within(the).getByRole("link", { name: /Xem tất cả 2 buổi đã học/ });
    assert.equal(tatCa.getAttribute("href"), "/lop-cua-toi/12/lich-hoc");
  } finally {
    restore();
    cleanup();
  }
});

test("buổi đang diễn ra chưa hết giờ (API trả 'live', ví dụ sau một lượt Zoom kết thúc giữa chừng): không là buổi đã học, đếm khớp, danh sách ghi 'Đang diễn ra'", async () => {
  const restore = stub([session(1, -3 * DAY), session(2, -60, { status: "live" }), session(3, 7 * DAY)]);
  try {
    await moTrang();
    assert.ok(screen.getByText("Đã học 1/3 buổi"));
    const the = screen.getByRole("region", { name: "Buổi đã học gần nhất" });
    assert.ok(within(the).getByText("Buổi 1"), "buổi gần nhất là buổi đã hết giờ");
    assert.equal(within(the).queryAllByRole("link", { name: /Xem tất cả/ }).length, 0, "một buổi đã học ⇒ không có liên kết 'xem tất cả'");
    const lich = screen.getByRole("region", { name: "Lịch học của lớp" });
    assert.ok(within(within(lich).getByRole("link", { name: /Buổi 2/ })).getByText("Đang diễn ra"));
  } finally {
    restore();
    cleanup();
  }
});

test("buổi đã huỷ đã qua giờ không tính là buổi đã học và không là buổi gần nhất", async () => {
  const restore = stub([session(1, -3 * DAY), session(2, -1 * DAY, { status: "cancelled" }), session(3, 7 * DAY)]);
  try {
    await moTrang();
    assert.ok(screen.getByText("Đã học 1/3 buổi"));
    const the = screen.getByRole("region", { name: "Buổi đã học gần nhất" });
    assert.ok(within(the).getByText("Buổi 1"));
    assert.equal(within(the).queryAllByRole("link", { name: /Xem tất cả/ }).length, 0, "chỉ một buổi đã học ⇒ không có liên kết 'xem tất cả'");
  } finally {
    restore();
    cleanup();
  }
});

test("chưa có buổi nào kết thúc: không có thẻ 'Buổi đã học gần nhất'", async () => {
  const restore = stub([session(1, 2 * DAY), session(2, 9 * DAY), session(3, 16 * DAY)]);
  try {
    await moTrang();
    assert.equal(screen.queryAllByRole("region", { name: "Buổi đã học gần nhất" }).length, 0);
    assert.ok(screen.getByText("Đã học 0/3 buổi"));
    assert.ok(screen.getByText("Sắp khai giảng"));
  } finally {
    restore();
    cleanup();
  }
});

test("buổi đang diễn ra: danh sách cũng ghi 'Đang diễn ra' như thẻ lớn, không ghi 'Sắp diễn ra' cho buổi đó", async () => {
  const restore = stub([session(1, -30), session(2, 7 * DAY), session(3, 14 * DAY)]);
  try {
    await moTrang();
    const lich = screen.getByRole("region", { name: "Lịch học của lớp" });
    const dong = within(lich).getByRole("link", { name: /Buổi 1/ });
    assert.ok(within(dong).getByText("Đang diễn ra"));
    assert.equal(within(dong).queryAllByText("Sắp diễn ra").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("lớp tự học không có thẻ 'Buổi đã học gần nhất' và giữ nhãn lớp ở cột dù mọi buổi đã qua giờ", async () => {
  const selfPaced = enrollment({ cohortStatus: "in_progress", lessonsCompleted: 1 });
  selfPaced.cohort.delivery_mode = "self_paced";
  const restore = stub([session(1, -3 * DAY), session(2, -3 * DAY), session(3, -3 * DAY)], selfPaced);
  try {
    await moTrang();
    assert.equal(screen.queryAllByRole("region", { name: "Buổi đã học gần nhất" }).length, 0);
    assert.equal(screen.queryAllByText("Đã kết thúc").length, 0);
  } finally {
    restore();
    cleanup();
  }
});
