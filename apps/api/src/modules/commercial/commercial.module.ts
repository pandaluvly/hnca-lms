import { Module } from "@nestjs/common";
import { CommercialRepository } from "./commercial.repository";
import { CommercialService } from "./commercial.service";

/**
 * B9 (2026-08-20): dựng tối thiểu, chỉ export `CommercialService` cho
 * `EnrollmentModule` gọi qua Exported Application Facade (§3.2). KHÔNG có
 * `controllers` — chưa route nào của `CommercialModule` được `§14` freeze ở
 * bước này (`POST /v1/orders`, coupons, SePay webhook... vẫn thuộc Phase 4,
 * chưa code). `PrismaService` (PrismaModule) là `@Global()` — không cần
 * import lại, cùng pattern `CohortsModule`/`CurriculumModule`.
 */
@Module({
  providers: [CommercialRepository, CommercialService],
  exports: [CommercialService],
})
export class CommercialModule {}
