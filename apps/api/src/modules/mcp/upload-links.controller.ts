import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { createUploadIntentBodySchema } from "../me/dto/create-upload-intent.dto";
import { UploadLinksService, type UploadLinkInfoDto } from "./upload-links.service";

/** Token do `UploadLinksService.createLink` sinh: 32 byte ngẫu nhiên, base64url. */
const uploadLinkTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, "invalid upload link token");

const inspectUploadLinkBodySchema = z.object({ token: uploadLinkTokenSchema }).strict();
type InspectUploadLinkBody = z.infer<typeof inspectUploadLinkBodySchema>;

const uploadLinkIntentBodySchema = createUploadIntentBodySchema
  .omit({ cohort_id: true })
  .extend({ token: uploadLinkTokenSchema })
  .strict();
type UploadLinkIntentBody = z.infer<typeof uploadLinkIntentBodySchema>;

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

/**
 * Hai route trang `/nop-file` gọi (`.ai/DR-programs-va-mcp.md` D3b) — đi bằng phiên cookie như mọi
 * route `/v1/me/*`, `@Roles("student")`. Token nằm trong body (không trên URL) để không vào log
 * truy cập. Token chỉ khớp link của chính actor trong phiên (`UploadLinksService`).
 */
@Controller("me/upload-links")
@UseGuards(AuthGuard, RbacGuard)
export class UploadLinksController {
  constructor(private readonly uploadLinks: UploadLinksService) {}

  /** `POST /v1/me/upload-links/inspect` — link còn dùng được ⇒ bài và lớp nó trỏ tới. */
  @Post("inspect")
  @Roles("student")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async inspect(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Body(new ZodValidationPipe(inspectUploadLinkBodySchema)) body: InspectUploadLinkBody,
  ): Promise<SuccessEnvelope<UploadLinkInfoDto>> {
    const actor = requireUser(user);
    return { success: true, data: await this.uploadLinks.describeLink(BigInt(actor.userId), body.token) };
  }

  /**
   * `POST /v1/me/upload-links/upload-intents` — đổi link lấy một vé upload (presigned PUT R2), cùng
   * shape response với `POST /v1/me/assignments/:id/upload-intents`. Link chỉ đổi được một lần.
   */
  @Post("upload-intents")
  @Roles("student")
  @HttpCode(HttpStatus.CREATED)
  @Header("Cache-Control", "private, no-store")
  async createUploadIntent(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Body(new ZodValidationPipe(uploadLinkIntentBodySchema)) body: UploadLinkIntentBody,
  ): Promise<SuccessEnvelope<{ upload_id: string; upload_url: string; expires_at: string }>> {
    const actor = requireUser(user);
    const intent = await this.uploadLinks.createUploadIntentFromLink(BigInt(actor.userId), body.token, {
      fileName: body.file_name,
      mimeType: body.mime_type,
      fileSizeBytes: body.size_bytes,
    });
    return {
      success: true,
      data: {
        upload_id: intent.uploadId,
        upload_url: intent.uploadUrl,
        expires_at: intent.expiresAt.toISOString(),
      },
    };
  }
}

function requireUser(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) {
    throw new HncaException({ code: "UNAUTHORIZED", message: "Thiếu session hợp lệ." });
  }
  return user;
}
