import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { PrismaClient } from "@prisma/client";
import { UsersRepository } from "./users.repository";

const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  throw new Error("users.repository.integration.spec.ts requires DATABASE_URL for the migrated test database.");
}

function assertTestDatabase(databaseUrl: string): void {
  const database = /\/([^/?]+)(?:\?.*)?$/.exec(databaseUrl)?.[1];
  if (!database?.toLowerCase().includes("test")) {
    throw new Error("users.repository.integration.spec.ts refuses a database without 'test' in its name.");
  }
}

assertTestDatabase(DATABASE_URL);

describe("UsersRepository.findByActiveZaloUserId on PostgreSQL", () => {
  const prefix = `zalo-actor-${randomUUID()}`;
  const seededUserIds: string[] = [];
  let client: Client;
  let prisma: PrismaClient;
  let repository: UsersRepository;

  beforeAll(async () => {
    client = new Client({ connectionString: DATABASE_URL });
    await client.connect();
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    repository = new UsersRepository(prisma as never);
  });

  afterAll(async () => {
    if (seededUserIds.length > 0) {
      await client.query("DELETE FROM he_thong.zalo_links WHERE user_id = ANY($1::bigint[])", [seededUserIds]);
      await client.query("DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])", [seededUserIds]);
      await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [seededUserIds]);
    }
    await prisma.$disconnect();
    await client.end();
  });

  async function createUser(name: string, active: boolean, roles: string[]): Promise<string> {
    const result = await client.query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten, is_active) VALUES ($1, $2, $3) RETURNING id",
      [`${prefix}-${name}@example.invalid`, name, active],
    );
    const userId = result.rows[0]!.id;
    seededUserIds.push(userId);
    for (const role of roles) {
      await client.query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [userId, role]);
    }
    return userId;
  }

  it("resolves an active linked student or staff member", async () => {
    const studentId = await createUser("Linked student", true, ["student"]);
    const inactiveStudentId = await createUser("Inactive student", false, ["student"]);
    const mentorId = await createUser("Linked mentor", true, ["mentor"]);
    const revokedStudentId = await createUser("Revoked student", true, ["student"]);

    await client.query(
      "INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'self_service'), ($3, $4, 'staff'), ($5, $6, 'staff'), ($7, $8, 'staff')",
      [studentId, `${prefix}-student`, inactiveStudentId, `${prefix}-inactive`, mentorId, `${prefix}-mentor`, revokedStudentId, `${prefix}-revoked`],
    );
    await client.query("UPDATE he_thong.zalo_links SET unlinked_at = now() WHERE zalo_user_id = $1", [`${prefix}-revoked`]);

    await expect(repository.findByActiveZaloUserId(`${prefix}-student`)).resolves.toEqual({
      id: BigInt(studentId),
      isActive: true,
      roles: ["student"],
      hoTen: "Linked student",
      danhXung: null,
    });
    await expect(repository.findByActiveZaloUserId(`${prefix}-inactive`)).resolves.toBeNull();
    await expect(repository.findByActiveZaloUserId(`${prefix}-mentor`)).resolves.toMatchObject({
      id: BigInt(mentorId),
      isActive: true,
      roles: ["mentor"],
      hoTen: "Linked mentor",
      danhXung: null,
    });
    await expect(repository.findByActiveZaloUserId(`${prefix}-revoked`)).resolves.toBeNull();
    await expect(repository.findByActiveZaloUserId(`${prefix}-unlinked`)).resolves.toBeNull();
  });
});
