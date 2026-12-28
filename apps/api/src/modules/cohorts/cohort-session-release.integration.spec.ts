import { Client } from "pg";
import { PrismaClient } from "@prisma/client";
import { CohortsRepository } from "./cohorts.repository";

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
  throw new Error(
    "cohort-session-release.integration.spec.ts requires DATABASE_URL; do not skip this CAS integration test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

describe("R-40: release session CAS on real PostgreSQL", () => {
  let client: Client;
  let sessionId: bigint;
  let courseId: string;
  let versionId: string;
  let lessonId: string;
  let cohortId: string;

  beforeEach(async () => {
    client = new Client({ connectionString: DATABASE_URL });
    await client.connect();

    const course = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id",
      [`r40-course-${Date.now()}-${Math.random()}`, "R-40 integration course"],
    );
    courseId = course.rows[0]?.id ?? "";
    const version = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id",
      [courseId, `r40-${Date.now()}-${Math.random()}`, "R-40 version"],
    );
    versionId = version.rows[0]?.id ?? "";
    const lesson = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, $2) RETURNING id",
      [versionId, "R-40 lesson"],
    );
    lessonId = lesson.rows[0]?.id ?? "";
    const cohort = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, CURRENT_DATE) RETURNING id",
      [courseId, versionId, `R40-${Date.now()}-${Math.random()}`, "R-40 cohort"],
    );
    cohortId = cohort.rows[0]?.id ?? "";
    const session = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, now(), $3) RETURNING id",
      [cohortId, lessonId, `r40-${Date.now()}-${Math.random()}@example.test`],
    );
    sessionId = BigInt(session.rows[0]?.id ?? "0");
  });

  afterEach(async () => {
    await client
      .query("DELETE FROM lop_hoc.cohort_sessions WHERE id = $1", [sessionId.toString()])
      .catch(() => undefined);
    await client
      .query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [cohortId])
      .catch(() => undefined);
    await client
      .query("DELETE FROM lop_hoc.lessons WHERE id = $1", [lessonId])
      .catch(() => undefined);
    await client
      .query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId])
      .catch(() => undefined);
    await client
      .query("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId])
      .catch(() => undefined);
    await client.end();
  });

  test("hai lời gọi song song chỉ một lần mở được, released_at chỉ ghi một lần", async () => {
    const prismaA = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const prismaB = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const repoA = new CohortsRepository(prismaA as never);
    const repoB = new CohortsRepository(prismaB as never);

    try {
      await prismaA.$connect();
      await prismaB.$connect();
      const [first, second] = await Promise.all([
        repoA.releaseSessionCas(sessionId),
        repoB.releaseSessionCas(sessionId),
      ]);

      expect([first, second].filter((row) => row !== null)).toHaveLength(1);
      const read = await client.query<{ released_at: Date | null }>(
        "SELECT released_at FROM lop_hoc.cohort_sessions WHERE id = $1",
        [sessionId.toString()],
      );
      expect(read.rows).toHaveLength(1);
      expect(read.rows[0]?.released_at).toBeInstanceOf(Date);
    } finally {
      await prismaA.$disconnect();
      await prismaB.$disconnect();
    }
  });
});
