import type { Prisma } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import type { AuditLogsRepository } from "./audit-logs.repository";
import { AuditLogsService } from "./audit-logs.service";
import type { AuditLogRecord } from "./audit-logs.types";

/**
 * Gate: `.ai/PLAN-audit-trail-phase3c.md` §3 (định nghĩa NGUYÊN VĂN từng ID
 * — ID/kịch bản/kỳ vọng lấy đúng từ bảng đó, không tự diễn giải lại), `.ai/08.
 * SPEC-security.md` §7.4/§7.5, `SPEC-web.md` §8b.1/§8b.4 mục G.
 */

type WhereAnd = Prisma.AuditLogWhereInput & {
  AND: Prisma.AuditLogWhereInput[];
};

function superAdmin(): ResolvedWebUser {
  return {
    userId: "1",
    authUserId: "auth-1",
    email: "sa@example.com",
    roles: ["super_admin"],
  };
}

function financeAdmin(): ResolvedWebUser {
  return {
    userId: "2",
    authUserId: "auth-2",
    email: "fa@example.com",
    roles: ["finance_admin"],
  };
}

function record(
  id: bigint,
  resourceType: string,
  overrides: Partial<AuditLogRecord> = {},
): AuditLogRecord {
  return {
    id,
    actorId: 9n,
    kenh: "web",
    action: "web.enrollment.refund",
    resourceType,
    resourceId: 55n,
    beforeState: null,
    afterState: null,
    reason: null,
    ipAddress: "203.0.113.9",
    userAgent: "jest",
    createdAt: new Date("2026-08-27T10:00:00.000Z"),
    ...overrides,
  };
}

/**
 * Giả lập tối thiểu ngữ nghĩa `WHERE` của Postgres/Prisma cho ĐÚNG các shape
 * mà `AuditLogsService.buildWhere` tạo ra (`resourceType` string|`{in}`,
 * `resourceId`/`actorId` bigint, `kenh` string, `createdAt` {gte,lte}, `id` {lt}) — dùng để
 * khẳng định hành vi THẬT (không chỉ shape của where) cho SEC-AUDIT-06/06b,
 * nơi review độc lập từng bắt lỗi privilege escalation thật.
 */
function matchesCondition(
  row: AuditLogRecord,
  cond: Prisma.AuditLogWhereInput,
): boolean {
  const c = cond as Record<string, unknown>;
  if (c.resourceType !== undefined) {
    if (typeof c.resourceType === "string") {
      if (row.resourceType !== c.resourceType) return false;
    } else {
      const inList = (c.resourceType as { in?: string[] }).in ?? [];
      if (!inList.includes(row.resourceType)) return false;
    }
  }
  if (c.resourceId !== undefined && row.resourceId !== c.resourceId) {
    return false;
  }
  if (c.actorId !== undefined && row.actorId !== c.actorId) {
    return false;
  }
  if (c.kenh !== undefined && row.kenh !== c.kenh) {
    return false;
  }
  if (c.id !== undefined) {
    const lt = (c.id as { lt?: bigint }).lt;
    if (lt !== undefined && !(row.id < lt)) return false;
  }
  if (c.createdAt !== undefined) {
    const { gte, lte } = c.createdAt as { gte?: Date; lte?: Date };
    if (gte !== undefined && row.createdAt < gte) return false;
    if (lte !== undefined && row.createdAt > lte) return false;
  }
  return true;
}

function fakeRepo(rows: AuditLogRecord[]): {
  repo: AuditLogsRepository;
  findPage: jest.Mock;
} {
  const findPage = jest.fn((where: WhereAnd, limitPlusOne: number) => {
    const filtered = rows.filter((row) =>
      where.AND.every((cond) => matchesCondition(row, cond)),
    );
    filtered.sort((a, b) => (a.id > b.id ? -1 : a.id < b.id ? 1 : 0));
    return Promise.resolve(filtered.slice(0, limitPlusOne));
  });
  return { repo: { findPage } as unknown as AuditLogsRepository, findPage };
}

