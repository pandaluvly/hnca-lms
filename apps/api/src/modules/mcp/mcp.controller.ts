import { Controller, Delete, Get, HttpStatus, Post, Req, Res, UseGuards } from "@nestjs/common";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { McpBearerGuard } from "./mcp-bearer.guard";
import { McpService } from "./mcp.service";

/**
 * `/mcp` — Streamable HTTP MCP endpoint, stateless (`.ai/DR-programs-va-mcp.md` D3). Nằm ngoài
 * global prefix `/v1` (`main.ts`): URL của nó là `audience` của access token.
 *
 * Mỗi `POST` dựng một MCP server + transport riêng, trả JSON (không SSE), rồi đóng. Không có
 * phiên MCP nên `GET` (luồng SSE do server khởi phát) và `DELETE` (kết thúc phiên) trả 405.
 */
@Controller("mcp")
@UseGuards(McpBearerGuard)
export class McpController {
  constructor(private readonly mcpService: McpService) {}

  @Post()
  async handle(@Req() req: Request, @Res() res: Response): Promise<void> {
    const actor = req.user;
    if (!actor) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }

    const server = this.mcpService.createServer(actor, req.correlationId);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }

  @Get()
  methodNotAllowedGet(@Res() res: Response): void {
    sendMethodNotAllowed(res);
  }

  @Delete()
  methodNotAllowedDelete(@Res() res: Response): void {
    sendMethodNotAllowed(res);
  }
}

function sendMethodNotAllowed(res: Response): void {
  res
    .status(HttpStatus.METHOD_NOT_ALLOWED)
    .setHeader("Allow", "POST")
    .json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed: this MCP server is stateless." },
      id: null,
    });
}
