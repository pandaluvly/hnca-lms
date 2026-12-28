/**
 * `SessionDeadlineForm` — ô sửa hạn nộp từng buổi trên màn quản trị lớp
 * (`.ai/DC-co-hoi-be-thong-va-han-nop-bai.md` QĐ7): lưu, xoá, lỗi 400 tiếng Việt, giờ VN kèm `+07:00`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import { dangBat, tatCoLyDo } from "../../test/nut-tat.js";
import { SessionDeadlineForm, isoToVnLocalInput, vnLocalInputToIso } from "./SessionDeadlineForm.js";
import type { StaffCohortSession } from "@/lib/schemas";

function session(over: Partial<StaffCohortSession> = {}): StaffCohortSession {
  return {
    id: 501,
    session_date: "2026-10-16T12:00:00.000Z",
    duration_minutes: 120,
    end_time: "2026-10-16T14:00:00.000Z",
    status: "scheduled",
    is_released: false,
    lesson: { id: 501, order_index: 1, title: "Buổi 1" },
    assignment_deadline: "2026-10-18T16:59:00.000Z",
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    meeting_recording_id: null,
    bai_tap_bat_buoc: true,
    co_bai_tap: false,
    location: null,
    staffing: { lead: null, assistant: null, technician: null, missingLead: true, missingAssistant: true },
    ...over,
  };
}

function stubFetch(status: number, body: unknown) {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; method: string | undefined; body: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method, body: init?.body !== undefined ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const OK = (deadline: string | null) => ({ success: true, data: { id: "501", session_date: "2026-10-16T12:00:00.000Z", assignment_deadline: deadline } });

test("đổi giờ VN ⇄ ISO: hiển thị theo giờ VN, gửi kèm +07:00", () => {
  assert.equal(isoToVnLocalInput("2026-10-18T16:59:00.000Z"), "2026-10-18T23:59");
  assert.equal(isoToVnLocalInput(null), "");
  assert.equal(vnLocalInputToIso("2026-10-18T23:59"), "2026-10-18T23:59:00+07:00");
});

test("ô hiện hạn hiện có theo giờ VN; lưu ⇒ PATCH đúng URL, body có +07:00, rồi reload()", async () => {
  const { calls, restore } = stubFetch(200, OK("2026-10-19T05:00:00.000Z"));
  let reloaded = 0;
  try {
    await act(async () => {
      renderWithRouter(<SessionDeadlineForm session={session()} reload={() => { reloaded += 1; }} />);
    });
    const input = screen.getByLabelText("Hạn nộp (giờ Việt Nam)") as HTMLInputElement;
    assert.equal(input.value, "2026-10-18T23:59");
    fireEvent.change(input, { target: { value: "2026-10-19T12:00" } });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu" }));
    });
    await waitFor(() => assert.equal(reloaded, 1));
    assert.equal(calls.length, 1);
    assert.ok(calls[0]!.url.endsWith("/v1/cohort-sessions/501/assignment-deadline"));
    assert.equal(calls[0]!.method, "PATCH");
    assert.deepEqual(calls[0]!.body, { assignment_deadline: "2026-10-19T12:00:00+07:00" });
    assert.ok(screen.getByText("Đã lưu hạn nộp."));
  } finally {
    restore();
    cleanup();
  }
});

test("Xoá hạn ⇒ PATCH { assignment_deadline: null }, ô trống, reload()", async () => {
  const { calls, restore } = stubFetch(200, OK(null));
  let reloaded = 0;
  try {
    await act(async () => {
      renderWithRouter(<SessionDeadlineForm session={session()} reload={() => { reloaded += 1; }} />);
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Xoá hạn" }));
    });
    await waitFor(() => assert.equal(reloaded, 1));
    assert.deepEqual(calls[0]!.body, { assignment_deadline: null });
    assert.equal((screen.getByLabelText("Hạn nộp (giờ Việt Nam)") as HTMLInputElement).value, "");
    assert.ok(screen.getByText("Đã xoá hạn nộp."));
  } finally {
    restore();
    cleanup();
  }
});

test("buổi chưa có hạn ⇒ nút Xoá hạn bị khoá", async () => {
  try {
    await act(async () => {
      renderWithRouter(<SessionDeadlineForm session={session({ assignment_deadline: null })} reload={() => {}} />);
    });
    assert.equal((screen.getByRole("button", { name: "Xoá hạn" }) as HTMLButtonElement).disabled, true);
  } finally {
    cleanup();
  }
});

test("chưa chọn hạn ⇒ 'Lưu' tắt kèm câu 'Chọn ngày giờ hạn nộp để lưu.', bấm không gửi; chọn hạn thì bật", async () => {
  const original = globalThis.fetch;
  let soLan = 0;
  globalThis.fetch = (async () => {
    soLan += 1;
    return new Response("{}", { status: 500 });
  }) as typeof fetch;
  try {
    await act(async () => {
      renderWithRouter(<SessionDeadlineForm session={session({ assignment_deadline: null })} reload={() => {}} />);
    });
    const nut = screen.getByRole("button", { name: "Lưu" });
    tatCoLyDo(nut, "Chọn ngày giờ hạn nộp để lưu.");
    await act(async () => { await userEvent.click(nut); });
    assert.equal(soLan, 0);
    fireEvent.change(screen.getByLabelText("Hạn nộp (giờ Việt Nam)"), { target: { value: "2026-10-01T21:00" } });
    dangBat(screen.getByRole("button", { name: "Lưu" }));
    assert.equal(screen.queryAllByText("Chọn ngày giờ hạn nộp để lưu.").length, 0);
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

test("400 DEADLINE_BEFORE_SESSION ⇒ câu tiếng Việt đúng lý do, không reload", async () => {
  const { restore } = stubFetch(400, {
    success: false,
    error: { code: "DEADLINE_BEFORE_SESSION", message: "…", details: null, correlation_id: "c1" },
  });
  let reloaded = 0;
  try {
    await act(async () => {
      renderWithRouter(<SessionDeadlineForm session={session()} reload={() => { reloaded += 1; }} />);
    });
    fireEvent.change(screen.getByLabelText("Hạn nộp (giờ Việt Nam)"), { target: { value: "2026-10-16T18:00" } });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Hạn nộp không được trước giờ bắt đầu buổi học.")));
    assert.equal(reloaded, 0);
  } finally {
    restore();
    cleanup();
  }
});
