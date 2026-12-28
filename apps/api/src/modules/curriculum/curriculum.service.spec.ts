import { Prisma } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { PrismaService } from "../../common/database/prisma.service";
import type { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import type { StorageService } from "../storage/storage.service";
import type { CurriculumRepository } from "./curriculum.repository";
import { CurriculumService } from "./curriculum.service";
import type {
  CurriculumVersionRecord,
  LessonWithChildrenRecord,
} from "./curriculum.types";
import {
  curriculumPublishedEmitSchema,
  curriculumClonedEmitSchema,
} from "../events/dto/outbox-event-emit.schemas";

/**
 * `$transaction` mock chạy callback ngay với MỘT object `tx` cố định — cho
 * phép test khẳng định business write + outbox emit cùng transaction
 * (checklist self-review #2, RESUME §5.1) bằng cách so sánh identity `tx`.
 */
function makePrisma(): { prisma: PrismaService; tx: unknown } {
  const tx = { marker: "fake-tx" };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(tx),
    ),
  };
  return { prisma: prisma as unknown as PrismaService, tx };
}

function makeRepo(
  overrides: Partial<Record<keyof CurriculumRepository, jest.Mock>> = {},
): CurriculumRepository {
  return {
    createCourse: jest.fn(),
    courseExists: jest.fn(),
    lockVersionForUpdate: jest.fn(),
    findLessonWithVersionStatus: jest.fn(),
    findVersionById: jest.fn(),
    countLessons: jest.fn(),
    publishVersionCas: jest.fn(),
    createVersion: jest.fn(),
    findLessonsWithChildren: jest.fn(),
    createLesson: jest.fn(),
    createAssignment: jest.fn(),
    createLessonResource: jest.fn(),
    resolveActiveEnrollmentForResources: jest.fn(),
    findReleasedLessonResourcesForStudent: jest.fn(),
    findContextCacheDigestSource: jest.fn(),
    findAllowedLessonIdsForRag: jest.fn(),
    ...overrides,
  } as unknown as CurriculumRepository;
}

function makeStorage(): StorageService {
  return {
    signDownloadUrl: jest.fn().mockResolvedValue("https://r2.example/signed"),
  } as unknown as StorageService;
}

function makeAudit(): AuditWriterService {
  return {
    write: jest.fn().mockResolvedValue(undefined),
  } as unknown as AuditWriterService;
}

/**
 * Đường Web: actor thật + ip/user-agent thật (khác đường Bot Gateway — ghi
 * `null` cả hai, xem `audit.types.ts`).
 */
const AUDIT_CTX: AuditContext = {
  actorId: 42n,
  kenh: "web",
  ipAddress: "203.0.113.7",
  userAgent: "Mozilla/5.0 (jest)",
};

function makeOutbox(): OutboxWriterService {
  return {
    emit: jest.fn().mockResolvedValue({ eventId: "evt-1" }),
  } as unknown as OutboxWriterService;
}

const DRAFT_VERSION: CurriculumVersionRecord = {
  id: 1n,
  courseId: 10n,
  versionCode: "K01",
  title: "Hưng Nghiệp Cùng AI — Nâng cao",
  status: "draft",
  createdAt: new Date("2026-08-01T00:00:00Z"),
  updatedAt: new Date("2026-08-01T00:00:00Z"),
};

/**
 * Thời điểm `publishVersionCas` "ghi" xuống DB — repository trả ngược lên để
 * `audit_logs.after_state.updated_at` là ĐÚNG giá trị đã lưu, không phải một
 * `new Date()` khác sinh ở tầng service.
 */
const PUBLISHED_AT = new Date("2026-08-27T10:00:00.000Z");

function makeP2002Error(): Prisma.PrismaClientKnownRequestError {
  const err = Object.create(
    Prisma.PrismaClientKnownRequestError.prototype,
  ) as Prisma.PrismaClientKnownRequestError;
  return Object.assign(err, {
    name: "PrismaClientKnownRequestError",
    message: "Unique constraint failed on the fields: (`course_id`,`version_code`)",
    code: "P2002",
    clientVersion: "6.19.3",
  });
}

describe("CurriculumService.publishVersion", () => {
  it("draft + >=1 lesson -> publish thành công, outbox emit cùng tx", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findVersionById: jest.fn().mockResolvedValue(DRAFT_VERSION),
      countLessons: jest.fn().mockResolvedValue(3),
      publishVersionCas: jest
        .fn()
        .mockResolvedValue({ count: 1, updatedAt: PUBLISHED_AT }),
    });
    const outbox = makeOutbox();
    const service = new CurriculumService(prisma, repo, outbox, makeAudit());

    const result = await service.publishVersion(1n, AUDIT_CTX, "cid-1");

    expect(result).toMatchObject({ id: "1", status: "published" });
    expect(repo.publishVersionCas).toHaveBeenCalledWith(1n, { tx });
    expect(outbox.emit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        eventType: "curriculum.published",
        aggregateId: 1n,
        correlationId: "cid-1",
      }),
    );
    expect(() =>
      curriculumPublishedEmitSchema.parse(
        (outbox.emit as jest.Mock).mock.calls[0][1],
      ),
    ).not.toThrow();
  });

  it("version không tồn tại -> NOT_FOUND", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ findVersionById: jest.fn().mockResolvedValue(null) });
    const service = new CurriculumService(prisma, repo, makeOutbox(), makeAudit());

    await expect(service.publishVersion(999n, AUDIT_CTX)).rejects.toMatchObject({
      code: "NOT_FOUND",
    } as Partial<HncaException>);
  });

  it("status != draft -> CURRICULUM_ALREADY_PUBLISHED, không đụng countLessons/CAS/outbox", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findVersionById: jest
        .fn()
        .mockResolvedValue({ ...DRAFT_VERSION, status: "published" }),
    });
    const outbox = makeOutbox();
    const service = new CurriculumService(prisma, repo, outbox, makeAudit());

    await expect(service.publishVersion(1n, AUDIT_CTX)).rejects.toMatchObject({
      code: "CURRICULUM_ALREADY_PUBLISHED",
    } as Partial<HncaException>);
    expect(repo.countLessons).not.toHaveBeenCalled();
    expect(repo.publishVersionCas).not.toHaveBeenCalled();
    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("0 lesson -> EMPTY_CURRICULUM, không CAS/outbox", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findVersionById: jest.fn().mockResolvedValue(DRAFT_VERSION),
      countLessons: jest.fn().mockResolvedValue(0),
    });
    const outbox = makeOutbox();
    const service = new CurriculumService(prisma, repo, outbox, makeAudit());

    await expect(service.publishVersion(1n, AUDIT_CTX)).rejects.toMatchObject({
      code: "EMPTY_CURRICULUM",
    } as Partial<HncaException>);
    expect(repo.publishVersionCas).not.toHaveBeenCalled();
    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("CAS UPDATE affected 0 (race) -> CURRICULUM_ALREADY_PUBLISHED, outbox không emit", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findVersionById: jest.fn().mockResolvedValue(DRAFT_VERSION),
      countLessons: jest.fn().mockResolvedValue(3),
      publishVersionCas: jest
        .fn()
        .mockResolvedValue({ count: 0, updatedAt: PUBLISHED_AT }),
    });
    const outbox = makeOutbox();
    const service = new CurriculumService(prisma, repo, outbox, makeAudit());

    await expect(service.publishVersion(1n, AUDIT_CTX)).rejects.toMatchObject({
      code: "CURRICULUM_ALREADY_PUBLISHED",
    } as Partial<HncaException>);
    expect(outbox.emit).not.toHaveBeenCalled();
  });
});

