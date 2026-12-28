/**
 * Biên mạng của màn staff (`SPEC-web-ui-staff §3.1, §5.4, §9`).
 *
 * BA BẤT BIẾN Ở ĐÂY, cả ba đều thuộc loại "sai mà không có gì báo":
 *
 * 1. **409 và 404 của lệnh mở buổi phải PHÂN BIỆT ĐƯỢC.** `409
 *    SESSION_ALREADY_RELEASED` là kết cục người dùng MUỐN (cron vừa mở trước);
 *    `404 SESSION_NOT_FOUND` là lỗi thật. Nhánh `!res.ok` của `request()` ném
 *    TRƯỚC khi đọc body, nên với nó hai ca này chỉ khác nhau con số — không đủ.
 * 2. **Đi hết cursor.** Dừng ở trang đầu ⇒ mất lớp/mất buổi ở trang sau, không
 *    lỗi, không đỏ, không ai biết (S-10, S-21, S-25).
 * 3. **`api.ts` không giữ câu chữ của màn hình.** Câu 403 cũ nói "nội dung học
 *    viên" — sai với màn staff (§6.2).
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  ApiError,
  getStaffCohortProgress,
  completeManualLessonProgress,
  getStaffCohortSubmissions,
  getStaffCohorts,
  getStaffCohortSessions,
  getStaffSubmission,
  releaseCohortSession,
  reviewSubmission,
} from "./api.js";

interface Trang {
  readonly status?: number;
  readonly body: unknown;
}

/** Thay `fetch` bằng một hàng đợi phản hồi, đồng thời GHI LẠI mọi URL đã gọi. */
function stubSequence(trangs: readonly Trang[]) {
  const original = globalThis.fetch;
  const urls: string[] = [];
  let i = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    const t = trangs.at(Math.min(i, trangs.length - 1));
    i += 1;
    if (t === undefined) throw new Error("stubSequence: hàng đợi rỗng");
    return new Response(JSON.stringify(t.body), {
      status: t.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return { urls, restore: () => { globalThis.fetch = original; } };
}

function lop(id: string) {
  return {
    id,
    code: `K${id}`,
    title: `Lớp ${id}`,
    status: "active",
    start_date: "2026-09-14",
    end_date: null,
    timezone: "Asia/Ho_Chi_Minh",
    capacity: 30,
    enrolled_count: 1,
    my_role: "admin",
    delivery_mode: "live",
    self_paced_pace_days: null,
  };
}

function buoi(id: number) {
  return {
    id,
    session_date: "2026-09-14T13:00:00.000Z",
    duration_minutes: 120,
    end_time: "2026-09-14T15:00:00.000Z",
    status: "scheduled",
    is_released: false,
    lesson: { id, order_index: id, title: `Bài ${id}` },
    assignment_deadline: null,
    meeting_provider: "zoom",
    meeting_url: "https://example.test/z",
    meeting_passcode: "123456",
    // THÊM ở Plan B Task 2 (D4) — `staffCohortSessionSchema` nay đòi field này.
    meeting_recording_id: null,
    bai_tap_bat_buoc: true,
    co_bai_tap: false,
    // Remediation F-INT-REM2 (D16) — `staffCohortSessionSchema` nay đòi field này (R-39 thêm `location`).
    location: null,
    staffing: { lead: null, assistant: null, technician: null, missingLead: true, missingAssistant: true },
  };
}

/** Lỗi theo Canonical Error Format (`SPEC-web §8b.1`). */
function loi(code: string) {
  return { success: false, error: { code, message: "…", details: null, correlation_id: "c1" } };
}

// ── 1. 409 ≠ 404 — phải phân biệt được BẰNG `error.code` ───────────────────

test("mở buổi trả 409 SESSION_ALREADY_RELEASED → ApiError mang ĐÚNG code đó", async () => {
  const { restore } = stubSequence([{ status: 409, body: loi("SESSION_ALREADY_RELEASED") }]);
  try {
    await releaseCohortSession(501);
    assert.fail("phải ném lỗi");
  } catch (err) {
    assert.ok(err instanceof ApiError);
    assert.equal(err.status, 409);
    // ĐÂY là dòng có sức phân biệt. Bản ném-trước-khi-đọc-body vẫn cho
    // `status === 409` đúng, nhưng `code` sẽ là `null` ⇒ màn hình không thể
    // chọn nhánh trung tính §5.4 và sẽ vẽ 409 thành màn đỏ.
    assert.equal(err.code, "SESSION_ALREADY_RELEASED");
  } finally {
    restore();
  }
});

test("mở buổi trả 404 SESSION_NOT_FOUND → code KHÁC HẲN ca 409", async () => {
  const doc = async (status: number, code: string) => {
    const { restore } = stubSequence([{ status, body: loi(code) }]);
    try {
      await releaseCohortSession(501);
      return null;
    } catch (err) {
      return err instanceof ApiError ? err : null;
    } finally {
      restore();
    }
  };

  const e404 = await doc(404, "SESSION_NOT_FOUND");
  const e409 = await doc(409, "SESSION_ALREADY_RELEASED");
  assert.ok(e404 && e409);
  assert.equal(e404.code, "SESSION_NOT_FOUND");
  assert.equal(e404.kind, "not_found");
  // Khẳng định PHỦ ĐỊNH: gộp 404 vào nhánh 409 (hoặc ngược lại) làm dòng này đỏ.
  assert.notEqual(e404.code, e409.code);
  assert.notEqual(e404.kind, e409.kind);
});

test("body lỗi KHÔNG phải JSON → code là null, nhưng 409 VẪN là 409", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response("<html>gateway</html>", { status: 409 })) as typeof fetch;
  try {
    await releaseCohortSession(501);
    assert.fail("phải ném lỗi");
  } catch (err) {
    assert.ok(err instanceof ApiError);
    // Không được nuốt thành "shape": mất luôn thông tin 409.
    assert.equal(err.status, 409);
    assert.equal(err.code, null);
  } finally {
    globalThis.fetch = original;
  }
});

