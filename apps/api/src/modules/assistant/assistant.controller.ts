import { Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Param, Post, UploadedFile, UseGuards, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AssistantService } from "./assistant.service";
import { UsersService } from "../users/users.service";
import { AssistantSessionsService } from "./assistant-sessions.service";
import {
  assistantSessionIdParamSchema,
  type AssistantSessionDetailDto,
  type AssistantSessionSummaryDto,
} from "./dto/assistant-session.dto";
import { sendAssistantMessageBodySchema, sendAssistantMultipartBodySchema } from "./dto/send-message.dto";
import { DOCUMENT_MAX_BYTES } from "./assistant-attachments";
import { ALL_COHORTS_SCOPE, type StaffCohortScope } from "./assistant-staff-tools.repository";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

export function canViewAssistantSession(viewer: ResolvedWebUser, ownerId: string): boolean {
  return viewer.userId === ownerId || viewer.roles.includes("academic_admin") || viewer.roles.includes("super_admin");
}

/** Phạm vi lớp của workspace giảng viên, tính từ vai trò đã xác thực: quản trị học vụ và super admin
 * thấy mọi lớp; trainer/mentor chỉ lớp có `trainer_assignments` của chính họ. */
export function staffCohortScopeFor(user: ResolvedWebUser): StaffCohortScope {
  if (user.roles.includes("academic_admin") || user.roles.includes("super_admin")) return ALL_COHORTS_SCOPE;
  return { kind: "trainer", trainerId: BigInt(user.userId) };
}

/** Contract §2: `proposed_action` luôn `null` ở V1 (0 tool) — kiểu đã khai sẵn cho task sau. */
interface AssistantMessageDto {
  reply: string;
  proposed_action: { kind: "escalate_mentor"; summary: string } | null;
}

/**
 * `POST /v1/me/assistant/messages` (mục 3+5, `.ai/DC-be-thong-web-muc-3-5.md` §2) — Bé Thông trên web.
 *
 * Guard cấp CLASS. Vai trò được khai theo route: gửi/list/xoá là học viên, còn xem một phiên là
 * chủ phiên hoặc staff được DR §7 cho phép.
 * KHÔNG có `CohortResourceGuard` — route này không nhận cohort id nào từ client (Zero Authority).
 */
@Controller("me/assistant")
@UseGuards(AuthGuard, RbacGuard)
export class AssistantController {
  constructor(
    private readonly assistantService: AssistantService,
    private readonly sessionsService: AssistantSessionsService,
    private readonly usersService: UsersService,
  ) {}

