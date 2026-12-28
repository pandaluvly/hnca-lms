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
  createKnowledgeUploadBodySchema,
  globalKnowledgeDocParamsSchema,
  type ConfirmKnowledgeUploadBody,
  type CreateKnowledgeUploadBody,
  type GlobalKnowledgeDocParams,
} from "./dto/knowledge-documents.dto";
import { KnowledgeDocumentsService } from "./knowledge-documents.service";
import type {
  KnowledgeDocumentDto,
  KnowledgeDownloadDto,
  KnowledgeTarget,
  KnowledgeUploadUrlDto,
} from "./knowledge-documents.types";

const GLOBAL: KnowledgeTarget = { scope: "global" };

/**
 * Tài liệu "kiến thức chung" cho mọi khoá (`.ai/DC-tai-lieu-kien-thuc-chung.md`): chỉ
 * `super_admin`/`academic_admin`. Cùng luồng hai bước và kiểm chữ ký tệp như tài liệu khoá.
 */
@Controller("admin/knowledge-documents")
@UseGuards(AuthGuard, RbacGuard)
export class GlobalKnowledgeDocumentsController {
  constructor(private readonly service: KnowledgeDocumentsService) {}

  @Get()
  @Roles("academic_admin", "super_admin")
  async list(): Promise<{ success: true; data: KnowledgeDocumentDto[] }> {
    return { success: true, data: await this.service.list(GLOBAL) };
  }

  @Post("upload-url")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.CREATED)
  async createUploadUrl(
    @Body(new ZodValidationPipe(createKnowledgeUploadBodySchema)) body: CreateKnowledgeUploadBody,
  ): Promise<{ success: true; data: KnowledgeUploadUrlDto }> {
    const data = await this.service.createUploadUrl(GLOBAL, { fileName: body.file_name, sizeBytes: body.size_bytes });
    return { success: true, data };
  }

  @Post()
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.CREATED)
  async confirm(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Body(new ZodValidationPipe(confirmKnowledgeUploadBodySchema)) body: ConfirmKnowledgeUploadBody,
  ): Promise<{ success: true; data: KnowledgeDocumentDto }> {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    const data = await this.service.confirmUpload(GLOBAL, {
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
    @Param(new ZodValidationPipe(globalKnowledgeDocParamsSchema)) params: GlobalKnowledgeDocParams,
  ): Promise<{ success: true; data: KnowledgeDownloadDto }> {
    return { success: true, data: await this.service.signDownload(GLOBAL, params.docId) };
  }

  @Delete(":docId")
  @Roles("academic_admin", "super_admin")
  async remove(
    @Param(new ZodValidationPipe(globalKnowledgeDocParamsSchema)) params: GlobalKnowledgeDocParams,
  ): Promise<{ success: true; data: { id: string } }> {
    return { success: true, data: await this.service.softDelete(GLOBAL, params.docId) };
  }
}
