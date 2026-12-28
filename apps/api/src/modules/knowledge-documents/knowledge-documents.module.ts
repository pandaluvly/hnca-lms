import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { CohortsModule } from "../cohorts/cohorts.module";
import { EnrollmentModule } from "../enrollment/enrollment.module";
import { StorageModule } from "../storage/storage.module";
import { CohortKnowledgeDocumentsController } from "./cohort-knowledge-documents.controller";
import { CourseKnowledgeDocumentsController } from "./course-knowledge-documents.controller";
import { GlobalKnowledgeDocumentsController } from "./global-knowledge-documents.controller";
import { KnowledgeDocumentsRepository } from "./knowledge-documents.repository";
import { KnowledgeDocumentsService } from "./knowledge-documents.service";

/**
 * Quản trị tài liệu Bé Thông theo khoá/lớp và kiến thức chung (global). `CohortsModule` + `EnrollmentModule` cho
 * `CohortResourceGuard`; `StorageModule` cho presigned PUT/GET, HEAD và đọc chữ ký tệp.
 */
@Module({
  imports: [AuthModule, CohortsModule, EnrollmentModule, StorageModule],
  controllers: [CourseKnowledgeDocumentsController, CohortKnowledgeDocumentsController, GlobalKnowledgeDocumentsController],
  providers: [KnowledgeDocumentsRepository, KnowledgeDocumentsService],
  // `AssistantModule` đọc tài liệu qua repository này cho `GET /v1/me/knowledge/documents*`.
  exports: [KnowledgeDocumentsRepository],
})
export class KnowledgeDocumentsModule {}