describe("CurriculumService B16 reads", () => {
  it("API-BOT-21 happy: external URL direct, private resource signed at 900s", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      resolveActiveEnrollmentForResources: jest.fn().mockResolvedValue({
        cohortId: 7n,
        curriculumVersionId: 70n,
      }),
      findReleasedLessonResourcesForStudent: jest.fn().mockResolvedValue({
        lessonTitle: "RAG",
        resources: [
          { title: "Link", resourceType: "external_link", storageKey: null, externalUrl: "https://example.com" },
          { title: "Slide", resourceType: "slide_pdf", storageKey: "slides/1.pdf", externalUrl: null },
        ],
      }),
    });
    const storage = makeStorage();
    const service = new CurriculumService(prisma, repo, makeOutbox(), makeAudit(), storage);
    await expect(service.getLessonResources(42n, 7n, 3)).resolves.toEqual({
      session_order: 3,
      lesson_title: "RAG",
      resources: [
        { title: "Link", resource_type: "external_link", url: "https://example.com" },
        { title: "Slide", resource_type: "slide_pdf", url: "https://r2.example/signed" },
      ],
    });
    expect(storage.signDownloadUrl).toHaveBeenCalledWith("slides/1.pdf", 900);
  });

  it("API-BOT-21 IDOR or locked/nonexistent lesson -> same LOCKED_CURRICULUM_ACCESS", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      resolveActiveEnrollmentForResources: jest.fn().mockResolvedValue(null),
    });
    const service = new CurriculumService(prisma, repo, makeOutbox(), makeAudit(), makeStorage());
    await expect(service.getLessonResources(999n, 7n, 3)).rejects.toMatchObject({
      code: "LOCKED_CURRICULUM_ACCESS",
    });
    expect(repo.findReleasedLessonResourcesForStudent).not.toHaveBeenCalled();
  });

  it("API-BOT-22 happy: stable SHA-256 digest and no ownership input", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findContextCacheDigestSource: jest.fn().mockResolvedValue({
        cohortId: 7n,
        curriculumVersionId: 70n,
        versionTag: "v2",
        releasedSessions: [1, 3],
      }),
    });
    const service = new CurriculumService(prisma, repo, makeOutbox(), makeAudit());
    const result = await service.getContextCacheDigest(7n);
    expect(result).toEqual({
      cohort_id: 7,
      curriculum_version_id: 70,
      version_tag: "v2",
      released_sessions: [1, 3],
      cache_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(repo.findContextCacheDigestSource).toHaveBeenCalledWith(7n, expect.any(Date));
  });

  it("API-BOT-22 missing cohort -> COHORT_NOT_FOUND", async () => {
    const { prisma } = makePrisma();
    const service = new CurriculumService(
      prisma,
      makeRepo({ findContextCacheDigestSource: jest.fn().mockResolvedValue(null) }),
      makeOutbox(),
      makeAudit(),
    );
    await expect(service.getContextCacheDigest(999n)).rejects.toMatchObject({
      code: "COHORT_NOT_FOUND",
    });
  });
});

describe("CurriculumService.resolveAllowedLessonsForRag (B-RAG, §5 SPEC-rag)", () => {
  it("delegate nguyên vẹn sang repo với new Date(), trả nguyên kết quả (KHÔNG kiểm enrollment ở đây)", async () => {
    const { prisma } = makePrisma();
    const repoResult = { curriculumVersionId: 70n, allowedLessonIds: [301n, 302n] };
    const repo = makeRepo({
      findAllowedLessonIdsForRag: jest.fn().mockResolvedValue(repoResult),
    });
    const service = new CurriculumService(prisma, repo, makeOutbox(), makeAudit());

    await expect(service.resolveAllowedLessonsForRag(7n)).resolves.toEqual(repoResult);
    expect(repo.findAllowedLessonIdsForRag).toHaveBeenCalledWith(7n, expect.any(Date));
  });

  it("cohort không tồn tại -> null (caller RagQueryService tự map ra LOCKED_CURRICULUM_ACCESS)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findAllowedLessonIdsForRag: jest.fn().mockResolvedValue(null),
    });
    const service = new CurriculumService(prisma, repo, makeOutbox(), makeAudit());

    await expect(service.resolveAllowedLessonsForRag(999n)).resolves.toBeNull();
  });
});

