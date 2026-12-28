jest.mock("better-auth", () => ({
  betterAuth: jest.fn((options: { database: unknown }) => ({
    api: {},
    handler: jest.fn(),
    // Giữ lại pool đã nhận để test soi được — đây là thứ quyết định "đóng đúng cái đang dùng".
    __pool: options.database,
  })),
}));

import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import type { Pool } from "pg";
import { PrismaModule } from "../../common/database/prisma.module";
import { AuthModule } from "./auth.module";
import { AuthPoolLifecycle } from "./auth-pool.lifecycle";
import { HNCA_AUTH, HNCA_AUTH_POOL } from "./auth.tokens";

/**
 * TEST DÂY NỐI cho vòng đời pool Better Auth (2026-09-07).
 *
 * Điều đáng canh nhất KHÔNG phải "có gọi `pool.end()` không" (`auth-pool.lifecycle.spec.ts` lo
 * rồi) mà là **đóng ĐÚNG CÁI POOL ĐANG ĐƯỢC DÙNG**. Nếu `HNCA_AUTH` và `AuthPoolLifecycle` nhận
 * hai instance khác nhau — rất dễ xảy ra nếu ai đó đổi provider thành `useFactory` không share —
 * thì lúc tắt máy ta đóng một pool rỗng còn pool thật vẫn giữ socket, và **tiến trình vẫn treo
 * y như trước khi sửa** trong khi mọi test đều xanh.
 */
describe("AuthModule — vòng đời pool Better Auth", () => {
  const ENV = {
    DATABASE_URL: "postgresql://u:p@localhost:5432/db",
    BETTER_AUTH_SECRET: "x".repeat(32),
    BETTER_AUTH_URL: "https://api.example.com",
    GOOGLE_CLIENT_ID: "gid",
    GOOGLE_CLIENT_SECRET: "gsecret",
  };

  async function build() {
    return Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ENV],
        }),
        PrismaModule,
        AuthModule,
      ],
    }).compile();
  }

  it("Better Auth và AuthPoolLifecycle cầm CÙNG MỘT pool", async () => {
    const moduleRef = await build();

    const pool = moduleRef.get<Pool>(HNCA_AUTH_POOL);
    const auth = moduleRef.get<{ __pool: unknown }>(HNCA_AUTH);
    const lifecycle = moduleRef.get(AuthPoolLifecycle);

    // So IDENTITY, không so hình dạng: hai pool khác nhau vẫn "trông giống nhau".
    expect(auth.__pool).toBe(pool);
    expect((lifecycle as unknown as { pool: Pool }).pool).toBe(pool);

    await pool.end();
    await moduleRef.close();
  });

  it("`AuthPoolLifecycle` được Nest đăng ký như một provider thật, không phải class mồ côi", async () => {
    // Class có `onApplicationShutdown` mà KHÔNG nằm trong `providers` thì Nest không bao giờ gọi
    // nó — hook thành code chết. Đây là NỬA THỨ HAI của cùng một bệnh: nửa thứ nhất là hook có
    // đăng ký nhưng `main.ts` không bắt tín hiệu nào để kích hoạt (nợ `enableShutdownHooks`), nửa
    // này là hook có tín hiệu nhưng không ai đăng ký. Cả hai đều cho ra "code trông như đang canh".
    const moduleRef = await build();

    expect(moduleRef.get(AuthPoolLifecycle)).toBeInstanceOf(AuthPoolLifecycle);

    await moduleRef.get<Pool>(HNCA_AUTH_POOL).end();
    await moduleRef.close();
  });
});
