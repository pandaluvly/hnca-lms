/**
 * `better-auth` là ESM thuần, Jest của repo này không parse được. Giả lập ĐÚNG
 * một gói ở biên ngoài — phần còn lại của cây DI vẫn là hàng thật, nên vẫn bắt
 * được lỗi thiếu `imports`. Cùng cách làm với `me.module.spec.ts`.
 */
jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({ api: {}, handler: jest.fn() })),
}));

import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { PrismaModule } from "../../common/database/prisma.module";
import { AuditModule } from "../audit/audit.module";
import { EventsModule } from "../events/events.module";
import { AdminCurriculumController } from "./admin-curriculum.controller";
import { CoursesController } from "./courses.controller";
import { CurriculumController } from "./curriculum.controller";
import { CurriculumModule } from "./curriculum.module";
import { LessonsController } from "./lessons.controller";

/**
 * TEST DÂY NỐI — dựng module qua ĐÚNG DI của Nest, không `new Controller(...)`.
 *
 * Vì sao phải có file này: toàn bộ unit test của `curriculum.service.spec.ts`
 * dựng service bằng `new`, nên chúng KHÔNG THỂ thấy `CurriculumModule` quên
 * đăng ký một controller mới hay thiếu một `imports` — mà thiếu `AuthModule`
 * là `AuthGuard` không resolve được `AuthService` và **mọi route chết ngay lúc
 * khởi động**. Đúng lỗi `MeModule` đã trả giá 2026-09-05 (review độc lập bắt
 * được, test không bắt được), và đúng bài học nợ N8: *test xanh không chứng
 * minh dây nối đúng*.
 *
 * CỐ Ý KHÔNG `overrideGuard(AuthGuard)`: chính việc Nest phải RESOLVE ĐƯỢC phụ
 * thuộc của guard mới là thứ test này canh. Override guard đi thì module quên
 * `imports: [AuthModule]` vẫn xanh — đã đo thật ở `MeModule`.
 */
describe("CurriculumModule — dây nối DI thật", () => {
  async function buildModule() {
    // `PrismaModule`/`EventsModule`/`AuditModule` chỉ có mặt khi ROOT module
    // nạp; test dựng module cô lập nên phải thêm tay. CỐ Ý KHÔNG thêm
    // `AuthModule` / `StorageModule`: nếu `CurriculumModule` quên import chúng
    // thì `.compile()` phải ném ngay tại đây.
    return Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        PrismaModule,
        EventsModule,
        AuditModule,
        CurriculumModule,
      ],
    }).compile();
  }

  it("compile được — thiếu một `imports` nào là ném ngay ở bước này", async () => {
    const moduleRef = await buildModule();
    await moduleRef.close();
  });

  // Bốn controller, không phải một: `CoursesController` và `LessonsController`
  // là file mới của lát A. Quên một dòng trong `controllers: [...]` thì route
  // đơn giản là KHÔNG TỒN TẠI, và mọi unit test service vẫn xanh.
  it.each([
    ["CoursesController", CoursesController],
    ["CurriculumController", CurriculumController],
    ["LessonsController", LessonsController],
    ["AdminCurriculumController", AdminCurriculumController],
  ])("%s được đăng ký và nhận CurriculumService qua DI", async (_name, ctor) => {
    const moduleRef = await buildModule();
    const controller = moduleRef.get(ctor as never);

    expect(controller).toBeInstanceOf(ctor);
    // Đọc field private qua index signature — chấp nhận trong test để chứng
    // minh DI đã bơm thật, thay vì chỉ chứng minh "class dựng được".
    expect(
      (controller as unknown as Record<string, unknown>).curriculumService,
    ).toBeDefined();

    await moduleRef.close();
  });
});
