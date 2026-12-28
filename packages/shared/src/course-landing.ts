/** Một nguồn ánh xạ khóa học đến trang giới thiệu (landing) công khai. Khóa chưa có domain sống thì không có mục. */
export const COURSE_LANDING_URL_BY_SLUG = {
  "co-ban": "https://coban.hungnghiepcungai.com",
} as const;

export function courseLandingUrl(courseSlug: string): string | null {
  return Object.hasOwn(COURSE_LANDING_URL_BY_SLUG, courseSlug)
    ? COURSE_LANDING_URL_BY_SLUG[courseSlug as keyof typeof COURSE_LANDING_URL_BY_SLUG]
    : null;
}
