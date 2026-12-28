/**
 * Màn `/giang-vien` (`SPEC-web-ui-staff §5.1, §5.2`) — S-01, S-02, S-04,
 * S-18…S-21, S-24, S-25.
 *
 * Stub ở TẦNG MẠNG (`globalThis.fetch`), KHÔNG mock `lib/api`: mock module sẽ
 * thay mất chính đoạn đang cần canh (đi hết cursor, Zod ở biên, phân loại lỗi).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense, type ReactElement } from "react";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderInShell } from "../../../test/kit.js";
import { khungThuHaiTrongThe } from "../../../test/khung.js";
import GiangVienPage from "./page.js";
import GiangVienCohortsPage from "./lop/page.js";
import GiangVienCohortPage from "./[cohortId]/page.js";
import GiangVienSessionPage from "./[cohortId]/buoi/[sessionId]/page.js";
import BaiCanChamPage from "./bai-can-cham/page.js";

const TZ = "Asia/Ho_Chi_Minh";

function lop(id: string, over: Record<string, unknown> = {}) {
  return {
    id, code: `K${id}`, title: `Lớp ${id}`, status: "in_progress",
    start_date: "2026-09-14", end_date: null, timezone: TZ,
    capacity: 30, enrolled_count: 1, my_role: "trainer", delivery_mode: "live", self_paced_pace_days: null, ...over,
  };
}

function buoi(id: number, over: Record<string, unknown> = {}) {
  return {
    id,
    // 13:00Z = 20:00 giờ Việt Nam.
    session_date: "2026-09-14T13:00:00.000Z",
    duration_minutes: 120,
    end_time: "2026-09-14T15:00:00.000Z",
    status: "scheduled",
    is_released: false,
    lesson: { id, order_index: id, title: `Bài ${id}` },
    assignment_deadline: null,
    meeting_provider: "zoom",
    meeting_url: "https://example.test/phong",
    meeting_passcode: "123456",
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

/**
 * Router mạng giả. `cohortPages` là các TRANG của R-16 (để đo đi hết cursor);
 * `sessions` là kết quả R-39, hoặc một mã lỗi.
 */
function stubNet(opts: {
  roles?: readonly string[];
  cohortPages?: readonly { next_cursor: string | null; data: unknown[] }[];
  sessions?: unknown[];
  sessionsStatus?: number;
  cohortsStatus?: number;
  meStatus?: number;
  progressByCohort?: Readonly<Record<string, { status?: number; data?: unknown }>>;
  /** `GET /v1/cohort-sessions/:id/host-state` (T7); thiếu ⇒ trả mã 403 như người không phụ trách buổi. */
  hostState?: { status?: number; data?: unknown };
}) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const json = (b: unknown, s = 200) =>
      new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
    const loi = (s: number) =>
      json({ success: false, error: { code: "X", message: "…", details: null, correlation_id: "c" } }, s);

    if (url.startsWith("/v1/cohort-sessions/") && url.endsWith("/host-state")) {
      if ((opts.hostState?.status ?? 403) !== 200) return loi(opts.hostState?.status ?? 403);
      return json({ success: true, data: opts.hostState?.data });
    }
    if (url.startsWith("/v1/staff/cohorts/")) {
      if (url.endsWith("/progress")) {
        const cohortId = url.split("/")[4] ?? "";
        const progress = opts.progressByCohort?.[cohortId] ?? { data: { pending_review_count: 0, students_missing_count: 0, assignments: [], students: [] } };
        if ((progress.status ?? 200) !== 200) return loi(progress.status ?? 200);
        return json({ success: true, data: progress.data });
      }
      if ((opts.sessionsStatus ?? 200) !== 200) return loi(opts.sessionsStatus ?? 200);
      return json({ success: true, next_cursor: null, data: opts.sessions ?? [] });
    }
    if (url.startsWith("/v1/staff/cohorts")) {
      if ((opts.cohortsStatus ?? 200) !== 200) return loi(opts.cohortsStatus ?? 200);
      const pages = opts.cohortPages ?? [{ next_cursor: null, data: [] }];
      const i = url.includes("cursor=") ? Number(new URL(url, "http://t").searchParams.get("cursor")) : 0;
      const p = pages[i] ?? pages[pages.length - 1]!;
      return json({ success: true, next_cursor: p.next_cursor, data: p.data });
    }
    if (url.startsWith("/v1/me")) {
      if ((opts.meStatus ?? 200) !== 200) return loi(opts.meStatus ?? 200);
      return json({
        success: true,
        data: { id: 1, email: "gv@hnca.vn", ho_ten: "Cô A", avatar_url: null, sdt: null, roles: [...(opts.roles ?? ["trainer"])] },
      });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

async function moManChiTiet(cohortId: string) {
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <GiangVienCohortPage params={Promise.resolve({ cohortId })} />
      </Suspense>,
    );
  });
}

// ── Danh sách ────────────────────────────────────────────────────────────

test("S-04: trainer CHƯA được gán lớp nào → màn RỖNG tử tế, KHÔNG phải màn lỗi", async () => {
  const { restore } = stubNet({ cohortPages: [{ next_cursor: null, data: [] }] });
  try {
    renderInShell(<GiangVienCohortsPage />);
    await waitFor(() => assert.ok(screen.getByText("Anh/chị chưa được phân công lớp nào")));
    // Rỗng và lỗi phải là HAI giao diện khác nhau (`SPEC-web-ui §6`).
    assert.equal(screen.queryAllByText("Không tải được dữ liệu").length, 0);
    assert.equal(screen.queryAllByText("Thử lại").length, 0);
  } finally {
    restore();
  }
});

test("S-21: >20 lớp trải 2 trang R-16 → hiện ĐỦ, không mất lớp ở trang sau", async () => {
  const trang0 = Array.from({ length: 20 }, (_, i) => lop(String(i + 1)));
  const trang1 = Array.from({ length: 5 }, (_, i) => lop(String(i + 21)));
  const { restore } = stubNet({
    cohortPages: [
      { next_cursor: "1", data: trang0 },
      { next_cursor: null, data: trang1 },
    ],
  });
  try {
    renderInShell(<GiangVienCohortsPage />);
    await waitFor(() => assert.ok(screen.getByText(/K25/)));
    const linkLop = screen.getAllByRole("link").filter((a) => /^\/giang-vien\/\d+$/.test(a.getAttribute("href") ?? ""));
    assert.equal(linkLop.length, 25, "mỗi lớp một link cả thẻ");
  } finally {
    restore();
  }
});

test("403 ở màn danh sách → §6.2, câu chữ nói ĐÚNG lý do (thiếu VAI, không phải thiếu phân công)", async () => {
  // Dùng `stubNet` chứ KHÔNG tự dựng một `fetch` trả 403 cho MỌI url: bản trước
  // làm thế nên `/v1/me` cũng 403 — mà `/v1/me` không có cổng vai, nên đó là
  // trạng thái server không sinh ra được. Vô hại ở đây, nhưng đúng chủng loại
  // lỗi "fixture không khả thi" đã phải sửa hai lần trong cụm này.
  const { restore } = stubNet({ cohortsStatus: 403 });
  try {
    renderInShell(<GiangVienCohortsPage />);
    // Ở màn danh sách người dùng CHƯA chọn lớp nào, nên 403 chỉ có thể là thiếu
    // vai staff. Câu "không được phân công lớp này" nói sai lý do và đẩy người ta
    // đi hỏi nhầm chuyện.
    await waitFor(() => assert.ok(screen.getByText(/không có quyền mở màn giảng viên/i)));
    assert.equal(screen.queryAllByText(/phân công lớp này/i).length, 0);
    assert.equal(screen.queryAllByText("Thử lại").length, 0);
  } finally {
    restore();
  }
});

test("B8: Home phân biệt 0 lớp, 0 buổi và lỗi R-16; lỗi không lộ message server", async () => {
  const first = stubNet({ cohortPages: [{ next_cursor: null, data: [] }] });
  try {
    renderInShell(<GiangVienPage />);
    await waitFor(() => assert.ok(screen.getByText("Anh/chị chưa được phân công lớp nào. Liên hệ quản trị để được thêm vào lớp.")));
  } finally {
    first.restore();
  }
  cleanup();

  const second = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("12")] }], sessions: [] });
  try {
    renderInShell(<GiangVienPage />);
    await waitFor(() => assert.ok(screen.getByText("Chưa có buổi dạy nào sắp tới.")));
  } finally {
    second.restore();
  }
  cleanup();

  const third = stubNet({ cohortsStatus: 500 });
  try {
    renderInShell(<GiangVienPage />);
    await waitFor(() => assert.ok(screen.getByText("Không tải được dữ liệu giảng viên. Vui lòng thử lại.")));
    assert.ok(screen.getByText("Thử lại"));
    assert.equal(screen.queryAllByText("…").length, 0);
  } finally {
    third.restore();
  }
});

test("C9: Home cộng Cần xử lý của mọi lớp và một lớp lỗi không xoá số lớp khác", async () => {
  const first = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("1"), lop("2")] }],
    sessions: [],
    progressByCohort: {
      "1": { data: { pending_review_count: 3, students_missing_count: 1, assignments: [], students: [] } },
      "2": { data: { pending_review_count: 2, students_missing_count: 0, assignments: [], students: [] } },
    },
  });
  try {
    renderInShell(<GiangVienPage />);
    await waitFor(() => {
      assert.ok(screen.getByText("5 bài cần chấm"));
      assert.ok(screen.getByText("1 học viên chưa nộp"));
    });
  } finally {
    first.restore();
    cleanup();
  }

  const second = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("1"), lop("2")] }],
    sessions: [],
    progressByCohort: {
      "1": { data: { pending_review_count: 3, students_missing_count: 1, assignments: [], students: [] } },
      "2": { status: 500 },
    },
  });
  try {
    renderInShell(<GiangVienPage />);
    await waitFor(() => {
      assert.ok(screen.getByText("3 bài cần chấm"));
      assert.ok(screen.getByText("Không tải được việc cần xử lý của lớp K2."));
    });
    assert.equal(screen.queryAllByText("0 học viên chưa nộp").length, 0);
  } finally {
    second.restore();
    cleanup();
  }
});

