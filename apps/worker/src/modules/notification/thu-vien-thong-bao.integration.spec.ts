// Test tích hợp THẬT — cần Postgres sống (DB test, xem DATABASE_URL). Năm sự kiện thông báo của mục Tài liệu
// (`.ai/DC-thu-vien-pr3-tuong-tac.md` N1–N5): đúng người nhận lấy từ payload, chữ đúng, chỉ kênh web (không email kể cả khi
// `email_enabled`), gộp bình luận trong 60 phút khi chưa đọc, hai fan-out song song không tạo hai dòng.
//
// Phần đọc/ghi đơn dùng một transaction ROLLBACK; riêng ca song song cần hai kết nối commit thật nên tự dọn dữ liệu.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import type { Pool as PgPool, PoolClient } from "pg";
import { Pool } from "pg";
import type { Logger } from "pino";
import { runNotificationFanoutHandler } from "./notification-fanout.handler.js";
import type { OutboxClaimedItem } from "../outbox/outbox.types.js";

const databaseUrl = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*(?:\?.*)?$/i.test(databaseUrl)) {
  throw new Error("thu-vien-thong-bao integration requires a test DATABASE_URL.");
}
const pool: PgPool = new Pool({ connectionString: databaseUrl });
after(async () => {
  await pool.end();
});

const OLD_CUTOFF = { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: new Date("2000-01-01T00:00:00Z") };
const logger = { info: () => undefined, warn: () => undefined } as unknown as Logger;

function makeItem(eventType: string, payload: Record<string, unknown>, over: Partial<OutboxClaimedItem> = {}): OutboxClaimedItem {
  return {
    id: 1,
    attempts: 0,
    correlation_id: null,
    event_id: randomUUID(),
    event_type: eventType,
    aggregate_type: "thu_vien_bai",
    aggregate_id: "0",
    payload_json: payload,
    schema_version: 1,
    occurred_at: new Date(),
    max_attempts: 5,
    ...over,
  };
}

