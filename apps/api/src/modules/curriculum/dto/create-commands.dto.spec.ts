import {
  createAssignmentBodySchema,
} from "./create-assignment.dto";
import { createCourseBodySchema } from "./create-course.dto";
import { createCurriculumVersionBodySchema } from "./create-curriculum-version.dto";
import { createLessonBodySchema } from "./create-lesson.dto";

/**
 * Bốn schema này CHẶN THẬT chứ không chỉ mô tả kiểu: kebab-case của `slug` đi
 * vào URL công khai, và `.strict()` là thứ duy nhất chặn client tự nhét
 * `status: "published"` để vòng qua INV-002 (§8a mục 1). Test theo đúng hai
 * điểm đó, không test lại chuyện Zod biết `min(1)`.
 */
describe("createCourseBodySchema (lệnh 1)", () => {
  it.each([
    "hung-nghiep-cung-ai",
    "khoa-2026",
    "ai",
  ])("nhận slug kebab-case hợp lệ: %s", (slug) => {
    expect(
      createCourseBodySchema.safeParse({ slug, title: "T" }).success,
    ).toBe(true);
  });

  it.each([
    ["chữ hoa", "Hung-Nghiep"],
    ["gạch dưới", "hung_nghiep"],
    ["hai gạch liền", "hung--nghiep"],
    ["mở đầu bằng gạch", "-hung"],
    ["kết thúc bằng gạch", "hung-"],
    ["khoảng trắng", "hung nghiep"],
    ["dấu tiếng Việt", "hưng-nghiệp"],
    ["rỗng", ""],
  ])("từ chối slug %s", (_label, slug) => {
    expect(
      createCourseBodySchema.safeParse({ slug, title: "T" }).success,
    ).toBe(false);
  });

  it("từ chối field lạ (.strict) — không im lặng bỏ qua", () => {
    expect(
      createCourseBodySchema.safeParse({
        slug: "a",
        title: "T",
        isPublished: false,
      }).success,
    ).toBe(false);
  });

  it("nhận programId tuỳ chọn và sortOrder nguyên", () => {
    expect(
      createCourseBodySchema.safeParse({
        slug: "khoa-nang-cao",
        title: "Khoá nâng cao",
        programId: "3",
        sortOrder: -1,
      }).success,
    ).toBe(true);
  });

  it.each(["0", "-1", "1.5", "program-1"])(
    "từ chối programId không phải số nguyên dương: %s",
    (programId) => {
      expect(
        createCourseBodySchema.safeParse({ slug: "a", title: "T", programId }).success,
      ).toBe(false);
    },
  );
});

describe("createCurriculumVersionBodySchema (lệnh 2)", () => {
  it("nhận payload hợp lệ", () => {
    expect(
      createCurriculumVersionBodySchema.safeParse({
        courseId: "10",
        versionCode: "K01",
        title: "Bản 1",
      }).success,
    ).toBe(true);
  });

  // §8a mục 1 — đây là cửa hậu vòng qua INV-002/INV-003. Nếu ai đó bỏ
  // `.strict()` thì Zod im lặng bỏ field và test này đỏ.
  it("từ chối `status` — không có đường tạo thẳng published", () => {
    const result = createCurriculumVersionBodySchema.safeParse({
      courseId: "10",
      versionCode: "K01",
      title: "Bản 1",
      status: "published",
    });
    expect(result.success).toBe(false);
  });

  it.each(["0", "-1", "abc", "1.5", ""])(
    "từ chối courseId không phải số nguyên dương: %s",
    (courseId) => {
      expect(
        createCurriculumVersionBodySchema.safeParse({
          courseId,
          versionCode: "K01",
          title: "T",
        }).success,
      ).toBe(false);
    },
  );
});

describe("createLessonBodySchema (lệnh 3)", () => {
  it("áp default đúng DDL khi client bỏ trống", () => {
    const result = createLessonBodySchema.safeParse({
      orderIndex: 1,
      title: "Buổi 1",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.videoProvider).toBe("youtube");
      expect(result.data.completionPolicy).toBe("video_and_submission");
    }
  });

  // CHECK constraint migration 002 — giá trị ngoài union phải vỡ ở biên, chứ
  // không đi tới Postgres rồi trả 500.
  it.each(["vimeo", "youtube "])(
    "từ chối videoProvider ngoài CHECK constraint: %s",
    (videoProvider) => {
      expect(
        createLessonBodySchema.safeParse({
          orderIndex: 1,
          title: "T",
          videoProvider,
        }).success,
      ).toBe(false);
    },
  );

  it("từ chối completionPolicy ngoài CHECK constraint", () => {
    expect(
      createLessonBodySchema.safeParse({
        orderIndex: 1,
        title: "T",
        completionPolicy: "auto",
      }).success,
    ).toBe(false);
  });

  it.each([0, -1, 1.5])("từ chối orderIndex %s", (orderIndex) => {
    expect(
      createLessonBodySchema.safeParse({ orderIndex, title: "T" }).success,
    ).toBe(false);
  });
});

describe("createAssignmentBodySchema (lệnh 4)", () => {
  const BASE = { title: "BTVN", promptMarkdown: "Làm bài" };

  it("áp default 10/5/10 khi client bỏ trống", () => {
    const result = createAssignmentBodySchema.safeParse(BASE);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.maxScore).toBe(10);
      expect(result.data.passingScore).toBe(5);
      expect(result.data.maxAttempts).toBe(10);
    }
  });

  // NUMERIC(4,2): quá 99.99 hoặc quá 2 chữ số thập phân thì Postgres tự làm
  // tròn / ném numeric overflow ở tầng dưới — chặn ở đây để lỗi gọi đúng tên.
  it.each([100, 99.999, 5.005])("từ chối maxScore %s (NUMERIC(4,2))", (maxScore) => {
    expect(
      createAssignmentBodySchema.safeParse({ ...BASE, maxScore }).success,
    ).toBe(false);
  });

  it("từ chối maxScore = 0 (DDL: max_score > 0)", () => {
    expect(
      createAssignmentBodySchema.safeParse({ ...BASE, maxScore: 0 }).success,
    ).toBe(false);
  });

  // Cận dưới HAI cột khác nhau: passing_score >= 0 nhưng max_score > 0.
  it("nhận passingScore = 0 (DDL: passing_score >= 0)", () => {
    expect(
      createAssignmentBodySchema.safeParse({ ...BASE, passingScore: 0 })
        .success,
    ).toBe(true);
  });

  it("từ chối passingScore âm", () => {
    expect(
      createAssignmentBodySchema.safeParse({ ...BASE, passingScore: -0.01 })
        .success,
    ).toBe(false);
  });

  // passing > max KHÔNG bị chặn ở đây — Service mới là chỗ trả
  // `400 INVALID_SCORE_RANGE` theo §8; gộp vào Zod là mất mã lỗi đã freeze.
  it("KHÔNG chặn passingScore > maxScore ở tầng schema (Service lo, mã lỗi khác)", () => {
    expect(
      createAssignmentBodySchema.safeParse({
        ...BASE,
        maxScore: 5,
        passingScore: 9,
      }).success,
    ).toBe(true);
  });

  it.each([0, -1, 1.5])("từ chối maxAttempts %s", (maxAttempts) => {
    expect(
      createAssignmentBodySchema.safeParse({ ...BASE, maxAttempts }).success,
    ).toBe(false);
  });
});
