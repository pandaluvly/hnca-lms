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
import { EnrollmentService } from "../enrollment/enrollment.service";
import { UsersService } from "../users/users.service";
import { CohortSessionsController } from "./cohort-sessions.controller";
import { CohortReadinessController } from "./cohort-readiness.controller";
import { CohortReadinessService } from "./cohort-readiness.service";
import { CohortsController } from "./cohorts.controller";
import { StaffController } from "./staff.controller";
import { CohortsModule } from "./cohorts.module";
import { CohortsService } from "./cohorts.service";

/**
 * TEST DÂY NỐI — dựng module qua ĐÚNG DI của Nest. Cùng lý do và cùng cách làm
 * với `me.module.spec.ts` / `curriculum.module.spec.ts`: unit test dựng service
 * bằng `new` KHÔNG THỂ thấy module quên `imports: [AuthModule]` (⇒ `AuthGuard`
 * không resolve được `AuthService`, mọi route chết lúc khởi động) hay quên đăng
 * ký controller. CỐ Ý KHÔNG `overrideGuard` — chính việc Nest RESOLVE ĐƯỢC phụ
 * thuộc của guard mới là thứ test này canh.
 */
describe("CohortsModule — dây nối DI thật", () => {
  async function buildModule() {
    return Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        PrismaModule,
        EventsModule,
        AuditModule,
        CohortsModule,
      ],
    }).compile();
  }

  it("compile được — thiếu một `imports` nào là ném ngay ở bước này", async () => {
    const moduleRef = await buildModule();
    expect(moduleRef.get(EnrollmentService)).toBeInstanceOf(EnrollmentService);
    expect(moduleRef.get(UsersService)).toBeInstanceOf(UsersService);
    expect(
      (moduleRef.get(CohortsService) as unknown as Record<string, unknown>)
        .usersService,
    ).toBeInstanceOf(UsersService);
    await moduleRef.close();
  });

  it.each([
    ["CohortsController", CohortsController],
    ["CohortSessionsController", CohortSessionsController],
    ["StaffController", StaffController],
  ])("%s được đăng ký và nhận CohortsService qua DI", async (_name, ctor) => {
    const moduleRef = await buildModule();
    const controller = moduleRef.get(ctor as never);

    expect(controller).toBeInstanceOf(ctor);
    expect(
      (controller as unknown as Record<string, unknown>).cohortsService,
    ).toBeDefined();

    await moduleRef.close();
  });

  it("CohortReadinessController được đăng ký và nhận CohortReadinessService qua DI", async () => {
    const moduleRef = await buildModule();
    const controller = moduleRef.get(CohortReadinessController);

    expect(controller).toBeInstanceOf(CohortReadinessController);
    expect((controller as unknown as Record<string, unknown>).readiness).toBeInstanceOf(CohortReadinessService);
    await moduleRef.close();
  });
});