describe("CurriculumService.cloneVersion", () => {
  const PUBLISHED_SOURCE: CurriculumVersionRecord = {
    ...DRAFT_VERSION,
    status: "published",
  };

  it("source không tồn tại -> SOURCE_NOT_FOUND", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ findVersionById: jest.fn().mockResolvedValue(null) });
    const service = new CurriculumService(prisma, repo, makeOutbox(), makeAudit());

    await expect(
      service.cloneVersion(1n, { versionCode: "K02" }, AUDIT_CTX),
    ).rejects.toMatchObject({ code: "SOURCE_NOT_FOUND" } as Partial<HncaException>);
  });

  it("source status = draft -> SOURCE_NOT_FOUND (chỉ published/archived clone được)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findVersionById: jest.fn().mockResolvedValue(DRAFT_VERSION),
    });
    const service = new CurriculumService(prisma, repo, makeOutbox(), makeAudit());

    await expect(
      service.cloneVersion(1n, { versionCode: "K02" }, AUDIT_CTX),
    ).rejects.toMatchObject({ code: "SOURCE_NOT_FOUND" } as Partial<HncaException>);
  });

  it("deep clone thành công: lessons + assignment (1-1) + resources (1-N), outbox emit cùng tx", async () => {
    const { prisma, tx } = makePrisma();
    const newVersion: CurriculumVersionRecord = {
      id: 99n,
      courseId: 10n,
      versionCode: "K02",
      title: "Hưng Nghiệp Cùng AI — Nâng cao (Clone)",
      status: "draft",
      createdAt: new Date("2026-08-20T00:00:00Z"),
      updatedAt: new Date("2026-08-20T00:00:00Z"),
    };
    const sourceLessons: LessonWithChildrenRecord[] = [
      {
        orderIndex: 1,
        title: "Buổi 1",
        description: null,
        videoProvider: "youtube",
        videoId: "abc",
        completionPolicy: "video_and_submission",
        assignment: {
          title: "BTVN 1",
          promptMarkdown: "Làm gì đó",
          maxScore: new Prisma.Decimal("10.00"),
          passingScore: new Prisma.Decimal("5.00"),
          maxAttempts: 3,
        },
        resources: [
          {
            title: "Slide buổi 1",
            resourceType: "slide_pdf",
            storageKey: "key-1",
            externalUrl: null,
            fileSizeBytes: 1024n,
          },
        ],
      },
      {
        orderIndex: 2,
        title: "Buổi 2",
        description: null,
        videoProvider: "youtube",
        videoId: "def",
        completionPolicy: "video_only",
        assignment: null,
        resources: [],
      },
    ];

    const repo = makeRepo({
      findVersionById: jest.fn().mockResolvedValue(PUBLISHED_SOURCE),
      createVersion: jest.fn().mockResolvedValue(newVersion),
      findLessonsWithChildren: jest.fn().mockResolvedValue(sourceLessons),
      createLesson: jest
        .fn()
        .mockResolvedValueOnce({ id: 201n })
        .mockResolvedValueOnce({ id: 202n }),
    });
    const outbox = makeOutbox();
    const service = new CurriculumService(prisma, repo, outbox, makeAudit());

    const result = await service.cloneVersion(
      1n,
      { versionCode: "K02" },
      AUDIT_CTX,
      "cid-2",
    );

    expect(result).toMatchObject({ id: "99", status: "draft" });
    expect(repo.createVersion).toHaveBeenCalledWith(
      { courseId: 10n, versionCode: "K02", title: PUBLISHED_SOURCE.title + " (Clone)" },
      { tx },
    );
    expect(repo.createLesson).toHaveBeenCalledTimes(2);
    expect(repo.createLesson).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ curriculumVersionId: 99n, orderIndex: 1 }),
      { tx },
    );
    expect(repo.createAssignment).toHaveBeenCalledTimes(1);
    expect(repo.createAssignment).toHaveBeenCalledWith(
      expect.objectContaining({ lessonId: 201n, title: "BTVN 1" }),
      { tx },
    );
    expect(repo.createLessonResource).toHaveBeenCalledTimes(1);
    expect(repo.createLessonResource).toHaveBeenCalledWith(
      expect.objectContaining({ lessonId: 201n, title: "Slide buổi 1" }),
      { tx },
    );
    expect(outbox.emit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        eventType: "curriculum.cloned",
        aggregateId: 99n,
        payload: expect.objectContaining({ cloned_lesson_count: 2 }),
      }),
    );
    expect(() =>
      curriculumClonedEmitSchema.parse(
        (outbox.emit as jest.Mock).mock.calls[0][1],
      ),
    ).not.toThrow();
  });

  // CONTRA-PENDING ĐÃ ĐÓNG (v4.12, Panda chốt 06/09/2026): §8 dòng
  // `:id/clone` (`SPEC-web.md`) nay liệt kê `409 VERSION_CODE_TAKEN` bên cạnh
  // `404 SOURCE_NOT_FOUND`, nên nhánh này hết placeholder `BAD_REQUEST`.
  // Trước đó §8 chỉ freeze mã này cho `POST /v1/curriculum-versions`, và bản
  // sửa 2026-09-05 tự dùng lại nó đã bị review độc lập bác ĐÚNG — lần này
  // sửa §8 trước, rồi mới sửa code.
  it("trùng (course_id, version_code) (P2002) -> 409 VERSION_CODE_TAKEN, không tiếp tục clone lessons", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findVersionById: jest.fn().mockResolvedValue(PUBLISHED_SOURCE),
      createVersion: jest.fn().mockRejectedValue(makeP2002Error()),
    });
    const outbox = makeOutbox();
    const service = new CurriculumService(prisma, repo, outbox, makeAudit());

    await expect(
      service.cloneVersion(1n, { versionCode: "K01" }, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "VERSION_CODE_TAKEN",
    } as Partial<HncaException>);
    expect(repo.findLessonsWithChildren).not.toHaveBeenCalled();
    expect(outbox.emit).not.toHaveBeenCalled();
  });
});

