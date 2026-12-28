/**
 * Bố cục của `CohortHomePage` (`SPEC-giao-dien-phase1 §5.1`).
 *
 * Có Bé Thông (`me.duoc_hoi_be_thong !== false`): thẻ buổi học, "Việc cần làm" và "Lịch học của lớp" xếp chồng ở
 * cột trái, Bé Thông cột phải cao bằng cả cột trái. Không có Bé Thông: hàng 1 = thẻ buổi học ‖ lịch, hàng 2 =
 * "Việc cần làm" trải ngang, không cột trống và không chữ giải thích. Thứ tự DOM (mobile) luôn là thẻ buổi học,
 * Bé Thông (nếu có), việc cần làm, lịch. Hai bản lịch ("Sắp tới" cho mobile, "Lịch học của lớp" cho desktop) cùng
 * nằm trong DOM, ẩn/hiện bằng CSS.
 *
 * Spec nằm cạnh `[cohortId]/`, không bên trong — lý do ở `home-assignments-degraded.spec.tsx`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import CohortHomePage from "./[cohortId]/page.js";

const ENROLLMENT = {
  id: 9,
  status: "active",
  enrolled_at: "2026-09-01T00:00:00.000Z",
  activated_at: null,
  cohort: {
    id: 12,
    code: "K01",
    title: "Cơ bản — Lớp 2",
    status: "upcoming",
    delivery_mode: "live",
    start_date: "2026-09-14",
    timezone: "Asia/Ho_Chi_Minh",
    course: { id: 1, slug: "s", title: "t", thumbnailUrl: "https://r2.test/get/bia.png" },
  },
  progress: { lessons_total: 9, lessons_completed: 4, assignments_total: 9, assignments_passed: 3 },
};

function buoi(id: number, title: string) {
  const start = new Date(Date.now() + id * 24 * 60 * 60 * 1000);
  return {
    id,
    session_date: start.toISOString(),
    duration_minutes: 60,
    end_time: new Date(start.getTime() + 60 * 60 * 1000).toISOString(),
    status: "scheduled",
    is_released: false,
    lesson_progress: { status: "not_started", missing: [] },
    lesson: { id, order_index: id, title },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    recording_set_at: null,
    location: null,
  };
}

function stubHome(duocHoiBeThong: boolean | undefined) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/assistant/sessions")) return json({ success: true, data: { sessions: [] } });
    if (url.startsWith("/v1/me/assignments")) return json({ success: true, next_cursor: null, data: [] });
    if (url.startsWith("/v1/me/cohorts/")) return json({ success: true, next_cursor: null, data: [buoi(1, "Buổi 1"), buoi(2, "Buổi 2"), buoi(3, "Buổi 3")] });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: [ENROLLMENT] });
    if (url.startsWith("/v1/me")) {
      return json({
        success: true,
        data: { id: 1, email: "a@b.c", ho_ten: "Khang Panda", avatar_url: null, sdt: null, danh_xung: "anh", roles: ["student"], ...(duocHoiBeThong === undefined ? {} : { duoc_hoi_be_thong: duocHoiBeThong }) },
      });
    }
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
  return waitFor(() => screen.getByTestId("cohort-home-grid"));
}

const cellsOf = (grid: HTMLElement) => Array.from(grid.children) as HTMLElement[];

test("có Bé Thông: lưới co-be-thong; Bé Thông cột phải cao bằng cột trái; thứ tự DOM thẻ, Bé Thông, việc cần làm, lịch", async () => {
  const restore = stubHome(true);
  try {
    const grid = await renderHome();
    assert.equal(grid.getAttribute("data-layout"), "co-be-thong");
    assert.match(grid.className, /lg:items-start/);
    assert.ok(document.querySelector('aside[aria-label="Trợ lý Bé Thông"]') !== null);

    const cells = cellsOf(grid);
    const cellOf = (node: Element) => cells.findIndex((cell) => cell.contains(node));
    const assistant = cells.findIndex((cell) => cell.querySelector('aside[aria-label="Trợ lý Bé Thông"]') !== null);
    const todo = cellOf(screen.getByRole("heading", { name: "Việc cần làm" }));
    const lich = cellOf(screen.getByRole("heading", { name: "Lịch học của lớp" }));
    assert.deepEqual([cellOf(screen.getByText("Buổi học tiếp theo")), assistant, todo, lich], [0, 1, 2, 3]);
    assert.match(cells[0]!.className, /lg:col-start-1/);
    assert.match(cells[assistant]!.className, /lg:col-start-2/);
    assert.match(cells[assistant]!.className, /lg:row-span-3/);
    assert.match(cells[assistant]!.className, /lg:self-stretch/, "Bé Thông cao bằng cả cột trái");
    assert.match((cells[assistant]!.firstElementChild as HTMLElement).className, /lg:absolute lg:inset-0/, "khung chat không đẩy các hàng cao lên");
    assert.match(cells[todo]!.className, /lg:col-start-1/);
    assert.match(cells[lich]!.className, /lg:col-start-1/);
  } finally {
    cleanup();
    restore();
  }
});

test("API cũ không gửi cờ duoc_hoi_be_thong ⇒ vẫn là bố cục có Bé Thông", async () => {
  const restore = stubHome(undefined);
  try {
    const grid = await renderHome();
    assert.equal(grid.getAttribute("data-layout"), "co-be-thong");
    assert.ok(document.querySelector('aside[aria-label="Trợ lý Bé Thông"]') !== null);
  } finally {
    cleanup();
    restore();
  }
});

test("không được hỏi Bé Thông: không có aside Bé Thông; hàng 1 thẻ buổi học ‖ lịch bằng nhau, hàng 2 việc cần làm trải hai cột", async () => {
  const restore = stubHome(false);
  try {
    const grid = await renderHome();
    assert.equal(grid.getAttribute("data-layout"), "khong-be-thong");
    assert.ok(document.querySelector('aside[aria-label="Trợ lý Bé Thông"]') === null);
    assert.ok(screen.queryAllByText("Bé Thông").length === 0, "không còn thẻ/tiêu đề Bé Thông, kể cả bản mobile");
    assert.match(grid.className, /lg:items-stretch/);

    const cells = cellsOf(grid);
    assert.equal(cells.length, 3, "không có ô trống dành cho cột Bé Thông");
    const [jit, todo, lich] = cells as [HTMLElement, HTMLElement, HTMLElement];
    assert.ok(within(jit).getByText("Buổi học tiếp theo"));
    assert.ok(within(todo).getByRole("heading", { name: "Việc cần làm" }));
    assert.ok(within(lich).getByRole("heading", { name: "Lịch học của lớp" }));
    assert.match(jit.className, /lg:col-start-1/);
    assert.match(jit.className, /lg:row-start-1/);
    assert.match(lich.className, /lg:col-start-2/);
    assert.match(lich.className, /lg:row-start-1/);
    assert.match(todo.className, /lg:col-span-2/);
    assert.match(todo.className, /lg:row-start-2/);
    assert.match(jit.className, /lg:\*:h-full/, "thẻ buổi học kéo cao bằng thẻ lịch");
    assert.match(lich.className, /lg:\*:h-full/);
    assert.ok(/Bé Thông/.test(document.body.textContent ?? "") === false, "không chữ giải thích vì sao không có Bé Thông");
  } finally {
    cleanup();
    restore();
  }
});

test("thẻ đầu trang: h1 là tên lớp, có 'Chào anh Panda', eyebrow, 'Đã học X/Y buổi', chip trạng thái; không còn ảnh bìa", async () => {
  const restore = stubHome(true);
  try {
    await renderHome();
    const h1 = screen.getByRole("heading", { level: 1 });
    assert.equal(h1.textContent, "Cơ bản — Lớp 2");
    const the = h1.closest("[data-variant]") as HTMLElement;
    assert.equal(the.getAttribute("data-variant"), "thuong");
    assert.ok(within(the).getByText("Chào anh Panda"));
    assert.ok(within(the).getByText("Lớp của tôi"));
    assert.ok(within(the).getByText("Đã học 4/9 buổi"));
    assert.ok(within(the).getByText("Sắp khai giảng"), "chip từ myCohortBadge");
    assert.ok(screen.queryByTestId("course-cover") === null);
    assert.ok(document.querySelector('img[src="https://r2.test/get/bia.png"]') === null);
  } finally {
    cleanup();
    restore();
  }
});

test("lịch desktop: mở đầu bằng buổi của thẻ JIT với chip 'Buổi tiếp theo'; lịch mobile không có buổi đó", async () => {
  const restore = stubHome(true);
  try {
    await renderHome();
    const desktop = screen.getByRole("heading", { name: "Lịch học của lớp" }).closest("section") as HTMLElement;
    const mobile = screen.getByRole("heading", { name: "Sắp tới" }).closest("section") as HTMLElement;
    const hang = (box: HTMLElement) => within(box).getAllByRole("listitem").map((li) => li.querySelector("p")?.textContent);
    assert.deepEqual(hang(desktop), ["Buổi 1", "Buổi 2", "Buổi 3"]);
    assert.deepEqual(hang(mobile), ["Buổi 2", "Buổi 3"]);
    const dongDau = within(desktop).getAllByRole("listitem")[0]!;
    assert.ok(within(dongDau).getByText("Buổi tiếp theo"));
    assert.ok(within(desktop).getAllByText("Buổi tiếp theo").length === 1, "chỉ buổi trong thẻ JIT mang chip này");
    assert.ok(within(mobile).queryAllByText("Buổi tiếp theo").length === 0);
    assert.ok(within(desktop).getByText(/^Tất cả giờ theo /), "câu múi giờ ở chân thẻ lịch");
    assert.ok(within(desktop).getByRole("link", { name: "Xem lịch học" }));
    assert.ok(within(mobile).getByRole("link", { name: "Xem lịch học" }));
    assert.match(mobile.parentElement?.className ?? "", /lg:hidden/);
    assert.match(desktop.parentElement?.className ?? "", /hidden lg:block/);
  } finally {
    cleanup();
    restore();
  }
});

test("thẻ JIT không nhắc múi giờ khi thẻ lịch cùng màn đã có câu 'Tất cả giờ theo …'", async () => {
  const restore = stubHome(true);
  try {
    await renderHome();
    const jit = screen.getByText("Buổi học tiếp theo").closest("[data-variant]") as HTMLElement;
    assert.equal(jit.getAttribute("data-variant"), "noi-bat");
    assert.ok(within(jit).queryAllByText(/Giờ Việt Nam/).length === 0);
  } finally {
    cleanup();
    restore();
  }
});
