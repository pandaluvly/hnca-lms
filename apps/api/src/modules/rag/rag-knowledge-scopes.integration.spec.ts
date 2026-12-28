import type { ConfigService } from "@nestjs/config";
import { PrismaClient } from "@prisma/client";
import type { EnvConfig } from "../../common/config/env.schema";
import type { AuditWriterService } from "../audit/audit-writer.service";
import type { CommercialService } from "../commercial/commercial.service";
import { CurriculumRepository } from "../curriculum/curriculum.repository";
import { CurriculumService } from "../curriculum/curriculum.service";
import { EnrollmentRepository } from "../enrollment/enrollment.repository";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import type { UsersService } from "../users/users.service";
import { KNOWLEDGE_DOCUMENT_SOURCE, QdrantVectorStoreAdapter } from "./qdrant-vector-store.adapter";
import { RagQueryService } from "./rag-query.service";
import type { EmbeddingClient } from "./rag.types";

/**
 * Tài liệu khoá/lớp (`.ai/DC-be-thong-tai-lieu-khoa-lop.md` §4) trên Postgres THẬT: phạm vi đọc
 * từ `enrollments` thật, filter là filter THẬT mà `QdrantVectorStoreAdapter` gửi tới
 * `QdrantClient.query` (chỉ chặn lời gọi mạng). Canh:
 *  - rò chéo lớp: học viên K02 không có `cohort_id` của K01 trong filter, có `course_id` chung;
 *  - không có ghi danh `active` (khách, `completed`, `deferred`) ⇒ không embed, không query.
 */
const DATABASE_URL = process.env.DATABASE_URL;

function assertNotProductionDatabase(databaseUrl: string | undefined): void {
  const match = /\/([^/?]+)(\?.*)?$/.exec(databaseUrl ?? "");
  const dbName = match?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(
      `DATABASE_URL ("${dbName ?? "?"}") is not unambiguously a test database; refusing integration test.`,
    );
  }
}

if (!DATABASE_URL) {
  throw new Error("rag-knowledge-scopes.integration.spec.ts requires DATABASE_URL; do not skip this test.");
}
assertNotProductionDatabase(DATABASE_URL);

function makeConfigService(): ConfigService<EnvConfig, true> {
  return {
    get: (key: string) => (key === "QDRANT_URL" ? "http://qdrant-not-called.invalid:6333" : undefined),
  } as unknown as ConfigService<EnvConfig, true>;
}

type QueryArgs = [string, { filter: unknown }];

