import pg from "pg";
import type { ZaloParsedEvent } from "./types.js";

const { Pool } = pg;

export function createPool(connectionString?: string): pg.Pool {
  return new Pool({
    connectionString: connectionString || process.env.DATABASE_URL,
  });
}

export interface InsertResult {
  inserted: boolean;
  id?: string;
}

/**
 * Ghi bền webhook event vào bảng he_thong.zalo_inbox_events.
 * RÀNG BUỘC CỨNG:
 * 1. Dùng ON CONFLICT (chat_id, message_id) DO NOTHING dựa trực tiếp vào UNIQUE constraint của DB.
 * 2. Lưu raw_payload nguyên vẹn về NỘI DUNG (JSONB NOT NULL) — không phải nguyên văn byte:
 *    JSONB chuẩn hoá thứ tự khoá và khoảng trắng (nợ N4).
 * 3. Mọi id là TEXT, không Number() hoá.
 * 4. Ném ngoại lệ khi có lỗi DB để tầng trên trả 5xx (fail-closed, không nuốt lỗi).
 */
export async function insertInboxEvent(
  pool: pg.Pool,
  event: ZaloParsedEvent
): Promise<InsertResult> {
  const sql = `
    INSERT INTO he_thong.zalo_inbox_events (
      chat_id,
      message_id,
      chat_type,
      event_name,
      from_id,
      from_display_name,
      text,
      is_bot,
      zalo_date_ms,
      raw_payload
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    ON CONFLICT (chat_id, message_id) DO NOTHING
    RETURNING id;
  `;

  const values = [
    event.chatId,
    event.messageId,
    event.chatType,
    event.eventName ?? null,
    event.fromId ?? null,
    event.fromDisplayName ?? null,
    event.text ?? null,
    event.isBot,
    event.zaloDateMs ? event.zaloDateMs.toString() : null,
    JSON.stringify(event.rawPayload),
  ];

  const res = await pool.query(sql, values);
  if (res.rowCount && res.rowCount > 0) {
    return {
      inserted: true,
      id: res.rows[0].id,
    };
  }

  // Row trùng lặp (chat_id, message_id) -> DO NOTHING thành công
  return {
    inserted: false,
  };
}
