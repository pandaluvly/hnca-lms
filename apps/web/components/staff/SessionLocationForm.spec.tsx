/**
 * `SessionLocationForm` (DR D16, Plan F Task 5).
 *
 * KHÁC `SessionRecordingForm.spec.tsx`: không có `reload` để kiểm — thay vào đó test khẳng định ba
 * ô nhập GIỮ NGUYÊN giá trị vừa lưu sau khi thành công (component tự làm nguồn hiển thị, xem
 * docstring `SessionLocationForm.tsx`), và "Xoá địa điểm" xoá sạch cả ba ô.
 *
 * Remediation F-INT-REM2 — R-39 nay mang `location`, thêm test cho hai hành vi MỚI: (1) ba ô nhập
 * PREFILL từ `session.location` lúc mount, (2) nút "Xoá địa điểm" chỉ bật khi buổi HIỆN CÓ địa điểm
 * (đã lưu ở server, không phải "đang gõ dở").
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { dangBat, tatCoLyDo } from "../../test/nut-tat.js";
import { renderWithRouter, type RouterCalls } from "../../test/kit.js";
import { SessionLocationForm } from "./SessionLocationForm.js";
import type { StaffCohortSession } from "@/lib/schemas";

function session(over: Partial<StaffCohortSession> = {}): StaffCohortSession {
  return {
    id: 501,
    session_date: "2020-01-01T13:00:00.000Z",
    duration_minutes: 120,
    end_time: "2020-01-01T15:00:00.000Z",
    status: "scheduled",
    is_released: true,
    lesson: { id: 501, order_index: 5, title: "Buổi 5" },
    assignment_deadline: null,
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

/** Lỗi theo Canonical Error Format (`SPEC-web §8b.1`), cùng khuôn `SessionRecordingForm.spec.tsx`. */
function loi(code: string) {
  return { success: false, error: { code, message: "…", details: null, correlation_id: "c1" } };
}

function stubPut(status: number, body: unknown) {
  const original = globalThis.fetch;
  const calls: { url: string; method: string | undefined; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method,
      body: init?.body !== undefined ? JSON.parse(String(init.body)) : null,
    });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

async function render(session_: StaffCohortSession): Promise<RouterCalls> {
  let calls!: RouterCalls;
  await act(async () => {
    calls = renderWithRouter(<SessionLocationForm session={session_} />);
  });
  return calls;
}

test("Lưu địa điểm hợp lệ → PUT đúng URL/method/body, ô nhập GIỮ NGUYÊN giá trị vừa gửi", async () => {
  const { calls, restore } = stubPut(200, {
    success: true,
    data: { id: "501", cohortId: "12", location: { name: "Phòng 301", address: "12 Lê Lợi", map_url: null }, updatedAt: "…" },
  });
  try {
    await render(session());
    await act(async () => {
      await userEvent.type(screen.getByPlaceholderText("Tên nơi học (vd: Phòng 301, Toà A)"), "Phòng 301");
      await userEvent.type(screen.getByPlaceholderText("Địa chỉ"), "12 Lê Lợi");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu địa điểm" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Đã lưu địa điểm.")));
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "/v1/cohort-sessions/501/location");
    assert.equal(calls[0]!.method, "PUT");
    assert.deepEqual(calls[0]!.body, { name: "Phòng 301", address: "12 Lê Lợi", map_url: null });
    // KHÔNG bị xoá về rỗng sau khi lưu — KHÁC `SessionRecordingForm` (không có nơi nào khác trên
    // màn hiện lại giá trị này, xem docstring).
    assert.equal((screen.getByPlaceholderText("Tên nơi học (vd: Phòng 301, Toà A)") as HTMLInputElement).value, "Phòng 301");
    assert.equal((screen.getByPlaceholderText("Địa chỉ") as HTMLInputElement).value, "12 Lê Lợi");
  } finally {
    restore();
    cleanup();
  }
});

