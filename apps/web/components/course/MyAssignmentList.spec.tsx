/** `MyAssignmentList` (`/bai-tap`, DR D6, brief §18 · §38.11–38.12). */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MyAssignmentList } from "./MyAssignmentList.js";
import type { MyAssignment } from "@/lib/schemas";
import { ShellSessionContext, type ShellSession } from "@/lib/shell-session";

const TZ = "Asia/Ho_Chi_Minh";

function assignment(over: Partial<MyAssignment> = {}): MyAssignment {
  return {
    assignment_id: 1,
    title: "BTVN Buổi 1",
    max_attempts: 3,
    cohort_id: 12,
    session_id: 9,
    deadline: "2026-09-08T16:59:59.000Z",
    is_overdue: false,
    latest_submission: null,
    attempts_used: 0,
    attempts_remaining: 3,
    ...over,
  };
}

function sub(status: string, attempt_no = 1) {
  return { id: 100 + attempt_no, attempt_no, status, submitted_at: "2026-09-07T10:00:00.000Z", is_late: false };
}

function groupTitles(): string[] {
  return screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent?.trim() ?? "");
}

function rowTitlesIn(groupTitle: string): string[] {
  const section = screen.getByRole("region", { name: groupTitle });
  return within(section)
    .getAllByRole("link")
    .map((l) => l.querySelector("p")?.textContent ?? "");
}

test("rỗng -> câu empty state của brief §28 xưng anh/chị, không nhóm nào", () => {
  render(<MyAssignmentList assignments={[]} timeZone={TZ} cohortId={12} />);
  assert.ok(screen.getByText("Anh/chị chưa có bài tập cần làm."));
  assert.ok(screen.getByText("Bài tập mới sẽ xuất hiện tại đây khi giảng viên mở."));
  assert.equal(screen.queryAllByRole("heading").length, 0);
  cleanup();
});

test("rỗng, lớp tự học -> không nhắc 'giảng viên mở'", () => {
  render(<MyAssignmentList assignments={[]} timeZone={TZ} cohortId={12} selfPaced />);
  assert.ok(screen.getByText("Anh/chị chưa có bài tập cần làm."));
  assert.ok(screen.getByText("Khoá học này hiện chưa có bài tập."));
  assert.doesNotMatch(document.body.textContent ?? "", /giảng viên|\bBạn\b/);
  cleanup();
});

test("hàng bấm được vào đúng trang nộp bài /lop-cua-toi/{cohortId}/bai-tap/{assignment_id}", () => {
  render(<MyAssignmentList assignments={[assignment({ assignment_id: 7, session_id: 9 })]} timeZone={TZ} cohortId={12} />);
  const link = screen.getByRole("link", { name: /BTVN Buổi 1/ });
  assert.equal(link.getAttribute("href"), "/lop-cua-toi/12/bai-tap/7");
  assert.ok(within(link).getByText(/Làm bài/));
  cleanup();
});

test("nhóm theo trạng thái, thứ tự Cần làm → Cần nộp lại → Chờ phản hồi → Đã hoàn thành, mỗi bài đúng nhóm", () => {
  render(
    <MyAssignmentList
      assignments={[
        assignment({ assignment_id: 1, title: "Đạt", latest_submission: sub("passed") }),
        assignment({ assignment_id: 2, title: "Chờ", latest_submission: sub("submitted") }),
        assignment({ assignment_id: 3, title: "Sửa", latest_submission: sub("needs_revision") }),
        assignment({ assignment_id: 4, title: "Mới", latest_submission: null }),
        assignment({ assignment_id: 5, title: "Trễ", latest_submission: null, is_overdue: true }),
      ]}
      timeZone={TZ}
      cohortId={12}
    />,
  );
  assert.deepEqual(groupTitles(), ["Cần làm", "Cần nộp lại", "Chờ phản hồi", "Đã hoàn thành"]);
  assert.deepEqual(rowTitlesIn("Cần làm"), ["Mới", "Trễ"]);
  assert.deepEqual(rowTitlesIn("Cần nộp lại"), ["Sửa"]);
  assert.deepEqual(rowTitlesIn("Chờ phản hồi"), ["Chờ"]);
  assert.deepEqual(rowTitlesIn("Đã hoàn thành"), ["Đạt"]);
  cleanup();
});

test("nhóm rỗng không hiện", () => {
  render(
    <MyAssignmentList
      assignments={[assignment({ latest_submission: sub("submitted") })]}
      timeZone={TZ}
      cohortId={12}
    />,
  );
  assert.deepEqual(groupTitles(), ["Chờ phản hồi"]);
  cleanup();
});

test("đã nộp rồi hạn qua -> ở 'Chờ phản hồi', huy hiệu 'Đang chờ chấm' (cùng chữ trang chi tiết), không 'Quá hạn'", () => {
  render(
    <MyAssignmentList
      assignments={[
        assignment({ assignment_id: 1, latest_submission: sub("submitted"), deadline: "2020-01-01T00:00:00.000Z", is_overdue: false }),
        // Dù cờ `is_overdue` có bật nhầm, bài đã nộp vẫn đọc trạng thái nộp trước.
        assignment({ assignment_id: 2, latest_submission: sub("submitted"), deadline: "2020-01-01T00:00:00.000Z", is_overdue: true }),
      ]}
      timeZone={TZ}
      cohortId={12}
    />,
  );
  assert.deepEqual(groupTitles(), ["Chờ phản hồi"]);
  assert.equal(screen.getAllByText("Đang chờ chấm").length, 2);
  assert.equal(screen.queryAllByText("Quá hạn").length, 0);
  cleanup();
});