test("C3-fix: tổng 0 của lớp tải được vẫn là số liệu chưa đủ khi lớp khác lỗi", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("1"), lop("2")] }],
    sessions: [],
    progressByCohort: {
      "1": { data: { pending_review_count: 0, students_missing_count: 0, assignments: [], students: [] } },
      "2": { status: 500 },
    },
  });
  try {
    renderInShell(<GiangVienPage />);
    await waitFor(() => {
      assert.ok(screen.getByText("0 bài cần chấm"));
      assert.ok(screen.getByText("0 học viên chưa nộp"));
      assert.ok(screen.getByText("Số liệu hiện có chưa đầy đủ."));
      assert.ok(screen.getByText("Không tải được việc cần xử lý của lớp K2."));
    });
    assert.equal(screen.queryAllByText("Không có việc cần xử lý.").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("B-fix: CTA Home neo đúng buổi tiếp theo, và dòng sắp tới neo buổi riêng", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [
      buoi(17, { session_date: "2099-01-02T13:00:00.000Z", end_time: "2099-01-02T15:00:00.000Z" }),
      buoi(29, { session_date: "2099-01-03T13:00:00.000Z", end_time: "2099-01-03T15:00:00.000Z" }),
    ],
  });
  try {
    renderInShell(<GiangVienPage />);
    await waitFor(() => {
      const cta = screen.getByRole("link", { name: /Mở buổi học/ });
      assert.equal(cta.getAttribute("href"), "/giang-vien/12/buoi/17");
      assert.equal(cta.className.includes("bg-primary"), true, "CTA phải dùng variant nút chính");
      assert.equal(cta.className.includes("min-h-[var(--hnca-control-lg)]"), true, "CTA phải dùng size lg của nút chính");
      assert.equal(cta.className.includes("w-full"), true, "CTA phải full-width dưới sm");
      assert.equal(cta.className.includes("sm:w-auto"), true, "CTA thôi full-width từ sm (DESIGN-TOKENS §1.1)");
      assert.equal(screen.getByRole("link", { name: /Bài 29/ }).getAttribute("href"), "/giang-vien/12/buoi/29");
    });
  } finally {
    restore();
  }
});

test("T7: giảng viên phụ trách buổi tiếp theo thấy 'Bắt đầu dạy' là liên kết thường tới trang dạy; không phụ trách thì không có", async () => {
  const sessions = [buoi(17, { session_date: "2099-01-02T13:00:00.000Z", end_time: "2099-01-02T15:00:00.000Z" })];
  const base = { cohortPages: [{ next_cursor: null, data: [lop("12")] }], sessions };
  const open = stubNet({ ...base, hostState: { status: 200, data: { enabled: true, opensAt: "2020-01-02T12:30:00.000Z", closesAt: "2099-01-02T15:00:00.000Z", mode: "host" } } });
  try {
    renderInShell(<GiangVienPage />);
    const link = await screen.findByRole("link", { name: "Bắt đầu dạy" });
    assert.equal(link.getAttribute("href"), "/zoom/day.html?buoi=17");
    assert.equal(link.className.includes("sm:w-auto"), true, "nút chính thôi full-width từ sm (DESIGN-TOKENS §1.1)");
    assert.ok(open.calls.includes("/v1/cohort-sessions/17/host-state"));
  } finally {
    open.restore();
    cleanup();
  }
  const closed = stubNet(base);
  try {
    renderInShell(<GiangVienPage />);
    await waitFor(() => assert.ok(screen.getByRole("link", { name: /Mở buổi học/ })));
    await waitFor(() => assert.ok(closed.calls.includes("/v1/cohort-sessions/17/host-state")));
    assert.equal(screen.queryAllByRole("link", { name: "Bắt đầu dạy" }).length, 0);
    assert.equal(screen.queryAllByRole("button", { name: "Bắt đầu dạy" }).length, 0);
  } finally {
    closed.restore();
  }
});

test("T7: trước giờ mở phòng, 'Bắt đầu dạy' (khoá) vẫn full-width dưới sm và không bị kéo cao cạnh 'Mở buổi học' từ sm", async () => {
  const stub = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [buoi(17, { session_date: "2099-01-02T13:00:00.000Z", end_time: "2099-01-02T15:00:00.000Z" })],
    hostState: { status: 200, data: { enabled: true, opensAt: "2098-12-31T12:30:00.000Z", closesAt: "2099-01-02T15:00:00.000Z", mode: "host" } },
  });
  try {
    renderInShell(<GiangVienPage />);
    const nut = await screen.findByRole("button", { name: "Bắt đầu dạy" });
    assert.equal(nut.getAttribute("aria-disabled"), "true");
    assert.equal(nut.className.includes("w-full"), true, "nút khoá phải full-width dưới sm");
    const khoiNut = nut.parentElement!;
    assert.ok(khoiNut.textContent?.includes("Phòng mở lúc"), "khối nút khoá kèm dòng giờ mở phòng");
    const hang = khoiNut.parentElement!;
    const lop_ = hang.className.split(/\s+/);
    assert.ok(lop_.includes("flex") && lop_.includes("flex-col"), `hàng hai nút phải là flex-col dưới sm: "${hang.className}"`);
    assert.ok(lop_.includes("sm:flex-row") && lop_.includes("sm:items-start"), `từ sm hàng phải xếp ngang, items-start để khối nút khoá không bị kéo cao: "${hang.className}"`);
    assert.ok(hang.contains(screen.getByRole("link", { name: /Mở buổi học/ })), "'Mở buổi học' nằm cùng hàng");
  } finally {
    stub.restore();
    cleanup();
  }
});

test("B9: /giang-vien/lop giữ link lớp thật, và trang buổi quay về đúng danh sách", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [buoi(1)],
  });
  try {
    renderInShell(<GiangVienCohortsPage />);
    await waitFor(() => assert.equal(screen.getByRole("link", { name: /Lớp 12/ }).getAttribute("href"), "/giang-vien/12"));
    cleanup();
    await moManChiTiet("12");
    await waitFor(() => {
      // Chỉ đếm trong nội dung trang: nav giảng viên cũng có mục "Lớp dạy" trỏ cùng đích.
      const backLinks = Array.from(document.querySelectorAll('main a[href="/giang-vien/lop"]'));
      assert.equal(backLinks.length, 1);
      assert.match(backLinks[0]?.textContent ?? "", /Lớp tôi dạy/);
    });
    cleanup();
  } finally {
    restore();
  }
});

test("mỗi Dòng buổi giảng viên là link tới trang buổi của chính nó", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [buoi(17), buoi(29)],
  });
  try {
    await moManChiTiet("12");
    await waitFor(() => {
      const hrefs = screen.getAllByRole("listitem").map((li) => li.querySelector("a")?.getAttribute("href"));
      assert.deepEqual(hrefs, ["/giang-vien/12/buoi/17", "/giang-vien/12/buoi/29"]);
    });
    assert.equal(document.querySelectorAll('[href*="#buoi-"]').length, 0, "không còn neo #buoi- trong trang");
  } finally {
    restore();
  }
});

// ── Chi tiết ─────────────────────────────────────────────────────────────

test("S-01 + S-02: thấy ĐỦ buổi, gồm buổi CHƯA MỞ — vẫn có tên bài thật", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [buoi(1, { is_released: true, session_date: "2999-01-01T13:00:00.000Z", end_time: "2999-01-01T15:00:00.000Z" }), buoi(2, { session_date: "2999-01-01T13:00:00.000Z", end_time: "2999-01-01T15:00:00.000Z" }), buoi(3, { session_date: "2999-01-01T13:00:00.000Z", end_time: "2999-01-01T15:00:00.000Z" })],
  });
  try {
    await moManChiTiet("12");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    // S-01: đủ 3 buổi, không rơi buổi chưa mở.
    assert.equal(screen.getAllByRole("listitem").length, 3);
    // S-02: buổi 2 CHƯA mở nhưng vẫn có tên bài thật. Đây là điểm khác sống còn so với màn học viên
    // (R-39 không áp INV-RAG-001). Link phòng học của buổi chưa mở nằm ở trang buổi (test ở cuối file).
    assert.ok(screen.getByText("Bài 2"), "title đã mở đầu bằng 'Bài N' ⇒ không ghép thêm 'Buổi N · '");
    // Và KHÔNG có câu giấu nội dung của màn học viên.
    assert.equal(screen.queryAllByText(/Nội dung buổi học sẽ hiện khi lớp mở/).length, 0);
  } finally {
    restore();
  }
});

test("R-39 rỗng → màn RỖNG §6.1, và câu chữ KHÔNG khẳng định lớp tồn tại", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [],
  });
  try {
    await moManChiTiet("12");
    await waitFor(() => assert.ok(screen.getByText("Lớp này chưa có buổi học nào")));
    assert.equal(screen.queryAllByText("Không tải được dữ liệu").length, 0);
  } finally {
    restore();
  }
});

test("S-24 / S-27: R-39 trả 403 → màn 403, KỂ CẢ khi R-16 CÓ thấy lớp", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessionsStatus: 403,
  });
  try {
    await moManChiTiet("12");
    await waitFor(() => assert.ok(screen.getByText(/không được phân công lớp này/i)));
    // Không lộ tên lớp, và không có nút Thử lại.
    assert.equal(screen.queryAllByText(/K12/).length, 0);
    assert.equal(screen.queryAllByText("Thử lại").length, 0);
  } finally {
    restore();
  }
});

test("S-28: R-16 KHÔNG thấy lớp nhưng R-39 trả 200 → hiện màn, tiêu đề lùi `Lớp #<id>`, KHÔNG 403", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [] }],
    sessions: [buoi(1)],
  });
  try {
    // ⚠️ 9 CHỮ SỐ, không phải 6 — có chủ đích (review remediation B-T1-rem).
    // ID giả "999999" (6 số) từng làm `scripts/verify-design.sh` V-1 báo NHẦM
    // đây là mã màu hex (`#[0-9a-fA-F]{3,8}\b` khớp `#999999`, 6 ký số 0-9 đều
    // là ký tự hex hợp lệ). Không phải mã màu — chỉ là một cohortId RÕ RÀNG
    // GIẢ để buộc `StaffSessionsScreen` rơi vào nhánh "R-16 không thấy lớp".
    // Kéo dài thành 9 chữ số thì `\b` ở cuối mẫu V-1 không còn thoả (chuỗi số
    // dài hơn 8 ký tự không có ranh giới từ ở vị trí thứ 3-8) ⇒ hết đỏ giả,
    // KHÔNG phải nới lỏng mẫu (mẫu V-1 giữ nguyên như `main`, vẫn bắt đủ mọi
    // dạng hex thật — xem `scripts/verify-design.sh`).
    await moManChiTiet("999999999");
    await waitFor(() => assert.ok(screen.getByText("Lớp #999999999")));
    assert.ok(screen.getByText(/Không đọc được thông tin lớp/));
    assert.equal(screen.queryAllByText(/không được phân công/i).length, 0);
    // Vẫn hiện buổi — mục 3 cấm chặn màn ở ca này.
    assert.equal(screen.getAllByRole("listitem").length, 1);
  } finally {
    restore();
  }
});

test("S-25: deep-link tới lớp nằm ở TRANG THỨ HAI của R-16 → tiêu đề + timezone VẪN ĐÚNG", async () => {
  // Ca DUY NHẤT chứng minh màn chi tiết thật sự đi hết cursor. S-18 (deep-link)
  // và S-21 (>20 lớp) tách riêng thì CẢ HAI vẫn xanh dù code dừng ở trang đầu.
  const trang0 = Array.from({ length: 20 }, (_, i) => lop(String(i + 1)));
  const { restore } = stubNet({
    cohortPages: [
      { next_cursor: "1", data: trang0 },
      { next_cursor: null, data: [lop("25", { timezone: "Asia/Tokyo", code: "K25" })] },
    ],
    sessions: [buoi(1)],
  });
  try {
    await moManChiTiet("25");
    await waitFor(() => assert.ok(screen.getByText(/K25/)));
    // Timezone của LỚP ở trang 2: 13:00Z = 22:00 giờ Tokyo.
    assert.ok(within(screen.getAllByRole("listitem")[0]!).getByText(/22:00 – 24:00|22:00 – 00:00/));
    // Không rơi vào nhánh "không đọc được thông tin lớp".
    assert.equal(screen.queryAllByText(/Không đọc được thông tin lớp/).length, 0);
  } finally {
    restore();
  }
});

