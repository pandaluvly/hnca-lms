import { PrismaClient } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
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
  throw new Error(
    "me-sdt-taken.integration.spec.ts requires DATABASE_URL; do not skip this unique-constraint integration test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

describe("PATCH /v1/me — SDT_TAKEN (integration thật trên PostgreSQL)", () => {
  let prisma: PrismaClient;
  let usersService: UsersService;
  let ownerId: bigint;
  let otherUserId: bigint;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    usersService = new UsersService(
      new UsersRepository(prisma as never),
      prisma as never,
    );

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const owner = await prisma.nguoiDung.create({
      data: {
        email: `hs-sdt-owner-${suffix}@example.test`,
        hoTen: "HS Sdt Owner",
        sdt: "0900000880",
      },
    });
    ownerId = owner.id;
    const otherUser = await prisma.nguoiDung.create({
      data: {
        email: `hs-sdt-other-${suffix}@example.test`,
        hoTen: "HS Sdt Other",
      },
    });
    otherUserId = otherUser.id;
  }, 60_000);

  afterAll(async () => {
    await prisma.nguoiDung
      .deleteMany({ where: { id: { in: [ownerId, otherUserId] } } })
      .catch(() => undefined);
    await prisma.$disconnect();
  });

  test.each(["+84900000880", "0084900000880", "0084 900 000 880"])(
    "số trùng của người khác viết %s -> 409 SDT_TAKEN và không đổi row",
    async (sdt) => {
      const error = await usersService
        .updateMyProfile(otherUserId, sdt)
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(HncaException);
      expect((error as HncaException).code).toBe("SDT_TAKEN");
      expect((error as HncaException).getStatus()).toBe(409);

      const otherUser = await prisma.nguoiDung.findUniqueOrThrow({
        where: { id: otherUserId },
      });
      expect(otherUser.sdt).toBeNull();
    },
  );

  test("chủ tài khoản lưu lại chính số của mình khác cách viết -> thành công", async () => {
    const profile = await usersService.updateMyProfile(ownerId, "+84900000880");

    expect(profile.sdt).toBe("+84900000880");
  });

  test("số viết 0084 được ghi ở dạng 0 nội địa", async () => {
    const profile = await usersService.updateMyProfile(
      ownerId,
      "0084 900 000 880",
    );

    expect(profile.sdt).toBe("0900000880");
  });
});