/**
 * Phase 3 lô 3a — audit trail (`docs/spec/08. SPEC-security.md` §7.3/§7.4,
 * `.ai/PLAN-audit-trail-phase3.md` §3). Test ID literal theo NEW POLICY §3
 * `10. SPEC-testing.md`.
 */
describe("CurriculumService audit trail (SEC-AUDIT-01)", () => {
  const PUBLISHED_SOURCE: CurriculumVersionRecord = {
    ...DRAFT_VERSION,
    status: "published",
  };
  const CLONED_VERSION: CurriculumVersionRecord = {
    id: 99n,
    courseId: 10n,
    versionCode: "K02",
    title: "Hưng Nghiệp Cùng AI — Nâng cao (Clone)",
    status: "draft",
    createdAt: new Date("2026-08-20T00:00:00Z"),
    updatedAt: new Date("2026-08-20T00:00:00Z"),
  };

  function makePublishRepo(): CurriculumRepository {
    return makeRepo({
      findVersionById: jest.fn().mockResolvedValue(DRAFT_VERSION),
      countLessons: jest.fn().mockResolvedValue(3),
      publishVersionCas: jest
        .fn()
        .mockResolvedValue({ count: 1, updatedAt: PUBLISHED_AT }),
    });
  }

  function makeCloneRepo(): CurriculumRepository {
    return makeRepo({
      findVersionById: jest.fn().mockResolvedValue(PUBLISHED_SOURCE),
      createVersion: jest.fn().mockResolvedValue(CLONED_VERSION),
      findLessonsWithChildren: jest.fn().mockResolvedValue([]),
    });
  }

  it("SEC-AUDIT-01 publish -> đúng 1 row audit, action/resource_type khớp hằng số tập đóng, cùng tx", async () => {
    const { prisma, tx } = makePrisma();
    const audit = makeAudit();
    const service = new CurriculumService(
      prisma,
      makePublishRepo(),
      makeOutbox(),
      audit,
    );

    await service.publishVersion(1n, AUDIT_CTX, "cid-1");

    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 42n,
      kenh: "web",
      action: "web.curriculum_version.publish",
      resourceType: "curriculum_version",
      resourceId: 1n,
      beforeState: {
        status: "draft",
        updated_at: DRAFT_VERSION.updatedAt.toISOString(),
      },
      afterState: {
        status: "published",
        updated_at: PUBLISHED_AT.toISOString(),
      },
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (jest)",
    });
    // Tiền tố nguồn request (§5 #F): route Web ⇒ "web.", KHÔNG dùng `reason`.
    expect(
      (audit.write as jest.Mock).mock.calls[0][1].action.startsWith("web."),
    ).toBe(true);
  });

  it("SEC-AUDIT-01 clone -> 1 row audit, before_state = null (resource chưa từng tồn tại)", async () => {
    const { prisma, tx } = makePrisma();
    const audit = makeAudit();
    const service = new CurriculumService(
      prisma,
      makeCloneRepo(),
      makeOutbox(),
      audit,
    );

    await service.cloneVersion(1n, { versionCode: "K02" }, AUDIT_CTX, "cid-2");

    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 42n,
      kenh: "web",
      action: "web.curriculum_version.clone",
      resourceType: "curriculum_version",
      // resource_id là version MỚI (99), không phải version nguồn (1).
      resourceId: 99n,
      beforeState: null,
      afterState: {
        id: "99",
        course_id: "10",
        version_code: "K02",
        title: "Hưng Nghiệp Cùng AI — Nâng cao (Clone)",
        status: "draft",
      },
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (jest)",
    });
  });

  it("SEC-AUDIT-01 command fail (version đã published) -> 0 row audit", async () => {
    const { prisma } = makePrisma();
    const audit = makeAudit();
    const service = new CurriculumService(
      prisma,
      makeRepo({
        findVersionById: jest.fn().mockResolvedValue({
          ...DRAFT_VERSION,
          status: "published",
        }),
      }),
      makeOutbox(),
      audit,
    );

    await expect(
      service.publishVersion(1n, AUDIT_CTX),
    ).rejects.toMatchObject({ code: "CURRICULUM_ALREADY_PUBLISHED" });
    expect(audit.write).not.toHaveBeenCalled();
  });

  it("SEC-AUDIT-01 audit write throw -> command rollback, outbox KHÔNG emit (không nuốt lỗi, ZT-8)", async () => {
    const { prisma } = makePrisma();
    const outbox = makeOutbox();
    const audit = {
      write: jest.fn().mockRejectedValue(new Error("audit_logs write failed")),
    } as unknown as AuditWriterService;
    const service = new CurriculumService(
      prisma,
      makePublishRepo(),
      outbox,
      audit,
    );

    await expect(service.publishVersion(1n, AUDIT_CTX)).rejects.toThrow(
      "audit_logs write failed",
    );
    // Lỗi audit ném ra khỏi callback `$transaction` ⇒ Prisma rollback toàn
    // bộ (kể cả UPDATE CAS đã chạy). Ở tầng unit test, bằng chứng quan sát
    // được là outbox emit — bước NGAY SAU audit write — không hề chạy.
    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("SEC-AUDIT-01 before_state/after_state lưu KHÔNG redact (§7.4 — redact tại thời điểm ĐỌC)", async () => {
    const { prisma } = makePrisma();
    const audit = makeAudit();
    // Giả lập một `status` mang giá trị nhạy cảm để chứng minh service KHÔNG
    // hề đụng tới nội dung state trên đường ghi (không có bước redact nào).
    const sensitive = "draft::token=sk_live_SHOULD_NOT_BE_REDACTED_ON_WRITE";
    const service = new CurriculumService(
      prisma,
      makeRepo({
        findVersionById: jest
          .fn()
          .mockResolvedValue({ ...DRAFT_VERSION, status: sensitive }),
        countLessons: jest.fn().mockResolvedValue(3),
        publishVersionCas: jest
        .fn()
        .mockResolvedValue({ count: 1, updatedAt: PUBLISHED_AT }),
      }),
      makeOutbox(),
      audit,
    );

    // `status !== "draft"` ⇒ command bị từ chối, nên dùng nhánh clone để có
    // đường ghi audit thành công với payload do repo trả về nguyên vẹn.
    await expect(
      service.publishVersion(1n, AUDIT_CTX),
    ).rejects.toMatchObject({ code: "CURRICULUM_ALREADY_PUBLISHED" });

    const cloneAudit = makeAudit();
    const cloneService = new CurriculumService(
      prisma,
      makeRepo({
        findVersionById: jest.fn().mockResolvedValue(PUBLISHED_SOURCE),
        createVersion: jest
          .fn()
          .mockResolvedValue({ ...CLONED_VERSION, title: sensitive }),
        findLessonsWithChildren: jest.fn().mockResolvedValue([]),
      }),
      makeOutbox(),
      cloneAudit,
    );
    await cloneService.cloneVersion(
      1n,
      { versionCode: "K02" },
      AUDIT_CTX,
      "cid-3",
    );

    const entry = (cloneAudit.write as jest.Mock).mock.calls[0][1];
    expect(entry.afterState.title).toBe(sensitive);
  });
});

