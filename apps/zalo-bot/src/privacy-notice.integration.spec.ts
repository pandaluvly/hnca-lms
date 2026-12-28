import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import dotenv from "dotenv";
dotenv.config();
dotenv.config({ path: ".env.b2test" });
dotenv.config({ path: "../../.env.b2test" });
import pg from "pg";
import {
  claimPrivacyNotice,
  confirmPrivacyNotice,
  releasePrivacyNotice,
} from "./privacy-notice.js";

const { Pool } = pg;

/**
 * Nợ N9 — chốt "đã gửi thông báo" chạy trên **Postgres thật**, không phải pool giả.
 *
 * Vì sao PHẢI có file này: unit test giả lập ngữ nghĩa `ON CONFLICT DO NOTHING` bằng
 * một `Set` trong bộ nhớ ⇒ đổi câu SQL thành `DO UPDATE` (mất tính "chỉ một lần")
 * mà unit test VẪN XANH (mutation test 2026-09-05 đo được đúng ca này). Chỉ Postgres
 * thật mới chứng minh được câu SQL đó có nguyên tử thật hay không.
 */
describe("apps/zalo-bot: chốt thông báo N9 (Postgres thật)", () => {
  let pool: pg.Pool;
  const runId = randomUUID().slice(0, 8);
  const chatId = (hau: string) => `test_${runId}_${hau}`;

  before(async () => {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) {
      throw new Error("DATABASE_URL is missing. Please provide .env.b2test");
    }
    pool = new Pool({ connectionString: dbUrl });

    const res = await pool.query("SELECT current_database() as db");
    const currentDb = res.rows[0].db;
    if (currentDb !== "hnca_b2_test" && !currentDb.endsWith("_test")) {
      throw new Error(`REFUSING to run integration tests on non-test DB: "${currentDb}"`);
    }
  });

  after(async () => {
    if (pool) {
      await pool.query("DELETE FROM he_thong.zalo_privacy_notices WHERE chat_id LIKE $1", [
        `test_${runId}_%`,
      ]);
      await pool.end();
    }
  });

  it("giành chỗ lần đầu ⇒ có token; lần hai ⇒ null (ON CONFLICT thật của Postgres)", async () => {
    const c = chatId("mot-lan");
    assert.ok(await claimPrivacyNotice(pool, c));
    assert.equal(await claimPrivacyNotice(pool, c), null);
    assert.equal(await claimPrivacyNotice(pool, c), null);
  });

  it("đã XÁC NHẬN gửi ⇒ không ai giành lại được, kể cả sau khi quá hạn", async () => {
    const c = chatId("da-xac-nhan");
    const token = await claimPrivacyNotice(pool, c);
    assert.ok(token);
    await confirmPrivacyNotice(pool, c, token);
    // staleMs = 0 ⇒ mọi chốt CHƯA xác nhận đều quá hạn. Chốt đã xác nhận thì vẫn phải đóng.
    assert.equal(await claimPrivacyNotice(pool, c, 0), null);
  });

  it("chốt TREO (tiến trình chết sau khi giành) ⇒ giành lại được sau khi quá hạn", async () => {
    // Ca review độc lập vòng 3 bắt: không có nước này thì SIGKILL đúng giữa "đã giành chỗ"
    // và "đã gửi" là học viên mất thông báo cho tới khi có tin mới sau khi hết hạn.
    const c = chatId("chot-treo");
    assert.ok(await claimPrivacyNotice(pool, c));
    assert.equal(await claimPrivacyNotice(pool, c), null, "chưa quá hạn thì không được giành");
    assert.ok(await claimPrivacyNotice(pool, c, 0), "quá hạn thì phải giành lại được");
  });

  it("TOKEN CŨ không xoá/đóng được chốt tiến trình khác vừa giành (vòng 4)", async () => {
    const c = chatId("token-cu");
    const cu = await claimPrivacyNotice(pool, c);
    assert.ok(cu);
    const moi = await claimPrivacyNotice(pool, c, 0); // tiến trình khác giành lại chốt treo
    assert.ok(moi);

    // Tiến trình cũ tỉnh dậy và dọn dẹp — KHÔNG được đụng vào chốt của tiến trình mới.
    await releasePrivacyNotice(pool, c, cu);
    assert.equal(await claimPrivacyNotice(pool, c), null, "chốt mới phải còn nguyên");

    await confirmPrivacyNotice(pool, c, cu);
    const con_treo = await pool.query(
      "SELECT sent_at FROM he_thong.zalo_privacy_notices WHERE chat_id = $1",
      [c],
    );
    assert.equal(con_treo.rows[0].sent_at, null, "token cũ không được đóng chốt của người khác");

    // Token đúng thì đóng được.
    await confirmPrivacyNotice(pool, c, moi);
    const da_dong = await pool.query(
      "SELECT sent_at FROM he_thong.zalo_privacy_notices WHERE chat_id = $1",
      [c],
    );
    assert.notEqual(da_dong.rows[0].sent_at, null);
  });

  it("trả chỗ KHÔNG xoá được chốt đã xác nhận (không mở lại cửa đã đóng)", async () => {
    const c = chatId("tra-cho-da-xac-nhan");
    const token = await claimPrivacyNotice(pool, c);
    assert.ok(token);
    await confirmPrivacyNotice(pool, c, token);
    await releasePrivacyNotice(pool, c, token);
    assert.equal(await claimPrivacyNotice(pool, c, 0), null);
  });

  it("hai lời gọi ĐỒNG THỜI ⇒ đúng MỘT lời gọi giành được", async () => {
    const c = chatId("dong-thoi");
    const ket_qua = await Promise.all([claimPrivacyNotice(pool, c), claimPrivacyNotice(pool, c)]);
    assert.equal(ket_qua.filter(Boolean).length, 1, "chỉ được đúng 1 lần giành thành công");
  });

  it("trả chỗ ⇒ giành lại được (đường retry khi Zalo chết lúc gửi)", async () => {
    const c = chatId("tra-cho");
    const token = await claimPrivacyNotice(pool, c);
    assert.ok(token);
    await releasePrivacyNotice(pool, c, token);
    assert.ok(await claimPrivacyNotice(pool, c));
  });

  it("trả chỗ cho chat chưa từng có ⇒ không ném lỗi", async () => {
    await releasePrivacyNotice(pool, chatId("khong-ton-tai"), "00000000-0000-0000-0000-000000000000");
  });
});

