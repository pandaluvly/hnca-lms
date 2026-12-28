import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { KnowledgeDocumentsRepository } from "../knowledge-documents/knowledge-documents.repository";
import type {
  KnowledgeDocumentScope,
  KnowledgeReadScope,
  ReadableKnowledgeDocument,
} from "../knowledge-documents/knowledge-documents.types";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { RagQueryService } from "../rag/rag-query.service";
import { R2Client } from "../storage/r2.client";
import { UsersService } from "../users/users.service";
import { describeErrorSafely } from "./assistant.logging";
import { staffCohortScopeFor } from "./assistant.controller";
import { AssistantStaffToolsRepository } from "./assistant-staff-tools.repository";
import { searchLearnerKnowledge, searchStaffKnowledge } from "./assistant.tools";

/** D4: nội dung trả về cắt ở số ký tự này. */
export const KNOWLEDGE_DOCUMENT_MAX_CHARS = 200_000;
/** D4: tối đa số tài liệu liệt kê khi tên khớp nhiều. */
export const KNOWLEDGE_DOCUMENT_AMBIGUOUS_LIMIT = 20;

const TEXT_MIME_TYPES: ReadonlySet<string> = new Set(["text/markdown", "text/plain"]);
const STAFF_ROLES: readonly string[] = ["trainer", "mentor", "academic_admin", "super_admin"];

export type KnowledgeSearchData = Awaited<ReturnType<MeKnowledgeService["search"]>>;

export interface KnowledgeDocumentContent {
  id: string;
  title: string;
  kind: string;
  content: string;
  truncated: boolean;
}

function documentKind(scope: KnowledgeDocumentScope, cohortCode: string | null): string {
  if (scope === "global") return "kiến thức chung";
  if (scope === "course") return "tài liệu khoá";
  return cohortCode ? `tài liệu lớp ${cohortCode}` : "tài liệu lớp";
}

/** Cắt theo số ký tự, không bỏ đôi một cặp surrogate. */
function cutToMaxChars(text: string): { content: string; truncated: boolean } {
  if (text.length <= KNOWLEDGE_DOCUMENT_MAX_CHARS) return { content: text, truncated: false };
  let end = KNOWLEDGE_DOCUMENT_MAX_CHARS;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return { content: text.slice(0, end), truncated: true };
}

function notFound(): HncaException {
  return new HncaException({ code: "NOT_FOUND", message: "Không tìm thấy tài liệu." });
}

/**
 * Tìm và đọc kho kiến thức cho người dùng đã đăng nhập — gốc quyền của `GET /v1/me/knowledge/*` và
 * hai tool MCP `search_knowledge`/`read_knowledge_document` (`.ai/DR-mcp-kho-kien-thuc.md`).
 *
 * Nhánh theo vai trò (D2): có bất kỳ role nhân sự ⇒ phạm vi `staffCohortScopeFor`; còn lại (chỉ
 * `student`) ⇒ phạm vi ghi danh `active` của chính họ, sau cổng `quyenHoiBeThong` giống
 * `POST /v1/me/assistant/messages`. Tìm dùng đúng hai hàm Bé Thông đang dùng (`searchLearnerKnowledge`,
 * `searchStaffKnowledge`) — không có đường tìm thứ hai.
 */
@Injectable()
export class MeKnowledgeService {
  private readonly logger = new Logger(MeKnowledgeService.name);

  constructor(
    private readonly ragQueryService: RagQueryService,
    private readonly enrollmentService: EnrollmentService,
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly staffTools: AssistantStaffToolsRepository,
    private readonly documents: KnowledgeDocumentsRepository,
    private readonly r2: R2Client,
  ) {}

  async search(actor: ResolvedWebUser, input: { q: string; lop?: string }) {
    if (this.isStaff(actor)) {
      const found = await searchStaffKnowledge(
        { ragQueryService: this.ragQueryService, staffToolsRepository: this.staffTools },
        staffCohortScopeFor(actor),
        input.q,
        input.lop,
      );
      return "results" in found ? { results: dedupeDocumentChunks(found.results) } : found;
    }

    const userId = BigInt(actor.userId);
    await this.assertLearnerMayAsk(userId);
    const found = await searchLearnerKnowledge(
      { ragQueryService: this.ragQueryService, enrollmentService: this.enrollmentService, prisma: this.prisma },
      userId,
      input.q,
    );
    if ("results" in found) return { results: dedupeDocumentChunks(found.results) };
    if (found.reason === "khong_co_khoa_active") {
      throw new HncaException({ code: "NOT_ENROLLED", message: found.error });
    }
    throw new HncaException({ code: "UPSTREAM_UNAVAILABLE", message: found.error });
  }

  async readById(actor: ResolvedWebUser, id: string): Promise<KnowledgeDocumentContent> {
    const scope = await this.readScopeFor(actor);
    const doc = await this.documents.findReadableById(BigInt(id), scope);
    if (!doc) throw notFound();
    return this.readContent(doc);
  }

