import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { CommercialModule } from "../commercial/commercial.module";
import { UsersModule } from "../users/users.module";
import { CohortEnrollmentsController, EnrollmentsController } from "./enrollment.controller";
import { EnrollmentRepository } from "./enrollment.repository";
import { EnrollmentService } from "./enrollment.service";

/**
 * `imports: [AuthModule, CommercialModule, UsersModule]` — `AuthGuard` cần
 * `AuthService` qua DI (cùng lý do `CohortsModule`); `CommercialModule` và
 * `UsersModule` import tường minh để inject `CommercialService` /
 * `UsersService` (Exported Application Facade, §3.2) — KHÔNG import
 * `CommercialRepository`/`UsersRepository`. `UsersModule` là mới cho lệnh 7:
 * `he_thong.nguoi_dung`/`user_roles` thuộc sở hữu `UsersModule` (§4), module
 * này chỉ được gọi qua facade. `PrismaService`/`OutboxWriterService`
 * đều `@Global()` — không cần import lại.
 *
 * `EnrollmentRepository` được export để `WebsiteOrdersModule` dùng CHUNG khoá row cohort
 * (`lockCohortForUpdate`) và phép đếm sĩ số INV-006 (`countConsumedSeats`) — một công thức sĩ số
 * cho cả đường admin lẫn đường đơn website.
 */
@Module({
  imports: [AuthModule, CommercialModule, UsersModule],
  controllers: [EnrollmentsController, CohortEnrollmentsController],
  providers: [EnrollmentRepository, EnrollmentService],
  exports: [EnrollmentService, EnrollmentRepository],
})
export class EnrollmentModule {}
