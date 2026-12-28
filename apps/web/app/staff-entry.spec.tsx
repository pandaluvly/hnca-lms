/**
 * ĐƯỜNG VÀO MÀN STAFF (`SPEC-web-ui-staff §4.1`) — S-14…S-16 và **S-26**.
 *
 * Vì sao phải là test ở TẦNG MÀN, không phải tầng hàm: `lib/roles.spec.ts` đã
 * khoá LUẬT, `components/shell/AppShell.spec.tsx` đã khoá việc khung ĐỌC luật
 * đó (kế thừa từ `AppHeader` cũ — D9 gộp vào `AppShell`, xem `lib/nav.ts`). Cả
 * hai vẫn xanh nguyên nếu một chỗ gọi khung quên truyền `roles` — prop tuỳ
 * chọn có mặc định nên không lỗi biên dịch, không test nào đỏ, chỉ là một
 * liên kết biến mất.
 *
 * S-26 nhắm đúng hai chỗ nguy hiểm nhất: khung trong nhánh **RỖNG** ("Không
 * tìm thấy lớp này") của hai màn học viên. Một tài khoản staff **có** thêm
 * vai `student` mở lớp mình không có tên sẽ rơi thẳng vào đó — sót prop nghĩa
 * là họ đứng ở màn cụt, không còn đường ra.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, screen, waitFor, within } from "@testing-library/react";
import { renderInShell, renderWithRouter } from "../test/kit.js";
import RootRedirect from "./page.js";
import MyCohortsPage from "./(shell)/lop-cua-toi/page.js";
import CohortHomePage from "./(shell)/lop-cua-toi/[cohortId]/page.js";
import SchedulePage from "./(shell)/lop-cua-toi/[cohortId]/lich-hoc/page.js";

/** Trả 200 cho `/v1/me`, và mã tuỳ chọn cho `/v1/me/enrollments`. */
function stubMe(roles: readonly string[], enrollmentsStatus = 403, enrollments: unknown[] = []) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

    if (url.startsWith("/v1/me/enrollments")) {
      if (enrollmentsStatus !== 200) {
        return json({ success: false, error: { code: "FORBIDDEN", message: "…", details: null, correlation_id: "c" } }, enrollmentsStatus);
      }
      return json({ success: true, next_cursor: null, data: enrollments });
    }
    // PHẢI đứng TRƯỚC nhánh `/v1/me`: `/v1/me/cohorts/12/sessions` và
    // `/v1/me/assignments` cũng bắt đầu bằng `/v1/me`, nên đặt sau thì chúng
    // nhận về profile và màn rơi vào màn lỗi "trả shape lạ" — test đỏ vì lý do
    // sai hoàn toàn (`/v1/me/assignments` mới ở Plan B Task 4 — Home gọi thêm
    // route này để dựng "Việc cần làm tiếp theo", DR D8).
    if (url.startsWith("/v1/me/cohorts/") || url.startsWith("/v1/me/assignments")) {
      return json({ success: true, next_cursor: null, data: [] });
    }
    if (url.startsWith("/v1/me")) {
      return json({
        success: true,
        data: { id: 1, email: "a@b.c", ho_ten: "Panda", avatar_url: null, sdt: null, roles: [...roles] },
      });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

/**
 * Lối vào quản trị trong khung: mục "Quản trị" của sidebar dẫn tới `/quan-tri`. Topbar không có liên kết
 * "Quản trị" riêng khi nav đã có lối này; thiếu `roles` thì nav không có mục này nên vẫn đỏ.
 */
function loiVaoQuanTri(): HTMLElement {
  const sidebar = screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" });
  return within(sidebar).getByRole("link", { name: "Quản trị" });
}

// ── `/` rẽ theo vai (§4.1b) ───────────────────────────────────────────────

test("S-14: admin KHÔNG có vai student → `/` đưa thẳng tới /quan-tri, không dừng ở màn 403", async () => {
  const restore = stubMe(["super_admin"]);
  try {
    const calls = renderWithRouter(<RootRedirect />);
    await waitFor(() => assert.deepEqual(calls.replaced, ["/quan-tri"]));
    // Ngõ cụt hôm nay: rơi vào ForbiddenState. Phải KHÔNG còn.
    assert.equal(screen.queryAllByText(/không có quyền xem nội dung học viên/i).length, 0);
  } finally {
    restore();
  }
});

test("S-15: trainer KHÔNG có vai student → `/` đưa tới /giang-vien", async () => {
  const restore = stubMe(["trainer"]);
  try {
    const calls = renderWithRouter(<RootRedirect />);
    await waitFor(() => assert.deepEqual(calls.replaced, ["/giang-vien"]));
  } finally {
    restore();
  }
});

test("S-16 (chống hồi quy): chỉ có vai student → `/` giữ NGUYÊN hành vi cũ", async () => {
  // Đúng 1 lớp ⇒ vào thẳng home của lớp đó, y như trước lát A.
  const restore = stubMe(["student"], 200, [
    {
      id: 9, status: "active", enrolled_at: "2026-09-01T00:00:00.000Z", activated_at: null,
      cohort: {
        id: 12, code: "K01", title: "K01", status: "active", delivery_mode: "live", start_date: "2026-09-14",
        timezone: "Asia/Ho_Chi_Minh", course: { id: 1, slug: "s", title: "t" },
      },
      progress: { lessons_total: 9, lessons_completed: 0, assignments_total: 0, assignments_passed: 0 },
    },
  ]);
  try {
    const calls = renderWithRouter(<RootRedirect />);
    await waitFor(() => assert.deepEqual(calls.replaced, ["/lop-cua-toi/12"]));
  } finally {
    restore();
  }
});

test("403 mà KHÔNG vai staff nào → vẫn là màn 403 cũ, không rẽ đi đâu", async () => {
  const restore = stubMe(["ke_toan"]);
  try {
    const calls = renderWithRouter(<RootRedirect />);
    await waitFor(() => assert.ok(screen.getByText(/không có quyền xem nội dung học viên/i)));
    assert.deepEqual(calls.replaced, []);
  } finally {
    restore();
  }
});

// ── S-26: liên kết staff PHẢI còn ở hai nhánh RỖNG ───────────────────────

test("S-26a: staff+student mở lớp mình KHÔNG có tên (màn Home) → vẫn thấy liên kết staff", async () => {
  // `enrollments` rỗng ⇒ `enrollment === null` ⇒ đúng nhánh "Không tìm thấy lớp này".
  const restore = stubMe(["student", "academic_admin"], 200, []);
  try {
    // `use(params)` TREO cho tới khi promise giải quyết ⇒ cần (a) ranh giới
    // Suspense như Next dựng ở tầng route thật, và (b) `await act` — render
    // đồng bộ sẽ để cây kẹt ở fallback mãi mãi và test đỏ vì lý do sai.
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <CohortHomePage params={Promise.resolve({ cohortId: "12" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByText("Không tìm thấy lớp này")));
    // ĐÂY là dòng bắt: bỏ `roles={me.roles}` ở chỗ gọi trong nhánh rỗng thì đỏ.
    assert.equal(loiVaoQuanTri().getAttribute("href"), "/quan-tri");
  } finally {
    restore();
  }
});

test("S-26b: staff+student mở lớp mình KHÔNG có tên (màn Lịch học) → vẫn thấy liên kết staff", async () => {
  const restore = stubMe(["student", "trainer"], 200, []);
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <SchedulePage params={Promise.resolve({ cohortId: "12" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByText("Không tìm thấy lớp này")));
    assert.equal(screen.getByRole("link", { name: "Lớp tôi dạy" }).getAttribute("href"), "/giang-vien");
  } finally {
    restore();
  }
});

/**
 * Nhánh BÌNH THƯỜNG (không rỗng) — lỗ còn lại mà review độc lập A2 chỉ ra:
 * S-26 chỉ canh 2 chỗ gọi trong nhánh rỗng, nên 3 chỗ còn lại vẫn có thể bị gỡ
 * `roles` mà không test nào đỏ.
 *
 * Nay canh **đủ cả 5** chỗ gọi khung (`AppShell` từ D9, trước đó là
 * `AppHeader`): 2 nhánh rỗng ở trên, và 3 nhánh bình thường dưới đây (màn
 * danh sách + hai màn `[cohortId]`). Bảng mutation §7.1 đòi "bỏ prop ở MỘT
 * chỗ ⇒ phải đỏ" — chừng nào còn một chỗ không ai nhìn thì câu đó chưa đúng
 * với chỗ đó.
 */
test("nhánh BÌNH THƯỜNG của màn danh sách cũng phải truyền `roles`", async () => {
  const restore = stubMe(["student", "academic_admin"], 200, [
    {
      id: 9, status: "active", enrolled_at: "2026-09-01T00:00:00.000Z", activated_at: null,
      cohort: {
        id: 12, code: "K01", title: "K01", status: "active", delivery_mode: "live", start_date: "2026-09-14",
        timezone: "Asia/Ho_Chi_Minh", course: { id: 1, slug: "s", title: "t" },
      },
      progress: { lessons_total: 9, lessons_completed: 0, assignments_total: 0, assignments_passed: 0 },
    },
  ]);
  try {
    renderInShell(<MyCohortsPage />);
    await waitFor(() => assert.ok(screen.getByText("Lớp của tôi")));
    assert.equal(loiVaoQuanTri().getAttribute("href"), "/quan-tri");
  } finally {
    restore();
  }
});

/** Một enrollment HỢP LỆ ở lớp 12 — đủ để hai màn `[cohortId]` vào nhánh bình thường. */
function ghiDanhLop12() {
  return {
    id: 9, status: "active", enrolled_at: "2026-09-01T00:00:00.000Z", activated_at: null,
    cohort: {
      id: 12, code: "K01", title: "K01", status: "active", delivery_mode: "live", start_date: "2026-09-14",
      timezone: "Asia/Ho_Chi_Minh", course: { id: 1, slug: "s", title: "t" },
    },
    progress: { lessons_total: 9, lessons_completed: 0, assignments_total: 0, assignments_passed: 0 },
  };
}

test("nhánh BÌNH THƯỜNG của màn Home lớp cũng phải truyền `roles`", async () => {
  const restore = stubMe(["student", "academic_admin"], 200, [ghiDanhLop12()]);
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <CohortHomePage params={Promise.resolve({ cohortId: "12" })} />
        </Suspense>,
      );
    });
    // Phải KHÁC nhánh rỗng — nếu không, test này chỉ lặp lại S-26a.
    await waitFor(() => assert.ok(loiVaoQuanTri()));
    assert.equal(screen.queryAllByText("Không tìm thấy lớp này").length, 0);
    assert.equal(loiVaoQuanTri().getAttribute("href"), "/quan-tri");
  } finally {
    restore();
  }
});

test("nhánh BÌNH THƯỜNG của màn Lịch học cũng phải truyền `roles`", async () => {
  const restore = stubMe(["student", "trainer"], 200, [ghiDanhLop12()]);
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <SchedulePage params={Promise.resolve({ cohortId: "12" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByRole("link", { name: "Lớp tôi dạy" })));
    assert.equal(screen.queryAllByText("Không tìm thấy lớp này").length, 0);
    assert.equal(screen.getByRole("link", { name: "Lớp tôi dạy" }).getAttribute("href"), "/giang-vien");
  } finally {
    restore();
  }
});