// ---------------------------------------------------------------------------
// 7 lệnh khai sinh dữ liệu — lát A (lệnh 1-4), SPEC-web §8 v4.11 + §8a.
// ---------------------------------------------------------------------------

const COURSE_ROW = {
  id: 10n,
  slug: "hung-nghiep-cung-ai",
  title: "Hưng Nghiệp Cùng AI",
  description: null,
  thumbnailKey: null,
  programId: null,
  sortOrder: 0,
  isPublished: true,
  createdAt: new Date("2026-09-05T00:00:00Z"),
  updatedAt: new Date("2026-09-05T00:00:00Z"),
};

const LESSON_ROW = {
  id: 100n,
  curriculumVersionId: 1n,
  orderIndex: 1,
  title: "Buổi 1 — Nhập môn",
  description: null,
  videoProvider: "youtube",
  videoId: null,
  completionPolicy: "video_and_submission",
  createdAt: new Date("2026-09-05T00:00:00Z"),
};

/** Service dựng bằng `new`, KHÔNG qua DI — dây nối DI có test riêng ở `curriculum.module.spec.ts`. */
function makeService(repo: ReturnType<typeof makeRepo>): CurriculumService {
  const { prisma } = makePrisma();
  return new CurriculumService(prisma, repo, makeOutbox(), makeAudit());
}

describe("CurriculumService.createCourse (lệnh 1)", () => {
  it("tạo course, trả DTO đã serialize BigInt/Date sang string", async () => {
    const repo = makeRepo({
      createCourse: jest.fn().mockResolvedValue(COURSE_ROW),
    });
    const data = await makeService(repo).createCourse({
      slug: "hung-nghiep-cung-ai",
      title: "Hưng Nghiệp Cùng AI",
    });

    expect(data).toEqual({
      id: "10",
      slug: "hung-nghiep-cung-ai",
      title: "Hưng Nghiệp Cùng AI",
      description: null,
      thumbnailKey: null,
      programId: null,
      sortOrder: 0,
      isPublished: true,
      createdAt: "2026-09-05T00:00:00.000Z",
      updatedAt: "2026-09-05T00:00:00.000Z",
    });
    expect(repo.createCourse).toHaveBeenCalledWith({
      slug: "hung-nghiep-cung-ai",
      title: "Hưng Nghiệp Cùng AI",
      description: null,
      programId: null,
      sortOrder: 0,
    });
  });

  it("giữ programId và sortOrder khi admin gán course vào program", async () => {
    const repo = makeRepo({
      createCourse: jest.fn().mockResolvedValue({ ...COURSE_ROW, programId: 4n, sortOrder: 3 }),
    });

    await makeService(repo).createCourse({
      slug: "khoa-nang-cao",
      title: "Khoá nâng cao",
      programId: "4",
      sortOrder: 3,
    });

    expect(repo.createCourse).toHaveBeenCalledWith(
      expect.objectContaining({ programId: 4n, sortOrder: 3 }),
    );
  });

  it("slug trùng (P2002) -> 409 COURSE_SLUG_TAKEN", async () => {
    const repo = makeRepo({
      createCourse: jest.fn().mockRejectedValue(makeP2002Error()),
    });
    await expect(
      makeService(repo).createCourse({ slug: "trung", title: "T" }),
    ).rejects.toMatchObject({
      code: "COURSE_SLUG_TAKEN",
      status: 409,
    } as Partial<HncaException>);
  });

  it("lỗi KHÁC P2002 phải nổi lên nguyên vẹn, không bị nuốt thành COURSE_SLUG_TAKEN", async () => {
    const boom = new Error("connection reset");
    const repo = makeRepo({
      createCourse: jest.fn().mockRejectedValue(boom),
    });
    await expect(
      makeService(repo).createCourse({ slug: "a", title: "T" }),
    ).rejects.toBe(boom);
  });
});

