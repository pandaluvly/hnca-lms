/** ESM-only, xem `assistant.service.spec.ts`. */
jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for jest)"),
}));

import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { PrismaClient } from "@prisma/client";
import { tool, type ToolSet } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { z } from "zod";
import { buildAssistantErrorCopy } from "@hnca/assistant";
import { AnthropicAssistantModel } from "./assistant-model.anthropic";
import { AssistantTurnsRepository } from "./assistant-turns.repository";
import { AssistantUsageRepository } from "./assistant-usage.repository";
import { ASSISTANT_CONTEXT_MAX_CHARS, ASSISTANT_CONTEXT_MAX_TURNS } from "./assistant.constants";
import { AssistantService } from "./assistant.service";

/**
 * Trí nhớ hội thoại của Bé Thông (`.ai/PLAN-assistant-lich-su.md` Task 2) trên Postgres THẬT:
 * `AssistantService` + repository thật + `AnthropicAssistantModel` thật, chỉ `LanguageModel` là
 * `MockLanguageModelV4` (không mạng). Assert đọc `prompt` mà SDK thật gửi cho model.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;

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
  throw new Error("assistant-history.integration.spec.ts requires DATABASE_URL; do not skip this test.");
}
assertNotProductionDatabase(DATABASE_URL);
if (!API_DATABASE_URL) {
  throw new Error("assistant-history.integration.spec.ts requires TEST_HNCA_API_USER_URL for production-equivalent API writes.");
}
assertNotProductionDatabase(API_DATABASE_URL);

/** Mỗi test là nhiều round-trip Postgres thật; dưới tải song song của cả suite trần mặc định 5 giây có thể vượt dù không có gì treo. */
jest.setTimeout(30_000);

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

function usage() {
  return {
    inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 5, text: 5, reasoning: undefined },
  };
}

function stopResult(text: string) {
  return {
    content: [{ type: "text" as const, text }],
    finishReason: { unified: "stop" as const, raw: undefined },
    usage: usage(),
    warnings: [],
  };
}

function toolCallResult(toolCallId: string) {
  return {
    content: [{ type: "tool-call" as const, toolCallId, toolName: "xem_thu", input: "{}" }],
    finishReason: { unified: "tool-calls" as const, raw: undefined },
    usage: usage(),
    warnings: [],
  };
}

const TOOL_MARKER = "KET-QUA-TOOL-KHONG-DUOC-LUU";

function markerTool(): ToolSet {
  return {
    xem_thu: tool({
      description: "Test-only tool returning a marker.",
      inputSchema: z.object({}).strict(),
      execute: async () => ({ marker: TOOL_MARKER }),
    }),
  };
}

/** Văn bản của các tin `user`/`assistant` (bỏ `system`) trong lần gọi model thứ `index`. */
function conversationOf(languageModel: MockLanguageModelV4, index: number): Array<[string, string]> {
  const call = languageModel.doGenerateCalls[index];
  if (!call) throw new Error(`model call #${index} was never made`);
  return call.prompt
    .filter((message) => message.role === "user" || message.role === "assistant")
    .map((message) => {
      const text = (message.content as Array<{ type: string; text?: string }>)
        .filter((part) => part.type === "text")
        .map((part) => part.text ?? "")
        .join("");
      return [message.role, text] as [string, string];
    });
}

interface Harness {
  prisma: PrismaClient;
  service: AssistantService;
  languageModel: MockLanguageModelV4;
}

function makeHarness(
  doGenerate: ConstructorParameters<typeof MockLanguageModelV4>[0] extends infer O
    ? O extends { doGenerate?: infer G }
      ? G
      : never
    : never,
  toolFactory: () => ToolSet = () => ({}),
): Harness {
  const prisma = new PrismaClient({ datasources: { db: { url: API_DATABASE_URL } } });
  const languageModel = new MockLanguageModelV4({ doGenerate });
  const service = new AssistantService(
    prisma as never,
    new AssistantUsageRepository(prisma as never),
    new AssistantTurnsRepository(prisma as never),
    new AnthropicAssistantModel(languageModel, 30_000),
    toolFactory,
    toolFactory,
  );
  return { prisma, service, languageModel };
}

