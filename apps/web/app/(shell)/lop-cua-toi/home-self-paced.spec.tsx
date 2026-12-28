/**
 * `CohortHomePage` — D15 (DR §7, Plan C task 6): lớp `self_paced` thay khối đếm giờ
 * (`DynamicPrimaryCard`) + "Các buổi sắp tới" bằng tiến độ + "Bài tiếp theo".
 *
 * Acceptance T6 counterexample: "Chỉ đổi nhãn tab, vẫn render DynamicPrimaryCard" — test dưới đây
 * khẳng định PHỦ ĐỊNH mọi câu chữ riêng của `DynamicPrimaryCard` (cả bốn nhánh JIT), không chỉ
 * khẳng định "Bài tiếp theo" có mặt (khẳng định dương không phân biệt được ca cả hai cùng render).
 *
 * ⚠️ ĐẶT NGOÀI `[cohortId]/` — cùng lý do `home-assignments-degraded.spec.tsx`/`touch-targets.spec.tsx`
 * đã ghi: `node:test` diễn giải `[...]` trong đường dẫn FILE SPEC làm glob, chạy 0 test ÂM THẦM.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import CohortHomePage from "./[cohortId]/page.js";

const ME = {
  id: 1,
  email: "hocvien@example.test",
  ho_ten: "Panda",
  avatar_url: null,
  sdt: null,
  roles: ["student"],
};

function enrollment(deliveryMode: string) {
  return {
    id: 9,
    status: "active",
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: "2026-09-01T00:00:00.000Z",
    cohort: {
      id: 12,
      code: "K01",
      title: "K01 (khoá có sẵn)",
      status: "active",
      delivery_mode: deliveryMode,
      start_date: "2026-09-01",
      timezone: "Asia/Ho_Chi_Minh",
      course: { id: 1, slug: "s", title: "t" },
    },
    // lessons_completed=1 -> "Bài tiếp theo" phải là buổi order_index=2 (session 102 bên dưới).
    progress: { lessons_total: 3, lessons_completed: 1, assignments_total: 0, assignments_passed: 0 },
  };
}

/** Ba buổi CÙNG `session_date` (D15 — lớp tự học mở hết ngay, không phải lỗi fixture). */
const SESSIONS = [
  {
    id: 101,
    session_date: "2026-09-01T00:00:00.000Z",
    duration_minutes: 60,
    end_time: "2026-09-01T01:00:00.000Z",
    status: "scheduled",
    is_released: true,
    lesson_progress: { status: "completed", missing: [] },
    lesson: { id: 101, order_index: 1, title: "Bài 1" },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    recording_set_at: null,
    location: null,
  },
  {
    id: 102,
    session_date: "2026-09-01T00:00:00.000Z",
    duration_minutes: 60,
    end_time: "2026-09-01T01:00:00.000Z",
    status: "scheduled",
    is_released: true,
    lesson_progress: { status: "not_started", missing: ["video"] },
    lesson: { id: 102, order_index: 2, title: "Bài 2 — nên là Bài tiếp theo" },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    recording_set_at: null,
    location: null,
  },
  {
    id: 103,
    session_date: "2026-09-01T00:00:00.000Z",
    duration_minutes: 60,
    end_time: "2026-09-01T01:00:00.000Z",
    status: "scheduled",
    is_released: true,
    lesson_progress: { status: "not_started", missing: ["video"] },
    lesson: { id: 103, order_index: 3, title: "Bài 3" },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    recording_set_at: null,
    location: null,
  },
];

function stubHome(deliveryMode: string, assignments: readonly unknown[] = [], sessions: readonly unknown[] = SESSIONS) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/assignments")) return json({ success: true, next_cursor: null, data: assignments });
    if (url.startsWith("/v1/me/cohorts/")) return json({ success: true, next_cursor: null, data: sessions });
    if (url.startsWith("/v1/me/enrollments")) {
      return json({ success: true, next_cursor: null, data: [enrollment(deliveryMode)] });
    }
    if (url === "/v1/me") return json({ success: true, data: ME });
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

async function renderHome() {
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <CohortHomePage params={Promise.resolve({ cohortId: "12" })} />
      </Suspense>,
    );
  });
}

