/**
 * `/lop-cua-toi/[cohortId]/buoi/[sessionId]` (`SPEC-web-ui.md` màn chi tiết buổi, Plan B Task 2).
 *
 * ⚠️ ĐẶT Ở ĐÂY, KHÔNG ĐẶT TRONG `[cohortId]/buoi/` — đo được (2026-09-11): `node:test` (qua
 * `tsx --test`, Node 26) diễn giải mọi đường dẫn file test dạng GLOB, và `[cohortId]` khớp cú pháp
 * "character class" của glob. Một spec đặt bên trong bất kỳ thư mục có tên `[...]` nào bị coi là
 * một glob KHÔNG khớp gì — `run-tests.ts` vẫn đếm nó vào "N file test" (quét bằng `readdirSync`,
 * không glob), nhưng `tsx --test` sau đó ÂM THẦM chạy 0 test từ file đó, thoát mã 0 (không test nào
 * đỏ vì không có test nào CHẠY), và `pnpm test` báo XANH. Cùng đúng loại "test có trên đĩa nhưng
 * runner không nạp, không gì báo" mà `run-tests.ts` (docstring, sự cố 2026-09-08 với `lib/foo.test.ts`)
 * đã một lần trả giá — chỉ là nguyên nhân khác (glob bracket của runtime, không phải quy ước tên).
 * Ghi vào `Unresolved findings` của handoff B-T2: sửa tận gốc (chuẩn hoá tên thư mục ở
 * `scripts/run-tests.ts`, ngoài Allowed scope của dispatch này) là việc của một task riêng.
 *
 * Test dưới đây import thẳng file trang nằm trong `[cohortId]/buoi/[sessionId]/` — CHỈ đường dẫn
 * CỦA CHÍNH FILE SPEC mới bị glob diễn giải, đường dẫn import bên trong module thì không.
 *
 * Acceptance T2:
 *  - "Buổi chưa release không hiện nội dung" — counterexample nêu đích danh
 *    `description ?? "Chưa có mô tả"`: test dưới đây khẳng định PHỦ ĐỊNH câu đó xuất hiện khi
 *    `is_released: false`, không chỉ khẳng định câu "chưa mở" có mặt.
 *  - "Recording chỉ hiện khi có, đã kết thúc thì nói rõ khi chưa có" — bốn trạng thái.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, screen, waitFor } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import { quaKhu, tuongLai } from "../../../test/clock.js";
import SessionDetailPage from "./[cohortId]/buoi/[sessionId]/page.js";

const TZ = "Asia/Ho_Chi_Minh";
const ME = {
  id: 1,
  email: "hocvien@example.test",
  ho_ten: "Panda",
  avatar_url: null,
  sdt: null,
  roles: ["student"],
};

// `deliveryMode` mới ở Plan C task 6 (D15) — mặc định "live" GIỮ NGUYÊN mọi test T2 đã có; test
// self_paced bên dưới (T6) truyền "self_paced" tường minh.
function enrollment(cohortId: number, deliveryMode: string = "live") {
  return {
    id: 1,
    status: "active",
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: "2026-09-01T00:00:00.000Z",
    cohort: {
      id: cohortId,
      code: "K01",
      title: "HNCA Nâng Cao K01",
      status: "in_progress",
      delivery_mode: deliveryMode,
      start_date: "2026-09-01",
      timezone: TZ,
      course: { id: 1, slug: "hnca", title: "HNCA" },
    },
    progress: { lessons_total: 9, lessons_completed: 4, assignments_total: 4, assignments_passed: 3 },
  };
}

function detail(over: Record<string, unknown> = {}) {
  return {
    id: 9,
    cohort: { id: 12, code: "K12", title: "HNCA Nâng Cao K12" },
    session_date: "2026-09-14T13:00:00.000Z",
    duration_minutes: 120,
    end_time: "2026-09-14T15:00:00.000Z",
    status: "scheduled",
    is_released: true,
    lesson_progress: { status: "not_started", missing: ["video"] },
    lesson: {
      id: 9,
      order_index: 5,
      title: "Buổi 5 — Prompt nâng cao",
      description: "Dòng một\nDòng hai",
    },
    assignment_deadline: null,
    meeting_provider: "zoom",
    meeting_url: "https://example.test/phong",
    meeting_passcode: "123456",
    resources: [],
    // THÊM ở review remediation B-T2 — Zod nay đòi field này (khớp đúng DTO, xem `lib/schemas.ts`).
    assignment: null,
    recording: null,
    video: null,
    // THÊM ở Plan F Task 4 (D16) — cùng lý do trên: Zod nay đòi field này ở cả `cohortSessionSchema`
    // (R-03) và `cohortSessionDetailSchema`.
    location: null,
    ...over,
  };
}

/** Mốc thời gian tương đối cho hai `end_time` — tính từ `Date.now()` qua helper `test/clock.ts`. */
const END_TUONG_LAI = tuongLai(120);
const END_QUA_KHU = quaKhu(120);

