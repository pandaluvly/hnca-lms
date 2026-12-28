import { randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { R2PreconditionFailedError } from "../storage/r2.client";
import { StorageService } from "../storage/storage.service";
import { KnowledgeDocumentsRepository } from "./knowledge-documents.repository";
import {
  findZipCentralDirectory,
  formatFromFileName,
  isDocxEntryList,
  matchesKnowledgeFormat,
  ZIP_TAIL_BYTES,
  zipEntryNames,
} from "./knowledge-file-signature";
import {
  DOWNLOAD_URL_TTL_SECONDS,
  KNOWLEDGE_FORMAT_MIME,
  MAX_KNOWLEDGE_DOCUMENT_BYTES,
  SIGNATURE_PREFIX_BYTES,
  type KnowledgeDocumentDto,
  type KnowledgeDocumentFormat,
  type KnowledgeDocumentRecord,
  type KnowledgeDownloadDto,
  type KnowledgeTarget,
  type KnowledgeUploadUrlDto,
} from "./knowledge-documents.types";

/** Trần cỡ central directory đọc để kiểm DOCX (DOCX thật chỉ vài KB). */
const MAX_ZIP_CENTRAL_DIRECTORY_BYTES = 1024 * 1024;

/** Content-Type trả khi tải về; TXT/MD luôn là chữ trơn. */
const DOWNLOAD_CONTENT_TYPE: Readonly<Record<KnowledgeDocumentFormat, string>> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
};

const FORMAT_BY_MIME = new Map<string, KnowledgeDocumentFormat>(
  (Object.entries(KNOWLEDGE_FORMAT_MIME) as Array<[KnowledgeDocumentFormat, string]>).map(([f, m]) => [m, f]),
);

function toDto(record: KnowledgeDocumentRecord): KnowledgeDocumentDto {
  return {
    id: record.id.toString(),
    title: record.title,
    format: FORMAT_BY_MIME.get(record.mimeType) ?? null,
    mime_type: record.mimeType,
    size_bytes: Number(record.fileSizeBytes),
    ingest_status: record.ingestStatus,
    ingested_at: record.ingestedAt?.toISOString() ?? null,
    created_at: record.createdAt.toISOString(),
    uploaded_by_name: record.uploadedByName,
    nguon: record.nguon,
    repo_path: record.repoPath,
  };
}

/** Thông điệp 409 hiện nguyên văn cho người quản trị (`.ai/DC-kho-tu-nap-tu-repo.md` D5). */
export const REPO_MANAGED_DELETE_MESSAGE =
  "Không xoá được ở đây vì bài này được nạp tự động từ bộ tài liệu của Bé Thông. Muốn gỡ bài, hãy bỏ bài khỏi bộ tài liệu đó.";
export const REPO_MANAGED_DOWNLOAD_MESSAGE =
  "Bài này được nạp tự động từ bộ tài liệu của Bé Thông nên không có tệp để tải.";

/**
 * Quản trị tài liệu Bé Thông (DC §3.4). Quyền theo phạm vi (H5) do controller + guard kiểm TRƯỚC
 * khi vào đây; service chỉ nhận phạm vi đã được phép và luôn lọc tài liệu theo đúng phạm vi đó,
 * nên id tài liệu của phạm vi khác trả 404.
 *
 * Tải lên hai bước: xin link PUT (key do server sinh từ phạm vi + upload_id), rồi xác nhận — server
 * HEAD R2 lấy cỡ thật và đọc vài KB đầu kiểm chữ ký tệp (H6) trước khi ghi dòng `pending`.
 */
@Injectable()
export class KnowledgeDocumentsService {
  private readonly logger = new Logger(KnowledgeDocumentsService.name);

  constructor(
    private readonly repo: KnowledgeDocumentsRepository,
    private readonly storage: StorageService,
  ) {}

  /** Đoạn đường dẫn của phạm vi trong key R2: `course/<id>`, `cohort/<id>` hoặc `global`. */
  private targetPath(target: KnowledgeTarget): string {
    return target.scope === "global" ? "global" : `${target.scope}/${target.targetId}`;
  }

  /** Key chính thức: chỉ server ghi (CopyObject), không URL nào cấp cho client ghi vào đây. */
  private storageKey(target: KnowledgeTarget, uploadId: string, format: KnowledgeDocumentFormat): string {
    return `knowledge/${this.targetPath(target)}/${uploadId}.${format}`;
  }

