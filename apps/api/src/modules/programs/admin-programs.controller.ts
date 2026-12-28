import { Controller, Get, Param, UseGuards } from "@nestjs/common";
import { Roles } from "../../common/decorators/roles.decorator";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CurriculumService } from "../curriculum/curriculum.service";
import { programIdParamSchema, type ProgramIdParam } from "./dto/program-id.param";
import { ProgramsService } from "./programs.service";
import type { ProgramDto } from "./programs.types";

@Controller("admin/programs")
@UseGuards(AuthGuard, RbacGuard)
export class AdminProgramsController {
  constructor(
    private readonly programsService: ProgramsService,
    private readonly curriculumService: CurriculumService,
  ) {}

  @Get()
  @Roles("academic_admin", "super_admin")
  async list(): Promise<{ success: true; data: ProgramDto[] }> {
    return { success: true, data: await this.programsService.listPrograms() };
  }

  @Get(":id/courses")
  @Roles("academic_admin", "super_admin")
  async listCourses(
    @Param(new ZodValidationPipe(programIdParamSchema)) params: ProgramIdParam,
  ): Promise<{ success: true; data: unknown }> {
    const programId = BigInt(params.id);
    await this.programsService.getProgram(programId);
    return { success: true, data: await this.curriculumService.listProgramCourses(programId) };
  }
}
