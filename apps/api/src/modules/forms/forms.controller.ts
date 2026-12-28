import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { Request } from "express";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import {
  formAssignmentIdParamSchema,
  type FormAssignmentIdParam,
} from "./dto/form-assignment-id.param";
import {
  submitFormResponseBodySchema,
  type SubmitFormResponseBody,
} from "./dto/submit-form-response.dto";
import { FormsService } from "./forms.service";
import type { SubmitFormResponseResponseDto } from "./form.types";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

/**
 * `FormsModule` command surface — SPEC-api §14, dòng
 * `POST /v1/forms/:id/responses` (Actor "Public / Student" — xem docstring
 * `FormsService.submitFormResponse`). KHÔNG `@Public()` (vẫn qua
 * `AuthGuard`), KHÔNG `@Roles(...)` (không giới hạn role cụ thể — mọi actor
 * đã đăng nhập đều gọi được, `RbacGuard` tự cho qua khi route không có
 * metadata role).
 */
@Controller()
@UseGuards(AuthGuard, RbacGuard)
export class FormsController {
  constructor(private readonly formsService: FormsService) {}

  @Post("forms/:id/responses")
  @HttpCode(HttpStatus.OK)
  async submitResponse(
    @Param(new ZodValidationPipe(formAssignmentIdParamSchema))
    params: FormAssignmentIdParam,
    @Body(new ZodValidationPipe(submitFormResponseBodySchema))
    body: SubmitFormResponseBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<SubmitFormResponseResponseDto>> {
    // Phòng vệ kiểu: route đi qua `AuthGuard` (không `@Public()`) nên
    // `req.user` LUÔN được set trước khi tới đây — cùng pattern
    // `SubmissionsController` (B10), không phải nhánh nghiệp vụ thật.
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const data = await this.formsService.submitFormResponse(
      BigInt(params.id),
      BigInt(user.userId),
      {
        answers: body.answers.map((a) => ({
          questionId: BigInt(a.questionId),
          value: a.value,
        })),
      },
      req.correlationId,
    );
    return { success: true, data };
  }
}
