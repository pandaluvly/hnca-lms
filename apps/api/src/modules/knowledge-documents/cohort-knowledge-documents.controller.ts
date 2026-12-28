import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, UseGuards } from "@nestjs/common";
import { CohortScope } from "../../common/decorators/cohort-scope.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import {
  cohortKnowledgeDocParamsSchema,
  cohortKnowledgeParamsSchema,
  confirmKnowledgeUploadBodySchema,
  createKnowledgeUploadBodySchema,
  type CohortKnowledgeDocParams,
  type CohortKnowledgeParams,
  type ConfirmKnowledgeUploadBody,
  type CreateKnowledgeUploadBody,
} from "./dto/knowledge-documents.dto";
import { KnowledgeDocumentsService } from "./knowledge-documents.service";
import type {
  KnowledgeDocumentDto,
  KnowledgeDownloadDto,
  KnowledgeTarget,
  KnowledgeUploadUrlDto,
} from "./knowledge-documents.types";

const cohortTarget = (cohortId: bigint): KnowledgeTarget => ({ scope: "cohort", targetId: cohortId });

interface CohortKnowledgeListDto {
  course_id: string;
  course_title: string;
  documents: KnowledgeDocumentDto[];
}

/**
 * Tài liệu Bé Thông RIÊNG LỚP (DC §2 H5): admin, hoặc giảng viên/mentor có `trainer_assignments`
 * của đúng lớp `:id` — `CohortResourceGuard` (audience staff) chặn lớp không được phân công.
 */
@Controller("staff/cohorts/:id/knowledge-documents")
@UseGuards(AuthGuard, RbacGuard, CohortResourceGuard)
@CohortScope({ param: "id", audience: "staff" })
export class CohortKnowledgeDocumentsController {
  constructor(private readonly service: KnowledgeDocumentsService) {}

  @Get()
  @Roles("mentor", "trainer", "academic_admin", "super_admin")
  async list(
    @Param(new ZodValidationPipe(cohortKnowledgeParamsSchema)) params: CohortKnowledgeParams,
  ): Promise<{ success: true; data: CohortKnowledgeListDto }> {
    const course = await this.service.getCohortCourse(params.id);
    return {
      success: true,
      data: {
        course_id: course.courseId.toString(),
        course_title: course.courseTitle,
        documents: await this.service.list(cohortTarget(params.id)),
      },
    };
  }

  @Post("upload-url")
  @Roles("mentor", "trainer", "academic_admin", "super_admin")
  @HttpCode(HttpStatus.CREATED)
  async createUploadUrl(
    @Param(new ZodValidationPipe(cohortKnowledgeParamsSchema)) params: CohortKnowledgeParams,
    @Body(new ZodValidationPipe(createKnowledgeUploadBodySchema)) body: CreateKnowledgeUploadBody,
  ): Promise<{ success: true; data: KnowledgeUploadUrlDto }> {
    await this.service.getCohortCourse(params.id);
    const data = await this.service.createUploadUrl(cohortTarget(params.id), {
      fileName: body.file_name,
      sizeBytes: body.size_bytes,
    });
    return { success: true, data };
  }

  @Post()
  @Roles("mentor", "trainer", "academic_admin", "super_admin")
  @HttpCode(HttpStatus.CREATED)
  async confirm(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(cohortKnowledgeParamsSchema)) params: CohortKnowledgeParams,
    @Body(new ZodValidationPipe(confirmKnowledgeUploadBodySchema)) body: ConfirmKnowledgeUploadBody,
  ): Promise<{ success: true; data: KnowledgeDocumentDto }> {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    await this.service.getCohortCourse(params.id);
    const data = await this.service.confirmUpload(cohortTarget(params.id), {
      uploadId: body.upload_id,
      format: body.format,
      title: body.title,
      uploadedBy: BigInt(user.userId),
    });
    return { success: true, data };
  }

  @Get(":docId/download")
  @Roles("mentor", "trainer", "academic_admin", "super_admin")
  async download(
    @Param(new ZodValidationPipe(cohortKnowledgeDocParamsSchema)) params: CohortKnowledgeDocParams,
  ): Promise<{ success: true; data: KnowledgeDownloadDto }> {
    return { success: true, data: await this.service.signDownload(cohortTarget(params.id), params.docId) };
  }

  @Delete(":docId")
  @Roles("mentor", "trainer", "academic_admin", "super_admin")
  async remove(
    @Param(new ZodValidationPipe(cohortKnowledgeDocParamsSchema)) params: CohortKnowledgeDocParams,
  ): Promise<{ success: true; data: { id: string } }> {
    return { success: true, data: await this.service.softDelete(cohortTarget(params.id), params.docId) };
  }
}