test("/v1/me hỏng (500) ở nhánh /giang-vien → VẪN render màn, chỉ thiếu tên header", async () => {
  // §5.2 mục 5, nửa câu cuối: nhánh này KHÔNG có cổng vai, `/v1/me` chỉ cấp tên.
  // Không dựng màn lỗi cho một cái tên.
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [buoi(1)],
    meStatus: 500,
  });
  try {
    await moManChiTiet("12");
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    assert.equal(screen.getAllByRole("listitem").length, 1);
    assert.equal(screen.queryAllByText("Không tải được dữ liệu").length, 0);
  } finally {
    restore();
  }
});

// ── Thang ưu tiên §5.2 khi NHIỀU nhánh cùng hỏng ─────────────────────────
//
// Đây là mảng review độc lập A3 chỉ ra là CHƯA ĐO: mọi test trước chỉ cho hỏng
// MỘT nhánh, nên `Promise.all` (reject theo cái hỏng trước) vẫn xanh hết — thứ
// tự ưu tiên là do đua timing chứ không phải do luật.

test("§5.2 mục 2: R-39 403 VÀ R-16 cùng hỏng (500) → màn 403, KHÔNG phải màn lỗi có [Thử lại]", async () => {
  const { restore } = stubNet({ sessionsStatus: 403, cohortsStatus: 500 });
  try {
    await moManChiTiet("12");
    await waitFor(() => assert.ok(screen.getByText(/không được phân công lớp này/i)));
    // Nếu R-16 (500) thắng thì ra ErrorState kèm Thử lại — bấm mãi vẫn 403,
    // đúng màn cụt §6.2 sinh ra để tránh.
    assert.equal(screen.queryAllByText("Thử lại").length, 0);
    assert.equal(screen.queryAllByText("Không tải được dữ liệu").length, 0);
  } finally {
    restore();
  }
});

test("§5.2 mục 1: 401 THẮNG cả 403 của R-39 → đưa về /dang-nhap", async () => {
  const { restore } = stubNet({ sessionsStatus: 403, cohortsStatus: 401 });
  try {
    let calls: { replaced: string[] } | null = null;
    await act(async () => {
      calls = renderInShell(
        <Suspense fallback={null}>
          <GiangVienCohortPage params={Promise.resolve({ cohortId: "12" })} />
        </Suspense>,
      ) as unknown as { replaced: string[] };
    });
    await waitFor(() => assert.deepEqual(calls?.replaced, ["/dang-nhap"]));
  } finally {
    restore();
  }
});

test("§5.2 mục 4: R-16 hỏng (500) còn R-39 chạy → màn LỖI có [Thử lại], không hiện nửa màn", async () => {
  const { restore } = stubNet({ cohortsStatus: 500, sessions: [buoi(1)] });
  try {
    await moManChiTiet("12");
    await waitFor(() => assert.ok(screen.getByText("Không tải được dữ liệu")));
    assert.ok(screen.getByText("Thử lại"));
    // KHÔNG được hiện danh sách buổi bên dưới như không có chuyện gì.
    assert.equal(screen.queryAllByRole("listitem").length, 0);
  } finally {
    restore();
  }
});

test("/v1/me hỏng (500) ở màn DANH SÁCH cũng không làm hỏng màn (giống màn chi tiết)", async () => {
  const { restore } = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("12")] }], meStatus: 500 });
  try {
    renderInShell(<GiangVienCohortsPage />);
    await waitFor(() => assert.ok(screen.getByText(/K12/)));
    assert.equal(screen.queryAllByText("Không tải được dữ liệu").length, 0);
  } finally {
    restore();
  }
});

test("thiếu VAI (R-16 403 VÀ R-39 403) → màn 403 với câu THIẾU VAI, KHÔNG phải câu 'không được phân công lớp này'", async () => {
  // ⚠️ FIXTURE PHẢI LÀ TRẠNG THÁI SERVER SINH RA ĐƯỢC. Bản đầu của test này
  // dùng `R-16 403 + R-39 200` — tổ hợp KHÔNG TỒN TẠI: `staff.controller.ts`
  // đặt CÙNG một `@Roles` lên cả hai route (dòng 54 và 83), nên thiếu vai thì
  // `RbacGuard` chặn CẢ HAI. Test đó xanh mà người dùng thật vẫn đọc câu sai —
  // review độc lập A3 vòng 3 bắt.
  //
  // Hai tổ hợp 403 CÓ THẬT: thiếu vai ⇒ 403 + 403 (ca này); có vai nhưng thiếu
  // phân công ⇒ 200 + 403 (test ngay dưới).
  const { restore } = stubNet({ cohortsStatus: 403, sessionsStatus: 403 });
  try {
    await moManChiTiet("12");
    await waitFor(() => assert.ok(screen.getByText(/không có quyền mở màn giảng viên/i)));
    assert.equal(screen.queryAllByText(/phân công lớp này/i).length, 0);
    assert.equal(screen.queryAllByText("Thử lại").length, 0);
  } finally {
    restore();
  }
});

test("hai NGUỒN 403 cho hai câu KHÁC NHAU — R-39 403 vẫn phải là câu phân công", async () => {
  // Đối chứng cho test trên: nếu ai gộp lại một câu thì MỘT trong hai test đỏ.
  const { restore } = stubNet({ sessionsStatus: 403, cohortPages: [{ next_cursor: null, data: [lop("12")] }] });
  try {
    await moManChiTiet("12");
    await waitFor(() => assert.ok(screen.getByText(/không được phân công lớp này/i)));
    assert.equal(screen.queryAllByText(/không có quyền mở màn giảng viên/i).length, 0);
  } finally {
    restore();
  }
});

test("§5.2 mục 1 ở màn DANH SÁCH: /v1/me 401 + R-16 403 → /dang-nhap, không phải màn 403", async () => {
  const { restore } = stubNet({ meStatus: 401, cohortsStatus: 403 });
  try {
    const calls = renderInShell(<GiangVienCohortsPage />);
    await waitFor(() => assert.deepEqual(calls.replaced, ["/dang-nhap"]));
  } finally {
    restore();
  }
});

// ── D4 (Task 2): ô dán recording cũng hiện trên `/giang-vien`, KHÔNG chỉ admin ─

test("Bé Thông giảng viên: panel nạp lịch sử và gửi qua route staff, không chạm lịch sử học viên, không đính kèm tệp", async () => {
  const net = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("1")] }], sessions: [] });
  const stubbed = globalThis.fetch;
  const posts: string[] = [];
  const phien = "6f1c1a52-6a3e-4b7e-9c58-1f5d5d0d2a11";
  const now = new Date().toISOString();
  const json = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { "Content-Type": "application/json" } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/v1/me/assistant")) {
      net.calls.push(url);
      if (init?.method === "POST") {
        posts.push(url);
        return json({ reply: "Lớp K1 còn anh Nam chưa nộp.", proposed_action: null });
      }
      if (url === "/v1/me/assistant/staff/sessions") return json({ sessions: [{ id: phien, started_at: now, last_at: now, is_current: true, first_question: "Lớp K1 học gì?" }] });
      if (url === `/v1/me/assistant/staff/sessions/${phien}`) {
        return json({ id: phien, started_at: now, last_at: now, is_current: true, turns: [
          { role: "user", content: "Lớp K1 học gì?", channel: "web_staff", created_at: now },
          { role: "assistant", content: "Buổi tới lớp K1 học pha chế.", channel: "web_staff", created_at: now },
        ] });
      }
      return new Response(JSON.stringify({ success: false, error: { code: "NOT_FOUND", message: "x" } }), { status: 404, headers: { "Content-Type": "application/json" } });
    }
    return stubbed(input, init);
  }) as typeof fetch;
  try {
    renderInShell(<GiangVienPage />);
    const panel = await waitFor(() => screen.getByTestId("instructor-assistant"));
    await waitFor(() => assert.ok(within(panel).getByText("Buổi tới lớp K1 học pha chế.")));
    assert.equal(within(panel).queryAllByLabelText("Đính kèm tệp").length, 0);
    assert.ok(within(panel).getByRole("button", { name: "Các cuộc trò chuyện trước" }));
    assert.ok(within(panel).getByRole("button", { name: "Bài đang chờ chấm" }));
    await act(async () => { within(panel).getByRole("button", { name: "Ai chưa nộp bài?" }).click(); });
    await waitFor(() => assert.ok(within(panel).getByText("Lớp K1 còn anh Nam chưa nộp.")));
    assert.deepEqual(posts, ["/v1/me/assistant/staff/messages"]);
    assert.equal(net.calls.filter((url) => url.startsWith("/v1/me/assistant/sessions")).length, 0);
  } finally {
    net.restore();
  }
});

// ── Bố cục Home: cùng lưới hai cột với trang chủ học viên (`home-bo-cuc-desktop.spec.tsx`) ──

async function moHomeCoBuoi() {
  const net = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [
      buoi(17, { session_date: "2099-01-02T13:00:00.000Z", end_time: "2099-01-02T15:00:00.000Z" }),
      buoi(29, { session_date: "2099-01-03T13:00:00.000Z", end_time: "2099-01-03T15:00:00.000Z" }),
    ],
  });
  renderInShell(<GiangVienPage />);
  const grid = await waitFor(() => screen.getByTestId("instructor-home-grid"));
  await waitFor(() => assert.ok(screen.getByText("Sắp tới")));
  return { grid, restore: net.restore };
}

test("Home bố cục: lưới cùng class với trang chủ học viên; ô nội dung cột trái, Bé Thông trong landmark ở cột phải", async () => {
  const { grid, restore } = await moHomeCoBuoi();
  try {
    for (const ten of ["grid", "grid-cols-1", "gap-5", "lg:grid-cols-2", "lg:grid-rows-[auto_auto_1fr]", "lg:items-start"]) {
      assert.ok(grid.classList.contains(ten), `lưới thiếu class ${ten} của trang học viên`);
    }
    const cells = Array.from(grid.children) as HTMLElement[];
    const cellOf = (node: Element) => cells.findIndex((cell) => cell.contains(node));
    const assistant = cellOf(screen.getByRole("complementary", { name: "Trợ lý Bé Thông" }));
    const ordered = [screen.getByText("Buổi dạy tiếp theo"), screen.getByText("Cần xử lý"), screen.getByText("Sắp tới")].map(cellOf);

    assert.deepEqual([...ordered, assistant], [0, 1, 2, 3], "thứ tự DOM cho mobile: buổi dạy tiếp theo, cần xử lý, sắp tới, Bé Thông");
    for (const index of ordered) assert.match(cells[index]!.className, /lg:col-start-1/);
    assert.match(cells[assistant]!.className, /lg:col-start-2/);
    assert.match(cells[assistant]!.className, /lg:row-start-1/);
    assert.match(cells[assistant]!.className, /lg:row-span-3/);
    assert.match(cells[assistant]!.className, /lg:self-stretch/, "Bé Thông cao bằng cả cột trái");
    assert.match((cells[assistant]!.firstElementChild as HTMLElement).className, /lg:absolute lg:inset-0/, "khung chat không đẩy các hàng cao lên");
    assert.ok(within(cells[assistant]!).getByTestId("instructor-assistant"), "panel Bé Thông giảng viên nằm trong cột phụ");
  } finally {
    cleanup();
    restore();
  }
});

