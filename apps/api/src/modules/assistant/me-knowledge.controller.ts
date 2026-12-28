import { Controller, Get, Header, Param, Query, UseGuards } from "@nestjs/common";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import {
  knowledgeDocumentIdParamSchema,
  knowledgeDocumentTitleQuerySchema,
  knowledgeSearchQuerySchema,
} from "./dto/me-knowledge.dto";
import { MeKnowledgeService, type KnowledgeDocumentContent, type KnowledgeSearchData } from "./me-knowledge.service";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

function requireActor(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Thiếu session hợp lệ." });
  return user;
}

/**
 * Kho kiến thức của chính người gọi (`.ai/DR-mcp-kho-kien-thuc.md` D1): tìm theo câu hỏi và đọc trọn
 * một tài liệu, đúng phạm vi Bé Thông web cho người đó. Gốc quyền của hai tool MCP `search_knowledge`
 * và `read_knowledge_document` — `@Roles` mỗi route phải BẰNG ĐÚNG `roles` của tool
 * (`tests/invariants/mcp-tool-roles.test.mjs`). Không có id người dùng/lớp nào từ client: actor chỉ
 * lấy từ session.
 */
@Controller("me/knowledge")
@UseGuards(AuthGuard, RbacGuard)
export class MeKnowledgeController {
  constructor(private readonly knowledge: MeKnowledgeService) {}

  @Get("search")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  @Header("Cache-Control", "private, no-store")
  async search(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Query() query: unknown,
  ): Promise<SuccessEnvelope<KnowledgeSearchData>> {
    const actor = requireActor(user);
    const parsed = knowledgeSearchQuerySchema.safeParse(query);
    if (!parsed.success) throw new HncaException({ code: "VALIDATION_FAILED", message: "Invalid knowledge search query." });
    return { success: true, data: await this.knowledge.search(actor, parsed.data) };
  }

  @Get("documents/:id")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  @Header("Cache-Control", "private, no-store")
  async readDocument(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param("id") id: string,
  ): Promise<SuccessEnvelope<KnowledgeDocumentContent>> {
    const actor = requireActor(user);
    const parsed = knowledgeDocumentIdParamSchema.safeParse(id);
    if (!parsed.success) throw new HncaException({ code: "VALIDATION_FAILED", message: "Invalid knowledge document id." });
    return { success: true, data: await this.knowledge.readById(actor, parsed.data) };
  }

  @Get("documents")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  @Header("Cache-Control", "private, no-store")
  async readDocumentByTitle(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Query() query: unknown,
  ): Promise<SuccessEnvelope<KnowledgeDocumentContent>> {
    const actor = requireActor(user);
    const parsed = knowledgeDocumentTitleQuerySchema.safeParse(query);
    if (!parsed.success) throw new HncaException({ code: "VALIDATION_FAILED", message: "Invalid knowledge document title." });
    return { success: true, data: await this.knowledge.readByTitle(actor, parsed.data.title) };
  }
}