describe("CurriculumService.getAdminCurriculumVersion (R-28)", () => {
  it("trả cây lesson/assignment/resource và không lộ storage key", async () => {
    const repo = makeRepo({
      findAdminCurriculumVersion: jest.fn().mockResolvedValue({
        id: 9n,
        courseId: 10n,
        versionCode: "K01",
        title: "Bản 1",
        status: "draft",
        createdAt: new Date("2026-10-01T00:00:00Z"),
        updatedAt: new Date("2026-10-01T01:00:00Z"),
        lessons: [{
          id: 11n,
          orderIndex: 1,
          title: "Buổi 1",
          description: null,
          videoProvider: "youtube",
          videoId: "abc",
          completionPolicy: "video_only",
          createdAt: new Date("2026-10-01T00:00:00Z"),
          assignment: {
            id: 12n,
            title: "BTVN",
            promptMarkdown: "Làm bài",
            maxScore: { toString: () => "10" },
            passingScore: { toString: () => "5" },
            maxAttempts: 3,
            createdAt: new Date("2026-10-01T00:00:00Z"),
          },
          resources: [{
            id: 13n,
            title: "Slide",
            resourceType: "slide_pdf",
            externalUrl: null,
            fileSizeBytes: 1024n,
          }],
        }],
      }),
    });

    const result = await makeService(repo).getAdminCurriculumVersion(9n);

    expect(result).toMatchObject({ id: "9", courseId: "10", is_editable: true });
    expect(result).not.toHaveProperty("isEditable");
    expect(result.lessons[0]).toMatchObject({ id: "11", assignment: { id: "12" } });
    expect(result.lessons[0].resources[0]).toEqual({
      id: "13",
      title: "Slide",
      resourceType: "slide_pdf",
      externalUrl: null,
      fileSizeBytes: "1024",
    });
    expect(result.lessons[0].resources[0]).not.toHaveProperty("storageKey");
  });

  it("version không tồn tại -> NOT_FOUND", async () => {
    const repo = makeRepo({ findAdminCurriculumVersion: jest.fn().mockResolvedValue(null) });
    await expect(makeService(repo).getAdminCurriculumVersion(999n)).rejects.toMatchObject({
      code: "NOT_FOUND",
    } as Partial<HncaException>);
  });
});

describe("CurriculumService.createCurriculumVersion (lệnh 2)", () => {
  it("LUÔN tạo draft — §8a mục 1, không có đường tạo thẳng published", async () => {
    const repo = makeRepo({
      courseExists: jest.fn().mockResolvedValue(true),
      createVersion: jest.fn().mockResolvedValue(DRAFT_VERSION),
    });
    const data = await makeService(repo).createCurriculumVersion({
      courseId: "10",
      versionCode: "K01",
      title: "Bản 1",
    });

    expect(data.status).toBe("draft");
    // Không field `status` nào được chuyển xuống repository — repository tự
    // hard-code 'draft'. Nếu ai đó thêm `status` vào input, test này đỏ.
    expect(repo.createVersion).toHaveBeenCalledWith({
      courseId: 10n,
      versionCode: "K01",
      title: "Bản 1",
    });
  });

  it("course không tồn tại -> 404 COURSE_NOT_FOUND, KHÔNG ghi gì", async () => {
    const repo = makeRepo({
      courseExists: jest.fn().mockResolvedValue(false),
    });
    await expect(
      makeService(repo).createCurriculumVersion({
        courseId: "999",
        versionCode: "K01",
        title: "Bản 1",
      }),
    ).rejects.toMatchObject({
      code: "COURSE_NOT_FOUND",
      status: 404,
    } as Partial<HncaException>);
    expect(repo.createVersion).not.toHaveBeenCalled();
  });

  it("trùng (course_id, version_code) (P2002) -> 409 VERSION_CODE_TAKEN", async () => {
    const repo = makeRepo({
      courseExists: jest.fn().mockResolvedValue(true),
      createVersion: jest.fn().mockRejectedValue(makeP2002Error()),
    });
    await expect(
      makeService(repo).createCurriculumVersion({
        courseId: "10",
        versionCode: "K01",
        title: "Bản 1",
      }),
    ).rejects.toMatchObject({
      code: "VERSION_CODE_TAKEN",
      status: 409,
    } as Partial<HncaException>);
  });
});

describe("CurriculumService.createLesson (lệnh 3)", () => {
  it("version draft -> tạo lesson, trả DTO", async () => {
    const repo = makeRepo({
      lockVersionForUpdate: jest.fn().mockResolvedValue("draft"),
      createLesson: jest.fn().mockResolvedValue(LESSON_ROW),
    });
    const data = await makeService(repo).createLesson(1n, {
      orderIndex: 1,
      title: "Buổi 1 — Nhập môn",
      videoProvider: "youtube",
      completionPolicy: "video_and_submission",
    });

    expect(data).toMatchObject({
      id: "100",
      curriculumVersionId: "1",
      orderIndex: 1,
      createdAt: "2026-09-05T00:00:00.000Z",
    });
    expect(repo.createLesson).toHaveBeenCalledWith(
      {
        curriculumVersionId: 1n,
        orderIndex: 1,
        title: "Buổi 1 — Nhập môn",
        description: null,
        videoProvider: "youtube",
        videoId: null,
        completionPolicy: "video_and_submission",
      },
      { tx: expect.anything() },
    );
  });

  it("version không tồn tại -> 404 NOT_FOUND", async () => {
    const repo = makeRepo({
      lockVersionForUpdate: jest.fn().mockResolvedValue(null),
    });
    await expect(
      makeService(repo).createLesson(1n, {
        orderIndex: 1,
        title: "T",
        videoProvider: "youtube",
        completionPolicy: "manual",
      }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    } as Partial<HncaException>);
    expect(repo.createLesson).not.toHaveBeenCalled();
  });

  // INV-002/INV-003: `published` VÀ `archived` đều bất biến. Kiểm cả hai —
  // chỉ kiểm `published` thì một implementation `status === "published"` vẫn
  // xanh trong khi vẫn cho ghi đè version `archived`.
  it.each(["published", "archived"] as const)(
    "version %s -> 409 CURRICULUM_NOT_DRAFT, KHÔNG ghi lesson",
    async (status) => {
      const repo = makeRepo({
        lockVersionForUpdate: jest.fn().mockResolvedValue(status),
      });
      await expect(
        makeService(repo).createLesson(1n, {
          orderIndex: 1,
          title: "T",
          videoProvider: "youtube",
          completionPolicy: "manual",
        }),
      ).rejects.toMatchObject({
        code: "CURRICULUM_NOT_DRAFT",
        status: 409,
      } as Partial<HncaException>);
      expect(repo.createLesson).not.toHaveBeenCalled();
    },
  );

  it("trùng (version, order_index) (P2002) -> 409 ORDER_INDEX_TAKEN", async () => {
    const repo = makeRepo({
      lockVersionForUpdate: jest.fn().mockResolvedValue("draft"),
      createLesson: jest.fn().mockRejectedValue(makeP2002Error()),
    });
    await expect(
      makeService(repo).createLesson(1n, {
        orderIndex: 1,
        title: "T",
        videoProvider: "youtube",
        completionPolicy: "manual",
      }),
    ).rejects.toMatchObject({
      code: "ORDER_INDEX_TAKEN",
      status: 409,
    } as Partial<HncaException>);
  });
});