test("mở buổi 200 → không ném, và KHÔNG trả dữ liệu cho màn hình dùng", async () => {
  const { restore } = stubSequence([
    {
      body: {
        success: true,
        data: {
          id: "501",
          cohortId: "12",
          sessionDate: "2026-09-14T13:00:00.000Z",
          assignmentDeadline: null,
          calendarSequence: 1,
          status: "scheduled",
          releasedAt: "2026-09-14T12:00:00.000Z",
          updatedAt: "2026-09-14T12:00:00.000Z",
        },
      },
    },
  ]);
  try {
    // §5.3 bước 3: trả `void` để chỗ gọi không thể lấy response làm nguồn hiển
    // thị — phải tải lại danh sách từ server.
    assert.equal(await releaseCohortSession(501), undefined);
  } finally {
    restore();
  }
});

// ── 2. Đi hết cursor ──────────────────────────────────────────────────────

test("R-16: đi HẾT cursor, không dừng ở trang đầu", async () => {
  const { urls, restore } = stubSequence([
    { body: { success: true, next_cursor: "c2", data: [lop("1"), lop("2")] } },
    { body: { success: true, next_cursor: null, data: [lop("3")] } },
  ]);
  try {
    const all = await getStaffCohorts();
    // 3, không phải 2: `return` sau trang đầu làm dòng này đỏ.
    assert.equal(all.length, 3);
    assert.deepEqual(all.map((c) => c.id), ["1", "2", "3"]);
    assert.equal(urls.length, 2);
    assert.match(urls[1] ?? "", /cursor=c2/);
  } finally {
    restore();
  }
});

test("R-39: đi HẾT cursor, và trang sau gọi ĐÚNG đường dẫn kèm cursor ĐÃ ESCAPE", async () => {
  // Cursor keyset thật là base64 — CÓ `+`, `/`, `=`. Fixture cố ý dùng dạng đó
  // chứ không phải "c2": với "c2" thì gỡ `encodeURIComponent` đi vẫn xanh, và
  // một phép canh không phân biệt được thì chưa canh gì. `+` là ca độc nhất —
  // server đọc query sẽ hiểu nó thành DẤU CÁCH nếu không escape, tức trang sau
  // xin một cursor KHÁC cái server vừa đưa, và hỏng đó không kêu.
  const CURSOR = "eyJpZCI6MjB9+a/b=";
  const { urls, restore } = stubSequence([
    { body: { success: true, next_cursor: CURSOR, data: [buoi(1)] } },
    { body: { success: true, next_cursor: null, data: [buoi(2)] } },
  ]);
  try {
    const all = await getStaffCohortSessions("12");
    assert.equal(all.length, 2);
    // Trang đầu KHÔNG kèm cursor; trang sau kèm đúng cursor server vừa trả.
    assert.equal(urls[0], "/v1/staff/cohorts/12/sessions");
    assert.equal(urls[1], "/v1/staff/cohorts/12/sessions?cursor=eyJpZCI6MjB9%2Ba%2Fb%3D");
  } finally {
    restore();
  }
});

test("cursor LẶP (A→B→A) → dừng và ném, KHÔNG lặp vô hạn", async () => {
  const { restore } = stubSequence([
    { body: { success: true, next_cursor: "A", data: [lop("1")] } },
    { body: { success: true, next_cursor: "B", data: [lop("2")] } },
    { body: { success: true, next_cursor: "A", data: [lop("3")] } },
  ]);
  try {
    await getStaffCohorts();
    assert.fail("phải ném lỗi vì cursor lặp");
  } catch (err) {
    assert.ok(err instanceof ApiError);
    assert.match(err.message, /cursor lặp lại/);
  } finally {
    restore();
  }
});

// ── R-18/R-19 + review submission ───────────────────────────────────────

