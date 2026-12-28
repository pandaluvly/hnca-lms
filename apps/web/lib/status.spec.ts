import assert from "node:assert/strict";
import { test } from "node:test";
import { assignmentStatusBadge, cohortStatusBadge, diemDanhBuoiBadge, enrollmentAccess, enrollmentStatusBadge, sessionBadge, sessionBadgeAt, myCohortBadge, staffRoleLabel } from "./status.js";
import type { AssignmentDisplayStatus } from "./assignment-status.js";

test("W-13: cohort.status lạ -> hiện NGUYÊN VĂN, không nuốt thành nhãn quen", () => {
  const b = cohortStatusBadge("suspended_by_finance");
  assert.equal(b.label, "suspended_by_finance");
  assert.equal(b.tone, "warning", "trạng thái không nhận ra phải nổi lên, không chìm vào neutral");
});

test("W-13b: session.status lạ -> hiện nguyên văn (khi buổi ĐÃ mở)", () => {
  const b = sessionBadge({ status: "postponed", isReleased: true });
  assert.equal(b.label, "postponed");
});

test("buổi CHƯA mở -> 'Chưa mở' với mọi status trừ cancelled", () => {
  for (const status of ["scheduled", "live", "completed", "gì đó lạ"]) {
    assert.equal(sessionBadge({ status, isReleased: false }).label, "Chưa mở");
  }
});

test("buổi cancelled + isReleased=false -> 'Đã huỷ' (danger), không phải 'Chưa mở'; scheduled + isReleased=false vẫn 'Chưa mở'", () => {
  assert.deepEqual(sessionBadge({ status: "cancelled", isReleased: false }), { label: "Đã huỷ", tone: "danger" });
  assert.deepEqual(sessionBadge({ status: "cancelled", isReleased: true }), { label: "Đã huỷ", tone: "danger" });
  assert.deepEqual(sessionBadge({ status: "scheduled", isReleased: false }), { label: "Chưa mở", tone: "neutral" });
});

const GIO_BUOI = { startTime: "2026-10-12T13:00:00.000Z", endTime: "2026-10-12T15:00:00.000Z" };

test("sessionBadgeAt: scheduled + đã qua giờ kết thúc -> 'Đã học xong', không còn 'Sắp diễn ra'", () => {
  const b = sessionBadgeAt({ status: "scheduled", isReleased: true, ...GIO_BUOI }, new Date("2026-10-12T15:00:00.000Z"));
  assert.equal(b.label, "Đã học xong");
  assert.equal(b.tone, "success");
});

test("sessionBadgeAt: scheduled + đang trong khung giờ -> 'Đang diễn ra'", () => {
  const b = sessionBadgeAt({ status: "scheduled", isReleased: true, ...GIO_BUOI }, new Date("2026-10-12T14:00:00.000Z"));
  assert.equal(b.label, "Đang diễn ra");
});

test("sessionBadgeAt: scheduled + còn ở tương lai -> giữ 'Sắp diễn ra'", () => {
  const b = sessionBadgeAt({ status: "scheduled", isReleased: true, ...GIO_BUOI }, new Date("2026-10-12T12:59:59.000Z"));
  assert.equal(b.label, "Sắp diễn ra");
});

test("sessionBadgeAt: cancelled đã qua giờ -> giữ 'Đã huỷ' (cả khi chưa mở); scheduled chưa mở đã qua giờ -> giữ 'Chưa mở'", () => {
  const sau = new Date("2026-10-13T00:00:00.000Z");
  assert.equal(sessionBadgeAt({ status: "cancelled", isReleased: true, ...GIO_BUOI }, sau).label, "Đã huỷ");
  assert.equal(sessionBadgeAt({ status: "cancelled", isReleased: false, ...GIO_BUOI }, sau).label, "Đã huỷ");
  assert.equal(sessionBadgeAt({ status: "scheduled", isReleased: false, ...GIO_BUOI }, sau).label, "Chưa mở");
});

test("mọi nhãn đều có CHỮ (BB-2) — không trạng thái nào chỉ có màu", () => {
  const all = [
    ...["draft", "enrollment_open", "upcoming", "in_progress", "completed", "archived", "??"].map(cohortStatusBadge),
    ...["scheduled", "live", "completed", "cancelled", "??"].map((s) => sessionBadge({ status: s, isReleased: true })),
  ];
  for (const b of all) assert.ok(b.label.length > 0);
});