describe("CurriculumService.createAssignment (lệnh 4)", () => {
  const DRAFT_LESSON = {
    id: 100n,
    curriculumVersionId: 1n,
    versionStatus: "draft" as const,
    hasAssignment: false,
  };

  function assignmentRow(overrides: Record<string, unknown> = {}) {
    return {
      id: 500n,
      lessonId: 100n,
      title: "BTVN buổi 1",
      promptMarkdown: "Làm bài",
      maxScore: new Prisma.Decimal("10.00"),
      passingScore: new Prisma.Decimal("5.00"),
      maxAttempts: 3,
      createdAt: new Date("2026-09-05T00:00:00Z"),
      ...overrides,
    };
  }

  const BODY = {
    title: "BTVN buổi 1",
    promptMarkdown: "Làm bài",
    maxScore: 10,
    passingScore: 5,
    maxAttempts: 3,
  };

  it("lesson draft chưa có assignment -> tạo, điểm trả về là STRING (không phải number)", async () => {
    const repo = makeRepo({
      findLessonWithVersionStatus: jest.fn().mockResolvedValue(DRAFT_LESSON),
      lockVersionForUpdate: jest.fn().mockResolvedValue("draft"),
      createAssignment: jest.fn().mockResolvedValue(assignmentRow()),
    });
    const data = await makeService(repo).createAssignment(100n, BODY);

    expect(data.maxScore).toBe("10");
    expect(data.passingScore).toBe("5");
    expect(typeof data.maxScore).toBe("string");
    const arg = (repo.createAssignment as jest.Mock).mock.calls[0][0];
    expect(arg.maxScore).toBeInstanceOf(Prisma.Decimal);
    expect(arg.maxScore.toString()).toBe("10");
  });

  it("lesson không tồn tại -> 404 NOT_FOUND", async () => {
    const repo = makeRepo({
      findLessonWithVersionStatus: jest.fn().mockResolvedValue(null),
    });
    await expect(
      makeService(repo).createAssignment(100n, BODY),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    } as Partial<HncaException>);
    expect(repo.createAssignment).not.toHaveBeenCalled();
  });

  it("version archived -> 409 CURRICULUM_NOT_DRAFT", async () => {
    // Status quyết định phải đến TỪ BẢN KHOÁ, không phải từ lượt đọc lesson
    // — nên lượt đọc lesson ở đây cố ý vẫn nói "draft".
    const repo = makeRepo({
      findLessonWithVersionStatus: jest.fn().mockResolvedValue(DRAFT_LESSON),
      lockVersionForUpdate: jest.fn().mockResolvedValue("archived"),
    });
    await expect(
      makeService(repo).createAssignment(100n, BODY),
    ).rejects.toMatchObject({
      code: "CURRICULUM_NOT_DRAFT",
      status: 409,
    } as Partial<HncaException>);
    expect(repo.createAssignment).not.toHaveBeenCalled();
  });

  it("version published -> tạo bài tập (bài tập về nhà soạn sau buổi học)", async () => {
    // Lượt đọc lesson nói "archived" nhưng bản khoá nói "published": quyết định
    // theo bản khoá, nên vẫn tạo.
    const repo = makeRepo({
      findLessonWithVersionStatus: jest
        .fn()
        .mockResolvedValue({ ...DRAFT_LESSON, versionStatus: "archived" }),
      lockVersionForUpdate: jest.fn().mockResolvedValue("published"),
      createAssignment: jest.fn().mockResolvedValue(assignmentRow()),
    });
    await expect(
      makeService(repo).createAssignment(100n, BODY),
    ).resolves.toMatchObject({ id: "500", lessonId: "100" });
    expect(repo.createAssignment).toHaveBeenCalledTimes(1);
  });

  it("version published nhưng bài học đã có bài tập -> 409 ASSIGNMENT_ALREADY_EXISTS", async () => {
    const repo = makeRepo({
      findLessonWithVersionStatus: jest
        .fn()
        .mockResolvedValue({ ...DRAFT_LESSON, hasAssignment: true }),
      lockVersionForUpdate: jest.fn().mockResolvedValue("published"),
    });
    await expect(
      makeService(repo).createAssignment(100n, BODY),
    ).rejects.toMatchObject({
      code: "ASSIGNMENT_ALREADY_EXISTS",
      status: 409,
    } as Partial<HncaException>);
    expect(repo.createAssignment).not.toHaveBeenCalled();
  });

  it("lesson đã có assignment -> 409 ASSIGNMENT_ALREADY_EXISTS", async () => {
    const repo = makeRepo({
      findLessonWithVersionStatus: jest
        .fn()
        .mockResolvedValue({ ...DRAFT_LESSON, hasAssignment: true }),
      lockVersionForUpdate: jest.fn().mockResolvedValue("draft"),
    });
    await expect(
      makeService(repo).createAssignment(100n, BODY),
    ).rejects.toMatchObject({
      code: "ASSIGNMENT_ALREADY_EXISTS",
      status: 409,
    } as Partial<HncaException>);
    expect(repo.createAssignment).not.toHaveBeenCalled();
  });

  it("race: check nói chưa có nhưng INSERT vỡ UNIQUE (P2002) -> CÙNG mã ASSIGNMENT_ALREADY_EXISTS", async () => {
    const repo = makeRepo({
      findLessonWithVersionStatus: jest.fn().mockResolvedValue(DRAFT_LESSON),
      lockVersionForUpdate: jest.fn().mockResolvedValue("draft"),
      createAssignment: jest.fn().mockRejectedValue(makeP2002Error()),
    });
    await expect(
      makeService(repo).createAssignment(100n, BODY),
    ).rejects.toMatchObject({
      code: "ASSIGNMENT_ALREADY_EXISTS",
      status: 409,
    } as Partial<HncaException>);
  });

  it("passingScore > maxScore -> 400 INVALID_SCORE_RANGE, KHÔNG ghi", async () => {
    const repo = makeRepo({
      findLessonWithVersionStatus: jest.fn().mockResolvedValue(DRAFT_LESSON),
      lockVersionForUpdate: jest.fn().mockResolvedValue("draft"),
    });
    await expect(
      makeService(repo).createAssignment(100n, {
        ...BODY,
        maxScore: 10,
        passingScore: 10.01,
      }),
    ).rejects.toMatchObject({
      code: "INVALID_SCORE_RANGE",
      status: 400,
    } as Partial<HncaException>);
    expect(repo.createAssignment).not.toHaveBeenCalled();
  });

  it("passingScore == maxScore là HỢP LỆ — chk_passing_le_max là `<=`, không phải `<`", async () => {
    const repo = makeRepo({
      findLessonWithVersionStatus: jest.fn().mockResolvedValue(DRAFT_LESSON),
      lockVersionForUpdate: jest.fn().mockResolvedValue("draft"),
      createAssignment: jest.fn().mockResolvedValue(
        assignmentRow({ passingScore: new Prisma.Decimal("10.00") }),
      ),
    });
    await expect(
      makeService(repo).createAssignment(100n, {
        ...BODY,
        maxScore: 10,
        passingScore: 10,
      }),
    ).resolves.toMatchObject({ passingScore: "10" });
  });

  it("thứ tự kiểm: version archived được báo TRƯỚC lỗi điểm", async () => {
    const repo = makeRepo({
      findLessonWithVersionStatus: jest.fn().mockResolvedValue(DRAFT_LESSON),
      lockVersionForUpdate: jest.fn().mockResolvedValue("archived"),
    });
    await expect(
      makeService(repo).createAssignment(100n, {
        ...BODY,
        maxScore: 1,
        passingScore: 99,
      }),
    ).rejects.toMatchObject({
      code: "CURRICULUM_NOT_DRAFT",
    } as Partial<HncaException>);
  });
});

