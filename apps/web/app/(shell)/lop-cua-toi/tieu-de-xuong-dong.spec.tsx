/**
 * Tên bài tập / tên lớp dài ở 390px (QA 2026-10-03): xuống tối đa hai dòng thay vì cắt một dòng,
 * và trạng thái + nút xem không chiếm một cột bên phải trên mobile (xếp xuống dưới tên bài).
 *
 * jsdom không dựng layout — khoá bằng class thật của phần tử (cùng cách `touch-targets.spec.tsx`).
 * Spec nằm cạnh `[cohortId]/`, không bên trong — lý do ở `home-assignments-degraded.spec.tsx`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import AssignmentsPage from "./[cohortId]/bai-tap/page.js";
import MyCohortsPage from "./page.js";

const LONG_COHORT = "Cơ bản K1 — Lớp tối thứ Ba dành cho người mới bắt đầu (QA)";
const LONG_ASSIGNMENT = "Bài tập 2: Soạn email xin nghỉ phép và báo cáo tuần bằng trợ lý AI";

const ENROLLMENT = {
  id: 9,
  status: "active",
  enrolled_at: "2026-09-01T00:00:00.000Z",
  activated_at: "2026-09-01T00:00:00.000Z",
  cohort: {
    id: 12,
    code: "K01",
    title: LONG_COHORT,
    status: "in_progress",
    delivery_mode: "live",
    start_date: "2026-09-01",
    timezone: "Asia/Ho_Chi_Minh",
    course: { id: 1, slug: "s", title: "t" },
  },
  progress: { lessons_total: 4, lessons_completed: 0, assignments_total: 1, assignments_passed: 0 },
};

const ASSIGNMENT = {
  assignment_id: 7,
  title: LONG_ASSIGNMENT,
  max_attempts: 5,
  cohort_id: 12,
  session_id: 3,
  deadline: "2026-10-06T10:00:00.000Z",
  is_overdue: false,
  latest_submission: { id: 100, attempt_no: 1, status: "submitted", submitted_at: "2026-10-01T10:00:00.000Z", is_late: false },
  attempts_used: 1,
  attempts_remaining: 4,
};

function stub() {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/assistant/sessions")) return json({ success: true, data: { sessions: [] } });
    if (url.startsWith("/v1/me/assignments")) return json({ success: true, next_cursor: null, data: [ASSIGNMENT] });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: [ENROLLMENT] });
    if (url === "/v1/me") {
      return json({ success: true, data: { id: 1, email: "a@b.c", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"] } });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

function assertWrapsTwoLines(el: HTMLElement, o: string) {
  assert.doesNotMatch(el.className, /\btruncate\b/, `${o}: còn truncate (cắt một dòng) trong "${el.className}"`);
  assert.match(el.className, /\bline-clamp-2\b/, `${o}: thiếu line-clamp-2 trong "${el.className}"`);
  assert.match(el.className, /\bbreak-words\b/, `${o}: thiếu break-words trong "${el.className}"`);
}

test("/lop-cua-toi/[id]/bai-tap: tên bài dài xuống hai dòng; trạng thái + nút xem xếp dưới tên bài trên mobile", async () => {
  const restore = stub();
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <AssignmentsPage params={Promise.resolve({ cohortId: "12" })} />
        </Suspense>,
        "/lop-cua-toi/12/bai-tap",
      );
    });
    const main = await waitFor(() => screen.getByTestId("bai-tap-main"));
    const title = [...main.querySelectorAll("p")].find((p) => p.textContent === LONG_ASSIGNMENT);
    assert.ok(title, "không thấy tên bài trong danh sách chính");
    assertWrapsTwoLines(title, "tên bài");
    const row = title.closest("a");
    assert.ok(row);
    assert.match(row.className, /(^|\s)flex-col(\s|$)/, `hàng bài tập phải xếp dọc trên mobile: "${row.className}"`);
    assert.match(row.className, /\bsm:flex-row\b/, `hàng bài tập phải về ngang từ sm: "${row.className}"`);
    const status = row.querySelector("[data-testid='assignment-row-status']");
    assert.ok(status instanceof HTMLElement, "thiếu khối trạng thái");
    assert.match(status.textContent ?? "", /Đang chờ chấm/);
    assert.match(status.textContent ?? "", /Xem bài nộp/);
    assert.match(status.className, /(^|\s)flex-row(\s|$)|(^|\s)items-center(\s|$)/);
    assert.doesNotMatch(status.className, /(^|\s)shrink-0(\s|$)/, `trạng thái không được giữ cột cố định trên mobile: "${status.className}"`);
  } finally {
    restore();
    cleanup();
  }
});

test("/lop-cua-toi: tên lớp dài xuống hai dòng, không cắt một dòng", async () => {
  const restore = stub();
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <MyCohortsPage />
        </Suspense>,
        "/lop-cua-toi",
      );
    });
    const title = await waitFor(() => screen.getByText(LONG_COHORT, { selector: "p" }));
    assertWrapsTwoLines(title, "tên lớp");
  } finally {
    restore();
    cleanup();
  }
});
