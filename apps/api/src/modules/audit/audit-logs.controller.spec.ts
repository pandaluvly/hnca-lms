import "reflect-metadata";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// `HEADERS_METADATA` KHÔNG được re-export ở `@nestjs/common` root index (xác
// nhận bằng build thật + đọc `node_modules/.../@nestjs/common/index.d.ts`,
// 2026-08-28) — phải import trực tiếp từ subpath `constants`.
import { HEADERS_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import type { ExecutionContext } from "@nestjs/common";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { RbacGuard } from "../../common/guards/rbac.guard";
import type { HncaRole } from "../../common/decorators/roles.decorator";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import type { AuditLogsService } from "./audit-logs.service";
import { AuditLogsController } from "./audit-logs.controller";

/**
 * Gate: `.ai/PLAN-audit-trail-phase3c.md` §2.9/§3, `docs/spec/08. SPEC-security.md`
 * §7.5, `04. SPEC-api-v2.5.md §2472`.
 */

function makeService(list?: jest.Mock): AuditLogsService {
  return {
    list:
      list ??
      jest.fn().mockResolvedValue({ success: true, data: [], next_cursor: null }),
  } as unknown as AuditLogsService;
}

const USER: ResolvedWebUser = {
  userId: "1",
  authUserId: "auth-1",
  email: "sa@example.com",
  roles: ["super_admin"],
};

/** Dựng ExecutionContext tối thiểu đủ cho RbacGuard.canActivate thật (không mock guard). */
function fakeExecutionContext(roles: HncaRole[]): ExecutionContext {
  const req = { user: { roles } };
  return {
    getHandler: () => AuditLogsController.prototype.list,
    getClass: () => AuditLogsController,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe("AuditLogsController (R-38)", () => {
  it("SEC-AUDIT-05: mentor/trainer/academic_admin/student -> RbacGuard THẬT ném 403 FORBIDDEN, không chạm service", () => {
    const guard = new RbacGuard(new Reflector());
    const disallowedRoles: HncaRole[] = [
      "mentor",
      "trainer",
      "academic_admin",
      "student",
    ];

    for (const role of disallowedRoles) {
      expect(() => guard.canActivate(fakeExecutionContext([role]))).toThrow(
        HncaException,
      );
    }
  });

  it("SEC-AUDIT-05 (đối chứng): super_admin/finance_admin -> RbacGuard THẬT cho qua", () => {
    const guard = new RbacGuard(new Reflector());
    expect(guard.canActivate(fakeExecutionContext(["super_admin"]))).toBe(
      true,
    );
    expect(guard.canActivate(fakeExecutionContext(["finance_admin"]))).toBe(
      true,
    );
  });

  it("Guard-rail: thiếu actor (req.user undefined) -> UNAUTHORIZED, KHÔNG gọi service (cùng pattern CohortsController)", async () => {
    const list = jest.fn();
    const controller = new AuditLogsController(makeService(list));

    await expect(controller.list({}, undefined)).rejects.toThrow(
      HncaException,
    );
    expect(list).not.toHaveBeenCalled();
  });

  it("READ-CACHE-01: response luôn mang Cache-Control: private, no-store (dữ liệu quản trị, không cache tầng nào)", () => {
    // Đọc thẳng metadata `@Header(...)` gắn trên method — repo chưa có
    // supertest/e2e bootstrap thật, đây là cách duy nhất verify decorator
    // KHÔNG cần dựng cả HTTP server. `HEADERS_METADATA` là export công khai
    // của `@nestjs/common` (constants.ts, re-export ở index), ổn định xuyên
    // suốt Nest 6-10 — CẦN xác nhận lại bằng `pnpm typecheck` thật (sandbox
    // này không có node_modules để tự kiểm tra import trước khi commit).
    const headers = Reflect.getMetadata(
      HEADERS_METADATA,
      AuditLogsController.prototype.list,
    );
    expect(headers).toEqual([
      { name: "Cache-Control", value: "private, no-store" },
    ]);
  });

  it("READ-IMPL-04: route KHÔNG chạm he_thong.idempotency_records (Class D chỉ áp cho mutation)", () => {
    // Route đọc (GET), không có idempotency key nào — quét tĩnh nguồn 3 file
    // của route này để khoá lại bất biến đó, thay vì chỉ tin cậy "GET thì
    // chắc không cần" — phòng hồi quy nếu sau này ai đó copy-paste sai.
    const files = [
      "audit-logs.controller.ts",
      "audit-logs.service.ts",
      "audit-logs.repository.ts",
    ].map((f) => readFileSync(join(__dirname, f), "utf8"));

    for (const content of files) {
      expect(content.toLowerCase()).not.toMatch(/idempotency/);
    }
  });

  it("Có actor -> gọi AuditLogsService.list đúng (query, user)", async () => {
    const list = jest
      .fn()
      .mockResolvedValue({ success: true, data: [], next_cursor: null });
    const controller = new AuditLogsController(makeService(list));

    const query = { resource_type: "enrollment" as const };
    const result = await controller.list(query, USER);

    expect(list).toHaveBeenCalledWith(query, USER);
    expect(result).toEqual({ success: true, data: [], next_cursor: null });
  });
});
