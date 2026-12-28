import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { EnrollmentModule } from "../enrollment/enrollment.module";
import { StorageModule } from "../storage/storage.module";
import { CoursesController } from "./courses.controller";
import { AdminCurriculumController } from "./admin-curriculum.controller";
import { CurriculumController } from "./curriculum.controller";
import { LessonsController } from "./lessons.controller";
import { CurriculumRepository } from "./curriculum.repository";
import { CurriculumService } from "./curriculum.service";

/**
 * `imports: [AuthModule]` — `AuthGuard` (dùng ở cả ba controller) cần
 * `AuthService` qua DI; `AuthModule` không phải `@Global()`. `PrismaService`
 * (PrismaModule) và `OutboxWriterService` (EventsModule) đều `@Global()` —
 * không cần import lại. `EnrollmentModule` cấp `EnrollmentService.countConsumedSeatsByCohort` cho
 * `enrolled_count` của R-26; nó không import ngược `CurriculumModule`.
 */
@Module({
  imports: [AuthModule, StorageModule, EnrollmentModule],
  controllers: [CoursesController, CurriculumController, LessonsController, AdminCurriculumController],
  providers: [CurriculumRepository, CurriculumService],
  exports: [CurriculumService],
})
export class CurriculumModule {}