test("Home 390: khung Bé Thông không có chiều cao cố định dưới lg — cao theo nội dung, chỉ có trần", async () => {
  const { grid, restore } = await moHomeCoBuoi();
  try {
    const aside = screen.getByRole("complementary", { name: "Trợ lý Bé Thông" });
    // `h-[32rem]` trên khung bọc panel làm thẻ cao ~512px gần như trống ở 390.
    const coDinh = /^(h|min-h)-(?!0$)/;
    const chain: HTMLElement[] = [];
    for (let el: HTMLElement | null = aside; el !== null && el !== grid; el = el.parentElement) chain.push(el);
    for (const el of chain) {
      const loi = Array.from(el.classList).filter((token) => coDinh.test(token));
      assert.deepEqual(loi, [], `<${el.tagName.toLowerCase()} class="${el.className}"> mang chiều cao cố định dưới lg`);
    }
    assert.ok(chain.some((el) => el.classList.contains("max-h-[32rem]")), "cuộc trò chuyện dài vẫn có trần để cuộn bên trong");
  } finally {
    cleanup();
    restore();
  }
});

// ── "Học viên" cùng hàng thẻ (link, ngoài tablist) ───────────────────────

test("hàng thẻ trang lớp: hai thẻ đầu là viên thuốc trong tablist; thẻ thứ 3 trở đi và 'Học viên' (link) nằm trong menu 'Thêm'", async () => {
  const { restore } = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("12")] }], sessions: [buoi(1)] });
  try {
    await moManChiTiet("12");
    const tablist = await waitFor(() => screen.getByRole("tablist", { name: "Mục của lớp" }));
    assert.deepEqual(within(tablist).getAllByRole("tab").map((t) => t.textContent), ["Buổi học", "Tài liệu Bé Thông"]);
    assert.equal(screen.queryAllByRole("tab", { name: "Khảo sát" }).length, 0, "thẻ thứ 3 không nằm ở hàng");
    assert.equal(screen.queryAllByRole("tab", { name: "Học viên" }).length, 0);
    assert.equal(within(screen.getByRole("main")).queryAllByRole("link", { name: "Học viên" }).length, 0, "'Học viên' chưa hiện khi menu đóng");

    const them = screen.getByRole("button", { name: "Thêm" });
    assert.equal(them.getAttribute("aria-expanded"), "false");
    assert.equal(screen.queryAllByRole("menu").length, 0);
    await act(async () => { await userEvent.click(them); });
    assert.equal(them.getAttribute("aria-expanded"), "true");
    const menu = screen.getByRole("menu");
    assert.deepEqual(within(menu).getAllByRole("menuitem").map((m) => m.textContent), ["Khảo sát", "Đã nhắn Bé Thông", "Học viên"]);
    const hocVien = within(menu).getByRole("menuitem", { name: "Học viên" });
    assert.equal(hocVien.getAttribute("href"), "/giang-vien/12/hoc-vien");
    assert.equal(tablist.contains(hocVien), false, "link điều hướng không nằm trong tablist");
    assert.equal(screen.queryAllByRole("tab", { name: "Học viên" }).length, 0);

    // Chọn thẻ trong menu: menu đóng, panel đó hiện, nút Thêm sáng như một viên thuốc đang chọn, URL ghi ?the=.
    await act(async () => { await userEvent.click(within(menu).getByRole("menuitem", { name: "Khảo sát" })); });
    assert.equal(screen.queryAllByRole("menu").length, 0);
    assert.equal(screen.getByRole("tabpanel", { name: "Khảo sát" }).hidden, false);
    const buoiHoc = within(tablist).getByRole("tab", { name: "Buổi học" });
    assert.equal(document.getElementById(buoiHoc.getAttribute("aria-controls") ?? "")?.hidden, true, "panel Buổi học ẩn nhưng không bị gỡ");
    assert.match(screen.getByRole("button", { name: "Thêm" }).className, /bg-surface-inverse/);
    assert.equal(new URL(window.location.href).searchParams.get("the"), "khao-sat");
    assert.match(within(tablist).getByRole("tab", { name: "Buổi học" }).className, /bg-card/, "thẻ ở hàng chưa chọn");
    // Thẻ ở hàng không còn thẻ nào được chọn ⇒ thẻ đầu vẫn vào được bằng phím Tab.
    assert.equal(within(tablist).getByRole("tab", { name: "Buổi học" }).getAttribute("tabindex"), "0");
  } finally {
    window.history.replaceState(null, "", "/");
    restore();
  }
});

test("hàng thẻ: viên thuốc chọn = nền navy chữ trắng, chưa chọn = viền đậm nền trắng, cao >= 44, hàng xuống dòng; mũi tên đi giữa các thẻ đang hiện; Escape đóng menu", async () => {
  const { restore } = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("12")] }], sessions: [buoi(1)] });
  try {
    await moManChiTiet("12");
    const tablist = await waitFor(() => screen.getByRole("tablist", { name: "Mục của lớp" }));
    const buoiHoc = within(tablist).getByRole("tab", { name: "Buổi học" });
    const taiLieu = within(tablist).getByRole("tab", { name: "Tài liệu Bé Thông" });
    assert.match(buoiHoc.className, /bg-surface-inverse/);
    assert.match(buoiHoc.className, /text-white/);
    assert.match(taiLieu.className, /border-border-control/);
    for (const the of [buoiHoc, taiLieu, screen.getByRole("button", { name: "Thêm" })]) assert.match(the.className, /min-h-11/);
    assert.match(tablist.parentElement!.className, /flex-wrap/, "hàng xuống dòng khi hẹp, không cắt viên thuốc nào");
    assert.doesNotMatch(tablist.parentElement!.className, /overflow-x/, "không cuộn ngang");

    await act(async () => { buoiHoc.focus(); await userEvent.keyboard("{ArrowRight}"); });
    assert.equal(taiLieu.getAttribute("aria-selected"), "true");
    assert.ok(document.activeElement === taiLieu, "tiêu điểm theo sang thẻ mới");
    await act(async () => { await userEvent.keyboard("{ArrowRight}"); });
    assert.equal(buoiHoc.getAttribute("aria-selected"), "true", "mũi tên đi vòng giữa hai thẻ đang hiện, không vào menu");

    const them = screen.getByRole("button", { name: "Thêm" });
    await act(async () => { await userEvent.click(them); });
    assert.ok(screen.getByRole("menu"));
    await act(async () => { await userEvent.keyboard("{Escape}"); });
    assert.equal(screen.queryAllByRole("menu").length, 0);
    assert.equal(them.getAttribute("aria-expanded"), "false");
  } finally {
    window.history.replaceState(null, "", "/");
    restore();
  }
});

test("?the=khao-sat (thẻ nằm trong 'Thêm') mở thẳng thẻ đó; ?the=lạ rơi về Buổi học", async () => {
  const { restore } = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("12")] }], sessions: [buoi(1)] });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <GiangVienCohortPage params={Promise.resolve({ cohortId: "12" })} />
        </Suspense>,
        "/giang-vien/12",
        "?the=khao-sat",
      );
    });
    await waitFor(() => assert.ok(screen.getByRole("tablist", { name: "Mục của lớp" })));
    assert.equal(screen.getByRole("tabpanel", { name: "Khảo sát" }).hidden, false);
    assert.match(screen.getByRole("button", { name: "Thêm" }).className, /bg-surface-inverse/);
  } finally {
    cleanup();
    window.history.replaceState(null, "", "/");
    restore();
  }
  const lai = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("12")] }], sessions: [buoi(1)] });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <GiangVienCohortPage params={Promise.resolve({ cohortId: "12" })} />
        </Suspense>,
        "/giang-vien/12",
        "?the=khong-co",
      );
    });
    await waitFor(() => assert.ok(screen.getByRole("tablist", { name: "Mục của lớp" })));
    assert.equal(screen.getByRole("tab", { name: "Buổi học" }).getAttribute("aria-selected"), "true");
  } finally {
    window.history.replaceState(null, "", "/");
    lai.restore();
  }
});

// ── Tiêu đề lớp ở 390px ──────────────────────────────────────────────────

test("390: Thẻ đầu trang lớp — mã lớp là eyebrow, tên lớp xuống dòng (không cắt), phụ đề đếm buổi + khoảng ngày; múi giờ không nằm ở đầu trang", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12", { code: "R7QA-K1", title: "Cơ bản K1 — Lớp tối thứ Ba (QA)" })] }],
    sessions: [
      buoi(2, { session_date: "2999-01-08T13:00:00.000Z", end_time: "2999-01-08T15:00:00.000Z" }),
      buoi(1, { session_date: "2999-01-01T13:00:00.000Z", end_time: "2999-01-01T15:00:00.000Z" }),
    ],
  });
  try {
    await moManChiTiet("12");
    const h1 = await waitFor(() => screen.getByRole("heading", { level: 1, name: "Cơ bản K1 — Lớp tối thứ Ba (QA)" }));
    const cls = h1.className.split(/\s+/);
    for (const cat of ["truncate", "whitespace-nowrap", "overflow-hidden", "text-ellipsis"]) {
      assert.equal(cls.includes(cat), false, `h1 không được mang ${cat}`);
    }
    assert.equal(cls.includes("break-words"), true, h1.className);
    const the = h1.parentElement!;
    assert.equal(the.getAttribute("data-variant"), "thuong", "một Thẻ đầu trang");
    const eyebrow = within(the).getByText("R7QA-K1");
    assert.match(eyebrow.className, /kieu-label-sm uppercase/);
    assert.ok(eyebrow.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING, "eyebrow đứng trên tên lớp");
    // Sắp theo giờ chứ không theo thứ tự API trả về; ngày theo múi giờ của lớp, thêm năm vì khác năm hiện tại.
    assert.match(within(the).getByText(/buổi ·/).textContent ?? "", /^2 buổi · T\d, 01\/01\/2999 – T\d, 08\/01\/2999$/);
    assert.equal(within(the).queryAllByText("Giờ Việt Nam (GMT+7)").length, 0);
    assert.equal(within(the).getByRole("link", { name: "← Lớp tôi dạy" }).getAttribute("href"), "/giang-vien/lop");
  } finally {
    restore();
  }
});

test("Lớp tôi dạy: Thẻ đầu trang không icon, phụ đề đếm lớp theo trạng thái; không còn 'Vai của…' và 'Xem lịch buổi'", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [
      lop("1", { status: "enrollment_open", code: "NC-K01", title: "Nâng cao — Lớp 1", start_date: "2026-10-20", enrolled_count: 0, capacity: 10 }),
      lop("2", { status: "enrollment_open", code: "CB-K02", title: "Cơ bản — Lớp 2", start_date: "2026-10-30", enrolled_count: 2, capacity: 100 }),
      lop("3", { status: "in_progress", code: "CB-K03", title: "Cơ bản — Lớp 3" }),
      lop("4", { status: "archived", code: "OLD-K04" }),
    ] }],
  });
  try {
    renderInShell(<GiangVienCohortsPage />);
    const h1 = await waitFor(() => screen.getByRole("heading", { level: 1, name: "Lớp tôi dạy" }));
    assert.ok(h1.querySelector("svg") === null, "Thẻ đầu trang không có icon cạnh tiêu đề");
    const the = h1.parentElement!;
    assert.equal(the.getAttribute("data-variant"), "thuong");
    // Đếm từ danh sách đang có; lớp lưu trữ nằm ở dòng riêng nên không tính.
    assert.ok(within(the).getByText("1 lớp đang học · 2 lớp đang mở đăng ký"));
    assert.equal(screen.queryAllByText(/Vai của/).length, 0);
    assert.equal(screen.queryAllByRole("link", { name: /Xem lịch buổi/ }).length, 0);
  } finally {
    restore();
  }
});

