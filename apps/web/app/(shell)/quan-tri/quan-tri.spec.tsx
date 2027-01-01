/**
 * Màn `/quan-tri` (`SPEC-web-ui-staff §5.1, §5.2 mục 0, §5.3, §5.4`).
 * Nghiệm thu: S-03, S-05…S-09, S-13, S-22, S-23, S-29, S-30.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderInShell, type RouterCalls } from "../../../test/kit.js";
import QuanTriPage from "./page.js";
import QuanTriCohortPage from "./[cohortId]/page.js";
import { khungThuHaiTrongThe } from "../../../test/khung.js";
import QuanTriSessionPage from "./[cohortId]/buoi/[sessionId]/page.js";
import QuanTriHeThongPage from "./he-thong/page.js";
import QuanTriHocVienPage from "./hoc-vien/page.js";
import QuanTriLopPage from "./lop/page.js";

const TZ = "Asia/Ho_Chi_Minh";

function lop(id: string, over: Record<string, unknown> = {}) {
  return {
    id, code: `K${id}`, title: `Lớp ${id}`, status: "in_progress",
    start_date: "2026-09-14", end_date: null, timezone: TZ,
    capacity: 30, enrolled_count: 1, my_role: "admin", delivery_mode: "live", self_paced_pace_days: null, ...over,
  };
}

function buoi(id: number, over: Record<string, unknown> = {}) {
  return {
    id, session_date: "2026-09-14T13:00:00.000Z", duration_minutes: 120,
    end_time: "2026-09-14T15:00:00.000Z", status: "scheduled", is_released: false,
    lesson: { id, order_index: id, title: `Bài ${id}` },
    assignment_deadline: null, meeting_provider: "zoom",
    meeting_url: "https://example.test/phong", meeting_passcode: "123456",
    // THÊM ở Plan B Task 2 (D4) — `staffCohortSessionSchema` nay đòi field này.
    meeting_recording_id: null,
    bai_tap_bat_buoc: true,
    co_bai_tap: false,
    // Remediation F-INT-REM2 (D16) — `staffCohortSessionSchema` nay đòi field này (R-39 thêm `location`).
    location: null,
    staffing: { lead: null, assistant: null, technician: null, missingLead: true, missingAssistant: true },
    ...over,
  };
}

function tongQuan(over: Record<string, unknown> = {}) {
  return {
    generated_at: "2026-10-02T00:00:00.000Z",
    running_cohorts: [],
    upcoming_sessions: [],
    recent_attendance: [],
    attention: {
      sessions_missing_venue: [],
      open_sessions_without_deadline: [],
      learners_without_class: { count: 0, sample: [] },
      cohorts_without_documents: [],
    },
    ...over,
  };
}

function stubNet(opts: {
  roles?: readonly string[];
  cohorts?: unknown[];
  sessions?: unknown[];
  meStatus?: number;
  /** Phản hồi cho POST release, theo thứ tự gọi. */
  release?: readonly { status: number; code?: string }[];
  /**
   * Giữ POST release TREO cho tới khi gọi `thaKhoa()`.
   *
   * Cần cho ca S-09: muốn đo "bấm lần hai trong lúc đang gửi" thì request phải
   * CÒN ĐANG BAY lúc bấm lần hai. Stub trả lời tức thì sẽ đóng hộp xác nhận
   * trước cú bấm thứ hai, và ca cần đo không bao giờ xảy ra.
   */
  holdRelease?: boolean;
  /**
   * Giữ mọi GET phát sinh SAU cú POST đầu tiên, cho tới khi gọi `thaTaiLai()`.
   *
   * Cần cho S-06/S-05: `reload()` sau lệnh ghi phải mất THỜI GIAN THẬT mới đo
   * được đúng thứ prod làm. Stub trả lời tức thì thì `loading → ready` gộp vào
   * một lượt `act()` flush, React không commit khung `loading`, cây con không
   * unmount — và bài test xanh ở đúng ca prod hỏng. Đó chính là lỗ đo đã để lọt
   * lỗi S-06 lên prod (`.ai/EVIDENCE-nghiem-thu-lat-A-prod-2026-09-10.md` §2).
   */
  holdReloadGets?: boolean;
  /**
   * Danh sách buổi mà GET trả về SAU cú POST đầu tiên.
   *
   * ⚠️ BẮT BUỘC dùng cho mọi ca release trả 200 hoặc 409: sau hai mã đó buổi ĐÃ
   * MỞ, nên trả lại `is_released: false` là dựng một **trạng thái DB không thể
   * có**. Reviewer độc lập (Claude opus, 2026-09-10) bắt đúng chỗ này: fixture cũ
   * giữ `is_released: false` sau cả 409 lẫn 200, nên bài test không bao giờ đi qua
   * cái việc làm lỗi S-06 xuất hiện — `StaffSessionItem` gỡ `action` khi
   * `is_released` là true, và câu thông báo chết theo.
   */
  sessionsSauPost?: unknown[];
  /**
   * Cho mọi GET SAU cú POST đầu tiên trả `status` này.
   *
   * Ca reviewer độc lập nêu (Claude opus, vòng 5): bấm mở buổi xong — đã đi qua
   * cửa một chiều — rồi lượt `reload()` lỗi. Màn đổi sang `ErrorState`, và nếu
   * câu "Đã mở buổi…" không được vẽ ở nhánh `error` thì nó mất hẳn.
   */
  getStatusSauPost?: number;
  /** Mã trả cho PATCH công tắc khoá học (mặc định 200). */
  patchKhoaHoc?: number;
  /** Danh sách course của R-26 (mặc định một course "Khoá Nâng Cao", id "2"). */
  khoaHocList?: { id: string; title: string; cohorts?: unknown[] }[];
  overview?: unknown;
  overviewStatus?: number;
  /** Số đơn website `needs_review` cho thẻ trên `/quan-tri` (mặc định 0); `null` ⇒ route trả 500. */
  donWebsiteCanXuLy?: number | null;
  /** R-52 cho thẻ của `/quan-tri/hoc-vien` (mặc định ba số 0); `null` ⇒ route trả 500; `"treo"` ⇒ không bao giờ trả. */
  soDemHocVien?: { website_orders_needs_review: number; learners_without_class: number; zalo_link_requests_pending: number } | null | "treo";
}) {
  const original = globalThis.fetch;
  const posts: string[] = [];
  const kienThucChung: string[] = [];
  const khoaHoc: string[] = [];
  const donWebsite: string[] = [];
  const soDem: string[] = [];
  const gets: string[] = [];
  let iRelease = 0;
  let thaKhoa = () => {};
  const khoa = opts.holdRelease ? new Promise<void>((res) => { thaKhoa = res; }) : null;
  let daPost = false;
  let thaTaiLai = () => {};
  const khoaTaiLai = opts.holdReloadGets
    ? new Promise<void>((res) => { thaTaiLai = res; })
    : null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (b: unknown, s = 200) =>
      new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

    // Thẻ "Khóa học" (`.ai/DC-khoa-hoc-danh-muc.md` §5) — đếm riêng, không tính vào posts/gets.
    if (url.startsWith("/v1/admin/courses")) {
      khoaHoc.push(`${init?.method ?? "GET"} ${url}`);
      if (init?.method === "PATCH") {
        if (opts.patchKhoaHoc !== undefined && opts.patchKhoaHoc !== 200)
          return json({ success: false, error: { code: "E", message: "…", details: null, correlation_id: "c" } }, opts.patchKhoaHoc);
        const body = JSON.parse(String(init.body)) as { hien_tren_danh_muc: boolean };
        return json({ success: true, data: { id: 2, hien_tren_danh_muc: body.hien_tren_danh_muc } });
      }
      // Phân trang như R-26: `limit` mặc định 20, tối đa 100; cursor theo `id` tăng dần.
      const q = new URL(url, "http://x").searchParams;
      const limit = Math.min(Number(q.get("limit") ?? 20), 100);
      const after = q.get("cursor");
      const all = opts.khoaHocList ?? [{ id: "2", title: "Khoá Nâng Cao" }];
      const from = after === null ? 0 : all.findIndex((c) => c.id === after) + 1;
      const page = all.slice(from, from + limit);
      return json({
        success: true,
        next_cursor: from + limit < all.length ? page[page.length - 1]!.id : null,
        data: page.map((c) => ({
          id: c.id, slug: `khoa-${c.id}`, title: c.title, description: null, thumbnailKey: null,
          programId: "1", sortOrder: 0, isPublished: true,
          createdAt: "2026-09-01T00:00:00.000Z", updatedAt: "2026-09-01T00:00:00.000Z",
          hien_tren_danh_muc: false, open_cohorts: 1, cohorts: c.cohorts ?? [],
        })),
      });
    }
    // Thẻ "Kiến thức chung" (`.ai/DC-tai-lieu-kien-thuc-chung.md`) — đếm riêng, không tính vào posts/gets.
    if (url.startsWith("/v1/admin/knowledge-documents")) {
      kienThucChung.push(`${init?.method ?? "GET"} ${url}`);
      return json(
        url.endsWith("/upload-url")
          ? { success: true, data: { upload_id: "11111111-1111-4111-8111-111111111111", upload_url: "https://r2.test/put", content_type: "application/pdf", expires_at: "2026-10-01T07:00:00.000Z", max_size_bytes: 20971520 } }
          : init?.method === "POST"
            ? { success: true, data: { id: "10", title: "So tay", format: "pdf", mime_type: "application/pdf", size_bytes: 4, ingest_status: "pending", ingested_at: null, created_at: "2026-10-01T07:00:00.000Z", uploaded_by_name: "Admin" } }
            : { success: true, data: [{ id: "9", title: "Quy chế học viên", format: "pdf", mime_type: "application/pdf", size_bytes: 1024, ingest_status: "ingested", ingested_at: "2026-10-01T06:20:43.253Z", created_at: "2026-10-01T06:15:25.743Z", uploaded_by_name: "Admin" }] },
        init?.method === "POST" ? 201 : 200,
      );
    }
    if (url.startsWith("https://r2.test/")) return new Response(null, { status: 200 });
    // Thẻ "Đơn website cần xử lý" (`.ai/DR-website-orders-needs-review.md` §4) — đếm riêng, không tính vào posts/gets.
    if (url.startsWith("/v1/admin/website-orders")) {
      donWebsite.push(`${init?.method ?? "GET"} ${url}`);
      if (opts.donWebsiteCanXuLy === null)
        return json({ success: false, error: { code: "E", message: "…", details: null, correlation_id: "c" } }, 500);
      return json({ success: true, data: { needs_review: opts.donWebsiteCanXuLy ?? 0 } });
    }
    // Số đếm trên thẻ của `/quan-tri/hoc-vien` (R-52) — đếm riêng, không tính vào posts/gets.
    if (url === "/v1/admin/learner-hub-counts") {
      soDem.push(url);
      if (opts.soDemHocVien === "treo") return new Promise<Response>(() => {});
      if (opts.soDemHocVien === null)
        return json({ success: false, error: { code: "E", message: "…", details: null, correlation_id: "c" } }, 500);
      return json({
        success: true,
        data: opts.soDemHocVien ?? { website_orders_needs_review: 0, learners_without_class: 0, zalo_link_requests_pending: 0 },
      });
    }
    if (url === "/v1/admin/overview") {
      if ((opts.overviewStatus ?? 200) !== 200)
        return json({ success: false, error: { code: "E", message: "…", details: null, correlation_id: "c" } }, opts.overviewStatus ?? 200);
      return json({ success: true, data: opts.overview ?? tongQuan() });
    }
    if (init?.method === "POST") {
      posts.push(url);
      daPost = true;
      if (khoa !== null) await khoa;
      const r = opts.release?.[Math.min(iRelease, (opts.release.length || 1) - 1)] ?? { status: 200 };
      iRelease += 1;
      if (r.status === 200) {
        return json({
          success: true,
          data: {
            id: "501", cohortId: "12", sessionDate: "2026-09-14T13:00:00.000Z",
            assignmentDeadline: null, calendarSequence: 1, status: "scheduled",
            releasedAt: "2026-09-14T12:00:00.000Z", updatedAt: "2026-09-14T12:00:00.000Z",
          },
        });
      }
      return json(
        { success: false, error: { code: r.code ?? "X", message: "…", details: null, correlation_id: "c" } },
        r.status,
      );
    }
    // Mặc định nhân sự của lớp (thẻ Nhân sự): trả "chưa phân công" hợp lệ, không tính vào lượt gọi R-39.
    if (url.endsWith("/staffing-defaults")) return json({ success: true, data: { lead_id: null, assistant_id: null, technician_id: null } });
    // Mục "Tài liệu cho Bé Thông" dưới danh sách buổi: trả rỗng hợp lệ, không tính vào lượt gọi R-39.
    if (url.includes("/knowledge-documents")) {
      return json(
        url.startsWith("/v1/courses/")
          ? { success: true, data: [] }
          : { success: true, data: { course_id: "3", course_title: "Khoá", documents: [] } },
      );
    }
    // Thẻ "Video cho học viên" của trang buổi: buổi không có hồ sơ cắt (404), không tính vào lượt gọi R-39.
    if (url.endsWith("/video-cat")) return json({ success: false, error: { code: "NOT_FOUND", message: "…", details: null, correlation_id: "c" } }, 404);
    gets.push(url);
    if (khoaTaiLai !== null && daPost) await khoaTaiLai;
    if (daPost && opts.getStatusSauPost !== undefined && opts.getStatusSauPost !== 200)
      return json(
        { success: false, error: { code: "E", message: "…", details: null, correlation_id: "c" } },
        opts.getStatusSauPost,
      );
    // Thẻ Điểm danh của trang buổi: bảng rỗng hợp lệ (chưa có học viên) để thẻ không rơi vào màn lỗi có nút "Thử lại".
    if (/^\/v1\/cohort-sessions\/\d+\/diem-danh$/.test(url))
      return json({
        success: true,
        data: {
          buoi: { id: "1", da_ket_thuc: false, ket_thuc_luc: "2026-11-10T13:00:00.000Z", co_zoom: false, hoc_qua_zoom: false, attendance_status: null },
          tong_hop: { so_hoc_vien: 0, co_mat: 0, muon: 0, vang: 0, co_phep: 0, chua_ro: 0 },
          hoc_vien: [], khoang_chua_khop: [], khoang_da_khop: [],
        },
      });
    if (url.startsWith("/v1/staff/cohorts/"))
      return json({
        success: true,
        next_cursor: null,
        data: (daPost ? opts.sessionsSauPost ?? opts.sessions : opts.sessions) ?? [],
      });
    if (url.startsWith("/v1/staff/cohorts")) return json({ success: true, next_cursor: null, data: opts.cohorts ?? [] });
    if (url.startsWith("/v1/me")) {
      if ((opts.meStatus ?? 200) !== 200)
        return json({ success: false, error: { code: "E", message: "…", details: null, correlation_id: "c" } }, opts.meStatus ?? 200);
      return json({
        success: true,
        data: { id: 1, email: "ad@hnca.vn", ho_ten: "Admin", avatar_url: null, sdt: null, roles: [...(opts.roles ?? ["academic_admin"])] },
      });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return {
    posts, gets, kienThucChung, khoaHoc, donWebsite, soDem,
    thaKhoa: () => thaKhoa(),
    thaTaiLai: () => thaTaiLai(),
    restore: () => { globalThis.fetch = original; },
  };
}

async function moChiTiet(cohortId: string) {
  // Trả về `RouterCalls` để đo ĐƯỜNG DẪN điều hướng, không chỉ "có gọi router".
  let calls!: RouterCalls;
  await act(async () => {
    calls = renderInShell(
      <Suspense fallback={null}>
        <QuanTriCohortPage params={Promise.resolve({ cohortId })} />
      </Suspense>,
    );
  });
  return calls;
}

async function moBuoi(cohortId: string, sessionId: string) {
  let calls!: RouterCalls;
  await act(async () => {
    calls = renderInShell(
      <Suspense fallback={null}>
        <QuanTriSessionPage params={Promise.resolve({ cohortId, sessionId })} />
      </Suspense>,
    );
  });
  return calls;
}

// ── Cổng vai §5.2 mục 0 ──────────────────────────────────────────────────

test("S-03: trainer gõ thẳng /quan-tri → màn 403, KHÔNG có nút Thử lại", async () => {
  const { restore } = stubNet({ roles: ["trainer"], cohorts: [lop("12")] });
  try {
    renderInShell(<QuanTriPage />);
    await waitFor(() => assert.ok(screen.getByText(/không có quyền mở màn quản trị/i)));
    assert.equal(screen.queryAllByText("Thử lại").length, 0);
    assert.equal(screen.queryAllByRole("tab", { name: "Tổng quan" }).length, 0);
    // Không lộ danh sách lớp.
    assert.equal(screen.queryAllByText(/K12/).length, 0);
  } finally {
    restore();
  }
});

test("B-fix: /quan-tri/[id] giữ backlink về danh sách lớp của quản trị (/quan-tri/lop)", async () => {
  cleanup();
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(17)] });
  try {
    await moChiTiet("12");
    await waitFor(() => {
      const backLink = screen.getByRole("link", { name: "← Lớp" });
      assert.equal(backLink.getAttribute("href"), "/quan-tri/lop");
    });
  } finally {
    restore();
    cleanup();
  }
});

