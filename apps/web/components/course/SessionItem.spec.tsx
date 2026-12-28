/**
 * `SessionItem` (Task 2 Behaviour: "Dòng buổi ở Home / Lịch học bấm được vào trang này").
 *
 * Không cần `renderWithRouter`/Suspense ở đây — `<Link>` không đọc router context lúc render
 * (chỉ dùng khi điều hướng thật), nên `render()` trần của testing-library là đủ.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import { SessionItem } from "./SessionItem.js";
import type { CohortSession } from "@/lib/schemas";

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
    lesson: { id: 9, order_index: 5, title: "Buổi 5 — Prompt nâng cao" },
    assignment_deadline: null,
    meeting_provider: "zoom",
    meeting_url: "https://example.test/phong",
    meeting_passcode: "123456",
    recording_set_at: null,
    location: null,
    ...over,
  };
}

test("bấm được vào đúng trang chi tiết /lop-cua-toi/{cohortId}/buoi/{session.id}", () => {
  render(
    <ul>
      <SessionItem session={session()} timeZone={TZ} cohortId={12} />
    </ul>,
  );
  const link = screen.getByRole("link", { name: /Buổi 5 — Prompt nâng cao/ });
  assert.equal(link.getAttribute("href"), "/lop-cua-toi/12/buoi/9");
  cleanup();
});

test("buổi CHƯA release VẪN bấm được vào trang chi tiết (trang đó tự lo nhánh chưa release)", () => {
  render(
    <ul>
      <SessionItem
        session={session({ is_released: false, lesson: { id: 9, order_index: 5, title: "Buổi 5" }, meeting_url: null, meeting_provider: null, meeting_passcode: null })}
        timeZone={TZ}
        cohortId={12}
      />
    </ul>,
  );
  const link = screen.getByRole("link", { name: /Buổi 5/ });
  assert.equal(link.getAttribute("href"), "/lop-cua-toi/12/buoi/9");
  cleanup();
});

test("hover (DESIGN-TOKENS §5) đi kèm với việc bấm được — Link có class hover nền + shadow, không phải màu trần", () => {
  render(
    <ul>
      <SessionItem session={session()} timeZone={TZ} cohortId={12} />
    </ul>,
  );
  const link = screen.getByRole("link", { name: /Buổi 5/ });
  assert.match(link.className, /hover:bg-primary-fill/);
  assert.match(link.className, /hover:shadow-/);
  cleanup();
});

test("nút 'Vào phòng học' KHÔNG lồng bên trong link chi tiết buổi (cấm <a> trong <a>)", () => {
  render(
    <ul>
      <SessionItem session={session()} timeZone={TZ} cohortId={12} />
    </ul>,
  );
  const detailLink = screen.getByRole("link", { name: /Buổi 5 — Prompt nâng cao/ });
  const joinLink = screen.getByRole("link", { name: /Vào phòng học/ });
  assert.notEqual(detailLink, joinLink);
  // `joinLink` không phải hậu duệ của `detailLink` — hai `<a>` là ANH EM, không lồng nhau.
  assert.equal(detailLink.contains(joinLink), false);
  cleanup();
});

// ── D15 (DR §7, Plan C task 6) — `hideSchedule` (lớp tự học) ────────────────

test("hideSchedule=true: KHÔNG hiện giờ học, KHÔNG hiện nút 'Vào phòng học' dù meeting_url có giá trị", () => {
  render(
    <ul>
      <SessionItem session={session()} timeZone={TZ} cohortId={12} hideSchedule />
    </ul>,
  );
  const li = screen.getByRole("link", { name: /Buổi 5 — Prompt nâng cao/ }).closest("li");
  assert.ok(li);
  assert.doesNotMatch(li!.textContent ?? "", /20:00/); // 13:00 UTC = 20:00 giờ VN
  assert.equal(screen.queryAllByRole("link", { name: /Vào phòng học/ }).length, 0);
  cleanup();
});

test("hideSchedule=false (mặc định): VẪN hiện giờ học và nút 'Vào phòng học' — không đổi hành vi lớp live", () => {
  render(
    <ul>
      <SessionItem session={session()} timeZone={TZ} cohortId={12} />
    </ul>,
  );
  assert.ok(screen.getByText(/20:00/));
  assert.ok(screen.getByRole("link", { name: /Vào phòng học/ }));
  cleanup();
});

test("hideSchedule=true: tiêu đề bài VẪN hiện (chỉ ẩn giờ/phòng họp, không ẩn cả dòng)", () => {
  render(
    <ul>
      <SessionItem session={session()} timeZone={TZ} cohortId={12} hideSchedule />
    </ul>,
  );
  assert.ok(screen.getByText("Buổi 5 — Prompt nâng cao"));
  cleanup();
});

// ── Remediation F-INT-REM2 (Control đo Chrome 390/700/1280 trên 48b6685, `docs/spec/SPEC-web-ui.md §4.2.6`) ──

test("hideSchedule=true: link chi tiết buổi có min-h-11 (vùng chạm ≥44px — đo thật 374×29 @390, thiếu khối giờ học)", () => {
  render(
    <ul>
      <SessionItem session={session()} timeZone={TZ} cohortId={12} hideSchedule />
    </ul>,
  );
  const link = screen.getByRole("link", { name: /Buổi 5 — Prompt nâng cao/ });
  // KHẲNG ĐỊNH mutation sẽ khoá — gỡ `min-h-11` khỏi className làm dòng này ĐỎ mà không đỏ chỗ nào
  // khác (cùng khuôn `AssignmentSection.spec.tsx` "Chọn file"/DESIGN-TOKENS §5).
  assert.match(link.className, /\bmin-h-11\b/, `thiếu min-h-11: "${link.className}"`);
  cleanup();
});

test("hideSchedule=true: KHÔNG hiện huy hiệu trạng thái (status='scheduled' mặc định sẽ nói dối 'Sắp diễn ra' dù bài đã mở, D15)", () => {
  render(
    <ul>
      <SessionItem session={session({ status: "scheduled" })} timeZone={TZ} cohortId={12} hideSchedule />
    </ul>,
  );
  // KHÔNG đưa DOM node cho `assert.equal` (kể cả khi mong đợi `null`) — nếu assertion này ĐỎ, node
  // trả về là một node jsdom thật, và `util.inspect` của `node:assert` lặp qua tham chiếu
  // `document`/`window` của nó tới khi phình hết RAM máy (đo được, buộc reset cứng máy 2026-09-11 —
  // xem `.dely-dispatch/note-F-INT-REM2-memory.md`). Đếm SỐ LƯỢNG thay vì so sánh node.
  assert.equal(screen.queryAllByText(/Sắp diễn ra/).length, 0);
  cleanup();
});

test("hideSchedule=false (mặc định): huy hiệu VẪN hiện — không đổi hành vi lớp live", () => {
  render(
    <ul>
      <SessionItem session={session({ status: "scheduled" })} timeZone={TZ} cohortId={12} now={new Date("2026-09-14T12:00:00.000Z")} />
    </ul>,
  );
  assert.ok(screen.getByText("Sắp diễn ra"));
  cleanup();
});

// ── D16 (DR §7, Plan F Task 4) — `session.location` ─────────────────────────

test("location có giá trị: hiện 'Đến lớp: <tên>' trên dòng buổi", () => {
  render(
    <ul>
      <SessionItem
        session={session({ location: { name: "Văn phòng HNCA Q1", address: "12 Nguyễn Huệ", map_url: "https://maps.example.test/a" } })}
        timeZone={TZ}
        cohortId={12}
      />
    </ul>,
  );
  assert.ok(screen.getByText("Đến lớp: Văn phòng HNCA Q1"));
  cleanup();
});

test("location=null: KHÔNG hiện khối địa điểm (buổi thuần online, hành vi GỐC)", () => {
  render(
    <ul>
      <SessionItem session={session()} timeZone={TZ} cohortId={12} />
    </ul>,
  );
  // Đếm số lượng, KHÔNG đưa DOM node cho `assert.equal` — cùng lý do dòng "Sắp diễn ra" ở trên
  // (`.dely-dispatch/note-F-INT-REM2-memory.md`): node jsdom đỏ có thể phình RAM tới sập máy.
  assert.equal(screen.queryAllByText(/Đến lớp:/).length, 0);
  cleanup();
});

// Counterexample chính (Behaviour F-T4): "Đặt `location` sau cổng release như `meeting_url`" —
// PHẢI vẫn hiện dù `is_released: false`, khác hẳn nút "Vào phòng học" ngay bên dưới nó.
test("buổi CHƯA release VẪN hiện địa điểm — KHÔNG qua cổng release (khác meeting_url)", () => {
  render(
    <ul>
      <SessionItem
        session={session({
          is_released: false,
          lesson: { id: 9, order_index: 5, title: "Buổi 5" },
          meeting_url: null,
          meeting_provider: null,
          meeting_passcode: null,
          location: { name: "Văn phòng HNCA Q1", address: null, map_url: null },
        })}
        timeZone={TZ}
        cohortId={12}
      />
    </ul>,
  );
  assert.ok(screen.getByText("Đến lớp: Văn phòng HNCA Q1"));
  assert.ok(screen.getByText(/Nội dung buổi học sẽ hiện khi lớp mở buổi này/));
  cleanup();
});

test("hàng buổi có chevron › cuối hàng, nằm trong link (dấu hiệu bấm được), ẩn với trình đọc màn hình", () => {
  render(
    <ul>
      <SessionItem session={session()} timeZone={TZ} cohortId={12} finished />
    </ul>,
  );
  const link = screen.getByRole("link", { name: /Buổi 5 — Prompt nâng cao/ });
  const chevron = link.querySelector("svg.lucide-chevron-right");
  assert.ok(chevron, "thiếu chevron trong link hàng buổi");
  assert.equal(chevron.getAttribute("aria-hidden"), "true");
  assert.equal(link.lastElementChild?.contains(chevron), true, "chevron nằm cuối hàng");
  cleanup();
});

test("buổi đã qua có địa điểm: không ghi 'Đến lớp:', vẫn hiện tên nơi học; tên buổi dài xuống dòng thay vì bị nhãn cắt cụt", () => {
  const title = "Làm quen trợ lý AI trong công việc văn phòng hằng ngày";
  render(
    <ul>
      <SessionItem
        session={session({ status: "completed", lesson: { id: 9, order_index: 1, title }, location: { name: "Phòng 302", address: null, map_url: null } })}
        timeZone={TZ}
        cohortId={12}
        finished
      />
    </ul>,
  );
  assert.equal(screen.queryAllByText(/Đến lớp:/).length, 0);
  assert.ok(screen.getByText("Phòng 302"));
  const ten = screen.getByText(title);
  assert.doesNotMatch(ten.className, /\btruncate\b/);
  assert.match(ten.className, /\bline-clamp-2\b/);
  assert.match(ten.className, /\bbreak-words\b/);
  cleanup();
});

test("buổi sắp tới có địa điểm vẫn ghi 'Đến lớp:'", () => {
  render(
    <ul>
      <SessionItem session={session({ location: { name: "Phòng 302", address: null, map_url: null } })} timeZone={TZ} cohortId={12} />
    </ul>,
  );
  assert.ok(screen.getByText("Đến lớp: Phòng 302"));
  cleanup();
});

test("ngày giờ buổi theo mẫu §2.2: 'T2, 14/09 · 20:00 – 22:00', không đuôi múi giờ; khác năm của now thì thêm năm", () => {
  const { rerender } = render(
    <ul>
      <SessionItem session={session()} timeZone={TZ} cohortId={12} now={new Date("2026-09-10T03:00:00.000Z")} />
    </ul>,
  );
  try {
    assert.ok(screen.getByText("T2, 14/09 · 20:00 – 22:00"));
    rerender(
      <ul>
        <SessionItem session={session()} timeZone={TZ} cohortId={12} now={new Date("2027-01-10T03:00:00.000Z")} />
      </ul>,
    );
    assert.ok(screen.getByText("T2, 14/09/2026 · 20:00 – 22:00"));
    assert.ok(screen.queryByText(/GMT\+7/) === null, "không đuôi múi giờ");
  } finally {
    cleanup();
  }
});

test("Dòng buổi: tên buổi bậc Nội dung đậm, dòng ngày giờ bậc Metadata theo mẫu §2.2, chip + chevron nằm trong cùng một link", () => {
  render(
    <ul>
      <SessionItem session={session({ is_released: false, lesson: { id: 9, order_index: 2, title: "Buổi 2" } })} timeZone={TZ} cohortId={12} now={new Date("2026-09-10T00:00:00.000Z")} />
    </ul>,
  );
  const link = screen.getByRole("link", { name: /Buổi 2/ });
  const ten = screen.getByText("Buổi 2");
  assert.ok(ten.classList.contains("kieu-than-strong"));
  const gio = screen.getByText("T2, 14/09 · 20:00 – 22:00");
  assert.ok(gio.classList.contains("kieu-caption"));
  assert.ok(link.contains(gio));
  assert.ok(link.contains(screen.getByText("Chưa mở")), "chip trạng thái nằm trong hàng bấm được");
  assert.ok(link.querySelector("svg") !== null, "chevron cuối hàng");
  assert.ok(link.className.includes("min-h-11"), "vùng chạm ≥ 44px");
  cleanup();
});

test("badge truyền vào thay chip trạng thái của buổi ('Buổi tiếp theo' ở lịch desktop)", () => {
  render(
    <ul>
      <SessionItem session={session({ is_released: false })} timeZone={TZ} cohortId={12} badge={{ label: "Buổi tiếp theo", tone: "primary" }} />
    </ul>,
  );
  const chip = screen.getByText("Buổi tiếp theo");
  assert.ok(chip.className.includes("bg-primary-fill"));
  assert.equal(screen.queryAllByText("Chưa mở").length, 0);
  cleanup();
});

// ── Huy hiệu theo giờ thật và cặp nút vào học ──────────────────────────────

const RIENG = "https://us02web.zoom.us/w/81234567890?tk=TOKEN&pwd=abc";
// session(): 13:00–15:00 UTC ngày 2026-09-14.
const TRUOC_GIO = new Date("2026-09-14T12:00:00.000Z");
const TRONG_GIO = new Date("2026-09-14T14:00:00.000Z");
const SAU_GIO = new Date("2026-09-14T16:00:00.000Z");

function huyHieu(now: Date, over: Partial<CohortSession> = {}): string {
  render(
    <ul>
      <SessionItem session={session(over)} timeZone={TZ} cohortId={12} now={now} />
    </ul>,
  );
  const link = screen.getByRole("link", { name: /Buổi 5/ });
  const text = link.textContent ?? "";
  cleanup();
  return text;
}

test("huy hiệu theo giờ: buổi còn 'scheduled' trong DB nhưng đã qua giờ kết thúc ⇒ 'Đã học xong'; đang trong giờ ⇒ 'Đang diễn ra'; chưa tới ⇒ 'Sắp diễn ra'", () => {
  assert.match(huyHieu(SAU_GIO), /Đã học xong/);
  assert.doesNotMatch(huyHieu(SAU_GIO), /Sắp diễn ra/);
  assert.match(huyHieu(TRONG_GIO), /Đang diễn ra/);
  assert.match(huyHieu(TRUOC_GIO), /Sắp diễn ra/);
});

test("huy hiệu theo giờ: buổi huỷ giữ 'Đã huỷ' dù đã qua giờ; buổi chưa mở giữ 'Chưa mở'", () => {
  assert.match(huyHieu(SAU_GIO, { status: "cancelled" }), /Đã huỷ/);
  assert.match(huyHieu(SAU_GIO, { is_released: false }), /Chưa mở/);
});

test("cặp nút vào học: hai nút cách nhau (gap), mỗi nút giữ padding ngang — không nút nào bị bỏ padding làm chữ chạm mép nút", () => {
  render(
    <ul>
      <SessionItem session={session({ meeting_url: RIENG })} timeZone={TZ} cohortId={12} now={TRUOC_GIO} />
    </ul>,
  );
  const web = screen.getByRole("link", { name: "Vào học trên web" });
  const app = screen.getByRole("link", { name: "Mở bằng app Zoom" });
  for (const nut of [web, app]) {
    assert.match(nut.className, /\bpx-3\b/);
    assert.doesNotMatch(nut.className, /\bpx-0\b/);
  }
  assert.equal(web.parentElement, app.parentElement, "hai nút chung một khối bố cục");
  assert.match(web.parentElement!.className, /\bgap-2\b/);
  assert.match(web.parentElement!.className, /\bflex-col\b/, "màn hẹp xếp dọc");
  assert.match(web.parentElement!.className, /\bsm:flex-row\b/);
  cleanup();
});
