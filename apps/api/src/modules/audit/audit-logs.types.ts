/**
 * Internal record trả về từ `AuditLogsRepository` — camelCase/bigint/Date,
 * CHƯA redact (redact chỉ áp dụng lúc serialize response, §7.4 — xem
 * `AuditLogsService.toResponseDto`). KHÔNG phải wire format.
 */
export interface AuditLogRecord {
  id: bigint;
  actorId: bigint | null;
  kenh: string | null;
  action: string;
  resourceType: string;
  resourceId: bigint;
  beforeState: unknown;
  afterState: unknown;
  reason: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: Date;
}

/**
 * Một dòng response `GET /v1/admin/audit-logs` (R-38) — `SPEC-web.md` §8b:
 * snake_case key, `number` cho mọi id (KHÔNG string) — khác Command Contract
 * cũ của các route POST hiện có. `before_state`/`after_state` đã qua
 * `redactSensitiveFields()` trước khi tới đây.
 */
export interface AuditLogResponseDto {
  id: number;
  actor_id: number | null;
  /** Kênh ghi (`web`/`bot`/`zalo`/`mcp`/`worker`); `null` cho dòng ghi trước migration 044. */
  kenh: string | null;
  action: string;
  resource_type: string;
  resource_id: number;
  before_state: unknown;
  after_state: unknown;
  reason: string | null;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
}

export interface AuditLogsPageResponseDto {
  success: true;
  data: AuditLogResponseDto[];
  next_cursor: string | null;
}
