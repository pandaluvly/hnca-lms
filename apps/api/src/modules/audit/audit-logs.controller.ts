import { Controller, Get, Header, Query, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AuditLogsService } from "./audit-logs.service";
import {
  auditLogsQuerySchema,
  type AuditLogsQuery,
} from "./dto/audit-logs-query.dto";
import type { AuditLogsPageResponseDto } from "./audit-logs.types";

/**
 * R-38 `GET /v1/admin/audit-logs` — `docs/spec/08. SPEC-security.md` §7.5,
 * `.ai/PLAN-audit-trail-phase3c.md` §2. `super_admin` đọc toàn bộ audit log;
 * `finance_admin` chỉ đọc `resource_type` trong whitelist tài chính — giới
 * hạn đó áp ở `AuditLogsService.buildWhere`, KHÔNG ở đây. `RbacGuard` +
 * `@Roles(...)` chỉ xác nhận actor có MỘT trong 2 role.
 *
 * `Cache-Control: private, no-store` (`READ-CACHE-01`): response chứa dữ
 * liệu nhạy cảm (before/after_state đã redact nhưng vẫn là dữ liệu quản trị)
 * — không được cache ở bất kỳ tầng trung gian nào.
 */
@Controller("admin/audit-logs")
@UseGuards(AuthGuard, RbacGuard)
export class AuditLogsController {
  constructor(private readonly auditLogsService: AuditLogsService) {}

  @Get()
  @Roles("super_admin", "finance_admin")
  @Header("Cache-Control", "private, no-store")
  async list(
    @Query(new ZodValidationPipe(auditLogsQuerySchema))
    query: AuditLogsQuery,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<AuditLogsPageResponseDto> {
    // Route đi qua AuthGuard (không @Public()) nên `req.user` LUÔN được set
    // trước khi tới đây — phòng vệ kiểu, cùng pattern CohortsController.
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    return this.auditLogsService.list(query, user);
  }
}
