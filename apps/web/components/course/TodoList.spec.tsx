/** `TodoList` (Plan B Task 4, DR D8) — chỉ vẽ đúng những gì `resolveTodoItems` đưa vào, không tự sắp lại. */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen, within } from "@testing-library/react";
import { TodoList } from "./TodoList.js";
import type { TodoItem } from "@/lib/todo";

const TZ = "Asia/Ho_Chi_Minh";

function item(over: Partial<TodoItem> = {}): TodoItem {
  return {
    kind: "overdue",
    key: "overdue:1",
    sessionId: 9,
    title: "BTVN Buổi 1",
    deadline: "2026-09-08T16:59:59.000Z",
    sessionDate: null,
    ...over,
  };
}

test("rỗng -> hiện câu, không phải khoảng trắng im lặng", () => {
  render(<TodoList items={[]} timeZone={TZ} cohortId={12} />);
  assert.match(screen.getByText(/Không có việc gì cần làm/).textContent ?? "", /./);
  cleanup();
});

test("mỗi dòng bấm được vào đúng /lop-cua-toi/{cohortId}/buoi/{sessionId}", () => {
  render(<TodoList items={[item()]} timeZone={TZ} cohortId={12} />);
  const link = screen.getByRole("link", { name: /BTVN Buổi 1/ });
  assert.equal(link.getAttribute("href"), "/lop-cua-toi/12/buoi/9");
  cleanup();
});

test("BB-2: nhãn hạng là CHỮ đọc được, không chỉ màu", () => {
  render(<TodoList items={[item({ kind: "needs-revision" })]} timeZone={TZ} cohortId={12} />);
  assert.ok(screen.getByText("Cần nộp lại"));
  cleanup();
});

test("hạng 'next-session' hiện giờ theo sessionDate, KHÔNG theo deadline (deadline null ở hạng này)", () => {
  render(
    <TodoList
      items={[
        item({
          kind: "next-session",
          key: "next-session:9",
          title: "Buổi 5",
          deadline: null,
          sessionDate: "2026-09-14T13:00:00.000Z",
        }),
      ]}
      timeZone={TZ}
      cohortId={12}
    />,
  );
  assert.ok(screen.getByText(/20:00/), "13:00 UTC = 20:00 giờ VN");
  cleanup();
});

// ── D13 (Plan C task 6) — hạng "recording-new" ─────────────────────────────

test("hạng 'recording-new': nhãn 'Ghi hình mới', giờ đọc theo sessionDate (tái dùng field mang recording_set_at)", () => {
  render(
    <TodoList
      items={[
        item({
          kind: "recording-new",
          key: "recording-new:9",
          title: "Buổi 5",
          deadline: null,
          sessionDate: "2026-09-14T13:00:00.000Z",
        }),
      ]}
      timeZone={TZ}
      cohortId={12}
    />,
  );
  assert.ok(screen.getByText("Ghi hình mới"));
  assert.ok(screen.getByText(/20:00/), "13:00 UTC = 20:00 giờ VN — cùng field sessionDate với next-session");
  cleanup();
});

test("rỗng dùng EmptyState: tiêu đề là câu hiện có, mô tả nói bài tập sẽ hiện khi buổi học được mở", () => {
  const { container } = render(<TodoList items={[]} timeZone={TZ} cohortId={12} />);
  const tieuDe = screen.getByText("Không có việc gì cần làm ngay lúc này.");
  const khoi = tieuDe.parentElement as HTMLElement;
  assert.ok(khoi.className.includes("bg-background"), "khối EmptyState căn trái nền --color-surface-page");
  assert.ok(within(khoi).getByText("Bài tập sẽ hiện ở đây khi buổi học được mở."));
  assert.ok(container.contains(khoi));
  cleanup();
});

test("emptyText truyền vào thành tiêu đề EmptyState, không kèm mô tả mặc định", () => {
  render(<TodoList items={[]} timeZone={TZ} cohortId={12} emptyText="Ngoài việc ở trên, chưa có việc nào khác." />);
  assert.ok(screen.getByText("Ngoài việc ở trên, chưa có việc nào khác."));
  assert.ok(screen.queryByText("Bài tập sẽ hiện ở đây khi buổi học được mở.") === null);
  cleanup();
});
