/**
 * `resolveTodoItems` — "Việc cần làm tiếp theo" (DR D8, Plan B Task 4).
 *
 * Test bảng THUẦN — không mount component, cùng lý do `jit-engine.spec.ts`: `now` là tham số nên các
 * ca chỉ khác nhau ở một con số.
 *
 * Review remediation B-T4-rem (finding "Important"): phân hạng bài tập giờ đọc `is_overdue` (SERVER
 * tính, trực tiếp trên fixture), KHÔNG còn so `deadline` với `now` — fixture đặt `is_overdue` TƯỜNG
 * MINH ở từng ca thay vì suy ra từ deadline/now như bản trước.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveTodoItems, sortAssignmentsByDeadline, TODO_ITEM_KINDS } from "./todo.js";
import type { CohortSession, MyAssignment } from "./schemas.js";

function assignment(id: number, over: Partial<MyAssignment> = {}): MyAssignment {
  return {
    assignment_id: id,
    title: `BTVN ${id}`,
    max_attempts: 3,
    cohort_id: 12,
    session_id: 100 + id,
    deadline: "2026-09-14T16:59:59.000Z",
    is_overdue: false,
    latest_submission: null,
    attempts_used: 0,
    attempts_remaining: 3,
    ...over,
  };
}

function session(id: number, sessionDateIso: string, over: Partial<CohortSession> = {}): CohortSession {
  return {
    id,
    session_date: sessionDateIso,
    duration_minutes: 120,
    end_time: new Date(new Date(sessionDateIso).getTime() + 120 * 60_000).toISOString(),
    status: "scheduled",
    is_released: true,
    lesson_progress: { status: "not_started", missing: ["video"] },
    lesson: { id, order_index: id, title: `Buổi ${id}` },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    recording_set_at: null,
    location: null,
    ...over,
  };
}

const NOW = new Date("2026-09-01T00:00:00.000Z");

// ── Thứ tự ưu tiên: quá hạn → hạn gần nhất → cần nộp lại → recording mới → buổi gần nhất ──

test("năm hạng ra ĐÚNG thứ tự khi mỗi hạng có một phần tử", () => {
  const overdue = assignment(1, { is_overdue: true });
  const dueSoon = assignment(2, { deadline: "2026-09-10T00:00:00.000Z" }); // chưa nộp, chưa quá hạn
  const needsRevision = assignment(3, {
    deadline: "2026-09-20T00:00:00.000Z",
    latest_submission: { id: 1, attempt_no: 1, status: "needs_revision", submitted_at: "2026-08-25T00:00:00.000Z", is_late: false },
  });
  const recordingNew = session(8, "2026-08-01T00:00:00.000Z", { recording_set_at: "2026-08-29T00:00:00.000Z" }); // 3 ngày trước NOW
  const upcoming = session(9, "2026-09-05T00:00:00.000Z");

  const items = resolveTodoItems([overdue, dueSoon, needsRevision], [recordingNew, upcoming], NOW);

  assert.deepEqual(
    items.map((i) => i.kind),
    ["overdue", "due-soon", "needs-revision", "recording-new", "next-session"],
  );
  assert.equal(items[0]?.sessionId, overdue.session_id);
  assert.equal(items[3]?.sessionId, recordingNew.id);
  assert.equal(items[4]?.sessionId, upcoming.id);
});

test("bài ĐÃ 'submitted' (đang chờ chấm) và ĐÃ 'passed' -> KHÔNG xuất hiện (không có việc gì để làm tiếp)", () => {
  const submitted = assignment(1, {
    latest_submission: { id: 1, attempt_no: 1, status: "submitted", submitted_at: "2026-08-25T00:00:00.000Z", is_late: false },
  });
  const passed = assignment(2, {
    is_overdue: true, // server không bao giờ trả tổ hợp này thật (passed luôn is_overdue=false — xem
    // assignment-status.util.ts server), nhưng NẾU có ai phá luật đó, passed vẫn phải THẮNG
    latest_submission: { id: 2, attempt_no: 1, status: "passed", submitted_at: "2026-08-25T00:00:00.000Z", is_late: false },
  });
  const items = resolveTodoItems([submitted, passed], [], NOW);
  assert.deepEqual(items, []);
});

test("bài KHÔNG có deadline, chưa nộp, chưa quá hạn -> KHÔNG vào hạng 'hạn gần nhất' (không có 'gần' để nói)", () => {
  const noDeadline = assignment(1, { deadline: null });
  const items = resolveTodoItems([noDeadline], [], NOW);
  assert.deepEqual(items, []);
});

test("cần nộp lại KHÔNG cần deadline vẫn vào hạng — trạng thái nộp mới là điều kiện, không phải hạn", () => {
  const noDeadline = assignment(1, {
    deadline: null,
    latest_submission: { id: 1, attempt_no: 1, status: "needs_revision", submitted_at: "2026-08-25T00:00:00.000Z", is_late: false },
  });
  const items = resolveTodoItems([noDeadline], [], NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.kind, "needs-revision");
});

// ── Counterexample chính (Acceptance Task 4): sắp theo `session_date` thay vì `deadline` ──

test("thứ tự TRONG một hạng theo deadline, KHÔNG theo session_date/thứ tự sessions truyền vào", () => {
  // ANTI-CORRELATED có chủ đích: a1 có deadline SỚM hơn nhưng `session_id` LỚN hơn; a2 ngược lại.
  // Sắp theo deadline và sắp theo `session_id` (proxy cho "thứ tự sessions"/session_date) ra HAI
  // thứ tự KHÁC NHAU — cài đặt lỡ sắp theo cái sau sẽ đảo thứ tự và test này đỏ.
  //
  // ⚠️ ĐÃ ĐO: bản đầu của test này cho `session_id` CÙNG CHIỀU với deadline (id nhỏ ↔ deadline sớm)
  // — mutation "sắp theo `session_id` thay vì deadline" (đổi `byDeadlineThenId` thành
  // `a.session_id - b.session_id`) khi đó KHÔNG làm test đỏ, vì hai luật sắp tình cờ ra CÙNG kết
  // quả trên fixture đó. Sửa lại anti-correlated bên dưới rồi chạy lại mutation: test đỏ ĐÚNG (nhận
  // [100, 900], kỳ vọng [900, 100]) — giờ mới thật sự phân biệt được hai luật sắp.
  const a1 = assignment(1, { deadline: "2026-09-10T00:00:00.000Z", session_id: 900 }); // deadline SỚM, session_id LỚN
  const a2 = assignment(2, { deadline: "2026-09-15T00:00:00.000Z", session_id: 100 }); // deadline MUỘN, session_id NHỎ
  const items = resolveTodoItems([a1, a2], [], NOW);
  assert.deepEqual(
    items.map((i) => i.sessionId),
    [900, 100], // a1 (deadline SỚM hơn) phải đứng TRƯỚC, dù session_id của nó LỚN hơn
  );
});

// ── Ca hai bài CÙNG hạn — tie-break tất định (Acceptance Task 4) ──

test("hai bài CÙNG hạn -> cả hai xuất hiện, sắp tất định theo assignment_id", () => {
  const a1 = assignment(5, { deadline: "2026-09-10T00:00:00.000Z" });
  const a2 = assignment(3, { deadline: "2026-09-10T00:00:00.000Z" }); // cùng deadline, id NHỎ hơn
  const items = resolveTodoItems([a1, a2], [], NOW);
  assert.equal(items.length, 2);
  assert.deepEqual(
    items.map((i) => i.sessionId),
    [a2.session_id, a1.session_id], // id 3 trước id 5
  );
});

// ── Nguồn sự thật là SERVER (review remediation B-T4-rem, finding "Important") — `is_overdue` LÀ
// NGUỒN DUY NHẤT cho hạng "quá hạn", `deadline` chỉ còn dùng để SẮP THỨ TỰ trong hạng "hạn gần nhất".

test("is_overdue=true nhưng deadline TRONG TƯƠNG LAI RẤT XA -> vẫn 'overdue' (theo SERVER, không theo deadline)", () => {
  const a = assignment(1, { is_overdue: true, deadline: "2099-01-01T00:00:00.000Z" });
  const items = resolveTodoItems([a], [], NOW);
  assert.equal(items[0]?.kind, "overdue");
});

test("is_overdue=false nhưng deadline TRONG QUÁ KHỨ RẤT XA -> KHÔNG 'overdue' (theo SERVER, không tự so ngày)", () => {
  const a = assignment(1, { is_overdue: false, deadline: "2020-01-01T00:00:00.000Z" });
  const items = resolveTodoItems([a], [], NOW);
  assert.equal(items.length, 1);
  assert.notEqual(items[0]?.kind, "overdue");
  assert.equal(items[0]?.kind, "due-soon");
});

// ── Bài đã nộp mà hạn đã qua: không thành "Quá hạn" ở Việc cần làm ──

test("đã 'submitted' (nộp đúng hạn hoặc muộn), hạn đã qua -> KHÔNG vào khối (đang chờ chấm, không có việc để làm)", () => {
  const onTime = assignment(1, {
    deadline: "2026-08-20T16:59:59.000Z",
    latest_submission: { id: 1, attempt_no: 1, status: "submitted", submitted_at: "2026-08-19T00:00:00.000Z", is_late: false },
  });
  const late = assignment(2, {
    deadline: "2026-08-20T16:59:59.000Z",
    latest_submission: { id: 2, attempt_no: 1, status: "submitted", submitted_at: "2026-08-25T00:00:00.000Z", is_late: true },
  });
  // Dù có ai trả nhầm `is_overdue=true` cho bài đã nộp, client vẫn đọc trạng thái nộp trước.
  const stale = assignment(3, {
    is_overdue: true,
    deadline: "2026-08-20T16:59:59.000Z",
    latest_submission: { id: 3, attempt_no: 1, status: "submitted", submitted_at: "2026-08-19T00:00:00.000Z", is_late: false },
  });
  assert.deepEqual(resolveTodoItems([onTime, late, stale], [], NOW), []);
});

test("'needs_revision', hạn đã qua -> hạng 'needs-revision', không phải 'overdue'", () => {
  const a = assignment(1, {
    is_overdue: true,
    deadline: "2026-08-20T16:59:59.000Z",
    latest_submission: { id: 1, attempt_no: 1, status: "needs_revision", submitted_at: "2026-08-19T00:00:00.000Z", is_late: false },
  });
  const items = resolveTodoItems([a], [], NOW);
  assert.deepEqual(items.map((i) => i.kind), ["needs-revision"]);
});

// ── Hạng "buổi gần nhất" (DR D8, hạng 5 — GIỮ NGUYÊN sau khi Task 6 đóng hạng "recording mới") ──

test("'buổi gần nhất' chọn buổi session_date > now GẦN NHẤT, bỏ qua buổi đã bắt đầu/đã qua", () => {
  const past = session(1, "2026-08-01T00:00:00.000Z");
  const near = session(2, "2026-09-05T00:00:00.000Z");
  const far = session(3, "2026-10-01T00:00:00.000Z");
  const items = resolveTodoItems([], [far, past, near], NOW); // cố ý đưa SAI thứ tự
  assert.equal(items.length, 1);
  assert.equal(items[0]?.kind, "next-session");
  assert.equal(items[0]?.sessionId, near.id);
});

test("không còn buổi nào phía trước -> KHÔNG có hạng 'next-session' (không ném lỗi)", () => {
  const past = session(1, "2026-08-01T00:00:00.000Z");
  const items = resolveTodoItems([], [past], NOW);
  assert.deepEqual(items, []);
});

test("không có assignment, không có session -> mảng rỗng, không ném lỗi", () => {
  assert.deepEqual(resolveTodoItems([], [], NOW), []);
});

// ── Mọi `kind` sinh ra PHẢI nằm trong năm hạng đã định nghĩa (`TODO_ITEM_KINDS`) — canh Ở TẦNG
// CHẠY chứ không chỉ tin kiểu TypeScript (ai đó nới union `TodoItemKind` thêm giá trị lạ mà quên
// nối dữ liệu vẫn phải lộ ra ở đây thay vì âm thầm trôi qua compiler).

test("mọi TodoItem.kind sinh ra CHỈ nằm trong TODO_ITEM_KINDS", () => {
  const overdue = assignment(1, { is_overdue: true });
  const dueSoon = assignment(2, { deadline: "2026-09-10T00:00:00.000Z" });
  const needsRevision = assignment(3, {
    deadline: "2026-09-20T00:00:00.000Z",
    latest_submission: { id: 1, attempt_no: 1, status: "needs_revision", submitted_at: "2026-08-25T00:00:00.000Z", is_late: false },
  });
  const recordingNew = session(8, "2026-08-01T00:00:00.000Z", { recording_set_at: "2026-08-29T00:00:00.000Z" });
  const upcoming = session(9, "2026-09-05T00:00:00.000Z");
  const items = resolveTodoItems([overdue, dueSoon, needsRevision], [recordingNew, upcoming], NOW);

  assert.equal(items.length, 5, "năm ca dựng năm hạng — nếu số dòng đổi thì bảng dưới không còn phủ hết");
  for (const item of items) {
    assert.ok(
      (TODO_ITEM_KINDS as readonly string[]).includes(item.kind),
      `kind lạ lọt ra: ${item.kind}`,
    );
  }
});

// ── Hạng "recording mới" (D13, Plan C task 6) — cửa sổ 7 ngày, boundary CHÍNH XÁC ──────────────

const RECORDING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

test("recording_set_at 6 NGÀY 23 GIỜ trước now -> TRONG cửa sổ (hạng 'recording-new' có mặt)", () => {
  const setAt = new Date(NOW.getTime() - (6 * 24 + 23) * 60 * 60 * 1000).toISOString(); // 6d23h
  const s = session(1, "2026-08-01T00:00:00.000Z", { recording_set_at: setAt });
  const items = resolveTodoItems([], [s], NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.kind, "recording-new");
  assert.equal(items[0]?.sessionId, s.id);
});

test("recording_set_at ĐÚNG 7 NGÀY TRÒN trước now -> VẪN trong cửa sổ (biên đóng, so <=)", () => {
  const setAt = new Date(NOW.getTime() - RECORDING_WINDOW_MS).toISOString();
  const s = session(1, "2026-08-01T00:00:00.000Z", { recording_set_at: setAt });
  const items = resolveTodoItems([], [s], NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.kind, "recording-new");
});

test("recording_set_at 7 NGÀY 1 PHÚT trước now -> NGOÀI cửa sổ, KHÔNG có hạng 'recording-new' (counterexample: so >= sai biên)", () => {
  const setAt = new Date(NOW.getTime() - RECORDING_WINDOW_MS - 60_000).toISOString(); // 7d + 1 phút
  const s = session(1, "2026-08-01T00:00:00.000Z", { recording_set_at: setAt });
  const items = resolveTodoItems([], [s], NOW);
  assert.deepEqual(items, []);
});

test("recording_set_at = null -> KHÔNG có hạng 'recording-new' (chưa từng dán recording)", () => {
  const s = session(1, "2026-08-01T00:00:00.000Z", { recording_set_at: null });
  const items = resolveTodoItems([], [s], NOW);
  assert.deepEqual(items, []);
});

test("recording_set_at TRONG TƯƠNG LAI (đồng hồ lệch) -> KHÔNG có hạng 'recording-new' (không âm ngày)", () => {
  const setAt = new Date(NOW.getTime() + 60_000).toISOString();
  const s = session(1, "2026-08-01T00:00:00.000Z", { recording_set_at: setAt });
  const items = resolveTodoItems([], [s], NOW);
  assert.deepEqual(items, []);
});

test("hai buổi CÙNG trong cửa sổ -> cả hai xuất hiện, MỚI NHẤT (recording_set_at lớn hơn) đứng TRƯỚC", () => {
  const older = session(1, "2026-08-01T00:00:00.000Z", {
    recording_set_at: new Date(NOW.getTime() - 5 * 24 * 60 * 60 * 1000).toISOString(),
  });
  const newer = session(2, "2026-08-01T00:00:00.000Z", {
    recording_set_at: new Date(NOW.getTime() - 1 * 24 * 60 * 60 * 1000).toISOString(),
  });
  const items = resolveTodoItems([], [older, newer], NOW); // cố ý đưa SAI thứ tự (older trước)
  assert.deepEqual(items.map((i) => i.sessionId), [newer.id, older.id]);
});

test("hạng 'recording-new' đọc `now` THAM SỐ, không đọc đồng hồ nội bộ (đổi `now` đổi kết quả, không đổi mã)", () => {
  const setAt = "2026-08-25T00:00:00.000Z";
  const s = session(1, "2026-08-01T00:00:00.000Z", { recording_set_at: setAt });
  // now GẦN setAt (2 ngày sau) -> trong cửa sổ.
  const trong = resolveTodoItems([], [s], new Date("2026-08-27T00:00:00.000Z"));
  assert.equal(trong.length, 1);
  // now XA setAt (30 ngày sau) -> ngoài cửa sổ. CÙNG dữ liệu session, chỉ đổi `now`.
  const ngoai = resolveTodoItems([], [s], new Date("2026-09-24T00:00:00.000Z"));
  assert.deepEqual(ngoai, []);
});

// ── sortAssignmentsByDeadline (dùng lại ở trang Bài tập) ──

test("sortAssignmentsByDeadline: KHÔNG mutate mảng đầu vào", () => {
  const list = [assignment(2, { deadline: "2026-09-20T00:00:00.000Z" }), assignment(1, { deadline: "2026-09-10T00:00:00.000Z" })];
  const original = [...list];
  sortAssignmentsByDeadline(list);
  assert.deepEqual(list, original);
});

test("sortAssignmentsByDeadline: deadline null xếp SAU CÙNG", () => {
  const withDeadline = assignment(1, { deadline: "2026-09-10T00:00:00.000Z" });
  const noDeadline = assignment(2, { deadline: null });
  const sorted = sortAssignmentsByDeadline([noDeadline, withDeadline]);
  assert.deepEqual(sorted.map((a) => a.assignment_id), [1, 2]);
});
