import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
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
    "cohorts.assign-trainer.integration.spec.ts requires DATABASE_URL; do not skip this idempotency integration test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

describe("Task 5: assign trainer idempotency on real PostgreSQL", () => {
  let client: Client;
  let courseId: string;
  let versionId: string;
  let cohortId: string;
  let trainerId: string;

  beforeEach(async () => {
    client = new Client({ connectionString: DATABASE_URL });
    await client.connect();
    const unique = `${Date.now()}-${Math.random()}`;

    const course = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id",
      [`task5-course-${unique}`, "Task 5 integration course"],
    );
    courseId = course.rows[0]?.id ?? "";
    const version = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id",
      [courseId, `task5-${unique}`, "Task 5 integration version"],
    );
    versionId = version.rows[0]?.id ?? "";
    const cohort = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, CURRENT_DATE) RETURNING id",
      [courseId, versionId, `TASK5-${unique}`, "Task 5 integration cohort"],
    );
    cohortId = cohort.rows[0]?.id ?? "";
    const trainer = await client.query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id",
      [`task5-${unique}@example.test`, "Task 5 integration trainer"],
    );
    trainerId = trainer.rows[0]?.id ?? "";
  });

  afterEach(async () => {
    await client
      .query(
        "DELETE FROM lop_hoc.trainer_assignments WHERE trainer_id = $1 AND cohort_id = $2",
        [trainerId, cohortId],
      )
      .catch(() => undefined);
    await client
      .query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [cohortId])
      .catch(() => undefined);
    await client
      .query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId])
      .catch(() => undefined);
    await client
      .query("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId])
      .catch(() => undefined);
    await client
      .query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [trainerId])
      .catch(() => undefined);
    await client.end();
  });

  test("gán cùng cặp hai lần không ném lỗi và DB có đúng một row", async () => {
    const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const repo = new CohortsRepository(prisma as never);

    try {
      await prisma.$connect();
      await expect(
        repo.assignTrainerIfAbsent(
          BigInt(trainerId),
          BigInt(cohortId),
          "lead_trainer",
        ),
      ).resolves.toBe(true);
      await expect(
        repo.assignTrainerIfAbsent(
          BigInt(trainerId),
          BigInt(cohortId),
          "lead_trainer",
        ),
      ).resolves.toBe(false);

      const count = await client.query<{ count: string }>(
        "SELECT count(*) FROM lop_hoc.trainer_assignments WHERE trainer_id = $1 AND cohort_id = $2",
        [trainerId, cohortId],
      );
      expect(count.rows[0]?.count).toBe("1");

      const readModel = await repo.findStaffCohorts(
        BigInt(trainerId),
        false,
        null,
        null,
        2,
      );
      expect(readModel).toHaveLength(1);
      expect(readModel[0]?.myRole).toBe("trainer");
      expect(readModel[0]).toMatchObject({ deliveryMode: "live", selfPacedPaceDays: null });

      await client.query(
        "UPDATE lop_hoc.cohorts SET delivery_mode = 'self_paced', self_paced_pace_days = 3 WHERE id = $1",
        [cohortId],
      );
      await expect(repo.findStaffCohorts(BigInt(trainerId), false, null, null, 2)).resolves.toEqual([
        expect.objectContaining({ deliveryMode: "self_paced", selfPacedPaceDays: 3 }),
      ]);
    } finally {
      await prisma.$disconnect();
    }
  });
});
