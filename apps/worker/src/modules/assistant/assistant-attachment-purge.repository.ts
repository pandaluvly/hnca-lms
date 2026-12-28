import type { PoolClient } from "pg";

export async function listQueuedAssistantAttachmentKeys(client: PoolClient): Promise<string[]> {
  const { rows } = await client.query<{ tep_key: string }>(
    "SELECT tep_key FROM he_thong.liet_ke_tep_tro_ly_cho_xoa()",
  );
  return rows.map((row) => row.tep_key);
}

export async function enqueueExpiredAssistantAttachmentKeys(client: PoolClient): Promise<string[]> {
  const { rows } = await client.query<{ tep_key: string }>(
    "SELECT tep_key FROM he_thong.chuyen_tep_tro_ly_qua_han_vao_hang_cho()",
  );
  return rows.map((row) => row.tep_key);
}

export async function removeQueuedAssistantAttachmentKeys(client: PoolClient, keys: readonly string[]): Promise<number> {
  if (keys.length === 0) return 0;
  const { rows } = await client.query<{ cleared: string }>(
    "SELECT he_thong.xoa_tep_tro_ly_cho_xoa($1::text[]) AS cleared",
    [keys],
  );
  return Number(rows[0]?.cleared ?? 0);
}