describe("RagQueryService — phạm vi tài liệu khoá/lớp (Postgres thật)", () => {
  let prisma: PrismaClient;
  let service: RagQueryService;
  let qdrantQuery: jest.SpyInstance;
  let embedQuery: jest.Mock;
  const ids = {
    courses: [] as bigint[],
    versions: [] as bigint[],
    cohorts: [] as bigint[],
    users: [] as bigint[],
  };
  let courseA: bigint;
  let courseB: bigint;
  let k01: bigint;
  let k02: bigint;
  let k03: bigint;
  const users: Record<string, bigint> = {};

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    async function makeCourse(tag: string) {
      const course = await prisma.course.create({ data: { slug: `kd-${tag}-${suffix}`, title: `KD ${tag}` } });
      const version = await prisma.curriculumVersion.create({
        data: { courseId: course.id, versionCode: `kd-${tag}-${suffix}`, title: `KD ${tag} v1` },
      });
      ids.courses.push(course.id);
      ids.versions.push(version.id);
      return { courseId: course.id, versionId: version.id };
    }
    async function makeCohort(courseId: bigint, versionId: bigint, code: string) {
      const cohort = await prisma.cohort.create({
        data: {
          courseId,
          curriculumVersionId: versionId,
          code: `${code}-${suffix}`,
          title: code,
          startDate: new Date(),
          status: "in_progress",
        },
      });
      ids.cohorts.push(cohort.id);
      return cohort.id;
    }
    async function makeUser(tag: string, enrollments: Array<{ cohortId: bigint; status: string }>) {
      const user = await prisma.nguoiDung.create({
        data: { email: `kd-${tag}-${suffix}@example.test`, hoTen: `KD ${tag}` },
      });
      ids.users.push(user.id);
      for (const e of enrollments) {
        await prisma.enrollment.create({
          data: {
            userId: user.id,
            cohortId: e.cohortId,
            status: e.status,
            activatedAt: new Date(),
            completedAt: e.status === "completed" ? new Date() : null,
          },
        });
      }
      users[tag] = user.id;
    }

    const a = await makeCourse("a");
    const b = await makeCourse("b");
    courseA = a.courseId;
    courseB = b.courseId;
    k01 = await makeCohort(a.courseId, a.versionId, "KD-K01");
    k02 = await makeCohort(a.courseId, a.versionId, "KD-K02");
    k03 = await makeCohort(b.courseId, b.versionId, "KD-K03");

    await makeUser("k01-active", [{ cohortId: k01, status: "active" }]);
    await makeUser("k02-active", [
      { cohortId: k02, status: "active" },
      { cohortId: k01, status: "withdrawn" },
    ]);
    await makeUser("hai-khoa", [
      { cohortId: k02, status: "active" },
      { cohortId: k03, status: "active" },
    ]);
    await makeUser("completed", [{ cohortId: k01, status: "completed" }]);
    await makeUser("deferred", [{ cohortId: k01, status: "deferred" }]);
    await makeUser("khach", []);

    const enrollmentService = new EnrollmentService(
      prisma as never,
      new EnrollmentRepository(prisma as never),
      {} as CommercialService,
      new OutboxWriterService(),
      {} as AuditWriterService,
      {} as UsersService,
    );
    const curriculumService = new CurriculumService(
      prisma as never,
      new CurriculumRepository(prisma as never),
      new OutboxWriterService(),
      {} as AuditWriterService,
    );
    const adapter = new QdrantVectorStoreAdapter(makeConfigService());
    const client = (adapter as unknown as { client: { query: (...args: unknown[]) => Promise<unknown> } }).client;
    qdrantQuery = jest.spyOn(client, "query").mockResolvedValue({ points: [] });
    embedQuery = jest.fn().mockResolvedValue([0.1, 0.2, 0.3]);
    const embeddingClient: EmbeddingClient = { embedQuery };
    service = new RagQueryService(prisma as never, enrollmentService, curriculumService, adapter, embeddingClient);
  }, 60_000);

  beforeEach(() => {
    qdrantQuery.mockClear();
    embedQuery.mockClear();
  });

  afterAll(async () => {
    await prisma.enrollment.deleteMany({ where: { userId: { in: ids.users } } }).catch(() => undefined);
    await prisma.nguoiDung.deleteMany({ where: { id: { in: ids.users } } }).catch(() => undefined);
    await prisma.cohort.deleteMany({ where: { id: { in: ids.cohorts } } }).catch(() => undefined);
    await prisma.curriculumVersion.deleteMany({ where: { id: { in: ids.versions } } }).catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: { in: ids.courses } } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  function sentFilter(): unknown {
    expect(qdrantQuery).toHaveBeenCalledTimes(1);
    return (qdrantQuery.mock.calls[0] as QueryArgs)[1].filter;
  }

  function expectedFilter(courseIds: bigint[], cohortIds: bigint[]) {
    return {
      must: [
        { key: "source", match: { value: KNOWLEDGE_DOCUMENT_SOURCE } },
        {
          should: [
            {
              must: [
                { key: "scope", match: { value: "course" } },
                { key: "course_id", match: { any: courseIds.map(Number) } },
              ],
            },
            {
              must: [
                { key: "scope", match: { value: "cohort" } },
                { key: "cohort_id", match: { any: cohortIds.map(Number) } },
              ],
            },
            // Q2 (`.ai/DC-tai-lieu-kien-thuc-chung.md`): có ghi danh active ⇒ kèm kiến thức chung.
            { must: [{ key: "scope", match: { value: "global" } }] },
          ],
        },
      ],
    };
  }

  test("rò chéo lớp: học viên K02 (cùng khoá với K01) có tài liệu khoá chung + K02, KHÔNG có K01", async () => {
    await service.queryKnowledgeDocuments({ actorUserId: users["k02-active"]!, queryText: "buổi bù" });

    const filter = sentFilter();
    expect(filter).toEqual(expectedFilter([courseA], [k02]));
    expect(JSON.stringify(filter)).not.toContain(`"any":[${Number(k01)}]`);
  });

  test("học viên K01 có K01, không có K02", async () => {
    await service.queryKnowledgeDocuments({ actorUserId: users["k01-active"]!, queryText: "buổi bù" });

    expect(sentFilter()).toEqual(expectedFilter([courseA], [k01]));
  });

  test("học hai khoá: phạm vi gồm cả hai khoá và đúng hai lớp đang học", async () => {
    await service.queryKnowledgeDocuments({ actorUserId: users["hai-khoa"]!, queryText: "sổ tay" });

    const filter = sentFilter() as ReturnType<typeof expectedFilter>;
    const [courseBranch, cohortBranch] = filter.must[1]!.should!;
    expect((courseBranch!.must[1]!.match as { any: number[] }).any.sort()).toEqual([Number(courseA), Number(courseB)].sort());
    expect((cohortBranch!.must[1]!.match as { any: number[] }).any.sort()).toEqual([Number(k02), Number(k03)].sort());
  });

  test.each(["khach", "completed", "deferred"])("%s: không có ghi danh active ⇒ không embed, không gọi Qdrant, trả rỗng", async (tag) => {
    const result = await service.queryKnowledgeDocuments({ actorUserId: users[tag]!, queryText: "sổ tay" });

    expect(result).toEqual({ results: [] });
    expect(embedQuery).not.toHaveBeenCalled();
    expect(qdrantQuery).not.toHaveBeenCalled();
  });

  test("kênh lớp/staff: phạm vi của lớp K02 là khoá A + K02", async () => {
    await service.queryCohortKnowledgeDocuments({ cohortId: k02, queryText: "sổ tay" });

    expect(sentFilter()).toEqual(expectedFilter([courseA], [k02]));
  });

  test("lớp không tồn tại ⇒ không gọi Qdrant", async () => {
    const result = await service.queryCohortKnowledgeDocuments({ cohortId: -1n, queryText: "sổ tay" });

    expect(result).toEqual({ results: [] });
    expect(qdrantQuery).not.toHaveBeenCalled();
  });
});