test("Xoá địa điểm (buổi ĐÃ có location) → PUT cả ba field null, xoá sạch ba ô nhập", async () => {
  const { calls, restore } = stubPut(200, {
    success: true,
    data: { id: "501", cohortId: "12", location: null, updatedAt: "…" },
  });
  try {
    // F-INT-REM2 — nút "Xoá địa điểm" CHỈ bật khi buổi hiện có location đã lưu (không phải nội dung
    // đang gõ dở), nên fixture phải mang location THẬT thay vì gõ tay vào ô rồi bấm xoá.
    await render(session({ location: { name: "Phòng 301", address: "12 Lê Lợi", map_url: null } }));
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Xoá địa điểm" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Đã xoá địa điểm — buổi trở lại thuần online.")));
    assert.deepEqual(calls[0]!.body, { name: null, address: null, map_url: null });
    assert.equal((screen.getByPlaceholderText("Tên nơi học (vd: Phòng 301, Toà A)") as HTMLInputElement).value, "");
    assert.equal((screen.getByPlaceholderText("Địa chỉ") as HTMLInputElement).value, "");
    // Xoá xong thì "Xoá địa điểm" biến mất — không còn gì để xoá lần nữa.
    assert.equal(screen.queryAllByRole("button", { name: "Xoá địa điểm" }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

// ── Remediation F-INT-REM2 (R-39 nay mang `location`) ────────────────────────

test("prefill: session.location có giá trị → ba ô nhập SẴN đúng giá trị lúc mount, không cần gõ", async () => {
  const { restore } = stubPut(200, { success: true, data: {} });
  try {
    await render(
      session({ location: { name: "Văn phòng HNCA Q1", address: "12 Nguyễn Huệ", map_url: "https://maps.example.test/a" } }),
    );
    assert.equal((screen.getByPlaceholderText("Tên nơi học (vd: Phòng 301, Toà A)") as HTMLInputElement).value, "Văn phòng HNCA Q1");
    assert.equal((screen.getByPlaceholderText("Địa chỉ") as HTMLInputElement).value, "12 Nguyễn Huệ");
    assert.equal(
      (screen.getByPlaceholderText("https://maps.google.com/... (tuỳ chọn)") as HTMLInputElement).value,
      "https://maps.example.test/a",
    );
  } finally {
    restore();
    cleanup();
  }
});

test("session.location === null: ba ô nhập RỖNG lúc mount (hành vi gốc, không đổi)", async () => {
  const { restore } = stubPut(200, { success: true, data: {} });
  try {
    await render(session({ location: null }));
    assert.equal((screen.getByPlaceholderText("Tên nơi học (vd: Phòng 301, Toà A)") as HTMLInputElement).value, "");
    assert.equal((screen.getByPlaceholderText("Địa chỉ") as HTMLInputElement).value, "");
  } finally {
    restore();
    cleanup();
  }
});

test("session.location === null: không có nút 'Xoá địa điểm', kể cả khi gõ tay vào ô (chưa LƯU thì chưa có gì để xoá)", async () => {
  const { calls, restore } = stubPut(200, { success: true, data: {} });
  try {
    await render(session({ location: null }));
    assert.equal(screen.queryAllByRole("button", { name: "Xoá địa điểm" }).length, 0);
    await act(async () => {
      await userEvent.type(screen.getByPlaceholderText("Tên nơi học (vd: Phòng 301, Toà A)"), "Phòng mới đang gõ");
    });
    // Suy `daCoDiaDiem` từ nội dung ô nhập thay vì từ location đã lưu sẽ làm dòng NÀY đỏ.
    assert.equal(screen.queryAllByRole("button", { name: "Xoá địa điểm" }).length, 0);
    assert.equal(calls.length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("session.location === null: LƯU thành công → 'Xoá địa điểm' hiện ngay (không cần tải lại)", async () => {
  const { restore } = stubPut(200, {
    success: true,
    data: { id: "501", cohortId: "12", location: { name: "Phòng 301", address: "12 Lê Lợi", map_url: null }, updatedAt: "…" },
  });
  try {
    await render(session({ location: null }));
    assert.equal(screen.queryAllByRole("button", { name: "Xoá địa điểm" }).length, 0);
    await act(async () => {
      await userEvent.type(screen.getByPlaceholderText("Tên nơi học (vd: Phòng 301, Toà A)"), "Phòng 301");
      await userEvent.type(screen.getByPlaceholderText("Địa chỉ"), "12 Lê Lợi");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu địa điểm" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Đã lưu địa điểm.")));
    assert.equal((screen.getByRole("button", { name: "Xoá địa điểm" }) as HTMLButtonElement).disabled, false);
  } finally {
    restore();
    cleanup();
  }
});

test("400 INVALID_LOCATION_MAP_URL → câu ĐÚNG LÝ DO, khác câu VALIDATION_FAILED", async () => {
  const { restore } = stubPut(400, loi("INVALID_LOCATION_MAP_URL"));
  try {
    await render(session());
    await act(async () => {
      await userEvent.type(screen.getByPlaceholderText("Tên nơi học (vd: Phòng 301, Toà A)"), "Phòng 301");
      await userEvent.type(screen.getByPlaceholderText("Địa chỉ"), "12 Lê Lợi");
      await userEvent.type(screen.getByPlaceholderText("https://maps.google.com/... (tuỳ chọn)"), "http://maps.example");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu địa điểm" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Link bản đồ phải bắt đầu bằng https://.")));
    // Đếm số lượng, KHÔNG đưa DOM node cho `assert.equal` (`.dely-dispatch/note-F-INT-REM2-memory.md`).
    assert.equal(screen.queryAllByText(/Cần điền cả tên và địa chỉ/).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("400 VALIDATION_FAILED → câu khác hẳn câu INVALID_LOCATION_MAP_URL", async () => {
  const { restore } = stubPut(400, loi("VALIDATION_FAILED"));
  try {
    await render(session());
    await act(async () => {
      await userEvent.type(screen.getByPlaceholderText("Tên nơi học (vd: Phòng 301, Toà A)"), "Phòng 301");
      await userEvent.type(screen.getByPlaceholderText("Địa chỉ"), "12 Lê Lợi");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu địa điểm" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Cần điền cả tên và địa chỉ — hoặc để trống cả ba ô để xoá địa điểm.")));
  } finally {
    restore();
    cleanup();
  }
});

test("403 → câu về QUYỀN sửa địa điểm", async () => {
  const { restore } = stubPut(403, loi("NOT_ASSIGNED"));
  try {
    await render(session());
    await act(async () => {
      await userEvent.type(screen.getByPlaceholderText("Tên nơi học (vd: Phòng 301, Toà A)"), "Phòng 301");
      await userEvent.type(screen.getByPlaceholderText("Địa chỉ"), "12 Lê Lợi");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu địa điểm" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Tài khoản này không có quyền sửa địa điểm buổi này.")));
  } finally {
    restore();
    cleanup();
  }
});

test("401 → điều hướng /dang-nhap, KHÔNG hiện câu lỗi trên form", async () => {
  const { restore } = stubPut(401, loi("UNAUTHORIZED"));
  try {
    const calls = await render(session());
    await act(async () => {
      await userEvent.type(screen.getByPlaceholderText("Tên nơi học (vd: Phòng 301, Toà A)"), "Phòng 301");
      await userEvent.type(screen.getByPlaceholderText("Địa chỉ"), "12 Lê Lợi");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu địa điểm" }));
    });
    await waitFor(() => assert.deepEqual(calls.replaced, ["/dang-nhap"]));
  } finally {
    restore();
    cleanup();
  }
});

test("chưa nhập tên/địa chỉ → nút Lưu tắt kèm câu nói ô nào còn thiếu, bấm hay Enter đều không gửi", async () => {
  const { calls, restore } = stubPut(200, { success: true, data: {} });
  try {
    await render(session());
    const nut = screen.getByRole("button", { name: "Lưu địa điểm" }) as HTMLButtonElement;
    tatCoLyDo(nut, "Nhập tên nơi học và địa chỉ để lưu.");
    const ten = screen.getByPlaceholderText("Tên nơi học (vd: Phòng 301, Toà A)");
    const diaChi = screen.getByPlaceholderText("Địa chỉ");
    await act(async () => {
      await userEvent.type(ten, "Phòng 301");
    });
    tatCoLyDo(nut, "Nhập địa chỉ để lưu.");
    await act(async () => {
      await userEvent.click(nut);
      await userEvent.type(ten, "{Enter}");
    });
    await act(async () => {
      await userEvent.clear(ten);
      await userEvent.type(diaChi, "12 Lê Lợi");
    });
    tatCoLyDo(nut, "Nhập tên nơi học để lưu.");
    await act(async () => {
      await userEvent.type(ten, "Phòng 301");
    });
    dangBat(nut);
    assert.equal(screen.queryAllByText(/để lưu\.$/).length, 0, "đủ hai ô thì không còn câu lý do");
    assert.equal(calls.length, 0);
  } finally {
    restore();
    cleanup();
  }
});
