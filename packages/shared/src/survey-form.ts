/** Một nguồn ánh xạ khóa học đến khảo sát cuối khóa đang được phát hành. */
export const SURVEY_FORM_BY_COURSE_SLUG = {
  "co-ban": "khao-sat-cuoi-khoa-co-ban",
} as const;

export type SurveyFormCode = (typeof SURVEY_FORM_BY_COURSE_SLUG)[keyof typeof SURVEY_FORM_BY_COURSE_SLUG];

export function surveyFormForCourseSlug(courseSlug: string): SurveyFormCode | null {
  return SURVEY_FORM_BY_COURSE_SLUG[courseSlug as keyof typeof SURVEY_FORM_BY_COURSE_SLUG] ?? null;
}
