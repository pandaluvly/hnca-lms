/**
 * Trạng thái ghi danh trên `/lop-cua-toi` và trong các trang lớp (DC-lop-cua-toi-trang-thai-ghi-danh §4, dòng 2–6, 8–10).
 *
 * Fixture là trạng thái DB khả thi: `status` thuộc CHECK của `db/migrations/003`, `active` có `activated_at`.
 * Đếm phần tử bằng `queryAll…().length`, không so phần tử DOM với `null`.
 * Đặt ngoài `[cohortId]/`: `node:test` hiểu `[...]` trong đường dẫn spec là glob.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense, type ReactElement } from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import { EMAIL_LIEN_HE, SDT_LIEN_HE, SDT_LIEN_HE_HIEN_THI } from "../../../lib/lien-he.js";
import MyCohortsPage from "./page.js";
import CohortHomePage from "./[cohortId]/page.js";
import SchedulePage from "./[cohortId]/lich-hoc/page.js";
import AssignmentsPage from "./[cohortId]/bai-tap/page.js";
import AssignmentSubmitPage from "./[cohortId]/bai-tap/[assignmentId]/page.js";
import SessionDetailPage from "./[cohortId]/buoi/[sessionId]/page.js";

const ME = { id: 1, email: "hocvien@example.test", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"] };

function enrollment(id: number, title: string, enrollmentStatus: string, cohortStatus = "in_progress", deliveryMode = "live") {
  const chuaKichHoat = enrollmentStatus === "pending" || enrollmentStatus === "deferred";
  return {
    id: 100 + id,
    status: enrollmentStatus,
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: chuaKichHoat ? null : "2026-09-01T00:00:00.000Z",
    cohort: {
      id,
      code: `K${id}`,
      title,
      status: cohortStatus,
      delivery_mode: deliveryMode,
      start_date: "2026-09-01",
      timezone: "Asia/Ho_Chi_Minh",
      course: { id: 1, slug: "s", title: "t" },
    },
    progress: { lessons_total: 3, lessons_completed: 1, assignments_total: 0, assignments_passed: 0 },
  };
}

function session(id: number, order: number) {
  return {
    id,
    session_date: "2026-09-01T00:00:00.000Z",
    duration_minutes: 60,
    end_time: "2026-09-01T01:00:00.000Z",
    status: "scheduled",
    is_released: true,
    lesson_progress: { status: "not_started", missing: ["video"] },
    lesson: { id, order_index: order, title: `Bài ${order}` },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    recording_set_at: null,
    location: null,
  };
}

/** `calls` ghi MỌI đường dẫn đã gọi, để đếm lời gọi API lớp. */
function stub(enrollments: readonly unknown[]) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: enrollments });
    if (url === "/v1/me") return json({ success: true, data: ME });
    if (url.startsWith("/v1/me/cohorts/") && url.endsWith("/sessions")) return json({ success: true, next_cursor: null, data: [session(101, 1), session(102, 2)] });
    if (url.startsWith("/v1/me/cohorts/") || url.startsWith("/v1/me/cohort-sessions/") || url.startsWith("/v1/me/assignments")) {
      return json({ success: false, error: { code: "NOT_FOUND", message: "Không tìm thấy.", details: null, correlation_id: "c" } }, 404);
    }
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  return { calls, restore: () => void (globalThis.fetch = original) };
}

/** Lời gọi tới API lớp (R-03, R-05, học bù, chi tiết buổi) — không tính danh sách ghi danh và shell. */
function apiLop(calls: readonly string[]): string[] {
  return calls.filter((url) => /\/v1\/me\/(cohorts|cohort-sessions|assignments)/.test(url));
}

async function renderList(enrollments: readonly unknown[]) {
  const s = stub(enrollments);
  await act(async () => {
    renderInShell(<MyCohortsPage />, "/lop-cua-toi");
  });
  await waitFor(() => assert.ok(screen.queryAllByText(/^Chào /).length > 0));
  return s;
}

/** Mọi link trỏ vào lớp `id` hoặc trang con của nó. */
function linksVaoLop(id: number): string[] {
  return screen
    .queryAllByRole("link")
    .map((a) => a.getAttribute("href") ?? "")
    .filter((href) => href === `/lop-cua-toi/${id}` || href.startsWith(`/lop-cua-toi/${id}/`));
}

function enterButtons(): HTMLElement[] {
  return screen.queryAllByRole("link", { name: /Vào lớp|Tiếp tục học/ });
}

