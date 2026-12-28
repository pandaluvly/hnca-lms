import type { PrismaService } from "../../common/database/prisma.service";
import { CurriculumRepository } from "./curriculum.repository";

describe("CurriculumRepository B16 authorization predicates", () => {
  it("API-BOT-21 released resource query includes actor enrollment and INV-RAG-001 gates in WHERE", async () => {
    const findFirst = jest.fn().mockResolvedValue(null);
    const repo = new CurriculumRepository({
      cohortSession: { findFirst },
    } as unknown as PrismaService);
    await expect(
      repo.findReleasedLessonResourcesForStudent(
        99n,
        7n,
        70n,
        3,
        new Date("2026-08-21T00:00:00Z"),
      ),
    ).resolves.toBeNull();
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          cohortId: 7n,
          releasePolicy: { not: "locked" },
          releasedAt: { not: null, lte: expect.any(Date) },
          lesson: { curriculumVersionId: 70n, orderIndex: 3 },
          cohort: {
            curriculumVersionId: 70n,
            enrollments: { some: { userId: 99n, status: "active" } },
          },
        }),
      }),
    );
  });
});

describe("CurriculumRepository.findAllowedLessonIdsForRag (B-RAG, §5 SPEC-rag)", () => {
  it("cohort không tồn tại -> null, KHÔNG gọi cohortSession.findMany", async () => {
    const findUnique = jest.fn().mockResolvedValue(null);
    const findMany = jest.fn();
    const repo = new CurriculumRepository({
      cohort: { findUnique },
      cohortSession: { findMany },
    } as unknown as PrismaService);

    await expect(
      repo.findAllowedLessonIdsForRag(999n, new Date("2026-08-21T00:00:00Z")),
    ).resolves.toBeNull();
    expect(findMany).not.toHaveBeenCalled();
  });

  it("WHERE khớp release-policy predicate (KHÔNG lọc theo enrollment — caller tự kiểm riêng), dedup lessonId", async () => {
    const findUnique = jest.fn().mockResolvedValue({ curriculumVersionId: 70n });
    const findMany = jest.fn().mockResolvedValue([
      { lesson: { id: 301n } },
      { lesson: { id: 301n } }, // reschedule tạo thêm row cho cùng lesson — phải dedup.
      { lesson: { id: 302n } },
    ]);
    const repo = new CurriculumRepository({
      cohort: { findUnique },
      cohortSession: { findMany },
    } as unknown as PrismaService);

    const now = new Date("2026-08-21T00:00:00Z");
    const result = await repo.findAllowedLessonIdsForRag(7n, now);

    expect(result).toEqual({
      curriculumVersionId: 70n,
      allowedLessonIds: [301n, 302n],
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          cohortId: 7n,
          releasePolicy: { not: "locked" },
          releasedAt: { not: null, lte: now },
          lesson: { curriculumVersionId: 70n },
        },
      }),
    );
  });

  it("0 session released -> allowedLessonIds rỗng (KHÔNG null — cohort tồn tại)", async () => {
    const findUnique = jest.fn().mockResolvedValue({ curriculumVersionId: 70n });
    const findMany = jest.fn().mockResolvedValue([]);
    const repo = new CurriculumRepository({
      cohort: { findUnique },
      cohortSession: { findMany },
    } as unknown as PrismaService);

    await expect(
      repo.findAllowedLessonIdsForRag(7n, new Date("2026-08-21T00:00:00Z")),
    ).resolves.toEqual({ curriculumVersionId: 70n, allowedLessonIds: [] });
  });
});

