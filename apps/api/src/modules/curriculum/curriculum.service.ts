import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { sha256Hex } from "../../common/utils/crypto.util";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { StorageService } from "../storage/storage.service";
import { courseThumbnailUrl } from "../storage/course-thumbnail";
import { CurriculumRepository } from "./curriculum.repository";
import type {
  AdminCourseCohortDto,
  AdminCourseRecord,
  AdminCourseResponseDto,
  AssignmentRecord,
  AssignmentResponseDto,
  CloneCurriculumVersionInput,
  CourseRecord,
  CourseResponseDto,
  CurriculumContextCacheResult,
  CurriculumVersionRecord,
  CurriculumVersionResponseDto,
  LessonRecord,
  LessonResourceRecord,
  LessonResourcesResult,
  LessonResponseDto,
  CohortKnowledgeScopeRecord,
  RagAllowedLessonsRecord,
  SessionResourceDto,
  StudentLessonDto,
} from "./curriculum.types";
import type { CreateAssignmentBody } from "./dto/create-assignment.dto";
import type { CreateCourseBody } from "./dto/create-course.dto";
import type { CreateCurriculumVersionBody } from "./dto/create-curriculum-version.dto";
import type { CreateLessonBody } from "./dto/create-lesson.dto";
import { slidePdfResponseOptions } from "./slide-pdf-response";

/**
 * Application Service cho các command đã freeze cho `CurriculumModule`:
 *   - `POST /v1/curriculum-versions/:id/publish` (SPEC-api §14 / SPEC-web §8)
 *   - `POST /v1/curriculum-versions/:id/clone`   (SPEC-api §14 / SPEC-web §8)
 *   - `POST /v1/courses`                          (SPEC-web §8 v4.11, lệnh 1)
 *   - `POST /v1/curriculum-versions`              (SPEC-web §8 v4.11, lệnh 2)
 *   - `POST /v1/curriculum-versions/:id/lessons`  (SPEC-web §8 v4.11, lệnh 3)
 *   - `POST /v1/lessons/:id/assignment`           (SPEC-web §8 v4.11, lệnh 4)
 *
 * Bốn lệnh sau là "lệnh khai sinh dữ liệu" thêm ở v4.11 (Panda duyệt
 * 2026-09-03): trước đó §8 chỉ có lệnh dạng `:id/...` thao tác trên thứ đã
 * tồn tại, nên KHÔNG có đường hợp lệ nào sinh ra khoá học đầu tiên. Ngoài
 * danh sách này không tự sáng tác endpoint (RULES "No spec → no code") — đặc
 * biệt là route sửa/xoá, §8a mục 4 ghi rõ chưa đặc tả.
 *
 * Cả hai đều thuộc Class A (generic idempotent command) theo phân loại §7,
 * NHƯNG generic Web actor-scoped idempotency store bị khoá bởi `CONTRA-14`
 * (§7.1: "không invent actor hash cho Web") — nên hai command này chạy như
 * business transaction thường (domain invariant check + business write +
 * outbox write cùng MỘT `prisma.$transaction`), KHÔNG chạm
 * `he_thong.idempotency_records`. Khi CONTRA-14 đóng, bọc thêm
 * `@IdempotentCommand("web")` + `IdempotencyRepository.verifyAndComplete`
 * vào đúng vị trí bước 5 trong transaction — không đổi gì khác.
 */
@Injectable()
export class CurriculumService {
  private readonly logger = new Logger(CurriculumService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly curriculumRepo: CurriculumRepository,
    private readonly outbox: OutboxWriterService,
    private readonly audit: AuditWriterService,
    private readonly storageService?: StorageService,
    private readonly enrollmentService?: EnrollmentService,
  ) {}

  /**
   * `POST /v1/curriculum-versions/:id/publish` — Actor `academic_admin`.
   * Precondition (§14): version `status = 'draft'`, có >= 1 lesson (INV-003,
   * enforce ở application layer theo comment migration 002).
   *
   * Ghi `audit_logs` bắt buộc — `08. SPEC-security.md` §7.3 (điều kiện 1 +
   * 4: actor cao hơn `student`, và publish khoá immutability nên không hoàn
   * tác dễ dàng). `auditContext` là tham số BẮT BUỘC, không optional: đường
   * duy nhất gọi tới đây là route Web đã qua `AuthGuard`, nên actor LUÔN
   * tồn tại — để optional chỉ tạo chỗ cho một retrofit tương lai quên truyền
   * mà vẫn compile.
   */
  async publishVersion(
    versionId: bigint,
    auditContext: AuditContext,
    correlationId?: string,
  ): Promise<CurriculumVersionResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const version = await this.curriculumRepo.findVersionById(versionId, {
        tx,
      });
      if (!version) {
        throw new HncaException({
          code: "NOT_FOUND",
          message: "Curriculum version not found.",
        });
      }
      if (version.status !== "draft") {
        throw new HncaException({
          code: "CURRICULUM_ALREADY_PUBLISHED",
          message: `Curriculum version is "${version.status}", not "draft".`,
        });
      }

