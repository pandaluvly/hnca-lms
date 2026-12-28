import { createCohortBodySchema } from "./create-cohort.dto";
import { createCohortSessionsBodySchema } from "./create-cohort-sessions.dto";

describe("createCohortBodySchema (lệnh 5)", () => {
  const BASE = {
    courseId: "10",
    curriculumVersionId: "1",
    code: "K01-HN",
    title: "Lớp K01",
    startDate: "2026-03-01",
  };

  it("áp default capacity 30 và timezone Asia/Ho_Chi_Minh đúng DDL", () => {
    const result = createCohortBodySchema.safeParse(BASE);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.capacity).toBe(30);
      expect(result.data.timezone).toBe("Asia/Ho_Chi_Minh");
    }
  });

  // §8a mục 1 — cửa hậu vòng qua INV-001. Bỏ `.strict()` là Zod im lặng bỏ
  // field và test này đỏ.
  it("từ chối `status` — không có đường tạo thẳng enrollment_open", () => {
    expect(
      createCohortBodySchema.safeParse({ ...BASE, status: "enrollment_open" })
        .success,
    ).toBe(false);
  });

  /**
   * ĐÂY LÀ BẪY ĐÃ TRẢ GIÁ Ở CHẶNG 2 (cursor R-03), đo thật trên Node 20:
   * `new Date("2026-02-31T00:00:00Z")` KHÔNG phải Invalid Date — nó trượt im
   * lặng sang 03/03. Regex `\d{4}-\d{2}-\d{2}` cũng cho qua. Chỉ kiểm khứ hồi
   * mới chặn được.
   */
  it.each([
    ["31/02 không tồn tại", "2026-02-31"],
    ["31/04 không tồn tại", "2026-04-31"],
    ["tháng 13", "2026-13-01"],
    ["ngày 00", "2026-01-00"],
  ])("từ chối ngày không có thật: %s", (_label, startDate) => {
    expect(createCohortBodySchema.safeParse({ ...BASE, startDate }).success).toBe(
      false,
    );
  });

  it("nhận 29/02 của năm nhuận (2028) — không chặn quá tay", () => {
    expect(
      createCohortBodySchema.safeParse({ ...BASE, startDate: "2028-02-29" })
        .success,
    ).toBe(true);
  });

  it("từ chối 29/02 của năm KHÔNG nhuận (2026)", () => {
    expect(
      createCohortBodySchema.safeParse({ ...BASE, startDate: "2026-02-29" })
        .success,
    ).toBe(false);
  });

  it.each(["2026-3-01", "2026/03/01", "2026-03-01T00:00:00Z", "01-03-2026"])(
    "từ chối định dạng ngày sai: %s",
    (startDate) => {
      expect(
        createCohortBodySchema.safeParse({ ...BASE, startDate }).success,
      ).toBe(false);
    },
  );

  it("từ chối capacity <= 0 (DDL: CHECK capacity > 0)", () => {
    expect(
      createCohortBodySchema.safeParse({ ...BASE, capacity: 0 }).success,
    ).toBe(false);
  });

  // endDate < startDate KHÔNG chặn ở schema — Service trả mã riêng
  // `400 INVALID_DATE_RANGE` theo §8.
  it("KHÔNG chặn endDate < startDate ở tầng schema (Service lo, mã lỗi khác)", () => {
    expect(
      createCohortBodySchema.safeParse({
        ...BASE,
        startDate: "2026-05-01",
        endDate: "2026-04-01",
      }).success,
    ).toBe(true);
  });
});