test("S-29 (ca hiểm nhất): trainer ĐÃ ĐƯỢC GÁN lớp X mở /quan-tri/X → 403, KHÔNG thấy nút [Mở buổi ngay]", async () => {
  // R-16 trả 200 (họ thấy lớp đó thật) VÀ R-39 trả 200 (guard cho qua vì có phân
  // công) ⇒ không phép kiểm DỮ LIỆU nào chặn được. Chỉ cổng vai mục 0 chặn.
  // Đo được 2026-09-10: bỏ cổng vai CHỈ ở màn chi tiết ⇒ chỉ test này đỏ, S-03
  // vẫn xanh; bỏ CHỈ ở màn danh sách ⇒ ngược lại. Hai test canh hai màn khác
  // nhau, không cái nào thừa. (Spec §7.1 bản đầu ghi "bỏ cổng vai thì S-03 vẫn
  // xanh" — SAI: bỏ ở cả hai màn thì cả hai đỏ, vì trainer LÀ staff nên R-16
  // trả 200 và màn danh sách lộ lớp.)
  const { restore } = stubNet({ roles: ["trainer"], cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    await moChiTiet("12");
    await waitFor(() => assert.ok(screen.getByText(/không có quyền mở màn quản trị/i)));
    assert.equal(screen.queryAllByRole("button", { name: "Mở buổi ngay" }).length, 0);
    assert.equal(screen.queryAllByText(/Bài 1/).length, 0);
  } finally {
    restore();
  }
});

test("S-29 ở trang buổi: trainer ĐÃ ĐƯỢC GÁN lớp X mở /quan-tri/X/buoi/N → 403, không thấy buổi, không nút Mở buổi ngay, không form", async () => {
  const { restore } = stubNet({ roles: ["trainer"], cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByText(/không có quyền mở màn quản trị/i)));
    assert.equal(screen.queryAllByRole("button", { name: "Mở buổi ngay" }).length, 0);
    assert.equal(screen.queryAllByRole("heading", { level: 1 }).length, 0);
    assert.equal(screen.queryAllByLabelText(/Hạn nộp|Tên nơi học/).length, 0);
    assert.equal(screen.queryAllByText("Thử lại").length, 0);
  } finally {
    restore();
  }
});

test("trang buổi quản trị: /v1/me trả 5xx → màn LỖI có [Thử lại], không phải 403, không nút mở buổi", async () => {
  const { restore } = stubNet({ meStatus: 500, cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByText("Không tải được dữ liệu")));
    assert.ok(screen.getByText("Thử lại"));
    assert.equal(screen.queryAllByText(/không có quyền mở màn quản trị/i).length, 0);
    assert.equal(screen.queryAllByRole("button", { name: "Mở buổi ngay" }).length, 0);
  } finally {
    restore();
  }
});

test("trang buổi quản trị: buổi đã huỷ ⇒ thẻ Điểm danh một câu không gọi API điểm danh; không thẻ Phòng học, Địa điểm, Check-in, Ghi hình; vẫn có Nhân sự buổi và Bài tập", async () => {
  // Buổi ở tương lai: không huỷ thì Check-in có mặt, nên ca huỷ đo được việc ẩn Check-in.
  const XA = { session_date: "2999-01-01T13:00:00.000Z", end_time: "2999-01-01T15:00:00.000Z" };
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1, { status: "cancelled", ...XA }), buoi(2, XA)] });
  const goc = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    urls.push(String(input));
    return goc(input, init);
  }) as typeof fetch;
  try {
    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByText("Buổi đã huỷ nên không có điểm danh.")));
    assert.equal(screen.getByRole("region", { name: "Điểm danh" }).textContent, "Điểm danhBuổi đã huỷ nên không có điểm danh.");
    assert.ok(screen.getByText("Đã huỷ"), "chip đầu trang buổi huỷ chưa mở là 'Đã huỷ' (Figma 267:4198)");
    assert.equal(screen.queryAllByText("Chưa mở").length, 0);
    assert.equal(screen.queryAllByRole("region", { name: "Phòng học" }).length, 0);
    assert.equal(screen.queryAllByRole("button", { name: "Mở buổi ngay" }).length, 0);
    assert.equal(screen.queryAllByText(/Tự mở lúc/).length, 0);
    for (const the of ["Địa điểm", "Check-in", "Ghi hình"]) assert.equal(screen.queryAllByRole("region", { name: the }).length, 0, `buổi huỷ không có thẻ ${the}`);
    for (const the of ["Nhân sự buổi", "Bài tập"]) assert.ok(screen.getByRole("region", { name: the }), `buổi huỷ vẫn có thẻ ${the}`);
    assert.deepEqual(urls.filter((u) => u.includes("/diem-danh")), [], "buổi huỷ không gọi API điểm danh");
    cleanup();

    // Đối chứng: buổi chưa huỷ có thẻ Phòng học + nút Mở buổi ngay và gọi API điểm danh.
    await moBuoi("12", "2");
    await waitFor(() => assert.ok(screen.getByRole("button", { name: "Mở buổi ngay" })));
    assert.ok(screen.getByRole("region", { name: "Phòng học" }));
    for (const the of ["Địa điểm", "Check-in", "Ghi hình", "Nhân sự buổi", "Bài tập"]) assert.ok(screen.getByRole("region", { name: the }), `buổi thường có thẻ ${the}`);
    assert.ok(screen.getByRole("button", { name: "Mở buổi ngay" }).parentElement!.classList.contains("items-start"), "nút Mở buổi ngay căn trái theo Figma 267:4110");
    assert.ok(urls.some((u) => u.includes("/v1/cohort-sessions/2/diem-danh")), "buổi thường vẫn tải điểm danh");
  } finally {
    globalThis.fetch = goc;
    cleanup();
    restore();
  }
});

test("trang buổi quản trị: không có buổi trong danh sách ⇒ EmptyState + link về trang lớp quản trị", async () => {
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    await moBuoi("12", "999");
    await waitFor(() => assert.ok(screen.getByText("Không tìm thấy buổi học này")));
    assert.equal(screen.getByRole("link", { name: "Về trang lớp" }).getAttribute("href"), "/quan-tri/12");
    assert.equal(screen.queryAllByRole("button", { name: "Mở buổi ngay" }).length, 0);
  } finally {
    restore();
  }
});

test("trang buổi quản trị: Thẻ đầu trang ← tên lớp về trang lớp quản trị; kết quả lệnh mở buổi do trang giữ", async () => {
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(7)] });
  try {
    await moBuoi("12", "7");
    const h1 = await waitFor(() => screen.getByRole("heading", { level: 1, name: "Bài 7" }));
    const dau = h1.closest("section") as HTMLElement;
    assert.equal(within(dau).getByRole("link", { name: "← Lớp 12" }).getAttribute("href"), "/quan-tri/12");
    assert.ok(within(dau).getByText("K12"));
  } finally {
    restore();
  }
});

test("admin thì cổng vai CHO QUA — cả super_admin lẫn academic_admin", async () => {
  for (const roles of [["academic_admin"], ["super_admin"], ["trainer", "super_admin"]]) {
    const { restore } = stubNet({ roles, cohorts: [lop("12")], sessions: [buoi(1)] });
    try {
      await moBuoi("12", "1");
      await waitFor(() => assert.ok(screen.getByRole("button", { name: "Mở buổi ngay" })));
    } finally {
      // Dọn giữa các vòng: auto-cleanup chỉ chạy SAU mỗi test, nên ba lần render
      // trong cùng một test sẽ chồng cây DOM lên nhau.
      cleanup();
      restore();
    }
  }
});