function stubNet(sessionDetail: unknown, cohortId = 12, deliveryMode: string = "live") {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/enrollments")) {
      return json({ success: true, next_cursor: null, data: [enrollment(cohortId, deliveryMode)] });
    }
    // Route xem lại bản ghi (T8): buổi chưa có bản chép sang R2 thì API trả 200 `none`, khối ghi hình rơi về hành vi cũ.
    if (/^\/v1\/me\/cohort-sessions\/\d+\/recording$/.test(url)) {
      return json({ success: true, data: { status: "none", parts: [] } });
    }
    if (url.startsWith("/v1/me/cohort-sessions/")) {
      return json({ success: true, data: sessionDetail });
    }
    if (url === "/v1/me") return json({ success: true, data: ME });
    if (url.startsWith("/v1/me/notifications")) {
      return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

/**
 * `use(params)` trong `SessionDetailPage` (Next.js 15) đòi biên `<Suspense>` — không có thì React
 * suspend mãi và `document.body` trống trơn, không ném lỗi nào để bắt (cùng khuôn
 * `quan-tri.spec.tsx::moChiTiet`).
 */
async function renderDetail(sessionDetail: unknown, cohortId = 12, deliveryMode: string = "live") {
  const restore = stubNet(sessionDetail, cohortId, deliveryMode);
  const params = Promise.resolve({ cohortId: String(cohortId), sessionId: "9" });
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <SessionDetailPage params={params} />
      </Suspense>,
    );
  });
  return restore;
}

// ── "Buổi chưa release không hiện nội dung" ────────────────────────────────

test("chưa release: KHÔNG hiện đề cương/học liệu, kể cả khi description=null (counterexample: description ?? 'Chưa có mô tả')", async () => {
  const restore = await renderDetail(
    detail({ is_released: false, lesson: { id: 9, order_index: 5, title: "Buổi 5", description: null } }),
  );
  try {
    await waitFor(() => {
      assert.match(
        document.body.textContent ?? "",
        /Nội dung buổi học sẽ hiện khi lớp mở buổi này\./,
      );
    });
    const bodyText = document.body.textContent ?? "";
    // KHẲNG ĐỊNH PHỦ ĐỊNH — đây là dòng có sức phân biệt thật. Cài đặt sai (dùng chung nhánh JSX,
    // `description ?? "Chưa có mô tả cho buổi này."`) sẽ làm dòng này đỏ.
    assert.doesNotMatch(bodyText, /Chưa có mô tả/);
    assert.doesNotMatch(bodyText, /Học liệu/);
  } finally {
    restore();
  }
});

// ── D16 (DR §7, Plan F Task 4) — `detail.location`, KHÔNG qua cổng release ─────────────────────

