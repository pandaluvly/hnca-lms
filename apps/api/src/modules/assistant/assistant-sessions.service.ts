import { Injectable, Logger } from "@nestjs/common";
import { HncaException } from "../../common/exceptions/hnca.exception";
import {
  ASSISTANT_CONTEXT_WINDOW_MS,
  ASSISTANT_SESSION_LIST_LIMIT,
  ASSISTANT_SESSION_PREVIEW_CHARS,
} from "./assistant.constants";
import { AssistantTurnsRepository, type PersonalPhamVi } from "./assistant-turns.repository";
import { R2Client } from "../storage/r2.client";
import type {
  AssistantSessionDetailDto,
  AssistantSessionSummaryDto,
} from "./dto/assistant-session.dto";

const ATTACHMENT_URL_TTL_SECONDS = 15 * 60;

function notFound(): HncaException {
  return new HncaException({ code: "NOT_FOUND", message: "Assistant session not found." });
}

function preview(text: string): string {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  return chars.length <= ASSISTANT_SESSION_PREVIEW_CHARS
    ? chars.join("")
    : `${chars.slice(0, ASSISTANT_SESSION_PREVIEW_CHARS - 1).join("")}…`;
}

/**
 * Xem lại và xoá phiên hội thoại của CHÍNH người dùng trong một luồng một-người: `rieng` (học viên,
 * chung web + Zalo riêng) hoặc `giang_vien` (workspace giảng viên trên web). Actor chỉ đến từ session;
 * phiên của người khác, của nhóm, của luồng kia hay không tồn tại đều là `404 NOT_FOUND` như nhau.
 */
@Injectable()
export class AssistantSessionsService {
  private readonly logger = new Logger(AssistantSessionsService.name);

  constructor(
    private readonly turns: AssistantTurnsRepository,
    private readonly r2: R2Client,
  ) {}

  async listSessions(userId: bigint, now: Date = new Date(), phamVi: PersonalPhamVi = "rieng"): Promise<AssistantSessionSummaryDto[]> {
    const rows = await this.turns.listPrivateSessions(userId, ASSISTANT_SESSION_LIST_LIMIT, {}, phamVi);
    const cutoff = now.getTime() - ASSISTANT_CONTEXT_WINDOW_MS;
    return rows.map((row) => ({
      id: row.phienId,
      started_at: row.startedAt.toISOString(),
      last_at: row.lastAt.toISOString(),
      is_current: row.lastAt.getTime() > cutoff,
      first_question: preview(row.firstQuestion),
    }));
  }

  async getSession(userId: bigint, sessionId: string, now: Date = new Date(), phamVi: PersonalPhamVi = "rieng"): Promise<AssistantSessionDetailDto> {
    const rows = await this.turns.findPrivateSessionTurns(userId, sessionId, {}, phamVi);
    const first = rows[0];
    const last = rows.at(-1);
    if (!first || !last) throw notFound();
    return {
      id: sessionId,
      started_at: first.createdAt.toISOString(),
      last_at: last.createdAt.toISOString(),
      is_current: last.createdAt.getTime() > now.getTime() - ASSISTANT_CONTEXT_WINDOW_MS,
      turns: await Promise.all(rows.map(async (row) => ({
        role: row.vai === "hoc_vien" ? "user" : "assistant",
        content: row.noiDung,
        channel: row.kenh,
        created_at: row.createdAt.toISOString(),
        ...(row.tepKey && row.tepMime && row.tepTen ? {
          tep: {
            ten: row.tepTen,
            mime: row.tepMime,
            url: await this.r2.createPresignedGetUrl({ storageKey: row.tepKey, expiresInSeconds: ATTACHMENT_URL_TTL_SECONDS }),
            expires_at: new Date(now.getTime() + ATTACHMENT_URL_TTL_SECONDS * 1000).toISOString(),
          },
        } : {}),
      }))),
    };
  }

  async removeSession(userId: bigint, sessionId: string, phamVi: PersonalPhamVi = "rieng"): Promise<void> {
    const deletedKeys = await this.turns.deletePrivateSession(userId, sessionId, phamVi);
    if (deletedKeys === null) throw notFound();
    if (deletedKeys.length === 0) return;
    try {
      const succeeded = await this.r2.deleteAssistantAttachmentObjects(deletedKeys);
      await this.turns.removeAttachmentDeleteOutboxKeys(succeeded);
      if (succeeded.length !== deletedKeys.length) {
        this.logger.error({ reason: "ASSISTANT_SESSION_ATTACHMENT_DELETE_INCOMPLETE" });
      }
    } catch {
      this.logger.error({ reason: "ASSISTANT_SESSION_ATTACHMENT_DELETE_FAILED" });
    }
  }
}
