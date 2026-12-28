import { PrismaClient } from "@prisma/client";
import { AssistantAgyDailyRepository } from "./assistant-agy-daily.repository";

const databaseUrl = process.env.DATABASE_URL;

const runWhenDatabase = databaseUrl ? describe : describe.skip;

runWhenDatabase("AssistantAgyDailyRepository — Postgres thật", () => {
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const repository = new AssistantAgyDailyRepository(prisma as never);
  const day = new Date("2098-01-01T00:00:00.000Z");
  // So bằng literal DATE: Date của JS gửi lên là timestamptz, so với cột DATE sẽ lệch ngày khi TimeZone của phiên khác UTC.
  const dayLiteral = "2098-01-01";

  beforeAll(async () => prisma.$connect());
  afterAll(async () => prisma.$disconnect());
  beforeEach(async () => prisma.$executeRawUnsafe("DELETE FROM he_thong.assistant_agy_daily WHERE ngay = $1::date", dayLiteral));
  afterEach(async () => prisma.$executeRawUnsafe("DELETE FROM he_thong.assistant_agy_daily WHERE ngay = $1::date", dayLiteral));

  it("hai request song song tại mép cap chỉ claim đúng một slot", async () => {
    const claimed = await Promise.all([repository.claimSlot(day, 1), repository.claimSlot(day, 1)]);
    expect(claimed.filter(Boolean)).toHaveLength(1);
    const rows = await prisma.$queryRaw<{ so_cau: number }[]>`SELECT so_cau FROM he_thong.assistant_agy_daily WHERE ngay = ${dayLiteral}::date`;
    expect(rows).toEqual([{ so_cau: 1 }]);
  });
});
