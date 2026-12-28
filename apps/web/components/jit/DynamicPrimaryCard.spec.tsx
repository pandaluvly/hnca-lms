/**
 * `DynamicPrimaryCard` — địa điểm buổi offline/hybrid trên Home (DR D16, Plan F Task 4).
 *
 * Behaviour: "buổi tại chỗ hiện 'Đến lớp: <tên nơi>' + 'Mở bản đồ' THAY CHO nút vào phòng; hybrid
 * hiện CẢ HAI." Bốn trạng thái dưới đây đúng khuôn "quan sát được, đối lập rõ ràng" của Task 4:
 * thuần online (hành vi GỐC, không đổi) · thuần offline (thay hẳn nút) · hybrid (cả hai) · địa chỉ
 * không qua cổng "sắp tới hạn vào lớp" (`next-session` không có nút vào lớp nhưng VẪN có địa điểm).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import { DynamicPrimaryCard } from "./DynamicPrimaryCard.js";
import type { JitResult } from "@/lib/jit-engine";
import { ShellSessionContext, type ShellSession } from "@/lib/shell-session";
import type { CohortSession, MyAssignment } from "@/lib/schemas";

const TZ = "Asia/Ho_Chi_Minh";

function session(over: Partial<CohortSession> = {}): CohortSession {
  return {
    id: 9,
    session_date: "2026-09-14T13:00:00.000Z",
    duration_minutes: 120,
    end_time: "2026-09-14T15:00:00.000Z",
    status: "scheduled",
    is_released: true,
    lesson_progress: { status: "not_started", missing: ["video"] },
    lesson: { id: 9, order_index: 5, title: "Buổi 5" },
    assignment_deadline: null,
    meeting_provider: "zoom",
    meeting_url: "https://example.test/phong",
    meeting_passcode: null,
    recording_set_at: null,
    location: null,
    ...over,
  };
}

function jit(state: JitResult["state"], over: Partial<CohortSession> = {}): JitResult {
  const s = session(over);
  return {
    state,
    session: s,
    assignment: null,
    lesson: null,
    minutesUntilStart: state === "class-starting" ? 10 : null,
    minutesUntilDeadline: null,
    canJoin: s.is_released && s.meeting_url !== null,
    quickActions: [],
  };
}

function assignment(over: Partial<MyAssignment> = {}): MyAssignment {
  return {
    assignment_id: 4,
    title: "Bài tập cần làm",
    max_attempts: 2,
    cohort_id: 7,
    session_id: 9,
    deadline: null,
    is_overdue: false,
    latest_submission: null,
    attempts_used: 0,
    attempts_remaining: 2,
    ...over,
  };
}

function taskJit(state: Extract<JitResult["state"], "deadline" | "feedback" | "assignment" | "new-material" | "continue-lesson">): JitResult {
  const s = session();
  return {
    state,
    session: state === "new-material" ? s : null,
    assignment: state === "deadline" || state === "feedback" || state === "assignment" ? assignment() : null,
    lesson: state === "continue-lesson" ? s : null,
    minutesUntilStart: null,
    minutesUntilDeadline: null,
    canJoin: false,
    quickActions: [],
  };
}

test("thuần online (location=null): 'Vào lớp ngay' hiện bình thường, KHÔNG có khối địa điểm (hành vi GỐC, không đổi)", () => {
  render(<DynamicPrimaryCard jit={jit("class-live")} timeZone={TZ} lessonsCompleted={1} lessonsTotal={9} />);
  assert.ok(screen.getByRole("link", { name: /Vào lớp ngay/ }));
  assert.equal(screen.queryAllByText(/Đến lớp:/).length, 0);
  cleanup();
});

test("thuần offline (location có, meeting_url=null): 'Đến lớp: <tên>' THAY hẳn nút vào phòng — không còn nút/link vào lớp nào", () => {
  render(
    <DynamicPrimaryCard
      jit={jit("class-live", { meeting_url: null, meeting_provider: null, location: { name: "Văn phòng HNCA Q1", address: "12 Nguyễn Huệ", map_url: "https://maps.example.test/a" } })}
      timeZone={TZ}
      lessonsCompleted={1}
      lessonsTotal={9}
    />,
  );
  assert.ok(screen.getByText("Đến lớp: Văn phòng HNCA Q1"));
  assert.ok(screen.getByText("12 Nguyễn Huệ"));
  assert.ok(screen.getByRole("link", { name: /Mở bản đồ/ }));
  assert.equal(screen.queryAllByText(/Vào lớp ngay/).length, 0);
  assert.equal(screen.queryAllByText(/Vào phòng học/).length, 0);
  cleanup();
});

test("hybrid (location CÓ và meeting_url CÓ): hiện CẢ HAI — nút vào phòng VÀ 'Đến lớp:'", () => {
  render(
    <DynamicPrimaryCard
      jit={jit("class-starting", { location: { name: "Văn phòng HNCA Q1", address: null, map_url: null } })}
      timeZone={TZ}
      lessonsCompleted={1}
      lessonsTotal={9}
    />,
  );
  assert.ok(screen.getByRole("link", { name: /Vào phòng học/ }));
  assert.ok(screen.getByText("Đến lớp: Văn phòng HNCA Q1"));
  cleanup();
});

test("map_url KHÔNG bắt đầu bằng https:// (dữ liệu cũ/hỏng): ẨN nút 'Mở bản đồ', vẫn hiện tên + địa chỉ", () => {
  render(
    <DynamicPrimaryCard
      jit={jit("class-live", {
        meeting_url: null,
        location: { name: "Văn phòng HNCA Q1", address: "12 Nguyễn Huệ", map_url: "javascript:alert(1)" },
      })}
      timeZone={TZ}
      lessonsCompleted={1}
      lessonsTotal={9}
    />,
  );
  assert.ok(screen.getByText("Đến lớp: Văn phòng HNCA Q1"));
  assert.equal(screen.queryAllByRole("link", { name: /Mở bản đồ/ }).length, 0);
  cleanup();
});

test("map_url = null: KHÔNG hiện nút 'Mở bản đồ', không văng lỗi", () => {
  render(
    <DynamicPrimaryCard
      jit={jit("class-live", { meeting_url: null, location: { name: "Văn phòng HNCA Q1", address: null, map_url: null } })}
      timeZone={TZ}
      lessonsCompleted={1}
      lessonsTotal={9}
    />,
  );
  assert.ok(screen.getByText("Đến lớp: Văn phòng HNCA Q1"));
  assert.equal(screen.queryAllByRole("link", { name: /Mở bản đồ/ }).length, 0);
  cleanup();
});

test("next-session (chưa tới lúc vào lớp, không có nút vào lớp ở trạng thái này): địa điểm VẪN hiện — D16 không qua cổng thời gian", () => {
  render(
    <DynamicPrimaryCard
      jit={jit("next-session", { location: { name: "Văn phòng HNCA Q1", address: null, map_url: "https://maps.example.test/a" } })}
      timeZone={TZ}
      lessonsCompleted={1}
      lessonsTotal={9}
    />,
  );
  assert.ok(screen.getByText("Đến lớp: Văn phòng HNCA Q1"));
  assert.equal(screen.queryAllByRole("link", { name: /Vào lớp/ }).length, 0);
  cleanup();
});

test("next-session, location=null: không hiện khối địa điểm (hành vi GỐC, không đổi)", () => {
  render(<DynamicPrimaryCard jit={jit("next-session")} timeZone={TZ} lessonsCompleted={1} lessonsTotal={9} />);
  assert.equal(screen.queryAllByText(/Đến lớp:/).length, 0);
  cleanup();
});

test("P2-6: năm card mới có CTA chính đầy đủ; bài tập trỏ trang nộp bài, nội dung/bài học trỏ trang buổi", () => {
  for (const [state, label, href] of [
    ["deadline", "Mở bài cần nộp", "/lop-cua-toi/7/bai-tap/4"],
    ["feedback", "Xem bài cần sửa", "/lop-cua-toi/7/bai-tap/4"],
    ["assignment", "Xem bài tập", "/lop-cua-toi/7/bai-tap/4"],
    ["new-material", "Xem lại nội dung", "/lop-cua-toi/7/buoi/9"],
    ["continue-lesson", "Tiếp tục bài học", "/lop-cua-toi/7/buoi/9"],
  ] as const) {
    render(<DynamicPrimaryCard jit={taskJit(state)} timeZone={TZ} lessonsCompleted={1} lessonsTotal={9} cohortId={7} />);
    const cta = screen.getByRole("link", { name: label });
    assert.equal(cta.getAttribute("href"), href);
    assert.match(cta.className, /w-full/);
    cleanup();
  }
});

test("P2-polish-1: hero deadline hiện ngày giờ hạn theo múi giờ lớp và thời gian còn lại đã làm tròn", () => {
  render(
    <DynamicPrimaryCard
      jit={{
        ...taskJit("deadline"),
        assignment: assignment({ deadline: "2026-09-14T04:59:00.000Z" }),
        minutesUntilDeadline: 299,
      }}
      timeZone={TZ}
      lessonsCompleted={1}
      lessonsTotal={9}
      cohortId={7}
    />,
  );
  assert.ok(screen.getByText(/Hạn nộp: Thứ Hai, 14\/09\/2026 · 11:59 · còn 5 giờ/));
  cleanup();
});

test("next-session chưa mở: không có địa điểm thì báo trước link vào lớp; có địa điểm (tại chỗ hay hybrid — API che provider/url nên không phân biệt được) thì không báo", () => {
  render(<DynamicPrimaryCard jit={jit("next-session", { meeting_url: null, meeting_provider: null, is_released: false })} timeZone={TZ} lessonsCompleted={1} lessonsTotal={9} />);
  assert.ok(screen.getByText(/Link vào lớp sẽ hiện ở đây khi lớp mở, khoảng 60 phút trước giờ học/));
  cleanup();

  render(
    <DynamicPrimaryCard
      jit={jit("next-session", { meeting_url: null, meeting_provider: null, is_released: false, location: { name: "Văn phòng HNCA Q1", address: null, map_url: null } })}
      timeZone={TZ}
      lessonsCompleted={1}
      lessonsTotal={9}
    />,
  );
  assert.ok(screen.queryByText(/Link vào lớp sẽ hiện/) === null);
  cleanup();
});

test("C15: hero 'Bài tập tiếp theo' ghi hạn nộp theo múi giờ lớp; quá hạn thì nói rõ", () => {
  render(<DynamicPrimaryCard jit={{ ...taskJit("assignment"), assignment: assignment({ deadline: "2026-09-17T16:59:00.000Z" }) }} timeZone={TZ} lessonsCompleted={1} lessonsTotal={9} cohortId={7} />);
  assert.ok(screen.getByText(/^Hạn nộp: .*17\/09\/2026 · 23:59$/));
  assert.equal(screen.queryAllByText("Bắt đầu khi anh/chị sẵn sàng.").length, 0);
  cleanup();
  render(<DynamicPrimaryCard jit={{ ...taskJit("assignment"), assignment: assignment({ deadline: "2026-09-10T16:59:00.000Z", is_overdue: true }) }} timeZone={TZ} lessonsCompleted={1} lessonsTotal={9} cohortId={7} />);
  assert.ok(screen.getByText(/^Đã quá hạn nộp: /));
  cleanup();
  render(<DynamicPrimaryCard jit={taskJit("assignment")} timeZone={TZ} lessonsCompleted={1} lessonsTotal={9} cohortId={7} />);
  assert.ok(screen.getByText("Bắt đầu khi anh/chị sẵn sàng."));
  cleanup();
});

test("C3: thẻ 'Nội dung mới' ghi rõ đã học, không hiện khối giờ to của buổi sắp tới", () => {
  render(<DynamicPrimaryCard jit={taskJit("new-material")} timeZone={TZ} lessonsCompleted={1} lessonsTotal={9} cohortId={7} />);
  assert.ok(screen.getByText(/^Đã học · .*14\/09\/2026 · Đã có ghi hình$/));
  assert.equal(screen.queryAllByText(/20:00 – 22:00/).length, 0, "không hiện giờ học như buổi sắp tới");
  assert.equal(document.querySelector(".text-\\[28px\\]"), null, "không có khối giờ cỡ 28px");
  cleanup();
});

function phien(danh_xung: "anh" | "chi" | null): ShellSession {
  return { me: { ho_ten: "Nguyễn Văn Khang", danh_xung } as never, error: null, reload: () => {}, reportCohortDeliveryMode: () => {} };
}

test("chữ trên card xưng theo danh_xung của người đang đăng nhập", () => {
  for (const [danhXung, cau] of [["anh", "Bắt đầu khi anh sẵn sàng."], ["chi", "Bắt đầu khi chị sẵn sàng."], [null, "Bắt đầu khi anh/chị sẵn sàng."]] as const) {
    render(<ShellSessionContext.Provider value={phien(danhXung)}><DynamicPrimaryCard jit={taskJit("assignment")} timeZone={TZ} lessonsCompleted={1} lessonsTotal={9} cohortId={7} /></ShellSessionContext.Provider>);
    assert.ok(screen.getByText(cau));
    cleanup();
  }
});

const EYEBROW_THEO_TRANG_THAI: ReadonlyArray<readonly [JitResult["state"], string | RegExp]> = [
  ["class-live", "Đang diễn ra"],
  ["class-starting", /^Bắt đầu sau /],
  ["deadline", "Sắp đến hạn"],
  ["feedback", "Cần sửa bài"],
  ["assignment", "Bài tập tiếp theo"],
  ["new-material", "Nội dung mới"],
  ["continue-lesson", "Bài học tiếp theo"],
  ["next-session", "Buổi học tiếp theo"],
  ["idle", "Tiến độ khoá học"],
];

test("cả chín trạng thái: Card Nổi bật, eyebrow là chữ màu primary trong đầu thẻ, không còn dải màu nền ở đầu thẻ", () => {
  for (const [state, eyebrow] of EYEBROW_THEO_TRANG_THAI) {
    const input = state === "deadline" || state === "feedback" || state === "assignment" || state === "new-material" || state === "continue-lesson" ? taskJit(state) : jit(state);
    const { container } = render(<DynamicPrimaryCard jit={input} timeZone={TZ} lessonsCompleted={3} lessonsTotal={9} cohortId={7} />);
    const card = container.firstElementChild as HTMLElement;
    assert.equal(card.getAttribute("data-variant"), "noi-bat", state);
    const chu = screen.getByText(eyebrow);
    assert.ok(chu.classList.contains("kieu-label-sm") && chu.classList.contains("uppercase"), `${state}: eyebrow dùng bậc chữ Eyebrow`);
    assert.ok(chu.classList.contains("group-data-[variant=noi-bat]/card:text-primary"), `${state}: eyebrow tô primary theo biến thể Nổi bật`);
    for (let el: HTMLElement | null = chu; el !== null && el !== card.parentElement; el = el.parentElement) {
      assert.doesNotMatch(el.className, /\bbg-(primary|brand-navy|success|secondary)\b/, `${state}: không có dải nền màu quanh eyebrow`);
    }
    assert.equal(card.querySelectorAll("svg:not([aria-hidden])").length, 0, state);
    cleanup();
  }
});

test("buổi tiếp theo: giờ bậc Số chính, ngày dòng dưới dạng 'T2, 14/09', không icon cạnh giờ/ngày/tiêu đề", () => {
  const now = new Date("2026-09-10T00:00:00.000Z");
  const { container } = render(<DynamicPrimaryCard jit={jit("next-session")} timeZone={TZ} lessonsCompleted={1} lessonsTotal={9} now={now} showTimezone={false} />);
  const gio = screen.getByText("20:00 – 22:00");
  assert.ok(gio.classList.contains("kieu-display") && gio.classList.contains("tabular-nums"));
  const ngay = screen.getByText("T2, 14/09");
  assert.ok(gio.compareDocumentPosition(ngay) & Node.DOCUMENT_POSITION_FOLLOWING, "ngày nằm dưới giờ");
  assert.ok(screen.getByRole("heading", { name: "Buổi 5" }));
  assert.equal(screen.queryAllByText(/Giờ Việt Nam/).length, 0, "showTimezone=false: không nhắc múi giờ");
  // Icon duy nhất còn lại là icon của câu "Link vào lớp sẽ hiện…", không đứng cạnh tiêu đề/giờ/ngày.
  for (const node of [screen.getByRole("heading", { name: "Buổi 5" }), gio, ngay]) assert.equal(node.querySelector("svg"), null);
  assert.ok(container.querySelector("svg") !== null);
  cleanup();
});

test("ngày khác năm của 'now' thì có năm; showTimezone (mặc định) nói múi giờ ngay sau ngày", () => {
  render(<DynamicPrimaryCard jit={jit("next-session")} timeZone={TZ} lessonsCompleted={1} lessonsTotal={9} now={new Date("2027-01-02T00:00:00.000Z")} />);
  assert.ok(screen.getByText("T2, 14/09/2026 · Giờ Việt Nam (GMT+7)"));
  cleanup();
});