interface LockHoldingTurnsRepository {
  turns: AssistantTurnsRepository;
  lockHeld: Promise<void>;
  releaseLock(): void;
}

/** Giữ transaction sau advisory lock để kiểm luồng khác vẫn lấy khoá và ghi được. */
function lockHoldingTurnsRepository(prisma: PrismaClient): LockHoldingTurnsRepository {
  let markLockHeld!: () => void;
  let releaseLock!: () => void;
  const lockHeld = new Promise<void>((resolve) => {
    markLockHeld = resolve;
  });
  const lockReleased = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  let lockWasHeld = false;
  const delayedPrisma = {
    $transaction: <T>(fn: (tx: unknown) => Promise<T>) =>
      prisma.$transaction(async (tx) => {
        const delayedTx = new Proxy(tx, {
          get(target, property, receiver) {
            const value = Reflect.get(target, property, receiver);
            if (property !== "$executeRaw" || typeof value !== "function") return typeof value === "function" ? value.bind(target) : value;
            return async (...args: unknown[]) => {
              const result = await value.apply(target, args);
              if (!lockWasHeld) {
                lockWasHeld = true;
                markLockHeld();
                await lockReleased;
              }
              return result;
            };
          },
        });
        return fn(delayedTx);
      }),
  };
  return { turns: new AssistantTurnsRepository(delayedPrisma as never), lockHeld, releaseLock };
}

/** Trả lời `"<n>: ..."` để mỗi câu trả lời phân biệt được trong `prompt` của lượt sau. */
function echoingModel(): Harness["languageModel"]["doGenerate"] {
  let n = 0;
  return (async () => {
    n += 1;
    return stopResult(`tra-loi-${n}`);
  }) as never;
}