  @Post("messages")
  @Roles("student")
  @UseInterceptors(FileInterceptor("file", { limits: { files: 1, fileSize: DOCUMENT_MAX_BYTES } }))
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async sendMessage(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Body() body: unknown,
    @UploadedFile() file?: { buffer: Uint8Array; originalname: string },
  ): Promise<SuccessEnvelope<AssistantMessageDto>> {
    if (!user) {
      // AuthGuard lẽ ra đã chặn — cùng phòng vệ với MeController (route @Public() nhầm sẽ lộ ra
      // ngay dưới dạng 401 thay vì undefined chảy xuống tầng dưới).
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Thiếu session hợp lệ.",
      });
    }

    // Chặn ở API, không chỉ ẩn ô hỏi trên web (`.ai/DC-lop-tat-hoi-be-thong.md` H8).
    const quyen = await this.usersService.quyenHoiBeThong(BigInt(user.userId));
    if (quyen !== "duoc_hoi") {
      throw new HncaException({
        code: "ASSISTANT_NOT_ENABLED",
        message: "Assistant is not enabled for this learner.",
        details: { ly_do: quyen },
      });
    }

    const parsed = (file ? sendAssistantMultipartBodySchema : sendAssistantMessageBodySchema).safeParse(body);
    if (!parsed.success || (!file && !parsed.data.message)) throw new HncaException({ code: "VALIDATION_FAILED", message: "Invalid assistant message." });
    const result = file
      ? await this.assistantService.sendMessage(BigInt(user.userId), parsed.data.message ?? "", "web", undefined, undefined, undefined, undefined, { bytes: file.buffer, fileName: file.originalname })
      : await this.assistantService.sendMessage(BigInt(user.userId), parsed.data.message!, "web");

    return {
      success: true,
      data: { reply: result.reply, proposed_action: result.proposedAction },
    };
  }

  /** Bé Thông trong workspace giảng viên: bộ staff tool chỉ đọc, lọc lớp theo `staffCohortScopeFor`.
   * Không nhận tệp. Lịch sử lưu ở luồng `giang_vien` của chính người hỏi. */
  @Post("staff/messages")
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async sendStaffMessage(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Body() body: unknown,
  ): Promise<SuccessEnvelope<AssistantMessageDto>> {
    const actor = this.requireActor(user);
    const parsed = sendAssistantMessageBodySchema.safeParse(body);
    if (!parsed.success || !parsed.data.message) throw new HncaException({ code: "VALIDATION_FAILED", message: "Invalid assistant message." });
    const result = await this.assistantService.sendMessage(BigInt(actor.userId), parsed.data.message, "web_staff", undefined, undefined, undefined, undefined, undefined, staffCohortScopeFor(actor));
    return { success: true, data: { reply: result.reply, proposed_action: result.proposedAction } };
  }

  @Get("staff/sessions")
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  @Header("Cache-Control", "private, no-store")
  async listStaffSessions(
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<{ sessions: AssistantSessionSummaryDto[] }>> {
    const actorId = this.requireActorId(user);
    return { success: true, data: { sessions: await this.sessionsService.listSessions(actorId, new Date(), "giang_vien") } };
  }

  @Get("staff/sessions/:id")
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  @Header("Cache-Control", "private, no-store")
  async getStaffSession(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param("id") id: string,
  ): Promise<SuccessEnvelope<AssistantSessionDetailDto>> {
    const actorId = this.requireActorId(user);
    if (!assistantSessionIdParamSchema.safeParse(id).success) throw new HncaException({ code: "VALIDATION_FAILED", message: "Invalid assistant session id." });
    return { success: true, data: await this.sessionsService.getSession(actorId, id, new Date(), "giang_vien") };
  }

  @Delete("staff/sessions/:id")
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async deleteStaffSession(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param("id") id: string,
  ): Promise<SuccessEnvelope<{ deleted: true }>> {
    if (!assistantSessionIdParamSchema.safeParse(id).success) throw new HncaException({ code: "VALIDATION_FAILED", message: "Invalid assistant session id." });
    const actorId = this.requireActorId(user);
    await this.sessionsService.removeSession(actorId, id, "giang_vien");
    return { success: true, data: { deleted: true } };
  }

  @Get("sessions")
  @Roles("student")
  @Header("Cache-Control", "private, no-store")
  async listSessions(
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<{ sessions: AssistantSessionSummaryDto[] }>> {
    const actorId = this.requireActorId(user);
    return { success: true, data: { sessions: await this.sessionsService.listSessions(actorId) } };
  }

  @Get("sessions/:id")
  @Roles("student")
  @Header("Cache-Control", "private, no-store")
  async getSession(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param("id") id: string,
  ): Promise<SuccessEnvelope<AssistantSessionDetailDto>> {
    const actor = this.requireActor(user);
    if (!assistantSessionIdParamSchema.safeParse(id).success) throw new HncaException({ code: "VALIDATION_FAILED", message: "Invalid assistant session id." });
    const actorId = BigInt(actor.userId);
    return { success: true, data: await this.sessionsService.getSession(actorId, id) };
  }

  @Get("sessions/users/:userId/:id")
  @Roles("student", "academic_admin", "super_admin")
  @Header("Cache-Control", "private, no-store")
  async getUserSession(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param("userId") ownerId: string,
    @Param("id") id: string,
  ): Promise<SuccessEnvelope<AssistantSessionDetailDto>> {
    const actor = this.requireActor(user);
    if (!/^\d+$/.test(ownerId) || !assistantSessionIdParamSchema.safeParse(id).success || !canViewAssistantSession(actor, ownerId)) throw new HncaException({ code: "FORBIDDEN", message: "Not allowed to view this session." });
    return { success: true, data: await this.sessionsService.getSession(BigInt(ownerId), id) };
  }

  @Delete("sessions/:id")
  @Roles("student")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async deleteSession(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param("id") id: string,
  ): Promise<SuccessEnvelope<{ deleted: true }>> {
    if (!assistantSessionIdParamSchema.safeParse(id).success) throw new HncaException({ code: "VALIDATION_FAILED", message: "Invalid assistant session id." });
    const actorId = this.requireActorId(user);
    await this.sessionsService.removeSession(actorId, id);
    return { success: true, data: { deleted: true } };
  }

  private requireActorId(user: ResolvedWebUser | undefined): bigint {
    return BigInt(this.requireActor(user).userId);
  }

  private requireActor(user: ResolvedWebUser | undefined): ResolvedWebUser {
    if (!user) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Thiếu session hợp lệ." });
    }
    return user;
  }
}
