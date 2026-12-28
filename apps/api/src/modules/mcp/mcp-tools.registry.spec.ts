import { toJsonSchemaCompat } from "@modelcontextprotocol/sdk/server/zod-json-schema-compat.js";
import { HNCA_ROLES } from "../../common/decorators/roles.decorator";
import { MCP_TOOLS, actorMayCallTool } from "./mcp-tools.registry";

describe("MCP tool registry", () => {
  it("JSON Schema input của mọi tool serialize được (tools/list không treo vì BigInt)", () => {
    for (const tool of MCP_TOOLS) {
      const schema = toJsonSchemaCompat(tool.inputSchema, { strictUnions: true, pipeStrategy: "input" });
      expect(() => JSON.stringify(schema)).not.toThrow();
    }
  });

  it("actorMayCallTool giữ luật không phân cấp của RbacGuard: cần ít nhất một role trong danh sách", () => {
    const tool = { roles: ["academic_admin"] as const };
    for (const role of HNCA_ROLES) {
      expect(actorMayCallTool(tool, [role])).toBe(role === "academic_admin");
    }
    expect(actorMayCallTool(tool, ["student", "academic_admin"])).toBe(true);
    expect(actorMayCallTool(tool, [])).toBe(false);
  });
});