      const lessonCount = await this.curriculumRepo.countLessons(versionId, {
        tx,
      });
      if (lessonCount === 0) {
        throw new HncaException({
          code: "EMPTY_CURRICULUM",
          message:
            "Cannot publish a curriculum version with zero lessons (INV-003).",
        });
      }

      const { count: affected, updatedAt } =
        await this.curriculumRepo.publishVersionCas(versionId, { tx });
      if (affected !== 1) {
        // Race giữa lúc check ở trên và UPDATE CAS này — ai đó đã đổi state
        // của đúng version này trong lúc ta còn trong transaction. An toàn
        // nhất là báo lại cùng error code với precondition ban đầu, không
        // đoán state mới.
        this.logger.warn(
          `publishVersion: CAS UPDATE affected 0 rows for versionId=${versionId} — concurrent state change.`,
        );
        throw new HncaException({
          code: "CURRICULUM_ALREADY_PUBLISHED",
          message: "Curriculum version state changed concurrently.",
        });
      }

      // §7.3 audit write — CÙNG transaction với UPDATE CAS ở trên và outbox
      // emit bên dưới. `before`/`after` chỉ chụp trường THẬT SỰ đổi của
      // resource chính (§2.3 PLAN), không dump cả object quan hệ.
      //
      // `updated_at` là CHÍNH giá trị `publishVersionCas` vừa ghi xuống DB
      // (repository trả ngược lên), KHÔNG phải `new Date()` sinh lại ở đây —
      // sinh lại sẽ lệch vài mili-giây so với hàng thật ⇒ audit nói sai.
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.curriculum_version.publish",
        resourceType: "curriculum_version",
        resourceId: versionId,
        beforeState: {
          status: version.status,
          updated_at: version.updatedAt.toISOString(),
        },
        afterState: {
          status: "published",
          updated_at: updatedAt.toISOString(),
        },
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      await this.outbox.emit(tx, {
        eventType: "curriculum.published",
        aggregateId: versionId,
        payload: {
          curriculum_version_id: versionId.toString(),
          course_id: version.courseId.toString(),
          version_code: version.versionCode,
        },
        correlationId,
      });