test("chưa release NHƯNG CÓ location: thẻ 'Vào lớp' với địa điểm VẪN hiện — counterexample chính (Behaviour F-T4): đặt location sau cổng release như meeting_url", async () => {
  const restore = await renderDetail(
    detail({
      is_released: false,
      lesson: { id: 9, order_index: 5, title: "Buổi 5", description: null },
      location: { name: "Văn phòng HNCA Q1", address: "12 Nguyễn Huệ", map_url: "https://maps.example.test/a" },
    }),
  );
  try {
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 2, name: "Học trực tuyến và tại lớp" })));
    assert.ok(screen.getByText("Văn phòng HNCA Q1"));
    assert.ok(screen.getByText("12 Nguyễn Huệ"));
    // Vẫn ĐANG chưa release — nội dung khác (đề cương/học liệu) không được lộ theo.
    assert.doesNotMatch(document.body.textContent ?? "", /Học liệu/);
  } finally {
    restore();
  }
});

test("location=null: KHÔNG hiện thẻ 'Học tại lớp' (buổi thuần online)", async () => {
  const restore = await renderDetail(detail({ location: null }));
  try {
    await waitFor(() => assert.ok(screen.getByText("Buổi 5 — Prompt nâng cao")));
    assert.equal(screen.queryAllByText("Học tại lớp").length, 0);
  } finally {
    restore();
  }
});

test("đã release: hiện đề cương giữ nguyên xuống dòng (whitespace-pre-wrap)", async () => {
  const restore = await renderDetail(detail());
  try {
    await waitFor(() => {
      const p = Array.from(document.querySelectorAll("p")).find((el) => el.textContent?.includes("Dòng một"));
      assert.ok(p);
      assert.match(p!.className, /whitespace-pre-wrap/);
    });
  } finally {
    restore();
  }
});

test("response CÓ `assignment` (shape DTO thật) → render khối 'Bài về nhà' (Plan B Task 3), trang không vỡ", async () => {
  const restore = await renderDetail(
    detail({
      assignment: {
        id: 1,
        title: "Bài tập buổi 5",
        prompt_markdown: "Làm bài đi",
        max_attempts: 3,
        deadline: "2026-09-20T17:00:00.000Z",
      },
    }),
  );
  try {
    await waitFor(() => {
      assert.match(document.body.textContent ?? "", /Học liệu/);
      // Trang buổi chỉ hiện thẻ tóm tắt bài tập; đề bài nằm ở trang nộp bài riêng.
      assert.match(document.body.textContent ?? "", /Bài về nhà/);
      assert.match(document.body.textContent ?? "", /Bài tập buổi 5/);
    });
  } finally {
    restore();
  }
});

// ── Bốn trạng thái của recording (T2) ───────────────────────────────────────

test("đã release, CHƯA kết thúc, chưa có recording → KHÔNG hiện khối Ghi hình nào", async () => {
  const restore = await renderDetail(detail({ end_time: END_TUONG_LAI, recording: null }));
  try {
    await waitFor(() => {
      assert.match(document.body.textContent ?? "", /Học liệu/);
    });
    const bodyText = document.body.textContent ?? "";
    assert.doesNotMatch(bodyText, /Ghi hình buổi học/);
    assert.doesNotMatch(bodyText, /Recording sẽ có/);
  } finally {
    restore();
  }
});

test("đã release, ĐÃ kết thúc, chưa có recording → 'Ghi hình buổi học sẽ có sau khi giảng viên cập nhật.' (counterexample: ẩn cả khối)", async () => {
  const restore = await renderDetail(detail({ end_time: END_QUA_KHU, recording: null }));
  try {
    await waitFor(() => {
      assert.match(document.body.textContent ?? "", /Ghi hình buổi học sẽ có sau khi giảng viên cập nhật\./);
    });
  } finally {
    restore();
  }
});

