/**
 * Năm form của trang buổi staff nằm trong `SectionCard`, nên phần tử ngoài cùng của form không mang khung riêng
 * (viền/nền/bo góc/đệm) — nếu có, thẻ chứa thêm một khung thứ hai. Chỗ nào cần khung (panel "Bước 2" của
 * `CohortStaffingSection`) tự bọc ở chỗ gọi.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup } from "@testing-library/react";
import type { ReactElement } from "react";
import { renderWithRouter } from "../../test/kit.js";
import { LOP_KHUNG } from "../../test/khung.js";
import type { StaffCohortSession } from "@/lib/schemas";
import { SessionBaiTapBatBuoc } from "./SessionBaiTapBatBuoc.js";
import { SessionDeadlineForm } from "./SessionDeadlineForm.js";
import { SessionLocationForm } from "./SessionLocationForm.js";
import { SessionRecordingForm } from "./SessionRecordingForm.js";
import { SessionStaffingForm } from "./SessionStaffingForm.js";

function buoi(over: Partial<StaffCohortSession> = {}): StaffCohortSession {
  return {
    id: 501,
    session_date: "2026-10-16T12:00:00.000Z",
    duration_minutes: 120,
    end_time: "2026-10-16T14:00:00.000Z",
    status: "scheduled",
    is_released: false,
    lesson: { id: 501, order_index: 1, title: "Buổi 1" },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    meeting_recording_id: null,
    bai_tap_bat_buoc: true,
    co_bai_tap: true,
    location: null,
    staffing: { lead: null, assistant: null, technician: null, missingLead: true, missingAssistant: true },
    ...over,
  };
}

const FORMS: ReadonlyArray<readonly [string, ReactElement]> = [
  ["SessionStaffingForm", <SessionStaffingForm key="s" cohortId="9" session={buoi()} roster={[]} canEdit onChanged={() => {}} />],
  ["SessionLocationForm", <SessionLocationForm key="l" session={buoi()} />],
  ["SessionDeadlineForm", <SessionDeadlineForm key="d" session={buoi()} reload={() => {}} />],
  ["SessionRecordingForm", <SessionRecordingForm key="r" session={buoi()} reload={() => {}} />],
  ["SessionBaiTapBatBuoc", <SessionBaiTapBatBuoc key="b" session={buoi()} reload={() => {}} />],
];

for (const [ten, form] of FORMS) {
  test(`${ten}: phần tử ngoài cùng không mang viền/nền/bo góc/đệm`, () => {
    try {
      renderWithRouter(form);
      const goc = document.body.firstElementChild?.firstElementChild;
      assert.ok(goc !== null && goc !== undefined, "form không render gì");
      assert.ok(!LOP_KHUNG.test(goc.className), `${ten} còn khung: "${goc.className}"`);
    } finally {
      cleanup();
    }
  });
}

test("bộ nhận khung bắt đúng các dạng hay gặp (test trên không lọc hụt)", () => {
  for (const lop of ["mt-2 rounded-[var(--radius)] border p-3", "mt-3 rounded-[var(--radius)] bg-muted p-3", "border", "px-3", "pb-2", "sm:p-4", "shadow-sm"]) {
    assert.ok(LOP_KHUNG.test(lop), lop);
  }
  for (const lop of ["", "mt-3", "flex flex-col gap-3", "min-h-11 w-full"]) {
    assert.ok(!LOP_KHUNG.test(lop), lop);
  }
});