function baiNop(id: string) {
  return {
    id,
    status: "submitted",
    attempt_no: 1,
    is_late: false,
    submitted_at: "2026-09-14T13:00:00.000Z",
    assignment: { id: "11", title: "Bài tập 1" },
    session: { id: "21", session_date: "2026-09-14T13:00:00.000Z" },
    student: { user_id: "31", ho_ten: "Học viên A" },
  };
}

function chiTietBaiNop(id = "501") {
  return {
    ...baiNop(id),
    submission_text: "Nội dung bài nộp",
    external_url: "https://example.test/bai-nop",
    link_access_unverified: false,
    files: [{ file_name: "bai.pdf", size_bytes: 123, download_url: "https://example.test/bai.pdf", expires_at: "2026-09-15T13:00:00.000Z" }],
    review: null,
    assignment: { id: "11", title: "Bài tập 1", prompt_markdown: "Đề bài", max_score: "10.00", passing_score: "5.00", max_attempts: 2 },
    cohort: { id: "12", code: "K12", title: "Lớp 12" },
    history: [],
    can_review: true,
  };
}

test("R-18/R-19: web đọc đúng shape staff và review gửi body camelCase nghiêm ngặt", async () => {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === "/v1/staff/cohorts/12/submissions") {
      return new Response(JSON.stringify({ success: true, next_cursor: null, data: [baiNop("501")] }), { status: 200 });
    }
    if (url === "/v1/staff/submissions/501") {
      return new Response(JSON.stringify({ success: true, data: chiTietBaiNop() }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: true, data: { id: "501", status: "passed" } }), { status: 200 });
  }) as typeof fetch;
  try {
    const submissions = await getStaffCohortSubmissions("12");
    const detail = await getStaffSubmission("501");
    await reviewSubmission("501", { status: "passed", feedbackText: "Rất tốt", score: "9.5" });

    assert.deepEqual(submissions.map((item) => item.id), ["501"]);
    assert.equal(detail.assignment.max_score, "10.00");
    assert.equal(calls[2]?.url, "/v1/submissions/501/review");
    assert.equal(calls[2]?.init?.method, "POST");
    assert.deepEqual(JSON.parse(String(calls[2]?.init?.body)), { status: "passed", feedbackText: "Rất tốt", score: "9.5" });
  } finally {
    globalThis.fetch = original;
  }
});

test("C-T1: progress giữ deadline null của lớp tự học và không tự gán quá hạn", async () => {
  const { urls, restore } = stubSequence([
    {
      body: {
        success: true,
        data: {
          pending_review_count: 2,
          students_missing_count: 1,
          assignments: [{
            assignment_id: "11", title: "Bài tự học", session_id: "21", session_date: "2026-09-14T13:00:00.000Z",
            deadline: null, is_overdue: false,
            counts: { submitted: 2, needs_revision: 0, passed: 1, not_submitted: 1 },
            missing: [{ user_id: "31", ho_ten: "Học viên A" }],
          }],
          students: [{ user_id: "31", enrollment_id: "71", ho_ten: "Học viên A", enrollment_status: "active", attended_count: 1, passed_count: 1, missing_overdue_count: 0, manual_lessons: [] }],
        },
      },
    },
  ]);
  try {
    const progress = await getStaffCohortProgress("12");
    assert.equal(urls[0], "/v1/staff/cohorts/12/progress");
    assert.equal(progress.assignments[0]?.deadline, null);
    assert.equal(progress.assignments[0]?.is_overdue, false);
    assert.equal(progress.pending_review_count, 2);
  } finally {
    restore();
  }
});

test("T5: completion thủ công dùng đúng route, POST không body và đọc Zod response", async () => {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ success: true, data: { status: "completed", completed_at: "2026-10-06T00:00:00.000Z" } }), { headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    await completeManualLessonProgress("12", "41", "71");
    assert.equal(calls[0]?.url, "/v1/cohorts/12/lessons/41/progress/71/complete");
    assert.equal(calls[0]?.init?.method, "POST");
    assert.equal(calls[0]?.init?.body, undefined);
  } finally {
    globalThis.fetch = original;
  }
});

// ── 3. `api.ts` không giữ câu chữ của màn hình ────────────────────────────

test("403 KHÔNG còn nói 'nội dung học viên' — câu chữ thuộc về màn hình", async () => {
  const { restore } = stubSequence([{ status: 403, body: loi("FORBIDDEN") }]);
  try {
    await getStaffCohorts();
    assert.fail("phải ném lỗi");
  } catch (err) {
    assert.ok(err instanceof ApiError);
    assert.equal(err.kind, "forbidden");
    // Câu cũ đúng cho màn học viên và SAI cho màn staff. `api.ts` không biết ai
    // đang gọi nó, nên nó không được viết câu cho màn đó (§6.2).
    assert.doesNotMatch(err.message, /nội dung học viên/);
  } finally {
    restore();
  }
});
