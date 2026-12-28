/** ESM-only, xem lý do đầy đủ ở `assistant.service.spec.ts` (cùng khuôn `jest.mock("better-auth", ...)`). */
jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
}));

import { Client } from "pg";
import { PrismaClient } from "@prisma/client";
import { AssistantTurnsRepository } from "./assistant-turns.repository";
import { AssistantUsageRepository } from "./assistant-usage.repository";
import { AssistantService } from "./assistant.service";
import type { AssistantGenerateResult, AssistantModel } from "./assistant.types";

/**
 * Acceptance rows 1(config-gap)/2/3/4/6 — trần 30 câu/người/ngày, trần $10/ngày hệ thống, đua
 * tranh ở mức 29 dùng, lỗi upstream vẫn tính vào 30 câu, và một `ANTHROPIC_API_KEY` thiếu không
 * được phép đốt một câu. Tất cả đều cần Postgres THẬT + transaction thật (contract §3: "chống
 * vượt trần do đua... mỗi request mở transaction, pg_advisory_xact_lock... không dùng repository
 * giả").
 */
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
    "assistant-usage.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

/** Stub luôn trả lời "ok" trong 1 lượt — đếm số lần model thật sự được gọi. */
class OkStubModel implements AssistantModel {
  calls = 0;
  isAvailable(): boolean {
    return true;
  }
  async generate(): Promise<AssistantGenerateResult> {
    this.calls += 1;
    return { text: "trả lời stub", steps: 1, inputTokens: 10, outputTokens: 5, outcome: "ok" };
  }
}

class ThrowingStubModel implements AssistantModel {
  calls = 0;
  isAvailable(): boolean {
    return true;
  }
  async generate(): Promise<AssistantGenerateResult> {
    this.calls += 1;
    throw new Error("boom upstream (stub)");
  }
}

/** Mô phỏng `ANTHROPIC_API_KEY` thiếu: `isAvailable()` false, `generate()` không bao giờ được gọi. */
class UnconfiguredModel implements AssistantModel {
  generateCalls = 0;
  isAvailable(): boolean {
    return false;
  }
  async generate(): Promise<AssistantGenerateResult> {
    this.generateCalls += 1;
    throw new Error("generate() KHÔNG được gọi khi isAvailable() === false");
  }
}

function makeService(model: AssistantModel): { prisma: PrismaClient; service: AssistantService } {
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const repo = new AssistantUsageRepository(prisma as never);
  // Trần chi phí/số câu là thứ suite này canh — nội dung tool không liên quan, một factory rỗng
  // là đủ (KHÔNG có mock nào ở đây gọi `generate()` thật với tool nào cả).
  const service = new AssistantService(prisma as never, repo, new AssistantTurnsRepository(prisma as never), model, () => ({}));
  return { prisma, service };
}

async function seedUsageRows(client: Client, userId: bigint, usageDay: string, count: number): Promise<void> {
  await client.query(
    `INSERT INTO he_thong.assistant_usage
       (user_id, usage_day, steps, input_tokens, output_tokens, cost_usd_micros, outcome)
     SELECT $1, $2, 1, 10, 5, 70, 'ok'
     FROM generate_series(1, $3)`,
    [userId.toString(), usageDay, count],
  );
}

