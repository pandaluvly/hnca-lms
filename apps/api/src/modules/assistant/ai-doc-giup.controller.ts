import { Controller, Header, HttpCode, HttpStatus, Param, Post, UseGuards } from "@nestjs/common";
import type { AiDocGiupResult } from "@hnca/assistant";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { submissionIdParamSchema, type SubmissionIdParam } from "../submissions/dto/submission-id.param";
import { AiDocGiupService } from "./ai-doc-giup.service";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

/**
 * `POST /v1/submissions/:id/ai-doc-giup` (`.ai/DC-ai-ho-tro-kiem-bai.md`) — bản soi bài cho
 * trainer/mentor được gán lớp. Cùng vai trò với `POST /v1/submissions/:id/review`; quản trị không có
 * vai trò trainer/mentor thì không gọi được. Không nhận body: mọi thứ gửi AI đọc từ chính bài nộp.
 */
@Controller("submissions")
@UseGuards(AuthGuard, RbacGuard)
export class AiDocGiupController {
  constructor(private readonly aiDocGiup: AiDocGiupService) {}

  @Post(":id/ai-doc-giup")
  @Roles("trainer", "mentor")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async read(
    @Param(new ZodValidationPipe(submissionIdParamSchema)) params: SubmissionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<AiDocGiupResult>> {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Thiếu session hợp lệ." });
    return { success: true, data: await this.aiDocGiup.read(BigInt(params.id), BigInt(user.userId)) };
  }
}