test("lớp tự học ở quản trị vẫn giữ lịch, nút mở buổi và recording", async () => {
  const { restore } = stubNet({
    cohorts: [lop("12", { delivery_mode: "self_paced", self_paced_pace_days: 3 })],
    sessions: [
      buoi(1, {
        session_date: "2020-01-01T13:00:00.000Z",
        end_time: "2020-01-01T15:00:00.000Z",
      }),
      buoi(2, { session_date: "2999-01-01T13:00:00.000Z", end_time: "2999-01-01T15:00:00.000Z" }),
    ],
  });

  try {
    await moChiTiet("12");
    const session = await waitFor(() => screen.getAllByRole("listitem")[0]!);
    assert.match(session.textContent ?? "", /01\/01/);
    assert.match(session.textContent ?? "", /20:00/);
    assert.equal(session.querySelector("a")?.getAttribute("href"), "/quan-tri/12/buoi/1");
    cleanup();

    await moBuoi("12", "2");
    await waitFor(() => assert.ok(screen.getByRole("button", { name: "Mở buổi ngay" })));
    cleanup();

    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByText("Link YouTube (dùng khi không có bản ghi Zoom)")));
  } finally {
    cleanup();
    restore();
  }
});

test("S-30: /v1/me trả 5xx → màn LỖI có [Thử lại], KHÔNG phải màn 403, KHÔNG có nút mở buổi", async () => {
  const { restore } = stubNet({ meStatus: 500, cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    await moChiTiet("12");
    await waitFor(() => assert.ok(screen.getByText("Không tải được dữ liệu")));
    assert.ok(screen.getByText("Thử lại"));
    // Phải PHÂN BIỆT ĐƯỢC với S-03/S-29: không được nói "không có quyền".
    assert.equal(screen.queryAllByText(/không có quyền mở màn quản trị/i).length, 0);
    assert.equal(screen.queryAllByRole("button", { name: "Mở buổi ngay" }).length, 0);
  } finally {
    restore();
  }
});

// ── Nút mở buổi §5.3 / §5.4 ──────────────────────────────────────────────

test("nút CHỈ hiện ở buổi chưa mở — buổi đã mở thì không có, và nằm trong thẻ Phòng học", async () => {
  const { restore } = stubNet({
    cohorts: [lop("12")],
    sessions: [buoi(1, { is_released: true }), buoi(2)],
  });
  try {
    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    // Đếm, KHÔNG so element với `null`: `assert.equal(<DOM element>, null)` làm `node:assert` inspect một node
    // jsdom (trỏ vòng ra cả `document` lẫn `window`), nên khi test đỏ thì chuỗi diff phình tới mức treo máy.
    assert.equal(screen.queryAllByRole("button", { name: "Mở buổi ngay" }).length, 0);
    cleanup();

    await moBuoi("12", "2");
    await waitFor(() => assert.equal(screen.getAllByRole("button", { name: "Mở buổi ngay" }).length, 1));
    assert.ok(within(screen.getByRole("region", { name: "Phòng học" })).getByRole("button", { name: "Mở buổi ngay" }));
  } finally {
    cleanup();
    restore();
  }
});

test("S-07: hộp xác nhận nêu ĐÚNG tên buổi và tên lớp đang bấm", async () => {
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1), buoi(2)] });
  try {
    await moBuoi("12", "2");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi ngay" }));
    const hop = screen.getByRole("dialog", { name: "Xác nhận mở buổi" });
    assert.ok(within(hop).getByText(/Buổi 2 — Bài 2/));
    assert.ok(within(hop).getByText(/K12 · Lớp 12/));
    // Cửa MỘT CHIỀU — phải nói ra.
    assert.ok(within(hop).getByText(/Không có cách hoàn tác trên web/));
  } finally {
    restore();
  }
});

test("bấm [Huỷ] → KHÔNG gửi request nào", async () => {
  const { posts, restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    const nutMo = screen.getByRole("button", { name: "Mở buổi ngay" });
    await userEvent.click(nutMo);
    const hop = screen.getByRole("dialog", { name: "Xác nhận mở buổi" });
    assert.ok(hop.contains(document.activeElement), "mở hộp thì focus vào trong hộp");
    await userEvent.click(within(hop).getByRole("button", { name: "Huỷ" }));
    assert.equal(screen.queryAllByRole("dialog").length, 0);
    assert.ok(document.activeElement === nutMo, "đóng hộp thì focus về nút Mở buổi ngay");
    assert.deepEqual(posts, []);
  } finally {
    restore();
  }
});

test("S-05: xác nhận → gọi ĐÚNG endpoint release của ĐÚNG buổi, rồi TẢI LẠI từ server", async () => {
  const { posts, restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(7)] });
  try {
    await moBuoi("12", "7");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi ngay" }));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi" }));
    await waitFor(() => assert.ok(screen.getByText(/Đã mở buổi/)));
    assert.deepEqual(posts, ["/v1/cohort-sessions/7/release"]);
  } finally {
    restore();
  }
});

test("S-05 (vế TẢI LẠI): mở xong phải HỎI LẠI SERVER, không tự lật cờ ở client", async () => {
  // Vế "gọi đúng endpoint" đã có ở test trên. Vế này đo thứ KHÁC HẲN: sau khi mở,
  // màn phải đọc lại trạng thái TỪ SERVER.
  //
  // ⚠️ Đo bằng SỐ LƯỢT GỌI LẠI, không bằng "màn trông đúng". Client tự đặt
  // `is_released = true` cũng cho ra màn trông y hệt — và đó chính là dựng một sự
  // thật thứ hai bên cạnh sự thật của server (§5.3 bước 3). Mutation §7.1 #3 thay
  // `reload()` bằng đúng cú lật cờ đó và bộ test cũ VẪN XANH: cả 12 test A4 không
  // có cái nào nhìn tới lượt gọi lại.
  const { gets, restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(7)] });
  try {
    await moBuoi("12", "7");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    const truoc = gets.filter((u) => u.startsWith("/v1/staff/cohorts/")).length;
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi ngay" }));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi" }));
    await waitFor(() => assert.ok(screen.getByText(/Đã mở buổi/)));
    await waitFor(() =>
      assert.ok(
        gets.filter((u) => u.startsWith("/v1/staff/cohorts/")).length > truoc,
        "sau khi mở buổi, màn phải gọi lại R-39 để đọc trạng thái từ server",
      ),
    );
  } finally {
    restore();
  }
});

test("S-09: đang gửi thì bấm lần hai KHÔNG gửi request thứ hai", async () => {
  // Cửa MỘT CHIỀU, không có endpoint đóng lại (§1.2) — nhưng lý do khoá không
  // phải sợ backend hỏng (CAS đã idempotent). Lý do là hai lời gọi song song làm
  // người bấm không đọc được kết quả nào là thật.
  //
  // `holdRelease` giữ request TREO để cú bấm thứ hai rơi ĐÚNG lúc đang gửi. Không
  // giữ thì hộp xác nhận đã đóng trước khi bấm lần hai, và test xanh mà chẳng đo
  // gì — mutation §7.1 #5 (bỏ cờ khoá `dangGui`) sống sót y như bộ test cũ.
  const { posts, thaKhoa, restore } = stubNet({
    cohorts: [lop("12")],
    sessions: [buoi(7)],
    holdRelease: true,
  });
  try {
    await moBuoi("12", "7");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi ngay" }));
    const nutXacNhan = screen.getByRole("button", { name: "Mở buổi" });
    await userEvent.click(nutXacNhan);
    await waitFor(() => assert.equal(posts.length, 1));
    // Vẫn đang bay. Bấm lần hai.
    await userEvent.click(nutXacNhan);
    assert.equal(posts.length, 1, "bấm lần hai lúc đang gửi KHÔNG được sinh request thứ hai");
    await act(async () => {
      thaKhoa();
    });
  } finally {
    thaKhoa();
    restore();
  }
});

// ⚠️ BẢN TRƯỚC CỦA HAI TEST DƯỚI ĐÃ XANH TRONG KHI PROD HỎNG.
//
// Chúng để stub trả lời tức thì, nên lượt `reload()` sau lệnh ghi không tốn thời
// gian: `loading → ready` gộp vào cùng một lượt `act()` flush, React không commit
// khung `loading`, `ReleaseSessionButton` không bị unmount, và thông báo vẫn thấy
// được. Trên prod refetch tốn thời gian mạng thật ⇒ khung `loading` ĐƯỢC commit ⇒
// nhánh `loading` của màn chỉ render `<LoadingState />` ⇒ nút unmount ⇒ thông báo
// chết trước khi vẽ. Đo 2026-09-10: 0/120 mẫu trong 3 giây thấy câu 409.
//
// `holdReloadGets` dựng lại đúng độ trễ đó. Bỏ nó đi là test xanh trở lại mà
// chẳng đo gì — đó là lý do nó nằm trong bảng mutation §7.1.

test("S-06: 409 SESSION_ALREADY_RELEASED → thông báo TRUNG TÍNH sống qua CẢ lượt tải lại", async () => {
  // Fixture là trạng thái DB KHẢ THI: 409 nghĩa là buổi đã mở, nên lượt tải lại
  // PHẢI trả `is_released: true`. Chính cái đó gỡ `ReleaseSessionButton` khỏi cây
  // (`StaffSessionItem` chỉ vẽ `action` khi chưa mở) và là nguyên nhân thật của
  // lỗi S-06 đo trên prod.
  const { restore, thaTaiLai } = stubNet({
    cohorts: [lop("12")],
    sessions: [buoi(1)],
    sessionsSauPost: [buoi(1, { is_released: true })],
    release: [{ status: 409, code: "SESSION_ALREADY_RELEASED" }],
    holdReloadGets: true,
  });
  try {
    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi ngay" }));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi" }));

    // (a) Đang tải lại — câu phải có trước mắt người bấm.
    await waitFor(() =>
      assert.ok(screen.getByText(/đã được mở \(có thể do lịch tự động vừa chạy\)/i)),
    );
    assert.equal(screen.getByRole("status").className.includes("text-danger-ink"), false);

    // (b) ⚠️ VẾ QUYẾT ĐỊNH, và là chỗ bản test trước THIẾU HẲN: sau khi lượt tải
    // lại XONG. Lúc này buổi đã mở, nút đã bị gỡ — câu thông báo vẫn phải còn.
    await act(async () => { thaTaiLai(); });
    await waitFor(() => assert.equal(screen.queryAllByRole("button", { name: "Mở buổi ngay" }).length, 0));
    assert.ok(
      screen.getByText(/đã được mở \(có thể do lịch tự động vừa chạy\)/i),
      "câu 409 phải sống sót việc thẻ buổi mất nút",
    );
  } finally {
    thaTaiLai();
    restore();
  }
});

test("S-05 vế thông báo: 200 → câu thành công cũng sống qua CẢ lượt tải lại", async () => {
  const { restore, thaTaiLai, posts } = stubNet({
    cohorts: [lop("12")],
    sessions: [buoi(1)],
    sessionsSauPost: [buoi(1, { is_released: true })],
    release: [{ status: 200 }],
    holdReloadGets: true,
  });
  try {
    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi ngay" }));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi" }));
    await waitFor(() => assert.equal(posts.length, 1));
    await waitFor(() =>
      assert.ok(screen.getByText(/Đã mở buổi\. Học viên thấy link phòng học ngay bây giờ\./i)),
    );

    await act(async () => { thaTaiLai(); });
    await waitFor(() => assert.equal(screen.queryAllByRole("button", { name: "Mở buổi ngay" }).length, 0));
    assert.ok(
      screen.getByText(/Đã mở buổi\. Học viên thấy link phòng học ngay bây giờ\./i),
      "câu 200 phải sống sót việc thẻ buổi mất nút",
    );
    assert.equal(screen.getByRole("status").className.includes("text-danger-ink"), false);
  } finally {
    thaTaiLai();
    restore();
  }
});

