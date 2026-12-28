import { courseLandingUrl } from "@hnca/shared";
import { Body, Controller, Delete, Get, Header, HttpCode, Logger, Param, Patch, Post, Put, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { positiveBigintId } from "../../common/utils/pg-bigint-id";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import {
  COURSE_THUMBNAIL_MIMES,
  courseThumbnailUrl,
  isCourseThumbnailKeyOf,
  MAX_COURSE_THUMBNAIL_BYTES,
  newCourseThumbnailKey,
} from "../storage/course-thumbnail";
import { StorageService } from "../storage/storage.service";
import { CatalogRepository, ThumbnailRowLockTimeoutError } from "./catalog.repository";

export interface CatalogCohortDto {
  id: number;
  code: string;
  title: string;
  delivery_mode: string;
  start_date: string;
  timezone: string;
  status: string;
  price: { amount: string; currency: string } | null;
}

export interface CatalogCourseDto {
  id: number;
  title: string;
  description: string | null;
  /** Presigned GET của ảnh bìa (TTL `COURSE_THUMBNAIL_URL_TTL_SECONDS`); `null` khi chưa có ảnh. */
  thumbnailUrl: string | null;
  my_cohort_id: number | null;
  /** Trang giới thiệu công khai của khóa (`courseLandingUrl`); `null` khi khóa chưa có landing. */
  landing_url: string | null;
  cohorts: CatalogCohortDto[];
}

export const courseIdParamsSchema = z.object({ id: positiveBigintId() }).strict();
const setListedBodySchema = z.object({ hien_tren_danh_muc: z.boolean() }).strict();
const thumbnailUploadUrlBodySchema = z
  .object({
    mime_type: z.enum(COURSE_THUMBNAIL_MIMES),
    size_bytes: z.number().int().min(1).max(MAX_COURSE_THUMBNAIL_BYTES),
  })
  .strict();
const setThumbnailBodySchema = z.object({ storage_key: z.string().min(1).max(500) }).strict();

/** Trang "Khóa học" của học viên (`.ai/DC-khoa-hoc-danh-muc.md` §2): chỉ course quản trị đã bật. */
@Controller("catalog")
@UseGuards(AuthGuard, RbacGuard)
export class CatalogController {
  constructor(
    private readonly repo: CatalogRepository,
    private readonly storage: StorageService,
  ) {}

  @Get("courses")
  @Roles("student")
  @Header("Cache-Control", "private, no-store")
  async listCourses(
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<{ success: true; data: CatalogCourseDto[] }> {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Thiếu session hợp lệ." });
    const courses = await this.repo.listListedCourses();
    const ids = courses.map((c) => c.id);
    const [cohorts, mine] = await Promise.all([
      this.repo.listOpenCohorts(ids),
      this.repo.myActiveCohortByCourse(BigInt(user.userId), ids),
    ]);
    const thumbnailUrls = await Promise.all(courses.map((c) => courseThumbnailUrl(this.storage, c.id, c.thumbnailKey)));
    return {
      success: true,
      data: courses.map((c, index) => ({
        id: Number(c.id),
        title: c.title,
        description: c.description,
        thumbnailUrl: thumbnailUrls[index] ?? null,
        my_cohort_id: mine.has(c.id.toString()) ? Number(mine.get(c.id.toString())) : null,
        landing_url: courseLandingUrl(c.slug),
        cohorts: cohorts
          .filter((co) => co.courseId === c.id)
          .map((co) => ({
            id: Number(co.id),
            code: co.code,
            title: co.title,
            delivery_mode: co.deliveryMode,
            // Cột DATE — cắt phần giờ để không hứa độ chính xác không có thật.
            start_date: co.startDate.toISOString().slice(0, 10),
            timezone: co.timezone,
            status: co.status,
            price:
              co.priceAmount !== null && co.priceCurrency !== null
                ? { amount: co.priceAmount, currency: co.priceCurrency }
                : null,
          })),
      })),
    };
  }
}

/**
 * Công tắc "hiện trên trang Khóa học" cho từng course — chỉ quản trị. Danh sách course kèm cờ và số lớp
 * mở là R-26 `GET /v1/admin/courses` (`programs/admin-courses.controller.ts`).
 */
@Controller("admin/courses")
@UseGuards(AuthGuard, RbacGuard)
export class AdminCourseCatalogFlagController {
  constructor(private readonly repo: CatalogRepository) {}

  @Patch(":id/danh-muc")
  @Roles("academic_admin", "super_admin")
  async setListed(
    @Param(new ZodValidationPipe(courseIdParamsSchema)) params: z.infer<typeof courseIdParamsSchema>,
    @Body(new ZodValidationPipe(setListedBodySchema)) body: z.infer<typeof setListedBodySchema>,
  ): Promise<{ success: true; data: { id: number; hien_tren_danh_muc: boolean } }> {
    if (!(await this.repo.setListed(params.id, body.hien_tren_danh_muc))) {
      throw new HncaException({ code: "COURSE_NOT_FOUND", message: "Course not found." });
    }
    return { success: true, data: { id: Number(params.id), hien_tren_danh_muc: body.hien_tren_danh_muc } };
  }
}

/**
 * Ảnh bìa course — chỉ quản trị, cùng quyền công tắc danh mục ở trên.
 *
 * Ba bước: xin URL PUT (key R2 do server cấp, gắn với course) → trình duyệt PUT ảnh thẳng lên R2 →
 * gán key cho course. Lúc gán, server HEAD object để chắc ảnh đã có trên R2, đúng loại và không
 * vượt trần, rồi mới ghi `thumbnail_key`. Các bước này và việc xoá best-effort object cũ giữ chung row lock.
 */
@Controller("admin/courses")
@UseGuards(AuthGuard, RbacGuard)
export class AdminCourseThumbnailController {
  private readonly logger = new Logger(AdminCourseThumbnailController.name);

  constructor(
    private readonly repo: CatalogRepository,
    private readonly storage: StorageService,
  ) {}

  private async deletePreviousThumbnail(courseId: bigint, previousKey: string | null, nextKey: string | null): Promise<void> {
    if (previousKey === null || previousKey === nextKey || !isCourseThumbnailKeyOf(courseId, previousKey)) return;
    try {
      const deleted = await this.storage.deleteObjects([previousKey]);
      if (!deleted.includes(previousKey)) this.logger.warn("course_thumbnail_old_delete_partial");
    } catch {
      this.logger.warn("course_thumbnail_old_delete_failed");
    }
  }

  private rethrowThumbnailLockTimeout(error: unknown): never {
    if (error instanceof ThumbnailRowLockTimeoutError) {
      this.logger.warn("course_thumbnail_lock_timeout");
      throw new HncaException({ code: "UPSTREAM_UNAVAILABLE", message: "Course thumbnail is being updated; try again." });
    }
    throw error;
  }

  @Post(":id/anh-bia/upload-url")
  @Roles("academic_admin", "super_admin")
  @HttpCode(200)
  async createUploadUrl(
    @Param(new ZodValidationPipe(courseIdParamsSchema)) params: z.infer<typeof courseIdParamsSchema>,
    @Body(new ZodValidationPipe(thumbnailUploadUrlBodySchema)) body: z.infer<typeof thumbnailUploadUrlBodySchema>,
  ): Promise<{ success: true; data: { upload_url: string; storage_key: string; expires_at: string; max_size_bytes: number } }> {
    if (!(await this.repo.courseExists(params.id))) {
      throw new HncaException({ code: "COURSE_NOT_FOUND", message: "Course not found." });
    }
    const storageKey = newCourseThumbnailKey(params.id, body.mime_type);
    const { url, expiresAt } = await this.storage.signUploadUrl(storageKey, body.mime_type);
    return {
      success: true,
      data: { upload_url: url, storage_key: storageKey, expires_at: expiresAt.toISOString(), max_size_bytes: MAX_COURSE_THUMBNAIL_BYTES },
    };
  }

  @Put(":id/anh-bia")
  @Roles("academic_admin", "super_admin")
  async setThumbnail(
    @Param(new ZodValidationPipe(courseIdParamsSchema)) params: z.infer<typeof courseIdParamsSchema>,
    @Body(new ZodValidationPipe(setThumbnailBodySchema)) body: z.infer<typeof setThumbnailBodySchema>,
  ): Promise<{ success: true; data: { id: number; thumbnailUrl: string | null } }> {
    if (!isCourseThumbnailKeyOf(params.id, body.storage_key)) {
      throw new HncaException({ code: "VALIDATION_FAILED", message: "storage_key is not a thumbnail key issued for this course." });
    }
    let changed: boolean;
    try {
      changed = await this.repo.changeThumbnailKey(
        params.id,
        body.storage_key,
        async () => {
        let head: Awaited<ReturnType<StorageService["headObject"]>>;
        try {
          head = await this.storage.headObject(body.storage_key);
        } catch (err) {
          this.logger.warn(`setThumbnail: R2 headObject failed for course=${params.id.toString()} — ${err instanceof Error ? err.name : "unknown"}`);
          throw new HncaException({ code: "UPSTREAM_UNAVAILABLE", message: "Could not reach storage to confirm the uploaded image — try again." });
        }
        if (
          head === null ||
          head.sizeBytes <= 0 ||
          head.sizeBytes > MAX_COURSE_THUMBNAIL_BYTES ||
          !(COURSE_THUMBNAIL_MIMES as readonly string[]).includes(head.contentType ?? "")
        ) {
          throw new HncaException({ code: "FILE_NOT_VERIFIED_ON_STORAGE", message: "Thumbnail image is missing on storage or does not match the allowed type/size." });
        }
        },
        (previousKey) => this.deletePreviousThumbnail(params.id, previousKey, body.storage_key),
      );
    } catch (error) {
      this.rethrowThumbnailLockTimeout(error);
    }
    if (!changed) {
      throw new HncaException({ code: "COURSE_NOT_FOUND", message: "Course not found." });
    }
    return { success: true, data: { id: Number(params.id), thumbnailUrl: await courseThumbnailUrl(this.storage, params.id, body.storage_key) } };
  }

  @Delete(":id/anh-bia")
  @Roles("academic_admin", "super_admin")
  async removeThumbnail(
    @Param(new ZodValidationPipe(courseIdParamsSchema)) params: z.infer<typeof courseIdParamsSchema>,
  ): Promise<{ success: true; data: { id: number; thumbnailUrl: null } }> {
    let changed: boolean;
    try {
      changed = await this.repo.changeThumbnailKey(
        params.id,
        null,
        async () => undefined,
        (previousKey) => this.deletePreviousThumbnail(params.id, previousKey, null),
      );
    } catch (error) {
      this.rethrowThumbnailLockTimeout(error);
    }
    if (!changed) {
      throw new HncaException({ code: "COURSE_NOT_FOUND", message: "Course not found." });
    }
    return { success: true, data: { id: Number(params.id), thumbnailUrl: null } };
  }
}
