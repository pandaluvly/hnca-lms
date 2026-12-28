import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";
import type { RepositoryContext } from "../../common/database/base.repository";
import { CATALOG_COHORT_STATUSES } from "../catalog/catalog.repository";
import type {
  AdminCourseCohortRecord,
  AdminCourseRecord,
  AssignmentRecord,
  CourseRecord,
  CreateAssignmentInput,
  CreateCourseInput,
  CreateCurriculumVersionInput,
  CreateLessonInput,
  CreateLessonResourceInput,
  ActiveCurriculumEnrollmentRecord,
  CurriculumContextRecord,
  CurriculumVersionRecord,
  CurriculumVersionStatus,
  LessonRecord,
  LessonWithChildrenRecord,
  LessonWithVersionStatusRecord,
  CohortKnowledgeScopeRecord,
  RagAllowedLessonsRecord,
  ReleasedLessonResourcesRecord,
  StudentLessonRecord,
} from "./curriculum.types";

/**
 * Physical writer của `lop_hoc.courses`, `curriculum_versions`, `lessons`,
 * `assignments`, `lesson_resources` là `hnca-api` (§4 Ownership Matrix,
 * §12 `CurriculumModule`). Field allowlist tường minh ở mọi query — không
 * `SELECT *`, không trả entity Prisma thẳng ra Service/Controller không qua
 * type map (§19.6b `READ-IMPL-02` áp dụng tinh thần dù đây là Command module).
 */