describe("CurriculumRepository.publishVersionCas (SEC-AUDIT-01, hợp đồng updatedAt)", () => {
  it("SEC-AUDIT-01 updatedAt trả về là CHÍNH giá trị ghi xuống DB (audit_logs.after_state không được lệch)", async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const repo = new CurriculumRepository({
      curriculumVersion: { updateMany },
    } as unknown as PrismaService);

    const result = await repo.publishVersionCas(1n);

    expect(result.count).toBe(1);
    // Cùng MỘT object Date đi vào `data.updatedAt` và đi ra ở giá trị trả về
    // — không phải hai `new Date()` khác nhau lệch vài mili-giây.
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 1n, status: "draft" },
      data: { status: "published", updatedAt: result.updatedAt },
    });
    expect(updateMany.mock.calls[0][0].data.updatedAt).toBe(result.updatedAt);
  });

  it("SEC-AUDIT-01 CAS trượt (count = 0) vẫn trả updatedAt — caller dựa vào count để quyết định, không dựa vào undefined", async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 0 });
    const repo = new CurriculumRepository({
      curriculumVersion: { updateMany },
    } as unknown as PrismaService);

    const result = await repo.publishVersionCas(1n);

    expect(result.count).toBe(0);
    expect(result.updatedAt).toBeInstanceOf(Date);
  });
});

// ---------------------------------------------------------------------------
// 7 lệnh khai sinh dữ liệu — lát A (lệnh 1-4), SPEC-web §8 v4.11.
// ---------------------------------------------------------------------------

describe("CurriculumRepository.createVersion (lệnh 2) — luôn draft", () => {
  it("hard-code status='draft' ở tầng repository, KHÔNG lấy từ input", async () => {
    const create = jest.fn().mockResolvedValue({
      id: 1n,
      courseId: 10n,
      versionCode: "K01",
      title: "Bản 1",
      status: "draft",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const repo = new CurriculumRepository({
      curriculumVersion: { create },
    } as unknown as PrismaService);

    await repo.createVersion({
      courseId: 10n,
      versionCode: "K01",
      title: "Bản 1",
    });

    // §8a mục 1: đây là chốt cuối cùng chống tạo thẳng `published`. DTO không
    // có field `status`, và ngay cả khi ai đó thêm vào `CreateCurriculumVersionInput`
    // thì dòng dưới đây vẫn đỏ.
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "draft" }),
      }),
    );
  });
});

describe("CurriculumRepository.findLessonWithVersionStatus (lệnh 4)", () => {
  function makeRepo(row: unknown) {
    const findUnique = jest.fn().mockResolvedValue(row);
    const repo = new CurriculumRepository({
      lesson: { findUnique },
    } as unknown as PrismaService);
    return { repo, findUnique };
  }

  it("lesson không tồn tại -> null", async () => {
    const { repo } = makeRepo(null);
    await expect(repo.findLessonWithVersionStatus(100n)).resolves.toBeNull();
  });

  it("map status của version chứa lesson, không phải của lesson", async () => {
    const { repo, findUnique } = makeRepo({
      id: 100n,
      curriculumVersionId: 1n,
      curriculumVersion: { status: "published" },
      assignment: null,
    });

    await expect(repo.findLessonWithVersionStatus(100n)).resolves.toEqual({
      id: 100n,
      curriculumVersionId: 1n,
      versionStatus: "published",
      hasAssignment: false,
    });
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 100n } }),
    );
  });

  // Đây là chỗ dễ sai âm thầm nhất của hàm này: quan hệ 1-1 trả `null` khi
  // chưa có assignment, và một object khi đã có. Dùng truthiness trên object
  // thì đúng, nhưng đọc nhầm sang `length` hay `!== undefined` thì `hasAssignment`
  // luôn true ⇒ lệnh 4 không bao giờ tạo được assignment nào.
  it("assignment tồn tại -> hasAssignment = true", async () => {
    const { repo } = makeRepo({
      id: 100n,
      curriculumVersionId: 1n,
      curriculumVersion: { status: "draft" },
      assignment: { id: 500n },
    });
    await expect(repo.findLessonWithVersionStatus(100n)).resolves.toMatchObject(
      { hasAssignment: true },
    );
  });
});

describe("CurriculumRepository.courseExists (lệnh 2)", () => {
  it.each([
    [null, false],
    [{ id: 10n }, true],
  ])("row %p -> %p", async (row, expected) => {
    const repo = new CurriculumRepository({
      course: { findUnique: jest.fn().mockResolvedValue(row) },
    } as unknown as PrismaService);
    await expect(repo.courseExists(10n)).resolves.toBe(expected);
  });
});
