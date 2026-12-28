import type { PrismaService } from "../../common/database/prisma.service";
import { EnrollmentRepository } from "./enrollment.repository";

describe("EnrollmentRepository.findStudentProgress", () => {
  it("API-BOT-19 explicit cohort keeps actor + authorized statuses in WHERE", async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const repo = new EnrollmentRepository({
      enrollment: { findMany },
    } as unknown as PrismaService);
    await expect(repo.findStudentProgress(99n, 7n)).resolves.toBeNull();
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: 99n,
          cohortId: 7n,
          status: { in: ["active", "completed", "suspended"] },
        },
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// 7 lệnh khai sinh dữ liệu — lát C (lệnh 7), SPEC-web §8 v4.11 / INV-006.
// ---------------------------------------------------------------------------

describe("EnrollmentRepository — INV-006 (lệnh 7)", () => {
  /**
   * `$queryRaw` là tagged template, nên assertion phải soi CHUỖI SQL thật.
   * Đây là chỗ duy nhất đọc được ba thứ mà mock ở tầng service không thấy: có
   * `FOR UPDATE` không, có đếm vế `orders` không, và `reserved_until` so với
   * `now()` của DB hay của app.
   */
  it("lockCohortForUpdate dùng FOR UPDATE trên lop_hoc.cohorts", async () => {
    const queryRaw = jest.fn().mockResolvedValue([]);
    const prisma = { $queryRaw: queryRaw } as unknown as PrismaService;

    await expect(
      new EnrollmentRepository(prisma).lockCohortForUpdate(7n),
    ).resolves.toBeNull();

    const text = (queryRaw.mock.calls[0][0] as string[]).join("?");
    // Thiếu `FOR UPDATE` thì hàm vẫn "chạy đúng" trong mọi test tuần tự, và
    // chỉ hỏng khi có hai request thật cùng lúc — đúng loại lỗi không bao giờ
    // tự lộ ra. Phải canh ở đây.
    expect(text).toContain("FOR UPDATE");
    expect(text).toContain("lop_hoc.cohorts");
  });

  it("countConsumedSeats đếm ĐỦ HAI vế của INV-006, dùng now() của DB", async () => {
    const queryRaw = jest.fn().mockResolvedValue([{ cohort_id: 7n, consumed: 3n }]);
    const prisma = { $queryRaw: queryRaw } as unknown as PrismaService;

    await expect(
      new EnrollmentRepository(prisma).countConsumedSeats(7n),
    ).resolves.toBe(3);

    const text = (queryRaw.mock.calls[0][0] as string[]).join("?");
    // Vế 1 — Seat-Consuming Enrollment.
    expect(text).toContain("lop_hoc.enrollments");
    expect(text).toContain("'active'");
    expect(text).toContain("'suspended'");
    // Vế 2 — Active Reservation. BỎ VẾ NÀY là chỗ hỏng âm thầm nguy hiểm nhất:
    // khi `POST /v1/orders` chạy, người đang giữ chỗ chờ thanh toán sẽ vô hình
    // với đường admin tạo tay ⇒ lớp vượt chỗ đúng lúc bán được hàng.
    expect(text).toContain("dang_ky.orders");
    expect(text).toContain("'pending_payment'");
    expect(text).toContain("'partially_paid'");
    // `now()` của DB, không phải `new Date()` của app — hai đồng hồ lệch nhau
    // thì biên "hết hạn giữ chỗ" tính sai.
    expect(text).toContain("reserved_until > now()");
  });

  it("countConsumedSeats trả 0 khi query không có row (không ném)", async () => {
    const queryRaw = jest.fn().mockResolvedValue([]);
    const prisma = { $queryRaw: queryRaw } as unknown as PrismaService;
    await expect(
      new EnrollmentRepository(prisma).countConsumedSeats(7n),
    ).resolves.toBe(0);
  });

  it("countConsumedSeatsByCohort không gọi DB khi danh sách lớp rỗng", async () => {
    const queryRaw = jest.fn();
    const prisma = { $queryRaw: queryRaw } as unknown as PrismaService;
    await expect(
      new EnrollmentRepository(prisma).countConsumedSeatsByCohort([]),
    ).resolves.toEqual(new Map());
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