test("TTGD-2: ghi danh withdrawn ⇒ không link nào vào lớp, nằm trong nhóm 'Lớp đã rời (1)' đóng sẵn", async () => {
  const s = await renderList([enrollment(12, "Lớp đang học", "active"), enrollment(13, "Lớp đã rút", "withdrawn")]);
  try {
    assert.deepEqual(linksVaoLop(13), []);
    assert.equal(screen.queryAllByText("Lớp đã rút").length, 0, "nhóm đóng sẵn ⇒ chưa hiện dòng nào");
    const toggle = screen.getByRole("button", { name: "Lớp đã rời (1)" });
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    fireEvent.click(toggle);
    assert.equal(screen.queryAllByText("Lớp đã rút").length, 1);
    assert.equal(screen.queryAllByText("Đã rút").length, 1);
    assert.deepEqual(linksVaoLop(13), []);
    assert.equal(apiLop(s.calls).filter((url) => url.includes("/cohorts/13/")).length, 0, "không gọi API lớp cho ghi danh đã rời");
  } finally {
    s.restore();
    cleanup();
  }
});

test("TTGD-3: ghi danh deferred ⇒ nhãn 'Bảo lưu', dòng giải thích, không nút vào lớp, không link", async () => {
  const s = await renderList([enrollment(12, "Lớp bảo lưu", "deferred", "in_progress")]);
  try {
    assert.equal(screen.queryAllByText("Bảo lưu").length, 1);
    assert.equal(screen.queryAllByText("Đang học").length, 0, "nhãn ghi danh thay nhãn lớp");
    assert.equal(
      screen.queryAllByText("Đang bảo lưu. Muốn học tiếp, nhắn Bé Thông trên Zalo hoặc liên hệ trung tâm.").length,
      1,
    );
    assert.equal(enterButtons().length, 0);
    assert.deepEqual(linksVaoLop(12), []);
  } finally {
    s.restore();
    cleanup();
  }
});

test("TTGD-3: ghi danh pending ⇒ nhãn 'Chờ xác nhận', dòng giải thích, nằm cuối danh sách đang học", async () => {
  const s = await renderList([enrollment(12, "Lớp chờ", "pending", "in_progress"), enrollment(13, "Lớp học", "active", "upcoming")]);
  try {
    assert.equal(screen.queryAllByText("Chờ xác nhận").length, 1);
    assert.equal(screen.queryAllByText("Lớp sẽ mở khi trung tâm xác nhận ghi danh.").length, 1);
    const titles = screen.queryAllByText(/^Lớp (chờ|học)$/).map((el) => el.textContent);
    assert.deepEqual(titles, ["Lớp học", "Lớp chờ"]);
    assert.deepEqual(linksVaoLop(12), []);
    assert.equal(enterButtons().length, 1, "chỉ lớp active có nút vào lớp");
  } finally {
    s.restore();
    cleanup();
  }
});

test("TTGD-4: ghi danh suspended ⇒ nhãn 'Tạm dừng' cạnh nhãn lớp và VẪN có nút vào lớp", async () => {
  const s = await renderList([enrollment(12, "Lớp tạm dừng", "suspended", "in_progress")]);
  try {
    assert.equal(screen.queryAllByText("Tạm dừng").length, 1);
    assert.equal(screen.queryAllByText("Đang học").length, 1);
    assert.deepEqual(linksVaoLop(12), ["/lop-cua-toi/12"]);
    assert.equal(screen.getAllByRole("link", { name: /Vào lớp/ }).length, 1);
  } finally {
    s.restore();
    cleanup();
  }
});

test("TTGD-5: chỉ có ghi danh refunded ⇒ 'Chưa có lớp đang học', nhóm 'Lớp đã rời' mở sẵn, KHÔNG chữ A0", async () => {
  const s = await renderList([enrollment(12, "Lớp đã hoàn tiền", "refunded", "completed")]);
  try {
    assert.equal(screen.queryAllByText("Chưa có lớp đang học").length, 1);
    assert.equal(screen.queryAllByText("Các lớp trước đây nằm ở mục Lớp đã rời bên dưới.").length, 1);
    assert.equal(screen.queryAllByText("Chưa thấy lớp nào").length, 0);
    assert.equal(screen.queryAllByText(/đăng nhập bằng email khác/).length, 0);
    assert.equal(screen.queryAllByRole("heading", { name: "Lớp đã rời (1)" }).length, 1);
    assert.equal(screen.queryAllByText("Lớp đã hoàn tiền").length, 1, "nhóm mở sẵn");
    assert.equal(screen.queryAllByText("Đã hoàn tiền").length, 1);
    assert.deepEqual(screen.queryAllByRole("button", { name: /Lớp đã rời/ }).length, 0, "mở sẵn ⇒ không có nút gập");
    const khoaHoc = screen.getByRole("link", { name: "Xem các khoá học đang mở" });
    assert.equal(khoaHoc.getAttribute("href"), "/khoa-hoc");
    assert.deepEqual(linksVaoLop(12), []);
  } finally {
    s.restore();
    cleanup();
  }
});

