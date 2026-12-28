import { PrismaClient } from "@prisma/client";
import { UsersRepository } from "../users/users.repository";
import { UsersService } from "../users/users.service";

const DATABASE_URL = process.env.DATABASE_URL;

function assertNotProductionDatabase(databaseUrl: string | undefined): void {
  const match = /\/([^/?]+)(\?.*)?$/.exec(databaseUrl ?? "");
  const dbName = match?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(
      `DATABASE_URL ("${dbName ?? "?"}") is not unambiguously a test database; refusing integration test.`,
    );
  }
}

if (!DATABASE_URL) {
  throw new Error("me-danh-xung.integration.spec.ts requires DATABASE_URL; do not skip this integration test.");
}
assertNotProductionDatabase(DATABASE_URL);

describe("PATCH/GET /v1/me — danh_xung (integration thật trên PostgreSQL)", () => {
  let prisma: PrismaClient;
  let usersService: UsersService;
  let userId: bigint;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    usersService = new UsersService(new UsersRepository(prisma as never), prisma as never);
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const user = await prisma.nguoiDung.create({
      data: { email: `hs-danh-xung-${suffix}@example.test`, hoTen: "HS Danh Xung" },
    });
    userId = user.id;
  }, 60_000);

  afterAll(async () => {
    await prisma.nguoiDung.deleteMany({ where: { id: userId } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  test("mới tạo ⇒ danhXung là null, không đoán từ tên", async () => {
    const profile = await usersService.getMeProfile(userId);
    expect(profile.danhXung).toBeNull();
  });

  test("PATCH ghi danh_xung và GET đọc lại đúng giá trị đó", async () => {
    const patched = await usersService.updateMyProfile(userId, null, "chi");
    expect(patched.danhXung).toBe("chi");
    const read = await usersService.getMeProfile(userId);
    expect(read.danhXung).toBe("chi");
  });

  test("PATCH không có danh_xung giữ nguyên cột; null đưa về chưa chọn", async () => {
    const kept = await usersService.updateMyProfile(userId, null);
    expect(kept.danhXung).toBe("chi");
    const cleared = await usersService.updateMyProfile(userId, null, null);
    expect(cleared.danhXung).toBeNull();
    expect((await usersService.getMeProfile(userId)).danhXung).toBeNull();
  });
});
