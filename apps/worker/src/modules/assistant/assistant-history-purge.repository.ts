// Quét lịch sử hội thoại quá hạn 12 tháng (`.ai/DR-assistant-lich-su-hoi-thoai.md` §2b).
//
// Worker không có quyền đọc/xoá `he_thong.assistant_turns` — chỉ EXECUTE hàm `SECURITY DEFINER`
// (migration 025). Quyết định "luồng nào quá hạn" nằm trọn trong hàm đó, không ở JS.

import type { PoolClient } from "pg";

/** Số luồng đã xoá (một học viên hay một nhóm lớp = một luồng). Không bao giờ trả nội dung. */
export async function purgeExpiredAssistantHistory(client: PoolClient): Promise<number> {
  const { rows } = await client.query<{ deleted: string }>(
    "SELECT he_thong.xoa_lich_su_tro_ly_qua_han() AS deleted",
  );
  return Number(rows[0]?.deleted ?? 0);
}
