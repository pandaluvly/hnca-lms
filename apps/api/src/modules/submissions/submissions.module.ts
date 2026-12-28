import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { StorageModule } from "../storage/storage.module";
import { SubmissionsController } from "./submissions.controller";
import { SubmissionsRepository } from "./submissions.repository";
import { SubmissionsService } from "./submissions.service";

/**
 * `imports: [AuthModule, StorageModule]` — `AuthGuard` cần `AuthService`
 * qua DI (cùng lý do `EnrollmentModule`); `StorageModule` cần import tường
 * minh để inject `StorageService` (Exported Application Facade, §3.2) —
 * KHÔNG import `StorageRepository`. `PrismaService`/`OutboxWriterService`
 * đều `@Global()` — không cần import lại.
 */
@Module({
  imports: [AuthModule, StorageModule],
  controllers: [SubmissionsController],
  providers: [SubmissionsRepository, SubmissionsService],
  exports: [SubmissionsService, SubmissionsRepository],
})
export class SubmissionsModule {}