function assignment(over: Record<string, unknown> = {}) {
  return {
    assignment_id: 501,
    title: "Bài X cần sửa",
    max_attempts: 2,
    cohort_id: 12,
    session_id: 102,
    deadline: null,
    is_overdue: false,
    latest_submission: null,
    attempts_used: 0,
    attempts_remaining: 2,
    ...over,
  };
}

function futureSession(id: number, title: string) {
  const start = new Date(Date.now() + id * 24 * 60 * 60 * 1000);
  return {
    ...SESSIONS[0],
    id,
    session_date: start.toISOString(),
    end_time: new Date(start.getTime() + 60 * 60 * 1000).toISOString(),
    lesson: { id, order_index: id, title },
  };
}

test("lớp tự học (self_paced): render DynamicPrimaryCard theo tiến độ + bài tiếp theo", async () => {
  const restore = stubHome("self_paced");
  try {
    await renderHome();
    await waitFor(() => assert.ok(screen.getByText("Bài học tiếp theo")));
    const bodyText = document.body.textContent ?? "";
    assert.match(bodyText, /Bài học tiếp theo/);
    // `resolveJitState` tự học chọn đúng bài kế tiếp theo tiến độ (1 -> order 2).
    assert.match(bodyText, /Bài 2 — nên là Bài tiếp theo/);
  } finally {
    restore();
    cleanup();
  }
});

