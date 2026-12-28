import { auditLogsQuerySchema } from "./audit-logs-query.dto";

/**
 * Gate: `.ai/PLAN-audit-trail-phase3c.md` §3 (test matrix R-38, definitions
 * đúng nguyên văn), `docs/spec/04. SPEC-api-v2.5.md` §2469, `SPEC-web.md:1529-1540`.
 *
 * LƯU Ý ID: `READ-PAGE-04`/`READ-IMPL-01` CÙNG một cơ chế `.strict()` —
 * `READ-PAGE-04` mô tả theo góc "param lạ -> 400" (`SPEC-web.md:1532`),
 * `READ-IMPL-01` mô tả theo góc "schema strict, không passthrough"
 * (`04. SPEC-api-v2.5.md:2469`) — MỘT bằng chứng thoả cả hai, không phải 2
 * test trùng lặp vô nghĩa.
 */
describe("auditLogsQuerySchema (R-38 query DTO)", () => {
  it("chấp nhận query rỗng (mọi field optional)", () => {
    const result = auditLogsQuerySchema.safeParse({});
    expect(result.success).toBe(true);
  });

  it("READ-PAGE-04 / READ-IMPL-01: field lạ (?foo=bar) bị từ chối — .strict(), KHÔNG .passthrough()", () => {
    const result = auditLogsQuerySchema.safeParse({
      resource_type: "enrollment",
      foo: "bar",
    });
    expect(result.success).toBe(false);
  });

  it("KHÔNG reject limit > 100 ở tầng DTO (kẹp về 100 ở service — READ-PAGE-02, SPEC-web.md:1085-1087)", () => {
    const result = auditLogsQuerySchema.safeParse({ limit: "500" });
    expect(result.success).toBe(true);
  });

  it("limit là chuỗi query param thật (Express luôn trả string) vẫn coerce đúng sang number", () => {
    const result = auditLogsQuerySchema.safeParse({ limit: "50" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.limit).toBe(50);
    }
    expect(auditLogsQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(auditLogsQuerySchema.safeParse({ limit: "-1" }).success).toBe(
      false,
    );
  });

  it("from/to thiếu timezone offset bị từ chối (datetime({offset:true}), §14b.3 mục 1)", () => {
    expect(
      auditLogsQuerySchema.safeParse({ from: "2026-08-01T00:00:00" }).success,
    ).toBe(false);
    expect(
      auditLogsQuerySchema.safeParse({ from: "2026-08-01T00:00:00+07:00" })
        .success,
    ).toBe(true);
  });

  it("kenh chỉ nhận đúng tập AUDIT_CHANNELS", () => {
    for (const kenh of ["web", "bot", "zalo", "mcp", "worker", "website"]) {
      expect(auditLogsQuerySchema.safeParse({ kenh }).success).toBe(true);
    }
    expect(auditLogsQuerySchema.safeParse({ kenh: "sms" }).success).toBe(false);
    expect(auditLogsQuerySchema.safeParse({ kenh: "" }).success).toBe(false);
  });

  it("resource_id/actor_id không phải số nguyên dương dạng chuỗi bị từ chối", () => {
    expect(
      auditLogsQuerySchema.safeParse({ resource_id: "abc" }).success,
    ).toBe(false);
    expect(auditLogsQuerySchema.safeParse({ resource_id: "0" }).success).toBe(
      false,
    );
    expect(auditLogsQuerySchema.safeParse({ actor_id: "12" }).success).toBe(
      true,
    );
  });
});