test("buổi tại lớp (có địa điểm, không phòng online) đã qua, chưa có ghi hình → không hứa 'sẽ có ghi hình'", async () => {
  const restore = await renderDetail(detail({
    end_time: END_QUA_KHU,
    recording: null,
    meeting_url: null,
    meeting_provider: null,
    meeting_passcode: null,
    location: { name: "Phòng 302", address: null, map_url: null },
  }));
  try {
    await waitFor(() => assert.match(document.body.textContent ?? "", /Buổi học tại lớp này chưa có ghi hình\./));
    assert.doesNotMatch(document.body.textContent ?? "", /sẽ có sau khi giảng viên cập nhật/);
  } finally {
    restore();
  }
});

test("buổi hybrid (có địa điểm VÀ phòng online) đã qua, chưa có ghi hình → vẫn báo ghi hình sẽ có", async () => {
  const restore = await renderDetail(detail({
    end_time: END_QUA_KHU,
    recording: null,
    location: { name: "Phòng 302", address: null, map_url: null },
  }));
  try {
    await waitFor(() => assert.match(document.body.textContent ?? "", /Ghi hình buổi học sẽ có sau khi giảng viên cập nhật\./));
  } finally {
    restore();
  }
});

test("đã release, ĐÃ kết thúc, CÓ recording YouTube → nhúng video (không phải câu 'chưa có')", async () => {
  const restore = await renderDetail(
    detail({ end_time: END_QUA_KHU, recording: { provider: "youtube", video_id: "rec12345678" } }),
  );
  try {
    await waitFor(() => {
      const iframe = document.querySelector('iframe[title^="Ghi hình"]');
      assert.ok(iframe, "phải có iframe ghi hình");
      assert.match((iframe as HTMLIFrameElement).src, /youtube-nocookie\.com\/embed\/rec12345678/);
    });
    assert.doesNotMatch(document.body.textContent ?? "", /Recording sẽ có sau khi/);
  } finally {
    restore();
  }
});

test("đã release, ĐÃ kết thúc, recording provider cloudflare_stream → 'Video sẽ có ở bản sau.', không giả vờ phát được", async () => {
  const restore = await renderDetail(
    detail({ end_time: END_QUA_KHU, recording: { provider: "cloudflare_stream", video_id: "cf1" } }),
  );
  try {
    await waitFor(() => {
      assert.match(document.body.textContent ?? "", /Video sẽ có ở bản sau\./);
    });
    assert.equal(document.querySelectorAll('iframe[title^="Ghi hình"]').length, 0);
  } finally {
    restore();
  }
});

// ── Hai nền của `video` (khác `recording`, luôn hiện ngay khi release) ─────

test("video provider youtube → nhúng ngay (không cần buổi kết thúc)", async () => {
  const restore = await renderDetail(
    detail({ end_time: END_TUONG_LAI, video: { provider: "youtube", video_id: "vid12345678" } }),
  );
  try {
    await waitFor(() => {
      const iframe = document.querySelector('iframe[title^="Video —"]');
      assert.ok(iframe);
      assert.match((iframe as HTMLIFrameElement).src, /embed\/vid12345678/);
    });
  } finally {
    restore();
  }
});

test("video provider cloudflare_stream → 'Video sẽ có ở bản sau.'", async () => {
  const restore = await renderDetail(
    detail({ end_time: END_TUONG_LAI, video: { provider: "cloudflare_stream", video_id: "cf2" } }),
  );
  try {
    await waitFor(() => {
      assert.match(document.body.textContent ?? "", /Video sẽ có ở bản sau\./);
    });
  } finally {
    restore();
  }
});

// ── Không tìm thấy lớp / buổi ───────────────────────────────────────────────

test("cohortId trong URL không khớp lớp nào của actor → EmptyState, KHÔNG gọi chi tiết buổi", async () => {
  let calledDetail = false;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: [] });
    if (url.startsWith("/v1/me/cohort-sessions/")) {
      calledDetail = true;
      return json({ success: true, data: detail() });
    }
    if (url === "/v1/me") return json({ success: true, data: ME });
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <SessionDetailPage params={Promise.resolve({ cohortId: "999", sessionId: "9" })} />
        </Suspense>,
      );
    });
    await waitFor(() => {
      assert.match(document.body.textContent ?? "", /Không tìm thấy buổi học này/);
    });
    assert.equal(calledDetail, false);
  } finally {
    globalThis.fetch = original;
  }
});

