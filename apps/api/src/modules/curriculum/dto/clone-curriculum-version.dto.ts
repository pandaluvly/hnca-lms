import { z } from "zod";

/**
 * Body của `POST /v1/curriculum-versions/:id/clone`. §14 không đặc tả field
 * request cụ thể ngoài "Deep clone ... sang Version mới (draft)" — nhưng DB
 * (`curriculum_versions.version_code`) là NOT NULL + UNIQUE(course_id,
 * version_code), nên bắt buộc caller cung cấp `versionCode` cho version đích.
 * `title` optional — Service tự fallback `"${source.title} (Clone)"`.
 */
export const cloneCurriculumVersionBodySchema = z
  .object({
    versionCode: z.string().trim().min(1).max(50),
    title: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

export type CloneCurriculumVersionBody = z.infer<
  typeof cloneCurriculumVersionBodySchema
>;
