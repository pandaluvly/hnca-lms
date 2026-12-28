import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, UseGuards } from "@nestjs/common";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import {
  confirmKnowledgeUploadBodySchema,
  courseKnowledgeDocParamsSchema,
  courseKnowledgeParamsSchema,
  createKnowledgeUploadBodySchema,
  type ConfirmKnowledgeUploadBody,
  type CourseKnowledgeDocParams,
  type CourseKnowledgeParams,
  type CreateKnowledgeUploadBody,
} from "./dto/knowledge-documents.dto";
import { KnowledgeDocumentsService } from "./knowledge-documents.service";
import type {
  KnowledgeDocumentDto,
  KnowledgeDownloadDto,
  KnowledgeTarget,
  KnowledgeUploadUrlDto,
} from "./knowledge-documents.types";

const courseTarget = (courseId: bigint): KnowledgeTarget => ({ scope: "course", targetId: courseId });

/**
 * Tài liệu Bé Thông của KHOÁ (DC §2 H5): chỉ `super_admin`/`academic_admin`. RBAC không phân cấp
 * nên liệt kê đủ cả hai vai trên từng route.
 */
@Controller("courses/:courseId/knowledge-documents")
@UseGuards(AuthGuard, RbacGuard)
export class CourseKnowledgeDocumentsController {
  constructor(private readonly service: KnowledgeDocumentsService) {}

  @Get()
  @Roles("academic_admin", "super_admin")
  async list(
    @Param(new ZodValidationPipe(courseKnowledgeParamsSchema)) params: CourseKnowledgeParams,
  ): Promise<{ success: true; data: KnowledgeDocumentDto[] }> {
    await this.service.assertCourseExists(params.courseId);
    return { success: true, data: await this.service.list(courseTarget(params.courseId)) };
  }

  @Post("upload-url")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.CREATED)
  async createUploadUrl(
    @Param(new ZodValidationPipe(courseKnowledgeParamsSchema)) params: CourseKnowledgeParams,
    @Body(new ZodValidationPipe(createKnowledgeUploadBodySchema)) body: CreateKnowledgeUploadBody,
  ): Promise<{ success: true; data: KnowledgeUploadUrlDto }> {
    await this.service.assertCourseExists(params.courseId);
    const data = await this.service.createUploadUrl(courseTarget(params.courseId), {
      fileName: body.file_name,
      sizeBytes: body.size_bytes,
    });
    return { success: true, data };
  }

  @Post()
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.CREATED)
  async confirm(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(courseKnowledgeParamsSchema)) params: CourseKnowledgeParams,
    @Body(new ZodValidationPipe(confirmKnowledgeUploadBodySchema)) body: ConfirmKnowledgeUploadBody,
  ): Promise<{ success: true; data: KnowledgeDocumentDto }> {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    await this.service.assertCourseExists(params.courseId);
    const data = await this.service.confirmUpload(courseTarget(params.courseId), {
      uploadId: body.upload_id,
      format: body.format,
      title: body.title,
      uploadedBy: BigInt(user.userId),
    });
    return { success: true, data };
  }

  @Get(":docId/download")
  @Roles("academic_admin", "super_admin")
  async download(
    @Param(new ZodValidationPipe(courseKnowledgeDocParamsSchema)) params: CourseKnowledgeDocParams,
  ): Promise<{ success: true; data: KnowledgeDownloadDto }> {
    return { success: true, data: await this.service.signDownload(courseTarget(params.courseId), params.docId) };
  }

  @Delete(":docId")
  @Roles("academic_admin", "super_admin")
  async remove(
    @Param(new ZodValidationPipe(courseKnowledgeDocParamsSchema)) params: CourseKnowledgeDocParams,
  ): Promise<{ success: true; data: { id: string } }> {
    return { success: true, data: await this.service.softDelete(courseTarget(params.courseId), params.docId) };
  }
}