// ── Review remediation B-T2: 404 THẬT của chi tiết buổi ≠ lỗi hệ thống ──────

/**
 * `cohortId` KHỚP enrollment (khác test trên), nhưng `GET .../cohort-sessions/:id` tự nó trả một mã
 * lỗi cho trước — dựng lại đúng ca `404 NOT_FOUND` (buổi không tồn tại / không thuộc enrollment
 * active của actor) mà bản đầu bỏ sót.
 */
function stubNetDetailError(status: number, code: string, cohortId = 12) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown, s = 200) =>
      new Response(JSON.stringify(body), { status: s, headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/enrollments")) {
      return json({ success: true, next_cursor: null, data: [enrollment(cohortId)] });
    }
    if (url.startsWith("/v1/me/cohort-sessions/")) {
      return json(
        { success: false, error: { code, message: "…", details: null, correlation_id: "c1" } },
        status,
      );
    }
    if (url === "/v1/me") return json({ success: true, data: ME });
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

test("404 NOT_FOUND THẬT của chi tiết buổi (cohortId ĐÚNG, sessionId không tồn tại/không thuộc actor) → EmptyState BÊN TRONG AppShell, có lối ra về Lịch học của lớp — KHÔNG phải màn lỗi retry", async () => {
  const restore = stubNetDetailError(404, "NOT_FOUND", 12);
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <SessionDetailPage params={Promise.resolve({ cohortId: "12", sessionId: "999" })} />
        </Suspense>,
      );
    });
    await waitFor(() => {
      assert.match(document.body.textContent ?? "", /Không tìm thấy buổi học này/);
    });
    // BÊN TRONG `AppShell` — `<nav aria-label="Điều hướng chính">` chỉ tồn tại khi `AppShell` bọc.
    // Bản đầu (review độc lập B-T2 bắt) rơi vào nhánh `state.status === "error"` chung, KHÔNG bọc
    // `AppShell`, nên `nav` này vắng mặt — đúng chỗ phân biệt được hai cách hỏng.
    assert.ok(screen.getByRole("navigation", { name: "Điều hướng chính" }));
    // Lối ra CỤ THỂ về lịch học của ĐÚNG lớp (biết `cohortId` từ URL, khác ca cohortId không khớp
    // ở trên — ca đó chỉ còn "về danh sách lớp" vì không biết lớp nào).
    const link = screen.getByRole("link", { name: /Về lịch học/ });
    assert.equal(link.getAttribute("href"), "/lop-cua-toi/12/lich-hoc");
    // KHÔNG phải màn lỗi retry — "Thử lại" vô nghĩa với 404 thật (bấm lại vẫn 404).
    assert.equal(screen.queryAllByText("Thử lại").length, 0);
    assert.equal(screen.queryAllByText("Không tải được dữ liệu").length, 0);
  } finally {
    restore();
  }
});

test("500 (lỗi hệ thống thật) của chi tiết buổi → VẪN là màn lỗi có [Thử lại] — 404 và 5xx không được gộp", async () => {
  const restore = stubNetDetailError(500, "INTERNAL_SERVER_ERROR", 12);
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <SessionDetailPage params={Promise.resolve({ cohortId: "12", sessionId: "9" })} />
        </Suspense>,
      );
    });
    await waitFor(() => {
      assert.ok(screen.getByText("Không tải được dữ liệu"));
    });
    assert.ok(screen.getByRole("button", { name: "Thử lại" }));
    // KHẲNG ĐỊNH PHỦ ĐỊNH — không được rơi vào câu "Không tìm thấy buổi học này" của ca 404.
    assert.equal(screen.queryAllByText(/Không tìm thấy buổi học này/).length, 0);
  } finally {
    restore();
  }
});