test("S-05/S-06 vế cửa một chiều: lượt tải lại LỖI → vẫn phải thấy câu 'Đã mở buổi'", async () => {
  // Reviewer độc lập bắt (Claude opus, vòng 5): đây là ca TỆ NHẤT của cả lát A.
  // Buổi ĐÃ mở thật (POST 200), nhưng lượt tải lại trả 500 ⇒ màn thành ErrorState.
  // Nếu câu thông báo không sống ở nhánh `error` thì người vừa đi qua cửa MỘT
  // CHIỀU chỉ còn thấy màn lỗi — và tin là buổi CHƯA mở, rồi đi bấm tiếp chỗ khác.
  const { restore, posts } = stubNet({
    cohorts: [lop("12")],
    sessions: [buoi(1)],
    release: [{ status: 200 }],
    getStatusSauPost: 500,
  });
  try {
    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi ngay" }));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi" }));
    await waitFor(() => assert.equal(posts.length, 1));

    // Màn LỖI đã hiện — đúng, vì lượt tải lại thật sự hỏng.
    await waitFor(() => assert.ok(screen.getByText(/Không tải được dữ liệu/)));
    // …nhưng câu xác nhận buổi ĐÃ MỞ vẫn phải ở đó.
    assert.ok(
      screen.getByText(/Đã mở buổi\. Học viên thấy link phòng học ngay bây giờ\./i),
      "câu 200 phải sống sót cả nhánh màn LỖI — buổi đã mở thật, không được để người ta tưởng chưa",
    );
  } finally {
    restore();
  }
});

test("S-23: 404 SESSION_NOT_FOUND → lỗi THẬT, KHÁC HẲN ca 409", async () => {
  const { restore } = stubNet({
    cohorts: [lop("12")], sessions: [buoi(1)],
    release: [{ status: 404, code: "SESSION_NOT_FOUND" }],
  });
  try {
    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi ngay" }));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi" }));
    await waitFor(() => assert.ok(screen.getByText("Buổi này không còn tồn tại. Hãy tải lại danh sách.").closest('[role="alert"]')?.className.includes("text-danger-ink")));
    // PHẢI phân biệt được với 409.
    assert.equal(screen.queryAllByText(/lịch tự động vừa chạy/i).length, 0);
  } finally {
    restore();
  }
});

test("S-08: 5xx khi bấm → câu §6.3 + CÓ [Thử lại], và bấm [Thử lại] gửi LẠI thật", async () => {
  // Ba nhánh 409 / 404 / 5xx phải PHÂN BIỆT ĐƯỢC (§5.4 + S-06/S-23/S-08). Nhánh
  // này là nhánh DUY NHẤT bấm lại có nghĩa: hỏng ở phía hệ thống, không phải ở
  // việc người dùng vừa làm. Reviewer độc lập bắt: bản đầu gộp 5xx vào cùng một
  // dòng chữ đỏ với 404 và KHÔNG có [Thử lại] — lệch §6.3 lẫn S-08.
  const { posts, restore } = stubNet({
    cohorts: [lop("12")], sessions: [buoi(7)],
    // Lần 1 hỏng, lần 2 (sau khi bấm Thử lại) thành công.
    release: [{ status: 500 }, { status: 200 }],
  });
  try {
    await moBuoi("12", "7");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi ngay" }));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi" }));
    await waitFor(() => assert.ok(screen.getByText(/Lỗi từ hệ thống, không phải do anh\/chị/)));
    assert.equal(posts.length, 1);
    // Hộp xác nhận KHÔNG đóng: người bấm vẫn đang giữa hành động, câu cảnh báo
    // cửa một chiều phải còn trước mắt họ.
    assert.ok(screen.getByText(/Không có cách hoàn tác trên web/));

    // [Thử lại] phải GỬI LẠI THẬT, không chỉ xoá dòng chữ đỏ.
    await userEvent.click(screen.getByRole("button", { name: "Thử lại" }));
    await waitFor(() => assert.ok(screen.getByText(/Đã mở buổi/)));
    assert.deepEqual(posts, ["/v1/cohort-sessions/7/release", "/v1/cohort-sessions/7/release"]);
  } finally {
    restore();
  }
});

test("[Thử lại] CHỈ có ở nhánh 5xx — 409 và 404 bấm lại cũng vô nghĩa", async () => {
  // Vế còn lại của S-08: có nút ở đúng chỗ chưa đủ, phải KHÔNG có ở ba chỗ kia.
  for (const ca of [
    { ten: "409", release: [{ status: 409, code: "SESSION_ALREADY_RELEASED" }] },
    { ten: "404", release: [{ status: 404, code: "SESSION_NOT_FOUND" }] },
    { ten: "403", release: [{ status: 403 }] },
    // 401 nằm trong danh sách này vì đó là ca TỆ NHẤT nếu lọt: mời người ta bấm
    // lại một phiên đã hết hạn thì lần nào cũng 401. Reviewer bắt ở vòng 2 —
    // danh sách cũ chỉ có 409/404/403 nên regression đi lọt.
    { ten: "401", release: [{ status: 401 }] },
  ]) {
    const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1)], release: ca.release });
    try {
      await moBuoi("12", "1");
      await waitFor(() => assert.ok(screen.getByText(/K12/)));
      await userEvent.click(screen.getByRole("button", { name: "Mở buổi ngay" }));
      await userEvent.click(screen.getByRole("button", { name: "Mở buổi" }));
      // 401 KHÔNG dựng thông báo — nó điều hướng. Nên chờ theo "hết đường gửi"
      // (không còn nút nào `aria-busy`), không chờ theo `role="status"`.
      await waitFor(() => assert.equal(document.querySelectorAll('[aria-busy="true"]').length, 0));
      assert.equal(
        screen.queryAllByRole("button", { name: "Thử lại" }).length,
        0,
        `ca ${ca.ten}: bấm lại vẫn ra đúng kết quả đó, không được mời người ta bấm lại`,
      );
    } finally {
      restore();
      cleanup();
    }
  }
});

test("S-07 (vế lùi): R-16 KHÔNG thấy lớp mà R-39 trả buổi → hộp xác nhận nêu id LỚP, không phải id BUỔI", async () => {
  // Ca S-28 gặp đúng nút mở buổi. Bản đầu tự dựng nhãn lùi bằng `session.id` ⇒
  // hộp xác nhận nói "Lớp #7" trong khi lớp là 12 — nêu SAI lớp trên một cửa MỘT
  // CHIỀU, đúng thứ S-07 sinh ra để chặn. Nay nhãn do màn hình truyền xuống, một
  // nguồn duy nhất.
  const { restore } = stubNet({ cohorts: [], sessions: [buoi(7)] });
  try {
    await moBuoi("12", "7");
    await waitFor(() => assert.ok(screen.getByText(/Lớp #12/)));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi ngay" }));
    const hop = screen.getByRole("dialog", { name: "Xác nhận mở buổi" });
    assert.ok(within(hop).getByText(/Lớp #12/), "phải nêu id LỚP");
    assert.equal(within(hop).queryAllByText(/Lớp #7/).length, 0, "KHÔNG được nêu id buổi");
  } finally {
    restore();
  }
});

test("S-22: 403 khi bấm → nói về QUYỀN, và KHÔNG có nút Thử lại", async () => {
  const { restore } = stubNet({
    cohorts: [lop("12")], sessions: [buoi(1)], release: [{ status: 403, code: "FORBIDDEN" }],
  });
  try {
    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi ngay" }));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi" }));
    await waitFor(() => assert.ok(within(screen.getByRole("dialog", { name: "Xác nhận mở buổi" })).getByText(/không có quyền mở buổi/i)));
    assert.equal(screen.queryAllByText("Thử lại").length, 0);
    assert.equal(within(screen.getByRole("dialog")).getByRole("button", { name: "Mở buổi" }).hasAttribute("disabled"), true, "403: bấm lại vô nghĩa nên khoá nút");
  } finally {
    restore();
  }
});

test("§5.2 mục 1 ở LỆNH GHI: release trả 401 → về /dang-nhap, KHÔNG phải màn lỗi có [Thử lại]", async () => {
  // 401 thắng mọi nhánh khác — ở lệnh ghi cũng vậy, không chỉ ở lượt tải màn.
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(7)], release: [{ status: 401 }] });
  try {
    const calls = await moBuoi("12", "7");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi ngay" }));
    await userEvent.click(screen.getByRole("button", { name: "Mở buổi" }));
    await waitFor(() => assert.deepEqual(calls.replaced, ["/dang-nhap"]));
    assert.equal(screen.queryAllByRole("button", { name: "Thử lại" }).length, 0);
    assert.equal(screen.queryAllByText(/Lỗi từ hệ thống/).length, 0);
  } finally {
    restore();
  }
});

test("S-13: admin mở id không có thật → báo không tìm thấy lớp + lối về danh sách, KHÔNG màn lỗi, KHÔNG màn lớp", async () => {
  // R-39 trả 200 rỗng cho admin (guard bypass không kiểm lớp tồn tại).
  const { restore } = stubNet({ cohorts: [], sessions: [] });
  try {
    await moChiTiet("999999");
    await waitFor(() => assert.ok(screen.getByText("Không tìm thấy lớp này")));
    assert.equal(screen.getByRole("link", { name: "Về danh sách lớp" }).getAttribute("href"), "/quan-tri/lop");
    assert.equal(screen.queryAllByText("Không tải được dữ liệu").length, 0);
    assert.equal(screen.queryAllByText(/^Lớp #/).length, 0);
    assert.equal(screen.queryAllByText("Lớp này chưa có buổi học nào").length, 0);
    assert.equal(screen.queryAllByRole("tab").length, 0);
  } finally {
    restore();
  }
});

test("S-13b: lớp CÓ THẬT chưa xếp buổi → vẫn là màn lớp với câu rỗng về buổi, KHÔNG báo mất lớp", async () => {
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [] });
  try {
    await moChiTiet("12");
    await waitFor(() => assert.ok(screen.getByText("Lớp này chưa có buổi học nào")));
    assert.equal(screen.queryAllByText("Không tìm thấy lớp này").length, 0);
  } finally {
    restore();
  }
});

// ── D4 (Task 2): ô dán recording trên `/quan-tri` ──────────────────────────

test("D4: buổi ĐÃ kết thúc → hiện ô dán recording", async () => {
  const { restore } = stubNet({
    cohorts: [lop("12")],
    sessions: [
      buoi(1, { end_time: "2020-01-01T00:00:00.000Z", meeting_recording_id: null }),
    ],
  });
  try {
    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByText("Link YouTube (dùng khi không có bản ghi Zoom)")));
    assert.ok(
      within(screen.getByRole("region", { name: "Địa điểm" })).getByLabelText("Tên nơi học"),
      "buổi đã kết thúc vẫn sửa được địa điểm",
    );
  } finally {
    restore();
  }
});

test("D4: buổi CHƯA kết thúc → KHÔNG hiện ô dán recording", async () => {
  const { restore } = stubNet({
    cohorts: [lop("12")],
    sessions: [
      buoi(1, {
        session_date: "2999-01-01T13:00:00.000Z",
        end_time: "2999-01-01T15:00:00.000Z",
        meeting_recording_id: null,
        bai_tap_bat_buoc: true,
        co_bai_tap: false,
      }),
    ],
  });
  try {
    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    assert.equal(screen.queryAllByText("Link YouTube (dùng khi không có bản ghi Zoom)").length, 0);
  } finally {
    restore();
  }
});

test("A2: trang buổi quản trị gắn ô 'bài tập bắt buộc' cho buổi có bài tập, không gắn cho buổi không có", async () => {
  const { restore } = stubNet({
    cohorts: [lop("12")],
    sessions: [
      buoi(1, { co_bai_tap: true, bai_tap_bat_buoc: true }),
      buoi(2, { co_bai_tap: false }),
    ],
  });
  try {
    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByLabelText("Bài tập buổi này bắt buộc để cấp chứng nhận")));
    assert.equal(screen.getAllByLabelText("Bài tập buổi này bắt buộc để cấp chứng nhận").length, 1);
    assert.ok(within(screen.getByRole("region", { name: "Bài tập" })).getByLabelText("Bài tập buổi này bắt buộc để cấp chứng nhận"));
    cleanup();
    await moBuoi("12", "2");
    await waitFor(() => assert.ok(screen.getByLabelText("Hạn nộp (giờ Việt Nam)")));
    assert.equal(screen.queryAllByLabelText("Bài tập buổi này bắt buộc để cấp chứng nhận").length, 0);
  } finally {
    cleanup();
    restore();
  }
});