test("TTGD-6: 1 active (tự học) + 1 transferred ⇒ trạng thái B, thẻ active giữ 'Tiếp tục học'; transferred nằm nhóm đóng", async () => {
  const s = await renderList([enrollment(12, "Tự học A", "active", "in_progress", "self_paced"), enrollment(13, "Lớp chuyển đi", "transferred")]);
  try {
    await waitFor(() => assert.equal(screen.queryAllByRole("link", { name: /Tiếp tục học/ }).length, 1));
    assert.equal(screen.getByRole("link", { name: /Tiếp tục học/ }).getAttribute("href"), "/lop-cua-toi/12/buoi/101");
    assert.equal(screen.queryAllByText("Chưa có lớp đang học").length, 0);
    assert.equal(screen.queryAllByText(/đã học xong/).length, 0, "không phải A1");
    assert.equal(screen.queryAllByText("Lớp chuyển đi").length, 0);
    fireEvent.click(screen.getByRole("button", { name: "Lớp đã rời (1)" }));
    assert.equal(screen.queryAllByText("Đã chuyển lớp").length, 1);
    assert.deepEqual(linksVaoLop(13), []);
  } finally {
    s.restore();
    cleanup();
  }
});

test("TTGD-6: nhóm 'Lớp đã rời' đứng SAU 'Xem lớp đã học'", async () => {
  const s = await renderList([enrollment(12, "Lớp học", "active"), enrollment(13, "Lớp xong", "completed", "completed"), enrollment(14, "Lớp rút", "withdrawn")]);
  try {
    const hoc = screen.getByRole("button", { name: /Xem lớp đã học \(1\)/ });
    const roi = screen.getByRole("button", { name: "Lớp đã rời (1)" });
    assert.ok((hoc.compareDocumentPosition(roi) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
  } finally {
    s.restore();
    cleanup();
  }
});

test("TTGD-9: trạng thái lạ 'xyz' ⇒ không nút vào lớp, nhãn hiện nguyên chữ 'xyz'", async () => {
  const s = await renderList([enrollment(12, "Lớp lạ", "xyz")]);
  try {
    assert.equal(screen.queryAllByText("xyz").length, 1);
    assert.equal(enterButtons().length, 0);
    assert.deepEqual(linksVaoLop(12), []);
    assert.equal(apiLop(s.calls).length, 0);
  } finally {
    s.restore();
    cleanup();
  }
});

for (const [status, giaiThich] of [
  ["pending", "Lớp sẽ mở khi trung tâm xác nhận ghi danh."],
  ["deferred", "Đang bảo lưu. Muốn học tiếp, nhắn Bé Thông trên Zalo hoặc liên hệ trung tâm."],
] as const) {
  test(`TTGD-10: thẻ ${status} có link tel: và mailto: lấy từ lib/lien-he`, async () => {
    const s = await renderList([enrollment(12, "Lớp chờ", status)]);
    try {
      const card = screen.getByText(giaiThich).closest("li");
      assert.ok(card !== null);
      const tel = screen.getByRole("link", { name: SDT_LIEN_HE_HIEN_THI ?? "thiếu số" });
      assert.equal(tel.getAttribute("href"), `tel:${SDT_LIEN_HE}`);
      assert.ok(card.contains(tel));
      const mail = screen.getByRole("link", { name: EMAIL_LIEN_HE });
      assert.equal(mail.getAttribute("href"), `mailto:${EMAIL_LIEN_HE}`);
      assert.ok(card.contains(mail));
      assert.equal(tel.parentElement, mail.parentElement, "hai link nằm chung một khối liên hệ");
      for (const link of [tel, mail]) assert.match(link.className, /(^|\s)min-h-11(\s|$)/);
    } finally {
      s.restore();
      cleanup();
    }
  });
}

const TRANG_TRONG_LOP: ReadonlyArray<readonly [string, string, ReactElement, string]> = [
  ["Home lớp", "/lop-cua-toi/12", <CohortHomePage key="h" params={Promise.resolve({ cohortId: "12" })} />, ""],
  ["Lịch học", "/lop-cua-toi/12/lich-hoc", <SchedulePage key="l" params={Promise.resolve({ cohortId: "12" })} />, ""],
  ["Bài tập", "/lop-cua-toi/12/bai-tap", <AssignmentsPage key="b" params={Promise.resolve({ cohortId: "12" })} />, ""],
  ["Nộp bài", "/lop-cua-toi/12/bai-tap/5", <AssignmentSubmitPage key="n" params={Promise.resolve({ cohortId: "12", assignmentId: "5" })} />, ""],
  ["Chi tiết buổi", "/lop-cua-toi/12/buoi/9", <SessionDetailPage key="s" params={Promise.resolve({ cohortId: "12", sessionId: "9" })} />, ""],
];

for (const [ten, pathname, ui] of TRANG_TRONG_LOP) {
  test(`TTGD-8 (${ten}): ghi danh withdrawn ⇒ EmptyState D6, KHÔNG gọi API lớp, không lỗi chung`, async () => {
    const s = stub([enrollment(12, "Lớp đã rút", "withdrawn")]);
    try {
      await act(async () => {
        renderInShell(<Suspense fallback={null}>{ui}</Suspense>, pathname);
      });
      await waitFor(() => assert.equal(screen.queryAllByText("Ghi danh lớp này: Đã rút.").length, 1));
      assert.equal(screen.queryAllByText("Lớp đã rút").length, 1);
      const veLop = screen.getByRole("link", { name: "Về Lớp của tôi" });
      assert.equal(veLop.getAttribute("href"), "/lop-cua-toi");
      assert.match(veLop.className, /(^|\s)bg-primary(\s|$)/, "phải là nút (ButtonLink), không phải link chữ");
      assert.match(veLop.className, /(^|\s)no-underline(\s|$)/);
      assert.equal(screen.queryAllByText(/Không tìm thấy/).length, 0);
      assert.equal(screen.queryAllByRole("button", { name: "Thử lại" }).length, 0);
      assert.deepEqual(apiLop(s.calls), []);
    } finally {
      s.restore();
      cleanup();
    }
  });
}

test("TTGD-8: ghi danh deferred/xyz trong lớp ⇒ cùng EmptyState với nhãn tương ứng, không gọi API lớp", async () => {
  for (const [status, nhan] of [["deferred", "Bảo lưu"], ["xyz", "xyz"]] as const) {
    const s = stub([enrollment(12, "Lớp X", status)]);
    try {
      await act(async () => {
        renderInShell(<CohortHomePage params={Promise.resolve({ cohortId: "12" })} />, "/lop-cua-toi/12");
      });
      await waitFor(() => assert.equal(screen.queryAllByText(`Ghi danh lớp này: ${nhan}.`).length, 1));
      assert.deepEqual(apiLop(s.calls), []);
    } finally {
      s.restore();
      cleanup();
    }
  }
});

test("TTGD-8: ghi danh suspended trong lớp ⇒ vẫn vào lớp, có gọi API lớp", async () => {
  const s = stub([enrollment(12, "Lớp tạm dừng", "suspended")]);
  try {
    await act(async () => {
      renderInShell(<CohortHomePage params={Promise.resolve({ cohortId: "12" })} />, "/lop-cua-toi/12");
    });
    await waitFor(() => assert.ok(apiLop(s.calls).some((url) => url.includes("/cohorts/12/sessions"))));
    assert.equal(screen.queryAllByText(/^Ghi danh lớp này:/).length, 0);
  } finally {
    s.restore();
    cleanup();
  }
});

test("A2: ghi danh active + lớp enrollment_open ⇒ 'Sắp khai giảng', không còn 'Đang mở đăng ký'", async () => {
  const s = await renderList([enrollment(12, "Lớp sắp học", "active", "enrollment_open")]);
  try {
    assert.equal(screen.queryAllByText("Sắp khai giảng").length, 1);
    assert.equal(screen.queryAllByText("Đang mở đăng ký").length, 0);
  } finally {
    s.restore();
  }
});

test("A2: ghi danh active + lớp in_progress ⇒ giữ 'Đang học'", async () => {
  const s = await renderList([enrollment(12, "Lớp đang học", "active", "in_progress")]);
  try {
    assert.equal(screen.queryAllByText("Đang học").length, 1);
  } finally {
    s.restore();
  }
});
