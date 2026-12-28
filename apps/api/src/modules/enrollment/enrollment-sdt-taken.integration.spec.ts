import { PrismaClient } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { AuditWriterService } from "../audit/audit-writer.service";
import type { CommercialService } from "../commercial/commercial.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { UsersRepository } from "../users/users.repository";
import { UsersService } from "../users/users.service";
import { EnrollmentRepository } from "./enrollment.repository";
import { EnrollmentService } from "./enrollment.service";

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
    "enrollment-sdt-taken.integration.spec.ts requires DATABASE_URL; do not skip this transaction integration test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

describe("POST /v1/enrollments — SDT_TAKEN (integration thật trên PostgreSQL)", () => {
  let prisma: PrismaClient;
  let enrollmentService: EnrollmentService;
  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  let ownerId: bigint;
  let candidateEmail: string;
  let correlationId: string;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const usersService = new UsersService(
      new UsersRepository(prisma as never),
      prisma as never,
    );
    enrollmentService = new EnrollmentService(
      prisma as never,
      new EnrollmentRepository(prisma as never),
      {} as CommercialService,
      new OutboxWriterService(),
      {} as AuditWriterService,
      usersService,
    );

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    candidateEmail = `hs-sdt-candidate-${suffix}@example.test`;
    correlationId = `hs-sdt-${suffix}`;

    const course = await prisma.course.create({
      data: { slug: `hs-sdt-course-${suffix}`, title: "HS SDT course" },
    });
    courseId = course.id;
    const version = await prisma.curriculumVersion.create({
      data: {
        courseId,
        versionCode: `hs-sdt-${suffix}`,
        title: "HS SDT version",
      },
    });
    versionId = version.id;
    const cohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `HS-SDT-${suffix}`,
        title: "HS SDT cohort",
        startDate: new Date(),
        status: "enrollment_open",
        zaloGroupInviteUrl: "https://zalo.me/g/hssdt",
      },
    });
    cohortId = cohort.id;
    const owner = await prisma.nguoiDung.create({
      data: {
        email: `hs-sdt-enrollment-owner-${suffix}@example.test`,
        hoTen: "HS Enrollment Sdt Owner",
        sdt: "0987654321",
      },
    });
    ownerId = owner.id;
  }, 60_000);

  afterAll(async () => {
    const candidates = await prisma.nguoiDung.findMany({
      where: { email: candidateEmail },
      select: { id: true },
    });
    const candidateIds = candidates.map((candidate) => candidate.id);
    await prisma.outboxEvent
      .deleteMany({ where: { correlationId } })
      .catch(() => undefined);
    await prisma.enrollment
      .deleteMany({ where: { cohortId } })
      .catch(() => undefined);
    if (candidateIds.length > 0) {
      await prisma.userRole
        .deleteMany({ where: { userId: { in: candidateIds } } })
        .catch(() => undefined);
      await prisma.nguoiDung
        .deleteMany({ where: { id: { in: candidateIds } } })
        .catch(() => undefined);
    }
    await prisma.nguoiDung
      .deleteMany({ where: { id: ownerId } })
      .catch(() => undefined);
    await prisma.cohort
      .deleteMany({ where: { id: cohortId } })
      .catch(() => undefined);
    await prisma.curriculumVersion
      .deleteMany({ where: { id: versionId } })
      .catch(() => undefined);
    await prisma.course
      .deleteMany({ where: { id: courseId } })
      .catch(() => undefined);
    await prisma.$disconnect();
  });

  test.each(["+84987654321", "0084987654321", "+00 84 987 654 321"])(
    "user mới có sdt trùng viết %s -> 409 SDT_TAKEN và transaction không để lại user, enrollment, outbox",
    async (sdt) => {
      const error = await enrollmentService
        .createEnrollment(
          {
            cohortId: cohortId.toString(),
            email: candidateEmail,
            hoTen: "HS Sdt Candidate",
            sdt,
            dongYNhanTin: false,
          },
          correlationId,
        )
        .catch((err: unknown) => err);

      await expect(
        prisma.nguoiDung.count({ where: { email: candidateEmail } }),
      ).resolves.toBe(0);
      await expect(
        prisma.enrollment.count({ where: { cohortId } }),
      ).resolves.toBe(0);
      await expect(
        prisma.outboxEvent.count({
          where: { eventType: "enrollment.created", correlationId },
        }),
      ).resolves.toBe(0);
      expect(error).toBeInstanceOf(HncaException);
      expect((error as HncaException).code).toBe("SDT_TAKEN");
      expect((error as HncaException).getStatus()).toBe(409);
    },
  );
});