// ── D15 (DR §7, Plan C task 6) — trang buổi lớp TỰ HỌC: ẩn giờ/phòng họp/recording, hiện `video` +
// "Hạn gợi ý" ──────────────────────────────────────────────────────────────────────────────────

test("lớp tự học (self_paced): KHÔNG hiện giờ học/khung giờ (counterexample: chỉ đổi nhãn tab, vẫn hiện giờ)", async () => {
  const restore = await renderDetail(
    detail({ end_time: END_QUA_KHU, recording: { provider: "youtube", video_id: "rec12345678" } }),
    12,
    "self_paced",
  );
  try {
    await waitFor(() => {
      assert.match(document.body.textContent ?? "", /Học liệu/);
    });
    const bodyText = document.body.textContent ?? "";
    // `formatFullDate`/`formatTimeRange` của fixture này in "14 tháng 9" và "20:00" (giờ VN) — cả
    // hai KHÔNG được xuất hiện khi lớp là self_paced.
    assert.doesNotMatch(bodyText, /20:00/);
    assert.doesNotMatch(bodyText, /GMT\+7/);
  } finally {
    restore();
  }
});

test("lớp tự học: KHÔNG hiện khối 'Ghi hình buổi học' dù ĐÃ có recording (khác lớp live, xem test bốn trạng thái ở trên)", async () => {
  const restore = await renderDetail(
    detail({ end_time: END_QUA_KHU, recording: { provider: "youtube", video_id: "rec12345678" } }),
    12,
    "self_paced",
  );
  try {
    await waitFor(() => {
      assert.match(document.body.textContent ?? "", /Học liệu/);
    });
    const bodyText = document.body.textContent ?? "";
    assert.doesNotMatch(bodyText, /Ghi hình buổi học/);
    assert.equal(document.querySelectorAll('iframe[title^="Ghi hình"]').length, 0);
  } finally {
    restore();
  }
});

test("lớp tự học: VẪN hiện `video` bình thường (khác `recording`, D15 không ẩn video)", async () => {
  const restore = await renderDetail(
    detail({ end_time: END_QUA_KHU, video: { provider: "youtube", video_id: "vid12345678" } }),
    12,
    "self_paced",
  );
  try {
    await waitFor(() => {
      const iframe = document.querySelector('iframe[title^="Video —"]');
      assert.ok(iframe, "video phải VẪN hiện ở lớp tự học");
    });
  } finally {
    restore();
  }
});

/** `assignment` ĐẦY ĐỦ, `deadline` khớp `assignment_deadline` top-level — hình dạng THẬT khi lesson
 *  CÓ assignment (`cohorts.repository.ts::findStudentSessionDetail`: `assignment.deadline` và
 *  `assignment_deadline` top-level luôn CÙNG NGUỒN `row.assignmentDeadline` KHI `assignment !== null`
 *  — chỉ lệch nhau khi KHÔNG có assignment, xem cụm test "assignment=null" bên dưới). */
function assignmentWithDeadline(deadlineIso: string) {
  return {
    id: 1,
    title: "Bài tập buổi 5",
    prompt_markdown: "Làm bài đi",
    max_attempts: 3,
    deadline: deadlineIso,
  };
}

test("lớp tự học: hạn nộp bài đổi CHỮ thành 'Hạn gợi ý' (cùng con số, khác nhãn — quá hạn vẫn nộp được)", async () => {
  const restore = await renderDetail(
    detail({
      assignment_deadline: "2026-09-20T17:00:00.000Z",
      assignment: assignmentWithDeadline("2026-09-20T17:00:00.000Z"),
    }),
    12,
    "self_paced",
  );
  try {
    await waitFor(() => {
      assert.match(document.body.textContent ?? "", /Hạn gợi ý:/);
    });
    assert.doesNotMatch(document.body.textContent ?? "", /Hạn nộp bài:/);
  } finally {
    restore();
  }
});

