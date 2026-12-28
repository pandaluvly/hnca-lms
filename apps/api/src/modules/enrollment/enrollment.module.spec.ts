/**
 * `better-auth` là ESM thuần, Jest của repo này không parse được. Giả lập ĐÚNG
 * một gói ở biên ngoài — phần còn lại của cây DI vẫn là hàng thật.
 */
jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({ api: {}, handler: jest.fn() })),
}));

import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { PrismaModule } from "../../common/database/prisma.module";
import { AuditModule } from "../audit/audit.module";
import { EventsModule } from "../events/events.module";
import { EnrollmentsController } from "./enrollment.controller";
import { EnrollmentModule } from "./enrollment.module";
import { EnrollmentService } from "./enrollment.service";

/**
 * TEST DÂY NỐI — dựng module qua ĐÚNG DI của Nest, CỐ Ý KHÔNG `overrideGuard`.
 * Cùng lý do `me.module.spec.ts` / `curriculum.module.spec.ts` /
 * `cohorts.module.spec.ts`.
 *
 * Riêng lát C có thêm một dây MỚI phải canh: `EnrollmentModule` nay cần
 * `imports: [UsersModule]` để inject `UsersService` (facade tạo `nguoi_dung` +
 * cấp role cho lệnh 7). Thiếu nó thì `EnrollmentService` không dựng được và
 * TOÀN BỘ EnrollmentModule chết lúc khởi động — kể cả hai route refund/defer
 * vốn đang chạy thật.
 */
describe("EnrollmentModule — dây nối DI thật", () => {
  async function buildModule() {
    return Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        PrismaModule,
        EventsModule,
        AuditModule,
        EnrollmentModule,
      ],
    }).compile();
  }

  it("compile được — thiếu một `imports` nào là ném ngay ở bước này", async () => {
    const moduleRef = await buildModule();
    await moduleRef.close();
  });

  it("EnrollmentsController được đăng ký và nhận EnrollmentService qua DI", async () => {
    const moduleRef = await buildModule();
    const controller = moduleRef.get(EnrollmentsController);

    expect(controller).toBeInstanceOf(EnrollmentsController);
    expect(
      (controller as unknown as Record<string, unknown>).enrollmentService,
    ).toBeDefined();

    await moduleRef.close();
  });

  it("EnrollmentService nhận UsersService qua DI (dây mới của lệnh 7)", async () => {
    const moduleRef = await buildModule();
    const service = moduleRef.get(EnrollmentService);

    expect(
      (service as unknown as Record<string, unknown>).usersService,
    ).toBeDefined();

    await moduleRef.close();
  });
});
