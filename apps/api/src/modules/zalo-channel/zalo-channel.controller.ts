import { Body, Controller, Header, HttpCode, HttpStatus, Logger, Post, UseGuards } from "@nestjs/common";
import { ZaloServiceKeyGuard } from "../../common/guards/zalo-service-key.guard";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { AssistantService } from "../assistant/assistant.service";
import { fetchZaloPhoto, type AssistantAttachmentInput } from "../assistant/assistant-attachments";
import { deriveTenGoi } from "../assistant/assistant-learner";
import { ASSISTANT_DISABLED_COPY, cachGoi } from "@hnca/assistant";
import { UsersService } from "../users/users.service";
import { ZaloLinkService } from "../zalo-link/zalo-link.service";
import { STAFF_ROLES, type KenhBaoTatHoi, type QuyenHoiBeThong } from "../users/users.types";
import { sendZaloAssistantMessageBodySchema, zaloUnsupportedFileBodySchema, type SendZaloAssistantMessageBody, type ZaloUnsupportedFileBody } from "./dto/send-zalo-message.dto";
import {
  sendZaloGroupAssistantMessageBodySchema,
  type SendZaloGroupAssistantMessageBody,
} from "./dto/send-zalo-group-message.dto";

const ZALO_STAFF_ROLES: ReadonlySet<string> = new Set(STAFF_ROLES);

/** Zalo gửi `message.unsupported.received` cho mọi loại tin bot không đọc được và không nói đó là loại gì. */
const UNSUPPORTED_MESSAGE_REPLY_NOT_LINKED =
  "Em chưa đọc được loại tin này trên Zalo (tệp, danh thiếp…). Để liên kết, anh/chị gõ số điện thoại đã đăng ký học với HNCA, ví dụ 0901234567. Nếu anh/chị muốn gửi tệp, vui lòng gửi qua Bé Thông trên web giúp em nhé.";
const UNSUPPORTED_MESSAGE_REPLY_LINKED =
  "Em chưa đọc được loại tin này trên Zalo (tệp, danh thiếp…). Anh/chị gõ nội dung bằng chữ, hoặc gửi tệp qua Bé Thông trên web giúp em nhé.";

type AssistantReplyData = { reply: string; proposed_action: { kind: "escalate_mentor"; summary: string } | null };
/** Người hỏi không được hỏi Bé Thông: `reply` là câu báo cố định, hoặc `null` khi phải im. */
type AssistantDisabledData = { reply: string | null; proposed_action: null; assistant_disabled: true };

@Controller("channels/zalo/assistant")
@UseGuards(ZaloServiceKeyGuard)
export class ZaloChannelController {
  private readonly logger = new Logger(ZaloChannelController.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly assistantService: AssistantService,
    private readonly zaloLinkService: ZaloLinkService,
  ) {}

  @Post("messages")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async sendMessage(
    @Body(new ZodValidationPipe(sendZaloAssistantMessageBodySchema)) body: SendZaloAssistantMessageBody,
  ): Promise<{ success: true; data: AssistantReplyData | AssistantDisabledData }> {
    const resolved = await this.usersService.resolveZaloActor(body.zalo_user_id);
    if (resolved.status !== "ok") {
      throw new HncaException({ code: "ZALO_NOT_LINKED", message: "Zalo account is not linked to an eligible student." });
    }
    const quyen = await this.usersService.quyenHoiBeThong(BigInt(resolved.actor.userId));
    if (quyen !== "duoc_hoi") return this.assistantDisabled("zalo_1_1", resolved.actor.userId, quyen);
    return this.sendResolvedMessage(
      BigInt(resolved.actor.userId),
      body.message ?? "Mô tả ảnh này và hỏi mình cần giúp gì",
      "zalo",
      undefined,
      cachGoi(resolved.actor.danhXung, deriveTenGoi(resolved.actor.hoTen)),
      undefined,
      { isStaff: resolved.actor.roles.some((role) => ZALO_STAFF_ROLES.has(role)), includeLearnerTools: resolved.actor.roles.includes("student") },
      await this.attachment(body.image_url),
    );
  }