test("lớp live (mặc định): hạn nộp bài GIỮ NGUYÊN chữ 'Hạn nộp bài' (không phải 'Hạn gợi ý')", async () => {
  const restore = await renderDetail(
    detail({
      assignment_deadline: "2026-09-20T17:00:00.000Z",
      assignment: assignmentWithDeadline("2026-09-20T17:00:00.000Z"),
    }),
    12,
    "live",
  );
  try {
    await waitFor(() => {
      assert.match(document.body.textContent ?? "", /Hạn nộp bài:/);
    });
    assert.doesNotMatch(document.body.textContent ?? "", /Hạn gợi ý:/);
  } finally {
    restore();
  }
});

// ── Review C-T6-split (regression từ C-T6-rem finding 3): NGUỒN dòng hạn KHÁC NHAU theo
// `delivery_mode` (xem `assignmentDeadlineIso`, docstring `[sessionId]/page.tsx`) —
// `live` đọc `assignment_deadline` top-level KHÔNG PHỤ THUỘC `assignment`/`is_released` (hành vi
// GỐC, DR D2), `self_paced` đọc `assignment?.deadline` (đúng cổng C-T6-rem finding 3: tránh top-
// level "nói dối" có hạn bài tập khi lesson không có assignment nào).

test("lớp live, buổi CHƯA release, có assignment_deadline nhưng assignment=null (JOIN assignment gate theo is_released, C-T6-split) → VẪN hiện 'Hạn nộp bài' (hành vi GỐC, KHÔNG được mất khi buổi chưa mở)", async () => {
  const restore = await renderDetail(
    detail({
      is_released: false,
      assignment_deadline: "2026-09-20T17:00:00.000Z",
      assignment: null, // API gate: assignment LUÔN null khi buổi chưa release, bất kể lesson có bài tập hay không.
    }),
    12,
    "live",
  );
  try {
    await waitFor(() => {
      assert.match(document.body.textContent ?? "", /Hạn nộp bài:/);
    });
    // Nội dung khác (đề cương/học liệu) vẫn ẩn đúng luật buổi-chưa-release — chỉ dòng hạn là
    // ngoại lệ được hiện sớm (thông tin lịch, docstring `me.controller.ts`).
    assert.match(document.body.textContent ?? "", /Nội dung buổi học sẽ hiện khi lớp mở buổi này\./);
    assert.doesNotMatch(document.body.textContent ?? "", /Học liệu/);
    assert.doesNotMatch(document.body.textContent ?? "", /Hạn gợi ý:/);
  } finally {
    restore();
  }
});

test("lớp live, ĐÃ release, assignment_deadline có giá trị, assignment=null (lesson không có bài tập) → VẪN hiện 'Hạn nộp bài' (hành vi GỐC KHÔNG đổi theo delivery_mode)", async () => {
  const restore = await renderDetail(
    detail({ assignment_deadline: "2026-09-20T17:00:00.000Z", assignment: null }),
    12,
    "live",
  );
  try {
    await waitFor(() => {
      assert.match(document.body.textContent ?? "", /Học liệu/);
    });
    assert.match(document.body.textContent ?? "", /Hạn nộp bài:/);
    assert.doesNotMatch(document.body.textContent ?? "", /Hạn gợi ý:/);
  } finally {
    restore();
  }
});

test("lớp tự học (self_paced): assignment.deadline null (assignment=null, không có bài tập) → KHÔNG hiện dòng hạn nào, dù assignment_deadline top-level CÓ giá trị (counterexample C-T6-rem finding 3: đọc field top-level thay vì assignment.deadline)", async () => {
  const restore = await renderDetail(
    detail({ assignment_deadline: "2026-09-20T17:00:00.000Z", assignment: null }),
    12,
    "self_paced",
  );
  try {
    await waitFor(() => {
      assert.match(document.body.textContent ?? "", /Học liệu/);
    });
    const bodyText = document.body.textContent ?? "";
    assert.doesNotMatch(bodyText, /Hạn gợi ý:/);
    assert.doesNotMatch(bodyText, /Hạn nộp bài:/);
  } finally {
    restore();
  }
});