async function user(client: PoolClient, label: string, danhXung: "anh" | "chi" | null = null): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, $2, $3) RETURNING id`,
    [`tvtb-${label}-${randomUUID().slice(0, 8)}@example.invalid`, `TVTB ${label}`, danhXung],
  );
  return rows[0]!.id;
}

async function batEmail(client: PoolClient, userId: string): Promise<void> {
  for (const type of ["thu_vien_bai_duyet", "thu_vien_bai_can_sua", "thu_vien_bai_go", "thu_vien_bai_moi", "thu_vien_binh_luan"]) {
    await client.query(
      `INSERT INTO he_thong.notification_preferences (user_id, notification_type, web_enabled, email_enabled) VALUES ($1, $2, true, true)`,
      [userId, type],
    );
  }
}

async function withRollback(body: (client: PoolClient) => Promise<void>): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await body(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

type NotificationRow = { id: number; type: string; title: string; body: string; data_json: Record<string, unknown>; read_at: Date | null };

async function notificationsOf(client: Pick<PoolClient, "query">, userId: string): Promise<NotificationRow[]> {
  const { rows } = await client.query<NotificationRow>(
    `SELECT id, type, title, body, data_json, read_at FROM he_thong.notifications WHERE user_id = $1 ORDER BY id`,
    [userId],
  );
  return rows;
}

async function channelsOf(client: Pick<PoolClient, "query">, userId: string): Promise<string[]> {
  const { rows } = await client.query<{ channel: string }>(
    `SELECT d.channel FROM he_thong.notification_deliveries d JOIN he_thong.notifications n ON n.id = d.notification_id WHERE n.user_id = $1 ORDER BY d.channel`,
    [userId],
  );
  return rows.map((r) => r.channel);
}

const BAI = { bai_id: "77", slug: "bai-viet-mau", tieu_de: "Bài viết mẫu" };

test("thu_vien.bai.duyet: bài mới và bản sửa ⇒ đúng một thông báo cho tác giả, chữ đúng, đích là slug; người khác không nhận", async () => {
  await withRollback(async (client) => {
    const tacGia = await user(client, "tg-duyet");
    const khac = await user(client, "khac-duyet");
    await runNotificationFanoutHandler(client, makeItem("thu_vien.bai.duyet", { ...BAI, la_ban_sua: false, nguoi_nhan_ids: [tacGia] }), OLD_CUTOFF, logger);
    await runNotificationFanoutHandler(client, makeItem("thu_vien.bai.duyet", { ...BAI, la_ban_sua: true, nguoi_nhan_ids: [tacGia] }), OLD_CUTOFF, logger);

    const ds = await notificationsOf(client, tacGia);
    assert.deepEqual(ds.map((n) => [n.type, n.body]), [
      ["thu_vien_bai_duyet", "Bài “Bài viết mẫu” đã được đăng."],
      ["thu_vien_bai_duyet", "Bản sửa của bài “Bài viết mẫu” đã được duyệt."],
    ]);
    assert.deepEqual(ds[0]!.data_json, { bai_id: "77", slug: "bai-viet-mau" });
    assert.deepEqual(await notificationsOf(client, khac), []);
  });
});

test("thu_vien.bai.tu_choi: nhãn 'Bài cần sửa' kèm lý do, không bao giờ 'bị từ chối'; gỡ kèm lý do", async () => {
  await withRollback(async (client) => {
    const tacGia = await user(client, "tg-can-sua");
    await runNotificationFanoutHandler(client, makeItem("thu_vien.bai.tu_choi", { ...BAI, ly_do: "Cần thêm ví dụ", nguoi_nhan_ids: [tacGia] }), OLD_CUTOFF, logger);
    await runNotificationFanoutHandler(client, makeItem("thu_vien.bai.go", { ...BAI, ly_do: "Trùng bài khác", nguoi_nhan_ids: [tacGia] }), OLD_CUTOFF, logger);

    const ds = await notificationsOf(client, tacGia);
    assert.deepEqual(ds.map((n) => [n.type, n.title, n.body]), [
      ["thu_vien_bai_can_sua", "Bài cần sửa", "Bài “Bài viết mẫu” cần sửa: Cần thêm ví dụ"],
      ["thu_vien_bai_go", "Bài đã bị gỡ", "Bài “Bài viết mẫu” đã bị gỡ: Trùng bài khác"],
    ]);
    for (const n of ds) assert.ok(!/từ chối/i.test(`${n.title} ${n.body}`));
  });
});

test("thu_vien.bai.moi: mỗi người theo dõi nhận một thông báo, người không có trong nguoi_nhan_ids không nhận", async () => {
  await withRollback(async (client) => {
    const theo1 = await user(client, "theo-1");
    const theo2 = await user(client, "theo-2");
    const khac = await user(client, "khong-theo");
    await runNotificationFanoutHandler(client, makeItem("thu_vien.bai.moi", { ...BAI, ten_tac_gia: "Nguyễn Văn A", nguoi_nhan_ids: [theo1, theo2] }), OLD_CUTOFF, logger);
    for (const id of [theo1, theo2]) {
      const ds = await notificationsOf(client, id);
      assert.deepEqual(ds.map((n) => [n.type, n.body]), [["thu_vien_bai_moi", "Nguyễn Văn A vừa đăng “Bài viết mẫu”."]]);
    }
    assert.deepEqual(await notificationsOf(client, khac), []);
  });
});

test("thu_vien.binh_luan.moi: người viết bình luận gốc nhận câu 'trả lời bình luận của anh/chị' theo danh xưng, tác giả bài nhận câu 'bình luận ở bài'", async () => {
  await withRollback(async (client) => {
    const chuGoc = await user(client, "chu-goc", "chi");
    const tacGia = await user(client, "tac-gia-bl");
    await runNotificationFanoutHandler(
      client,
      makeItem("thu_vien.binh_luan.moi", { ...BAI, binh_luan_id: "5", ten_nguoi_viet: "Trần B", chu_binh_luan_goc_id: chuGoc, nguoi_nhan_ids: [chuGoc, tacGia] }),
      OLD_CUTOFF,
      logger,
    );
    assert.equal((await notificationsOf(client, chuGoc))[0]!.body, "Trần B trả lời bình luận của chị ở bài “Bài viết mẫu”.");
    assert.equal((await notificationsOf(client, tacGia))[0]!.body, "Trần B bình luận ở bài “Bài viết mẫu”.");
  });
});

test("danh xưng chỉ áp vào phần câu mẫu: tiêu đề bài có chữ 'anh/chị' giữ nguyên", async () => {
  await withRollback(async (client) => {
    const chuGoc = await user(client, "chu-goc-xung", "anh");
    await runNotificationFanoutHandler(
      client,
      makeItem("thu_vien.binh_luan.moi", { ...BAI, tieu_de: "Gửi anh/chị mẫu prompt", binh_luan_id: "5", ten_nguoi_viet: "Trần B", chu_binh_luan_goc_id: chuGoc, nguoi_nhan_ids: [chuGoc] }),
      OLD_CUTOFF,
      logger,
    );
    assert.equal((await notificationsOf(client, chuGoc))[0]!.body, "Trần B trả lời bình luận của anh ở bài “Gửi anh/chị mẫu prompt”.");
  });
});

test("N4: năm kiểu không bao giờ tạo delivery email dù email_enabled = true; chỉ có delivery web", async () => {
  await withRollback(async (client) => {
    const nguoi = await user(client, "bat-email");
    await batEmail(client, nguoi);
    const payloads: Array<[string, Record<string, unknown>]> = [
      ["thu_vien.bai.duyet", { ...BAI, la_ban_sua: false, nguoi_nhan_ids: [nguoi] }],
      ["thu_vien.bai.tu_choi", { ...BAI, ly_do: "x", nguoi_nhan_ids: [nguoi] }],
      ["thu_vien.bai.go", { ...BAI, ly_do: "x", nguoi_nhan_ids: [nguoi] }],
      ["thu_vien.bai.moi", { ...BAI, ten_tac_gia: "A", nguoi_nhan_ids: [nguoi] }],
      ["thu_vien.binh_luan.moi", { ...BAI, binh_luan_id: "1", ten_nguoi_viet: "B", chu_binh_luan_goc_id: null, nguoi_nhan_ids: [nguoi] }],
    ];
    for (const [type, payload] of payloads) await runNotificationFanoutHandler(client, makeItem(type, payload), OLD_CUTOFF, logger);
    assert.equal((await notificationsOf(client, nguoi)).length, 5);
    assert.deepEqual(await channelsOf(client, nguoi), ["web", "web", "web", "web", "web"]);
  });
});

test("người nhận tắt web ⇒ sổ cái vẫn có thông báo nhưng không có delivery nào (không rò sang email)", async () => {
  await withRollback(async (client) => {
    const nguoi = await user(client, "tat-web");
    await client.query(
      `INSERT INTO he_thong.notification_preferences (user_id, notification_type, web_enabled, email_enabled) VALUES ($1, 'thu_vien_bai_duyet', false, true)`,
      [nguoi],
    );
    await runNotificationFanoutHandler(client, makeItem("thu_vien.bai.duyet", { ...BAI, la_ban_sua: false, nguoi_nhan_ids: [nguoi] }), OLD_CUTOFF, logger);
    assert.equal((await notificationsOf(client, nguoi)).length, 1);
    assert.deepEqual(await channelsOf(client, nguoi), []);
  });
});

test("payload thiếu hoặc sai nguoi_nhan_ids ⇒ không tạo gì, không ném lỗi", async () => {
  await withRollback(async (client) => {
    const nguoi = await user(client, "payload-hong");
    for (const payload of [{ ...BAI, la_ban_sua: false }, { ...BAI, la_ban_sua: false, nguoi_nhan_ids: "1" }, { ...BAI, la_ban_sua: false, nguoi_nhan_ids: ["abc", "-3", "0"] }]) {
      await runNotificationFanoutHandler(client, makeItem("thu_vien.bai.duyet", payload), OLD_CUTOFF, logger);
    }
    assert.deepEqual(await notificationsOf(client, nguoi), []);
  });
});

function binhLuan(nguoiNhan: string, over: Record<string, unknown> = {}): OutboxClaimedItem {
  return makeItem("thu_vien.binh_luan.moi", { ...BAI, binh_luan_id: String(Math.floor(Math.random() * 1e9)), ten_nguoi_viet: "Trần B", chu_binh_luan_goc_id: null, nguoi_nhan_ids: [nguoiNhan], ...over });
}

test("N3: ba bình luận trong 60 phút khi chưa đọc ⇒ MỘT dòng '3 bình luận mới', đưa lên đầu; chỉ một delivery web", async () => {
  await withRollback(async (client) => {
    const tacGia = await user(client, "gop-3");
    await runNotificationFanoutHandler(client, binhLuan(tacGia), OLD_CUTOFF, logger);
    const dauTien = (await notificationsOf(client, tacGia))[0]!;
    assert.equal(dauTien.body, "Trần B bình luận ở bài “Bài viết mẫu”.");
    assert.equal(dauTien.data_json.so_binh_luan, 1);
    // Đẩy created_at về quá khứ để chứng minh việc gộp đưa dòng lên đầu (created_at = now()).
    await client.query(`UPDATE he_thong.notifications SET created_at = now() - interval '30 minutes' WHERE id = $1`, [dauTien.id]);

    await runNotificationFanoutHandler(client, binhLuan(tacGia), OLD_CUTOFF, logger);
    await runNotificationFanoutHandler(client, binhLuan(tacGia), OLD_CUTOFF, logger);

    const ds = await notificationsOf(client, tacGia);
    assert.equal(ds.length, 1);
    assert.equal(ds[0]!.id, dauTien.id);
    assert.equal(ds[0]!.body, "3 bình luận mới ở bài “Bài viết mẫu”.");
    assert.equal(ds[0]!.data_json.so_binh_luan, 3);
    assert.deepEqual(await channelsOf(client, tacGia), ["web"]);
    const { rows } = await client.query<{ gan_day: boolean }>(`SELECT created_at > now() - interval '1 minute' AS gan_day FROM he_thong.notifications WHERE id = $1`, [dauTien.id]);
    assert.equal(rows[0]!.gan_day, true);
  });
});

test("N3: đã đọc rồi bình luận tiếp ⇒ dòng mới; thông báo của bài khác không bị gộp; người nhận khác nhau không gộp chung", async () => {
  await withRollback(async (client) => {
    const tacGia = await user(client, "gop-da-doc");
    const khac = await user(client, "gop-nguoi-khac");
    await runNotificationFanoutHandler(client, binhLuan(tacGia), OLD_CUTOFF, logger);
    await client.query(`UPDATE he_thong.notifications SET read_at = now() WHERE user_id = $1`, [tacGia]);
    await runNotificationFanoutHandler(client, binhLuan(tacGia), OLD_CUTOFF, logger);
    const ds = await notificationsOf(client, tacGia);
    assert.equal(ds.length, 2);
    assert.deepEqual(ds.map((n) => n.read_at !== null), [true, false]);
    assert.equal(ds[1]!.body, "Trần B bình luận ở bài “Bài viết mẫu”.");

    await runNotificationFanoutHandler(client, binhLuan(tacGia, { bai_id: "88", slug: "bai-khac", tieu_de: "Bài khác" }), OLD_CUTOFF, logger);
    assert.equal((await notificationsOf(client, tacGia)).length, 3);

    await runNotificationFanoutHandler(client, binhLuan(khac), OLD_CUTOFF, logger);
    assert.equal((await notificationsOf(client, khac)).length, 1);
  });
});

test("N3: quá 60 phút kể từ bình luận đầu ⇒ dòng mới; cửa sổ tính từ bình luận đầu, không trượt theo lần gộp", async () => {
  await withRollback(async (client) => {
    const tacGia = await user(client, "gop-60-phut");
    await runNotificationFanoutHandler(client, binhLuan(tacGia), OLD_CUTOFF, logger);
    // Bình luận đầu cách đây 59 phút ⇒ vẫn gộp, và lần gộp KHÔNG làm cửa sổ trượt.
    await client.query(
      `UPDATE he_thong.notifications SET data_json = jsonb_set(data_json, '{bat_dau_luc}', to_jsonb(to_char((now() - interval '59 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))) WHERE user_id = $1`,
      [tacGia],
    );
    await runNotificationFanoutHandler(client, binhLuan(tacGia), OLD_CUTOFF, logger);
    assert.equal((await notificationsOf(client, tacGia)).length, 1);
    // Lùi mốc đầu tới 61 phút trước ⇒ bình luận kế tiếp thành dòng mới.
    await client.query(
      `UPDATE he_thong.notifications SET data_json = jsonb_set(data_json, '{bat_dau_luc}', to_jsonb(to_char((now() - interval '61 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))) WHERE user_id = $1`,
      [tacGia],
    );
    await runNotificationFanoutHandler(client, binhLuan(tacGia), OLD_CUTOFF, logger);
    const ds = await notificationsOf(client, tacGia);
    assert.equal(ds.length, 2);
    assert.equal(ds[1]!.data_json.so_binh_luan, 1);
  });
});

