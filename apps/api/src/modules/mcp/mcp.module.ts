import { Module } from "@nestjs/common";
import { AssistantModule } from "../assistant/assistant.module";
import { AuthModule } from "../auth/auth.module";
import { CohortsModule } from "../cohorts/cohorts.module";
import { CurriculumModule } from "../curriculum/curriculum.module";
import { EnrollmentModule } from "../enrollment/enrollment.module";
import { ProgramsModule } from "../programs/programs.module";
import { StorageModule } from "../storage/storage.module";
import { SubmissionsModule } from "../submissions/submissions.module";
import { ThuVienModule } from "../thu-vien/thu-vien.module";
import { McpBearerGuard } from "./mcp-bearer.guard";
import { McpController } from "./mcp.controller";
import { McpService } from "./mcp.service";
import { UploadLinksController } from "./upload-links.controller";
import { UploadLinksRepository } from "./upload-links.repository";
import { UploadLinksService } from "./upload-links.service";

/**
 * `/mcp` (`.ai/DR-programs-va-mcp.md` D3). Tool gọi thẳng service của các module nghiệp vụ;
 * `AuthModule` cấp `McpBearerVerifier` + `AuthService` cho `McpBearerGuard` và `AuthGuard` cho
 * `UploadLinksController` — hai route của trang `/nop-file` (D3b), đi bằng phiên cookie.
 * `AssistantModule` cấp `MeKnowledgeService` cho hai tool kho kiến thức (`.ai/DR-mcp-kho-kien-thuc.md`).
 */
@Module({
  imports: [
    AuthModule,
    AssistantModule,
    ProgramsModule,
    CurriculumModule,
    CohortsModule,
    EnrollmentModule,
    SubmissionsModule,
    StorageModule,
    ThuVienModule,
  ],
  controllers: [McpController, UploadLinksController],
  providers: [McpService, McpBearerGuard, UploadLinksRepository, UploadLinksService],
})
export class McpModule {}