@Injectable()
export class CurriculumRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * `POST /v1/courses` — không có pre-check `slug` riêng ở đây: index UNIQUE
   * của Postgres là trọng tài duy nhất không có khe race giữa SELECT và
   * INSERT. Service bắt `P2002` map sang `409 COURSE_SLUG_TAKEN`.
   */
  async createCourse(
    input: CreateCourseInput,
    ctx: RepositoryContext = {},
  ): Promise<CourseRecord> {
    const client = ctx.tx ?? this.prisma;
    return client.course.create({
      data: {
        slug: input.slug,
        title: input.title,
        description: input.description,
        programId: input.programId,
        sortOrder: input.sortOrder,
      },
      select: {
        id: true,
        slug: true,
        title: true,
        description: true,
        thumbnailKey: true,
        programId: true,
        sortOrder: true,
        isPublished: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async courseExists(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.course.findUnique({
      where: { id },
      select: { id: true },
    });
    return row !== null;
  }

  async listCoursesForProgram(programId: bigint): Promise<CourseRecord[]> {
    return this.prisma.course.findMany({
      where: { programId },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      select: {
        id: true,
        slug: true,
        title: true,
        description: true,
        thumbnailKey: true,
        programId: true,
        sortOrder: true,
        isPublished: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  /** Course kèm id các curriculum version của nó (cũ trước), `null` nếu course không tồn tại. */
  async findCourseWithVersionIds(
    id: bigint,
  ): Promise<(CourseRecord & { versionIds: bigint[] }) | null> {
    const row = await this.prisma.course.findUnique({
      where: { id },
      select: {
        id: true,
        slug: true,
        title: true,
        description: true,
        thumbnailKey: true,
        programId: true,
        sortOrder: true,
        isPublished: true,
        createdAt: true,
        updatedAt: true,
        versions: { orderBy: { id: "asc" }, select: { id: true } },
      },
    });
    if (!row) return null;
    const { versions, ...course } = row;
    return { ...course, versionIds: versions.map((version) => version.id) };
  }

  /** R-26: course theo `id` tăng dần, kèm cờ danh mục và số lớp đang mở/sắp mở (`CATALOG_COHORT_STATUSES`). */
  async listAdminCourses(
    cursor: bigint | null,
    limitPlusOne: number,
  ): Promise<AdminCourseRecord[]> {
    return this.findAdminCourses({
      where: cursor === null ? {} : { id: { gt: cursor } },
      orderBy: [{ id: "asc" }],
      take: limitPlusOne,
    });
  }

  /** Dòng cùng hình dạng R-26 cho mọi course của một program, theo `(sort_order, id)`. */
  async listAdminCoursesForProgram(programId: bigint): Promise<AdminCourseRecord[]> {
    return this.findAdminCourses({
      where: { programId },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    });
  }

  private async findAdminCourses(args: {
    where: Prisma.CourseWhereInput;
    orderBy: Prisma.CourseOrderByWithRelationInput[];
    take?: number;
  }): Promise<AdminCourseRecord[]> {
    const rows = await this.prisma.course.findMany({
      ...args,
      select: {
        id: true,
        slug: true,
        title: true,
        description: true,
        thumbnailKey: true,
        programId: true,
        sortOrder: true,
        isPublished: true,
        hienTrenDanhMuc: true,
        createdAt: true,
        updatedAt: true,
        _count: {
          select: { cohorts: { where: { status: { in: [...CATALOG_COHORT_STATUSES] } } } },
        },
      },
    });
    return rows.map(({ _count, ...course }) => ({ ...course, openCohorts: _count.cohorts }));
  }

  /** Mọi lớp (mọi trạng thái) của các course trong MỘT query, theo `(start_date, id)`. */
  async listCohortsForCourses(courseIds: bigint[]): Promise<AdminCourseCohortRecord[]> {
    if (courseIds.length === 0) return [];
    return this.prisma.$queryRaw<AdminCourseCohortRecord[]>`
      SELECT co.id, co.course_id AS "courseId", co.code, co.title, co.status,
             co.delivery_mode AS "deliveryMode", co.capacity
        FROM lop_hoc.cohorts co
       WHERE co.course_id = ANY(${courseIds}::bigint[])
       ORDER BY co.start_date, co.id`;
  }

  async findAdminCurriculumVersion(id: bigint) {
    return this.prisma.curriculumVersion.findUnique({
      where: { id },
      select: {
        id: true,
        courseId: true,
        versionCode: true,
        title: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        lessons: {
          orderBy: [{ orderIndex: "asc" }, { id: "asc" }],
          select: {
            id: true,
            orderIndex: true,
            title: true,
            description: true,
            videoProvider: true,
            videoId: true,
            completionPolicy: true,
            createdAt: true,
            assignment: {
              select: {
                id: true,
                title: true,
                promptMarkdown: true,
                maxScore: true,
                passingScore: true,
                maxAttempts: true,
                createdAt: true,
              },
            },
            resources: {
              orderBy: { id: "asc" },
              select: {
                id: true,
                title: true,
                resourceType: true,
                externalUrl: true,
                fileSizeBytes: true,
              },
            },
          },
        },
      },
    });
  }

  /**
   * Nguồn dữ liệu cho `POST /v1/lessons/:id/assignment`: lesson + status của
   * version chứa nó + "đã có assignment chưa", trong MỘT query. `assignment:
   * { select: { id: true } }` là quan hệ 1-1 nên không phải subquery đếm.
   */
  async findLessonWithVersionStatus(
    lessonId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<LessonWithVersionStatusRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.lesson.findUnique({
      where: { id: lessonId },
      select: {
        id: true,
        curriculumVersionId: true,
        curriculumVersion: { select: { status: true } },
        assignment: { select: { id: true } },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      curriculumVersionId: row.curriculumVersionId,
      versionStatus: row.curriculumVersion.status as CurriculumVersionStatus,
      hasAssignment: row.assignment !== null,
    };
  }

  /**
   * `SELECT ... FOR UPDATE` row `curriculum_versions` — điểm SERIALIZE chống
   * đúng một race đã bị review độc lập bắt (2026-09-05):
   *
   *   T1 `POST .../lessons` đọc status='draft' → (khe hở) → T2 `:id/publish`
   *   commit → T1 INSERT ⇒ lesson chui vào version ĐÃ published, phá INV-002
   *   và INV-003 (nội dung đổi dưới chân lớp đang chạy trên version đó).
   *
   * Check-rồi-ghi mà không khoá thì luôn có khe hở đó, dù bọc transaction.
   * Khoá row ở đây đóng cả hai chiều: nếu publish tới trước, nó giữ row-lock
   * qua UPDATE cho tới khi commit nên lời gọi này CHỜ rồi đọc được
   * 'published' (Postgres READ COMMITTED đọc lại bản mới nhất sau khi hết
   * chờ) và từ chối; nếu lời gọi này tới trước, publish chờ và chỉ chạy sau
   * khi lesson đã vào — đúng thứ tự, không mất dữ liệu.
   *
   * Phải là `$queryRaw`: Prisma không có API `FOR UPDATE`. Trả `null` khi
   * version không tồn tại.
   */
  async lockVersionForUpdate(
    versionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<CurriculumVersionStatus | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM lop_hoc.curriculum_versions WHERE id = ${versionId} FOR UPDATE
    `;
    const row = rows[0];
    return row ? (row.status as CurriculumVersionStatus) : null;
  }

  async findVersionById(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<CurriculumVersionRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.curriculumVersion.findUnique({
      where: { id },
      select: {
        id: true,
        courseId: true,
        versionCode: true,
        title: true,
        status: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!row) return null;
    return { ...row, status: row.status as CurriculumVersionStatus };
  }

  async countLessons(
    versionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    return client.lesson.count({
      where: { curriculumVersionId: versionId },
    });
  }

  /**
   * CAS publish — UPDATE ... WHERE status = 'draft' nguyên tử. `count`
   * trả về khác 1 nghĩa là state đã đổi giữa lúc Service check và lúc UPDATE
   * (race hoặc đã publish trước đó) — Service chịu trách nhiệm map lỗi.
   *
   * Trả kèm `updatedAt` — CHÍNH giá trị vừa ghi xuống DB, không phải một
   * `new Date()` khác. Lý do: `audit_logs.after_state` (§7.3
   * `08. SPEC-security.md`) phải phản ánh đúng cái DB thật sự lưu; `updateMany`
   * không trả về row nên nếu Service tự sinh `new Date()` sẽ LỆCH vài
   * mili-giây so với giá trị thật ⇒ audit nói sai. Trả ngược lên ở đây rẻ hơn
   * và chính xác hơn cả việc đọc lại row (thêm 1 query mỗi lần publish).
   */
  async publishVersionCas(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ count: number; updatedAt: Date }> {
    const client = ctx.tx ?? this.prisma;
    const updatedAt = new Date();
    const result = await client.curriculumVersion.updateMany({
      where: { id, status: "draft" },
      data: { status: "published", updatedAt },
    });
    return { count: result.count, updatedAt };
  }

  async createVersion(
    input: CreateCurriculumVersionInput,
    ctx: RepositoryContext = {},
  ): Promise<CurriculumVersionRecord> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.curriculumVersion.create({
      data: {
        courseId: input.courseId,
        versionCode: input.versionCode,
        title: input.title,
        status: "draft",
      },
      select: {
        id: true,
        courseId: true,
        versionCode: true,
        title: true,
        status: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return { ...row, status: row.status as CurriculumVersionStatus };
  }

  /**
   * Nguồn dữ liệu deep-clone (`POST /v1/curriculum-versions/:id/clone`) —
   * MỘT query trả toàn bộ lesson + assignment (1-1 optional) + resources
   * (1-N) của version nguồn, sắp theo `order_index` để giữ đúng thứ tự khi
   * tạo lại. Tránh N+1 ở bước ĐỌC; các INSERT sau đó buộc phải tuần tự vì
   * lesson mới phải có `id` trước khi tạo assignment/resource con trỏ vào nó.
   */
  async findLessonsWithChildren(
    versionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<LessonWithChildrenRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.lesson.findMany({
      where: { curriculumVersionId: versionId },
      orderBy: { orderIndex: "asc" },
      select: {
        orderIndex: true,
        title: true,
        description: true,
        videoProvider: true,
        videoId: true,
        completionPolicy: true,
        assignment: {
          select: {
            title: true,
            promptMarkdown: true,
            maxScore: true,
            passingScore: true,
            maxAttempts: true,
          },
        },
        resources: {
          select: {
            title: true,
            resourceType: true,
            storageKey: true,
            externalUrl: true,
            fileSizeBytes: true,
          },
        },
      },
    });
    return rows;
  }

  /**
   * Trả nguyên `LessonRecord` (không chỉ `{ id }`) vì `POST
   * /v1/curriculum-versions/:id/lessons` phải echo lại row vừa tạo —
   * `created_at` và các cột có DEFAULT ở DDL chỉ DB mới biết giá trị thật.
   * Đường deep-clone chỉ dùng `.id`, không ảnh hưởng.
   */
  async createLesson(
    input: CreateLessonInput,
    ctx: RepositoryContext = {},
  ): Promise<LessonRecord> {
    const client = ctx.tx ?? this.prisma;
    return client.lesson.create({
      data: {
        curriculumVersionId: input.curriculumVersionId,
        orderIndex: input.orderIndex,
        title: input.title,
        description: input.description,
        videoProvider: input.videoProvider,
        videoId: input.videoId,
        completionPolicy: input.completionPolicy,
      },
      select: {
        id: true,
        curriculumVersionId: true,
        orderIndex: true,
        title: true,
        description: true,
        videoProvider: true,
        videoId: true,
        completionPolicy: true,
        createdAt: true,
      },
    });
  }

  /**
   * Trả `AssignmentRecord` vì `POST /v1/lessons/:id/assignment` phải echo row
   * vừa tạo. Đường deep-clone bỏ qua giá trị trả về, không ảnh hưởng.
   */
  async createAssignment(
    input: CreateAssignmentInput,
    ctx: RepositoryContext = {},
  ): Promise<AssignmentRecord> {
    const client = ctx.tx ?? this.prisma;
    return client.assignment.create({
      data: {
        lessonId: input.lessonId,
        title: input.title,
        promptMarkdown: input.promptMarkdown,
        maxScore: input.maxScore,
        passingScore: input.passingScore,
        maxAttempts: input.maxAttempts,
      },
      select: {
        id: true,
        lessonId: true,
        title: true,
        promptMarkdown: true,
        maxScore: true,
        passingScore: true,
        maxAttempts: true,
        createdAt: true,
      },
    });
  }

  async createLessonResource(
    input: CreateLessonResourceInput,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.lessonResource.create({
      data: {
        lessonId: input.lessonId,
        title: input.title,
        resourceType: input.resourceType,
        storageKey: input.storageKey,
        externalUrl: input.externalUrl,
        fileSizeBytes: input.fileSizeBytes,
      },
    });
  }

  async resolveActiveEnrollmentForResources(
    userId: bigint,
    cohortId: bigint | null,
    ctx: RepositoryContext = {},
  ): Promise<ActiveCurriculumEnrollmentRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.enrollment.findMany({
      where: { userId, status: "active", ...(cohortId !== null ? { cohortId } : {}) },
      select: {
        cohortId: true,
        activatedAt: true,
        enrolledAt: true,
        cohort: { select: { curriculumVersionId: true } },
      },
    });
    const selected = rows.sort(
      (a, b) =>
        (b.activatedAt ?? b.enrolledAt).getTime() -
        (a.activatedAt ?? a.enrolledAt).getTime(),
    )[0];
    return selected
      ? {
          cohortId: selected.cohortId,
          curriculumVersionId: selected.cohort.curriculumVersionId,
        }
      : null;
  }

  /**
   * Bài học `lessonId` nếu học viên `userId` được đọc nó, ngược lại `null` (không phân biệt "không
   * tồn tại" với "không được xem"). Được đọc khi có một enrollment `active`/`completed` (cùng tập
   * trạng thái của chi tiết buổi học `GET /v1/me/cohort-sessions/:id`) ở một lớp mà:
   *  - bài thuộc phiên bản lớp đang ghim VÀ có buổi của lớp đó cho bài này đã release
   *    (`release_policy <> 'locked'`, `released_at <= now()` — cùng vị từ release của lịch học); hoặc
   *  - phiên bản của bài được cấp cho lớp trong `lop_hoc.cohort_curriculum_access` (mọi bài).
   * Cả hai vế nằm trong một câu SQL; resource và bài tập chỉ đọc sau khi vế quyền đã qua.
   */
  async findStudentLesson(
    userId: bigint,
    lessonId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<StudentLessonRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        curriculum_version_id: bigint;
        version_code: string;
        version_title: string;
        course_title: string;
        order_index: number;
        title: string;
        description: string | null;
        video_provider: string | null;
        video_id: string | null;
        released_in_own_cohort: boolean;
      }>
    >`
      WITH eligible AS (
        SELECT co.id AS cohort_id, co.curriculum_version_id
          FROM lop_hoc.enrollments e
          JOIN lop_hoc.cohorts co ON co.id = e.cohort_id
         WHERE e.user_id = ${userId}
           AND e.status IN ('active', 'completed')
      ),
      access AS (
        SELECT bool_or(
                 el.curriculum_version_id = l.curriculum_version_id
                 AND EXISTS (
                   SELECT 1 FROM lop_hoc.cohort_sessions cs
                    WHERE cs.cohort_id = el.cohort_id
                      AND cs.lesson_id = l.id
                      AND cs.release_policy <> 'locked'
                      AND cs.released_at IS NOT NULL
                      AND cs.released_at <= now()
                 )
               ) AS released_in_own_cohort,
               bool_or(EXISTS (
                 SELECT 1 FROM lop_hoc.cohort_curriculum_access a
                  WHERE a.cohort_id = el.cohort_id
                    AND a.curriculum_version_id = l.curriculum_version_id
               )) AS granted
          FROM lop_hoc.lessons l
          CROSS JOIN eligible el
         WHERE l.id = ${lessonId}
      )
      SELECT l.id, l.curriculum_version_id, cv.version_code, cv.title AS version_title,
             c.title AS course_title, l.order_index, l.title, l.description,
             l.video_provider, l.video_id,
             COALESCE(access.released_in_own_cohort, false) AS released_in_own_cohort
        FROM lop_hoc.lessons l
        JOIN lop_hoc.curriculum_versions cv ON cv.id = l.curriculum_version_id
        JOIN lop_hoc.courses c ON c.id = cv.course_id
        CROSS JOIN access
       WHERE l.id = ${lessonId}
         AND (access.released_in_own_cohort OR access.granted)
    `;
    const row = rows[0];
    if (!row) return null;

    const [resources, assignment] = await Promise.all([
      client.lessonResource.findMany({
        where: { lessonId: row.id },
        orderBy: { id: "asc" },
        select: {
          id: true,
          title: true,
          resourceType: true,
          storageKey: true,
          externalUrl: true,
          fileSizeBytes: true,
        },
      }),
      client.assignment.findUnique({
        where: { lessonId: row.id },
        select: {
          id: true,
          title: true,
          promptMarkdown: true,
          maxScore: true,
          passingScore: true,
          maxAttempts: true,
        },
      }),
    ]);

    return {
      id: row.id,
      curriculumVersionId: row.curriculum_version_id,
      versionCode: row.version_code,
      versionTitle: row.version_title,
      courseTitle: row.course_title,
      orderIndex: row.order_index,
      title: row.title,
      description: row.description,
      videoProvider: row.video_provider,
      videoId: row.video_id,
      access: row.released_in_own_cohort ? "released_in_own_cohort" : "granted_version",
      resources,
      assignment,
    };
  }

  async findReleasedLessonResourcesForStudent(
    userId: bigint,
    cohortId: bigint,
    curriculumVersionId: bigint,
    sessionOrder: number,
    now: Date,
    ctx: RepositoryContext = {},
  ): Promise<ReleasedLessonResourcesRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const session = await client.cohortSession.findFirst({
      where: {
        cohortId,
        releasePolicy: { not: "locked" },
        releasedAt: { not: null, lte: now },
        lesson: { curriculumVersionId, orderIndex: sessionOrder },
        cohort: {
          curriculumVersionId,
          enrollments: { some: { userId, status: "active" } },
        },
      },
      select: {
        lesson: {
          select: {
            title: true,
            resources: {
              select: {
                title: true,
                resourceType: true,
                storageKey: true,
                externalUrl: true,
              },
            },
          },
        },
      },
    });
    if (!session) return null;
    return {
      lessonTitle: session.lesson.title,
      resources: session.lesson.resources,
    };
  }

  async findContextCacheDigestSource(
    cohortId: bigint,
    now: Date,
    ctx: RepositoryContext = {},
  ): Promise<CurriculumContextRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const cohort = await client.cohort.findUnique({
      where: { id: cohortId },
      select: {
        id: true,
        curriculumVersionId: true,
        curriculumVersion: { select: { versionCode: true } },
      },
    });
    if (!cohort) return null;
    const sessions = await client.cohortSession.findMany({
      where: {
        cohortId,
        releasePolicy: { not: "locked" },
        releasedAt: { not: null, lte: now },
        lesson: { curriculumVersionId: cohort.curriculumVersionId },
      },
      select: { lesson: { select: { orderIndex: true } } },
      orderBy: { lesson: { orderIndex: "asc" } },
    });
    return {
      cohortId: cohort.id,
      curriculumVersionId: cohort.curriculumVersionId,
      versionTag: cohort.curriculumVersion.versionCode,
      releasedSessions: sessions.map((session) => session.lesson.orderIndex),
    };
  }

  /**
   * B-RAG (API-BOT-24) — nguồn `allowedLessonIds` cho §5 SPEC-rag bước 1/3
   * (predicate SQL đã freeze `04. SPEC-api-v2.5.md` §17 INV-RAG-001, PHẦN
   * curriculum-version + release-policy — KHÔNG bao gồm điều kiện enrollment
   * ở query này, xem docstring `RagAllowedLessonsRecord`). CÙNG hình dạng
   * query với `findContextCacheDigestSource` (API-BOT-22, ngay phía trên) —
   * đọc trực tiếp `cohort_sessions`/`lessons` qua Prisma relation, tiền lệ đã
   * có (§11 SPEC-rag: RagModule không sở hữu bảng nào, đi qua facade của
   * `CurriculumModule` — CurriculumModule đã đọc trực tiếp 2 bảng này cho
   * chính route "sibling" API-BOT-22, không phải case mới). Trả `null` khi
   * cohort không tồn tại — caller (RagQueryService) không phân biệt riêng
   * case này với NOT_ENROLLED (§6: "0 row = từ chối", ưu tiên NOT_ENROLLED
   * trước vì check enrollment chạy TRƯỚC lời gọi hàm này).
   */
  async findAllowedLessonIdsForRag(
    cohortId: bigint,
    now: Date,
    ctx: RepositoryContext = {},
  ): Promise<RagAllowedLessonsRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const cohort = await client.cohort.findUnique({
      where: { id: cohortId },
      select: { curriculumVersionId: true },
    });
    if (!cohort) return null;
    const sessions = await client.cohortSession.findMany({
      where: {
        cohortId,
        releasePolicy: { not: "locked" },
        releasedAt: { not: null, lte: now },
        lesson: { curriculumVersionId: cohort.curriculumVersionId },
      },
      select: { lesson: { select: { id: true } } },
    });
    // Dedup — một lesson lý thuyết có thể ứng với >1 `cohort_sessions` row
    // (reschedule tạo thêm bản ghi lịch sử) dù thực tế hiếm; `Set` đảm bảo
    // `allowedLessonIds` không có phần tử trùng trước khi đưa vào filter
    // Qdrant (§5 bước 3 — `lesson_id` match any [:allowedLessonIds]).
    const allowedLessonIds = Array.from(
      new Set(sessions.map((session) => session.lesson.id)),
    );
    return { curriculumVersionId: cohort.curriculumVersionId, allowedLessonIds };
  }

  /** Lớp + khoá (`curriculum_versions.course_id`) của một lớp; `null` khi lớp không tồn tại. */
  async findKnowledgeScopeForCohort(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<CohortKnowledgeScopeRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const cohort = await client.cohort.findUnique({
      where: { id: cohortId },
      select: { id: true, code: true, curriculumVersion: { select: { courseId: true } } },
    });
    if (!cohort) return null;
    return { cohortId: cohort.id, cohortCode: cohort.code, courseId: cohort.curriculumVersion.courseId };
  }
}