describe("Trần chi phí trợ lý (assistant_usage) trên Postgres THẬT", () => {
  let client: Client;
  let userId: bigint;
  const seededUserIds: bigint[] = [];

  beforeEach(async () => {
    client = new Client({ connectionString: DATABASE_URL });
    await client.connect();
    const email = `assistant-usage-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.local`;
    const row = await client.query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id",
      [email, "Assistant Usage Test"],
    );
    userId = BigInt(row.rows[0]?.id ?? "0");
    seededUserIds.push(userId);
  });

  afterEach(async () => {
    for (const id of seededUserIds.splice(0)) {
      await client
        .query("DELETE FROM he_thong.assistant_usage WHERE user_id = $1", [id.toString()])
        .catch(() => undefined);
      await client
        .query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [id.toString()])
        .catch(() => undefined);
    }
    await client.end();
  });

  /**
   * Acceptance row 2 — mutation cần chặn: (a) `>` thay vì `>=` (b) ngày tính bằng UTC thay vì
   * VN. Một kịch bản DUY NHẤT bắt được cả hai (xem chú thích từng bước).
   *
   * Seed trực tiếp 30 lượt trước ranh giới để ca này chỉ đo quyết định ở giới hạn và timezone;
   * không biến fixture thành 30 lượt `sendMessage` không liên quan dưới coverage song song.
   */
  test("câu 31 trong ngày ⇒ 429, model KHÔNG được gọi thêm; ranh giới 17:00 UTC (0h VN) reset đúng lúc, không sớm/muộn một mili giây", async () => {
    const stub = new OkStubModel();
    const { prisma, service } = makeService(stub);
    try {
      // Giờ tuỳ ý, xa mọi ranh giới — chỉ để lấp đủ 30 câu trong MỘT ngày VN.
      const midDay = new Date("2026-01-10T10:00:00.000Z");
      await seedUsageRows(client, userId, "2026-01-10", 30);
      expect(stub.calls).toBe(0);

      // (a) Mutation ">" thay vì ">=": count=30, "30 > 30" là false ⇒ mutant CHO QUA — test
      // dưới đây đỏ nếu bị mutate.
      await expect(service.sendMessage(userId, "câu 31", "web", midDay)).rejects.toMatchObject({
        code: "ASSISTANT_USER_DAILY_LIMIT",
      });
      expect(stub.calls).toBe(0);

      // Ngay TRƯỚC ranh giới (23:59:59.999 giờ VN) — VẪN là ngày VN cũ, vẫn phải bị chặn.
      const justBeforeVnMidnight = new Date("2026-01-10T16:59:59.999Z");
      await expect(
        service.sendMessage(userId, "vẫn ngày cũ", "web", justBeforeVnMidnight),
      ).rejects.toMatchObject({ code: "ASSISTANT_USER_DAILY_LIMIT" });
      expect(stub.calls).toBe(0);

      // (b) Mutation "ngày tính bằng UTC": mốc dưới đây (17:00:00.000 UTC) có NGÀY UTC GIỐNG
      // HỆT mốc trên (vẫn "2026-01-10"), nhưng NGÀY VN đã sang "2026-01-11" (00:00:00.000 VN).
      // Một implementation tính ngày bằng UTC sẽ VẪN thấy "cùng ngày đã đủ 30" và chặn nhầm —
      // test dưới đây đỏ nếu bị mutate.
      const rightAtVnMidnight = new Date("2026-01-10T17:00:00.000Z");
      await service.sendMessage(userId, "câu đầu ngày VN mới", "web", rightAtVnMidnight);
      expect(stub.calls).toBe(1);
    } finally {
      await prisma.$disconnect();
    }
  }, 20_000);

  /**
   * Seed 29 lượt web trước để ca này chỉ đo quota dùng chung giữa hai kênh.
   */
  test("quota is shared between web and Zalo channels", async () => {
    const stub = new OkStubModel();
    const { prisma, service } = makeService(stub);
    try {
      const now = new Date("2026-01-12T10:00:00.000Z");
      await seedUsageRows(client, userId, "2026-01-12", 29);
      await expect(service.sendMessage(userId, "zalo 30", "zalo", now)).resolves.toEqual(
        expect.objectContaining({ reply: "trả lời stub" }),
      );
      await expect(service.sendMessage(userId, "zalo 31", "zalo", now)).rejects.toMatchObject({
        code: "ASSISTANT_USER_DAILY_LIMIT",
      });
      expect(stub.calls).toBe(1);
    } finally {
      await prisma.$disconnect();
    }
  }, 20_000);

  /** Acceptance row 3 — mutation cần chặn: "remove the budget check". */
  test("chi phí hệ thống hôm nay ≥ $10 ⇒ 503, model KHÔNG được gọi (chi phí của NGƯỜI KHÁC cũng tính, đây là trần hệ thống)", async () => {
    const stub = new OkStubModel();
    const { prisma, service } = makeService(stub);
    const otherEmail = `assistant-usage-other-${Date.now()}@test.local`;
    const otherRow = await client.query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id",
      [otherEmail, "Other Spender"],
    );
    const otherUserId = otherRow.rows[0]?.id ?? "0";
    seededUserIds.push(BigInt(otherUserId));

    try {
      const now = new Date("2026-02-01T03:00:00.000Z");
      await client.query(
        `INSERT INTO he_thong.assistant_usage
           (user_id, usage_day, steps, input_tokens, output_tokens, cost_usd_micros, outcome)
         VALUES ($1, $2, 1, 100, 10, 10000000, 'ok')`,
        [otherUserId, "2026-02-01"],
      );

      await expect(service.sendMessage(userId, "câu hỏi", "web", now)).rejects.toMatchObject({
        code: "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED",
      });
      expect(stub.calls).toBe(0);
    } finally {
      await prisma.$disconnect();
    }
  });

  /**
   * Acceptance row 4 — mutation cần chặn: "remove the advisory lock". Real DB, real
   * transactions, KHÔNG mock repository (bài học "một câu ghi không có nghĩa là an toàn").
   *
   * 25 dòng fixture trực tiếp + 10 kết nối Postgres THẬT ĐỘC LẬP (mở kết nối, warm-up, rồi đua
   * nhau qua advisory lock). Fixture không thuộc hành vi đua cần canh; phần đua vẫn đi qua service
   * và transaction thật.
   */
  test("nhiều request song song ở mức 25 đã dùng (còn đúng 5 chỗ) ⇒ đúng 5 thành công, không hơn", async () => {
    // 10 kết nối THẬT ĐỘC LẬP tranh 5 chỗ còn lại (30 - 25) — nhiều hơn số chỗ trống, để một cặp
    // chồng lấp thời điểm thật giữa 10 request đủ khả năng vượt quá 5 thành công nếu khoá advisory
    // bị gỡ (mutation "remove the advisory lock").
    const CONCURRENCY = 10;
    const services = Array.from({ length: CONCURRENCY }, () => makeService(new OkStubModel()));

    try {
      const now = new Date("2026-03-01T03:00:00.000Z");
      await seedUsageRows(client, userId, "2026-03-01", 25);

      // Làm nóng TẤT CẢ kết nối TRƯỚC khi đua — loại bỏ độ trễ thiết lập kết nối (khác nhau giữa
      // các PrismaClient mới) làm giảm khả năng hai request THẬT SỰ chồng lấp thời điểm.
      await Promise.all(services.map(({ prisma }) => prisma.$queryRaw`SELECT 1`));

      const results = await Promise.allSettled(
        services.map(({ service }, i) => service.sendMessage(userId, `câu tranh chỗ ${i}`, "web", now)),
      );

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(fulfilled).toHaveLength(5);
      expect(rejected).toHaveLength(CONCURRENCY - 5);
      for (const r of rejected) {
        expect(r.reason).toMatchObject({ code: "ASSISTANT_USER_DAILY_LIMIT" });
      }

      const countRow = await client.query<{ count: string }>(
        "SELECT count(*) FROM he_thong.assistant_usage WHERE user_id = $1 AND usage_day = $2",
        [userId.toString(), "2026-03-01"],
      );
      expect(countRow.rows[0]?.count).toBe("30");
    } finally {
      await Promise.all(services.map(({ prisma }) => prisma.$disconnect()));
    }
  }, 20_000);

  /**
   * Acceptance row 6 — mutation cần chặn: "skip the usage write on error".
   *
   * Sau lời gọi lỗi thật, seed thêm 29 dòng để ca này chỉ đo việc lời gọi lỗi có được tính vào
   * quota hay không, thay vì tốn thêm 29 lượt model không liên quan.
   */
  test("lỗi upstream vẫn tính vào 30 câu — dòng usage được ghi với outcome upstream_error", async () => {
    const stub = new ThrowingStubModel();
    const { prisma, service } = makeService(stub);
    try {
      const now = new Date("2026-04-01T03:00:00.000Z");
      await expect(service.sendMessage(userId, "câu lỗi", "web", now)).rejects.toMatchObject({
        code: "ASSISTANT_UPSTREAM_ERROR",
      });
      expect(stub.calls).toBe(1);

      const rows = await client.query<{ outcome: string; steps: number; muc_dich: string }>(
        "SELECT outcome, steps, muc_dich FROM he_thong.assistant_usage WHERE user_id = $1 AND usage_day = $2",
        [userId.toString(), "2026-04-01"],
      );
      expect(rows.rows).toHaveLength(1);
      expect(rows.rows[0]?.outcome).toBe("upstream_error");
      expect(rows.rows[0]?.steps).toBe(0);
      // Câu hỏi Bé Thông ghi `hoi_dap`; "AI đọc giúp" dùng chung cổng trần nhưng ghi `doc_bai` (migration 047).
      expect(rows.rows[0]?.muc_dich).toBe("hoi_dap");

      // Câu lỗi VẪN tính vào trần 30: seed 29 dòng còn lại, rồi lời gọi kế tiếp phải bị chặn.
      // Nếu mutation bỏ dòng lỗi, quota mới là 29 và lời gọi này sẽ chạm model thay vì trả 429.
      await seedUsageRows(client, userId, "2026-04-01", 29);
      await expect(service.sendMessage(userId, "câu 31 tổng", "web", now)).rejects.toMatchObject({
        code: "ASSISTANT_USER_DAILY_LIMIT",
      });
    } finally {
      await prisma.$disconnect();
    }
  }, 20_000);

  /**
   * `ANTHROPIC_API_KEY` thiếu ⇒ `502`, `generate()` không bao giờ được gọi, KHÔNG có dòng
   * `assistant_usage` nào được ghi (real DB — một lỗ cấu hình không được phép đốt một trong 30
   * câu/ngày của học viên, `.ai/DC-be-thong-web-muc-3-5.md` §3). Mutation cần chặn: "reserve
   * before the check" (kiểm `isAvailable()` SAU khi đã mở transaction/ghi dòng giữ chỗ).
   */
  test("model không sẵn sàng (ANTHROPIC_API_KEY thiếu) ⇒ 502, generate() không được gọi, KHÔNG có dòng usage nào được ghi", async () => {
    const stub = new UnconfiguredModel();
    const { prisma, service } = makeService(stub);
    try {
      const now = new Date("2026-05-01T03:00:00.000Z");
      await expect(service.sendMessage(userId, "hỏi", "web", now)).rejects.toMatchObject({
        code: "ASSISTANT_UPSTREAM_ERROR",
      });
      expect(stub.generateCalls).toBe(0);

      const rows = await client.query<{ count: string }>(
        "SELECT count(*) FROM he_thong.assistant_usage WHERE user_id = $1",
        [userId.toString()],
      );
      expect(rows.rows[0]?.count).toBe("0");
    } finally {
      await prisma.$disconnect();
    }
  });

  test("attachment bị từ chối trước transaction ⇒ DB thật không có assistant_usage row", async () => {
    const stub = new OkStubModel();
    const { prisma, service } = makeService(stub);
    try {
      await expect(service.sendMessage(userId, "", "web", new Date("2026-05-02T03:00:00.000Z"), undefined, undefined, undefined, {
        fileName: "spoofed.png",
        bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      })).rejects.toMatchObject({ code: "ASSISTANT_ATTACHMENT_UNSUPPORTED" });
      expect(stub.calls).toBe(0);
      const rows = await client.query<{ count: string }>(
        "SELECT count(*) FROM he_thong.assistant_usage WHERE user_id = $1",
        [userId.toString()],
      );
      expect(rows.rows[0]?.count).toBe("0");
    } finally {
      await prisma.$disconnect();
    }
  });
  /**
   * `countUpstreamErrorsSince` (cho `GET /health/assistant`): chỉ đếm `upstream_error`, tính cả dòng
   * đúng mốc `since`, bỏ dòng trước mốc. Mốc đặt ở năm 2099 để dòng của test song song (tạo bằng
   * `now()`) không lọt vào số đếm.
   */
  it("countUpstreamErrorsSince: chỉ đếm upstream_error từ đúng mốc since trở đi", async () => {
    const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    try {
      const rows: Array<[string, string]> = [
        ["2099-06-01T00:00:00.000Z", "upstream_error"],
        ["2099-06-01T00:10:00.000Z", "upstream_error"],
        ["2099-05-31T23:59:59.999Z", "upstream_error"],
        ["2099-06-01T00:20:00.000Z", "ok"],
        ["2099-06-01T00:25:00.000Z", "step_limit"],
      ];
      for (const [createdAt, outcome] of rows) {
        await client.query(
          `INSERT INTO he_thong.assistant_usage
             (user_id, created_at, usage_day, steps, input_tokens, output_tokens, cost_usd_micros, outcome)
           VALUES ($1, $2, '2099-06-01', 1, 10, 5, 70, $3)`,
          [userId.toString(), createdAt, outcome],
        );
      }
      const repo = new AssistantUsageRepository(prisma as never);
      await expect(repo.countUpstreamErrorsSince(new Date("2099-06-01T00:00:00.000Z"))).resolves.toBe(2);
    } finally {
      await prisma.$disconnect();
    }
  });
});
