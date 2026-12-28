import { Controller, Get, Param, UseGuards } from "@nestjs/common";
import { Roles } from "../../common/decorators/roles.decorator";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CurriculumService } from "./curriculum.service";
import {
  curriculumVersionIdParamSchema,
  type CurriculumVersionIdParam,
} from "./dto/curriculum-version-id.param";

@Controller("admin/curriculum-versions")
@UseGuards(AuthGuard, RbacGuard)
export class AdminCurriculumController {
  constructor(private readonly curriculumService: CurriculumService) {}

  @Get(":id")
  @Roles("academic_admin", "super_admin")
  async getVersion(
    @Param(new ZodValidationPipe(curriculumVersionIdParamSchema))
    params: CurriculumVersionIdParam,
  ): Promise<{ success: true; data: unknown }> {
    return {
      success: true,
      data: await this.curriculumService.getAdminCurriculumVersion(BigInt(params.id)),
    };
  }
}