  /** Key tạm nhận presigned PUT; bị xoá sau khi xác nhận hoặc từ chối. */
  private stagingKey(target: KnowledgeTarget, uploadId: string, format: KnowledgeDocumentFormat): string {
    return `knowledge-staging/${this.targetPath(target)}/${uploadId}.${format}`;
  }

  async assertCourseExists(courseId: bigint): Promise<void> {
    if (!(await this.repo.courseExists(courseId))) {
      throw new HncaException({ code: "COURSE_NOT_FOUND", message: "Course not found." });
    }
  }

  async getCohortCourse(cohortId: bigint): Promise<{ courseId: bigint; courseTitle: string }> {
    const found = await this.repo.findCohortCourse(cohortId);
    if (!found) throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
    return found;
  }

  async list(target: KnowledgeTarget): Promise<KnowledgeDocumentDto[]> {
    return (await this.repo.listActive(target)).map(toDto);
  }

  async createUploadUrl(
    target: KnowledgeTarget,
    input: { fileName: string; sizeBytes: number },
  ): Promise<KnowledgeUploadUrlDto> {
    const format = formatFromFileName(input.fileName);
    if (!format) {
      throw new HncaException({
        code: "INVALID_MIME_TYPE",
        message: "Only PDF, DOCX, TXT or MD files are accepted.",
      });
    }
    if (input.sizeBytes > MAX_KNOWLEDGE_DOCUMENT_BYTES) {
      throw new HncaException({
        code: "FILE_SIZE_EXCEEDS_LIMIT",
        message: `File size exceeds limit ${MAX_KNOWLEDGE_DOCUMENT_BYTES}.`,
      });
    }
    const uploadId = randomUUID();
    const contentType = KNOWLEDGE_FORMAT_MIME[format];
    const signed = await this.storage.signUploadUrl(this.stagingKey(target, uploadId, format), contentType);
    return {
      upload_id: uploadId,
      upload_url: signed.url,
      content_type: contentType,
      expires_at: signed.expiresAt.toISOString(),
      max_size_bytes: MAX_KNOWLEDGE_DOCUMENT_BYTES,
    };
  }

  /**
   * Kiểm tệp trên key tạm rồi server chép sang key chính thức. Mọi lần đọc và lần chép đều gắn ETag
   * của lần HEAD, nên tệp bị ghi đè giữa chừng làm xác nhận thất bại thay vì lọt bản chưa kiểm. Chép
   * + ghi dòng nằm trong khoá theo key chính thức; key đã có dòng ⇒ không chép đè.
   */
  async confirmUpload(
    target: KnowledgeTarget,
    input: { uploadId: string; format: KnowledgeDocumentFormat; title: string; uploadedBy: bigint },
  ): Promise<KnowledgeDocumentDto> {
    const staging = this.stagingKey(target, input.uploadId, input.format);
    const finalKey = this.storageKey(target, input.uploadId, input.format);
    const head = await this.storage.headObject(staging);
    if (!head || !head.etag) throw this.notOnStorage();
    const etag = head.etag;
    if (head.sizeBytes <= 0 || head.sizeBytes > MAX_KNOWLEDGE_DOCUMENT_BYTES) {
      await this.discardObject(staging);
      throw new HncaException({
        code: "FILE_SIZE_EXCEEDS_LIMIT",
        message: `File size must be between 1 and ${MAX_KNOWLEDGE_DOCUMENT_BYTES} bytes.`,
      });
    }

    let accepted: boolean;
    try {
      accepted = await this.contentMatches(staging, etag, head.sizeBytes, input.format);
    } catch (err) {
      if (err instanceof R2PreconditionFailedError) throw this.notOnStorage();
      throw err;
    }
    if (!accepted) {
      await this.discardObject(staging);
      throw new HncaException({
        code: "INVALID_MIME_TYPE",
        message: "File content does not match an accepted document format.",
      });
    }

    let created;
    try {
      created = await this.repo.insertPending(
        {
          target,
          title: input.title,
          storageKey: finalKey,
          mimeType: KNOWLEDGE_FORMAT_MIME[input.format],
          fileSizeBytes: head.sizeBytes,
          uploadedBy: input.uploadedBy,
        },
        async () => {
          if ((await this.storage.copyObjectIfMatch(staging, finalKey, etag)) === null) throw this.notOnStorage();
        },
      );
    } catch (err) {
      if (err instanceof R2PreconditionFailedError) throw this.notOnStorage();
      throw err;
    }
    if (!created) {
      throw new HncaException({
        code: "ATTEMPT_ALREADY_ATTACHED",
        message: "This upload has already been confirmed.",
      });
    }
    await this.discardObject(staging);
    return toDto(created);
  }

