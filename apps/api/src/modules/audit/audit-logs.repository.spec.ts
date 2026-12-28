import type { PrismaService } from "../../common/database/prisma.service";
import { AuditLogsRepository } from "./audit-logs.repository";

/**
 * Gate: `.ai/PLAN-audit-trail-phase3c.md` §3 `READ-IMPL-02` ("0 `SELECT *`,
 * 0 chỗ trả entity Prisma thô ra controller"), `docs/spec/04. SPEC-api-v2.5.md
 * §2470`.
 */
describe("AuditLogsRepository (R-38)", () => {
  it("READ-IMPL-02: findPage dùng select allowlist đúng 12 cột — không SELECT *, không field thừa", async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const repo = new AuditLogsRepository({
      auditLog: { findMany },
    } as unknown as PrismaService);

    await repo.findPage({}, 21);

    expect(findMany).toHaveBeenCalledTimes(1);
    const call = findMany.mock.calls[0][0] as {
      select?: Record<string, boolean>;
    };
    // "select" PHẢI tồn tại (Prisma chỉ bỏ qua SELECT * khi có `select`
    // tường minh) — thiếu field này nghĩa là code đã quay lại SELECT *.
    expect(call.select).toBeDefined();
    const expectedColumns = [
      "actorId",
      "action",
      "afterState",
      "beforeState",
      "createdAt",
      "id",
      "ipAddress",
      "kenh",
      "reason",
      "resourceId",
      "resourceType",
      "userAgent",
    ];
    expect(Object.keys(call.select ?? {}).sort()).toEqual(
      [...expectedColumns].sort(),
    );
    // Đúng khớp 12 cột `he_thong.audit_logs` (migration 001 + `kenh` của 044) —
    // không thừa, không thiếu.
    expect(Object.keys(call.select ?? {})).toHaveLength(12);
  });

  it("READ-IMPL-02: findPage truyền where/orderBy/take đúng — id DESC, take = limitPlusOne", async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const repo = new AuditLogsRepository({
      auditLog: { findMany },
    } as unknown as PrismaService);

    const where = { AND: [{}, { resourceType: "enrollment" }] };
    await repo.findPage(where, 21);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where,
        orderBy: { id: "desc" },
        take: 21,
      }),
    );
  });
});
