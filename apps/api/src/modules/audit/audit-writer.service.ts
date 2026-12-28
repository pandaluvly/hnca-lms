import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import type { AuditEntry } from "./audit.types";

/**
 * Ghi `he_thong.audit_logs` — `docs/spec/08. SPEC-security.md` §7.3.
 *
 * `tx` là tham số BẮT BUỘC (không optional), cùng ý đồ với
 * `OutboxWriterService.emit` (§10 SPEC-api): audit write PHẢI nằm trong CÙNG
 * transaction với mutation nghiệp vụ. Nếu tách ra sẽ có audit "ma" — dòng
 * audit tồn tại cho một thay đổi đã rollback, tức bằng chứng sai.
 *
 * KHÔNG nuốt lỗi: `write` throw ⇒ cả transaction rollback ⇒ command bị từ
 * chối. Đúng tinh thần ZT-8 "lớp phòng thủ cuối" — thà từ chối command còn
 * hơn thực hiện nó mà mất dấu vết.
 *
 * KHÔNG redact ở đây (§7.4 — redact tại thời điểm ĐỌC, route R-38).
 */
@Injectable()
export class AuditWriterService {
  async write(
    tx: PrismaTransactionClient,
    entry: AuditEntry,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        actorId: entry.actorId,
        kenh: entry.kenh,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId,
        // `Prisma.DbNull` = SQL NULL tường minh (khác `Prisma.JsonNull` =
        // JSON `null` literal trong cột JSONB). `before_state` của một
        // resource VỪA ĐƯỢC TẠO (vd clone) phải là SQL NULL — "chưa từng tồn
        // tại", không phải giá trị JSON `null`.
        beforeState: entry.beforeState ?? Prisma.DbNull,
        afterState: entry.afterState ?? Prisma.DbNull,
        reason: entry.reason ?? undefined,
        ipAddress: entry.ipAddress,
        userAgent: entry.userAgent,
      },
    });
  }
}
