import { Global, Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AuditWriterService } from "./audit-writer.service";
import { AuditLogsController } from "./audit-logs.controller";
import { AuditLogsService } from "./audit-logs.service";
import { AuditLogsRepository } from "./audit-logs.repository";

/**
 * `@Global()` cùng lý do với `EventsModule` (outbox): mọi domain module có
 * command thuộc ma trận §7.3 đều cần ghi audit trong transaction của CHÍNH
 * NÓ — để mỗi module phải `imports: [AuditModule]` thủ công chỉ tạo thêm chỗ
 * để quên, mà quên ở đây nghĩa là mất dấu vết một hành động quản trị.
 *
 * `imports: [AuthModule]` — thêm ở lô 3c cho `AuthGuard` (route đọc R-38,
 * `AuditLogsController`) cần `AuthService` mà `AuthModule` export. `@Global()`
 * không tự cho module này thấy provider của module khác — vẫn phải import
 * tường minh (`.ai/PLAN-audit-trail-phase3c.md` §2.1). `PrismaService` không
 * cần import lại vì `PrismaModule` cũng `@Global()`.
 */
@Global()
@Module({
  imports: [AuthModule],
  controllers: [AuditLogsController],
  providers: [AuditWriterService, AuditLogsService, AuditLogsRepository],
  exports: [AuditWriterService],
})
export class AuditModule {}