  /** Nội dung phiên bản `etag` của `key` có đúng định dạng khai không (H6). */
  private async contentMatches(
    key: string,
    etag: string,
    sizeBytes: number,
    format: KnowledgeDocumentFormat,
  ): Promise<boolean> {
    const prefix = await this.storage.readObjectRange(key, { start: 0, end: SIGNATURE_PREFIX_BYTES - 1 }, etag);
    if (!prefix) return false;
    const head = prefix.subarray(0, SIGNATURE_PREFIX_BYTES);
    if (!matchesKnowledgeFormat(head, format, { complete: sizeBytes <= head.length })) return false;
    if (format !== "docx") return true;

    const tail = await this.storage.readObjectRange(key, { suffix: Math.min(sizeBytes, ZIP_TAIL_BYTES) }, etag);
    if (!tail) return false;
    const cd = findZipCentralDirectory(tail, sizeBytes);
    if (!cd || cd.size > MAX_ZIP_CENTRAL_DIRECTORY_BYTES) return false;
    const cdBytes = await this.storage.readObjectRange(key, { start: cd.offset, end: cd.offset + cd.size - 1 }, etag);
    if (!cdBytes || cdBytes.length !== cd.size) return false;
    const names = zipEntryNames(cdBytes, cd.entries);
    return names !== null && isDocxEntryList(names);
  }

  private notOnStorage(): HncaException {
    return new HncaException({
      code: "UPLOAD_INTENT_UNVERIFIED",
      message: "Uploaded file was not found on storage or changed during verification.",
    });
  }

  async signDownload(target: KnowledgeTarget, documentId: bigint): Promise<KnowledgeDownloadDto> {
    const found = await this.repo.findStorageKey(target, documentId);
    if (!found) throw new HncaException({ code: "NOT_FOUND", message: "Document not found." });
    if (found.nguon === "repo" || found.storageKey === null) {
      throw new HncaException({ code: "KNOWLEDGE_DOCUMENT_REPO_MANAGED", message: REPO_MANAGED_DOWNLOAD_MESSAGE });
    }
    const format = FORMAT_BY_MIME.get(found.mimeType);
    if (!format) throw new HncaException({ code: "NOT_FOUND", message: "Document not found." });
    // Header phản hồi ép cố định theo loại đã kiểm: trình duyệt luôn tải về, không render.
    const url = await this.storage.signDownloadUrl(found.storageKey, DOWNLOAD_URL_TTL_SECONDS, {
      contentType: DOWNLOAD_CONTENT_TYPE[format],
      contentDisposition: `attachment; filename="tai-lieu-${documentId}.${format}"`,
    });
    return { url, expires_at: new Date(Date.now() + DOWNLOAD_URL_TTL_SECONDS * 1000).toISOString() };
  }

  async softDelete(target: KnowledgeTarget, documentId: bigint): Promise<{ id: string }> {
    const affected = await this.repo.softDelete(target, documentId);
    if (affected !== 1) {
      if ((await this.repo.findSource(target, documentId)) === "repo") {
        throw new HncaException({ code: "KNOWLEDGE_DOCUMENT_REPO_MANAGED", message: REPO_MANAGED_DELETE_MESSAGE });
      }
      throw new HncaException({ code: "NOT_FOUND", message: "Document not found." });
    }
    return { id: documentId.toString() };
  }

  /** Tệp bị từ chối không nên nằm lại trên R2; xoá hỏng thì chỉ ghi log, lỗi trả người dùng giữ nguyên. */
  private async discardObject(key: string): Promise<void> {
    try {
      await this.storage.deleteObjects([key]);
    } catch {
      this.logger.warn("knowledge-documents: không xoá được tệp bị từ chối trên R2");
    }
  }
}