// ── Thẻ "Buổi học" · "Tài liệu Bé Thông" (`DC-redesign-phase4 §4.5`) ─────

async function moChiTietVoiUrl(cohortId: string, search: string) {
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <QuanTriCohortPage params={Promise.resolve({ cohortId })} />
      </Suspense>,
      `/quan-tri/${cohortId}`,
      search,
    );
  });
}

function panelCua(tenThe: string): HTMLElement {
  // Thẻ ở hàng có `role=tab`; thẻ trong "Thêm" chỉ có panel mang `aria-label`. `hidden: true` để đọc cả panel đang ẩn.
  const panel = screen.getAllByRole("tabpanel", { hidden: true }).find((el) => {
    const nhan = el.getAttribute("aria-label");
    const theo = el.getAttribute("aria-labelledby");
    return nhan === tenThe || (theo !== null && document.getElementById(theo)?.textContent === tenThe);
  });
  assert.ok(panel, `không thấy panel của thẻ ${tenThe}`);
  return panel;
}

test("§7.3: hàng thẻ quản trị = Buổi học · Nhân sự · Cài đặt + 'Thêm ▾' (Tài liệu Bé Thông, Khảo sát, Đã nhắn Bé Thông, Chứng nhận)", async () => {
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    await moChiTiet("12");
    await waitFor(() => assert.ok(screen.getByRole("tablist")));
    assert.deepEqual(screen.getAllByRole("tab").map((t) => t.textContent), ["Buổi học", "Nhân sự", "Cài đặt"]);
    const them = screen.getByRole("button", { name: /Thêm/ });
    assert.equal(them.getAttribute("aria-expanded"), "false");
    await act(async () => { await userEvent.click(them); });
    assert.deepEqual(
      screen.getAllByRole("menuitem").map((m) => m.textContent),
      ["Tài liệu Bé Thông", "Khảo sát", "Đã nhắn Bé Thông", "Chứng nhận"],
    );
  } finally {
    restore();
  }
});

test("§4.5: mặc định thẻ Buổi học được chọn, các panel khác bị ẩn", async () => {
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    await moChiTiet("12");
    await waitFor(() => assert.ok(screen.getByRole("tablist")));
    assert.equal(screen.getByRole("tab", { name: "Buổi học" }).getAttribute("aria-selected"), "true");
    assert.equal(screen.getByRole("tab", { name: "Nhân sự" }).getAttribute("aria-selected"), "false");
    assert.equal(panelCua("Buổi học").hidden, false);
    assert.equal(panelCua("Nhân sự").hidden, true);
    assert.equal(panelCua("Cài đặt").hidden, true);
    assert.equal(panelCua("Tài liệu Bé Thông").hidden, true);
    assert.equal(screen.queryAllByRole("button", { name: "Mở buổi ngay" }).length, 0, "nút mở buổi nằm ở trang buổi");
    assert.ok(screen.queryByRole("button", { name: "Tải lên" }) === null, "không được có: button");
  } finally {
    restore();
  }
});

test("§4.5: ?the=tai-lieu mở thẳng thẻ tài liệu (nằm trong 'Thêm'), nút Thêm sáng", async () => {
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    await moChiTietVoiUrl("12", "?the=tai-lieu");
    await waitFor(() => assert.ok(screen.getByRole("tablist")));
    assert.ok(screen.getAllByRole("tab").every((t) => t.getAttribute("aria-selected") === "false"), "không thẻ nào ở hàng được chọn");
    assert.match(screen.getByRole("button", { name: /Thêm/ }).className, /bg-surface-inverse/);
    assert.equal(panelCua("Buổi học").hidden, true);
    assert.equal(panelCua("Tài liệu Bé Thông").hidden, false);
    assert.ok(screen.queryByRole("button", { name: "Mở buổi ngay" }) === null, "không được có: button");
  } finally {
    restore();
  }
});

test("§4.5: ?the=nhan-su và ?the=cai-dat mở thẳng đúng thẻ", async () => {
  for (const [the, ten] of [["nhan-su", "Nhân sự"], ["cai-dat", "Cài đặt"]] as const) {
    const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1)] });
    try {
      await moChiTietVoiUrl("12", `?the=${the}`);
      await waitFor(() => assert.ok(screen.getByRole("tablist")));
      assert.equal(screen.getByRole("tab", { name: ten }).getAttribute("aria-selected"), "true", the);
      assert.equal(panelCua(ten).hidden, false, the);
      assert.equal(panelCua("Buổi học").hidden, true, the);
    } finally {
      restore();
      cleanup();
    }
  }
});

test("§4.5: ?the=<giá trị lạ> rơi về thẻ Buổi học", async () => {
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    await moChiTietVoiUrl("12", "?the=khong-co");
    await waitFor(() => assert.ok(screen.getByRole("tablist")));
    assert.equal(screen.getByRole("tab", { name: "Buổi học" }).getAttribute("aria-selected"), "true");
  } finally {
    restore();
  }
});

test("§4.5: bấm thẻ đổi panel + ghi ?the vào URL; về thẻ đầu thì xoá ?the", async () => {
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    window.history.replaceState(null, "", "/quan-tri/12");
    await moChiTiet("12");
    await waitFor(() => assert.ok(screen.getByRole("tablist")));
    const user = userEvent.setup();
    await act(async () => { await user.click(screen.getByRole("tab", { name: "Nhân sự" })); });
    assert.equal(panelCua("Nhân sự").hidden, false);
    assert.equal(panelCua("Buổi học").hidden, true);
    assert.equal(new URL(window.location.href).searchParams.get("the"), "nhan-su");
    await act(async () => { await user.click(screen.getByRole("tab", { name: "Buổi học" })); });
    assert.equal(panelCua("Buổi học").hidden, false);
    assert.equal(new URL(window.location.href).searchParams.has("the"), false);
  } finally {
    restore();
  }
});

test("§4.5: mũi tên phải/trái chuyển thẻ VÀ chuyển focus; chỉ thẻ chọn có tabIndex 0", async () => {
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    await moChiTiet("12");
    await waitFor(() => assert.ok(screen.getByRole("tablist")));
    const buoiHoc = screen.getByRole("tab", { name: "Buổi học" });
    const nhanSu = screen.getByRole("tab", { name: "Nhân sự" });
    assert.equal(buoiHoc.tabIndex, 0);
    assert.equal(nhanSu.tabIndex, -1);
    buoiHoc.focus();
    const user = userEvent.setup();
    await act(async () => { await user.keyboard("{ArrowRight}"); });
    assert.equal(document.activeElement, nhanSu);
    assert.equal(nhanSu.getAttribute("aria-selected"), "true");
    assert.equal(nhanSu.tabIndex, 0);
    await act(async () => { await user.keyboard("{ArrowLeft}"); });
    assert.equal(document.activeElement, buoiHoc);
    assert.equal(buoiHoc.getAttribute("aria-selected"), "true");
  } finally {
    restore();
  }
});

test("§4.5: Home/End về thẻ đầu/cuối của hàng và cập nhật ?the=", async () => {
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    await moChiTiet("12");
    await waitFor(() => assert.ok(screen.getByRole("tablist")));
    const thes = within(screen.getByRole("tablist")).getAllByRole("tab");
    const dau = thes[0]!;
    const cuoi = thes[thes.length - 1]!;
    dau.focus();
    const user = userEvent.setup();
    await act(async () => { await user.keyboard("{End}"); });
    assert.equal(document.activeElement, cuoi);
    assert.equal(cuoi.getAttribute("aria-selected"), "true");
    assert.ok(new URL(window.location.href).searchParams.has("the"));
    await act(async () => { await user.keyboard("{Home}"); });
    assert.equal(document.activeElement, dau);
    assert.equal(dau.getAttribute("aria-selected"), "true");
    assert.equal(new URL(window.location.href).searchParams.has("the"), false);
  } finally {
    restore();
  }
});

test("§7.3: nút 'Phân công nhân sự' của khối Thiếu nhân sự chuyển sang thẻ Nhân sự (?the=nhan-su) và đưa focus tới thẻ đó", async () => {
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1), buoi(2)] });
  try {
    window.history.replaceState(null, "", "/quan-tri/12");
    await moChiTiet("12");
    const nut = await waitFor(() => screen.getByRole("button", { name: "Phân công nhân sự" }));
    assert.ok(panelCua("Buổi học").contains(nut), "nút nằm ở thẻ Buổi học");
    await act(async () => { await userEvent.click(nut); });
    assert.equal(panelCua("Nhân sự").hidden, false);
    assert.equal(panelCua("Buổi học").hidden, true);
    assert.equal(screen.getByRole("tab", { name: "Nhân sự" }).getAttribute("aria-selected"), "true");
    assert.equal(new URL(window.location.href).searchParams.get("the"), "nhan-su");
    assert.equal(document.activeElement, screen.getByRole("tab", { name: "Nhân sự" }));
  } finally {
    restore();
  }
});

test("§4.5: màn 403 không có thanh thẻ", async () => {
  const { restore } = stubNet({ roles: ["trainer"], cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    await moChiTiet("12");
    await waitFor(() => assert.ok(screen.getByText("Tài khoản này không có quyền mở màn quản trị.")));
    assert.ok(screen.queryByRole("tablist") === null, "không được có: tablist");
  } finally {
    restore();
  }
});

// ── Tổng quan `/quan-tri` và ba trang gom (`SPEC-giao-dien-phase1 §7.1, §7.2`) ──────────

async function moQuanTri(search?: string) {
  await act(async () => {
    renderInShell(<QuanTriPage />, "/quan-tri", search);
  });
}

async function moHeThong() {
  await act(async () => {
    renderInShell(<QuanTriHeThongPage />, "/quan-tri/he-thong");
  });
}

async function moHocVien() {
  await act(async () => {
    renderInShell(<QuanTriHocVienPage />, "/quan-tri/hoc-vien");
  });
}

test("Tổng quan: thẻ đầu trang (eyebrow Quản trị · h1 Tổng quan), không còn hàng nút tắt lẫn hàng tab Tổng quan/Khoá học/Kiến thức chung", async () => {
  const { restore } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")] });
  try {
    await moQuanTri();
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 2, name: "Buổi trong 7 ngày tới" })));
    assert.equal(screen.queryAllByRole("tablist").length, 0, "không còn hàng tab");
    assert.equal(screen.queryAllByRole("tab").length, 0);
    for (const ten of ["Khoá học", "Kiến thức chung"]) assert.equal(screen.queryAllByRole("tab", { name: ten }).length, 0, ten);
    for (const ten of ["Nhóm Zalo", "Liên kết Zalo", "Lượt dùng Bé Thông"]) assert.equal(screen.queryAllByRole("link", { name: ten }).length, 0, `${ten}: nút tắt đã bỏ`);
    const h1s = screen.getAllByRole("heading", { level: 1 });
    assert.deepEqual(h1s.map((h) => h.textContent), ["Tổng quan"]);
    assert.ok(h1s[0]!.querySelector("svg") === null, "thẻ đầu trang không icon");
    const the = h1s[0]!.closest("section");
    assert.ok(the !== null);
    assert.ok(within(the).getByText("Quản trị"), "eyebrow");
    assert.deepEqual(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent), ["Cần chú ý", "Buổi trong 7 ngày tới", "Điểm danh 7 ngày qua"]);
    // Một h1 đứng trước mọi thẻ.
    const truoc = (el: Element) => (h1s[0]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    assert.equal(truoc(screen.getByRole("heading", { level: 2, name: "Cần chú ý" })), true);
  } finally {
    restore();
  }
});