/**
 * Review độc lập 2026-09-05 bắt: lệnh 3/4 bản đầu kiểm `draft` bằng SELECT
 * thường rồi INSERT ngoài transaction ⇒ `:id/publish` chen vào giữa hai bước
 * là lesson/assignment chui được vào version đã published (phá INV-002).
 * Mock tuần tự KHÔNG diễn được race thật, nên thứ test được ở đây là **cơ
 * chế**: có khoá row không, khoá có nằm CÙNG transaction với câu ghi không,
 * và khoá có chạy TRƯỚC câu ghi không. Bỏ `lockVersionForUpdate` hay đẩy nó
 * ra ngoài `$transaction` thì các test dưới đây đỏ.
 */
describe("lệnh 3/4 — điểm serialize chống ghi vào version đã published", () => {
  it("createLesson: khoá row version, CÙNG tx với INSERT, và TRƯỚC INSERT", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      lockVersionForUpdate: jest.fn().mockResolvedValue("draft"),
      createLesson: jest.fn().mockResolvedValue(LESSON_ROW),
    });
    const service = new CurriculumService(
      prisma,
      repo,
      makeOutbox(),
      makeAudit(),
    );

    await service.createLesson(1n, { orderIndex: 1, title: "T" } as never);

    const lock = repo.lockVersionForUpdate as jest.Mock;
    const insert = repo.createLesson as jest.Mock;
    // Cùng object `tx` (so identity, không phải "có truyền tx nào đó").
    expect(lock).toHaveBeenCalledWith(1n, { tx });
    expect(insert.mock.calls[0][1]).toEqual({ tx });
    // Khoá phải chạy trước INSERT — khoá sau khi ghi thì vô nghĩa.
    expect(lock.mock.invocationCallOrder[0]).toBeLessThan(
      insert.mock.invocationCallOrder[0],
    );
  });

  it("createAssignment: khoá đúng version CHỨA lesson, cùng tx, trước INSERT", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findLessonWithVersionStatus: jest.fn().mockResolvedValue({
        id: 100n,
        curriculumVersionId: 77n,
        versionStatus: "draft",
        hasAssignment: false,
      }),
      lockVersionForUpdate: jest.fn().mockResolvedValue("draft"),
      createAssignment: jest.fn().mockResolvedValue({
        id: 500n,
        lessonId: 100n,
        title: "BTVN",
        promptMarkdown: "x",
        maxScore: new Prisma.Decimal("10.00"),
        passingScore: new Prisma.Decimal("5.00"),
        maxAttempts: 3,
        createdAt: new Date("2026-09-05T00:00:00Z"),
      }),
    });
    const service = new CurriculumService(
      prisma,
      repo,
      makeOutbox(),
      makeAudit(),
    );

    await service.createAssignment(100n, {
      title: "BTVN",
      promptMarkdown: "x",
      maxScore: 10,
      passingScore: 5,
      maxAttempts: 3,
    });

    const lock = repo.lockVersionForUpdate as jest.Mock;
    const insert = repo.createAssignment as jest.Mock;
    // 77n — id của version CHỨA lesson, không phải lessonId. Khoá nhầm row
    // thì không serialize được gì với `:id/publish`.
    expect(lock).toHaveBeenCalledWith(77n, { tx });
    expect(insert.mock.calls[0][1]).toEqual({ tx });
    expect(lock.mock.invocationCallOrder[0]).toBeLessThan(
      insert.mock.invocationCallOrder[0],
    );
  });
});
