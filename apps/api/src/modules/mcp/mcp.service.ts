import { Injectable, Logger } from "@nestjs/common";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { randomUUID } from "node:crypto";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { captureException } from "../../common/observability/sentry";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import type { AuditContext } from "../audit/audit.types";
import { MeKnowledgeService } from "../assistant/me-knowledge.service";
import { CohortsService } from "../cohorts/cohorts.service";
import { CurriculumService } from "../curriculum/curriculum.service";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { ProgramsService } from "../programs/programs.service";
import { SubmissionsService } from "../submissions/submissions.service";
import { ThuVienService } from "../thu-vien/thu-vien.service";
import {
  MCP_TOOLS,
  actorMayCallTool,
  type McpCallContext,
  type McpToolDefinition,
  type McpToolDeps,
} from "./mcp-tools.registry";
import { UploadLinksService } from "./upload-links.service";

export const MCP_SERVER_NAME = "hnca";
export const MCP_SERVER_VERSION = "1.0.0";

/**
 * Dựng MCP server cho MỘT request (stateless — `.ai/DR-programs-va-mcp.md` D3): chỉ đăng ký các
 * tool mà actor có quyền gọi theo `actorMayCallTool`, nên `tools/list` chỉ trả tool của họ và
 * `tools/call` tới tool khác bị SDK từ chối là tool không tồn tại.
 */
@Injectable()
export class McpService {
  private readonly logger = new Logger(McpService.name);
  private readonly deps: McpToolDeps;

  constructor(
    programs: ProgramsService,
    curriculum: CurriculumService,
    cohorts: CohortsService,
    enrollment: EnrollmentService,
    submissions: SubmissionsService,
    uploadLinks: UploadLinksService,
    thuVien: ThuVienService,
    knowledge: MeKnowledgeService,
  ) {
    this.deps = { programs, curriculum, cohorts, enrollment, submissions, uploadLinks, thuVien, knowledge };
  }

  createServer(actor: ResolvedWebUser, correlationId: string | undefined): McpServer {
    const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
    const ctx: McpCallContext = { actor, audit: buildMcpAuditContext(actor), correlationId };

    for (const tool of MCP_TOOLS) {
      if (!actorMayCallTool(tool, actor.roles)) continue;
      server.registerTool(
        tool.name,
        {
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: { readOnlyHint: tool.readOnly, destructiveHint: false, openWorldHint: false },
        },
        (args: unknown) => this.callTool(tool, args, ctx),
      );
    }
    return server;
  }

  /**
   * Chạy handler sau khi SDK đã parse input bằng `tool.inputSchema`. Quyền được kiểm lại tại
   * đây, ngay trước khi gọi service, để handler không bao giờ chạy cho actor thiếu role.
   */
  async callTool(
    tool: McpToolDefinition,
    args: unknown,
    ctx: McpCallContext,
  ): Promise<CallToolResult> {
    if (!actorMayCallTool(tool, ctx.actor.roles)) {
      return toolError({
        code: "FORBIDDEN",
        message: `Yêu cầu một trong các role: ${tool.roles.join(", ")}.`,
      });
    }
    try {
      const data = await tool.handler(this.deps, args as Record<string, unknown>, ctx);
      return { content: [{ type: "text", text: toJson(data) }] };
    } catch (err) {
      if (err instanceof HncaException) {
        return toolError({ code: err.code, message: err.message, details: err.details ?? null });
      }
      // Cùng khuôn `HncaExceptionFilter`: log chỉ mang giá trị server tự sinh, nội dung lỗi đi
      // GlitchTip; client chỉ nhận thông báo chung kèm `logId`.
      const logId = randomUUID();
      this.logger.error(`logId=${logId} code=INTERNAL_SERVER_ERROR tool=${tool.name}`);
      captureException(err, { logId, tool: tool.name });
      return toolError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Đã có lỗi xảy ra. Vui lòng thử lại sau.",
        details: { logId },
      });
    }
  }
}

/**
 * Audit của lệnh đi qua `/mcp`: actor là người sở hữu token. IP và user-agent ghi `null` — request
 * tới từ client MCP (thường là máy chủ của nhà cung cấp AI), không phải từ máy của actor, nên
 * ghi chúng là bằng chứng sai về người thực hiện (cùng lý do đường Bot ghi `null`).
 */
export function buildMcpAuditContext(actor: ResolvedWebUser): AuditContext {
  return { actorId: BigInt(actor.userId), kenh: "mcp", ipAddress: null, userAgent: null };
}

function toolError(error: { code: string; message: string; details?: unknown }): CallToolResult {
  return { isError: true, content: [{ type: "text", text: toJson({ error }) }] };
}

function toJson(value: unknown): string {
  return JSON.stringify(
    value,
    (_key, inner: unknown) => (typeof inner === "bigint" ? inner.toString() : inner),
    2,
  );
}