test("lớp tự học: hiện 'Nội dung khoá học', không hiện lịch live 'Sắp tới'", async () => {
  const restore = stubHome("self_paced");
  try {
    await renderHome();
    await waitFor(() => assert.ok(screen.getByText("Bài học tiếp theo")));
    assert.ok(screen.getByText("Nội dung khoá học"));
    assert.equal(screen.queryAllByText("Sắp tới").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("lớp live (mặc định): render DynamicPrimaryCard + 'Sắp tới' (đối chứng)", async () => {
  const restore = stubHome("live");
  try {
    await renderHome();
    await waitFor(() => assert.ok(screen.getByText("Sắp tới")));
    assert.equal(screen.queryAllByText("Bài tiếp theo").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("P2-5 trang: lớp tự học có needs_revision render hero feedback, nhưng dấu bài tiếp theo vẫn theo tiến độ", async () => {
  const restore = stubHome("self_paced", [assignment({ latest_submission: { id: 1, attempt_no: 1, status: "needs_revision", submitted_at: "2026-09-01T00:00:00.000Z", is_late: false } })]);
  try {
    await renderHome();
    await waitFor(() => assert.ok(screen.getByText("Cần sửa bài")));
    assert.ok(screen.getByRole("heading", { name: "Bài X cần sửa" }));
    const continueLink = screen.getByRole("link", { name: "Tiếp tục" });
    assert.equal(continueLink.getAttribute("href"), "/lop-cua-toi/12/buoi/102");
  } finally {
    restore();
    cleanup();
  }
});

test("P2-polish-2: hero deadline bài X là việc duy nhất -> Todo nói 'Ngoài việc ở trên', không lặp bài X", async () => {
  const deadline = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const restore = stubHome("self_paced", [assignment({ title: "Bài X sắp hạn", deadline })]);
  try {
    await renderHome();
    await waitFor(() => assert.ok(screen.getByText("Sắp đến hạn")));
    const todo = screen.getByRole("heading", { name: "Việc cần làm" }).closest("section");
    assert.ok(todo);
    assert.doesNotMatch(todo.textContent ?? "", /Bài X sắp hạn/);
    assert.match(todo.textContent ?? "", /Ngoài việc ở trên, chưa có việc nào khác\./);
  } finally {
    restore();
    cleanup();
  }
});

test("P2-polish-2: lớp không có bài và hero next-session giữ câu Todo rỗng cũ", async () => {
  const restore = stubHome("live", [], [futureSession(1, "Buổi tiếp theo")]);
  try {
    await renderHome();
    await waitFor(() => assert.ok(screen.getByText("Buổi học tiếp theo")));
    const todo = screen.getByRole("heading", { name: "Việc cần làm" }).closest("section");
    assert.ok(todo);
    assert.match(todo.textContent ?? "", /Không có việc gì cần làm ngay lúc này\./);
  } finally {
    restore();
    cleanup();
  }
});

test("Home live: mobile 'Sắp tới' ẩn buổi thứ ba kế tiếp, không quá ba buổi; desktop 'Lịch học của lớp' có buổi tiếp theo + tối đa năm buổi kế", async () => {
  const restore = stubHome("live", [], [
    futureSession(1, "Buổi 1 mobile"),
    futureSession(2, "Buổi 2 mobile"),
    futureSession(3, "Buổi 3 mobile"),
    futureSession(4, "Buổi 4 mobile"),
    futureSession(5, "Buổi 5 mobile"),
    futureSession(6, "Buổi 6 mobile"),
    futureSession(7, "Buổi 7 mobile"),
  ]);
  try {
    await renderHome();
    const mobile = (await waitFor(() => screen.getByRole("heading", { name: "Sắp tới" }).closest("section"))) as HTMLElement;
    const desktop = screen.getByRole("heading", { name: "Lịch học của lớp" }).closest("section") as HTMLElement;
    const titles = (box: HTMLElement) => within(box).getAllByRole("listitem").map((li) => li.querySelector("p")?.textContent);
    // Mobile: buổi 1 là thẻ JIT nên danh sách bắt đầu từ buổi 2; ba buổi, buổi thứ ba (Buổi 4) ẩn dưới `lg`.
    assert.deepEqual(titles(mobile), ["Buổi 2 mobile", "Buổi 3 mobile", "Buổi 4 mobile"]);
    assert.match(within(mobile).getByText("Buổi 4 mobile").closest("li")?.className ?? "", /hidden lg:list-item/);
    // Desktop: buổi trong thẻ JIT rồi năm buổi kế tiếp, không ẩn dòng nào.
    assert.deepEqual(titles(desktop), ["Buổi 1 mobile", "Buổi 2 mobile", "Buổi 3 mobile", "Buổi 4 mobile", "Buổi 5 mobile", "Buổi 6 mobile"]);
    assert.ok(within(desktop).getAllByRole("listitem").every((li) => !/hidden/.test(li.className)));
  } finally {
    restore();
    cleanup();
  }
});

test("C7 + C8: Home tự học — tiến độ đếm theo 'bài'; 'Nội dung khoá học' có chữ trạng thái cho từng bài", async () => {
  const restore = stubHome("self_paced");
  try {
    await renderHome();
    const khoi = await waitFor(() => screen.getByText("Nội dung khoá học").closest("section") as HTMLElement);
    assert.ok(screen.getByText("Đã học 1/3 bài"));
    assert.equal(screen.queryAllByText(/Đã học \d+\/\d+ buổi/).length, 0);
    const hang = within(khoi).getAllByRole("listitem");
    assert.deepEqual(hang.map((li) => li.getAttribute("data-state")), ["done", "todo", "todo"]);
    assert.ok(within(hang[0]!).getByText("Đã hoàn thành"));
    assert.ok(within(hang[1]!).getByText("Chưa học"));
    assert.ok(within(hang[2]!).getByText("Chưa học"));
  } finally {
    restore();
    cleanup();
  }
});

test("Home lớp: không còn dải ảnh bìa; thẻ đầu trang giữ h1 tên lớp trước thẻ JIT", async () => {
  const original = globalThis.fetch;
  const stubbed = stubHome("self_paced");
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await inner(input, init);
    if (!String(input).startsWith("/v1/me/enrollments")) return res;
    const body = (await res.json()) as { data: Array<{ cohort: { course: Record<string, unknown> } }> };
    body.data[0]!.cohort.course.thumbnailUrl = "https://r2.test/get/bia.png";
    return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    await renderHome();
    const h1 = await waitFor(() => screen.getByRole("heading", { level: 1 }));
    assert.ok(screen.queryByTestId("course-cover") === null, "ảnh bìa không còn ở trang chủ lớp");
    assert.ok(document.querySelector('img[src="https://r2.test/get/bia.png"]') === null);
    const hero = await waitFor(() => screen.getByTestId("cohort-home-grid"));
    assert.ok(h1.compareDocumentPosition(hero) & Node.DOCUMENT_POSITION_FOLLOWING, "tiêu đề lớp đứng trước thẻ JIT");
  } finally {
    stubbed();
    globalThis.fetch = original;
    cleanup();
  }
});
