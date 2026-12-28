/**
 * `/` chỉ chuyển thẳng vào lớp khi có ĐÚNG 1 ghi danh nhóm "vào được" (DC-lop-cua-toi-trang-thai-ghi-danh D5, dòng 7).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, waitFor } from "@testing-library/react";
import { renderWithRouter } from "../test/kit.js";
import RootRedirect from "./page.js";

function enrollment(id: number, status: string) {
  return {
    id: 100 + id,
    status,
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: status === "pending" || status === "deferred" ? null : "2026-09-01T00:00:00.000Z",
    cohort: {
      id,
      code: `K${id}`,
      title: `Lớp ${id}`,
      status: "in_progress",
      delivery_mode: "live",
      start_date: "2026-09-01",
      timezone: "Asia/Ho_Chi_Minh",
      course: { id: 1, slug: "s", title: "t" },
    },
    progress: { lessons_total: 3, lessons_completed: 0, assignments_total: 0, assignments_passed: 0 },
  };
}

function stub(enrollments: readonly unknown[]) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: enrollments });
    return json({ success: true, data: { id: 1, email: "a@b.c", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"] } });
  }) as typeof fetch;
  return () => void (globalThis.fetch = original);
}

async function dich(enrollments: readonly unknown[]): Promise<string[]> {
  const restore = stub(enrollments);
  try {
    const calls = renderWithRouter(<RootRedirect />);
    await waitFor(() => assert.equal(calls.replaced.length, 1));
    return calls.replaced;
  } finally {
    restore();
    cleanup();
  }
}

test("TTGD-7: đúng 1 ghi danh withdrawn ⇒ chuyển /lop-cua-toi, không vào lớp", async () => {
  assert.deepEqual(await dich([enrollment(12, "withdrawn")]), ["/lop-cua-toi"]);
});

test("TTGD-7: đúng 1 ghi danh pending/xyz ⇒ chuyển /lop-cua-toi", async () => {
  assert.deepEqual(await dich([enrollment(12, "pending")]), ["/lop-cua-toi"]);
  assert.deepEqual(await dich([enrollment(12, "xyz")]), ["/lop-cua-toi"]);
});

test("TTGD-7: đúng 1 ghi danh vào được (active/suspended/completed) ⇒ vào thẳng lớp", async () => {
  for (const status of ["active", "suspended", "completed"]) {
    assert.deepEqual(await dich([enrollment(12, status)]), ["/lop-cua-toi/12"]);
  }
});

test("TTGD-7: 1 vào được + 1 đã rời ⇒ vào thẳng lớp vào được; 2 vào được ⇒ /lop-cua-toi", async () => {
  assert.deepEqual(await dich([enrollment(12, "active"), enrollment(13, "withdrawn")]), ["/lop-cua-toi/12"]);
  assert.deepEqual(await dich([enrollment(12, "active"), enrollment(13, "active")]), ["/lop-cua-toi"]);
});
