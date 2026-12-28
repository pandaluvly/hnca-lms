/**
 * Test cho JIT engine. Chạy bằng `node:test` qua `tsx` — KHÔNG cần render,
 * không cần trình duyệt, không cần giả lập đồng hồ.
 *
 * Đó chính là điểm của việc tách engine ra khỏi component (`DESIGN-SYSTEM.md
 * §5.1`): `now` là tham số, nên bốn trạng thái đổi được chỉ bằng cách đổi một
 * con số. Nếu logic nằm trong JSX thì mỗi ca phải mount component và bẻ đồng hồ
 * toàn cục — và trong thực tế sẽ không ai test đủ bốn ca.
 *
 * W-19/W-20/W-21 của `SPEC-web-ui §9.3` nằm ở đây.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assignmentHref, resolveJitState, STARTING_WINDOW_MINUTES, type LearnerContext } from "./jit-engine.js";
import type { CohortSession, MyAssignment, MyEnrollment } from "./schemas.js";

const COHORT_ID = 7;

const enrollment: MyEnrollment = {
  id: 1,
  status: "active",
  enrolled_at: "2026-08-01T00:00:00.000Z",
  activated_at: "2026-08-01T00:00:00.000Z",
  cohort: {
    id: COHORT_ID,
    code: "HNCA-K01",
    title: "HNCA Nâng Cao K01",
    status: "in_progress",
    delivery_mode: "live",
    start_date: "2026-09-14",
    timezone: "Asia/Ho_Chi_Minh",
    course: { id: 1, slug: "hnca-nang-cao", title: "HNCA Nâng Cao" },
  },
  progress: {
    lessons_total: 9,
    lessons_completed: 4,
    assignments_total: 9,
    assignments_passed: 3,
  },
};

/** Buổi bắt đầu lúc `startIso`, mặc định 120 phút. */
function session(
  id: number,
  startIso: string,
  over: Partial<CohortSession> = {},
): CohortSession {
  const start = new Date(startIso);
  const duration = over.duration_minutes ?? 120;
  return {
    id,
    session_date: start.toISOString(),
    duration_minutes: duration,
    end_time: new Date(start.getTime() + duration * 60_000).toISOString(),
    status: "scheduled",
    is_released: false,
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

const RELEASED = {
  is_released: true,
  meeting_provider: "zoom",
  meeting_url: "https://zoom.example/j/123",
  meeting_passcode: "123456",
  lesson: { id: 5, order_index: 5, title: "Prompt nâng cao" },
} satisfies Partial<CohortSession>;

function ctx(sessions: CohortSession[], assignments: MyAssignment[] = []): LearnerContext {
  return { enrollment, sessions, assignments };
}

function assignment(id: number, over: Partial<MyAssignment> = {}): MyAssignment {
  return {
    assignment_id: id,
    title: `Bài ${id}`,
    max_attempts: 2,
    cohort_id: COHORT_ID,
    session_id: id,
    deadline: null,
    is_overdue: false,
    latest_submission: null,
    attempts_used: 0,
    attempts_remaining: 2,
    ...over,
  };
}

function selfPacedCtx(sessions: CohortSession[], assignments: MyAssignment[] = []): LearnerContext {
  return {
    enrollment: {
      ...enrollment,
      cohort: { ...enrollment.cohort, delivery_mode: "self_paced" },
      progress: { ...enrollment.progress, lessons_completed: 0 },
    },
    sessions,
    assignments,
  };
}

const START = "2026-09-14T13:00:00.000Z"; // 20:00 giờ VN
const at = (iso: string) => new Date(iso);

// --- W-20: bốn ca chỉ khác nhau ở `now` ----------------------------------

test("W-20a: trước giờ học 2 ngày -> next-session", () => {
  const r = resolveJitState(ctx([session(5, START)]), at("2026-09-12T13:00:00.000Z"));
  assert.equal(r.state, "next-session");
  assert.equal(r.session?.id, 5);
});

test("W-20b: còn 59 phút -> class-starting, minutesUntilStart = 59", () => {
  const r = resolveJitState(ctx([session(5, START)]), at("2026-09-14T12:01:00.000Z"));
  assert.equal(r.state, "class-starting");
  assert.equal(r.minutesUntilStart, 59);
});

test("W-20c: còn 61 phút -> VẪN next-session (biên phải sai được)", () => {
  const r = resolveJitState(ctx([session(5, START)]), at("2026-09-14T11:59:00.000Z"));
  assert.equal(r.state, "next-session");
});

test("W-20d: đúng mốc 60 phút -> class-starting (biên đóng)", () => {
  const r = resolveJitState(ctx([session(5, START)]), at("2026-09-14T12:00:00.000Z"));
  assert.equal(r.state, "class-starting");
  assert.equal(r.minutesUntilStart, STARTING_WINDOW_MINUTES);
});

test("W-20e: đã qua giờ bắt đầu, chưa hết giờ -> class-live", () => {
  const r = resolveJitState(ctx([session(5, START)]), at("2026-09-14T13:30:00.000Z"));
  assert.equal(r.state, "class-live");
  assert.equal(r.minutesUntilStart, null);
});

test("W-20f: hết sạch buổi -> idle, session = null", () => {
  const r = resolveJitState(ctx([session(5, START)]), at("2026-09-20T00:00:00.000Z"));
  assert.equal(r.state, "idle");
  assert.equal(r.session, null);
});

test("W-20g: KHÔNG có buổi nào -> idle, không ném lỗi", () => {
  const r = resolveJitState(ctx([]), at("2026-09-14T13:00:00.000Z"));
  assert.equal(r.state, "idle");
  assert.equal(r.session, null);
});

// --- buổi "hiện tại" tính theo end_time, không theo session_date ---------

test("buổi ĐANG diễn ra vẫn là buổi hiện tại, KHÔNG nhảy sang buổi kế", () => {
  const r = resolveJitState(
    ctx([session(5, START), session(6, "2026-09-21T13:00:00.000Z")]),
    at("2026-09-14T13:30:00.000Z"),
  );
  assert.equal(r.state, "class-live");
  assert.equal(
    r.session?.id,
    5,
    "lấy buổi theo session_date > now sẽ nhảy sang buổi 6 đúng lúc học viên cần nút Vào lớp nhất",
  );
});

test("buổi vừa kết thúc -> chuyển sang buổi kế", () => {
  const r = resolveJitState(
    ctx([session(5, START), session(6, "2026-09-21T13:00:00.000Z")]),
    at("2026-09-14T15:01:00.000Z"),
  );
  assert.equal(r.session?.id, 6);
  assert.equal(r.state, "next-session");
});

test("danh sách đưa vào SAI THỨ TỰ vẫn ra đúng buổi (hàm thuần không tin thứ tự người gọi)", () => {
  const r = resolveJitState(
    ctx([session(7, "2026-09-28T13:00:00.000Z"), session(6, "2026-09-21T13:00:00.000Z"), session(5, START)]),
    at("2026-09-12T13:00:00.000Z"),
  );
  assert.equal(r.session?.id, 5);
});

test("engine đọc `end_time` CỦA SERVER, không tự cộng session_date + duration_minutes", () => {
  // ⚠️ Bản đầu của test này đổi `duration_minutes` rồi kỳ vọng hành vi đổi theo,
  // NHƯNG helper `session()` tự tính lại `end_time` từ duration — nên hai thứ
  // luôn đổi cùng nhau và test KHÔNG phân biệt được engine đang đọc cái nào
  // (review độc lập bắt). Engine thật chỉ đọc `end_time`.
  //
  // Cách phân biệt: cho hai trường NÓI NGƯỢC NHAU. `end_time` là DẪN XUẤT do
  // server tính (`me.controller.ts`), nên nó là nguồn sự thật; nếu engine lỡ tự
  // cộng `session_date + duration_minutes` thì kết quả sẽ khác.
  const conflicting = session(5, START, {
    duration_minutes: 30, // cộng tay ra 13:30 -> ĐÃ kết thúc lúc 14:30
    end_time: "2026-09-14T16:00:00.000Z", // server nói: kết thúc 16:00
  });

  const r = resolveJitState(ctx([conflicting]), at("2026-09-14T14:30:00.000Z"));

  assert.equal(
    r.state,
    "class-live",
    "phải theo end_time của server (16:00) — tự cộng duration sẽ ra 'idle' và test này đỏ",
  );
  assert.equal(r.session?.id, 5);
});

test("buổi dài hơn thì kết thúc muộn hơn (end_time nhất quán với duration)", () => {
  const long = session(5, START, { duration_minutes: 240 });
  const r = resolveJitState(ctx([long]), at("2026-09-14T15:30:00.000Z"));
  assert.equal(r.state, "class-live", "buổi 240' lúc 15:30 vẫn đang diễn ra");
});

// --- W-21: canJoin đọc is_released, KHÔNG suy từ đồng hồ ------------------

test("W-21a: tới giờ học nhưng is_released=false -> canJoin=false", () => {
  const r = resolveJitState(ctx([session(5, START)]), at("2026-09-14T13:30:00.000Z"));
  assert.equal(r.state, "class-live");
  assert.equal(
    r.canJoin,
    false,
    "đồng hồ client KHÔNG được cấp quyền vào lớp — quyền do is_released từ server",
  );
});

test("W-21b: is_released=true và có meeting_url -> canJoin=true", () => {
  const r = resolveJitState(ctx([session(5, START, RELEASED)]), at("2026-09-14T13:30:00.000Z"));
  assert.equal(r.canJoin, true);
  assert.equal(r.session?.meeting_url, "https://zoom.example/j/123");
});

test("W-21c: is_released=true nhưng meeting_url=null -> canJoin=false (buổi offline / thiếu link)", () => {
  const r = resolveJitState(
    ctx([session(5, START, { ...RELEASED, meeting_url: null })]),
    at("2026-09-14T13:30:00.000Z"),
  );
  assert.equal(
    r.canJoin,
    false,
    "is_released không tự nghĩa là có link — render <a href={null}> là nút bấm không đi đâu",
  );
});

// --- quick actions là DỮ LIỆU -------------------------------------------

test("quickActions là union link/ask, link trỏ đúng buổi của cohort", () => {
  const r = resolveJitState(ctx([session(5, START)]), at("2026-09-12T13:00:00.000Z"));
  assert.ok(Array.isArray(r.quickActions));
  const link = r.quickActions.find((action) => action.kind === "link");
  assert.equal(link?.kind, "link");
  assert.equal(link?.href, `/lop-cua-toi/${COHORT_ID}/buoi/5`);
});

test("idle vẫn có quickActions (Home không được rỗng khi học xong)", () => {
  const r = resolveJitState(ctx([]), at("2026-09-14T13:00:00.000Z"));
  assert.ok(r.quickActions.length > 0);
});

test("P2-polish-4: mọi trạng thái có CTA chính không lặp href đó trong quickActions", () => {
  const now = at("2026-09-14T12:00:00.000Z");
  const cases = [
    resolveJitState(ctx([], [assignment(1, { deadline: "2026-09-14T13:00:00.000Z" })]), now),
    resolveJitState(ctx([], [assignment(2, { latest_submission: { id: 2, attempt_no: 1, status: "needs_revision", submitted_at: START, is_late: false } })]), now),
    resolveJitState(ctx([], [assignment(3)]), now),
    resolveJitState(ctx([session(4, "2026-09-10T13:00:00.000Z", { recording_set_at: "2026-09-13T12:00:00.000Z" })]), now),
    resolveJitState(selfPacedCtx([session(5, START)]), now),
  ];
  const primaryHrefs = [
    `/lop-cua-toi/${COHORT_ID}/bai-tap/1`,
    `/lop-cua-toi/${COHORT_ID}/bai-tap/2`,
    `/lop-cua-toi/${COHORT_ID}/bai-tap/3`,
    `/lop-cua-toi/${COHORT_ID}/buoi/4`,
    `/lop-cua-toi/${COHORT_ID}/buoi/5`,
  ];
  for (const [index, jit] of cases.entries()) {
    assert.equal(jit.quickActions.some((action) => action.kind === "link" && action.href === primaryHrefs[index]), false);
  }
});

test("P2-1: mỗi cặp ưu tiên liền kề chọn trạng thái cao hơn", () => {
  const now = at("2026-09-14T12:00:00.000Z");
  const live = session(9, "2026-09-14T11:30:00.000Z");
  const starting = session(10, "2026-09-14T12:30:00.000Z");
  const due = assignment(1, { deadline: "2026-09-14T13:00:00.000Z" });
  const revision = assignment(2, { latest_submission: { id: 2, attempt_no: 1, status: "needs_revision", submitted_at: START, is_late: false } });
  const open = assignment(3);
  const recorded = session(4, "2026-09-10T13:00:00.000Z", { recording_set_at: "2026-09-13T12:00:00.000Z" });
  assert.equal(resolveJitState(ctx([live, starting], [due]), now).state, "class-live");
  assert.equal(resolveJitState(ctx([starting], [due]), now).state, "class-starting");
  assert.equal(resolveJitState(ctx([], [due, revision]), now).state, "deadline");
  assert.equal(resolveJitState(ctx([], [revision, open]), now).state, "feedback");
  assert.equal(resolveJitState(ctx([recorded], [open]), now).state, "assignment");
  assert.equal(resolveJitState(selfPacedCtx([recorded, session(6, START, { is_released: true })]), now).state, "new-material");
  assert.equal(resolveJitState(selfPacedCtx([session(6, START, { is_released: true })]), now).state, "continue-lesson");
  assert.equal(resolveJitState(ctx([session(6, "2026-09-16T13:00:00.000Z")]), now).state, "next-session");
});

test("P2-2: biên hạn 12 giờ là deadline, 12 giờ một phút và hạn đã qua thì không", () => {
  const now = at("2026-09-14T00:00:00.000Z");
  assert.equal(resolveJitState(ctx([], [assignment(1, { deadline: "2026-09-14T12:00:00.000Z" })]), now).state, "deadline");
  assert.notEqual(resolveJitState(ctx([], [assignment(1, { deadline: "2026-09-14T12:01:00.000Z" })]), now).state, "deadline");
  assert.notEqual(resolveJitState(ctx([], [assignment(1, { deadline: "2026-09-13T23:59:00.000Z", is_overdue: true })]), now).state, "deadline");
});

test("P2-polish-1: hạn còn 4 giờ 59 phút làm tròn lên minutesUntilDeadline = 299", () => {
  const now = at("2026-09-14T00:00:00.000Z");
  const r = resolveJitState(ctx([], [assignment(1, { deadline: "2026-09-14T04:59:00.000Z" })]), now);
  assert.equal(r.state, "deadline");
  assert.equal(r.minutesUntilDeadline, 299);
});

test("P2-3: hết lượt không được yêu cầu nộp lại", () => {
  const now = at("2026-09-14T00:00:00.000Z");
  const exhaustedDeadline = assignment(1, { attempts_remaining: 0, deadline: "2026-09-14T01:00:00.000Z" });
  const exhaustedFeedback = assignment(2, { attempts_remaining: 0, latest_submission: { id: 2, attempt_no: 1, status: "needs_revision", submitted_at: START, is_late: false } });
  const state = resolveJitState(ctx([], [exhaustedDeadline, exhaustedFeedback]), now).state;
  assert.notEqual(state, "deadline");
  assert.notEqual(state, "feedback");
});

test("P2-4: bài passed không lên hero", () => {
  const passed = assignment(1, { latest_submission: { id: 1, attempt_no: 1, status: "passed", submitted_at: START, is_late: false } });
  assert.equal(resolveJitState(ctx([], [passed]), at("2026-09-14T00:00:00.000Z")).state, "idle");
});

test("P2-5: lớp tự học đi qua engine và bài cần sửa thắng bài tiếp theo", () => {
  const now = at("2026-09-14T00:00:00.000Z");
  const lessons = [session(1, START, { is_released: true }), session(2, "2026-09-15T13:00:00.000Z")];
  assert.equal(resolveJitState(selfPacedCtx(lessons), now).state, "continue-lesson");
  const revision = assignment(1, { latest_submission: { id: 1, attempt_no: 1, status: "needs_revision", submitted_at: START, is_late: false } });
  const state = resolveJitState(selfPacedCtx(lessons, [revision]), now).state;
  assert.equal(state, "feedback");
  assert.notEqual(state, "class-live");
  assert.notEqual(state, "class-starting");
  assert.notEqual(state, "next-session");
});

test("P2-8: engine dùng đúng cửa sổ recording export từ todo", () => {
  const now = at("2026-09-14T00:00:00.000Z");
  const material = session(1, "2026-09-06T13:00:00.000Z", { recording_set_at: "2026-09-07T00:00:00.000Z" });
  assert.equal(resolveJitState(ctx([material]), now).state, "new-material");
  const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "jit-engine.ts"), "utf8");
  assert.match(source, /import \{ RECORDING_NEW_WINDOW_MS \} from "\.\/todo";/);
});