describe("createCohortSessionsBodySchema (lệnh 6)", () => {
  const ITEM = {
    lessonId: "100",
    sessionDate: "2026-03-02T12:00:00.000Z",
  };

  it("áp default durationMinutes 120 đúng DDL", () => {
    const result = createCohortSessionsBodySchema.safeParse([ITEM]);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data[0].durationMinutes).toBe(120);
    }
  });

  // Mảng rỗng gần như luôn là client gửi nhầm; trả 201 cho request không tạo
  // gì là nói dối.
  // §8: "Nhận **mảng**". Bọc `{ sessions: [...] }` là tự đổi hình dạng
  // contract — review độc lập bắt ở bản đầu của lát B.
  it("body là MẢNG TRẦN, không phải object bọc { sessions }", () => {
    expect(createCohortSessionsBodySchema.safeParse([ITEM]).success).toBe(true);
    expect(
      createCohortSessionsBodySchema.safeParse({ sessions: [ITEM] }).success,
    ).toBe(false);
  });

  it("từ chối mảng rỗng", () => {
    expect(createCohortSessionsBodySchema.safeParse([]).success).toBe(false);
  });

  it("từ chối sessionDate thiếu offset múi giờ", () => {
    expect(
      createCohortSessionsBodySchema.safeParse([{ ...ITEM, sessionDate: "2026-03-02T12:00:00" }]).success,
    ).toBe(false);
  });

  it("từ chối field lạ trong từng phần tử (.strict)", () => {
    // `zoomJoinUrl` là TÊN CŨ, đã đổi thành `meetingUrl` ở v4.12 — giữ đúng
    // tên cũ ở đây làm phép đo: contract mới phải từ chối nó, không "tiện tay"
    // nhận cả hai.
    expect(
      createCohortSessionsBodySchema.safeParse([{ ...ITEM, zoomJoinUrl: "https://zoom.us/j/1" }]).success,
    ).toBe(false);
  });

  // v4.12 — 5 field tuỳ chọn của lệnh 6 (`SPEC-web` §8).
  it("nhận đủ 5 field meeting/deadline tuỳ chọn", () => {
    expect(
      createCohortSessionsBodySchema.safeParse([
        {
          ...ITEM,
          meetingProvider: "google_meet",
          meetingId: "abc-defg-hij",
          meetingUrl: "https://meet.google.com/abc-defg-hij",
          meetingPasscode: "12345",
          assignmentDeadline: "2026-03-09T16:59:59.000Z",
        },
      ]).success,
    ).toBe(true);
  });

  it("5 field đó là TUỲ CHỌN — vắng mặt vẫn hợp lệ", () => {
    expect(createCohortSessionsBodySchema.safeParse([ITEM]).success).toBe(true);
  });

  it("từ chối meetingUrl không phải URL hợp lệ", () => {
    expect(
      createCohortSessionsBodySchema.safeParse([{ ...ITEM, meetingUrl: "khong-phai-url" }]).success,
    ).toBe(false);
  });

  it("từ chối assignmentDeadline thiếu offset múi giờ", () => {
    expect(
      createCohortSessionsBodySchema.safeParse([{ ...ITEM, assignmentDeadline: "2026-03-09T16:59:59" }]).success,
    ).toBe(false);
  });

  // KHÔNG ép enum `meetingProvider`: DDL cố ý không có CHECK (migration 015)
  // vì danh sách nhà cung cấp thay đổi theo thời gian.
  it("nhận meetingProvider lạ — không ép enum ở tầng schema", () => {
    expect(
      createCohortSessionsBodySchema.safeParse([{ ...ITEM, meetingProvider: "jitsi" }]).success,
    ).toBe(true);
  });

  // Biên [15, 600] KHÔNG kiểm ở schema — §8 freeze mã riêng
  // `400 INVALID_DURATION`, khác `400 VALIDATION_FAILED` của pipe.
  it("KHÔNG chặn durationMinutes ngoài biên ở tầng schema (Service lo)", () => {
    expect(
      createCohortSessionsBodySchema.safeParse([{ ...ITEM, durationMinutes: 5 }]).success,
    ).toBe(true);
  });

  it("vẫn chặn durationMinutes không phải số nguyên", () => {
    expect(
      createCohortSessionsBodySchema.safeParse([{ ...ITEM, durationMinutes: 30.5 }]).success,
    ).toBe(false);
  });
});