test("Lớp tôi dạy: cả thẻ là một link (mã lớp · tên không cắt · metadata một dòng · chip · chevron), vế dữ liệu thiếu thì bỏ", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [
      lop("1", { status: "enrollment_open", code: "NC-K01", title: "Nâng cao — Lớp 1 rất dài để thử xem tên có xuống dòng không", start_date: "2026-10-20", enrolled_count: 0, capacity: 10 }),
      lop("2", { status: "in_progress", code: "CB-K02", title: "Cơ bản — Lớp 2", start_date: "" }),
    ] }],
  });
  try {
    renderInShell(<GiangVienCohortsPage />);
    const link = await waitFor(() => screen.getByRole("link", { name: /NC-K01/ }));
    assert.equal(link.getAttribute("href"), "/giang-vien/1");
    assert.ok(within(link).getByText("NC-K01"));
    const ten = within(link).getByText("Nâng cao — Lớp 1 rất dài để thử xem tên có xuống dòng không");
    for (const cat of ["truncate", "whitespace-nowrap", "overflow-hidden", "text-ellipsis"]) assert.equal(ten.classList.contains(cat), false, `tên lớp không được mang ${cat}`);
    assert.ok(within(link).getByText("Bắt đầu T3, 20/10 · 0/10 học viên"));
    assert.ok(within(link).getByText("Đang mở đăng ký"), "chip trạng thái nằm trong thẻ");
    assert.ok(link.querySelector("svg"), "chevron");
    assert.match(link.className, /min-h-11/);
    // `start_date` rỗng ⇒ bỏ vế "Bắt đầu …", giữ vế sĩ số.
    assert.ok(within(screen.getByRole("link", { name: /CB-K02/ })).getByText("1/30 học viên"));
  } finally {
    restore();
  }
});

test("Lớp tôi dạy: lớp lưu trữ ẩn tới khi bấm 'Xem' (aria-expanded đổi), dòng ghi đúng số lớp", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [
      lop("1", { status: "in_progress", code: "CB-K01" }),
      lop("2", { status: "archived", code: "OLD-K02" }),
      lop("3", { status: "archived", code: "OLD-K03" }),
    ] }],
  });
  try {
    renderInShell(<GiangVienCohortsPage />);
    await waitFor(() => assert.ok(screen.getByText("Đã lưu trữ (2 lớp)")));
    assert.equal(screen.queryAllByText("OLD-K02").length, 0, "lớp lưu trữ chưa hiện");
    assert.ok(screen.getByRole("link", { name: /CB-K01/ }));
    const xem = screen.getByRole("button", { name: "Xem" });
    assert.equal(xem.getAttribute("aria-expanded"), "false");
    await act(async () => { await userEvent.click(xem); });
    assert.equal(xem.getAttribute("aria-expanded"), "true");
    assert.deepEqual(
      ["OLD-K02", "OLD-K03"].map((ma) => screen.getByRole("link", { name: new RegExp(ma) }).getAttribute("href")),
      ["/giang-vien/2", "/giang-vien/3"],
    );
    await act(async () => { await userEvent.click(xem); });
    assert.equal(screen.queryAllByText("OLD-K02").length, 0, "bấm lần nữa thì ẩn lại");
  } finally {
    restore();
  }
});

// ── Trang chủ giảng viên: dòng "Sắp tới" và eyebrow ──

test("Sắp tới 390: mã lớp nằm ngoài vùng cắt chữ, tên bài dài chỉ cắt phần tên", async () => {
  const { restore } = await moHomeCoBuoi();
  try {
    const sapToi = screen.getByText("Sắp tới").closest("section")!;
    const ma = within(sapToi).getByText("K12");
    for (let el: HTMLElement | null = ma; el !== null && el !== sapToi; el = el.parentElement) {
      assert.equal(el.classList.contains("truncate"), false, `mã lớp nằm trong phần tử bị cắt: ${el.outerHTML.slice(0, 120)}`);
    }
    assert.match(ma.className, /\bshrink-0\b/, "mã lớp không bị co khi tên bài dài");
    assert.ok(within(sapToi).getByText("Bài 29").classList.contains("truncate"), "tên bài vẫn được cắt khi dài");
  } finally {
    cleanup();
    restore();
  }
});

test("Eyebrow 'Giảng viên' ở trang chủ và Bài cần chấm là cùng một eyebrow của Thẻ đầu trang", async () => {
  const eyebrowClass = async (ui: ReactElement) => {
    const net = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("12")] }] });
    try {
      renderInShell(ui);
      const p = await waitFor(() => {
        const found = Array.from(document.querySelectorAll("main p")).find((node) => node.textContent === "Giảng viên");
        assert.ok(found, "không thấy eyebrow 'Giảng viên'");
        return found as HTMLElement;
      });
      return p.className;
    } finally {
      cleanup();
      net.restore();
    }
  };
  const trangChu = await eyebrowClass(<GiangVienPage />);
  const baiCanCham = await eyebrowClass(<BaiCanChamPage />);
  assert.equal(baiCanCham, trangChu);
  assert.match(trangChu, /\bkieu-label-sm\b/, "bậc Eyebrow của Thẻ đầu trang");
});

test("C5: lớp tự học chỉ hiện bài theo order_index, không hiện trạng thái hay công cụ buổi học", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12", { delivery_mode: "self_paced", self_paced_pace_days: 3 })] }],
    sessions: [
      buoi(3, { lesson: { id: 3, order_index: 3, title: "Bài ba" } }),
      buoi(1, { lesson: { id: 1, order_index: 1, title: "Bài một" } }),
      buoi(2, { lesson: { id: 2, order_index: 2, title: "Bài hai" } }),
    ],
  });
  try {
    await moManChiTiet("12");
    await waitFor(() => assert.ok(screen.getByText("Lớp tự học · nhịp gợi ý 3 ngày/bài")));
    const items = screen.getAllByRole("listitem");
    assert.deepEqual(items.map((item) => item.textContent), ["Bài 1 · Bài một", "Bài 2 · Bài hai", "Bài 3 · Bài ba"]);
    for (const item of items) {
      assert.doesNotMatch(item.textContent ?? "", /Sắp diễn ra|Mở phòng học|Mật khẩu|Tự mở lúc|Check-in|Ghi hình|Hạn nộp bài/);
      assert.equal(item.querySelector("details"), null);
    }
  } finally {
    cleanup();
    restore();
  }
});

test("Home: khối \"Sắp tới\" là Card Thường có khung như các khối cùng cột", async () => {
  const { restore } = await moHomeCoBuoi();
  try {
    const khoi = screen.getByText("Sắp tới").closest("section");
    assert.ok(khoi);
    assert.equal(khoi.getAttribute("data-variant"), "thuong");
    assert.match(khoi.className, /\bborder\b/);
    assert.match(khoi.className, /rounded-\[var\(--radius-lg\)\]/);
  } finally {
    restore();
  }
});

// ── P1-D: trang chủ giảng viên theo mẫu `71:271` ──

const NGAY_XA = (ngay: number) => ({
  session_date: `2999-01-${String(ngay).padStart(2, "0")}T13:00:00.000Z`,
  end_time: `2999-01-${String(ngay).padStart(2, "0")}T15:00:00.000Z`,
});

test("Home: Thẻ đầu trang 'Chào …' (không 'Xin chào'), eyebrow Giảng viên, h1 Tổng quan; không còn icon cạnh tiêu đề", async () => {
  const { restore } = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("12")] }], sessions: [] });
  try {
    renderInShell(<GiangVienPage />);
    const h1 = await waitFor(() => screen.getByRole("heading", { level: 1, name: "Tổng quan" }));
    assert.ok(h1.querySelector("svg") === null, "không icon cạnh tiêu đề");
    const the = h1.parentElement!;
    assert.equal(the.getAttribute("data-variant"), "thuong");
    assert.ok(within(the).getByText(/^Chào \S/), "lời chào nằm trong thẻ, không đứng trần trên nền");
    assert.equal(screen.queryAllByText(/Xin chào/).length, 0);
    assert.ok(within(the).getByText("Giảng viên"));
    assert.equal(screen.queryAllByText("Trang chủ giảng viên").length, 0);
  } finally {
    restore();
  }
});

test("Home: đúng MỘT Card Nổi bật là 'Buổi dạy tiếp theo' — h2 'Buổi N', 'mã lớp · tên lớp', giờ Số chính, 'ngày · N học viên', một nút chính", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12", { enrolled_count: 7 })] }],
    sessions: [buoi(17, NGAY_XA(2)), buoi(29, NGAY_XA(3))],
  });
  try {
    renderInShell(<GiangVienPage />);
    await waitFor(() => assert.ok(screen.getByText("Buổi dạy tiếp theo")));
    const noiBat = Array.from(document.querySelectorAll<HTMLElement>('main [data-variant="noi-bat"]'));
    assert.equal(noiBat.length, 1, "mỗi màn tối đa một thẻ Nổi bật");
    const the = noiBat[0]!;
    assert.match(within(the).getByText("Buổi dạy tiếp theo").className, /kieu-label-sm uppercase/);
    assert.ok(within(the).getByRole("heading", { level: 2, name: "Bài 17" }), "tên buổi không lặp 'Buổi N · Buổi N'");
    assert.ok(within(the).getByText("K12 · Lớp 12"));
    const gio = within(the).getByText("20:00 – 22:00");
    assert.match(gio.className, /kieu-display tabular-nums/);
    assert.match(within(the).getByText(/học viên$/).textContent ?? "", /^T\d, 02\/01\/2999 · 7 học viên$/);
    assert.equal(within(the).getAllByRole("link").length, 1, "một nút chính (không có 'Bắt đầu dạy' khi API không cho)");
    assert.equal(within(the).getByRole("link", { name: "Mở buổi học" }).getAttribute("href"), "/giang-vien/12/buoi/17");
  } finally {
    restore();
  }
});

