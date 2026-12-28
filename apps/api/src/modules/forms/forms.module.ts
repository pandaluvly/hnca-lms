import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { FormsController } from "./forms.controller";
import { FormsRepository } from "./forms.repository";
import { FormsService } from "./forms.service";

/**
 * `imports: [AuthModule]` — `AuthGuard` cần `AuthService` qua DI (cùng lý
 * do `SubmissionsModule`/`EnrollmentModule`). `PrismaService`/
 * `OutboxWriterService` đều `@Global()` — không cần import lại.
 */
@Module({
  imports: [AuthModule],
  controllers: [FormsController],
  providers: [FormsRepository, FormsService],
  exports: [FormsService],
})
export class FormsModule {}
