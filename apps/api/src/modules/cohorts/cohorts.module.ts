import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { EscalationsModule } from "../escalations/escalations.module";
import { EnrollmentModule } from "../enrollment/enrollment.module";
import { UsersModule } from "../users/users.module";
import { CurriculumModule } from "../curriculum/curriculum.module";
import { SubmissionsModule } from "../submissions/submissions.module";
import { CohortSessionsController } from "./cohort-sessions.controller";
import { CohortReadinessController } from "./cohort-readiness.controller";
import { CohortReadinessService } from "./cohort-readiness.service";
import { CohortsController } from "./cohorts.controller";
import { StaffController } from "./staff.controller";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";

/**
 * `AuthGuard` cần `AuthService` qua DI; `AuthModule` không phải `@Global()`.
 * R-39 cần `EnrollmentService` để `CohortResourceGuard` chặn scope staff tại
 * biên, nên phải import `EnrollmentModule`. Lệnh gán trainer cần UsersService
 * (owner của `user_roles`), nên import `UsersModule`. `PrismaService` (PrismaModule) và
 * `OutboxWriterService` (EventsModule) đều `@Global()` — không cần import lại.
 *
 * `CurriculumModule` (v2.7, DR-web-hoc-vien-v1 D2) — `GET /v1/me/cohort-sessions/:id` cần
 * `CurriculumService.signSessionResources` để ký presigned URL cho resource ĐÃ ĐƯỢC GATE ở
 * chính câu SQL của `CohortsRepository.findStudentSessionDetail` (remediation review độc lập
 * `34fba98`: resource/assignment không còn tự fetch qua `CurriculumRepository` bằng `lessonId`
 * trần nữa — xem docstring hai hàm đó). Không circular: `CurriculumModule` không import ngược
 * `CohortsModule` (đã kiểm — cùng cặp đã cùng nằm trong `BotGatewayModule` từ trước, không phải
 * import mới lạ).
 */
@Module({
  imports: [
    AuthModule,
    EscalationsModule,
    EnrollmentModule,
    UsersModule,
    CurriculumModule,
    SubmissionsModule,
  ],
  controllers: [CohortsController, CohortReadinessController, CohortSessionsController, StaffController],
  providers: [CohortsRepository, CohortsService, CohortReadinessService],
  exports: [CohortsService],
})
export class CohortsModule {}