test("Home: câu múi giờ 'Tất cả giờ theo …' đúng MỘT lần cả màn — ở 'Sắp tới' khi có, không thì ở thẻ buổi dạy tiếp theo", async () => {
  for (const [sessions, oThe] of [[[buoi(17, NGAY_XA(2)), buoi(29, NGAY_XA(3))], "Sắp tới"], [[buoi(17, NGAY_XA(2))], "noi-bat"]] as const) {
    const { restore } = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("12")] }], sessions: [...sessions] });
    try {
      renderInShell(<GiangVienPage />);
      await waitFor(() => assert.ok(screen.getByText("Buổi dạy tiếp theo")));
      const cau = screen.getAllByText(/^Tất cả giờ theo /);
      assert.equal(cau.length, 1, "một câu múi giờ cho cả màn");
      assert.equal(cau[0]!.textContent, "Tất cả giờ theo Giờ Việt Nam (GMT+7).");
      const the = oThe === "noi-bat" ? document.querySelector<HTMLElement>('main [data-variant="noi-bat"]')! : screen.getByRole("heading", { name: "Sắp tới" }).closest("section")!;
      assert.ok(the.contains(cau[0]!), `câu nằm ở ${oThe}`);
    } finally {
      restore();
      cleanup();
    }
  }
});

test("Home: Cần xử lý rỗng ⇒ EmptyState trong thẻ; có việc ⇒ số + nút 'Xem bài cần chấm'", async () => {
  const rong = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("12")] }], sessions: [buoi(17, NGAY_XA(2))] });
  try {
    renderInShell(<GiangVienPage />);
    const tieuDe = await waitFor(() => screen.getByText("Không có việc cần xử lý."));
    const khoi = tieuDe.parentElement!;
    for (const cls of ["bg-background", "text-left", "rounded-[var(--radius)]"]) assert.ok(khoi.classList.contains(cls), `EmptyState thiếu ${cls}`);
    assert.ok(within(khoi).getByText("Bài nộp cần chấm sẽ hiện ở đây."));
    assert.ok(screen.getByRole("heading", { level: 2, name: "Cần xử lý" }).closest("section")?.contains(khoi));
    assert.equal(screen.queryAllByRole("link", { name: /Xem bài cần chấm/ }).length, 0);
  } finally {
    rong.restore();
    cleanup();
  }
  const co = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [buoi(17, NGAY_XA(2))],
    progressByCohort: { "12": { data: { pending_review_count: 2, students_missing_count: 1, assignments: [], students: [] } } },
  });
  try {
    renderInShell(<GiangVienPage />);
    await waitFor(() => assert.ok(screen.getByText("2 bài cần chấm")));
    assert.equal(screen.queryAllByText("Không có việc cần xử lý.").length, 0);
    const xem = screen.getByRole("link", { name: /Xem bài cần chấm/ });
    assert.equal(xem.getAttribute("href"), "/giang-vien/bai-can-cham");
    assert.ok(screen.getByRole("link", { name: "Mở buổi học" }).classList.contains("bg-primary"));
    assert.ok(xem.classList.contains("bg-secondary"), "có buổi dạy tiếp theo ⇒ 'Mở buổi học' là nút chính duy nhất");
  } finally {
    co.restore();
  }
});

test("Home: 'Sắp tới' là Dòng buổi 'Buổi N · mã lớp' + ngày giờ + chevron, không chip trạng thái", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [buoi(17, NGAY_XA(2)), buoi(29, NGAY_XA(3))],
  });
  try {
    renderInShell(<GiangVienPage />);
    const khoi = (await waitFor(() => screen.getByRole("heading", { level: 2, name: "Sắp tới" }))).closest("section")!;
    const dong = within(khoi).getByRole("link", { name: /Bài 29/ });
    assert.match(dong.textContent ?? "", /^Bài 29· K12T\d, 03\/01\/2999 · 20:00 – 22:00$/);
    assert.ok(dong.querySelector("svg"), "chevron");
    assert.match(dong.className, /min-h-11/);
    assert.equal(within(khoi).queryAllByText(/Chưa mở|Sắp diễn ra|Đang diễn ra|Đã học xong/).length, 0, "không chip");
  } finally {
    restore();
  }
});

test("Home: không có lớp / không có buổi ⇒ thẻ 'Buổi dạy tiếp theo' là Card Thường chứa EmptyState, không thẻ Nổi bật", async () => {
  const { restore } = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("12")] }], sessions: [] });
  try {
    renderInShell(<GiangVienPage />);
    const tieuDe = await waitFor(() => screen.getByText("Chưa có buổi dạy nào sắp tới."));
    assert.equal(document.querySelectorAll('main [data-variant="noi-bat"]').length, 0);
    assert.ok(screen.getByRole("heading", { level: 2, name: "Buổi dạy tiếp theo" }).closest("section")?.contains(tieuDe));
    assert.ok(tieuDe.parentElement!.classList.contains("bg-background"), "EmptyState");
  } finally {
    restore();
  }
});

test("Home: thẻ Bé Thông giảng viên là Card Thường mang tiêu đề 'Hỏi Bé Thông'", async () => {
  const { restore } = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("12")] }], sessions: [] });
  try {
    renderInShell(<GiangVienPage />);
    const aside = await waitFor(() => screen.getByRole("complementary", { name: "Trợ lý Bé Thông" }));
    assert.ok(within(aside).getByRole("heading", { level: 2, name: "Hỏi Bé Thông" }));
    const the = within(aside).getByRole("region", { name: "Bé Thông" });
    assert.equal(the.getAttribute("data-variant"), "thuong");
  } finally {
    restore();
  }
});

// ── P1-D: danh sách buổi staff theo mẫu `71:1242` ──

test("danh sách buổi staff: hai thẻ 'Đã diễn ra' / 'Sắp tới' đúng nhóm; Dòng buổi là link có tên · ngày giờ · chip · chevron", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [buoi(1, { is_released: true }), buoi(2, { is_released: true }), buoi(3, NGAY_XA(1))],
  });
  try {
    await moManLopDaTai();
    const daDienRa = screen.getByRole("region", { name: "Đã diễn ra" });
    const sapToi = screen.getByRole("region", { name: "Sắp tới" });
    assert.deepEqual(hrefCacDong(daDienRa), ["/giang-vien/12/buoi/1", "/giang-vien/12/buoi/2"]);
    assert.deepEqual(hrefCacDong(sapToi), ["/giang-vien/12/buoi/3"]);
    const buoi1 = within(daDienRa).getAllByRole("listitem")[0]!;
    assert.ok(within(buoi1).getByText("Bài 1"));
    assert.match(within(buoi1).getByText(/14\/09/).textContent ?? "", /^T2, 14\/09(\/2026)? · 20:00 – 22:00$/);
    assert.ok(within(buoi1).getByText("Đã học xong"), "chip sessionBadgeAt");
    assert.ok(within(sapToi).getByText("Chưa mở"));
    for (const li of screen.getAllByRole("listitem")) {
      assert.equal(li.querySelectorAll("a").length, 1, "cả hàng là MỘT link");
      assert.equal(li.querySelectorAll("svg.lucide-chevron-right").length, 1, "chevron phải");
    }
  } finally {
    restore();
  }
});

/** `href` của các Dòng buổi trong một thẻ, theo thứ tự. */
function hrefCacDong(the: HTMLElement): (string | null | undefined)[] {
  return within(the).getAllByRole("listitem").map((li) => li.querySelector("a")?.getAttribute("href"));
}

async function moManLopDaTai() {
  await moManChiTiet("12");
  await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "Lớp 12" })));
  await waitFor(() => assert.ok(screen.getAllByRole("listitem").length > 0));
}

test("danh sách buổi staff: 'Sắp tới' hiện 3 buổi tới khi bấm 'Xem thêm N buổi' (aria-expanded); 'Đã diễn ra' không bị gom", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [buoi(1), buoi(2), ...[3, 4, 5, 6, 7].map((id) => buoi(id, NGAY_XA(id)))],
  });
  try {
    await moManLopDaTai();
    const sapToi = screen.getByRole("region", { name: "Sắp tới" });
    assert.deepEqual(hrefCacDong(sapToi), [3, 4, 5].map((id) => `/giang-vien/12/buoi/${id}`));
    assert.equal(within(screen.getByRole("region", { name: "Đã diễn ra" })).getAllByRole("listitem").length, 2);
    const xem = within(sapToi).getByRole("button", { name: "Xem thêm 2 buổi →" });
    assert.equal(xem.getAttribute("aria-expanded"), "false");
    await act(async () => { await userEvent.click(xem); });
    assert.deepEqual(hrefCacDong(sapToi), [3, 4, 5, 6, 7].map((id) => `/giang-vien/12/buoi/${id}`));
    const thuGon = within(sapToi).getByRole("button", { name: "Thu gọn" });
    assert.equal(thuGon.getAttribute("aria-expanded"), "true");
    await act(async () => { await userEvent.click(thuGon); });
    assert.equal(within(sapToi).getAllByRole("listitem").length, 3);
  } finally {
    restore();
  }
});

test("danh sách buổi staff: đúng 3 buổi sắp tới ⇒ không có nút 'Xem thêm'", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [3, 4, 5].map((id) => buoi(id, NGAY_XA(id))),
  });
  try {
    await moManLopDaTai();
    assert.equal(screen.queryAllByRole("button", { name: /Xem thêm/ }).length, 0);
    assert.equal(screen.queryAllByRole("region", { name: "Đã diễn ra" }).length, 0, "không có buổi đã qua ⇒ không có thẻ rỗng");
  } finally {
    restore();
  }
});

test("danh sách buổi staff: câu múi giờ 'Tất cả giờ theo …' đúng MỘT lần cả màn, ở chân thẻ cuối; không còn nhãn múi giờ ở đầu trang", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [buoi(1), buoi(3, NGAY_XA(1))],
  });
  try {
    await moManLopDaTai();
    const cau = screen.getAllByText("Tất cả giờ theo Giờ Việt Nam (GMT+7).");
    assert.equal(cau.length, 1);
    assert.ok(screen.getByRole("region", { name: "Sắp tới" }).contains(cau[0]!), "ở thẻ cuối");
    // Không đuôi múi giờ từng dòng.
    for (const li of screen.getAllByRole("listitem")) assert.doesNotMatch(li.textContent ?? "", /GMT|Giờ Việt Nam/);
  } finally {
    cleanup();
    restore();
  }
  // Chỉ có buổi đã qua ⇒ câu nằm ở thẻ "Đã diễn ra".
  const chiQua = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("12")] }], sessions: [buoi(1)] });
  try {
    await moManLopDaTai();
    const cau = screen.getAllByText("Tất cả giờ theo Giờ Việt Nam (GMT+7).");
    assert.equal(cau.length, 1);
    assert.ok(screen.getByRole("region", { name: "Đã diễn ra" }).contains(cau[0]!));
  } finally {
    chiQua.restore();
  }
});

// ── P1-D: khối Thiếu nhân sự ──

test("Thiếu nhân sự: có buổi thiếu ⇒ MỘT khối cảnh báo (eyebrow warning, nền warning-fill) với câu đếm đúng; không còn chip 'Thiếu …' ở từng buổi", async () => {
  const dayDu = { lead: { user_id: "5", ho_ten: "An" }, assistant: { user_id: "6", ho_ten: "Bình" }, technician: null, missingLead: false, missingAssistant: false };
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [buoi(1), buoi(2), buoi(3, { ...NGAY_XA(1), staffing: dayDu })],
  });
  try {
    await moManLopDaTai();
    const khoi = screen.getAllByRole("region", { name: "Thiếu nhân sự" });
    assert.equal(khoi.length, 1, "một khối, không lặp");
    assert.match(khoi[0]!.className, /bg-warning-fill/);
    assert.match(within(khoi[0]!).getByText("Thiếu nhân sự").className, /text-warning-ink/);
    assert.ok(within(khoi[0]!).getByText(/^2 trong 3 buổi chưa có Giảng viên chính và Trợ giảng\./));
    assert.equal(screen.queryAllByText(/^Thiếu (Giảng viên chính|Trợ giảng)$/).length, 0, "không chip lặp ở từng buổi");
    // Khối nằm ở đầu tab buổi, trước hai thẻ buổi.
    assert.ok(khoi[0]!.compareDocumentPosition(screen.getByRole("region", { name: "Đã diễn ra" })) & Node.DOCUMENT_POSITION_FOLLOWING);
  } finally {
    restore();
  }
});