test("Tổng quan: Cần chú ý có chip số cho học viên chưa gán lớp; rỗng ⇒ EmptyState; số đơn là chip", async () => {
  const overview = tongQuan({
    attention: {
      sessions_missing_venue: [], open_sessions_without_deadline: [], cohorts_without_documents: [],
      learners_without_class: { count: 3, sample: [{ user_id: "1", display_name: "Trần Văn Bình" }, { user_id: "2", display_name: "Mai" }] },
    },
  });
  const { restore } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")], overview, donWebsiteCanXuLy: 0 });
  try {
    await moQuanTri();
    const khung = await waitFor(() => screen.getByRole("region", { name: "Học viên chưa được gán lớp" }));
    assert.ok(within(khung).getByText("3 học viên"), "số trơ thành chip");
    assert.ok(within(khung).getByText("Trần Văn Bình · Mai"));
    assert.equal(within(khung).getByRole("link", { name: /Gán lớp/ }).getAttribute("href"), "/quan-tri/hoc-vien/chua-co-lop");
    const don = await waitFor(() => screen.getByRole("link", { name: /Đơn website cần xử lý/ }));
    assert.ok(within(don).getByText("0 đơn"));
    assert.equal(screen.queryAllByText("Không có việc cần chú ý").length, 0);
  } finally {
    restore();
  }
  cleanup();
  const rong = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")] });
  try {
    await moQuanTri();
    await waitFor(() => assert.equal(screen.getAllByText("Không có việc cần chú ý").length, 1));
    assert.equal(screen.queryAllByRole("heading", { level: 3 }).length, 0, "không dựng nhóm rỗng");
    assert.equal(screen.queryAllByRole("link", { name: /Gán lớp/ }).length, 0, "không có người chưa có lớp ⇒ không có lối vào Gán lớp");
  } finally {
    rong.restore();
  }
});

test("Tổng quan: người không phải quản trị vẫn vào cùng màn danh sách lớp + cổng vai (403), như /quan-tri/lop", async () => {
  const { restore } = stubNet({ roles: ["trainer"], cohorts: [lop("12")] });
  try {
    await moQuanTri();
    await waitFor(() => assert.ok(screen.getByText(/không có quyền mở màn quản trị/i)));
    assert.equal(screen.queryAllByRole("heading", { name: "Cần chú ý" }).length, 0);
  } finally {
    restore();
  }
});

test("/quan-tri/lop: thẻ đầu trang Lớp (eyebrow Quản trị, phụ đề đếm lớp) + mỗi lớp là link cả thẻ tới /quan-tri/<id>", async () => {
  const { restore } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12"), lop("13", { status: "enrollment_open" })] });
  try {
    await act(async () => { renderInShell(<QuanTriLopPage />, "/quan-tri/lop"); });
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "Lớp" })));
    const the = screen.getByRole("heading", { level: 1, name: "Lớp" }).closest("section");
    assert.ok(the !== null);
    assert.ok(within(the).getByText("Quản trị"));
    assert.ok(within(the).getByText("1 lớp đang học · 1 lớp đang mở đăng ký"));
    assert.deepEqual(
      screen.getAllByRole("link").map((a) => a.getAttribute("href")).filter((h) => /^\/quan-tri\/\d+$/.test(h ?? "")),
      ["/quan-tri/12", "/quan-tri/13"],
    );
  } finally {
    restore();
  }
});

test("/quan-tri/lop: không phải quản trị ⇒ cổng vai 403, không có danh sách lớp", async () => {
  const { restore } = stubNet({ roles: ["trainer"], cohorts: [lop("12")] });
  try {
    await act(async () => { renderInShell(<QuanTriLopPage />, "/quan-tri/lop"); });
    await waitFor(() => assert.ok(screen.getByText(/không có quyền mở màn quản trị/i)));
    assert.equal(screen.queryAllByRole("link", { name: /Lớp 12/ }).length, 0);
  } finally {
    restore();
  }
});

test("/quan-tri/hoc-vien: thẻ đầu trang + ba thẻ bấm được cả thẻ tới Đơn website, Học viên chưa có lớp và Liên kết Zalo, vùng chạm ≥44px", async () => {
  for (const roles of [["academic_admin"], ["super_admin"]]) {
    const { restore } = stubNet({ roles, cohorts: [lop("12")] });
    try {
      await moHocVien();
      await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "Học viên" })));
      const don = screen.getByRole("link", { name: /^Đơn website/ });
      assert.equal(don.getAttribute("href"), "/quan-tri/don-website", roles.join(","));
      const zalo = screen.getByRole("link", { name: /^Liên kết Zalo/ });
      assert.equal(zalo.getAttribute("href"), "/quan-tri/zalo", roles.join(","));
      const chuaCoLop = screen.getByRole("link", { name: /^Học viên chưa có lớp/ });
      assert.equal(chuaCoLop.getAttribute("href"), "/quan-tri/hoc-vien/chua-co-lop", roles.join(","));
      for (const a of [don, chuaCoLop, zalo]) assert.ok(a.className.split(/\s+/).includes("min-h-11"), a.className);
      assert.ok(don.closest('[data-variant="thuong"]') !== null, "cả thẻ là một link trong Card");
    } finally {
      restore();
      cleanup();
    }
  }
});

/** Link của ba thẻ trên `/quan-tri/hoc-vien`, theo thứ tự trên trang. */
function baTheHocVien() {
  return [/^Đơn website/, /^Học viên chưa có lớp/, /^Liên kết Zalo/].map((name) => screen.getByRole("link", { name }));
}

test("/quan-tri/hoc-vien: mỗi thẻ ghi số việc đang chờ bằng chữ (số + danh từ), chip nằm trong link; một lời gọi R-52", async () => {
  const { restore, soDem } = stubNet({
    roles: ["academic_admin"],
    soDemHocVien: { website_orders_needs_review: 2, learners_without_class: 3, zalo_link_requests_pending: 1 },
  });
  try {
    await moHocVien();
    await waitFor(() => assert.ok(screen.getByText("2 đơn cần xử lý")));
    const [don, chuaCoLop, zalo] = baTheHocVien();
    assert.ok(within(don!).getByText("2 đơn cần xử lý"));
    assert.ok(within(chuaCoLop!).getByText("3 học viên chưa có lớp"));
    assert.ok(within(zalo!).getByText("1 yêu cầu chờ duyệt"));
    for (const chip of ["2 đơn cần xử lý", "3 học viên chưa có lớp", "1 yêu cầu chờ duyệt"]) {
      assert.ok(screen.getByText(chip).className.includes("bg-warning-fill"), `${chip}: có việc ⇒ tone warning`);
    }
    assert.equal(chuaCoLop!.getAttribute("href"), "/quan-tri/hoc-vien/chua-co-lop");
    assert.deepEqual(soDem, ["/v1/admin/learner-hub-counts"]);
  } finally {
    restore();
    cleanup();
  }
});

test("/quan-tri/hoc-vien: 0 việc ⇒ ghi rõ \"Không có …\", tone neutral, không có chữ số", async () => {
  const { restore } = stubNet({ roles: ["super_admin"] });
  try {
    await moHocVien();
    await waitFor(() => assert.ok(screen.getByText("Không có đơn cần xử lý")));
    const [don, chuaCoLop, zalo] = baTheHocVien();
    assert.ok(within(don!).getByText("Không có đơn cần xử lý"));
    assert.ok(within(chuaCoLop!).getByText("Không có học viên chưa có lớp"));
    assert.ok(within(zalo!).getByText("Không có yêu cầu chờ duyệt"));
    for (const a of [don!, chuaCoLop!, zalo!]) assert.doesNotMatch(a.textContent ?? "", /\d/);
    assert.ok(screen.getByText("Không có đơn cần xử lý").className.includes("bg-muted"));
  } finally {
    restore();
    cleanup();
  }
});

test("/quan-tri/hoc-vien: lỗi đếm ⇒ chip \"Chưa tải được số\" trên cả ba thẻ, không số nào, link vẫn dẫn đúng trang", async () => {
  const { restore } = stubNet({ roles: ["academic_admin"], soDemHocVien: null });
  try {
    await moHocVien();
    await waitFor(() => assert.equal(screen.getAllByText("Chưa tải được số").length, 3));
    const hrefs = baTheHocVien().map((a) => {
      assert.ok(within(a).getByText("Chưa tải được số"));
      assert.doesNotMatch(a.textContent ?? "", /\d/);
      return a.getAttribute("href");
    });
    assert.deepEqual(hrefs, ["/quan-tri/don-website", "/quan-tri/hoc-vien/chua-co-lop", "/quan-tri/zalo"]);
  } finally {
    restore();
    cleanup();
  }
});

test("/quan-tri/hoc-vien: đang đếm ⇒ chip \"Đang tải…\" giữ chỗ trên cả ba thẻ, thẻ đã bấm được", async () => {
  const { restore } = stubNet({ roles: ["academic_admin"], soDemHocVien: "treo" });
  try {
    await moHocVien();
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "Học viên" })));
    const the = baTheHocVien();
    for (const a of the) assert.ok(within(a).getByText("Đang tải…"));
    assert.equal(the[0]!.getAttribute("href"), "/quan-tri/don-website");
  } finally {
    restore();
    cleanup();
  }
});

test("/quan-tri/hoc-vien và /quan-tri/he-thong: không phải quản trị ⇒ 403, không có link tới trang con", async () => {
  for (const mo of [moHocVien, moHeThong]) {
    const { restore, khoaHoc, kienThucChung, soDem } = stubNet({ roles: ["trainer"], cohorts: [lop("12")] });
    try {
      await mo();
      await waitFor(() => assert.ok(screen.getByText(/không có quyền mở màn quản trị/i)));
      assert.equal(screen.queryAllByRole("link", { name: /Liên kết Zalo|Đơn website|Học viên chưa có lớp|Nhóm Zalo|Lượt dùng/ }).length, 0);
      assert.deepEqual(khoaHoc, []);
      assert.deepEqual(kienThucChung, []);
      assert.deepEqual(soDem, [], "không phải quản trị ⇒ không gọi R-52");
    } finally {
      restore();
      cleanup();
    }
  }
});

test("/quan-tri/he-thong: Nhóm Zalo và Lượt dùng Bé Thông là thẻ link; không còn chữ 'Usage agy'", async () => {
  const { restore } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")] });
  try {
    await moHeThong();
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "Hệ thống" })));
    assert.equal(screen.getByRole("link", { name: /^Nhóm Zalo/ }).getAttribute("href"), "/quan-tri/nhom-zalo");
    assert.equal(screen.getByRole("link", { name: /^Lượt dùng Bé Thông/ }).getAttribute("href"), "/quan-tri/usage-agy");
    assert.equal(/usage agy/i.test(document.body.textContent ?? ""), false);
  } finally {
    restore();
  }
});

test("/quan-tri/he-thong: dời nguyên hai khối Khoá học và Kiến thức chung vào trang (thẻ, không tab)", async () => {
  const { restore, khoaHoc, kienThucChung } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")] });
  try {
    await moHeThong();
    await waitFor(() => assert.ok(screen.getByRole("switch", { name: "Khoá Nâng Cao" })));
    await waitFor(() => assert.ok(screen.getByText("Quy chế học viên")));
    assert.ok(screen.getByRole("heading", { level: 2, name: "Khoá học và lớp" }));
    assert.ok(screen.getByRole("heading", { level: 2, name: "Kiến thức chung (mọi khoá)" }));
    assert.equal(screen.queryAllByRole("tablist").length, 0);
    assert.ok(khoaHoc.some((c) => c.startsWith("GET /v1/admin/courses")));
    assert.ok(kienThucChung.includes("GET /v1/admin/knowledge-documents"));
  } finally {
    restore();
  }
});

test("Tổng quan lỗi không chặn trang Hệ thống: ErrorState nằm trong thẻ Cần chú ý, còn Khoá học vẫn tải ở /quan-tri/he-thong", async () => {
  const { restore } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")], overviewStatus: 500 });
  try {
    await moQuanTri();
    await waitFor(() => assert.ok(screen.getByRole("alert")));
    const the = screen.getByRole("heading", { level: 2, name: "Cần chú ý" }).closest("section");
    assert.ok(the !== null && within(the).getByRole("alert") !== null, "lỗi nằm trong thẻ");
  } finally {
    restore();
  }
  cleanup();
  const khac = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")], overviewStatus: 500 });
  try {
    await moHeThong();
    await waitFor(() => assert.ok(screen.getByText("Khoá Nâng Cao")));
  } finally {
    khac.restore();
  }
});

// ── "Buổi trong 7 ngày tới": trần 8 buổi + số đếm khớp danh sách (QA 03/10) ──────────

function buoiSap(i: number, cohortId: string) {
  // Giờ bắt đầu cách nhau 1 giờ theo i; mảng truyền vào cố ý đảo thứ tự để test việc sắp.
  return {
    id: `s${i}`, cohort_id: cohortId, cohort_code: `K${cohortId}`,
    session_date: new Date(Date.UTC(2026, 9, 5, i)).toISOString(), lesson_title: `Bài sắp ${i}`,
  };
}

