import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { redactSensitiveFields } from "@hnca/shared";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { decodeCursor, encodeCursor } from "../../common/utils/cursor.util";
import { AuditLogsRepository } from "./audit-logs.repository";
import type { AuditLogsQuery } from "./dto/audit-logs-query.dto";
import type {
  AuditLogRecord,
  AuditLogResponseDto,
  AuditLogsPageResponseDto,
} from "./audit-logs.types";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/**
 * Whitelist `resource_type` cho `finance_admin` — `docs/spec/08. SPEC-security.md`
 * §7.5 (sửa 2026-08-27 + 2026-08-28, đồng bộ `SPEC-web.md` §8b.4 mục G).
 * KHÔNG cùng union với `AUDIT_RESOURCE_TYPES` (`./audit-action.types`, tập
 * đóng phía GHI) — 2 tập chỉ giao nhau ở `'enrollment'`, không có SSoT
 * chung (quyết định Panda `.ai/PLAN-audit-trail-phase3c.md` §5 #B: liệt kê
 * literal ở đây thay vì hợp nhất 2 union, vì hợp nhất đòi thay đổi
 * `AUDIT_RESOURCE_TYPES` — tập đã freeze ở lô 3a — chỉ để phục vụ 1 whitelist
 * đọc). 5/6 giá trị chưa từng xuất hiện trong dòng dữ liệu thật nào (chỉ
 * `'enrollment'` đã có, từ `refundEnrollment`/`deferEnrollment` lô 3b) —
 * forward-compatibility cho command tài chính chưa build (§7.3).
 */
const FINANCE_ADMIN_AUDIT_RESOURCE_TYPES = [
  "order",
  "payment",
  "payment_allocation",
  "refund",
  "tuition_credit",
  "enrollment",
] as const;

function resolveLimit(rawLimit: number | undefined): number {
  const limit = rawLimit ?? DEFAULT_LIMIT;
  // KHÔNG reject khi > 100 — kẹp lặng lẽ (`SPEC-web.md:1085-1087`,
  // `READ-PAGE-02`/`02b`).
  return Math.min(limit, MAX_LIMIT);
}

/**
 * R-38 `GET /v1/admin/audit-logs` — `.ai/PLAN-audit-trail-phase3c.md` §2.
 * Redact-at-read (§7.4): DB giữ `before_state`/`after_state` đầy đủ, service
 * này là NƠI DUY NHẤT áp `redactSensitiveFields()` trước khi trả ra ngoài.
 */
@Injectable()
export class AuditLogsService {
  constructor(private readonly auditLogsRepository: AuditLogsRepository) {}

  async list(
    query: AuditLogsQuery,
    user: ResolvedWebUser,
  ): Promise<AuditLogsPageResponseDto> {
    const limit = resolveLimit(query.limit);
    const where = this.buildWhere(query, user);

    const rows = await this.auditLogsRepository.findPage(where, limit + 1);
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;

    const data = pageRows.map((row) => this.toResponseDto(row));
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && lastRow !== undefined
        ? encodeCursor({ id: lastRow.id })
        : null;

    return { success: true, data, next_cursor: nextCursor };
  }

  /**
   * `AND: [roleWhere, clientFilterWhere]` là BẮT BUỘC — KHÔNG flat-spread
   * `{...roleWhere, ...clientFilterWhere}`. Object spread để key SAU đè key
   * TRƯỚC: nếu `finance_admin` gửi `?resource_type=cohort`, spread sẽ để
   * giá trị client GHI ĐÈ whitelist bảo mật của `roleWhere.resourceType` —
   * privilege escalation thật (đọc được audit log ngoài phạm vi §7.5), bắt
   * được ở review độc lập vòng 2 (`.ai/PLAN-audit-trail-phase3c.md` §2.4,
   * §5 #B, test `SEC-AUDIT-06b`). Dùng `AND` giữ 2 điều kiện ĐỘC LẬP — Prisma
   * áp cả hai, client filter không bao giờ nới lỏng được whitelist.
   */
  private buildWhere(
    query: AuditLogsQuery,
    user: ResolvedWebUser,
  ): Prisma.AuditLogWhereInput {
    const isSuperAdmin = user.roles.includes("super_admin");

    // RbacGuard (@Roles("super_admin","finance_admin")) đã đảm bảo actor có
    // ít nhất một trong 2 role trước khi tới đây. `super_admin` không bị
    // giới hạn resource_type dù có thêm role finance_admin.
    const roleWhere: Prisma.AuditLogWhereInput = isSuperAdmin
      ? {}
      : {
          resourceType: {
            in: [...FINANCE_ADMIN_AUDIT_RESOURCE_TYPES],
          },
        };

    const clientFilterWhere: Prisma.AuditLogWhereInput = {};

    if (query.resource_type !== undefined) {
      clientFilterWhere.resourceType = query.resource_type;
    }
    if (query.resource_id !== undefined) {
      clientFilterWhere.resourceId = BigInt(query.resource_id);
    }
    if (query.actor_id !== undefined) {
      clientFilterWhere.actorId = BigInt(query.actor_id);
    }
    if (query.kenh !== undefined) {
      clientFilterWhere.kenh = query.kenh;
    }
    if (query.from !== undefined || query.to !== undefined) {
      clientFilterWhere.createdAt = {
        ...(query.from !== undefined ? { gte: new Date(query.from) } : {}),
        ...(query.to !== undefined ? { lte: new Date(query.to) } : {}),
      };
    }
    if (query.cursor !== undefined) {
      const { id } = decodeCursor(query.cursor);
      clientFilterWhere.id = { lt: id };
    }

    return { AND: [roleWhere, clientFilterWhere] };
  }

  private toResponseDto(row: AuditLogRecord): AuditLogResponseDto {
    return {
      id: Number(row.id),
      actor_id: row.actorId !== null ? Number(row.actorId) : null,
      kenh: row.kenh,
      action: row.action,
      resource_type: row.resourceType,
      resource_id: Number(row.resourceId),
      before_state:
        row.beforeState !== null
          ? redactSensitiveFields(row.beforeState)
          : null,
      after_state:
        row.afterState !== null ? redactSensitiveFields(row.afterState) : null,
      reason: row.reason,
      ip_address: row.ipAddress,
      user_agent: row.userAgent,
      created_at: row.createdAt.toISOString(),
    };
  }
}
