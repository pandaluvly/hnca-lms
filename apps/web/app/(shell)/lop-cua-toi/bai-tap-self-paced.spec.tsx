/**
 * `/lop-cua-toi/[cohortId]/bai-tap` — nhãn tab điều hướng theo `delivery_mode` (D15, Plan C task 6).
 *
 * Review remediation C-T6-rem (finding 1): bản đầu chỉ truyền `cohortDeliveryMode` cho `AppShell` ở
 * ba màn (Home, Lịch học, chi tiết buổi) — SÓT trang này. Một tài khoản mở `/bai-tap` của lớp
 * `self_paced` vẫn thấy tab "Lịch học" (sai — lớp đó không có lịch cố định).
 *
 * ⚠️ ĐẶT NGOÀI `[cohortId]/` — cùng lý do `home-self-paced.spec.tsx`/`home-assignments-degraded.spec.tsx`
 * đã ghi: `node:test` diễn giải `[...]` trong đường dẫn FILE SPEC làm glob, chạy 0 test ÂM THẦM.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import AssignmentsPage from "./[cohortId]/bai-tap/page.js";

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
      title: "K01",
      status: "active",
      delivery_mode: deliveryMode,
      start_date: "2026-09-01",
      timezone: "Asia/Ho_Chi_Minh",
      course: { id: 1, slug: "s", title: "t" },
    },
    progress: { lessons_total: 3, lessons_completed: 1, assignments_total: 0, assignments_passed: 0 },
  };
}

function stubBaiTap(deliveryMode: string) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/assignments")) return json({ success: true, next_cursor: null, data: [] });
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

async function renderBaiTap() {
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <AssignmentsPage params={Promise.resolve({ cohortId: "12" })} />
      </Suspense>,
      "/lop-cua-toi/12/bai-tap",
    );
  });
}

test("lớp tự học (self_paced): tab điều hướng hiện 'Bài học', KHÔNG 'Lịch học' (counterexample: chỉ Home/Lịch học/chi tiết buổi truyền cohortDeliveryMode, bỏ sót /bai-tap)", async () => {
  const restore = stubBaiTap("self_paced");
  try {
    await renderBaiTap();
    // "Bài tập" trần khớp CẢ heading LẪN mục nav "Bài tập" — chờ theo `role="heading"` để không
    // mơ hồ (`getByText` trần ném "found multiple elements").
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài tập" })));
    const nav = within(screen.getByRole("navigation", { name: "Điều hướng chính" }));
    assert.ok(nav.getByRole("link", { name: "Bài học" }), "tab phải đổi nhãn thành 'Bài học'");
    assert.equal(nav.queryAllByRole("link", { name: "Lịch học" }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("lớp live (mặc định): tab điều hướng GIỮ NGUYÊN 'Lịch học' (không đổi hành vi, đối chứng)", async () => {
  const restore = stubBaiTap("live");
  try {
    await renderBaiTap();
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Bài tập" })));
    const nav = within(screen.getByRole("navigation", { name: "Điều hướng chính" }));
    assert.ok(nav.getByRole("link", { name: "Lịch học" }));
    assert.equal(nav.queryAllByRole("link", { name: "Bài học" }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("C11: lớp tự học chưa có bài tập → câu rỗng không nhắc 'giảng viên mở'; lớp live giữ câu cũ", async () => {
  for (const [mode, cau] of [["self_paced", "Khoá học này hiện chưa có bài tập."], ["live", "Bài tập mới sẽ xuất hiện tại đây khi giảng viên mở."]] as const) {
    const restore = stubBaiTap(mode);
    try {
      await renderBaiTap();
      await waitFor(() => assert.ok(screen.getByText("Anh/chị chưa có bài tập cần làm.")));
      assert.ok(screen.getByText(cau), mode);
      assert.ok(screen.getByText("Anh/chị chưa có bài tập cần làm.").closest(".bg-background")?.closest("[data-variant]") !== null, `${mode}: EmptyState trong thẻ`);
    } finally {
      restore();
      cleanup();
    }
  }
});
