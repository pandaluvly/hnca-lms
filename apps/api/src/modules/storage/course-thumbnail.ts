import { randomUUID } from "node:crypto";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { StorageService } from "./storage.service";

/** Ảnh bìa khoá học: chỉ ba loại ảnh raster trình duyệt nào cũng vẽ được (không SVG). */
export const COURSE_THUMBNAIL_MIME_EXTENSION = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
} as const;

export type CourseThumbnailMime = keyof typeof COURSE_THUMBNAIL_MIME_EXTENSION;

export const COURSE_THUMBNAIL_MIMES = Object.keys(COURSE_THUMBNAIL_MIME_EXTENSION) as [CourseThumbnailMime, ...CourseThumbnailMime[]];

/** Cùng trần ảnh với tệp ảnh đính kèm Bé Thông: 5 MiB. */
export const MAX_COURSE_THUMBNAIL_BYTES = 5 * 1024 * 1024;

/**
 * Ảnh bìa đọc qua presigned GET của R2 (bucket không public). TTL lấy trần `signDownloadUrl`
 * cho phép: 900 giây. URL chỉ dùng để `<img>` tải một lần lúc vẽ trang; trang mở quá 15 phút rồi
 * dựng lại thẻ thì lần tải dữ liệu sau trả URL mới.
 */
export const COURSE_THUMBNAIL_URL_TTL_SECONDS = 900;

const KEY_PREFIX = "course-thumbnails";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** Key R2 mới cho ảnh bìa của course: `course-thumbnails/<courseId>/<uuid>.<ext>`. */
export function newCourseThumbnailKey(courseId: bigint, mime: CourseThumbnailMime): string {
  return `${KEY_PREFIX}/${courseId.toString()}/${randomUUID()}.${COURSE_THUMBNAIL_MIME_EXTENSION[mime]}`;
}

/** `true` khi `key` đúng dạng key ảnh bìa do API cấp cho CHÍNH course này. */
export function isCourseThumbnailKeyOf(courseId: bigint, key: string): boolean {
  const ext = Object.values(COURSE_THUMBNAIL_MIME_EXTENSION).join("|");
  return new RegExp(`^${KEY_PREFIX}/${courseId.toString()}/${UUID}\\.(?:${ext})$`).test(key);
}

/**
 * Đổi `thumbnail_key` thành URL đọc được. `null` khi course chưa có ảnh bìa, hoặc khi key không
 * đúng dạng `course-thumbnails/<courseId>/<uuid>.<ext>` của CHÍNH course đó: chỉ ký object nằm
 * dưới prefix ảnh bìa của khoá, để một giá trị lạ trong cột không thành link đọc object R2 khác.
 */
export async function courseThumbnailUrl(
  storage: StorageService | undefined,
  courseId: bigint,
  key: string | null,
): Promise<string | null> {
  if (key === null || !isCourseThumbnailKeyOf(courseId, key)) return null;
  if (storage === undefined) {
    throw new HncaException({ code: "INTERNAL_SERVER_ERROR", message: "StorageService is unavailable." });
  }
  return storage.signDownloadUrl(key, COURSE_THUMBNAIL_URL_TTL_SECONDS);
}