describe("Bé Thông nhớ hội thoại trên Postgres THẬT", () => {
  let client: Client;
  const userIds: bigint[] = [];
  const staffChatIds: string[] = [];
  const cohorts: Array<{ courseId: string; versionId: string; cohortId: bigint }> = [];
  const harnesses: Harness[] = [];

  async function createUser(): Promise<bigint> {
    const row = await client.query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Assistant History Test') RETURNING id",
      [`assistant-history-${randomUUID()}@test.local`],
    );
    const id = BigInt(row.rows[0]?.id ?? "0");
    userIds.push(id);
    return id;
  }

  async function createCohort(): Promise<bigint> {
    const prefix = `assistant-history-${randomUUID()}`;
    const course = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Assistant History') RETURNING id",
      [`${prefix}-course`],
    );
    const courseId = course.rows[0]?.id ?? "0";
    const version = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, 'v1', 'Assistant History') RETURNING id",
      [courseId],
    );
    const versionId = version.rows[0]?.id ?? "0";
    const cohort = await client.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date)
       VALUES ($1, $2, $3, 'Assistant History', CURRENT_DATE) RETURNING id`,
      [courseId, versionId, `${prefix}-cohort`],
    );
    const cohortId = BigInt(cohort.rows[0]?.id ?? "0");
    cohorts.push({ courseId, versionId, cohortId });
    return cohortId;
  }

  function harness(...args: Parameters<typeof makeHarness>): Harness {
    const h = makeHarness(...args);
    harnesses.push(h);
    return h;
  }

  /** Chèn thẳng một lượt (bỏ qua service) để dựng trạng thái mà DDL cho phép. */
  async function seedTurn(row: {
    userId?: bigint | null;
    nguoiHoiId?: bigint | null;
    cohortId?: bigint | null;
    phamVi: "rieng" | "nhom";
    phienId: string;
    vai: "hoc_vien" | "be_thong";
    noiDung: string;
    createdAt: Date;
    kenh?: "web" | "zalo" | "zalo_group";
  }): Promise<void> {
    await client.query(
      `INSERT INTO he_thong.assistant_turns (user_id, nguoi_hoi_id, pham_vi, cohort_id, phien_id, vai, kenh, noi_dung, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        row.userId?.toString() ?? null,
        row.nguoiHoiId?.toString() ?? null,
        row.phamVi,
        row.cohortId?.toString() ?? null,
        row.phienId,
        row.vai,
        row.kenh ?? (row.phamVi === "nhom" ? "zalo_group" : "web"),
        row.noiDung,
        row.createdAt,
      ],
    );
  }

  async function seedPair(
    where: { userId?: bigint; cohortId?: bigint; phamVi: "rieng" | "nhom" },
    phienId: string,
    at: Date,
    hoi: string,
    dap: string,
  ): Promise<void> {
    const asker = where.userId ?? null;
    const nguoiHoiId = where.phamVi === "rieng" ? null : asker;
    await seedTurn({ ...where, userId: asker, nguoiHoiId, phienId, vai: "hoc_vien", noiDung: hoi, createdAt: at });
    await seedTurn({
      ...where,
      userId: where.phamVi === "rieng" ? asker : null,
      nguoiHoiId,
      phienId,
      vai: "be_thong",
      noiDung: dap,
      createdAt: at,
    });
  }

  async function turnsOf(userId: bigint): Promise<Array<{ vai: string; noi_dung: string; kenh: string; phien_id: string }>> {
    const { rows } = await client.query(
      `SELECT vai, noi_dung, kenh, phien_id FROM he_thong.assistant_turns
        WHERE pham_vi = 'rieng' AND user_id = $1 ORDER BY id`,
      [userId.toString()],
    );
    return rows;
  }

  beforeEach(async () => {
    client = new Client({ connectionString: DATABASE_URL });
    await client.connect();
  });

  afterEach(async () => {
    for (const h of harnesses.splice(0)) await h.prisma.$disconnect();
    const ids = userIds.splice(0).map((id) => id.toString());
    const cohortIds = cohorts.map((c) => c.cohortId.toString());
    await client.query("DELETE FROM he_thong.assistant_turns WHERE user_id = ANY($1) OR cohort_id = ANY($2) OR zalo_chat_id = ANY($3)", [ids, cohortIds, staffChatIds.splice(0)]);
    await client.query("DELETE FROM he_thong.assistant_usage WHERE user_id = ANY($1)", [ids]);
    for (const c of cohorts.splice(0)) {
      await client.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [c.cohortId.toString()]);
      await client.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [c.versionId]);
      await client.query("DELETE FROM lop_hoc.courses WHERE id = $1", [c.courseId]);
    }
    await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1)", [ids]);
    await client.end();
  });

  it("câu hỏi thứ hai nhận cả câu hỏi thứ nhất lẫn câu trả lời thứ nhất, theo thứ tự cũ → mới", async () => {
    const userId = await createUser();
    const { service, languageModel } = harness(echoingModel());

    await service.sendMessage(userId, "Chia nhỏ là sao", "web");
    await service.sendMessage(userId, "là sao e", "web");

    expect(conversationOf(languageModel, 0)).toEqual([["user", "Chia nhỏ là sao"]]);
    expect(conversationOf(languageModel, 1)).toEqual([
      ["user", "Chia nhỏ là sao"],
      ["assistant", "tra-loi-1"],
      ["user", "là sao e"],
    ]);
  });

  it("web rồi Zalo riêng của cùng một học viên dùng chung một luồng và một phiên", async () => {
    const userId = await createUser();
    const { service, languageModel } = harness(echoingModel());

    await service.sendMessage(userId, "hỏi trên web", "web");
    await service.sendMessage(userId, "hỏi tiếp trên zalo", "zalo");

    expect(conversationOf(languageModel, 1)).toEqual([
      ["user", "hỏi trên web"],
      ["assistant", "tra-loi-1"],
      ["user", "hỏi tiếp trên zalo"],
    ]);
    const turns = await turnsOf(userId);
    expect(turns.map((t) => t.kenh)).toEqual(["web", "web", "zalo", "zalo"]);
    expect(new Set(turns.map((t) => t.phien_id)).size).toBe(1);
  });

  it("lượt cách đây 24 giờ + 1 phút không vào messages nhưng vẫn còn trong bảng; 23 giờ 59 phút thì vào", async () => {
    const now = new Date();
    const stale = await createUser();
    const fresh = await createUser();
    await seedPair({ userId: stale, phamVi: "rieng" }, randomUUID(), new Date(now.getTime() - 24 * HOUR_MS - MINUTE_MS), "hỏi cũ", "đáp cũ");
    await seedPair({ userId: fresh, phamVi: "rieng" }, randomUUID(), new Date(now.getTime() - 24 * HOUR_MS + MINUTE_MS), "hỏi gần", "đáp gần");
    const { service, languageModel } = harness(echoingModel());

    await service.sendMessage(stale, "câu mới", "web", now);
    await service.sendMessage(fresh, "câu mới", "web", now);

    expect(conversationOf(languageModel, 0)).toEqual([["user", "câu mới"]]);
    expect(conversationOf(languageModel, 1)).toEqual([
      ["user", "hỏi gần"],
      ["assistant", "đáp gần"],
      ["user", "câu mới"],
    ]);
    const staleTurns = await turnsOf(stale);
    expect(staleTurns.map((t) => t.noi_dung)).toEqual(["hỏi cũ", "đáp cũ", "câu mới", "tra-loi-1"]);
    expect(new Set(staleTurns.map((t) => t.phien_id)).size).toBe(2);
  });

  it("lượt của phiên khác trong cửa sổ 24 giờ không vào messages", async () => {
    const userId = await createUser();
    const now = new Date();
    await seedPair({ userId, phamVi: "rieng" }, randomUUID(), new Date(now.getTime() - 5 * HOUR_MS), "hỏi phiên cũ", "đáp phiên cũ");
    await seedPair({ userId, phamVi: "rieng" }, randomUUID(), new Date(now.getTime() - 1 * HOUR_MS), "hỏi phiên nay", "đáp phiên nay");
    const { service, languageModel } = harness(echoingModel());

    await service.sendMessage(userId, "câu mới", "web", now);

    expect(conversationOf(languageModel, 0)).toEqual([
      ["user", "hỏi phiên nay"],
      ["assistant", "đáp phiên nay"],
      ["user", "câu mới"],
    ]);
  });

  it("phiên kéo dài quá 24 giờ: chỉ các lượt trong 24 giờ gần nhất vào messages", async () => {
    const userId = await createUser();
    const now = new Date();
    const phienId = randomUUID();
    await seedPair({ userId, phamVi: "rieng" }, phienId, new Date(now.getTime() - 30 * HOUR_MS), "hỏi 30 giờ trước", "đáp 30 giờ trước");
    await seedPair({ userId, phamVi: "rieng" }, phienId, new Date(now.getTime() - 20 * HOUR_MS), "hỏi 20 giờ trước", "đáp 20 giờ trước");
    await seedPair({ userId, phamVi: "rieng" }, phienId, new Date(now.getTime() - 1 * HOUR_MS), "hỏi 1 giờ trước", "đáp 1 giờ trước");
    const { service, languageModel } = harness(echoingModel());

    await service.sendMessage(userId, "câu mới", "web", now);

    expect(conversationOf(languageModel, 0).map(([, text]) => text)).toEqual([
      "hỏi 20 giờ trước",
      "đáp 20 giờ trước",
      "hỏi 1 giờ trước",
      "đáp 1 giờ trước",
      "câu mới",
    ]);
    const turns = await turnsOf(userId);
    expect(new Set(turns.map((t) => t.phien_id)).size).toBe(1);
  });

  it("phiên dùng lại khi lượt cuối còn trong 24 giờ và mở phiên mới khi đã quá", async () => {
    const userId = await createUser();
    const start = new Date();
    const { service } = harness(echoingModel());

    await service.sendMessage(userId, "một", "web", start);
    await service.sendMessage(userId, "hai", "web", new Date(start.getTime() + 23 * HOUR_MS));
    await service.sendMessage(userId, "ba", "web", new Date(start.getTime() + 23 * HOUR_MS + 25 * HOUR_MS));

    const turns = await turnsOf(userId);
    const phien = turns.map((t) => t.phien_id);
    expect(phien[0]).toBe(phien[1]);
    expect(phien[2]).toBe(phien[0]);
    expect(phien[4]).not.toBe(phien[0]);
    expect(new Set(phien).size).toBe(2);
  });

  it("vượt trần lượt ⇒ chỉ các cặp mới nhất, cắt từ cặp cũ nhất", async () => {
    const userId = await createUser();
    const now = new Date();
    const phienId = randomUUID();
    const pairs = ASSISTANT_CONTEXT_MAX_TURNS / 2 + 5;
    for (let i = 0; i < pairs; i += 1) {
      await seedPair({ userId, phamVi: "rieng" }, phienId, new Date(now.getTime() - (pairs - i) * MINUTE_MS), `hỏi ${i}`, `đáp ${i}`);
    }
    const { service, languageModel } = harness(echoingModel());

    await service.sendMessage(userId, "câu mới", "web", now);

    const conversation = conversationOf(languageModel, 0);
    expect(conversation).toHaveLength(ASSISTANT_CONTEXT_MAX_TURNS + 1);
    expect(conversation[0]).toEqual(["user", "hỏi 5"]);
    expect(conversation.at(-2)).toEqual(["assistant", `đáp ${pairs - 1}`]);
  });

  it("vượt trần ký tự ⇒ cắt từ cặp cũ nhất và không cắt giữa một cặp", async () => {
    const userId = await createUser();
    const now = new Date();
    const phienId = randomUUID();
    const chars = 1900;
    for (let i = 0; i < 5; i += 1) {
      await seedPair(
        { userId, phamVi: "rieng" },
        phienId,
        new Date(now.getTime() - (5 - i) * MINUTE_MS),
        `H${i}`.padEnd(chars, "h"),
        `D${i}`.padEnd(chars, "d"),
      );
    }
    expect(2 * 2 * chars).toBeLessThanOrEqual(ASSISTANT_CONTEXT_MAX_CHARS);
    expect(3 * 2 * chars).toBeGreaterThan(ASSISTANT_CONTEXT_MAX_CHARS);
    const { service, languageModel } = harness(echoingModel());

    await service.sendMessage(userId, "câu mới", "web", now);

    const conversation = conversationOf(languageModel, 0);
    expect(conversation.map(([role, text]) => `${role}:${text.slice(0, 2)}`)).toEqual([
      "user:H3",
      "assistant:D3",
      "user:H4",
      "assistant:D4",
      "user:câ",
    ]);
  });

  it("luồng riêng và luồng nhóm không bao giờ đọc lượt của nhau; hai học viên cùng nhóm không thấy lịch sử của nhau", async () => {
    const asker = await createUser();
    const other = await createUser();
    const cohortId = await createCohort();
    const otherCohortId = await createCohort();
    const now = new Date();
    await seedPair({ userId: asker, phamVi: "rieng" }, randomUUID(), new Date(now.getTime() - 10 * MINUTE_MS), "chuyện riêng", "đáp riêng");
    await seedPair({ userId: asker, cohortId, phamVi: "nhom" }, randomUUID(), new Date(now.getTime() - 9 * MINUTE_MS), "hỏi nhóm", "đáp nhóm");
    await seedPair({ userId: other, cohortId: otherCohortId, phamVi: "nhom" }, randomUUID(), new Date(now.getTime() - 8 * MINUTE_MS), "nhóm khác", "đáp nhóm khác");
    const { service, languageModel } = harness(echoingModel());

    await service.sendMessage(asker, "hỏi riêng mới", "zalo", now);
    await service.sendMessage(other, "hỏi nhóm mới", "zalo_group", now, cohortId);

    expect(conversationOf(languageModel, 0)).toEqual([
      ["user", "chuyện riêng"],
      ["assistant", "đáp riêng"],
      ["user", "hỏi riêng mới"],
    ]);
    expect(conversationOf(languageModel, 1)).toEqual([
      ["user", "hỏi nhóm mới"],
    ]);
    const { rows } = await client.query(
      "SELECT user_id, nguoi_hoi_id, vai FROM he_thong.assistant_turns WHERE pham_vi = 'nhom' AND cohort_id = $1 ORDER BY id DESC LIMIT 2",
      [cohortId.toString()],
    );
    expect(rows).toEqual([
      { user_id: null, nguoi_hoi_id: other.toString(), vai: "be_thong" },
      { user_id: other.toString(), nguoi_hoi_id: other.toString(), vai: "hoc_vien" },
    ]);
  });

  it("lỗi upstream, step_limit và kênh telegram không ghi lượt nào", async () => {
    const userId = await createUser();
    const failing = harness((async () => {
      throw new Error("boom upstream");
    }) as never);
    await expect(failing.service.sendMessage(userId, "câu lỗi", "web")).rejects.toMatchObject({
      code: "ASSISTANT_UPSTREAM_ERROR",
    });

    const looping = harness((async () => toolCallResult(randomUUID())) as never, markerTool);
    const stepLimited = await looping.service.sendMessage(userId, "câu lặp", "web");
    expect(stepLimited.reply).toBe(buildAssistantErrorCopy("ASSISTANT_STEP_LIMIT", "anh/chị Test"));

    const telegram = harness(echoingModel());
    await telegram.service.sendMessage(userId, "câu telegram", "telegram");

    expect(await turnsOf(userId)).toEqual([]);
  });

  it("kết quả tool không có trong bảng: chỉ câu hỏi và câu trả lời cuối", async () => {
    const userId = await createUser();
    let calls = 0;
    const { service } = harness((async () => {
      calls += 1;
      return calls === 1 ? toolCallResult("call-1") : stopResult("trả lời cuối");
    }) as never, markerTool);

    await service.sendMessage(userId, "xem giúp em", "web");

    const turns = await turnsOf(userId);
    expect(turns.map((t) => [t.vai, t.noi_dung])).toEqual([
      ["hoc_vien", "xem giúp em"],
      ["be_thong", "trả lời cuối"],
    ]);
    const { rows } = await client.query(
      "SELECT count(*)::int AS n FROM he_thong.assistant_turns WHERE noi_dung LIKE $1",
      [`%${TOOL_MARKER}%`],
    );
    expect(rows[0].n).toBe(0);
  });

  it("nhiều lượt ghi đồng thời trên một luồng mới chỉ mở đúng một phiên", async () => {
    const userId = await createUser();
    const { prisma } = harness(echoingModel());
    const turns = new AssistantTurnsRepository(prisma as never);
    const now = new Date();

    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        turns.appendPair({ phamVi: "rieng", userId }, { askerUserId: userId, kenh: "web", question: `hỏi ${i}`, reply: `đáp ${i}`, now }),
      ),
    );

    const stored = await turnsOf(userId);
    expect(stored).toHaveLength(16);
    expect(new Set(stored.map((t) => t.phien_id)).size).toBe(1);
  });

  it("hai người hỏi cùng nhóm giữ hai advisory lock riêng và người B vẫn ghi khi khoá của A đang mở", async () => {
    const [first, second] = await Promise.all([createUser(), createUser()]);
    const cohortId = await createCohort();
    const { prisma } = harness(echoingModel());
    const firstTurns = lockHoldingTurnsRepository(prisma);
    const secondTurns = lockHoldingTurnsRepository(prisma);
    const now = new Date();
    const firstAppend = firstTurns.turns.appendPair(
      { phamVi: "nhom", cohortId, nguoiHoiId: first },
      { askerUserId: first, kenh: "zalo_group", question: "A hỏi", reply: "A đáp", now },
    );
    let secondAppend: Promise<void> | undefined;

    try {
      await firstTurns.lockHeld;
      secondAppend = secondTurns.turns.appendPair(
        { phamVi: "nhom", cohortId, nguoiHoiId: second },
        { askerUserId: second, kenh: "zalo_group", question: "B hỏi", reply: "B đáp", now },
      );
      await secondTurns.lockHeld;

      const locks = await client.query<{ lock_key: string; granted: boolean }>(
        `SELECT objid::bigint::text AS lock_key, granted
         FROM pg_locks
         WHERE locktype = 'advisory'
           AND classid::bigint = hashtext('assistant_turns')::bit(32)::bigint
           AND objid::bigint IN (hashtext($1)::bit(32)::bigint, hashtext($2)::bit(32)::bigint)
         ORDER BY lock_key`,
        [`nhom:${cohortId}:${first}`, `nhom:${cohortId}:${second}`],
      );
      expect(locks.rows).toHaveLength(2);
      expect(locks.rows.every((lock) => lock.granted)).toBe(true);
      expect(new Set(locks.rows.map((lock) => lock.lock_key)).size).toBe(2);

      secondTurns.releaseLock();
      await secondAppend;
      const secondRows = await client.query<{ turn_count: number }>(
        "SELECT count(*)::int AS turn_count FROM he_thong.assistant_turns WHERE cohort_id = $1 AND nguoi_hoi_id = $2",
        [cohortId.toString(), second.toString()],
      );
      expect(secondRows.rows).toEqual([{ turn_count: 2 }]);
    } finally {
      secondTurns.releaseLock();
      firstTurns.releaseLock();
      await Promise.allSettled([firstAppend, ...(secondAppend ? [secondAppend] : [])]);
    }
  });

  it("nhóm nội bộ dùng luồng riêng theo zalo_chat_id và người hỏi, không trộn với lịch sử riêng", async () => {
    const [firstStaff, secondStaff] = await Promise.all([createUser(), createUser()]);
    const chatId = `assistant-internal-${randomUUID()}`;
    staffChatIds.push(chatId);
    const { service, languageModel } = harness(echoingModel());

    await service.sendMessage(firstStaff, "câu nội bộ đầu", "zalo_staff_group", new Date(), undefined, chatId);
    await service.sendMessage(secondStaff, "câu nội bộ tiếp", "zalo_staff_group", new Date(), undefined, chatId);

    expect(conversationOf(languageModel, 1)).toEqual([
      ["user", "câu nội bộ tiếp"],
    ]);
    const { rows } = await client.query(
      "SELECT user_id, nguoi_hoi_id, vai, kenh FROM he_thong.assistant_turns WHERE pham_vi = 'noi_bo' AND zalo_chat_id = $1 ORDER BY id",
      [chatId],
    );
    expect(rows).toEqual([
      { user_id: firstStaff.toString(), nguoi_hoi_id: firstStaff.toString(), vai: "hoc_vien", kenh: "zalo_staff_group" },
      { user_id: null, nguoi_hoi_id: firstStaff.toString(), vai: "be_thong", kenh: "zalo_staff_group" },
      { user_id: secondStaff.toString(), nguoi_hoi_id: secondStaff.toString(), vai: "hoc_vien", kenh: "zalo_staff_group" },
      { user_id: null, nguoi_hoi_id: secondStaff.toString(), vai: "be_thong", kenh: "zalo_staff_group" },
    ]);
  });

  it("nhiều câu hỏi đồng thời trên một luồng mới vẫn ghi đủ và chung một phiên", async () => {
    const userId = await createUser();
    const { service } = harness(echoingModel());

    await Promise.all(Array.from({ length: 4 }, (_, i) => service.sendMessage(userId, `câu ${i}`, "web")));

    const turns = await turnsOf(userId);
    expect(turns).toHaveLength(8);
    expect(new Set(turns.map((t) => t.phien_id)).size).toBe(1);
  });

  it("câu trả lời dài hơn cận cột được cắt khi ghi, người hỏi vẫn nhận đủ câu trả lời", async () => {
    const userId = await createUser();
    const long = "x".repeat(9000);
    const { service } = harness((async () => stopResult(long)) as never);

    const result = await service.sendMessage(userId, "hỏi", "web");

    expect(result.reply).toHaveLength(9000);
    const turns = await turnsOf(userId);
    expect(turns.map((t) => t.noi_dung.length)).toEqual([3, 8000]);
  });
});