test("N3: bình luận gộp không tạo delivery thứ hai; thông báo web đã tắt thì gộp vẫn đúng và không có delivery", async () => {
  await withRollback(async (client) => {
    const tacGia = await user(client, "gop-tat-web");
    await client.query(`INSERT INTO he_thong.notification_preferences (user_id, notification_type, web_enabled, email_enabled) VALUES ($1, 'thu_vien_binh_luan', false, true)`, [tacGia]);
    await runNotificationFanoutHandler(client, binhLuan(tacGia), OLD_CUTOFF, logger);
    await runNotificationFanoutHandler(client, binhLuan(tacGia), OLD_CUTOFF, logger);
    const ds = await notificationsOf(client, tacGia);
    assert.equal(ds.length, 1);
    assert.equal(ds[0]!.body, "2 bình luận mới ở bài “Bài viết mẫu”.");
    assert.deepEqual(await channelsOf(client, tacGia), []);
  });
});

test("N3: hai fan-out song song (hai kết nối, hai transaction) cho cùng người nhận và bài ⇒ đúng một dòng, đếm 2", async () => {
  const setup = await pool.connect();
  let tacGia = "";
  try {
    tacGia = await user(setup, "gop-song-song");
    // Sau khi kiểm "chưa có thông báo", giữ transaction mở thêm một nhịp: không có khoá thì cả hai cùng thấy "chưa có" rồi cùng tạo.
    const chay = async (): Promise<void> => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await runNotificationFanoutHandler(client, binhLuan(tacGia), OLD_CUTOFF, logger);
        await new Promise((resolve) => setTimeout(resolve, 250));
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    };
    await Promise.all([chay(), chay()]);
    const ds = await notificationsOf(pool, tacGia);
    assert.equal(ds.length, 1);
    assert.equal(ds[0]!.data_json.so_binh_luan, 2);
    assert.equal(ds[0]!.body, "2 bình luận mới ở bài “Bài viết mẫu”.");
  } finally {
    if (tacGia !== "") {
      await setup.query(`DELETE FROM he_thong.notifications WHERE user_id = $1`, [tacGia]).catch(() => undefined);
      await setup.query(`DELETE FROM he_thong.nguoi_dung WHERE id = $1`, [tacGia]).catch(() => undefined);
    }
    setup.release();
  }
});
