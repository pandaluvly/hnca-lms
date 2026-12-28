import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { AuditWriterService } from "../audit/audit-writer.service";
import { ZaloStaffGroupsService } from "./zalo-staff-groups.service";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL is required");

describe("ZaloStaffGroupsService (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let service: ZaloStaffGroupsService;
  let actorId: bigint;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    await prisma.$connect();
    service = new ZaloStaffGroupsService(prisma as never, new AuditWriterService());
    const user = await prisma.nguoiDung.create({ data: { email: `staff-group-${randomUUID()}@example.test`, hoTen: "Staff group test" } });
    actorId = user.id;
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM he_thong.zalo_staff_groups WHERE created_by = ${actorId} OR removed_by = ${actorId}`;
    await prisma.$disconnect();
  });

  it("adds and removes a staff group with only the hnca_api_user grants", async () => {
    const apiUrl = process.env.TEST_HNCA_API_USER_URL;
    if (!apiUrl) throw new Error("TEST_HNCA_API_USER_URL is required");
    const apiPrisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });
    try {
      const apiService = new ZaloStaffGroupsService(apiPrisma as never, new AuditWriterService());
      const chatId = `zalo-staff-api-role-${randomUUID()}`;
      await apiService.add(chatId, actorId);
      await apiService.remove(chatId, actorId);
      const rows = await prisma.$queryRaw<Array<{ removed_at: Date | null }>>`
        SELECT removed_at FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = ${chatId}`;
      expect(rows).toHaveLength(1);
      expect(rows[0].removed_at).not.toBeNull();
    } finally {
      await apiPrisma.$disconnect();
    }
  });

  it("writes add/remove and their audit rows in the same DB transaction", async () => {
    const chatId = `zalo-staff-${randomUUID()}`;
    await service.add(chatId, actorId);
    const active = await prisma.$queryRaw<Array<{ id: bigint; removed_at: Date | null }>>`
      SELECT id, removed_at FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = ${chatId}`;
    expect(active).toHaveLength(1);
    expect(active[0].removed_at).toBeNull();
    await service.remove(chatId, actorId);
    const audits = await prisma.auditLog.findMany({ where: { actorId, action: { in: ["web.zalo_staff_group.add", "web.zalo_staff_group.remove"] } }, orderBy: { id: "asc" } });
    expect(audits.slice(-2).map((row) => row.action)).toEqual(["web.zalo_staff_group.add", "web.zalo_staff_group.remove"]);
    expect(audits.slice(-2).map((row) => row.resourceId)).toEqual([active[0].id, active[0].id]);
  });

  it("refuses a group that is already a class group", async () => {
    const marker = randomUUID();
    const course = await prisma.course.create({ data: { slug: `staff-group-${marker}`, title: "Staff group" } });
    const version = await prisma.curriculumVersion.create({ data: { courseId: course.id, versionCode: "v1", title: "Staff group" } });
    const cohort = await prisma.cohort.create({ data: { courseId: course.id, curriculumVersionId: version.id, code: `staff-group-${marker}`, title: "Staff group", startDate: new Date() } });
    const chatId = `zalo-class-${marker}`;
    await prisma.$executeRaw`INSERT INTO he_thong.zalo_group_cohorts (zalo_chat_id, cohort_id) VALUES (${chatId}, ${cohort.id})`;
    await expect(service.add(chatId, actorId)).rejects.toMatchObject({ code: "ZALO_GROUP_ASSIGNMENT_CONFLICT" });
    await prisma.$executeRaw`DELETE FROM he_thong.zalo_group_cohorts WHERE zalo_chat_id = ${chatId}`;
    await prisma.cohort.delete({ where: { id: cohort.id } });
    await prisma.curriculumVersion.delete({ where: { id: version.id } });
    await prisma.course.delete({ where: { id: course.id } });
  });

  it.each([
    ["23505", "unique violation from the exclusion trigger"],
    ["P0001", "custom exclusion-trigger violation"],
  ])("maps raw SQLSTATE %s to ZALO_GROUP_ASSIGNMENT_CONFLICT", async (sqlState) => {
    const conflict = { code: "P2010", meta: { code: sqlState, message: "ZALO_GROUP_ASSIGNMENT_CONFLICT" } };
    const failingPrisma = { $transaction: jest.fn().mockRejectedValue(conflict) };
    const failingService = new ZaloStaffGroupsService(failingPrisma as never, new AuditWriterService());

    await expect(failingService.add(`zalo-conflict-${randomUUID()}`, actorId)).rejects.toMatchObject({
      code: "ZALO_GROUP_ASSIGNMENT_CONFLICT",
      getStatus: expect.any(Function),
    });
  });

  it("serializes a class-group insert against the service and returns the conflict instead of a 500", async () => {
    const marker = randomUUID();
    const chatId = `zalo-concurrent-${marker}`;
    const course = await prisma.course.create({ data: { slug: `staff-concurrent-${marker}`, title: "Staff concurrent" } });
    const version = await prisma.curriculumVersion.create({ data: { courseId: course.id, versionCode: "v1", title: "Staff concurrent" } });
    const cohort = await prisma.cohort.create({ data: { courseId: course.id, curriculumVersionId: version.id, code: `staff-concurrent-${marker}`, title: "Staff concurrent", startDate: new Date() } });
    const pool = new Pool({ connectionString: DATABASE_URL });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("INSERT INTO he_thong.zalo_group_cohorts (zalo_chat_id, cohort_id) VALUES ($1, $2)", [chatId, cohort.id]);
      const internalAttempt = service.add(chatId, actorId);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await client.query("COMMIT");

      await expect(internalAttempt).rejects.toMatchObject({ code: "ZALO_GROUP_ASSIGNMENT_CONFLICT" });
      const assignments = await prisma.$queryRaw<Array<{ class_count: bigint; staff_count: bigint }>>`
        SELECT
          (SELECT count(*) FROM he_thong.zalo_group_cohorts WHERE zalo_chat_id = ${chatId}) AS class_count,
          (SELECT count(*) FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = ${chatId} AND removed_at IS NULL) AS staff_count
      `;
      expect(assignments[0]).toEqual({ class_count: 1n, staff_count: 0n });
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
      await pool.end();
      await prisma.$executeRaw`DELETE FROM he_thong.zalo_group_cohorts WHERE zalo_chat_id = ${chatId}`;
      await prisma.cohort.delete({ where: { id: cohort.id } });
      await prisma.curriculumVersion.delete({ where: { id: version.id } });
      await prisma.course.delete({ where: { id: course.id } });
    }
  });

  it("rolls back both the staff-group change and audit row when auditing fails after its insert", async () => {
    const chatId = `zalo-audit-rollback-${randomUUID()}`;
    const audit = new AuditWriterService();
    const failingAudit = {
      async write(tx: Parameters<AuditWriterService["write"]>[0], entry: Parameters<AuditWriterService["write"]>[1]) {
        await audit.write(tx, entry);
        throw new Error("forced audit failure after insert");
      },
    };
    const failingService = new ZaloStaffGroupsService(prisma as never, failingAudit as never);

    await expect(failingService.add(chatId, actorId)).rejects.toThrow("forced audit failure after insert");
    const groups = await prisma.$queryRaw<Array<{ id: bigint }>>`SELECT id FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = ${chatId}`;
    const audits = await prisma.auditLog.findMany({ where: { actorId, action: "web.zalo_staff_group.add", afterState: { path: ["zalo_chat_id"], equals: chatId } } });
    expect(groups).toHaveLength(0);
    expect(audits).toHaveLength(0);
  });
});
