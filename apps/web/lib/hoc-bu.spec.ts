import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "./api.js";
import { hocBuChuaKetThuc, loadHocBuCuaLop, type HocBuEntry } from "./hoc-bu.js";

const NOW = new Date("2026-10-13T10:00:00.000Z");

function entry(cohortId: number, id: string, sessionDate: string, endTime: string): HocBuEntry {
  return {
    cohortId,
    hocBu: {
      id,
      buoi_goc: { so_thu_tu: 1, ten_buoi: "Buổi 1" },
      buoi_bu: { id: Number(id), session_date: sessionDate, duration_minutes: 120, end_time: endTime, timezone: "Asia/Ho_Chi_Minh" },
    },
  };
}

test("giữ buổi bù chưa kết thúc, sắp theo giờ bắt đầu buổi bù, xuyên các lớp gốc", () => {
  const xa = entry(1, "11", "2026-10-20T12:00:00.000Z", "2026-10-20T14:00:00.000Z");
  const gan = entry(2, "12", "2026-10-14T12:00:00.000Z", "2026-10-14T14:00:00.000Z");
  assert.deepEqual(hocBuChuaKetThuc([xa, gan], NOW).map((e) => e.hocBu.id), ["12", "11"]);
});

test("buổi bù đã kết thúc bị loại; đang diễn ra (chưa tới giờ kết thúc) vẫn giữ; đúng giờ kết thúc thì loại", () => {
  const daQua = entry(1, "21", "2026-10-13T06:00:00.000Z", "2026-10-13T08:00:00.000Z");
  const dangDienRa = entry(1, "22", "2026-10-13T09:00:00.000Z", "2026-10-13T11:00:00.000Z");
  const dungGioKetThuc = entry(1, "23", "2026-10-13T08:00:00.000Z", "2026-10-13T10:00:00.000Z");
  assert.deepEqual(hocBuChuaKetThuc([daQua, dangDienRa, dungGioKetThuc], NOW).map((e) => e.hocBu.id), ["22"]);
});

test("danh sách rỗng ⇒ rỗng, không đổi mảng đầu vào", () => {
  assert.deepEqual(hocBuChuaKetThuc([], NOW), []);
  const dau = [entry(1, "31", "2026-10-20T12:00:00.000Z", "2026-10-20T14:00:00.000Z"), entry(1, "32", "2026-10-14T12:00:00.000Z", "2026-10-14T14:00:00.000Z")];
  hocBuChuaKetThuc(dau, NOW);
  assert.deepEqual(dau.map((e) => e.hocBu.id), ["31", "32"]);
});

function stubHocBu(status: number, data: unknown = []) {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify(status === 200 ? { success: true, data } : { success: false, error: { code: "X", message: "lỗi", details: null, correlation_id: "c" } }),
      { status, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;
  return () => void (globalThis.fetch = original);
}

test("loadHocBuCuaLop: gắn lớp gốc vào từng mục; lỗi 500 ⇒ []; 401 ném lên để về /dang-nhap", async () => {
  const item = { id: "7", buoi_goc: { so_thu_tu: 1, ten_buoi: "Buổi 1" }, buoi_bu: { id: 9, session_date: "2026-10-20T12:00:00.000Z", duration_minutes: 120, end_time: "2026-10-20T14:00:00.000Z", timezone: "Asia/Ho_Chi_Minh" } };
  let restore = stubHocBu(200, [item]);
  try {
    assert.deepEqual(await loadHocBuCuaLop(12), [{ cohortId: 12, hocBu: item }]);
  } finally {
    restore();
  }
  restore = stubHocBu(500);
  try {
    assert.deepEqual(await loadHocBuCuaLop(12), []);
  } finally {
    restore();
  }
  restore = stubHocBu(401);
  try {
    await assert.rejects(loadHocBuCuaLop(12), (error: unknown) => error instanceof ApiError && error.kind === "unauthorized");
  } finally {
    restore();
  }
});
