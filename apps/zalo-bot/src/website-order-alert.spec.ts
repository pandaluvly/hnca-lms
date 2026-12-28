import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type pg from "pg";
import {
  buildWebsiteOrderAlertText,
  runWebsiteOrderAlertTick,
  WEBSITE_ORDER_REVIEW_REASON_LABELS,
} from "./website-order-alert.js";

/** Pool giả trả một đơn chờ báo và danh sách nhóm cho trước; ghi lại mọi câu SQL. */
function fakePool(groupChatIds: string[]) {
  const statements: string[] = [];
  let claimed = false;
  const client = {
    async query(sql: string) {
      statements.push(sql.trim().split(/\s+/).slice(0, 2).join(" "));
      if (sql.includes("FROM dang_ky.website_order_inbox") && sql.includes("FOR UPDATE SKIP LOCKED")) {
        if (claimed) return { rows: [] };
        claimed = true;
        return { rows: [{ id: "1", ma_don_hang: "WEB-1", ma_lop: "K01", ly_do_review: "cohort_full" }] };
      }
      if (sql.includes("FROM he_thong.zalo_staff_groups")) return { rows: groupChatIds.map((zalo_chat_id) => ({ zalo_chat_id })) };
      return { rows: [] };
    },
    release() {},
  };
  return { pool: { connect: async () => client } as unknown as pg.Pool, statements };
}

describe("website-order-alert", () => {
  it("có nhãn tiếng Việt cho đúng năm lý do của PR #114", () => {
    assert.deepEqual(Object.keys(WEBSITE_ORDER_REVIEW_REASON_LABELS).sort(), [
      "already_enrolled",
      "cohort_full",
      "cohort_not_enrollable",
      "cohort_not_found",
      "phone_taken",
    ]);
  });

  it("lý do lạ vẫn ra tin dùng được, không lộ mã nội bộ", () => {
    const text = buildWebsiteOrderAlertText({ maDonHang: "A1", maLop: null, lyDoReview: "unknown_code" }, "https://w.test");
    assert.match(text, /Mã lớp: \(không có\)/);
    assert.match(text, /Lý do: Cần nhân viên kiểm tra/);
    assert.equal(text.includes("unknown_code"), false);
  });

  it("không có nhóm nội bộ nào ⇒ không gửi, không đánh dấu, báo no_staff_group", async () => {
    const { pool, statements } = fakePool([]);
    let sends = 0;
    const result = await runWebsiteOrderAlertTick({
      pool,
      send: async () => {
        sends += 1;
        return { ok: true };
      },
      webBaseUrl: "https://w.test",
    });
    assert.deepEqual(result, { outcome: "no_staff_group", notified: 0, pending: 1 });
    assert.equal(sends, 0);
    assert.equal(statements.some((s) => s.startsWith("UPDATE")), false);
  });

  it("một nhóm nhận, một nhóm hỏng ⇒ vẫn đánh dấu đã báo", async () => {
    const { pool, statements } = fakePool(["g1", "g2"]);
    const result = await runWebsiteOrderAlertTick({
      pool,
      send: async (chatId) => ({ ok: chatId === "g2" }),
      webBaseUrl: "https://w.test",
    });
    assert.deepEqual(result, { outcome: "notified", notified: 1, pending: 0 });
    assert.equal(statements.filter((s) => s.startsWith("UPDATE")).length, 1);
  });
});