function dongBuoiSapToi(): HTMLElement[] {
  const section = screen.getByRole("region", { name: "Buổi trong 7 ngày tới" });
  return within(section).queryAllByRole("link");
}

test("Buổi trong 7 ngày tới: 9 buổi ⇒ thấy 8 buổi sớm nhất + 'Xem thêm (1)'; bấm ⇒ thấy đủ 9, nút biến mất", async () => {
  const sessions = Array.from({ length: 9 }, (_, i) => buoiSap(9 - i, String(20 + (i % 3))));
  const { restore } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")], overview: tongQuan({ upcoming_sessions: sessions }) });
  try {
    await moQuanTri();
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Buổi trong 7 ngày tới" })));
    const truoc = dongBuoiSapToi();
    assert.equal(truoc.length, 8);
    assert.deepEqual(truoc.map((a) => /Bài sắp (\d+)/.exec(a.textContent ?? "")?.[1]), ["1", "2", "3", "4", "5", "6", "7", "8"]);
    const nut = screen.getByRole("button", { name: "Xem thêm (1)" });
    await act(async () => { await userEvent.click(nut); });
    const sau = dongBuoiSapToi();
    assert.equal(sau.length, 9);
    assert.equal(screen.queryByRole("button", { name: /Xem thêm/ }) === null, true, "hết buổi ẩn thì không còn nút");
    assert.equal(document.activeElement === sau[8], true, "focus chuyển tới buổi vừa hiện");
  } finally {
    restore();
  }
});

test("Buổi trong 7 ngày tới: đúng 8 buổi ⇒ thấy đủ 8, không có nút 'Xem thêm'", async () => {
  const sessions = Array.from({ length: 8 }, (_, i) => buoiSap(i, "20"));
  const { restore } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")], overview: tongQuan({ upcoming_sessions: sessions }) });
  try {
    await moQuanTri();
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Buổi trong 7 ngày tới" })));
    assert.equal(dongBuoiSapToi().length, 8);
    assert.equal(screen.queryByRole("button", { name: /Xem thêm/ }) === null, true, "≤ 8 buổi thì không có nút");
  } finally {
    restore();
  }
});

test("Buổi trong 7 ngày tới: số đếm là số buổi và số lớp CÓ buổi trong danh sách, không phải số lớp đang chạy", async () => {
  // 3 buổi của 2 lớp (lớp 20 có 2 buổi); running_cohorts có 4 lớp — con số cũ "4 lớp" là sai thứ.
  const lopDangChay = (id: string) => ({
    id, code: `K${id}`, title: `Lớp ${id}`, course_title: "Khoá", delivery_mode: "live",
    status: "in_progress", capacity: 30, active_enrollments: 1,
  });
  const { restore } = stubNet({
    roles: ["academic_admin"], cohorts: [lop("12")],
    overview: tongQuan({
      running_cohorts: ["20", "21", "22", "23"].map(lopDangChay),
      upcoming_sessions: [buoiSap(1, "20"), buoiSap(2, "20"), buoiSap(3, "21")],
    }),
  });
  try {
    await moQuanTri();
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Buổi trong 7 ngày tới" })));
    const section = screen.getByRole("region", { name: "Buổi trong 7 ngày tới" });
    assert.equal(dongBuoiSapToi().length, 3);
    assert.ok(within(section).getByText("3 buổi · 2 lớp trong 7 ngày tới"));
    assert.equal(within(section).queryByText(/4 lớp/) === null, true, "không được hiện số lớp đang chạy ở đây");
  } finally {
    restore();
  }
});

test("Buổi trong 7 ngày tới: rỗng ⇒ EmptyState 'Không có buổi nào trong 7 ngày tới'", async () => {
  const { restore } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")] });
  try {
    await moQuanTri();
    const section = await waitFor(() => screen.getByRole("region", { name: "Buổi trong 7 ngày tới" }));
    assert.ok(within(section).getByText("Không có buổi nào trong 7 ngày tới"));
  } finally {
    restore();
  }
});

test("Cây khoá học: mỗi khoá liệt kê đúng lớp của nó, lớp link tới trang lớp; khoá không lớp ghi 'Chưa có lớp nào.'", async () => {
  const lopCuaKhoa = (id: string, code: string, status: string, enrolled: number) => ({
    id, code, title: `Lớp ${code}`, status, delivery_mode: "live", capacity: 30, enrolled_count: enrolled,
  });
  const khoaHocList = [
    { id: "1", title: "Hưng Nghiệp Cùng AI", cohorts: [lopCuaKhoa("7", "C7", "in_progress", 18), lopCuaKhoa("8", "C8", "upcoming", 5)] },
    { id: "2", title: "AI văn phòng", cohorts: [] },
    { id: "3", title: "Khoá Ba", cohorts: [lopCuaKhoa("9", "C9", "in_progress", 2)] },
  ];
  const { restore } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")], khoaHocList });
  try {
    await moHeThong();
    await waitFor(() => assert.ok(screen.getByRole("list", { name: "Lớp của khoá Hưng Nghiệp Cùng AI" })));
    const lopKhoa1 = screen.getByRole("list", { name: "Lớp của khoá Hưng Nghiệp Cùng AI" });
    const links = within(lopKhoa1).getAllByRole("link");
    assert.deepEqual(links.map((a) => a.getAttribute("href")), ["/quan-tri/7", "/quan-tri/8"]);
    assert.ok(links[0]?.textContent?.includes("18/30"));
    assert.ok(links[1]?.textContent?.includes("5/30"));
    assert.equal(within(lopKhoa1).queryAllByText(/C9/).length, 0);
    const lopKhoa3 = screen.getByRole("list", { name: "Lớp của khoá Khoá Ba" });
    assert.deepEqual(within(lopKhoa3).getAllByRole("link").map((a) => a.getAttribute("href")), ["/quan-tri/9"]);
    assert.equal(screen.queryAllByRole("list", { name: "Lớp của khoá AI văn phòng" }).length, 0);
    assert.equal(screen.getAllByText("Chưa có lớp nào.").length, 1);
  } finally {
    restore();
  }
});

test("Q3: Kiến thức chung ở /quan-tri/he-thong, danh sách lấy từ /v1/admin/knowledge-documents", async () => {
  const { restore, kienThucChung } = stubNet({ roles: ["super_admin"], cohorts: [lop("12")] });
  try {
    await moHeThong();
    await waitFor(() => assert.ok(screen.getByText("Quy chế học viên")));
    assert.ok(screen.getByRole("heading", { name: "Kiến thức chung (mọi khoá)" }));
    assert.ok(kienThucChung.includes("GET /v1/admin/knowledge-documents"));
  } finally {
    restore();
  }
});

test("Q1: tải lên ở thẻ Kiến thức chung đi đúng ba bước của route global", async () => {
  const { restore, kienThucChung } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")] });
  try {
    await moHeThong();
    await waitFor(() => assert.ok(screen.getByText("Quy chế học viên")));
    const the = screen.getByRole("region", { name: "Kiến thức chung (mọi khoá)" });
    await act(async () => {
      await userEvent.upload(within(the).getByLabelText(/Chọn tệp/), new File(["%PDF"], "So tay.pdf", { type: "application/pdf" }));
    });
    await act(async () => { await userEvent.click(within(the).getByRole("button", { name: "Tải lên" })); });
    await waitFor(() => assert.ok(screen.getByText(/Đã tải lên “So tay”/)));
    assert.ok(kienThucChung.includes("POST /v1/admin/knowledge-documents/upload-url"));
    assert.ok(kienThucChung.includes("POST /v1/admin/knowledge-documents"));
  } finally {
    restore();
  }
});

// ── Khối "Khoá học" ở /quan-tri/he-thong (`.ai/DC-khoa-hoc-danh-muc.md` §5) ─────────

test("Khoá học: công tắc bật ⇒ PATCH đúng course, aria-checked đổi theo server", async () => {
  const { restore, khoaHoc } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")] });
  try {
    await moHeThong();
    await waitFor(() => assert.ok(screen.getByRole("switch", { name: "Khoá Nâng Cao" })));
    const sw = screen.getByRole("switch", { name: "Khoá Nâng Cao" });
    assert.equal(sw.getAttribute("aria-checked"), "false");
    await act(async () => { await userEvent.click(sw); });
    await waitFor(() => assert.equal(screen.getByRole("switch", { name: "Khoá Nâng Cao" }).getAttribute("aria-checked"), "true"));
    assert.ok(khoaHoc.includes("PATCH /v1/admin/courses/2/danh-muc"));
  } finally {
    restore();
  }
});

test("Khoá học: liệt kê mọi course, kể cả course thứ 21 ngoài một trang mặc định 20", async () => {
  const khoaHocList = Array.from({ length: 21 }, (_, i) => ({ id: String(i + 1), title: `Khoá số ${i + 1}` }));
  const { restore } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")], khoaHocList });
  try {
    await moHeThong();
    await waitFor(() => assert.ok(screen.getByRole("switch", { name: "Khoá số 1" })));
    await waitFor(() => assert.ok(screen.getByRole("switch", { name: "Khoá số 21" })));
    assert.equal(screen.getAllByRole("switch").length, 21);
  } finally {
    restore();
  }
});

test("Khoá học: PATCH lỗi ⇒ báo lỗi, công tắc giữ trạng thái cũ", async () => {
  const { restore } = stubNet({ roles: ["super_admin"], cohorts: [lop("12")], patchKhoaHoc: 500 });
  try {
    await moHeThong();
    await waitFor(() => assert.ok(screen.getByRole("switch", { name: "Khoá Nâng Cao" })));
    await act(async () => { await userEvent.click(screen.getByRole("switch", { name: "Khoá Nâng Cao" })); });
    await waitFor(() => assert.ok(screen.getByText("Chưa lưu được — thử lại.")));
    assert.equal(screen.getByRole("switch", { name: "Khoá Nâng Cao" }).getAttribute("aria-checked"), "false");
  } finally {
    restore();
  }
});

// ── Hàng "Đơn website cần xử lý" trong thẻ Cần chú ý (`.ai/DR-website-orders-needs-review.md` §4) ──

test("Đơn website: quản trị thấy số đơn cần xử lý, hàng dẫn tới /quan-tri/don-website", async () => {
  const { restore, donWebsite } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")], donWebsiteCanXuLy: 3 });
  try {
    await moQuanTri();
    const link = await waitFor(() => screen.getByRole("link", { name: /Đơn website cần xử lý\s*3 đơn/ }));
    assert.equal(link.getAttribute("href"), "/quan-tri/don-website");
    assert.deepEqual(donWebsite, ["GET /v1/admin/website-orders/summary"]);
    const the = screen.getByRole("heading", { level: 2, name: "Cần chú ý" }).closest("section");
    assert.ok(the !== null && the.contains(link), "hàng nằm trong thẻ Cần chú ý");
  } finally {
    restore();
  }
});

test("Đơn website: lỗi tải số đơn vẫn giữ hàng và lối vào danh sách", async () => {
  const { restore } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")], donWebsiteCanXuLy: null });
  try {
    await moQuanTri();
    const link = await waitFor(() => screen.getByRole("link", { name: /Đơn website cần xử lý\s*Chưa tải được số đơn/ }));
    assert.equal(link.getAttribute("href"), "/quan-tri/don-website");
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 2, name: "Buổi trong 7 ngày tới" })));
  } finally {
    restore();
  }
});

test("Đơn website: không phải quản trị ⇒ không có hàng, không gọi route đơn website", async () => {
  const { restore, donWebsite } = stubNet({ roles: ["trainer"], cohorts: [lop("12")], donWebsiteCanXuLy: 3 });
  try {
    await moQuanTri();
    await waitFor(() => assert.ok(screen.getByText(/không có quyền mở màn quản trị/i)));
    assert.equal(screen.queryAllByRole("link", { name: /Đơn website/ }).length, 0);
    assert.deepEqual(donWebsite, []);
  } finally {
    restore();
  }
});

// ── Công cụ buổi thu gọn trên /quan-tri/[id] ─────────────────────────────