test("Thiếu nhân sự: không buổi nào thiếu ⇒ không có khối", async () => {
  const dayDu = { lead: { user_id: "5", ho_ten: "An" }, assistant: { user_id: "6", ho_ten: "Bình" }, technician: null, missingLead: false, missingAssistant: false };
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [buoi(1, { staffing: dayDu }), buoi(3, { ...NGAY_XA(1), staffing: dayDu })],
  });
  try {
    await moManLopDaTai();
    assert.equal(screen.queryAllByRole("region", { name: "Thiếu nhân sự" }).length, 0);
  } finally {
    restore();
  }
});

// ── P1-D: Thẻ đầu trang các trang giảng viên còn lại ──

test("lớp tự học: một thẻ 'Bài học', không câu múi giờ, phụ đề giữ 'Lớp tự học · nhịp gợi ý …'", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12", { delivery_mode: "self_paced", self_paced_pace_days: 3 })] }],
    sessions: [buoi(1, { lesson: { id: 1, order_index: 1, title: "Bài một" } })],
  });
  try {
    await moManLopDaTai();
    assert.ok(screen.getByRole("region", { name: "Bài học" }));
    assert.equal(screen.queryAllByText(/Tất cả giờ theo/).length, 0);
    assert.ok(screen.getByText("Lớp tự học · nhịp gợi ý 3 ngày/bài"));
  } finally {
    restore();
  }
});

// ── P1-F: trang buổi `/giang-vien/[cohortId]/buoi/[sessionId]` ──

async function moTrangBuoi(cohortId: string, sessionId: string) {
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <GiangVienSessionPage params={Promise.resolve({ cohortId, sessionId })} />
      </Suspense>,
    );
  });
}

/** Mở trang buổi và chờ tới khi thẻ đầu trang (h1) hiện. */
async function moTrangBuoiDaTai(cohortId: string, sessionId: string) {
  await moTrangBuoi(cohortId, sessionId);
  await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1 })));
}

const BUOI_XA = (id: number, over: Record<string, unknown> = {}) =>
  buoi(id, { session_date: "2999-01-01T13:00:00.000Z", end_time: "2999-01-01T15:00:00.000Z", ...over });
const BUOI_DA_QUA = (id: number, over: Record<string, unknown> = {}) =>
  buoi(id, { session_date: "2020-01-01T13:00:00.000Z", end_time: "2020-01-01T15:00:00.000Z", is_released: true, ...over });

function tieuDeCacThe(): (string | null)[] {
  return within(document.querySelector("main") as HTMLElement)
    .getAllByRole("heading", { level: 2 })
    .map((h) => h.textContent);
}

test("trang buổi GV: Thẻ đầu trang (← tên lớp, mã lớp, h1, ngày giờ, chip) rồi đủ các thẻ theo đúng thứ tự", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [BUOI_XA(7), BUOI_XA(8)],
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    const h1 = screen.getByRole("heading", { level: 1 });
    assert.equal(h1.textContent, "Bài 7");
    const dau = h1.closest("section") as HTMLElement;
    assert.equal(within(dau).getByRole("link", { name: /Lớp 12/ }).getAttribute("href"), "/giang-vien/12");
    assert.ok(within(dau).getByText("K12"), "eyebrow mã lớp");
    assert.match(within(dau).getByText(/20:00 – 22:00/).textContent ?? "", /^T\d, 01\/01\/2999 · 20:00 – 22:00$/);
    assert.ok(within(dau).getByText("Chưa mở"), "chip trạng thái");
    assert.equal(within(dau).getAllByText("Tất cả giờ theo Giờ Việt Nam (GMT+7).").length, 1);
    assert.deepEqual(tieuDeCacThe(), ["Phòng học", "Nhân sự buổi", "Địa điểm", "Check-in", "Bài tập", "Ghi hình"]);
    // Mọi chữ nằm trong thẻ: không có `<p>`/chữ trực tiếp dưới <main>.
    const main = document.querySelector("main") as HTMLElement;
    assert.equal(Array.from(main.children).every((c) => c.matches("section, div[data-variant]")), true);
  } finally {
    restore();
  }
});

test("trang buổi GV: KHÔNG có nút Mở buổi, ô chọn nhân sự, gợi ý học bù — dù buổi chưa mở và có bài tập", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [BUOI_XA(7, { co_bai_tap: true })],
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    assert.equal(screen.queryAllByRole("button", { name: /Mở buổi ngay/ }).length, 0);
    assert.equal(screen.queryAllByRole("combobox").length, 0);
    assert.equal(screen.queryAllByText(/học bù/i).length, 0);
  } finally {
    restore();
  }
});

test("trang buổi GV: nhân sự buổi là ba dòng chỉ xem — có tên thì hiện tên, thiếu người thì chip 'Chưa phân công'", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [BUOI_XA(7, { staffing: { lead: { user_id: "5", ho_ten: "An" }, assistant: null, technician: null, missingLead: false, missingAssistant: true } })],
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    const the = screen.getByRole("region", { name: "Nhân sự buổi" });
    const dong = within(the).getAllByRole("listitem");
    assert.deepEqual(dong.map((li) => li.querySelector("span")?.textContent), ["Giảng viên chính", "Trợ giảng", "Kỹ thuật"]);
    assert.ok(within(dong[0]!).getByText("An"));
    assert.ok(within(dong[1]!).getByText("Chưa phân công"));
    assert.ok(within(dong[2]!).getByText("Chưa phân công"));
    assert.equal(within(the).queryAllByText("Chưa phân công").length, 2);
  } finally {
    restore();
  }
});

test("trang buổi GV: thẻ Bài tập có form hạn nộp và ô bắt buộc như quản trị; buổi không có bài tập ⇒ không có ô bắt buộc", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [
      BUOI_XA(7, { co_bai_tap: true, bai_tap_bat_buoc: true, assignment_deadline: null }),
      BUOI_XA(9, { co_bai_tap: false, assignment_deadline: null }),
    ],
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    let the = screen.getByRole("region", { name: "Bài tập" });
    assert.ok(within(the).getByLabelText(/Hạn nộp \(giờ Việt Nam\)/));
    assert.ok(within(the).getByRole("button", { name: "Lưu" }));
    const oBatBuoc = within(the).getByRole("checkbox", { name: "Bài tập buổi này bắt buộc để cấp chứng nhận" }) as HTMLInputElement;
    assert.equal(oBatBuoc.checked, true);
    cleanup();

    await moTrangBuoiDaTai("12", "9");
    the = screen.getByRole("region", { name: "Bài tập" });
    assert.ok(within(the).getByLabelText(/Hạn nộp \(giờ Việt Nam\)/));
    assert.equal(within(the).queryAllByRole("checkbox").length, 0);
  } finally {
    cleanup();
    restore();
  }
});

test("trang buổi GV: Địa điểm — luôn gập; chưa có ⇒ tóm tắt 'Online', đã có ⇒ 'tên · địa chỉ'", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [BUOI_XA(7), BUOI_XA(8, { location: { name: "Phòng 302", address: "120 Nguyễn Văn Linh", map_url: null } })],
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    let the = screen.getByRole("region", { name: "Địa điểm" });
    let details = the.querySelector("details") as HTMLDetailsElement;
    assert.equal(details.open, false, "chưa có địa điểm (buổi online) ⇒ gập");
    const tomTatOnline = details.querySelector(":scope > summary") as HTMLElement;
    assert.ok(tomTatOnline.textContent?.includes("Online"));
    await userEvent.click(tomTatOnline);
    assert.equal(details.open, true, "bấm tóm tắt ⇒ mở form");
    assert.ok(within(the).getByLabelText("Tên nơi học"));
    cleanup();

    await moTrangBuoiDaTai("12", "8");
    the = screen.getByRole("region", { name: "Địa điểm" });
    details = the.querySelector("details") as HTMLDetailsElement;
    assert.equal(details.open, false, "đã có địa điểm ⇒ gập");
    const tomTat = details.querySelector(":scope > summary") as HTMLElement;
    assert.ok(tomTat.textContent?.includes("Phòng 302 · 120 Nguyễn Văn Linh"));
    assert.ok(!tomTat.textContent?.includes("Online"), "đã có địa điểm ⇒ không ghi Online");
    assert.ok(tomTat.className.split(/\s+/).includes("min-h-11"), "vùng chạm >= 44");
    assert.ok(tomTat.querySelector("svg.lucide-chevron-down"), "có chevron");
    // Chạm để mở; chữ đang gõ không mất khi gập lại.
    await userEvent.click(tomTat);
    assert.equal(details.open, true);
    const o = within(the).getByLabelText("Tên nơi học") as HTMLInputElement;
    await userEvent.type(o, " (mới)");
    await userEvent.click(tomTat);
    assert.equal(details.open, false);
    assert.equal(o.value, "Phòng 302 (mới)");
  } finally {
    cleanup();
    restore();
  }
});

test("trang buổi GV: Ghi hình — chưa kết thúc ⇒ không form, có câu; đã kết thúc ⇒ có form dán recording; check-in ẩn khi đã kết thúc", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [BUOI_XA(7), BUOI_DA_QUA(8)],
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    let the = screen.getByRole("region", { name: "Ghi hình" });
    assert.ok(within(the).getByText("Buổi này chưa kết thúc — chưa dán được recording."));
    assert.equal(the.querySelectorAll('input[placeholder*="youtu"]').length, 0);
    assert.equal(screen.queryAllByRole("region", { name: "Chương của bản ghi" }).length, 0, "buổi chưa kết thúc ⇒ không có thẻ Chương của bản ghi");
    assert.ok(within(screen.getByRole("region", { name: "Check-in" })).getByRole("button", { name: /Mở check-in/ }));
    cleanup();

    await moTrangBuoiDaTai("12", "8");
    the = screen.getByRole("region", { name: "Ghi hình" });
    // Form dán link YouTube và form chương nằm ở thẻ "Chương của bản ghi" ngay dưới thẻ Ghi hình (Figma 565:6574).
    const chuong = screen.getByRole("region", { name: "Chương của bản ghi" });
    await waitFor(() => assert.ok(within(chuong).getByText("Link YouTube (dùng khi không có bản ghi Zoom)")));
    assert.equal(within(the).queryAllByText("Link YouTube (dùng khi không có bản ghi Zoom)").length, 0);
    assert.equal(within(the).queryAllByText("Buổi này chưa kết thúc — chưa dán được recording.").length, 0);
    assert.equal(screen.queryAllByRole("region", { name: "Check-in" }).length, 0, "buổi đã kết thúc ⇒ ẩn thẻ Check-in");
    assert.equal(screen.queryAllByRole("button", { name: /Mở check-in/ }).length, 0);
    assert.ok(
      within(screen.getByRole("region", { name: "Địa điểm" })).getByLabelText("Tên nơi học"),
      "buổi đã kết thúc vẫn sửa được địa điểm",
    );
  } finally {
    cleanup();
    restore();
  }
});