test("cần nộp lại mà hạn đã qua -> huy hiệu 'Cần nộp lại', không 'Quá hạn'", () => {
  render(
    <MyAssignmentList
      assignments={[assignment({ latest_submission: sub("needs_revision"), deadline: "2020-01-01T00:00:00.000Z", is_overdue: true })]}
      timeZone={TZ}
      cohortId={12}
    />,
  );
  assert.ok(screen.getAllByText("Cần nộp lại").length >= 1);
  assert.equal(screen.queryAllByText("Quá hạn").length, 0);
  cleanup();
});

test("bản superseded không bao giờ là trạng thái của bài: không nhóm, không nhãn riêng", () => {
  render(
    <MyAssignmentList
      assignments={[assignment({ latest_submission: sub("superseded") })]}
      timeZone={TZ}
      cohortId={12}
    />,
  );
  assert.deepEqual(groupTitles(), ["Cần làm"]);
  assert.equal(screen.queryAllByText(/superseded|Đã thay/i).length, 0);
  assert.ok(screen.getByText("Chưa nộp"));
  cleanup();
});

test("BB-2: huy hiệu trạng thái là CHỮ — is_overdue=true hiện 'Quá hạn'", () => {
  render(<MyAssignmentList assignments={[assignment({ is_overdue: true })]} timeZone={TZ} cohortId={12} />);
  assert.ok(screen.getByText("Quá hạn"));
  cleanup();
});

test("không có hạn nộp -> nói rõ 'Không có hạn nộp cố định', không để trống", () => {
  render(<MyAssignmentList assignments={[assignment({ deadline: null })]} timeZone={TZ} cohortId={12} />);
  assert.ok(screen.getByText(/Không có hạn nộp cố định/));
  cleanup();
});

// ── Nguồn sự thật là SERVER, không phải deadline/đồng hồ client (review remediation B-T4-rem,
// finding "Important") — hai ca dưới đây cố tình cho `deadline` NÓI NGƯỢC với `is_overdue`, thứ mà
// chỉ đo được Ở TẦNG UI này (tầng hàm thuần `computeAssignmentDisplayStatus` không còn nhận
// `deadline` nên không còn "đồng hồ" nào để lệch — xem `assignment-status.spec.ts`).

test("is_overdue=true nhưng deadline TRONG TƯƠNG LAI (đồng hồ 'nói' chưa quá hạn) -> huy hiệu VẪN 'Quá hạn' (theo server)", () => {
  render(
    <MyAssignmentList
      assignments={[assignment({ is_overdue: true, deadline: "2099-01-01T00:00:00.000Z" })]}
      timeZone={TZ}
      cohortId={12}
    />,
  );
  assert.ok(screen.getByText("Quá hạn"));
  cleanup();
});

test("is_overdue=false nhưng deadline TRONG QUÁ KHỨ (đồng hồ 'nói' đã quá hạn) -> huy hiệu KHÔNG 'Quá hạn' (theo server)", () => {
  render(
    <MyAssignmentList
      assignments={[assignment({ is_overdue: false, deadline: "2020-01-01T00:00:00.000Z" })]}
      timeZone={TZ}
      cohortId={12}
    />,
  );
  // `queryAllByText(...).length === 0`, KHÔNG `queryByText(...) === null` — memory
  // `test-do-lam-sap-may-khong-phai-test-cham`: `assert.equal` với một node jsdom (khi ĐỎ) khiến
  // `node:assert` dựng chuỗi diff bằng `util.inspect` trên node trỏ vòng ngược ra `document`/
  // `window` ⇒ chuỗi không đáy, có thể ngốn hết RAM máy thật (tiền lệ: 395 GB, reset cứng).
  assert.equal(screen.queryAllByText("Quá hạn").length, 0);
  assert.ok(screen.getByText("Chưa nộp"));
  cleanup();
});

test("bài đã Đạt ⇒ hàng không ghi 'Còn N/M lượt nộp'; bài chưa Đạt vẫn ghi", () => {
  render(
    <MyAssignmentList
      assignments={[
        assignment({ assignment_id: 1, title: "Bài đã đạt", latest_submission: sub("passed"), attempts_used: 1, attempts_remaining: 2 }),
        assignment({ assignment_id: 2, title: "Bài cần sửa", latest_submission: sub("needs_revision"), attempts_used: 1, attempts_remaining: 2 }),
      ]}
      timeZone={TZ}
      cohortId={12}
    />,
  );
  const daDat = screen.getByRole("link", { name: /Bài đã đạt/ });
  const canSua = screen.getByRole("link", { name: /Bài cần sửa/ });
  assert.doesNotMatch(daDat.textContent ?? "", /lượt nộp/);
  assert.match(canSua.textContent ?? "", /Còn 2\/3 lượt nộp/);
  cleanup();
});

test("empty state xưng theo danh_xung của người đang đăng nhập", () => {
  const phien = (danh_xung: "anh" | "chi" | null): ShellSession => ({ me: { ho_ten: "Trần Thị Lan", danh_xung } as never, error: null, reload: () => {}, reportCohortDeliveryMode: () => {} });
  for (const [danhXung, cau] of [["anh", "Anh chưa có bài tập cần làm."], ["chi", "Chị chưa có bài tập cần làm."], [null, "Anh/chị chưa có bài tập cần làm."]] as const) {
    render(<ShellSessionContext.Provider value={phien(danhXung)}><MyAssignmentList assignments={[]} timeZone={TZ} cohortId={12} /></ShellSessionContext.Provider>);
    assert.ok(screen.getByText(cau));
    cleanup();
  }
});