test("trang buổi quản trị: chọn nhân sự, địa điểm, check-in, hạn nộp, bài tập bắt buộc, ghi hình — mỗi thứ trong thẻ của nó; nút [Mở buổi ngay] ở thẻ Phòng học", async () => {
  const { restore } = stubNet({
    cohorts: [lop("12")],
    sessions: [buoi(1, { end_time: "2020-01-01T00:00:00.000Z", co_bai_tap: true }), buoi(2, { session_date: "2999-01-01T13:00:00.000Z", end_time: "2999-01-01T15:00:00.000Z", co_bai_tap: true })],
  });
  try {
    await moBuoi("12", "2");
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1 })));
    assert.deepEqual(
      within(document.querySelector("main") as HTMLElement).getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
      ["Điểm danh", "Phòng học", "Nhân sự buổi", "Địa điểm", "Check-in", "Bài tập", "Ghi hình"],
    );
    assert.ok(within(screen.getByRole("region", { name: "Phòng học" })).getByRole("button", { name: "Mở buổi ngay" }));
    // Ô chọn nhân sự (đang tải roster hoặc đã có) nằm trong thẻ Nhân sự buổi.
    const nhanSu = screen.getByRole("region", { name: "Nhân sự buổi" });
    await waitFor(() => assert.equal(within(nhanSu).getAllByRole("button", { name: /^(Giảng viên chính|Trợ giảng|Kỹ thuật) buổi \d+$/ }).length, 3));
    assert.ok(within(screen.getByRole("region", { name: "Địa điểm" })).getByLabelText("Tên nơi học"));
    assert.ok(within(screen.getByRole("region", { name: "Check-in" })).getByRole("button", { name: /Mở check-in/ }));
    const baiTap = screen.getByRole("region", { name: "Bài tập" });
    assert.ok(within(baiTap).getByLabelText("Hạn nộp (giờ Việt Nam)"));
    assert.ok(within(baiTap).getByLabelText("Bài tập buổi này bắt buộc để cấp chứng nhận"));
    assert.ok(within(screen.getByRole("region", { name: "Ghi hình" })).getByText("Buổi này chưa kết thúc — chưa dán được recording."));
    cleanup();

    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByText("Link YouTube (dùng khi không có bản ghi Zoom)")));
    assert.ok(within(screen.getByRole("region", { name: "Chương của bản ghi" })).getByText("Link YouTube (dùng khi không có bản ghi Zoom)"));
    assert.equal(screen.queryAllByRole("region", { name: "Check-in" }).length, 0);
  } finally {
    cleanup();
    restore();
  }
});

test("đầu trang quản trị: mỗi trang gom có đúng một h1 trong một thẻ, tiêu đề thẻ là h2", async () => {
  for (const [mo, h1Ten] of [[moQuanTri, "Tổng quan"], [moHocVien, "Học viên"], [moHeThong, "Hệ thống"]] as const) {
    const { restore } = stubNet({ roles: ["academic_admin"], cohorts: [lop("12")] });
    try {
      await mo();
      await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: h1Ten })));
      assert.equal(document.querySelectorAll("h1").length, 1, `${h1Ten}: số <h1> trong DOM`);
      assert.equal(document.querySelector("h1")!.closest('[data-variant="thuong"]') !== null, true, `${h1Ten}: h1 nằm trong Card Thường`);
      assert.equal(document.querySelector("h1 svg"), null, `${h1Ten}: không icon`);
    } finally {
      cleanup();
      restore();
    }
  }
});

// ── Cờ hỏi Bé Thông + hạn nộp từng buổi (`.ai/DC-co-hoi-be-thong-va-han-nop-bai.md` QĐ7) ──

test("màn /quan-tri/[id]: công tắc đúng giá trị R-16; trang buổi: ô hạn nộp ở MỌI buổi (kể cả buổi đã mở), hiện hạn theo giờ VN", async () => {
  cleanup();
  const { restore } = stubNet({
    cohorts: [lop("12", { cho_phep_hoi_be_thong: false })],
    sessions: [
      buoi(1, { is_released: true, status: "completed", assignment_deadline: "2026-09-16T16:59:00.000Z" }),
      buoi(2),
    ],
  });
  try {
    await moChiTiet("12");
    // Công tắc nằm ở thẻ Cài đặt (đang ẩn, vẫn có trong DOM); mở thẻ rồi đọc.
    await waitFor(() => assert.ok(screen.getByRole("tab", { name: "Cài đặt" })));
    await act(async () => { await userEvent.click(screen.getByRole("tab", { name: "Cài đặt" })); });
    await waitFor(() => assert.ok(screen.getByRole("switch", { name: "Cho phép học viên hỏi Bé Thông" })));
    assert.equal(screen.getByRole("switch").getAttribute("aria-checked"), "false");
    cleanup();

    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByLabelText("Hạn nộp (giờ Việt Nam)")));
    assert.equal((screen.getByLabelText("Hạn nộp (giờ Việt Nam)") as HTMLInputElement).value, "2026-09-16T23:59");
    cleanup();

    await moBuoi("12", "2");
    await waitFor(() => assert.ok(screen.getByLabelText("Hạn nộp (giờ Việt Nam)")));
    assert.equal((screen.getByLabelText("Hạn nộp (giờ Việt Nam)") as HTMLInputElement).value, "");
  } finally {
    restore();
    cleanup();
  }
});

test("màn /quan-tri/[id]: R-16 chưa có trường cờ (API cũ) ⇒ không vẽ công tắc", async () => {
  cleanup();
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1)] });
  try {
    await moChiTiet("12");
    await waitFor(() => assert.ok(screen.getByRole("tab", { name: "Cài đặt" })));
    assert.equal(screen.queryAllByRole("switch", { hidden: true }).length, 0, "tính cả thẻ Cài đặt đang ẩn");
  } finally {
    restore();
    cleanup();
  }
});

// ── P1-D: danh sách buổi / danh sách lớp dùng chung với giảng viên ──

test("P1-D/P1-E: /quan-tri/[id] dùng chung hai thẻ buổi (Dòng buổi là link); khối Thiếu nhân sự có nút 'Phân công nhân sự' (không có câu 'Quản trị phân công…'); ô phân công và nút mở buổi không còn trong danh sách", async () => {
  const { restore } = stubNet({
    cohorts: [lop("12")],
    sessions: [buoi(1), buoi(2, { session_date: "2999-01-01T13:00:00.000Z", end_time: "2999-01-01T15:00:00.000Z" })],
  });
  try {
    await moChiTiet("12");
    const daDienRa = await waitFor(() => screen.getByRole("region", { name: "Đã diễn ra" }));
    const sapToi = screen.getByRole("region", { name: "Sắp tới" });
    assert.deepEqual(within(daDienRa).getAllByRole("listitem").map((li) => li.querySelector("a")?.getAttribute("href")), ["/quan-tri/12/buoi/1"]);
    assert.deepEqual(within(sapToi).getAllByRole("listitem").map((li) => li.querySelector("a")?.getAttribute("href")), ["/quan-tri/12/buoi/2"]);
    assert.equal(screen.queryAllByRole("button", { name: "Mở buổi ngay" }).length, 0, "nút mở buổi nằm ở trang buổi");
    assert.equal(screen.queryAllByLabelText("Hạn nộp (giờ Việt Nam)").length, 0, "ô hạn nộp nằm ở trang buổi");
    assert.equal(screen.queryAllByLabelText("Tên nơi học").length, 0, "form địa điểm nằm ở trang buổi");
    assert.ok(document.querySelector("main li details") === null, "không còn khối công cụ trong từng buổi");
    const thieu = screen.getByRole("region", { name: "Thiếu nhân sự" });
    assert.ok(within(thieu).getByText("Cả 2 buổi chưa có Giảng viên chính và Trợ giảng."));
    assert.ok(within(thieu).queryByText(/Quản trị phân công ở trang lớp/) === null, "đây chính là trang Quản trị");
    assert.match(within(thieu).getByRole("button", { name: "Phân công nhân sự" }).className, /\bsm:w-auto\b/, "nút cỡ lg từ sm không kéo rộng cả thẻ");
    assert.equal(screen.queryAllByText(/^Thiếu (Giảng viên chính|Trợ giảng)$/).length, 0, "không chip lặp ở từng buổi");
    assert.equal(screen.queryAllByLabelText(/Giảng viên chính buổi \d/).length, 0, "ô phân công nằm ở thẻ Nhân sự, Bước 2");
  } finally {
    restore();
  }
});

test("P1-E: thẻ đầu trang /quan-tri/[id] — ← Lớp · mã lớp · tên lớp · sĩ số · số buổi và khoảng ngày · chip trạng thái lớp", async () => {
  const { restore } = stubNet({
    cohorts: [lop("12", { enrolled_count: 4, capacity: 10, status: "enrollment_open" })],
    sessions: [buoi(1, { session_date: "2026-10-20T12:30:00.000Z", end_time: "2026-10-20T15:30:00.000Z" }), buoi(2, { session_date: "2026-11-07T12:30:00.000Z", end_time: "2026-11-07T15:30:00.000Z" })],
  });
  try {
    await moChiTiet("12");
    const h1 = await waitFor(() => screen.getByRole("heading", { level: 1, name: "Lớp 12" }));
    const the = h1.closest("section");
    assert.ok(the !== null);
    assert.equal(within(the).getByRole("link", { name: "← Lớp" }).getAttribute("href"), "/quan-tri/lop");
    assert.ok(within(the).getByText("K12"), "eyebrow là mã lớp");
    assert.match(the.textContent ?? "", /4\/10 học viên · 2 buổi · T3, 20\/10(\/\d{4})? – T7, 07\/11(\/\d{4})?/);
    assert.ok(within(the).getByText("Đang mở đăng ký"), "chip trạng thái lớp");
    assert.ok(within(the).getByRole("tablist"), "hàng tab nằm trong thẻ đầu trang");
  } finally {
    restore();
  }
});

test("P1-E: tab Nhân sự — Bước 1 (3 ô chọn + 'Lưu và áp cho N buổi'), nhân sự lớp, Bước 2 (dòng buổi)", async () => {
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1), buoi(2), buoi(3, { status: "cancelled" })] });
  try {
    await moChiTiet("12");
    await waitFor(() => assert.ok(screen.getByRole("tab", { name: "Nhân sự" })));
    await act(async () => { await userEvent.click(screen.getByRole("tab", { name: "Nhân sự" })); });
    const panel = panelCua("Nhân sự");
    assert.ok(within(panel).getByText("Bước 1"));
    assert.ok(within(panel).getByRole("heading", { level: 2, name: "Nhân sự mặc định của lớp" }));
    assert.ok(within(panel).getByRole("button", { name: "Lưu và áp cho 2 buổi" }), "đếm buổi chưa huỷ");
    assert.ok(within(panel).getByRole("heading", { level: 2, name: "Nhân sự lớp" }));
    assert.ok(within(panel).getByRole("button", { name: "Thêm người vào lớp" }));
    assert.ok(within(panel).getByText("Bước 2 · Tuỳ chọn"));
    assert.ok(within(panel).getByRole("heading", { level: 2, name: "Phân công riêng từng buổi" }));
  } finally {
    restore();
  }
});

test("P1-F: trang buổi QT — năm form nằm thẳng trong thẻ, không có khung thứ hai (viền/nền/đệm)", async () => {
  const xa = { session_date: "2099-01-02T13:00:00.000Z", end_time: "2099-01-02T15:00:00.000Z" };
  const { restore } = stubNet({ cohorts: [lop("12")], sessions: [buoi(1, { ...xa, co_bai_tap: true }), buoi(2, { co_bai_tap: true })] });
  try {
    await moBuoi("12", "1");
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1 })));
    const main = screen.getByRole("main");
    const dieuKhien = [
      within(main).getByLabelText("Nhân sự buổi 1"),
      within(main).getByLabelText("Tên nơi học"),
      within(main).getByLabelText(/Hạn nộp/),
      within(main).getByLabelText(/Bài tập buổi này bắt buộc/),
    ];
    for (const el of dieuKhien) assert.deepEqual(khungThuHaiTrongThe(el), [], `thẻ chứa ${el.tagName} có khung thứ hai`);
    cleanup();
    await moBuoi("12", "2");
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1 })));
    const url = within(screen.getByRole("main")).getByPlaceholderText("https://youtu.be/...");
    assert.deepEqual(khungThuHaiTrongThe(url), [], "thẻ Ghi hình có khung thứ hai");
  } finally {
    restore();
  }
});