test("trang buổi GV: Phòng học — buổi chưa mở vẫn có tên bài, link phòng + mật khẩu; 'Tự mở lúc' theo giờ LỚP và hằng số chung (S-02/S-12/S-19)", async () => {
  // Múi giờ lớp phải LỆCH giờ máy, nếu không test không phân biệt được (cùng lý do S-19 cũ).
  const MAY = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.notEqual(
    new Intl.DateTimeFormat("en-GB", { timeZone: MAY, hour: "2-digit", hour12: false }).format(new Date(0)),
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tokyo", hour: "2-digit", hour12: false }).format(new Date(0)),
    "fixture phải lệch giờ so với máy",
  );
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12", { timezone: "Asia/Tokyo" })] }],
    sessions: [BUOI_XA(7)],
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    const the = screen.getByRole("region", { name: "Phòng học" });
    // 13:00Z ⇒ 22:00 Tokyo; SESSION_RELEASE_LEAD_MINUTES = 60 ⇒ 12:00Z ⇒ 21:00 Tokyo.
    assert.ok(within(screen.getByRole("heading", { level: 1 }).closest("section")!).getByText(/22:00 – /));
    assert.ok(within(the).getByText(/Tự mở lúc 21:00/));
    const link = within(the).getByRole("link", { name: /Mở phòng học \(Zoom\)/ });
    assert.equal(link.getAttribute("href"), "https://example.test/phong");
    assert.match(the.textContent ?? "", /Mật khẩu: 123456/);
    assert.equal(screen.queryAllByText(/Nội dung buổi học sẽ hiện khi lớp mở/).length, 0);
  } finally {
    restore();
  }
});

test("trang buổi GV: buổi đã huỷ không có thẻ Phòng học, Địa điểm, Check-in, Ghi hình (vẫn có Nhân sự buổi, Bài tập)", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [BUOI_XA(7, { status: "cancelled" }), BUOI_XA(8)],
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1 })));
    assert.deepEqual(tieuDeCacThe(), ["Nhân sự buổi", "Bài tập"], "buổi huỷ chỉ còn Nhân sự buổi và Bài tập (trang GV không có thẻ Điểm danh)");
    assert.equal(screen.queryAllByRole("region", { name: "Phòng học" }).length, 0);
    assert.equal(screen.queryAllByRole("link", { name: /Mở phòng học/ }).length, 0);
    assert.doesNotMatch(document.body.textContent ?? "", /Mật khẩu|123456|Tự mở lúc/);
    cleanup();

    // Đối chứng: cùng dữ liệu nhưng buổi chưa huỷ vẫn đủ thẻ.
    await moTrangBuoiDaTai("12", "8");
    await waitFor(() => assert.ok(screen.getByRole("region", { name: "Phòng học" })));
    assert.deepEqual(tieuDeCacThe(), ["Phòng học", "Nhân sự buổi", "Địa điểm", "Check-in", "Bài tập", "Ghi hình"]);
  } finally {
    cleanup();
    restore();
  }
});

test("trang buổi GV: buổi đã mở không có 'Tự mở lúc'; buổi đã kết thúc ẩn link phòng, mật khẩu, 'Chưa có link phòng học'", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [BUOI_XA(7, { is_released: true }), BUOI_DA_QUA(8)],
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    assert.equal(screen.queryAllByText(/Tự mở lúc/).length, 0);
    assert.ok(screen.getByRole("link", { name: /Mở phòng học/ }));
    cleanup();

    await moTrangBuoiDaTai("12", "8");
    await waitFor(() => assert.ok(screen.getByText("Đã học xong")));
    assert.equal(screen.queryAllByRole("link", { name: /Mở phòng học/ }).length, 0);
    assert.doesNotMatch(document.body.textContent ?? "", /Mật khẩu|123456|Chưa có link phòng học|Tự mở lúc/);
    assert.equal(screen.queryAllByRole("region", { name: "Phòng học" }).length, 0, "không còn gì để hiện ⇒ không có thẻ rỗng");
  } finally {
    cleanup();
    restore();
  }
});

test("trang buổi GV: meeting_url = null và không địa điểm ⇒ 'Chưa có link phòng học.', không nút phòng, không chữ null (S-20)", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [BUOI_XA(7, { meeting_url: null, meeting_passcode: null })],
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    assert.ok(screen.getByText("Chưa có link phòng học."));
    assert.equal(screen.queryAllByRole("link", { name: /Mở phòng học/ }).length, 0);
    assert.equal(screen.queryAllByText(/null/).length, 0);
  } finally {
    restore();
  }
});

test("trang buổi GV: buổi chỉ học tại chỗ (có địa điểm, không link) ⇒ không câu 'Chưa có link phòng học.'", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [BUOI_XA(7, { meeting_url: null, meeting_passcode: null, meeting_provider: null, location: { name: "Phòng 302", address: "120 Nguyễn Văn Linh", map_url: null } })],
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    assert.equal(screen.queryAllByText("Chưa có link phòng học.").length, 0);
  } finally {
    restore();
  }
});

test("trang buổi GV: không có buổi trong danh sách ⇒ EmptyState 'Không tìm thấy buổi học này' + link về trang lớp", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [BUOI_XA(7)],
  });
  try {
    await moTrangBuoi("12", "999");
    await waitFor(() => assert.ok(screen.getByText("Không tìm thấy buổi học này")));
    assert.equal(screen.getByRole("link", { name: "Về trang lớp" }).getAttribute("href"), "/giang-vien/12");
    assert.equal(screen.queryAllByRole("region", { name: "Phòng học" }).length, 0);
  } finally {
    restore();
  }
});

test("trang buổi GV: lớp tự học không có trang buổi ⇒ cùng màn 'Không tìm thấy buổi học này'", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12", { delivery_mode: "self_paced", self_paced_pace_days: 3 })] }],
    sessions: [buoi(7)],
  });
  try {
    await moTrangBuoi("12", "7");
    await waitFor(() => assert.ok(screen.getByText("Không tìm thấy buổi học này")));
  } finally {
    restore();
  }
});

test("trang buổi GV: R-39 trả 403 ⇒ màn 403; R-16 không thấy lớp ⇒ vẫn hiện trang, tiêu đề lùi 'Lớp #<id>', giờ theo UTC", async () => {
  const cam = stubNet({ cohortPages: [{ next_cursor: null, data: [lop("12")] }], sessions: [], sessionsStatus: 403 });
  try {
    await moTrangBuoi("12", "7");
    await waitFor(() => assert.ok(screen.getByRole("alert")));
    assert.equal(screen.queryAllByRole("heading", { level: 1 }).length, 0);
  } finally {
    cleanup();
    cam.restore();
  }
  const khongLop = stubNet({ cohortPages: [{ next_cursor: null, data: [] }], sessions: [BUOI_XA(7)] });
  try {
    await moTrangBuoiDaTai("12", "7");
    const dau = screen.getByRole("heading", { level: 1 }).closest("section") as HTMLElement;
    assert.ok(within(dau).getByRole("link", { name: /Lớp #12/ }));
    assert.ok(within(dau).getByText(/Giờ bên dưới hiển thị theo UTC/));
  } finally {
    cleanup();
    khongLop.restore();
  }
});

test("trang buổi GV: form địa điểm, hạn nộp, bài tập bắt buộc, ghi hình nằm thẳng trong thẻ, không có khung thứ hai", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [BUOI_XA(7, { co_bai_tap: true }), BUOI_DA_QUA(8, { co_bai_tap: true })],
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    const main = screen.getByRole("main");
    for (const el of [within(main).getByLabelText("Tên nơi học"), within(main).getByLabelText(/Hạn nộp/), within(main).getByLabelText(/Bài tập buổi này bắt buộc/)]) {
      assert.deepEqual(khungThuHaiTrongThe(el), [], `thẻ chứa ${el.tagName} có khung thứ hai`);
    }
    cleanup();
    await moTrangBuoiDaTai("12", "8");
    const url = within(screen.getByRole("main")).getByPlaceholderText("https://youtu.be/...");
    assert.deepEqual(khungThuHaiTrongThe(url), [], "thẻ Ghi hình có khung thứ hai");
  } finally {
    restore();
  }
});

test("trang buổi GV: buổi Zoom do LMS tạo (meeting_url = null) ⇒ nút 'Bắt đầu dạy' tới trang dạy, không câu 'Chưa có link phòng học.'", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [BUOI_XA(7, { meeting_url: null, meeting_passcode: null })],
    hostState: { status: 200, data: { enabled: true, opensAt: "2020-01-01T00:00:00.000Z", closesAt: "2999-01-01T15:00:00.000Z", mode: "host" } },
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    const the = screen.getByRole("region", { name: "Phòng học" });
    const nut = await within(the).findByRole("link", { name: "Bắt đầu dạy" });
    assert.equal(nut.getAttribute("href"), "/zoom/day.html?buoi=7");
    assert.equal(nut.tagName, "A", "trang dạy cần tải trang đầy đủ (COOP/COEP), không dùng next/link");
    assert.equal(screen.queryAllByText("Chưa có link phòng học.").length, 0);
  } finally {
    cleanup();
    restore();
  }
});

test("trang buổi GV: trợ giảng/kỹ thuật viên của buổi Zoom do LMS tạo ⇒ 'Vào phòng hỗ trợ', không 'Bắt đầu dạy'", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [BUOI_XA(7, { meeting_url: null, meeting_passcode: null })],
    hostState: { status: 200, data: { enabled: true, opensAt: "2020-01-01T00:00:00.000Z", closesAt: "2999-01-01T15:00:00.000Z", mode: "participant" } },
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    const nut = await screen.findByRole("link", { name: "Vào phòng hỗ trợ" });
    assert.equal(nut.getAttribute("href"), "/zoom/hoc.html?buoi=7&vai=nhan-su");
    assert.equal(screen.queryAllByRole("link", { name: "Bắt đầu dạy" }).length, 0);
    assert.equal(screen.queryAllByText("Chưa có link phòng học.").length, 0);
  } finally {
    cleanup();
    restore();
  }
});

test("trang buổi GV: buổi Zoom do LMS tạo nhưng chưa tới giờ mở phòng ⇒ nút tắt kèm giờ mở", async () => {
  const { restore } = stubNet({
    cohortPages: [{ next_cursor: null, data: [lop("12")] }],
    sessions: [BUOI_XA(7, { meeting_url: null, meeting_passcode: null })],
    hostState: { status: 200, data: { enabled: true, opensAt: "2998-12-31T12:30:00.000Z", closesAt: "2999-01-01T15:00:00.000Z", mode: "host" } },
  });
  try {
    await moTrangBuoiDaTai("12", "7");
    const nut = await screen.findByRole("button", { name: "Bắt đầu dạy" });
    assert.equal(nut.getAttribute("aria-disabled"), "true");
    assert.ok(screen.getByText(/Phòng mở lúc/));
  } finally {
    cleanup();
    restore();
  }
});