  async readByTitle(actor: ResolvedWebUser, title: string): Promise<KnowledgeDocumentContent> {
    const scope = await this.readScopeFor(actor);
    const limit = KNOWLEDGE_DOCUMENT_AMBIGUOUS_LIMIT + 1;
    let matches = await this.documents.findReadableByTitle(title, scope, "exact", limit);
    if (matches.length === 0) matches = await this.documents.findReadableByTitle(title, scope, "contains", limit);
    if (matches.length === 0) throw notFound();
    if (matches.length > 1) {
      throw new HncaException({
        code: "KNOWLEDGE_DOCUMENT_AMBIGUOUS",
        message: "Có nhiều tài liệu khớp tên này, chọn lại bằng id.",
        details: {
          documents: matches
            .slice(0, KNOWLEDGE_DOCUMENT_AMBIGUOUS_LIMIT)
            .map((doc) => ({ id: doc.id.toString(), title: doc.title })),
        },
      });
    }
    return this.readContent(matches[0]!);
  }

  private isStaff(actor: ResolvedWebUser): boolean {
    return actor.roles.some((role) => STAFF_ROLES.includes(role));
  }

  /** Cổng giống `POST /v1/me/assistant/messages`: lớp tắt hỏi hoặc hết khoá ⇒ `403 ASSISTANT_NOT_ENABLED`. */
  private async assertLearnerMayAsk(userId: bigint): Promise<void> {
    const quyen = await this.users.quyenHoiBeThong(userId);
    if (quyen !== "duoc_hoi") {
      throw new HncaException({
        code: "ASSISTANT_NOT_ENABLED",
        message: "Assistant is not enabled for this learner.",
        details: { ly_do: quyen },
      });
    }
  }

  /** D4: phạm vi đọc bằng đúng phạm vi tìm của actor. */
  private async readScopeFor(actor: ResolvedWebUser): Promise<KnowledgeReadScope> {
    // Nhân sự đọc mọi tài liệu kho, khớp phạm vi tìm của `searchStaffKnowledge` (`.ai/DC-be-thong-staff-tra-moi-tai-lieu.md`).
    if (this.isStaff(actor)) return { kind: "all" };
    const userId = BigInt(actor.userId);
    await this.assertLearnerMayAsk(userId);
    const scopes = await this.ragQueryService.findAllowedKnowledgeScopes(userId);
    return { kind: "learner", courseIds: scopes.courseIds, cohortIds: scopes.cohortIds };
  }

  private async readContent(doc: ReadableKnowledgeDocument): Promise<KnowledgeDocumentContent> {
    if (!TEXT_MIME_TYPES.has(doc.mimeType)) {
      const format = doc.mimeType === "application/pdf" ? "PDF" : "Tài liệu này";
      throw new HncaException({
        code: "UNPROCESSABLE_ENTITY",
        message: `${format} chỉ tra được bằng search_knowledge.`,
      });
    }
    if (doc.nguon === "repo" || doc.nguon === "bai_viet") {
      // Tài liệu nguồn repo và nguồn bài viết mang toàn văn trong DB: không có tệp trên R2 để đọc.
      return this.toContent(doc, doc.noiDung ?? "");
    }
    if (doc.storageKey === null) throw notFound();
    let bytes: Uint8Array;
    try {
      bytes = await this.r2.getObject(doc.storageKey);
    } catch (err) {
      const { errorName, httpStatus: sdkStatus } = describeErrorSafely(err);
      const httpStatus = sdkStatus ?? awsHttpStatus(err);
      this.logger.warn(`read_knowledge_document: không đọc được R2 — ${errorName ?? "unknown"} (http ${httpStatus ?? "n/a"})`);
      if (errorName === "NoSuchKey") {
        throw new HncaException({ code: "OBJECT_NOT_FOUND_ON_STORAGE", message: "Không đọc được nội dung tài liệu." });
      }
      throw new HncaException({ code: "UPSTREAM_UNAVAILABLE", message: "Không đọc được tài liệu lúc này, thử lại sau." });
    }
    return this.toContent(doc, new TextDecoder("utf-8").decode(bytes));
  }

  private toContent(doc: ReadableKnowledgeDocument, text: string): KnowledgeDocumentContent {
    const { content, truncated } = cutToMaxChars(text);
    return {
      id: doc.id.toString(),
      title: doc.title,
      kind: documentKind(doc.scope, doc.cohortCode),
      content,
      truncated,
    };
  }
}

/** AWS SDK v3 để mã HTTP ở `$metadata.httpStatusCode`; chỉ đọc số, không đụng message/body. */
function awsHttpStatus(err: unknown): number | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const status = (err as { $metadata?: { httpStatusCode?: unknown } }).$metadata?.httpStatusCode;
  return typeof status === "number" ? status : undefined;
}

/** Khử trùng đoạn tài liệu kho giống hệt (cùng `document_id` + `content_chunk`); đoạn bài học giữ nguyên. */
function dedupeDocumentChunks<T extends { document_id?: string; content_chunk: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (row.document_id === undefined) return true;
    const key = `${row.document_id}\u0000${row.content_chunk}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
