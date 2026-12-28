import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { PrismaModule } from "../../common/database/prisma.module";
import { UsersModule } from "./users.module";
import { UsersService } from "./users.service";

/**
 * TEST DÂY NỐI — dựng `UsersModule` qua ĐÚNG DI của Nest.
 *
 * Vì sao có file này (07/09/2026): `PATCH /v1/me` (§8d) làm `UsersService` nhận thêm
 * `PrismaService` ở constructor. 27 unit test của `users.service.spec.ts` đều dựng service bằng
 * `new UsersService(repo, fakePrisma)`, nên chúng KHÔNG THỂ thấy ca "Nest không resolve được
 * `PrismaService`" — mà ca đó làm **chết cả app lúc khởi động**, không phải hỏng một route.
 *
 * `UsersModule` cố ý KHÔNG khai `imports: [PrismaModule]` (PrismaModule là `@Global()`), nên
 * quan hệ này chỉ đứng vững nhờ một quy ước ở nơi khác — đúng loại giả định cần một test canh.
 *
 * `ConfigModule` phải có: `PrismaService` nhận `ConfigService`. Thiếu nó thì test đỏ vì lý do
 * của chính test, không phải vì code sai — đã đo thật khi viết file này.
 */
describe("UsersModule — dây nối DI thật", () => {
  it("Nest dựng được UsersService với ĐỦ hai phụ thuộc, không phải undefined", async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        PrismaModule,
        UsersModule,
      ],
    }).compile();

    const service = moduleRef.get(UsersService);
    expect(service).toBeInstanceOf(UsersService);

    // Đọc field private qua index signature: chứng minh DI đã BƠM THẬT, thay vì chỉ chứng minh
    // "class dựng được". `prisma` là thứ `updateMyProfile` gọi `$transaction` lên — undefined ở đây
    // nghĩa là route PATCH nổ 500 ngay lời gọi đầu tiên.
    const deps = service as unknown as Record<string, unknown>;
    expect(deps.usersRepo).toBeDefined();
    expect(deps.prisma).toBeDefined();

    await moduleRef.close();
  });
});