describe("AuditLogsService (R-38)", () => {
  it("SEC-AUDIT-03: finance_admin gọi R-38, before_state seed có account_number thật -> response ****1234", async () => {
    const rows = [
      record(1n, "enrollment", {
        beforeState: { account_number: "0123456789" },
      }),
    ];
    const { repo } = fakeRepo(rows);
    const service = new AuditLogsService(repo);

    const result = await service.list({}, financeAdmin());

    expect(result.data[0]?.before_state).toEqual({
      account_number: "****6789",
    });
    // DB giữ đầy đủ (§7.4) — record() nguồn (fixture) KHÔNG bị mutate bởi
    // redact (redactSensitiveFields luôn trả bản sao, không sửa input).
    expect(rows[0]?.beforeState).toEqual({ account_number: "0123456789" });
  });

  it("SEC-AUDIT-06: finance_admin, DB có cả 'enrollment' lẫn 'cohort' -> response CHỈ có enrollment, 0 row cohort lọt ra", async () => {
    const rows = [record(2n, "cohort"), record(1n, "enrollment")];
    const { repo } = fakeRepo(rows);
    const service = new AuditLogsService(repo);

    const result = await service.list({}, financeAdmin());

    expect(result.data).toHaveLength(1);
    expect(result.data[0]?.resource_type).toBe("enrollment");
  });

  it("SEC-AUDIT-06b (regression — bug bắt ở review vòng 2): finance_admin kèm ?resource_type=cohort -> 0 row (whitelist KHÔNG bị filter client ghi đè)", async () => {
    const rows = [record(2n, "cohort"), record(1n, "enrollment")];
    const { repo, findPage } = fakeRepo(rows);
    const service = new AuditLogsService(repo);

    const result = await service.list(
      { resource_type: "cohort" },
      financeAdmin(),
    );

    // Nếu code từng dùng {...roleWhere, ...clientFilterWhere} (bug đã sửa),
    // where sẽ phẳng thành {resourceType: "cohort"} DUY NHẤT — whitelist mất
    // hoàn toàn, row `cohort` (id 2) sẽ lọt ra. Khoá lại: PHẢI là 0 row.
    expect(result.data).toHaveLength(0);
    const where = findPage.mock.calls[0][0] as WhereAnd;
    expect(where.AND).toHaveLength(2);
  });

  it("?kenh=mcp chỉ trả dòng ghi qua MCP; response mang kenh, dòng trước 044 có kenh null", async () => {
    const rows = [
      record(3n, "cohort", { kenh: "mcp" }),
      record(2n, "cohort", { kenh: "web" }),
      record(1n, "cohort", { kenh: null }),
    ];
    const { repo } = fakeRepo(rows);
    const service = new AuditLogsService(repo);

    const filtered = await service.list({ kenh: "mcp" }, superAdmin());
    expect(filtered.data.map((row) => [row.id, row.kenh])).toEqual([[3, "mcp"]]);

    const all = await service.list({}, superAdmin());
    expect(all.data.map((row) => row.kenh)).toEqual(["mcp", "web", null]);
  });

  it("SEC-AUDIT-07: super_admin, cùng seed 2 resource_type -> response có CẢ HAI", async () => {
    const rows = [record(2n, "cohort"), record(1n, "enrollment")];
    const { repo } = fakeRepo(rows);
    const service = new AuditLogsService(repo);

    const result = await service.list({}, superAdmin());

    expect(result.data.map((row) => row.resource_type).sort()).toEqual([
      "cohort",
      "enrollment",
    ]);
  });

  it("READ-PAGE-01: phân trang 3 trang bằng cursor, chèn row mới giữa chừng -> không lặp, không mất bản ghi", async () => {
    // 5 row gốc, id 5..1 (desc). limit=2.
    const rows = [
      record(5n, "enrollment"),
      record(4n, "enrollment"),
      record(3n, "enrollment"),
      record(2n, "enrollment"),
      record(1n, "enrollment"),
    ];
    const { repo } = fakeRepo(rows);
    const service = new AuditLogsService(repo);

    const page1 = await service.list({ limit: 2 }, superAdmin());
    expect(page1.data.map((r) => r.id)).toEqual([5, 4]);
    expect(page1.next_cursor).not.toBeNull();

    // Chèn row MỚI giữa chừng (id=6 — append-only, id luôn tăng) trước khi
    // fetch trang 2 — mô phỏng ghi audit mới xảy ra trong lúc client đang
    // duyệt trang.
    rows.unshift(record(6n, "enrollment"));

    const page2 = await service.list(
      { limit: 2, cursor: page1.next_cursor ?? undefined },
      superAdmin(),
    );
    expect(page2.data.map((r) => r.id)).toEqual([3, 2]);
    expect(page2.next_cursor).not.toBeNull();

    const page3 = await service.list(
      { limit: 2, cursor: page2.next_cursor ?? undefined },
      superAdmin(),
    );
    expect(page3.data.map((r) => r.id)).toEqual([1]);
    expect(page3.next_cursor).toBeNull();

    // Hợp nhất 3 trang == đúng 5 row gốc, mỗi row đúng 1 lần — row mới (id=6)
    // KHÔNG xuất hiện (đúng: nó chỉ hiện nếu client refetch trang 1 không
    // cursor — đây chính là điểm mạnh của keyset pagination so với offset).
    const allIds = [...page1.data, ...page2.data, ...page3.data].map(
      (r) => r.id,
    );
    expect(allIds).toEqual([5, 4, 3, 2, 1]);
    expect(new Set(allIds).size).toBe(5);
  });

  it("READ-PAGE-02: limit=500 -> kẹp về 100, không lỗi", async () => {
    const { repo, findPage } = fakeRepo([]);
    const service = new AuditLogsService(repo);

    const result = await service.list({ limit: 500 }, superAdmin());

    expect(findPage.mock.calls[0][1]).toBe(101);
    expect(result.success).toBe(true);
  });

  it("READ-PAGE-02b: không truyền limit -> mặc định 20", async () => {
    const { repo, findPage } = fakeRepo([]);
    const service = new AuditLogsService(repo);

    await service.list({}, superAdmin());

    expect(findPage.mock.calls[0][1]).toBe(21);
  });

  it("READ-PAGE-03: cursor rác (base64 hỏng) -> 400 VALIDATION_FAILED, không 500, không chạm repository", async () => {
    const { repo, findPage } = fakeRepo([]);
    const service = new AuditLogsService(repo);

    await expect(
      service.list({ cursor: "!!!not-base64!!!" }, superAdmin()),
    ).rejects.toThrow(HncaException);
    expect(findPage).not.toHaveBeenCalled();
  });

  it("READ-TZ-01: created_at trong response là ISO-8601 UTC kết thúc bằng 'Z'", async () => {
    const rows = [
      record(1n, "enrollment", {
        createdAt: new Date("2026-08-27T10:00:00.000Z"),
      }),
    ];
    const { repo } = fakeRepo(rows);
    const service = new AuditLogsService(repo);

    const result = await service.list({}, superAdmin());

    expect(result.data[0]?.created_at).toMatch(/Z$/);
    expect(result.data[0]?.created_at).toBe("2026-08-27T10:00:00.000Z");
  });

  it("Regression: repo rỗng -> envelope {success:true, data:[], next_cursor:null}", async () => {
    const { repo } = fakeRepo([]);
    const service = new AuditLogsService(repo);

    const result = await service.list({}, superAdmin());

    expect(result).toEqual({ success: true, data: [], next_cursor: null });
  });
});
