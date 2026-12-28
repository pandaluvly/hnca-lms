import { Module } from "@nestjs/common";
import { ApiSchemaGuard } from "./api-schema-guard";
import { HealthController } from "./health.controller";

@Module({
  controllers: [HealthController],
  providers: [ApiSchemaGuard],
})
export class HealthModule {}
