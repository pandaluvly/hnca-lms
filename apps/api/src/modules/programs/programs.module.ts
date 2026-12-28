import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { CurriculumModule } from "../curriculum/curriculum.module";
import { EnrollmentModule } from "../enrollment/enrollment.module";
import { AdminCoursesController } from "./admin-courses.controller";
import { AdminProgramsController } from "./admin-programs.controller";
import { ProgramsController } from "./programs.controller";
import { ProgramsRepository } from "./programs.repository";
import { ProgramsService } from "./programs.service";

@Module({
  imports: [AuthModule, CurriculumModule, EnrollmentModule],
  controllers: [ProgramsController, AdminProgramsController, AdminCoursesController],
  providers: [ProgramsRepository, ProgramsService],
  exports: [ProgramsService],
})
export class ProgramsModule {}
