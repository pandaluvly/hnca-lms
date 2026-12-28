/**
 * `SessionRecordingForm` (DR D4, Plan B Task 2).
 *
 * Focused verification Task 2: "Staff: 409 hiện đúng lời" — test dưới đây khẳng định ĐÚNG câu cho
 * 409 `SESSION_NOT_ENDED`, KHÁC câu cho 400 `UNSUPPORTED_RECORDING_URL` và KHÁC câu lỗi hệ thống
 * chung — ba nhánh không được gộp thành một câu mơ hồ.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { dangBat, tatCoLyDo } from "../../test/nut-tat.js";
import { renderWithRouter, type RouterCalls } from "../../test/kit.js";
import { SessionRecordingForm } from "./SessionRecordingForm.js";
import type { StaffCohortSession } from "@/lib/schemas";

function session(over: Partial<StaffCohortSession> = {}): StaffCohortSession {
  return {
    id: 501,
    session_date: "2020-01-01T13:00:00.000Z",
    duration_minutes: 120,
    end_time: "2020-01-01T15:00:00.000Z",
    status: "completed",
    is_released: true,
    lesson: { id: 501, order_index: 5, title: "Buổi 5" },
    assignment_deadline: null,
    meeting_provider: "zoom",
    meeting_url: "https://example.test/z",
    meeting_passcode: null,
    meeting_recording_id: null,
    bai_tap_bat_buoc: true,
    co_bai_tap: false,
    location: null,
    staffing: { lead: null, assistant: null, technician: null, missingLead: true, missingAssistant: true },
    ...over,
  };
}

/** Lỗi theo Canonical Error Format (`SPEC-web §8b.1`), cùng khuôn `lib/staff-api.spec.ts`. */
function loi(code: string) {
  return { success: false, error: { code, message: "…", details: null, correlation_id: "c1" } };
}

function stubPost(status: number, body: unknown) {
  const original = globalThis.fetch;
  const urls: string[] = [];
  let lastBody: unknown = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    urls.push(String(input));
    lastBody = init?.body !== undefined ? JSON.parse(String(init.body)) : null;
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { urls, getLastBody: () => lastBody, restore: () => { globalThis.fetch = original; } };
}

async function render(session_: StaffCohortSession, reload: () => void): Promise<RouterCalls> {
  let calls!: RouterCalls;
  await act(async () => {
    calls = renderWithRouter(<SessionRecordingForm session={session_} reload={reload} />);
  });
  return calls;
}

