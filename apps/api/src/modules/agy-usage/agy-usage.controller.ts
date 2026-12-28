import { Controller, Get, Header, UseGuards } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import { Roles } from "../../common/decorators/roles.decorator";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { AgyUsageService } from "./agy-usage.service";

@Controller("admin/agy-usage")
@UseGuards(AuthGuard, RbacGuard)
@Roles("academic_admin", "super_admin")
export class AgyUsageController {
  constructor(
    private readonly service: AgyUsageService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  async list() {
    const rows = await this.service.listRecent();
    return {
      success: true,
      data: {
        daily_cap: this.config.get("ASSISTANT_GEMINI_DAILY_CAP", { infer: true }),
        days: rows.map((row) => ({ ngay: row.ngay.toISOString().slice(0, 10), so_cau: Number(row.soCau) })),
      },
    };
  }
}