test("vai nhân sự lớp: trainer/mentor/assistant/technician đều có nhãn tiếng Việt", () => {
  assert.equal(staffRoleLabel("trainer"), "Giảng viên");
  assert.equal(staffRoleLabel("mentor"), "Mentor");
  assert.equal(staffRoleLabel("assistant"), "Trợ giảng");
  assert.equal(staffRoleLabel("technician"), "Kỹ thuật");
});

// ── assignmentStatusBadge (R-05, Plan B Task 4) ─────────────────────────

test("assignmentStatusBadge: 5 giá trị đều có nhãn CHỮ riêng (BB-2)", () => {
  const values: AssignmentDisplayStatus[] = ["open", "submitted", "passed", "needs_revision", "overdue"];
  const seen = new Set<string>();
  for (const v of values) {
    const b = assignmentStatusBadge(v);
    assert.ok(b.label.length > 0, `${v} phải có nhãn`);
    seen.add(b.label);
  }
  assert.equal(seen.size, values.length, "5 trạng thái phải ra 5 nhãn KHÁC NHAU");
});

test("assignmentStatusBadge: overdue -> tone 'danger' (nổi bật hơn needs_revision/warning)", () => {
  assert.equal(assignmentStatusBadge("overdue").tone, "danger");
});

test("assignmentStatusBadge: passed dùng ĐÚNG chữ 'Đạt' như submissionStatusBadge — một trạng thái, một chữ", () => {
  assert.equal(assignmentStatusBadge("passed").label, "Đạt");
});

test("TTGD-1: enrollmentAccess — đủ 8 giá trị DB + giá trị lạ vào đúng nhóm", () => {
  const bang: ReadonlyArray<readonly [string, "vao_duoc" | "cho" | "da_roi"]> = [
    ["active", "vao_duoc"],
    ["completed", "vao_duoc"],
    ["suspended", "vao_duoc"],
    ["pending", "cho"],
    ["deferred", "cho"],
    ["withdrawn", "da_roi"],
    ["refunded", "da_roi"],
    ["transferred", "da_roi"],
    ["xyz", "da_roi"],
    ["", "da_roi"],
  ];
  for (const [status, nhom] of bang) assert.equal(enrollmentAccess(status), nhom, status);
});

test("TTGD-D2: enrollmentStatusBadge — nhãn D2; giá trị lạ hiện nguyên văn, tông cảnh báo", () => {
  const bang: ReadonlyArray<readonly [string, string]> = [
    ["pending", "Chờ xác nhận"],
    ["suspended", "Tạm dừng"],
    ["deferred", "Bảo lưu"],
    ["withdrawn", "Đã rút"],
    ["transferred", "Đã chuyển lớp"],
    ["refunded", "Đã hoàn tiền"],
  ];
  for (const [status, nhan] of bang) assert.equal(enrollmentStatusBadge(status).label, nhan, status);
  assert.deepEqual(enrollmentStatusBadge("xyz"), { label: "xyz", tone: "warning" });
});

test("myCohortBadge: active + enrollment_open/upcoming -> 'Sắp khai giảng'; trạng thái khác giữ nhãn lớp", () => {
  assert.equal(myCohortBadge("enrollment_open", "active").label, "Sắp khai giảng");
  assert.equal(myCohortBadge("upcoming", "active").label, "Sắp khai giảng");
  assert.equal(myCohortBadge("enrollment_open", "pending").label, "Đang mở đăng ký");
  assert.equal(myCohortBadge("in_progress", "active").label, "Đang học");
  assert.equal(myCohortBadge("lạ", "active").label, "lạ");
});

test("diemDanhBuoiBadge: buổi chưa kết thúc luôn là 'Chưa có' (trung tính) bất kể attendance_status; đã kết thúc giữ chip theo kết quả", () => {
  for (const st of [null, "pending", "provisional", "final"] as const) {
    assert.deepEqual(diemDanhBuoiBadge(st, false), { label: "Chưa có", tone: "neutral" });
  }
  assert.deepEqual(diemDanhBuoiBadge("final"), { label: "Đã chốt", tone: "success" });
  assert.deepEqual(diemDanhBuoiBadge("final", true), { label: "Đã chốt", tone: "success" });
  assert.deepEqual(diemDanhBuoiBadge("pending", true), { label: "Đang tính lại", tone: "primary" });
  assert.equal(diemDanhBuoiBadge(null, true), null);
});
