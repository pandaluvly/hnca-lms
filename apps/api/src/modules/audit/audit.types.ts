import type { Prisma } from "@prisma/client";
import type { AuditAction, AuditResourceType } from "./audit-action.types";

/**
 * Kênh gây ra thay đổi, ghi vào cột `he_thong.audit_logs.kenh` (migration 044, `website` từ 074). Tập này khớp
 * đúng CHECK của cột; dòng ghi trước 044 có `kenh` NULL. Công cụ MCP giữ tên `action` `web.*`
 * của route REST tương ứng và chỉ khác `kenh`.
 */
export const AUDIT_CHANNELS = ["web", "bot", "zalo", "mcp", "worker", "website"] as const;
export type AuditChannel = (typeof AUDIT_CHANNELS)[number];

/**
 * Ngữ cảnh actor/nguồn request, gom thành MỘT object thay vì 3 tham số rời khi
 * truyền xuống Application Service (`.ai/PLAN-audit-trail-phase3.md` §2.2) —
 * 3 tham số rời cùng kiểu `bigint|string|null` rất dễ gọi nhầm thứ tự khi
 * retrofit hàng loạt command ở lô 3b.
 *
 * `ipAddress`/`userAgent` chốt kiểu `| null` (KHÔNG `undefined`) để hai đường
 * vào không lệch nhau:
 * - Đường Web: dựng bởi `buildWebAuditContext` từ `Request`. `ipAddress` là
 *   IP client thật theo `resolveClientIp` (`client-ip.ts`: `CF-Connecting-IP` khi request
 *   qua edge Cloudflare), và ghi `null` khi không xác định được một cách đáng tin.
 * - Đường Bot Gateway: ip/user-agent thu được là **của BOT, không phải của
 *   staff** ⇒ ghi `null`, tuyệt đối không ghi IP bot vào audit (sẽ là bằng
 *   chứng sai lệch khi điều tra sự cố).
 *
 * `kenh` bắt buộc: mỗi đường vào dựng context kèm kênh của nó (`buildWebAuditContext` → `web`,
 * `buildMcpAuditContext` → `mcp`), service chỉ chuyển tiếp xuống `AuditEntry.kenh`.
 */
export interface AuditContext {
  /** `null` CHỈ khi actor là hệ thống (cron/worker), không phải "chưa biết". */
  actorId: bigint | null;
  kenh: AuditChannel;
  ipAddress: string | null;
  userAgent: string | null;
}

/**
 * Một dòng `he_thong.audit_logs` (§7.1 — 12 cột: DDL migration 001 + `kenh` của migration 044).
 *
 * `beforeState`/`afterState` LƯU ĐẦY ĐỦ, **KHÔNG redact lúc ghi** (§7.4):
 * audit trail cần sự thật đầy đủ để điều tra sự cố; redact (§6.3
 * `redactSensitiveFields`) chỉ áp ở tầng serialize response của R-38.
 */
export interface AuditEntry {
  actorId: bigint | null;
  /** Bắt buộc ở tầng kiểu: một call site mới không thể quên kênh. */
  kenh: AuditChannel;
  action: AuditAction;
  resourceType: AuditResourceType;
  resourceId: bigint;
  /** Prisma JSON input — object JSON-serializable thuần, `null` = không áp dụng. */
  beforeState?: Prisma.InputJsonObject | null;
  afterState?: Prisma.InputJsonObject | null;
  /** Lý do nghiệp vụ do actor nhập (nếu command có trường này). */
  reason?: string | null;
  ipAddress: string | null;
  userAgent: string | null;
}
