/**
 * `SessionBaiTapBatBuoc` — ô "Bài tập buổi này bắt buộc để cấp chứng nhận" trên màn quản trị lớp
 * (`.ai/DR-hoc-bu-bat-buoc.md` §A4): chỉ hiện khi bài học có bài tập, gửi đúng PATCH, báo lỗi bằng tiếng Việt.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import { SessionBaiTapBatBuoc } from "./SessionBaiTapBatBuoc.js";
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
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    meeting_recording_id: null,
    location: null,
    bai_tap_bat_buoc: true,
    co_bai_tap: true,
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

const LABEL = "Bài tập buổi này bắt buộc để cấp chứng nhận";
const OK = (value: boolean) => ({ success: true, data: { id: "501", bai_tap_bat_buoc: value } });

test("buổi mà bài học không có bài tập ⇒ không hiện ô", async () => {
  try {
    await act(async () => {
      renderWithRouter(<SessionBaiTapBatBuoc session={session({ co_bai_tap: false })} reload={() => {}} />);
    });
    assert.ok(screen.queryByLabelText(LABEL) === null, "buổi không có bài tập thì không có ô");
  } finally {
    cleanup();
  }
});

test("ô phản ánh cờ của buổi: bật khi bắt buộc, tắt khi không", async () => {
  try {
    await act(async () => {
      renderWithRouter(<SessionBaiTapBatBuoc session={session({ bai_tap_bat_buoc: false })} reload={() => {}} />);
    });
    assert.equal((screen.getByLabelText(LABEL) as HTMLInputElement).checked, false);
    cleanup();
    await act(async () => {
      renderWithRouter(<SessionBaiTapBatBuoc session={session({ bai_tap_bat_buoc: true })} reload={() => {}} />);
    });
    assert.equal((screen.getByLabelText(LABEL) as HTMLInputElement).checked, true);
  } finally {
    cleanup();
  }
});

test("bỏ chọn ⇒ PATCH đúng URL với bat_buoc=false, báo đã lưu rồi reload()", async () => {
  const { calls, restore } = stubFetch(200, OK(false));
  let reloaded = 0;
  try {
    await act(async () => {
      renderWithRouter(<SessionBaiTapBatBuoc session={session()} reload={() => { reloaded += 1; }} />);
    });
    await act(async () => {
      await userEvent.click(screen.getByLabelText(LABEL));
    });
    await waitFor(() => assert.equal(reloaded, 1));
    assert.equal(calls.length, 1);
    assert.ok(calls[0]!.url.endsWith("/v1/cohort-sessions/501/bai-tap-bat-buoc"));
    assert.equal(calls[0]!.method, "PATCH");
    assert.deepEqual(calls[0]!.body, { bat_buoc: false });
    assert.ok(screen.getByText("Bài tập buổi này không còn bắt buộc."));
  } finally {
    restore();
    cleanup();
  }
});

test("chọn lại ⇒ PATCH bat_buoc=true", async () => {
  const { calls, restore } = stubFetch(200, OK(true));
  try {
    await act(async () => {
      renderWithRouter(<SessionBaiTapBatBuoc session={session({ bai_tap_bat_buoc: false })} reload={() => {}} />);
    });
    await act(async () => {
      await userEvent.click(screen.getByLabelText(LABEL));
    });
    await waitFor(() => assert.equal(calls.length, 1));
    assert.deepEqual(calls[0]!.body, { bat_buoc: true });
    assert.ok(screen.getByText("Bài tập buổi này đã được tính vào chứng nhận."));
  } finally {
    restore();
    cleanup();
  }
});

test("403 ⇒ câu tiếng Việt về quyền, không reload", async () => {
  const { restore } = stubFetch(403, {
    success: false,
    error: { code: "FORBIDDEN", message: "…", details: null, correlation_id: "c1" },
  });
  let reloaded = 0;
  try {
    await act(async () => {
      renderWithRouter(<SessionBaiTapBatBuoc session={session()} reload={() => { reloaded += 1; }} />);
    });
    await act(async () => {
      await userEvent.click(screen.getByLabelText(LABEL));
    });
    await waitFor(() => assert.ok(screen.getByText("Tài khoản này không có quyền đổi cài đặt của buổi học.")));
    assert.equal(reloaded, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("lỗi khác ⇒ câu thử lại chung, không reload", async () => {
  const { restore } = stubFetch(500, {
    success: false,
    error: { code: "INTERNAL_SERVER_ERROR", message: "…", details: null, correlation_id: "c1" },
  });
  let reloaded = 0;
  try {
    await act(async () => {
      renderWithRouter(<SessionBaiTapBatBuoc session={session()} reload={() => { reloaded += 1; }} />);
    });
    await act(async () => {
      await userEvent.click(screen.getByLabelText(LABEL));
    });
    await waitFor(() => assert.ok(screen.getByText("Chưa lưu được. Hãy thử lại.")));
    assert.equal(reloaded, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("đang lưu: ô bị khoá, bấm lần hai không gọi API thêm, xong thì mở lại", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  globalThis.fetch = (async () => {
    calls += 1;
    await gate;
    return new Response(JSON.stringify(OK(false)), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    await act(async () => {
      renderWithRouter(<SessionBaiTapBatBuoc session={session()} reload={() => {}} />);
    });
    const box = screen.getByLabelText(LABEL) as HTMLInputElement;
    await act(async () => {
      fireEvent.click(box);
    });
    await waitFor(() => assert.equal(calls, 1));
    assert.equal(box.disabled, true);
    await act(async () => {
      fireEvent.click(box);
      fireEvent.click(box);
    });
    assert.equal(calls, 1);
    await act(async () => {
      release();
    });
    await waitFor(() => assert.equal(box.disabled, false));
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});