test("C3: lớp live — buổi sắp tới đứng trước 'Nội dung mới'; hết buổi phía trước thì 'Nội dung mới' mới lên hero", () => {
  const now = at("2026-09-14T12:00:00.000Z");
  const recorded = session(4, "2026-09-10T13:00:00.000Z", { recording_set_at: "2026-09-13T12:00:00.000Z" });
  const offlineSau2Ngay = session(6, "2026-09-16T13:00:00.000Z", { location: { name: "Phòng 302", address: null, map_url: null } });
  const coBuoiToi = resolveJitState(ctx([recorded, offlineSau2Ngay]), now);
  assert.equal(coBuoiToi.state, "next-session");
  assert.equal(coBuoiToi.session?.id, 6);
  assert.equal(resolveJitState(ctx([recorded]), now).state, "new-material");
});

test("C3: lớp tự học giữ thứ tự cũ — 'Nội dung mới' vẫn đứng trước 'Tiếp tục bài học'", () => {
  const now = at("2026-09-14T12:00:00.000Z");
  const recorded = session(4, "2026-09-10T13:00:00.000Z", { recording_set_at: "2026-09-13T12:00:00.000Z" });
  assert.equal(resolveJitState(selfPacedCtx([recorded, session(6, START)]), now).state, "new-material");
});

test("C15: assignmentHref trỏ trang nộp bài /bai-tap/[assignmentId]; quick action không lặp lại CTA đó", () => {
  assert.equal(assignmentHref(COHORT_ID, assignment(13, { session_id: 99 })), `/lop-cua-toi/${COHORT_ID}/bai-tap/13`);
  const now = at("2026-09-14T12:00:00.000Z");
  const r = resolveJitState(ctx([], [assignment(13, { session_id: 99 })]), now);
  assert.equal(r.state, "assignment");
  assert.equal(r.quickActions.some((action) => action.kind === "link" && action.href === `/lop-cua-toi/${COHORT_ID}/bai-tap/13`), false);
});

test("buổi chưa hết giờ vẫn là buổi hiện tại dù cột status đã là 'completed' hoặc 'live' (chỉ giờ quyết định)", () => {
  for (const status of ["completed", "live"]) {
    const r = resolveJitState(
      ctx([session(5, START, { status, ...RELEASED }), session(6, "2026-09-21T13:00:00.000Z")]),
      at("2026-09-14T13:30:00.000Z"),
    );
    assert.equal(r.state, "class-live", status);
    assert.equal(r.session?.id, 5, status);
  }
});
