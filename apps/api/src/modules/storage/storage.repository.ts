import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";
import type { RepositoryContext } from "../../common/database/base.repository";
import type { CreateUploadIntentInput, OpenUploadRecord } from "./storage.types";

/**
 * Physical writer của `lop_hoc.upload_intents` (nhánh `hnca-api` — Worker
 * chỉ ghi nhánh cleanup expired, §4) là `StorageModule`, logical consumer
 * `StorageModule` (§4, §12). B10 chỉ chạm 1 method — CAS attach — vì
 * presigned-upload/complete-upload/verify chưa được code (ngoài scope B10).
 */
@Injectable()
export class StorageRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * §16.2 Atomic CAS Double-Attach Update. Bản GỐC dùng nguyên văn predicate `status='verified'`
   * — D21 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 3) SỬA vế đó: `SubmissionsService` không
   * còn chờ vé chuyển `pending -> verified` trước khi nộp (không có code nào từng làm việc đó,
   * giả định sai của D5) — server tự xác nhận file thật qua R2 HEAD NGAY LÚC NỘP
   * (`verifyUploadedFileOnStorage`), nên một vé còn `pending`/`uploaded` (chưa ai flip trạng thái)
   * ĐÃ đủ điều kiện gắn, miễn HEAD xác nhận đúng file. CAS này vẫn là nơi DUY NHẤT ghi
   * `status='attached'` — chống nộp một file hai lần: `status: { in: [...] }` chỉ khớp vé CHƯA
   * từng được gắn (loại `attached`/`expired`/`rejected`); ĐÃ gắn một lần thì `status` không còn
   * nằm trong tập này nữa, lần gắn thứ hai luôn `affected_rows = 0` → caller
   * `409 ATTEMPT_ALREADY_ATTACHED`, KHÔNG đổi so với hành vi cũ.
   */
  async attachOneCas(
    uploadId: string,
    userId: bigint,
    submissionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.uploadIntent.updateMany({
      where: {
        uploadId,
        userId,
        status: { in: ["pending", "uploaded", "verified"] },
        attachedSubmissionId: null,
      },
      data: {
        status: "attached",
        attachedSubmissionId: submissionId,
        attachedAt: new Date(),
      },
    });
    return result.count;
  }

  /**
   * INSERT `upload_intents` — B14 (API-BOT-09). `status` mặc định DDL
   * `'pending'` (migration 005), không set tường minh ở đây. `uploadId`
   * (PK nghiệp vụ, UNIQUE) do `StorageService` sinh (`randomUUID()`) TRƯỚC
   * khi gọi — repo không tự sinh ID để service kiểm soát được giá trị dùng
   * làm object key R2 TRƯỚC KHI ghi DB (presigned URL cần `uploadId` để
   * build `storageKey`).
   */
  async createUploadIntent(
    uploadId: string,
    storageKey: string,
    input: CreateUploadIntentInput,
    expiresAt: Date,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint }> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.uploadIntent.create({
      data: {
        uploadId,
        userId: input.userId,
        assignmentId: input.assignmentId,
        cohortId: input.cohortId,
        fileName: input.fileName,
        expectedMime: input.mimeType,
        expectedSizeBytes: BigInt(input.fileSizeBytes),
        storageKey,
        expiresAt,
      },
      select: { id: true },
    });
    return { id: row.id };
  }

  /**
   * B14 (API-BOT-09), bug thật phát hiện qua review_diff round 2: trước đó
   * `createUploadIntent` chỉ dựa vào enrollment-active của `cohortId` (kiểm
   * ở orchestrator), KHÔNG xác minh `assignmentId` thật sự thuộc curriculum
   * của cohort đó — actor enrolled cohort A vẫn xin được presigned URL cho
   * assignment của cohort/curriculum B. `StorageModule` được phép đọc thẳng
   * `assignments`/`cohorts` (§12 Ownership Matrix: "Read-only Dependencies:
   * assignments, cohorts") — check này thuộc đúng phạm vi module, không cần
   * qua Facade khác. `false` khi assignment không tồn tại HOẶC lesson của nó
   * không thuộc `curriculum_version_id` của cohort — gộp chung (không phân
   * biệt "not found" vs "wrong cohort"), cùng nguyên tắc SUB-IDOR-01 (không
   * lộ tồn tại resource ngoài phạm vi actor).
   */
  async isAssignmentInCohortCurriculum(
    assignmentId: bigint,
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const [assignment, cohort] = await Promise.all([
      client.assignment.findUnique({
        where: { id: assignmentId },
        select: { lesson: { select: { curriculumVersionId: true } } },
      }),
      client.cohort.findUnique({
        where: { id: cohortId },
        select: { curriculumVersionId: true },
      }),
    ]);
    if (!assignment || !cohort) return false;
    return assignment.lesson.curriculumVersionId === cohort.curriculumVersionId;
  }

  /**
   * Vé upload của `userId` còn gắn được vào một bài nộp: trạng thái `pending`/`uploaded`/`verified`
   * (cùng tập `attachOneCas` nhận), chưa gắn bài nộp nào, chưa qua `expires_at` tại `now`. Lọc thêm
   * `assignmentId` khi có. Mới nhất trước, tối đa `limit` dòng.
   */
  async findOpenUploadsForUser(
    userId: bigint,
    assignmentId: bigint | null,
    now: Date,
    limit: number,
  ): Promise<OpenUploadRecord[]> {
    return this.prisma.uploadIntent.findMany({
      where: {
        userId,
        ...(assignmentId !== null ? { assignmentId } : {}),
        status: { in: ["pending", "uploaded", "verified"] },
        attachedSubmissionId: null,
        expiresAt: { gt: now },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
      select: {
        id: true,
        uploadId: true,
        userId: true,
        assignmentId: true,
        cohortId: true,
        fileName: true,
        expectedMime: true,
        expectedSizeBytes: true,
        storageKey: true,
        status: true,
        expiresAt: true,
        createdAt: true,
      },
    });
  }

  /**
   * SPEC-bot.md §AUTH-07 — đọc thuần (KHÔNG tx), gọi từ
   * `IdempotencyPreReservationInterceptor` khi phát hiện response cached của
   * API-BOT-09 đã hết hạn chữ ký R2, cần biết `storageKey`/`expectedMime`
   * để ký lại URL mới cho ĐÚNG `upload_id` cũ. `expiresAt` trả về ở đây LÀ
   * hạn 2h của DB row (`UPLOAD_INTENT_DB_TTL_SECONDS`), không phải hạn 15m
   * của chữ ký cũ — caller so với `now()` để quyết định còn refresh được
   * không ("nhưng intent < 2h").
   */
  async findUploadIntentForReplay(
    uploadId: string,
  ): Promise<{
    storageKey: string;
    expectedMime: string;
    status: string;
    expiresAt: Date;
  } | null> {
    const row = await this.prisma.uploadIntent.findUnique({
      where: { uploadId },
      select: {
        storageKey: true,
        expectedMime: true,
        status: true,
        expiresAt: true,
      },
    });
    return row ?? null;
  }
}
