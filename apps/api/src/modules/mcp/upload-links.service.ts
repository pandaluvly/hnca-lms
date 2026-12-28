import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomBytes } from "node:crypto";
import type { EnvConfig } from "../../common/config/env.schema";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { sha256Hex } from "../../common/utils/crypto.util";
import { StorageService } from "../storage/storage.service";
import { SubmissionsService } from "../submissions/submissions.service";
import { UploadLinksRepository } from "./upload-links.repository";

/** Trang web nhận link — `apps/web/app/nop-file/page.tsx`. Token đi trong `?t=`. */
export const UPLOAD_LINK_PAGE_PATH = "/nop-file";
/** Hạn dùng của một link tải file. */
export const UPLOAD_LINK_TTL_SECONDS = 30 * 60;
/** Số vé upload tối đa `my_pending_uploads` xét trong một lần gọi. */
export const PENDING_UPLOADS_LIMIT = 20;

export interface UploadLinkDto {
  url: string;
  expires_at: string;
  assignment_id: string;
  cohort_id: string;
}

export interface UploadLinkInfoDto {
  assignment: { id: string; title: string };
  cohort: { id: string; code: string; title: string };
  expires_at: string;
}

export interface PendingUploadDto {
  upload_id: string;
  assignment_id: string;
  cohort_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
  expires_at: string;
}

const INVALID_LINK = () =>
  new HncaException({
    code: "INVALID_OR_EXPIRED_TOKEN",
    message: "Link tải file không còn dùng được. Hãy nhờ trợ lý AI tạo link mới.",
  });

/**
 * Nộp file từ client MCP (`.ai/DR-programs-va-mcp.md` D3b). Client MCP không gửi được byte file,
 * nên file đi qua trình duyệt:
 *  1. tool `create_submission_upload_link` ⇒ `createLink`: qua cổng mở bài của đường xin vé upload
 *     (`SubmissionsService.resolveOpenAssignmentAccess`), cấp link `/nop-file?t=<token>` dùng một
 *     lần, hạn 30 phút, gắn với chính học viên, bài và lớp đó;
 *  2. trang `/nop-file` (phiên cookie của CHÍNH học viên đó) ⇒ `describeLink` rồi
 *     `createUploadIntentFromLink`: xin vé qua `SubmissionsService.createUploadIntentForMyAssignment`
 *     — cùng cổng, cùng giới hạn MIME/dung lượng, cùng presigned PUT R2 như trang bài tập;
 *  3. tool `my_pending_uploads` ⇒ `listVerifiedPendingUploads`: vé chưa gắn bài nộp mà file thật đã
 *     có trên R2 (cùng bước xác nhận của lúc nộp, `verifyUploadedFileOnStorage`);
 *  4. tool `submit_assignment` nộp bằng `uploadIds` qua đường nộp bài chung.
 *
 * Chỉ băm SHA-256 của token được lưu. Token sai, của người khác, đã dùng hay hết hạn đều trả cùng
 * một lỗi `INVALID_OR_EXPIRED_TOKEN`.
 */
@Injectable()
export class UploadLinksService {
  constructor(
    private readonly repo: UploadLinksRepository,
    private readonly submissions: SubmissionsService,
    private readonly storage: StorageService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async createLink(
    userId: bigint,
    assignmentId: bigint,
    cohortId: bigint | null,
  ): Promise<UploadLinkDto> {
    const { enrollment } = await this.submissions.resolveOpenAssignmentAccess(
      userId,
      assignmentId,
      cohortId,
      {},
    );
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + UPLOAD_LINK_TTL_SECONDS * 1000);
    await this.repo.insert({
      tokenHash: sha256Hex(token),
      userId,
      assignmentId,
      cohortId: enrollment.cohortId,
      expiresAt,
    });
    const url = new URL(UPLOAD_LINK_PAGE_PATH, this.config.get("HNCA_WEB_BASE_URL", { infer: true }));
    url.searchParams.set("t", token);
    return {
      url: url.href,
      expires_at: expiresAt.toISOString(),
      assignment_id: assignmentId.toString(),
      cohort_id: enrollment.cohortId.toString(),
    };
  }

  async describeLink(userId: bigint, token: string): Promise<UploadLinkInfoDto> {
    const link = await this.repo.findUsable(sha256Hex(token), userId);
    if (!link) throw INVALID_LINK();
    return {
      assignment: { id: link.assignmentId.toString(), title: link.assignmentTitle },
      cohort: { id: link.cohortId.toString(), code: link.cohortCode, title: link.cohortTitle },
      expires_at: link.expiresAt.toISOString(),
    };
  }

  /**
   * Đổi link lấy MỘT vé upload. Vé được xin TRƯỚC khi đánh dấu link đã dùng, nên lỗi của cổng
   * (MIME, dung lượng, hết lượt nộp…) không đốt link. Hai lượt song song: cả hai có thể tạo vé,
   * nhưng chỉ lượt thắng `markUsed` nhận URL tải lên; vé của lượt thua không bao giờ được trả ra
   * và hết hạn như mọi vé bỏ dở.
   */
  async createUploadIntentFromLink(
    userId: bigint,
    token: string,
    file: { fileName: string; mimeType: string; fileSizeBytes: number },
  ): Promise<{ uploadId: string; uploadUrl: string; expiresAt: Date }> {
    const link = await this.repo.findUsable(sha256Hex(token), userId);
    if (!link) throw INVALID_LINK();
    const intent = await this.submissions.createUploadIntentForMyAssignment(
      userId,
      link.assignmentId,
      link.cohortId,
      file,
    );
    const claimed = await this.repo.markUsed(link.id, userId);
    if (claimed !== 1) throw INVALID_LINK();
    return { uploadId: intent.uploadId, uploadUrl: intent.uploadUrl, expiresAt: intent.expiresAt };
  }

  /**
   * Vé upload của học viên chưa gắn bài nộp, còn hạn, và file thật đã có trên R2 đúng dung lượng/
   * MIME đã khai. Vé chưa tải file lên (hoặc file sai) bị bỏ qua; R2 không trả lời được ⇒ lỗi
   * `UPSTREAM_UNAVAILABLE` của bước xác nhận, không đoán.
   */
  async listVerifiedPendingUploads(
    userId: bigint,
    assignmentId: bigint | null,
  ): Promise<PendingUploadDto[]> {
    const rows = await this.storage.listOpenUploadsForUser(userId, assignmentId, PENDING_UPLOADS_LIMIT);
    const verified: PendingUploadDto[] = [];
    for (const row of rows) {
      try {
        await this.submissions.verifyUploadedFileOnStorage(row);
      } catch (err) {
        if (err instanceof HncaException && err.code === "FILE_NOT_VERIFIED_ON_STORAGE") continue;
        throw err;
      }
      verified.push({
        upload_id: row.uploadId,
        assignment_id: row.assignmentId.toString(),
        cohort_id: row.cohortId.toString(),
        file_name: row.fileName,
        mime_type: row.expectedMime,
        size_bytes: Number(row.expectedSizeBytes),
        created_at: row.createdAt.toISOString(),
        expires_at: row.expiresAt.toISOString(),
      });
    }
    return verified;
  }
}