  @Post("group-messages")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async sendGroupMessage(
    @Body(new ZodValidationPipe(sendZaloGroupAssistantMessageBodySchema)) body: SendZaloGroupAssistantMessageBody,
  ): Promise<{ success: true; data: AssistantReplyData | AssistantDisabledData }> {
    const cohortId = await this.usersService.findZaloGroupCohort(body.zalo_chat_id);
    const staffGroup = cohortId === null && await this.usersService.isActiveZaloStaffGroup(body.zalo_chat_id);
    if (cohortId === null && !staffGroup) throw new HncaException({ code: "ZALO_GROUP_NOT_ASSIGNED", message: "Zalo group is not assigned to a cohort." });
    const resolved = staffGroup ? await this.usersService.resolveZaloStaffActor(body.zalo_user_id) : await this.usersService.resolveZaloGroupActor(body.zalo_user_id, cohortId!);
    if (resolved.status !== "ok") {
      throw new HncaException({ code: "ZALO_GROUP_NOT_MEMBER", message: "Zalo account is not a member of this cohort." });
    }
    // Nhóm lớp xét cờ của CHÍNH lớp đó, không xét lớp khác của người hỏi. Staff/giảng viên vẫn được AI
    // trả lời và không giành chỗ câu báo của nhóm.
    if (!staffGroup && !resolved.actor.roles.some((role) => ZALO_STAFF_ROLES.has(role))) {
      const trangThaiLop = await this.usersService.lopConHoiDuoc(cohortId!);
      if (trangThaiLop !== "duoc_hoi") return this.assistantDisabled("zalo_nhom", body.zalo_chat_id, trangThaiLop);
    }
    return this.sendResolvedMessage(BigInt(resolved.actor.userId), body.message ?? "Mô tả ảnh này và hỏi mình cần giúp gì", staffGroup ? "zalo_staff_group" : "zalo_group", cohortId ?? undefined, cachGoi(resolved.actor.danhXung, deriveTenGoi(resolved.actor.hoTen)), staffGroup ? body.zalo_chat_id : undefined, undefined, await this.attachment(body.image_url));
  }

  @Post("unsupported-file")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async unsupportedFile(@Body(new ZodValidationPipe(zaloUnsupportedFileBodySchema)) body: ZaloUnsupportedFileBody): Promise<{ success: true; data: { reply: string; proposed_action: null } }> {
    const linked = await this.zaloLinkService.hasActiveLink(body.zalo_user_id);
    return { success: true, data: { reply: linked ? UNSUPPORTED_MESSAGE_REPLY_LINKED : UNSUPPORTED_MESSAGE_REPLY_NOT_LINKED, proposed_action: null } };
  }

  /**
   * Không gọi AI. Giành chỗ câu báo (một câu ghi nguyên tử): giành được ⇒ trả câu cố định theo lý
   * do; không giành được ⇒ `reply: null` (bot im). Ghi chốt lỗi ⇒ im và log enum. Gửi hỏng sau khi
   * giành không trả chỗ.
   */
  private async assistantDisabled(
    kenh: KenhBaoTatHoi,
    khoa: string,
    lyDo: Exclude<QuyenHoiBeThong, "duoc_hoi">,
  ): Promise<{ success: true; data: AssistantDisabledData }> {
    let duocBao: boolean;
    try {
      duocBao = await this.usersService.giuChoBaoTatHoi(kenh, khoa);
    } catch {
      this.logger.warn("assistant_disabled_claim_failed");
      duocBao = false;
    }
    return {
      success: true,
      data: { reply: duocBao ? ASSISTANT_DISABLED_COPY[lyDo] : null, proposed_action: null, assistant_disabled: true },
    };
  }

  private async sendResolvedMessage(
    userId: bigint,
    message: string,
    channel: "zalo" | "zalo_group" | "zalo_staff_group",
    cohortId: bigint | undefined,
    cachGoiDaTinh: string,
    zaloChatId?: string,
    zaloPrivateOptions?: { isStaff: boolean; includeLearnerTools: boolean },
    attachment?: AssistantAttachmentInput,
  ): Promise<{ success: true; data: { reply: string; proposed_action: { kind: "escalate_mentor"; summary: string } | null } }> {
    try {
      const result = channel === "zalo_group" || channel === "zalo_staff_group"
        ? attachment
          ? await this.assistantService.sendMessage(userId, message, channel, new Date(), cohortId, zaloChatId, undefined, attachment)
          : await this.assistantService.sendMessage(userId, message, channel, new Date(), cohortId, zaloChatId)
        : zaloPrivateOptions?.isStaff
          ? await this.assistantService.sendMessage(userId, message, channel, new Date(), undefined, undefined, zaloPrivateOptions, attachment)
          : attachment ? await this.assistantService.sendMessage(userId, message, channel, new Date(), undefined, undefined, undefined, attachment) : await this.assistantService.sendMessage(userId, message, channel);
      return { success: true, data: { reply: result.reply, proposed_action: result.proposedAction } };
    } catch (error) {
      if (error instanceof HncaException && (error.code === "ASSISTANT_USER_DAILY_LIMIT" || error.code === "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED" || error.code === "ASSISTANT_UPSTREAM_ERROR")) {
        throw new HncaException({ code: error.code, message: error.message, details: { cach_goi: cachGoiDaTinh } });
      }
      throw error;
    }
  }

  private async attachment(url: string | undefined): Promise<AssistantAttachmentInput | undefined> {
    return url ? { bytes: await fetchZaloPhoto(url), fileName: "zalo-anh" } : undefined;
  }
}
