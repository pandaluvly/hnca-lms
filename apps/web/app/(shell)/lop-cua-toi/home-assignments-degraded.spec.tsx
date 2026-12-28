/**
 * `CohortHomePage` — R-05 (assignments) suy giảm ĐỘC LẬP (review remediation B-T4-rem, finding
 * "Important"): bản đầu gọi `getMyAssignments` TRONG CÙNG `Promise.all` với R-03
 * (`getCohortSessions`), nên một lỗi R-05 (500/mạng/…) kéo TOÀN BỘ Home xuống `ErrorState` dù
 * R-02/R-03 vẫn tải được bình thường — người dùng mất luôn Dynamic Primary Card và "Các buổi sắp
 * tới" chỉ vì một khối phụ (todo) hỏng.
 *
 * ⚠️ VÌ SAO FILE NÀY KHÔNG NẰM Ở `[cohortId]/page.spec.tsx` (chỗ "tự nhiên" cạnh `page.tsx`) — ĐÃ
 * ĐO: `node:test`/`tsx --test` (chạy qua `scripts/run-tests.ts`) nhận DANH SÁCH ĐƯỜNG DẪN làm THAM
 * SỐ DÒNG LỆNH, và runtime test của Node đọc `[...]` trong đường dẫn đó như MỘT CLASS KÝ TỰ GLOB
 * (giống shell), không phải tên thư mục Next.js theo nghĩa đen. Đặt spec ngay trong
 * `app/lop-cua-toi/[cohortId]/` khiến `tsx --test` "tìm thấy 0 test" — KHÔNG lỗi, KHÔNG cảnh báo,
 * file lặng lẽ KHÔNG BAO GIỜ CHẠY dù `scripts/spec-naming.ts` (đọc AST theo TÊN FILE, không theo
 * đường dẫn) vẫn xếp nó vào nhóm "chạy" và `run-tests.ts` vẫn báo tổng số file tăng lên — đúng loại
 * "hỏng âm thầm" mà chính `run-tests.ts` (xem docstring ở đó) được viết ra để CHẶN, chỉ khác lớp:
 * đây là runtime của `node:test`, không phải bộ quét file của `run-tests.ts`.
 *
 * ĐÂY LÀ LÝ DO KHÔNG SPEC NÀO KHÁC TRONG REPO nằm bên trong một thư mục route động
 * (`[cohortId]`/`[sessionId]`) — `staff-entry.spec.tsx` mount `CohortHomePage`/`SchedulePage` từ
 * `app/staff-entry.spec.tsx` (ngoài mọi thư mục ngoặc vuông) đúng vì lý do này, dù docstring gốc của
 * nó không ghi rõ. File này ĐẶT CẠNH `[cohortId]/` (cùng cấp `app/lop-cua-toi/`, KHÔNG bên trong nó)
 * — import `./[cohortId]/page.js` vẫn hợp lệ (ngoặc vuông trong MỘT SPECIFIER import không phải vấn
 * đề gì, vấn đề chỉ nằm ở đường dẫn ĐƯA CHO CLI của `node:test` làm glob).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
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
    title: "K01",
    status: "active",
    delivery_mode: "live",
    start_date: "2026-09-14",
    timezone: "Asia/Ho_Chi_Minh",
    course: { id: 1, slug: "s", title: "t" },
  },
  progress: { lessons_total: 9, lessons_completed: 4, assignments_total: 9, assignments_passed: 3 },
};

/** R-01/R-02/R-03 THÀNH CÔNG; R-05 (`/v1/me/assignments`) THẤT BẠI với mã đã cho. */
function stubR05Failure(status: number) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown, s = 200) =>
      new Response(JSON.stringify(body), { status: s, headers: { "Content-Type": "application/json" } });

    // Thứ tự nhánh giống hệt `staff-entry.spec.tsx::stubMe` — `/v1/me/assignments` và
    // `/v1/me/cohorts/` PHẢI đứng TRƯỚC nhánh `/v1/me` trần (cả hai bắt đầu cùng tiền tố).
    if (url.startsWith("/v1/me/assignments")) {
      return json(
        { success: false, error: { code: "INTERNAL", message: "lỗi máy chủ", details: null, correlation_id: "c" } },
        status,
      );
    }
    if (url.startsWith("/v1/me/cohorts/")) {
      return json({ success: true, next_cursor: null, data: [] });
    }
    if (url.startsWith("/v1/me/enrollments")) {
      return json({ success: true, next_cursor: null, data: [ENROLLMENT] });
    }
    if (url.startsWith("/v1/me")) {
      return json({
        success: true,
        data: { id: 1, email: "a@b.c", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"] },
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
}

test("R-05 lỗi (500) nhưng R-03 OK -> Home vẫn render bình thường, KHÔNG rơi vào ErrorState toàn trang", async () => {
  const restore = stubR05Failure(500);
  try {
    await renderHome();
    // Nội dung bình thường của Home vẫn hiện — chốt chính của finding "Important".
    await waitFor(() => assert.ok(screen.getByText("K01")));
    // `queryAllBy*(...).length === 0`, KHÔNG `queryBy*(...) === null` — memory
    // `test-do-lam-sap-may-khong-phai-test-cham`: `assert.equal` với một node jsdom (khi assertion
    // ĐỎ) khiến `node:assert` dựng chuỗi diff bằng `util.inspect` trên node đó, mà node trỏ vòng
    // ngược ra cả `document`/`window` ⇒ chuỗi không đáy ⇒ tiến trình có thể ngốn hết RAM máy thật
    // (đã xảy ra: 395 GB, buộc reset cứng). Đếm SỐ LƯỢNG, không đưa cả node vào assertion.
    assert.equal(
      screen.queryAllByText(/Không tải được dữ liệu/).length,
      0,
      "KHÔNG được rơi vào ErrorState toàn trang chỉ vì R-05 hỏng",
    );
  } finally {
    restore();
    cleanup();
  }
});

test("R-05 lỗi -> khối 'Việc cần làm tiếp theo' hiện câu lỗi NGẮN, không nuốt im lặng", async () => {
  // ⚠️ Câu khớp phải NÊU RÕ "việc cần làm tiếp theo" — regex trần `/Không tải được/i` từng khớp
  // NHẦM cả tiêu đề của `ErrorState` toàn trang ("Không tải được dữ liệu"), khiến mutation "bỏ
  // `loadAssignmentsDegraded`, để lỗi lan thẳng Promise.all" (xem hai test phía trên) KHÔNG làm test
  // NÀY đỏ dù đúng ra phải đỏ — đo được: chạy mutation đó, hai test kia đỏ nhưng test này vẫn XANH vì
  // regex mơ hồ trùng cả câu của màn lỗi sai. Sửa lại khớp ĐÚNG câu của khối (không phải màn lỗi
  // chung) mới thật sự phân biệt được "khối tự nói lỗi" với "cả trang thành màn lỗi".
  const restore = stubR05Failure(500);
  try {
    await renderHome();
    await waitFor(() => assert.ok(screen.getByText(/Không tải được "việc cần làm tiếp theo"/i)));
  } finally {
    restore();
    cleanup();
  }
});

test("R-05 lỗi mạng (network) -> vẫn suy giảm, không phải chỉ mã trạng thái HTTP mới được bắt", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/v1/me/assignments")) throw new Error("mạng đứt");
    const json = (body: unknown, s = 200) =>
      new Response(JSON.stringify(body), { status: s, headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/cohorts/")) return json({ success: true, next_cursor: null, data: [] });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: [ENROLLMENT] });
    if (url.startsWith("/v1/me")) {
      return json({
        success: true,
        data: { id: 1, email: "a@b.c", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"] },
      });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  try {
    await renderHome();
    await waitFor(() => assert.ok(screen.getByText("K01")));
    // `queryAllBy*(...).length` — xem comment ở test phía trên (memory `test-do-lam-sap-may-...`).
    assert.equal(screen.queryAllByText(/Không tải được dữ liệu/).length, 0);
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});
