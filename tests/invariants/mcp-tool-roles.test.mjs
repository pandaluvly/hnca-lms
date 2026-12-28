// =============================================================================
// L3 — role của mỗi tool MCP BẰNG ĐÚNG `@Roles` của route REST nó phản chiếu.
//
// `.ai/DR-programs-va-mcp.md` D3: tool gọi chính service của route REST và phải bị chặn bởi đúng
// danh sách role của route đó (RBAC không phân cấp). Đổi `@Roles` của route mà quên tool — hoặc
// khai tool rộng hơn route — là mở cửa sau qua `/mcp`. Test đọc thẳng mã nguồn: registry
// (`apps/api/src/modules/mcp/mcp-tools.registry.ts`) và decorator của mọi controller.
// =============================================================================
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { API_SRC, boComment, danhSachController } from "./lib/public-routes-scan.mjs";

const REGISTRY = join(API_SRC, "modules", "mcp", "mcp-tools.registry.ts");
const GLOBAL_PREFIX = "v1";

function chuoiTrongMang(src) {
  return [...src.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
}

/** Mảng literal ngay sau `key:` trong một khối nguồn (`roles: [...]`, `rolesFrom: [...]`). */
function mangSauKhoa(khoi, key) {
  const m = new RegExp(`\\b${key}:\\s*\\[([^\\]]*)\\]`).exec(khoi);
  return m ? chuoiTrongMang(m[1]) : null;
}

function docRegistry(src) {
  const sach = boComment(src);
  const khoi = sach.split(/\bdefineTool\(\{/).slice(1);
  return khoi.map((k) => ({
    name: /\bname:\s*"([^"]+)"/.exec(k)?.[1] ?? null,
    roles: mangSauKhoa(k, "roles"),
    rolesFrom: mangSauKhoa(k, "rolesFrom"),
  }));
}

function noiDuongDan(...phan) {
  const p = phan
    .map((x) => x.replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .join("/");
  return `/${p}`;
}

/**
 * Mọi route của một file controller ⇒ `"<VERB> /v1/<prefix>/<path>"` → roles hiệu lực
 * (`@Roles` của method, không có thì của class — đúng thứ tự `getAllAndOverride` của
 * `RbacGuard`). Một file có thể chứa nhiều controller: cắt theo từng `@Controller(`.
 */
function docRoutes(src) {
  const ra = new Map();
  const sach = boComment(src);
  const doan = sach.split(/(?=@Controller\()/).filter((d) => d.startsWith("@Controller("));
  for (const d of doan) {
    const prefix = /^@Controller\(\s*(?:"([^"]*)")?\s*\)/.exec(d)?.[1] ?? "";
    const dauClass = d.indexOf("export class");
    const phanDau = dauClass === -1 ? "" : d.slice(0, dauClass);
    const rolesClass = /@Roles\(([^)]*)\)/.exec(phanDau);
    const lines = (dauClass === -1 ? d : d.slice(dauClass)).split("\n");
    lines.forEach((l, i) => {
      const verb = /^\s*@(Get|Post|Put|Patch|Delete)\(\s*(?:"([^"]*)")?\s*\)/.exec(l);
      if (!verb) return;
      // Khối decorator của handler: từ sau thân method trước (hoặc `{` của class) tới dòng khai
      // báo method — bắt được `@Roles` đứng trước hay sau decorator HTTP, kể cả viết nhiều dòng.
      let dau = i;
      while (dau > 0 && !/^\s*\}\s*$/.test(lines[dau - 1]) && !/\{\s*$/.test(lines[dau - 1])) dau -= 1;
      let cuoi = i + 1;
      while (cuoi < lines.length && (/^\s*@/.test(lines[cuoi]) || !/^\s*(?:async\s+)?[A-Za-z_$][\w$]*\s*\(/.test(lines[cuoi]))) {
        cuoi += 1;
      }
      const khoi = lines.slice(dau, cuoi).join("\n");
      const rolesMethod = [...khoi.matchAll(/@Roles\(([^)]*)\)/g)];
      let roles = rolesMethod.length === 1 ? chuoiTrongMang(rolesMethod[0][1]) : null;
      if (rolesMethod.length > 1) roles = ["<nhiều @Roles trên một handler>"];
      if (roles === null && rolesClass) roles = chuoiTrongMang(rolesClass[1]);
      const key = `${verb[1].toUpperCase()} ${noiDuongDan(GLOBAL_PREFIX, prefix, verb[2] ?? "")}`;
      const truoc = ra.get(key) ?? [];
      truoc.push(roles);
      ra.set(key, truoc);
    });
  }
  return ra;
}

function tatCaRoutes() {
  const ra = new Map();
  for (const p of danhSachController()) {
    for (const [key, list] of docRoutes(readFileSync(p, "utf8"))) {
      const truoc = ra.get(key) ?? [];
      for (const roles of list) truoc.push({ roles, file: relative(API_SRC, p) });
      ra.set(key, truoc);
    }
  }
  return ra;
}

const tools = docRegistry(readFileSync(REGISTRY, "utf8"));
const routes = tatCaRoutes();
const sapXep = (a) => [...a].sort();

test("đọc được registry — 0 tool nghĩa là chính test hỏng, không phải registry sạch", () => {
  assert.ok(tools.length >= 16, `chỉ đọc được ${tools.length} tool trong ${REGISTRY}`);
  for (const t of tools) {
    assert.ok(t.name, "một khối defineTool không có name dạng literal");
    assert.ok(t.roles && t.roles.length > 0, `${t.name}: roles phải là mảng literal không rỗng`);
    assert.ok(t.rolesFrom && t.rolesFrom.length > 0, `${t.name}: rolesFrom phải là mảng literal không rỗng`);
  }
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length, "tên tool bị trùng");
});

test("đọc được route — bộ soát controller phải thấy các route admin đã biết", () => {
  assert.deepEqual(routes.get("POST /v1/cohorts")?.map((r) => r.roles), [["academic_admin"]]);
  assert.deepEqual(
    routes.get("GET /v1/admin/programs")?.map((r) => r.roles),
    [["academic_admin", "super_admin"]],
  );
});

test("mỗi tool MCP có đúng role của route REST trong rolesFrom (không rộng hơn, không hẹp hơn)", () => {
  const lech = [];
  for (const t of tools) {
    for (const route of t.rolesFrom) {
      const hits = routes.get(route);
      if (!hits || hits.length !== 1) {
        lech.push(`${t.name}: route "${route}" khớp ${hits?.length ?? 0} handler (cần đúng 1)`);
        continue;
      }
      const [{ roles, file }] = hits;
      if (roles === null) {
        lech.push(`${t.name}: route "${route}" (${file}) không có @Roles — tool không được mượn route mở`);
        continue;
      }
      if (JSON.stringify(sapXep(roles)) !== JSON.stringify(sapXep(t.roles))) {
        lech.push(
          `${t.name}: roles ${JSON.stringify(t.roles)} ≠ @Roles ${JSON.stringify(roles)} của "${route}" (${file})`,
        );
      }
    }
  }
  assert.deepEqual(lech, [], lech.join("\n"));
});
