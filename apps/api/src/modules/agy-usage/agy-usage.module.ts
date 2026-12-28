import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AgyUsageController } from "./agy-usage.controller";
import { AgyUsageService } from "./agy-usage.service";

@Module({ imports: [AuthModule], controllers: [AgyUsageController], providers: [AgyUsageService] })
export class AgyUsageModule {}
