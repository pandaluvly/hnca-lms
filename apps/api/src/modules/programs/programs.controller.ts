import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from "@nestjs/common";
import { Roles } from "../../common/decorators/roles.decorator";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import {
  createProgramBodySchema,
  type CreateProgramBody,
} from "./dto/create-program.dto";
import { ProgramsService } from "./programs.service";
import type { ProgramDto } from "./programs.types";

@Controller("programs")
@UseGuards(AuthGuard, RbacGuard)
export class ProgramsController {
  constructor(private readonly programsService: ProgramsService) {}

  @Post()
  @Roles("academic_admin")
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body(new ZodValidationPipe(createProgramBodySchema)) body: CreateProgramBody,
  ): Promise<{ success: true; data: ProgramDto }> {
    return { success: true, data: await this.programsService.createProgram(body) };
  }
}
