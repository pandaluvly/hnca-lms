/**
 * `CohortHoiBeThongToggle` — công tắc cờ hỏi Bé Thông của lớp
 * (`.ai/DC-co-hoi-be-thong-va-han-nop-bai.md` QĐ7).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import { CohortHoiBeThongToggle } from "./CohortHoiBeThongToggle.js";

function stubFetch(status: number, body: unknown) {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; method: string | undefined; body: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method, body: init?.body !== undefined ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("hiện công tắc đúng trạng thái kèm chú thích nhắc lịch vẫn chạy", async () => {
  try {
    await act(async () => {
      renderWithRouter(<CohortHoiBeThongToggle cohortId="12" value={false} reload={() => {}} />);
    });
    const sw = screen.getByRole("switch", { name: "Cho phép học viên hỏi Bé Thông" });
    assert.equal(sw.getAttribute("aria-checked"), "false");
    assert.match(sw.className, /\bmin-h-11\b/, "vùng bấm của công tắc cao ≥ 44px (đường trượt chỉ 24px)");
    assert.ok(screen.getByText("Tắt thì học viên vẫn liên kết Zalo và vẫn nhận nhắc lịch."));
  } finally {
    cleanup();
  }
});

test("bấm khi đang bật ⇒ PATCH { cho_phep_hoi_be_thong: false } rồi reload()", async () => {
  const { calls, restore } = stubFetch(200, { success: true, data: { cho_phep_hoi_be_thong: false } });
  let reloaded = 0;
  try {
    await act(async () => {
      renderWithRouter(<CohortHoiBeThongToggle cohortId="12" value={true} reload={() => { reloaded += 1; }} />);
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("switch"));
    });
    await waitFor(() => assert.equal(reloaded, 1));
    assert.equal(calls.length, 1);
    assert.ok(calls[0]!.url.endsWith("/v1/cohorts/12/hoi-be-thong"));
    assert.equal(calls[0]!.method, "PATCH");
    assert.deepEqual(calls[0]!.body, { cho_phep_hoi_be_thong: false });
    assert.ok(screen.getByText("Đã tắt hỏi Bé Thông cho lớp này."));
  } finally {
    restore();
    cleanup();
  }
});

test("lỗi 403 ⇒ câu tiếng Việt về quyền, không reload", async () => {
  const { restore } = stubFetch(403, { success: false, error: { code: "FORBIDDEN", message: "…", details: null, correlation_id: "c" } });
  let reloaded = 0;
  try {
    await act(async () => {
      renderWithRouter(<CohortHoiBeThongToggle cohortId="12" value={true} reload={() => { reloaded += 1; }} />);
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("switch"));
    });
    await waitFor(() => assert.ok(screen.getByText("Tài khoản này không có quyền đổi cài đặt của lớp.")));
    assert.equal(reloaded, 0);
  } finally {
    restore();
    cleanup();
  }
});
