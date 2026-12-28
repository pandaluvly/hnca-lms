import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";
import type { RepositoryContext } from "../../common/database/base.repository";
import type { AuditLogRecord } from "./audit-logs.types";

/**
 * Physical writer của `he_thong.audit_logs` là `AuditWriterService`
 * (append-only qua `AuditWriterService.write`, §7.1/§7.4/db/migrations/009
 * comment) — repository này CHỈ ĐỌC, không có method insert/update/delete.
 * Field allowlist tường minh (12 cột — DDL migration 001 + `kenh` của 044), KHÔNG
 * `SELECT *`, KHÔNG join `NguoiDung` (R-38 chỉ trả `actor_id` thô,
 * `.ai/PLAN-audit-trail-phase3c.md` §2.7 — không cần tên actor).
 */
@Injectable()
export class AuditLogsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Keyset pagination `ORDER BY id DESC` (`SPEC-web.md` §8b.1). Caller
   * (`AuditLogsService`) truyền `limitPlusOne = limit + 1` để tự phát hiện
   * còn trang kế tiếp hay không mà KHÔNG cần `COUNT(*)` riêng — dư 1 dòng bị
   * cắt bỏ ở tầng service trước khi trả response.
   */
  async findPage(
    where: Prisma.AuditLogWhereInput,
    limitPlusOne: number,
    ctx: RepositoryContext = {},
  ): Promise<AuditLogRecord[]> {
    const client = ctx.tx ?? this.prisma;
    return client.auditLog.findMany({
      where,
      orderBy: { id: "desc" },
      take: limitPlusOne,
      select: {
        id: true,
        actorId: true,
        kenh: true,
        action: true,
        resourceType: true,
        resourceId: true,
        beforeState: true,
        afterState: true,
        reason: true,
        ipAddress: true,
        userAgent: true,
        createdAt: true,
      },
    });
  }
}