      // `updatedAt` phải là giá trị VỪA ghi, không phải giá trị cũ đọc lúc
      // đầu transaction — nếu không, response nói một đằng, DB và
      // `audit_logs.after_state` nói một nẻo.
      return this.toDto({ ...version, status: "published", updatedAt });
    });
  }

  async getLessonResources(
    actorUserId: bigint,
    cohortId: bigint | null,
    sessionOrder: number,
  ): Promise<LessonResourcesResult> {
    // CONTRA-PENDING B16: response là một lesson duy nhất; khi cohort_id bỏ
    // trống và actor học song song, tạm chọn active enrollment mới nhất theo
    // activated_at (fallback enrolled_at), cùng quyết định tạm API-BOT-19.
    const enrollment =
      await this.curriculumRepo.resolveActiveEnrollmentForResources(
        actorUserId,
        cohortId,
      );
    if (!enrollment) {
      throw new HncaException({
        code: "LOCKED_CURRICULUM_ACCESS",
        message: "Curriculum resource is unavailable.",
      });
    }
    const lesson =
      await this.curriculumRepo.findReleasedLessonResourcesForStudent(
        actorUserId,
        enrollment.cohortId,
        enrollment.curriculumVersionId,
        sessionOrder,
        new Date(),
      );
    if (!lesson) {
      throw new HncaException({
        code: "LOCKED_CURRICULUM_ACCESS",
        message: "Curriculum resource is unavailable.",
      });
    }
    const storageService = this.storageService;
    if (!storageService) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "StorageService is unavailable.",
      });
    }

    const resources = await Promise.all(
      lesson.resources.map(async (resource) => {
        let url: string;
        if (resource.resourceType === "external_link") {
          if (!resource.externalUrl) {
            throw new HncaException({
              code: "INTERNAL_SERVER_ERROR",
              message: "External lesson resource has no external URL.",
            });
          }
          url = resource.externalUrl;
        } else {
          if (!resource.storageKey) {
            throw new HncaException({
              code: "INTERNAL_SERVER_ERROR",
              message: "Private lesson resource has no storage key.",
            });
          }
          url = await storageService.signDownloadUrl(resource.storageKey, 900);
        }
        return {
          title: resource.title,
          resource_type: resource.resourceType,
          url,
        };
      }),
    );
    return { session_order: sessionOrder, lesson_title: lesson.lessonTitle, resources };
  }

  /**
   * `GET /v1/me/cohort-sessions/:id` (DR-web-hoc-vien-v1 D2, PLAN-web-hoc-vien-A-api Việc 1) —
   * ký presigned URL cho resource của MỘT buổi.
   *
   * **Remediation (review độc lập codex sol, `34fba98` CHANGES_REQUESTED — blocking finding):**
   * bản đầu hàm này TỰ FETCH resources bằng `lessonId` trần, không predicate — nghĩa là bất kỳ
   * caller nào gọi sai (quên kiểm release trước) đều lộ resource ngay. Sửa: hàm này giờ KHÔNG
   * còn chạm DB để lấy resource nữa — nó là HÀM THUẦN nhận `resources` mà caller
   * (`CohortsRepository.findStudentSessionDetail`) đã tự trả về RỖNG khi buổi chưa release (gate
   * nằm trong chính câu SQL của caller, `LEFT JOIN ... AND gate.is_released`, xem docstring hàm
   * đó) — ở đây chỉ còn việc DUY NHẤT là ký URL, không có gate nào để lặp lại/lệch nữa.
   *
   * Shape trả về = R-15 (`SPEC-web §8b.4`): `id, title, resource_type, file_size_bytes` +
   * `download_url`/`expires_at` (private, presigned GET TTL 15 phút) hoặc `external_url`
   * (`resource_type='external_link'`) — KHÔNG BAO GIỜ `storage_key` (§8b.3).
   */
  async signSessionResources(
    resources: LessonResourceRecord[],
  ): Promise<SessionResourceDto[]> {
    const storageService = this.storageService;
    if (!storageService) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "StorageService is unavailable.",
      });
    }
    return Promise.all(
      resources.map(async (resource) => {
        const base = {
          id: Number(resource.id),
          title: resource.title,
          resource_type: resource.resourceType,
          file_size_bytes:
            resource.fileSizeBytes === null ? null : Number(resource.fileSizeBytes),
        };
        if (resource.resourceType === "external_link") {
          if (!resource.externalUrl) {
            throw new HncaException({
              code: "INTERNAL_SERVER_ERROR",
              message: "External lesson resource has no external URL.",
            });
          }
          return { ...base, external_url: resource.externalUrl };
        }
        if (!resource.storageKey) {
          throw new HncaException({
            code: "INTERNAL_SERVER_ERROR",
            message: "Private lesson resource has no storage key.",
          });
        }
        // Cùng TTL 900s (15 phút) với `getLessonResources` phía trên — `INV-010`.
        // `slide_pdf` ký kèm inline để điện thoại mở xem thay vì tải; loại khác giữ nguyên.
        const downloadUrl =
          resource.resourceType === "slide_pdf"
            ? await storageService.signDownloadUrl(
                resource.storageKey,
                900,
                slidePdfResponseOptions(resource.title),
              )
            : await storageService.signDownloadUrl(resource.storageKey, 900);
        return {
          ...base,
          download_url: downloadUrl,
          expires_at: new Date(Date.now() + 900 * 1000).toISOString(),
        };
      }),
    );
  }

  /** Phạm vi tài liệu Bé Thông của một lớp (lớp + khoá) cho `RagModule` — chỉ đọc. */
  /**
   * Nội dung một bài học cho học viên (tool MCP `get_lesson`): bài đã release cho lớp của họ, hoặc
   * bài của phiên bản giáo trình được cấp thêm cho lớp. Toàn bộ vế quyền nằm trong câu SQL của
   * `CurriculumRepository.findStudentLesson`; không đọc được ⇒ `404 NOT_FOUND`, không phân biệt
   * "không tồn tại" với "không được xem". Tài liệu riêng tư trả presigned GET 15 phút, không bao
   * giờ trả `storage_key`.
   */
  async getStudentLesson(userId: bigint, lessonId: bigint): Promise<StudentLessonDto> {
    const lesson = await this.curriculumRepo.findStudentLesson(userId, lessonId);
    if (!lesson) {
      throw new HncaException({
        code: "NOT_FOUND",
        message: "Không tìm thấy bài học này trong các lớp của anh/chị.",
      });
    }
    const resources = await this.signSessionResources(lesson.resources);
    return {
      id: lesson.id.toString(),
      curriculum_version: {
        id: lesson.curriculumVersionId.toString(),
        version_code: lesson.versionCode,
        title: lesson.versionTitle,
      },
      course_title: lesson.courseTitle,
      order_index: lesson.orderIndex,
      title: lesson.title,
      description: lesson.description,
      video: lesson.videoId === null ? null : { provider: lesson.videoProvider, id: lesson.videoId },
      access: lesson.access,
      resources,
      assignment:
        lesson.assignment === null
          ? null
          : {
              id: lesson.assignment.id.toString(),
              title: lesson.assignment.title,
              prompt_markdown: lesson.assignment.promptMarkdown,
              max_score: lesson.assignment.maxScore.toString(),
              passing_score: lesson.assignment.passingScore.toString(),
              max_attempts: lesson.assignment.maxAttempts,
            },
    };
  }

  async resolveKnowledgeScopeForCohort(
    cohortId: bigint,
  ): Promise<CohortKnowledgeScopeRecord | null> {
    return this.curriculumRepo.findKnowledgeScopeForCohort(cohortId);
  }

  /**
   * B-RAG (API-BOT-24) — Exported Application Facade tối thiểu cho
   * `RagModule` (`docs/spec/07. SPEC-rag.md` §11: "RagModule Cross-module read:
   * enrollments, cohort_sessions (qua facade)"), cùng pattern "Facade tối
   * thiểu theo nhu cầu" B9/B10/B12 đã dùng. CHỈ trả `curriculumVersionId` +
   * `allowedLessonIds` theo release-policy predicate — KHÔNG kiểm enrollment
   * (caller `RagQueryService.queryKnowledge` gọi `EnrollmentService
   * .hasActiveEnrollment` RIÊNG trước, để phân biệt 2 lỗi `NOT_ENROLLED` vs
   * `LOCKED_CURRICULUM_ACCESS` theo đúng thứ tự §5/§6 SPEC-rag — gộp chung
   * vào 1 query như predicate SQL gốc §17 sẽ mất khả năng phân biệt 2 lỗi
   * này, vốn đã được §6 SPEC-rag quyết định rõ cần tách).
   */
  async resolveAllowedLessonsForRag(
    cohortId: bigint,
  ): Promise<RagAllowedLessonsRecord | null> {
    return this.curriculumRepo.findAllowedLessonIdsForRag(cohortId, new Date());
  }

  /**
   * cache_digest input canonical CHÍNH XÁC:
   * JSON.stringify({ curriculumVersionId: Number(id), releasedSessions })
   * với key theo đúng thứ tự trên và releasedSessions đã sort tăng dần.
   */
  async getContextCacheDigest(
    cohortId: bigint,
  ): Promise<CurriculumContextCacheResult> {
    const row = await this.curriculumRepo.findContextCacheDigestSource(
      cohortId,
      new Date(),
    );
    if (!row) {
      throw new HncaException({
        code: "COHORT_NOT_FOUND",
        message: "Cohort not found.",
      });
    }
    const canonical = JSON.stringify({
      curriculumVersionId: Number(row.curriculumVersionId),
      releasedSessions: row.releasedSessions,
    });
    return {
      cohort_id: Number(row.cohortId),
      curriculum_version_id: Number(row.curriculumVersionId),
      version_tag: row.versionTag,
      released_sessions: row.releasedSessions,
      cache_digest: sha256Hex(canonical),
    };
  }

  /**
   * `POST /v1/curriculum-versions/:id/clone` — Actor `academic_admin`.
   * Precondition (§14): version nguồn `published` hoặc `archived`. Deep
   * clone Lessons + Resources + Assignments sang version mới `draft`.
   *
   * Ghi `audit_logs` bắt buộc — §7.3 (điều kiện 1). `resource_id` là version
   * MỚI (resource mà hành động này tạo ra), không phải version nguồn. Quan hệ
   * ngược về version nguồn KHÔNG ghi vào `after_state` (§2.3 PLAN: chỉ chụp
   * đúng các trường `createVersion` thật sự set, không thêm field suy diễn) —
   * đường truy vết nguồn đã có sẵn ở outbox event `curriculum.cloned`
   * (`source_curriculum_version_id`) emit trong cùng transaction này.
   */
  async cloneVersion(
    sourceVersionId: bigint,
    input: CloneCurriculumVersionInput,
    auditContext: AuditContext,
    correlationId?: string,
  ): Promise<CurriculumVersionResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const source = await this.curriculumRepo.findVersionById(
        sourceVersionId,
        { tx },
      );
      if (
        !source ||
        (source.status !== "published" && source.status !== "archived")
      ) {
        throw new HncaException({
          code: "SOURCE_NOT_FOUND",
          message:
            "Source curriculum version not found or not published/archived.",
        });
      }

      const newVersion = await this.createClonedVersionRow(
        tx,
        source,
        input,
      );

      const clonedLessonCount = await this.cloneLessonsInto(
        tx,
        sourceVersionId,
        newVersion.id,
      );

      // §7.3 audit write — cùng transaction. `before_state` = SQL NULL:
      // resource này CHƯA TỪNG TỒN TẠI trước hành động clone.
      // `after_state` chụp đúng 4 trường `createVersion` thật sự set, cộng
      // `id` do DB sinh; bigint serialize thành string (JSONB không có kiểu
      // bigint), cùng quy ước với payload outbox ngay bên dưới.
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.curriculum_version.clone",
        resourceType: "curriculum_version",
        resourceId: newVersion.id,
        beforeState: null,
        afterState: {
          id: newVersion.id.toString(),
          course_id: newVersion.courseId.toString(),
          version_code: newVersion.versionCode,
          title: newVersion.title,
          status: newVersion.status,
        },
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      await this.outbox.emit(tx, {
        eventType: "curriculum.cloned",
        aggregateId: newVersion.id,
        payload: {
          source_curriculum_version_id: sourceVersionId.toString(),
          new_curriculum_version_id: newVersion.id.toString(),
          course_id: source.courseId.toString(),
          version_code: newVersion.versionCode,
          cloned_lesson_count: clonedLessonCount,
        },
        correlationId,
      });

      return this.toDto(newVersion);
    });
  }

  // -------------------------------------------------------------------------
  // 7 lệnh khai sinh dữ liệu — lát A (lệnh 1-4), SPEC-web §8 v4.11 + §8a.
  //
  // KHÔNG lệnh nào trong bốn lệnh dưới đây ghi `audit_logs`: `08.
  // SPEC-security.md` §7.3 liệt kê ĐÍCH DANH 6 lệnh phải ghi audit, và không
  // lệnh nào trong đó là bốn lệnh này. Cũng KHÔNG lệnh nào phát domain event:
  // cột "Domain Events Emitted" của cả bốn dòng trong §8 là "—". Không tự
  // thêm — audit/event thừa cũng là sai contract như thiếu.
  //
  // Lệnh 1 và 2 KHÔNG bọc `$transaction`: mỗi lệnh chỉ một câu ghi, và điều
  // kiện của chúng được index UNIQUE của Postgres canh chứ không phải một
  // SELECT đọc trước — không có khe check-rồi-ghi nào để đóng.
  //
  // Lệnh 3 và 4 thì NGƯỢC LẠI, bắt buộc transaction + `SELECT ... FOR UPDATE`
  // trên row `curriculum_versions`: điều kiện "version còn draft" là thứ một
  // request KHÁC (`:id/publish`) có thể lật giữa chừng. Review độc lập
  // 2026-09-05 bắt đúng lỗi này ở bản đầu — xem `lockVersionForUpdate`.
  // -------------------------------------------------------------------------

  /**
   * `POST /v1/courses` — Actor `academic_admin`.
   *
   * `slug` duy nhất được ép bằng UNIQUE index chứ không phải pre-check
   * SELECT: giữa SELECT và INSERT luôn có khe race, còn index thì không.
   */
  async createCourse(input: CreateCourseBody): Promise<CourseResponseDto> {
    try {
      const course = await this.curriculumRepo.createCourse({
        slug: input.slug,
        title: input.title,
        description: input.description ?? null,
        programId: input.programId === undefined || input.programId === null ? null : BigInt(input.programId),
        sortOrder: input.sortOrder ?? 0,
      });
      return this.toCourseDto(course);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new HncaException({
          code: "COURSE_SLUG_TAKEN",
          message: `slug "${input.slug}" đã được dùng.`,
        });
      }
      throw err;
    }
  }

  async listProgramCourses(programId: bigint): Promise<CourseResponseDto[]> {
    return (await this.curriculumRepo.listCoursesForProgram(programId)).map((course) =>
      this.toCourseDto(course),
    );
  }

  async listAdminCourses(
    limit: number,
    cursor: bigint | null,
  ): Promise<{ rows: AdminCourseResponseDto[]; nextCursor: bigint | null }> {
    const rows = await this.curriculumRepo.listAdminCourses(cursor, limit + 1);
    const page = rows.slice(0, limit);
    return {
      rows: await this.toAdminCourseDtos(page),
      nextCursor: rows.length > limit ? page[page.length - 1]?.id ?? null : null,
    };
  }

  /** Mọi course của program, cùng hình dạng dòng R-26 (MCP `list_courses` có `programId`). */
  async listAdminProgramCourses(programId: bigint): Promise<AdminCourseResponseDto[]> {
    return this.toAdminCourseDtos(await this.curriculumRepo.listAdminCoursesForProgram(programId));
  }

  /** Course kèm mọi curriculum version của nó, mỗi version cùng hình dạng `getAdminCurriculumVersion`. */
  async getAdminCourse(courseId: bigint) {
    const course = await this.curriculumRepo.findCourseWithVersionIds(courseId);
    if (!course) {
      throw new HncaException({ code: "COURSE_NOT_FOUND", message: "Course not found." });
    }
    const { versionIds, ...courseRecord } = course;
    const versions = [];
    for (const versionId of versionIds) {
      versions.push(await this.getAdminCurriculumVersion(versionId));
    }
    return { ...this.toCourseDto(courseRecord), curriculumVersions: versions };
  }

  async getAdminCurriculumVersion(versionId: bigint) {
    const version = await this.curriculumRepo.findAdminCurriculumVersion(versionId);
    if (!version) {
      throw new HncaException({
        code: "NOT_FOUND",
        message: "Curriculum version not found.",
      });
    }
    return {
      id: version.id.toString(),
      courseId: version.courseId.toString(),
      versionCode: version.versionCode,
      title: version.title,
      status: version.status,
      is_editable: version.status === "draft",
      createdAt: version.createdAt.toISOString(),
      updatedAt: version.updatedAt.toISOString(),
      lessons: version.lessons.map((lesson) => ({
        id: lesson.id.toString(),
        orderIndex: lesson.orderIndex,
        title: lesson.title,
        description: lesson.description,
        videoProvider: lesson.videoProvider,
        videoId: lesson.videoId,
        completionPolicy: lesson.completionPolicy,
        createdAt: lesson.createdAt.toISOString(),
        assignment:
          lesson.assignment === null
            ? null
            : {
                id: lesson.assignment.id.toString(),
                title: lesson.assignment.title,
                promptMarkdown: lesson.assignment.promptMarkdown,
                maxScore: lesson.assignment.maxScore.toString(),
                passingScore: lesson.assignment.passingScore.toString(),
                maxAttempts: lesson.assignment.maxAttempts,
                createdAt: lesson.assignment.createdAt.toISOString(),
              },
        resources: lesson.resources.map((resource) => ({
          id: resource.id.toString(),
          title: resource.title,
          resourceType: resource.resourceType,
          externalUrl: resource.externalUrl,
          fileSizeBytes:
            resource.fileSizeBytes === null ? null : resource.fileSizeBytes.toString(),
        })),
      })),
    };
  }

  /**
   * `POST /v1/curriculum-versions` — Actor `academic_admin`.
   *
   * LUÔN sinh `draft` (§8a mục 1): `CurriculumRepository.createVersion` hard-code
   * `status: "draft"`, và DTO không có field `status` để ghi đè. Đường duy
   * nhất sang `published` là `:id/publish`, vốn kiểm INV-003 (>= 1 lesson) —
   * cho tạo thẳng `published` là vòng qua cái kiểm đó mà không ai thấy.
   *
   * Course tồn tại được kiểm tường minh (không đợi FK violation) vì §8 freeze
   * `404 COURSE_NOT_FOUND` cho nhánh này; lỗi FK của Postgres là `P2003`,
   * không phân biệt được cột nào nếu sau này có thêm FK.
   */
  async createCurriculumVersion(
    input: CreateCurriculumVersionBody,
  ): Promise<CurriculumVersionResponseDto> {
    const courseId = BigInt(input.courseId);
    const exists = await this.curriculumRepo.courseExists(courseId);
    if (!exists) {
      throw new HncaException({
        code: "COURSE_NOT_FOUND",
        message: "Course not found.",
      });
    }
    try {
      const version = await this.curriculumRepo.createVersion({
        courseId,
        versionCode: input.versionCode,
        title: input.title,
      });
      return this.toDto(version);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new HncaException({
          code: "VERSION_CODE_TAKEN",
          message: `versionCode "${input.versionCode}" đã tồn tại cho course này.`,
        });
      }
      throw err;
    }
  }

  /**
   * `POST /v1/curriculum-versions/:id/lessons` — Actor `academic_admin`.
   *
   * Version phải `draft` (INV-002/INV-003: `published` là BẤT BIẾN — thêm
   * lesson vào version đã published nghĩa là đổi nội dung khoá học DƯỚI CHÂN
   * những lớp đang chạy trên chính version đó). `archived` cũng bị chặn vì
   * cùng lý do: nó chỉ khác `published` ở chỗ không được gán cho cohort MỚI.
   */
  async createLesson(
    versionId: bigint,
    input: CreateLessonBody,
  ): Promise<LessonResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      // KHOÁ row version TRƯỚC khi đọc status, KHÔNG phải `findVersionById`
      // thường: đọc không khoá thì giữa lúc thấy 'draft' và lúc INSERT vẫn có
      // khe cho `:id/publish` chen vào commit (xem docstring
      // `lockVersionForUpdate`). Bọc `$transaction` thôi là KHÔNG đủ —
      // READ COMMITTED không chặn ghi xen kẽ.
      const status = await this.curriculumRepo.lockVersionForUpdate(versionId, {
        tx,
      });
      if (status === null) {
        throw new HncaException({
          code: "NOT_FOUND",
          message: "Curriculum version not found.",
        });
      }
      if (status !== "draft") {
        throw new HncaException({
          code: "CURRICULUM_NOT_DRAFT",
          message: `Curriculum version is "${status}", not "draft" (INV-002).`,
        });
      }
      try {
        const lesson = await this.curriculumRepo.createLesson(
          {
            curriculumVersionId: versionId,
            orderIndex: input.orderIndex,
            title: input.title,
            description: input.description ?? null,
            videoProvider: input.videoProvider,
            videoId: input.videoId ?? null,
            completionPolicy: input.completionPolicy,
          },
          { tx },
        );
        return this.toLessonDto(lesson);
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new HncaException({
            code: "ORDER_INDEX_TAKEN",
            message: `orderIndex ${input.orderIndex} đã được dùng trong version này.`,
          });
        }
        throw err;
      }
    });
  }

  /**
   * `POST /v1/lessons/:id/assignment` — Actor `academic_admin`.
   *
   * Thứ tự kiểm bám đúng §8: lesson tồn tại → version `draft` hoặc
   * `published` → chưa có assignment → `passing_score <= max_score`. Version
   * `published` được thêm bài tập vì bài tập về nhà thường soạn sau buổi học;
   * trigger `reject_published_curriculum_write` (migration 077) mở đúng việc
   * INSERT này, còn sửa bài đã có thì vẫn chặn. Kiểm score CUỐI có chủ đích:
   * một payload vừa sai điểm vừa trỏ vào version `archived` thì lỗi đáng báo
   * trước là "không được sửa version này", không phải lỗi số học.
   *
   * `hasAssignment` được kiểm tường minh dù `lesson_id` đã UNIQUE, vì §8
   * freeze mã riêng `409 ASSIGNMENT_ALREADY_EXISTS`; nhánh `P2002` bên dưới
   * là lưới đỡ cho race giữa check và INSERT, trả CÙNG một mã.
   */
  async createAssignment(
    lessonId: bigint,
    input: CreateAssignmentBody,
  ): Promise<AssignmentResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const lesson = await this.curriculumRepo.findLessonWithVersionStatus(
        lessonId,
        { tx },
      );
      if (!lesson) {
        throw new HncaException({
          code: "NOT_FOUND",
          message: "Lesson not found.",
        });
      }

      // Đọc lesson ở trên KHÔNG khoá gì, nên `lesson.versionStatus` có thể đã
      // cũ ngay khi vừa đọc xong. Khoá row version rồi lấy status TỪ BẢN KHOÁ
      // — đó mới là giá trị dùng để quyết định (cùng race đã mô tả ở
      // `lockVersionForUpdate`). `versionStatus` của lượt đọc trên cố ý KHÔNG
      // được dùng để chặn.
      const status = await this.curriculumRepo.lockVersionForUpdate(
        lesson.curriculumVersionId,
        { tx },
      );
      if (status === null) {
        throw new HncaException({
          code: "NOT_FOUND",
          message: "Curriculum version not found.",
        });
      }
      if (status !== "draft" && status !== "published") {
        throw new HncaException({
          code: "CURRICULUM_NOT_DRAFT",
          message: `Curriculum version is "${status}"; assignments can only be added to "draft" or "published" (INV-002).`,
        });
      }
      if (lesson.hasAssignment) {
        throw new HncaException({
          code: "ASSIGNMENT_ALREADY_EXISTS",
          message: "Lesson already has an assignment (1-1).",
        });
      }

      const maxScore = new Prisma.Decimal(input.maxScore);
      const passingScore = new Prisma.Decimal(input.passingScore);
      // So sánh bằng `Decimal.gt`, KHÔNG bằng `>` trên number: đây chính là cặp
      // giá trị sẽ đi vào `NUMERIC(4,2)`, so sánh phải cùng ngữ nghĩa với
      // `chk_passing_le_max` của DB.
      if (passingScore.gt(maxScore)) {
        throw new HncaException({
          code: "INVALID_SCORE_RANGE",
          message: "passingScore must be <= maxScore (chk_passing_le_max).",
        });
      }

      try {
        const assignment = await this.curriculumRepo.createAssignment(
          {
            lessonId,
            title: input.title,
            promptMarkdown: input.promptMarkdown,
            maxScore,
            passingScore,
            maxAttempts: input.maxAttempts,
          },
          { tx },
        );
        return this.toAssignmentDto(assignment);
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new HncaException({
            code: "ASSIGNMENT_ALREADY_EXISTS",
            message: "Lesson already has an assignment (1-1).",
          });
        }
        throw err;
      }
    });
  }

  /**
   * Dòng R-26 kèm `cohorts[]`: một query lớp cho cả trang và một query số chỗ đã chiếm cho mọi lớp
   * đó, không phụ thuộc số dòng.
   */
  private async toAdminCourseDtos(courses: AdminCourseRecord[]): Promise<AdminCourseResponseDto[]> {
    const enrollmentService = this.enrollmentService;
    if (!enrollmentService) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "EnrollmentService is unavailable.",
      });
    }
    const cohorts = await this.curriculumRepo.listCohortsForCourses(courses.map((c) => c.id));
    const seats = await enrollmentService.countConsumedSeatsByCohort(cohorts.map((c) => c.id));
    const byCourse = new Map<bigint, AdminCourseCohortDto[]>();
    for (const cohort of cohorts) {
      const list = byCourse.get(cohort.courseId) ?? [];
      list.push({
        id: cohort.id.toString(),
        code: cohort.code,
        title: cohort.title,
        status: cohort.status,
        delivery_mode: cohort.deliveryMode,
        capacity: cohort.capacity,
        enrolled_count: seats.get(cohort.id) ?? 0,
      });
      byCourse.set(cohort.courseId, list);
    }
    const thumbnailUrls = await Promise.all(courses.map((c) => courseThumbnailUrl(this.storageService, c.id, c.thumbnailKey)));
    return courses.map(({ hienTrenDanhMuc, openCohorts, ...course }, index) => ({
      ...this.toCourseDto(course),
      thumbnailUrl: thumbnailUrls[index] ?? null,
      hien_tren_danh_muc: hienTrenDanhMuc,
      open_cohorts: openCohorts,
      cohorts: byCourse.get(course.id) ?? [],
    }));
  }

  private toCourseDto(course: CourseRecord): CourseResponseDto {
    return {
      id: course.id.toString(),
      slug: course.slug,
      title: course.title,
      description: course.description,
      thumbnailKey: course.thumbnailKey,
      programId: course.programId === null ? null : course.programId.toString(),
      sortOrder: course.sortOrder,
      isPublished: course.isPublished,
      createdAt: course.createdAt.toISOString(),
      updatedAt: course.updatedAt.toISOString(),
    };
  }

  private toLessonDto(lesson: LessonRecord): LessonResponseDto {
    return {
      id: lesson.id.toString(),
      curriculumVersionId: lesson.curriculumVersionId.toString(),
      orderIndex: lesson.orderIndex,
      title: lesson.title,
      description: lesson.description,
      videoProvider: lesson.videoProvider,
      videoId: lesson.videoId,
      completionPolicy: lesson.completionPolicy,
      createdAt: lesson.createdAt.toISOString(),
    };
  }

  private toAssignmentDto(
    assignment: AssignmentRecord,
  ): AssignmentResponseDto {
    return {
      id: assignment.id.toString(),
      lessonId: assignment.lessonId.toString(),
      title: assignment.title,
      promptMarkdown: assignment.promptMarkdown,
      maxScore: assignment.maxScore.toString(),
      passingScore: assignment.passingScore.toString(),
      maxAttempts: assignment.maxAttempts,
    createdAt: assignment.createdAt.toISOString(),
    };
  }

  private async createClonedVersionRow(
    tx: PrismaTransactionClient,
    source: CurriculumVersionRecord,
    input: CloneCurriculumVersionInput,
  ): Promise<CurriculumVersionRecord> {
    try {
      return await this.curriculumRepo.createVersion(
        {
          courseId: source.courseId,
          versionCode: input.versionCode,
          title: input.title?.trim() || `${source.title} (Clone)`,
        },
        { tx },
      );
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        // ĐÃ ĐÓNG (v4.12, Panda chốt 06/09/2026): §8 dòng `:id/clone` nay
        // liệt kê `409 VERSION_CODE_TAKEN` bên cạnh `404 SOURCE_NOT_FOUND`.
        //
        // Lịch sử chỗ này đáng giữ lại: 2026-09-05 review độc lập vòng 2 BÁC
        // ĐÚNG một bản sửa dùng mã này khi §8 chưa có nó — lúc ấy là tự sửa
        // contract, không phải cài đặt contract. Lần này thứ tự làm đúng:
        // sửa §8 trước, rồi mới sửa code.
        throw new HncaException({
          code: "VERSION_CODE_TAKEN",
          message: `versionCode "${input.versionCode}" đã tồn tại cho course này.`,
        });
      }
      throw err;
    }
  }

  /**
   * Sequential theo thiết kế: mỗi lesson mới phải có `id` (do DB sinh) TRƯỚC
   * khi tạo assignment/resource con trỏ FK vào nó — không gộp thành
   * `createMany` được. Đây là bulk admin action bị chặn bởi biên độ curriculum
   * của một khoá học (thực tế ~9-12 lesson/version), không phải request-path
   * đọc lặp lại theo số lượng user — không vi phạm tinh thần "N+1" của §19.6b.
   */
  private async cloneLessonsInto(
    tx: PrismaTransactionClient,
    sourceVersionId: bigint,
    newVersionId: bigint,
  ): Promise<number> {
    const sourceLessons = await this.curriculumRepo.findLessonsWithChildren(
      sourceVersionId,
      { tx },
    );

    for (const lesson of sourceLessons) {
      const newLesson = await this.curriculumRepo.createLesson(
        {
          curriculumVersionId: newVersionId,
          orderIndex: lesson.orderIndex,
          title: lesson.title,
          description: lesson.description,
          videoProvider: lesson.videoProvider,
          videoId: lesson.videoId,
          completionPolicy: lesson.completionPolicy,
        },
        { tx },
      );

      if (lesson.assignment) {
        await this.curriculumRepo.createAssignment(
          { lessonId: newLesson.id, ...lesson.assignment },
          { tx },
        );
      }

      for (const resource of lesson.resources) {
        await this.curriculumRepo.createLessonResource(
          { lessonId: newLesson.id, ...resource },
          { tx },
        );
      }
    }

    return sourceLessons.length;
  }

  private toDto(
    version: CurriculumVersionRecord,
  ): CurriculumVersionResponseDto {
    return {
      id: version.id.toString(),
      courseId: version.courseId.toString(),
      versionCode: version.versionCode,
      title: version.title,
      status: version.status,
      createdAt: version.createdAt.toISOString(),
      updatedAt: version.updatedAt.toISOString(),
    };
  }
}

/**
 * `P2002` = unique constraint violation (Prisma). Tách thành hàm dùng chung
 * để mọi nhánh map lỗi trùng khoá đều nhận diện theo CÙNG một cách — mỗi
 * caller tự map sang error code đã freeze cho ĐÚNG constraint của mình.
 */
function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}