test("nộp thành công → gọi POST đúng URL kèm { url }, rồi reload() — KHÔNG tự vẽ trạng thái mới", async () => {
  const { urls, getLastBody, restore } = stubPost(200, {
    success: true,
    data: {
      id: "501",
      cohortId: "12",
      status: "completed",
      recording: { provider: "youtube", video_id: "abc12345678" },
      updatedAt: "2020-01-01T16:00:00.000Z",
    },
  });
  let reloaded = 0;
  try {
    await render(session(), () => {
      reloaded += 1;
    });
    const input = screen.getByPlaceholderText("https://youtu.be/...");
    await act(async () => {
      await userEvent.type(input, "https://youtu.be/abc12345678");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Đã lưu link recording.")));
    assert.equal(urls[0], "/v1/cohort-sessions/501/recording");
    assert.deepEqual(getLastBody(), { url: "https://youtu.be/abc12345678" });
    assert.equal(reloaded, 1);
  } finally {
    restore();
    cleanup();
  }
});

test("409 SESSION_NOT_ENDED → câu ĐÚNG LÝ DO, khác hẳn câu lỗi hệ thống", async () => {
  const { restore } = stubPost(409, loi("SESSION_NOT_ENDED"));
  try {
    await render(session(), () => {});
    const input = screen.getByPlaceholderText("https://youtu.be/...");
    await act(async () => {
      await userEvent.type(input, "https://youtu.be/abc12345678");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu" }));
    });
    await waitFor(() =>
      assert.ok(screen.getByText("Buổi này chưa kết thúc — chưa dán được recording.")),
    );
    // KHẲNG ĐỊNH PHỦ ĐỊNH — không được rơi vào câu lỗi hệ thống chung.
    assert.equal(screen.queryAllByText(/Lỗi từ hệ thống/).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("400 UNSUPPORTED_RECORDING_URL → câu khác hẳn câu 409", async () => {
  const { restore } = stubPost(400, loi("UNSUPPORTED_RECORDING_URL"));
  try {
    await render(session(), () => {});
    const input = screen.getByPlaceholderText("https://youtu.be/...");
    await act(async () => {
      await userEvent.type(input, "https://vimeo.com/123");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Link này không phải link YouTube hợp lệ.")));
    assert.equal(screen.queryAllByText("Buổi này chưa kết thúc — chưa dán được recording.").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("403 → câu về QUYỀN, không có nút thử lại nào ẩn trong câu", async () => {
  const { restore } = stubPost(403, loi("FORBIDDEN"));
  try {
    await render(session(), () => {});
    const input = screen.getByPlaceholderText("https://youtu.be/...");
    await act(async () => {
      await userEvent.type(input, "https://youtu.be/abc12345678");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu" }));
    });
    await waitFor(() =>
      assert.ok(screen.getByText("Tài khoản này không có quyền dán recording cho buổi này.")),
    );
  } finally {
    restore();
    cleanup();
  }
});

test("401 → điều hướng /dang-nhap, KHÔNG hiện câu lỗi trên form", async () => {
  const { restore } = stubPost(401, loi("UNAUTHORIZED"));
  try {
    const calls = await render(session(), () => {});
    const input = screen.getByPlaceholderText("https://youtu.be/...");
    await act(async () => {
      await userEvent.type(input, "https://youtu.be/abc12345678");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu" }));
    });
    await waitFor(() => assert.deepEqual(calls.replaced, ["/dang-nhap"]));
  } finally {
    restore();
    cleanup();
  }
});

test("5xx → câu lỗi hệ thống chung, khác câu 409/400/403", async () => {
  const { restore } = stubPost(500, { success: false, error: { code: "INTERNAL", message: "…", details: null, correlation_id: "c1" } });
  try {
    await render(session(), () => {});
    const input = screen.getByPlaceholderText("https://youtu.be/...");
    await act(async () => {
      await userEvent.type(input, "https://youtu.be/abc12345678");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Lỗi từ hệ thống, chưa lưu được — thử lại.")));
  } finally {
    restore();
    cleanup();
  }
});

test("chưa nhập gì → nút Lưu tắt có câu lý do, bấm không gửi; dán link ⇒ bật", async () => {
  const { urls, restore } = stubPost(200, { success: true, data: {} });
  try {
    await render(session(), () => {});
    const nut = screen.getByRole("button", { name: "Lưu" }) as HTMLButtonElement;
    tatCoLyDo(nut, "Dán link YouTube để lưu.");
    await userEvent.click(nut);
    assert.equal(urls.length, 0);
    await userEvent.type(screen.getByPlaceholderText("https://youtu.be/..."), "https://youtu.be/abc");
    dangBat(nut);
    assert.ok(screen.queryByText("Dán link YouTube để lưu.") === null, "đã có link ⇒ không còn câu lý do");
  } finally {
    restore();
    cleanup();
  }
});

test("đã có recording → nhãn nói RÕ 'đã có', không giả vờ ô trống là chưa dán gì", async () => {
  const { restore } = stubPost(200, { success: true, data: {} });
  try {
    await render(session({ meeting_recording_id: "abc12345678" }), () => {});
    assert.ok(screen.getByText("Đã có link YouTube — dán link khác để thay"));
  } finally {
    restore();
    cleanup();
  }
});