/**
 * QUYỀN THẬT — chạy đúng bộ GRANT của `db/migrations/014_zalo_inbox_least_privilege.sql`,
 * không phải bằng superuser.
 *
 * Vì sao có khối này: review độc lập vòng 5 bắt được rằng bản trước cấp thiếu
 * `SELECT (chat_id, message_id)` ⇒ `INSERT ... ON CONFLICT (chat_id, message_id)` bị Postgres
 * từ chối ⇒ bot trả 500 cho MỌI tin. Toàn bộ test cũ bỏ lọt vì nối bằng `postgres`.
 * Ở đây đọc thẳng file migration và chạy nó, nên file đổi mà quyền thiếu là test đỏ.
 */
describe("apps/zalo-bot: bot chạy được với ĐÚNG quyền của migration 014", () => {
  let pool: pg.Pool;
  let roleDoTestTao = false;
  const runId = randomUUID().slice(0, 8);

  before(async () => {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) throw new Error("DATABASE_URL is missing. Please provide .env.b2test");
    pool = new Pool({ connectionString: dbUrl });

    const res = await pool.query("SELECT current_database() as db");
    const currentDb = res.rows[0].db;
    if (currentDb !== "hnca_b2_test" && !currentDb.endsWith("_test")) {
      throw new Error(`REFUSING to run integration tests on non-test DB: "${currentDb}"`);
    }

    // Role NOLOGIN là đủ: test dùng `SET LOCAL ROLE`, không mở kết nối riêng ⇒ không cần mật khẩu.
    // Role là đối tượng CẤP CLUSTER, không thuộc riêng DB test ⇒ nếu test tự tạo thì test phải
    // tự dọn (review vòng 6 bắt). Role có sẵn từ trước thì để nguyên, không đụng vào.
    const co_san = await pool.query("SELECT 1 FROM pg_roles WHERE rolname='hnca_zalobot_user'");
    roleDoTestTao = (co_san.rowCount ?? 0) === 0;
    if (roleDoTestTao) {
      await pool.query("CREATE ROLE hnca_zalobot_user NOLOGIN");
    }

    const sql = await readFile(
      new URL("../../../db/migrations/014_zalo_inbox_least_privilege.sql", import.meta.url),
      "utf8",
    );
    await pool.query(sql);
  });

  after(async () => {
    if (pool) {
      await pool.query("DELETE FROM he_thong.zalo_inbox_events WHERE message_id LIKE $1", [
        `grant_${runId}_%`,
      ]);
      await pool.query("DELETE FROM he_thong.zalo_privacy_notices WHERE chat_id LIKE $1", [
        `grant_${runId}_%`,
      ]);
      if (roleDoTestTao) {
        await pool.query("REVOKE ALL ON he_thong.zalo_inbox_events FROM hnca_zalobot_user");
        await pool.query("REVOKE ALL ON he_thong.zalo_privacy_notices FROM hnca_zalobot_user");
        await pool.query("REVOKE USAGE ON SCHEMA he_thong FROM hnca_zalobot_user");
        await pool.query("DROP ROLE hnca_zalobot_user");
      }
      await pool.end();
    }
  });

  it("ghi tin đến + giành/đóng chốt chạy được dưới role hnca_zalobot_user", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE hnca_zalobot_user");

      // Đúng câu SQL của db.ts (có ON CONFLICT + RETURNING) — chỗ vòng 5 bắt được lỗi quyền.
      const ins = await client.query(
        `INSERT INTO he_thong.zalo_inbox_events
           (chat_id, message_id, chat_type, is_bot, raw_payload)
         VALUES ($1, $2, 'PRIVATE', false, '{}'::jsonb)
         ON CONFLICT (chat_id, message_id) DO NOTHING
         RETURNING id`,
        [`grant_${runId}_chat`, `grant_${runId}_msg`],
      );
      assert.equal(ins.rowCount, 1);

      const claim = await client.query(
        `INSERT INTO he_thong.zalo_privacy_notices (chat_id) VALUES ($1)
         ON CONFLICT (chat_id) DO UPDATE SET claimed_at = now(), claim_token = gen_random_uuid()
           WHERE he_thong.zalo_privacy_notices.sent_at IS NULL
             AND he_thong.zalo_privacy_notices.claimed_at < now() - make_interval(secs => 600)
         RETURNING claim_token`,
        [`grant_${runId}_chat`],
      );
      assert.equal(claim.rowCount, 1);

      await client.query(
        "UPDATE he_thong.zalo_privacy_notices SET sent_at = now() WHERE chat_id = $1 AND claim_token = $2",
        [`grant_${runId}_chat`, claim.rows[0].claim_token],
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });

  it("role đó KHÔNG đọc được nội dung tin nhắn học viên", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE hnca_zalobot_user");
      await assert.rejects(
        () => client.query("SELECT text, from_display_name FROM he_thong.zalo_inbox_events LIMIT 1"),
        /permission denied/i,
        "bot chỉ được ghi, không được đọc lại nội dung PII",
      );
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });
});
