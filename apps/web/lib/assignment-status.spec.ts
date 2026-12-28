/**
 * `computeAssignmentDisplayStatus` — kết hợp `is_overdue` + `latest_submission.status` mà SERVER đã
 * tính (R-05). Review remediation B-T4-rem: hàm KHÔNG còn nhận `deadline`/`now` — nguồn sự thật là
 * server, không phải đồng hồ trình duyệt (xem docstring `assignment-status.ts`).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { computeAssignmentDisplayStatus } from "./assignment-status.js";

test("passed THẮNG mọi thứ khác — kể cả isOverdue=true", () => {
  const status = computeAssignmentDisplayStatus({ latestStatus: "passed", isOverdue: true });
  assert.equal(status, "passed");
});

test("isOverdue=true, chưa nộp lần nào -> overdue", () => {
  const status = computeAssignmentDisplayStatus({ latestStatus: null, isOverdue: true });
  assert.equal(status, "overdue");
});

// Server chỉ bật `is_overdue` cho bài chưa nộp lần nào; hai ca dưới chốt thứ tự đọc của client:
// bài đã nộp luôn lấy trạng thái từ `latestStatus`, cùng câu chữ với trang chi tiết bài.
test("isOverdue=true nhưng ĐÃ 'submitted' -> submitted (bài đã nộp không hiện 'Quá hạn')", () => {
  const status = computeAssignmentDisplayStatus({ latestStatus: "submitted", isOverdue: true });
  assert.equal(status, "submitted");
});

test("isOverdue=true nhưng ĐÃ 'needs_revision' -> needs_revision", () => {
  const status = computeAssignmentDisplayStatus({ latestStatus: "needs_revision", isOverdue: true });
  assert.equal(status, "needs_revision");
});

test("isOverdue=false, chưa nộp -> open", () => {
  const status = computeAssignmentDisplayStatus({ latestStatus: null, isOverdue: false });
  assert.equal(status, "open");
});

test("isOverdue=false, đã nộp 'submitted' -> submitted", () => {
  const status = computeAssignmentDisplayStatus({ latestStatus: "submitted", isOverdue: false });
  assert.equal(status, "submitted");
});

test("isOverdue=false, 'needs_revision' -> needs_revision", () => {
  const status = computeAssignmentDisplayStatus({ latestStatus: "needs_revision", isOverdue: false });
  assert.equal(status, "needs_revision");
});

// ── Important #2 (review remediation B-T4-rem): "server nói quá hạn, đồng hồ client nói không —
// và ngược lại — UI phải theo SERVER, không phải đồng hồ client". Chốt CHÍNH của remediation này:
// hàm không nhận `deadline`/`now` nữa nên "đồng hồ client" KHÔNG CÒN LÀ MỘT THAM SỐ CỦA HÀM — đây
// đã là bằng chứng ở tầng biên dịch (TypeScript sẽ đỏ nếu ai truyền thêm `deadline`/`now` vào input).
// Hai test dưới xác nhận Ở TẦNG CHẠY: `isOverdue` LÀ NGUỒN DUY NHẤT, tự nó đủ quyết định — không cần
// bất kỳ thông tin thời gian nào khác đi kèm. Ca "UI làm gì khi giữ input cũ trong lúc đồng hồ trôi
// qua deadline" giờ đã hết ý nghĩa vì input không còn `deadline` để "trôi qua" — chốt ở tầng UI
// (`MyAssignmentList.spec.tsx`) mới là nơi test được đúng nghĩa "UI theo server, không theo đồng hồ
// máy người xem", vì đó là nơi thật sự còn cầm một giá trị `deadline` để so lệch với `isOverdue`.
test("isOverdue=true đứng MỘT MÌNH (không kèm deadline nào) vẫn đủ để ra 'overdue' — nguồn DUY NHẤT", () => {
  const status = computeAssignmentDisplayStatus({ latestStatus: null, isOverdue: true });
  assert.equal(status, "overdue");
});

test("isOverdue=false đứng MỘT MÌNH vẫn đủ để KHÔNG ra 'overdue'", () => {
  const status = computeAssignmentDisplayStatus({ latestStatus: null, isOverdue: false });
  assert.notEqual(status, "overdue");
});
