/** ESM-only, xem `assistant.service.spec.ts`. */
jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
}));

import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { PrismaClient } from "@prisma/client";
import { MockLanguageModelV4 } from "ai/test";
import { AnthropicAssistantModel } from "./assistant-model.anthropic";
import { AssistantSessionsService } from "./assistant-sessions.service";
import { AssistantTurnsRepository } from "./assistant-turns.repository";
import { AssistantUsageRepository } from "./assistant-usage.repository";
import type { R2Client } from "../storage/r2.client";
import { ASSISTANT_SESSION_LIST_LIMIT, ASSISTANT_SESSION_PREVIEW_CHARS } from "./assistant.constants";
import { AssistantService } from "./assistant.service";

/**
 * Xem lại và xoá phiên hội thoại (`.ai/PLAN-assistant-lich-su.md` Task 3) trên Postgres THẬT:
 * `AssistantSessionsService` + repository thật; phần "không còn vào ngữ cảnh" đi qua
 * `AssistantService` thật với `MockLanguageModelV4`.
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
  throw new Error("assistant-sessions.integration.spec.ts requires DATABASE_URL; do not skip this test.");
}
assertNotProductionDatabase(DATABASE_URL);
if (!API_DATABASE_URL) {
  throw new Error("assistant-sessions.integration.spec.ts requires TEST_HNCA_API_USER_URL; do not skip least-privilege proof.");
}
assertNotProductionDatabase(API_DATABASE_URL);

/** Mỗi test là nhiều round-trip Postgres thật; dưới tải song song của cả suite trần mặc định 5 giây có thể vượt dù không có gì treo. */
jest.setTimeout(30_000);

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

describe("Xem lại và xoá phiên hội thoại trên Postgres THẬT", () => {
  let client: Client;
  let prisma: PrismaClient;
  let sessions: AssistantSessionsService;
  const deletedObjectKeys: string[] = [];
  const userIds: bigint[] = [];
  const cohorts: Array<{ courseId: string; versionId: string; cohortId: bigint }> = [];

  async function createUser(): Promise<bigint> {
    const row = await client.query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Assistant Sessions Test') RETURNING id",
      [`assistant-sessions-${randomUUID()}@test.local`],
    );
    const id = BigInt(row.rows[0]?.id ?? "0");
    userIds.push(id);
    return id;
  }

  async function createCohort(): Promise<bigint> {
    const prefix = `assistant-sessions-${randomUUID()}`;
    const course = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Assistant Sessions') RETURNING id",
      [`${prefix}-course`],
    );
    const courseId = course.rows[0]?.id ?? "0";
    const version = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, 'v1', 'Assistant Sessions') RETURNING id",
      [courseId],
    );
    const versionId = version.rows[0]?.id ?? "0";
    const cohort = await client.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date)
       VALUES ($1, $2, $3, 'Assistant Sessions', CURRENT_DATE) RETURNING id`,
      [courseId, versionId, `${prefix}-cohort`],
    );
    const cohortId = BigInt(cohort.rows[0]?.id ?? "0");
    cohorts.push({ courseId, versionId, cohortId });
    return cohortId;
  }

  async function seedPair(
    where: { userId: bigint; cohortId?: bigint },
    phienId: string,
    at: Date,
    hoi: string,
    dap: string,
    kenh: "web" | "zalo" | "zalo_group" = where.cohortId ? "zalo_group" : "web",
  ): Promise<void> {
    const phamVi = where.cohortId ? "nhom" : "rieng";
    for (const [vai, noiDung] of [
      ["hoc_vien", hoi],
      ["be_thong", dap],
    ] as const) {
      await client.query(
        `INSERT INTO he_thong.assistant_turns (user_id, nguoi_hoi_id, pham_vi, cohort_id, phien_id, vai, kenh, noi_dung, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          phamVi === "nhom" && vai === "be_thong" ? null : where.userId.toString(),
          phamVi === "nhom" ? where.userId.toString() : null,
          phamVi,
          where.cohortId?.toString() ?? null,
          phienId,
          vai,
          kenh,
          noiDung,
          at,
        ],
      );
    }
  }

  async function countTurns(phienId: string): Promise<number> {
    const { rows } = await client.query("SELECT count(*)::int AS n FROM he_thong.assistant_turns WHERE phien_id = $1", [phienId]);
    return rows[0].n;
  }

  async function outboxKeys(): Promise<string[]> {
    const { rows } = await client.query<{ tep_key: string }>(
      "SELECT tep_key FROM he_thong.tep_tro_ly_cho_xoa ORDER BY tep_key",
    );
    return rows.map((row) => row.tep_key);
  }

  beforeEach(async () => {
    client = new Client({ connectionString: DATABASE_URL });
    await client.connect();
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    sessions = new AssistantSessionsService(new AssistantTurnsRepository(prisma as never), {
      deleteAssistantAttachmentObjects: jest.fn(async (keys: readonly string[]) => {
        deletedObjectKeys.push(...keys);
        return [...keys];
      }),
    } as unknown as R2Client);
  });

  afterEach(async () => {
    deletedObjectKeys.splice(0);
    await prisma.$disconnect();
    const ids = userIds.splice(0).map((id) => id.toString());
    const cohortIds = cohorts.map((c) => c.cohortId.toString());
    await client.query("DELETE FROM he_thong.assistant_turns WHERE user_id = ANY($1) OR cohort_id = ANY($2)", [ids, cohortIds]);
    await client.query("DELETE FROM he_thong.tep_tro_ly_cho_xoa WHERE tep_key LIKE ANY($1::text[])", [ids.map((id) => `tro-ly/${id}/%`)]);
    await client.query("DELETE FROM he_thong.assistant_usage WHERE user_id = ANY($1)", [ids]);
    for (const c of cohorts.splice(0)) {
      await client.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [c.cohortId.toString()]);
      await client.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [c.versionId]);
      await client.query("DELETE FROM lop_hoc.courses WHERE id = $1", [c.courseId]);
    }
    await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1)", [ids]);
    await client.end();
  });

  it("học viên A không đọc và không xoá được phiên của học viên B: 404 như không tồn tại, lượt của B còn nguyên", async () => {
    const a = await createUser();
    const b = await createUser();
    const phienB = randomUUID();
    await seedPair({ userId: b }, phienB, new Date(), "hỏi của B", "đáp cho B");

    await expect(sessions.getSession(a, phienB)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sessions.removeSession(a, phienB)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sessions.getSession(b, randomUUID())).rejects.toMatchObject({ code: "NOT_FOUND" });

    expect(await countTurns(phienB)).toBe(2);
    expect((await sessions.getSession(b, phienB)).turns.map((t) => t.content)).toEqual(["hỏi của B", "đáp cho B"]);
    expect(await sessions.listSessions(a)).toEqual([]);
  });

  it("phiên của nhóm Zalo không xem và không xoá được qua màn hình riêng, kể cả của chính người hỏi", async () => {
    const userId = await createUser();
    const cohortId = await createCohort();
    const phienNhom = randomUUID();
    await seedPair({ userId, cohortId }, phienNhom, new Date(), "hỏi nhóm", "đáp nhóm");

    expect(await sessions.listSessions(userId)).toEqual([]);
    await expect(sessions.getSession(userId, phienNhom)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sessions.removeSession(userId, phienNhom)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await countTurns(phienNhom)).toBe(2);
  });

  it("danh sách: mới nhất trước, đánh dấu phiên hiện tại, câu hỏi đầu rút gọn, mọi kênh trong một phiên", async () => {
    const userId = await createUser();
    const now = new Date();
    const cu = randomUUID();
    const moi = randomUUID();
    const dai = "x".repeat(ASSISTANT_SESSION_PREVIEW_CHARS + 50);
    await seedPair({ userId }, cu, new Date(now.getTime() - 50 * HOUR_MS), "hỏi phiên cũ", "đáp cũ");
    await seedPair({ userId }, moi, new Date(now.getTime() - 3 * HOUR_MS), dai, "đáp đầu", "web");
    await seedPair({ userId }, moi, new Date(now.getTime() - 1 * HOUR_MS), "hỏi tiếp trên zalo", "đáp tiếp", "zalo");

    const list = await sessions.listSessions(userId, now);

    expect(list.map((s) => s.id)).toEqual([moi, cu]);
    expect(list[0]).toEqual({
      id: moi,
      started_at: new Date(now.getTime() - 3 * HOUR_MS).toISOString(),
      last_at: new Date(now.getTime() - 1 * HOUR_MS).toISOString(),
      is_current: true,
      first_question: `${"x".repeat(ASSISTANT_SESSION_PREVIEW_CHARS - 1)}…`,
    });
    expect(list[1]).toMatchObject({ is_current: false, first_question: "hỏi phiên cũ" });
  });

  it("ranh giới phiên hiện tại: lượt cuối 23 giờ 59 phút trước là hiện tại, 24 giờ 1 phút trước thì không", async () => {
    const userId = await createUser();
    const now = new Date();
    const gan = randomUUID();
    const xa = randomUUID();
    await seedPair({ userId }, gan, new Date(now.getTime() - 24 * HOUR_MS + MINUTE_MS), "gần", "đáp gần");
    await seedPair({ userId }, xa, new Date(now.getTime() - 24 * HOUR_MS - MINUTE_MS), "xa", "đáp xa");

    const byId = new Map((await sessions.listSessions(userId, now)).map((s) => [s.id, s.is_current]));
    expect(byId.get(gan)).toBe(true);
    expect(byId.get(xa)).toBe(false);
    expect((await sessions.getSession(userId, gan, now)).is_current).toBe(true);
    expect((await sessions.getSession(userId, xa, now)).is_current).toBe(false);
  });

  it("danh sách cắt ở trần số phiên, giữ các phiên mới nhất", async () => {
    const userId = await createUser();
    const now = new Date();
    const total = ASSISTANT_SESSION_LIST_LIMIT + 3;
    const ids: string[] = [];
    const rows: Array<{ phien: string; at: Date; vai: string; text: string }> = [];
    for (let i = 0; i < total; i += 1) {
      const id = randomUUID();
      ids.push(id);
      const at = new Date(now.getTime() - (total - i) * MINUTE_MS);
      rows.push({ phien: id, at, vai: "hoc_vien", text: `hỏi ${i}` }, { phien: id, at, vai: "be_thong", text: `đáp ${i}` });
    }
    await client.query(
      `INSERT INTO he_thong.assistant_turns (user_id, pham_vi, phien_id, vai, kenh, noi_dung, created_at)
       SELECT $1, 'rieng', t.phien, t.vai, 'web', t.text, t.at
         FROM unnest($2::uuid[], $3::timestamptz[], $4::text[], $5::text[]) AS t(phien, at, vai, text)`,
      [userId.toString(), rows.map((r) => r.phien), rows.map((r) => r.at), rows.map((r) => r.vai), rows.map((r) => r.text)],
    );

    const list = await sessions.listSessions(userId, now);

    expect(list).toHaveLength(ASSISTANT_SESSION_LIST_LIMIT);
    expect(list[0]?.id).toBe(ids[total - 1]);
    expect(list.at(-1)?.id).toBe(ids[3]);
  });

  it("chi tiết phiên: các lượt theo thứ tự cũ → mới với vai, kênh và thời điểm", async () => {
    const userId = await createUser();
    const phien = randomUUID();
    const t1 = new Date("2026-09-24T01:00:00.000Z");
    const t2 = new Date("2026-09-24T02:00:00.000Z");
    await seedPair({ userId }, phien, t1, "hỏi web", "đáp web", "web");
    await seedPair({ userId }, phien, t2, "hỏi zalo", "đáp zalo", "zalo");

    const detail = await sessions.getSession(userId, phien, new Date("2026-09-24T03:00:00.000Z"));

    expect(detail).toEqual({
      id: phien,
      started_at: t1.toISOString(),
      last_at: t2.toISOString(),
      is_current: true,
      turns: [
        { role: "user", content: "hỏi web", channel: "web", created_at: t1.toISOString() },
        { role: "assistant", content: "đáp web", channel: "web", created_at: t1.toISOString() },
        { role: "user", content: "hỏi zalo", channel: "zalo", created_at: t2.toISOString() },
        { role: "assistant", content: "đáp zalo", channel: "zalo", created_at: t2.toISOString() },
      ],
    });
  });

  it("xoá một phiên: chỉ phiên đó mất (mọi kênh), phiên khác còn, và nó không còn vào ngữ cảnh của câu hỏi sau", async () => {
    const userId = await createUser();
    const now = new Date();
    const giu = randomUUID();
    const xoa = randomUUID();
    await seedPair({ userId }, giu, new Date(now.getTime() - 40 * HOUR_MS), "hỏi giữ", "đáp giữ");
    await seedPair({ userId }, xoa, new Date(now.getTime() - 2 * HOUR_MS), "hỏi xoá qua web", "đáp xoá", "web");
    await seedPair({ userId }, xoa, new Date(now.getTime() - 1 * HOUR_MS), "hỏi xoá qua zalo", "đáp xoá 2", "zalo");

    await sessions.removeSession(userId, xoa);

    expect(await countTurns(xoa)).toBe(0);
    expect(await countTurns(giu)).toBe(2);
    await expect(sessions.getSession(userId, xoa)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sessions.removeSession(userId, xoa)).rejects.toMatchObject({ code: "NOT_FOUND" });

    const languageModel = new MockLanguageModelV4({
      doGenerate: (async () => ({
        content: [{ type: "text" as const, text: "trả lời mới" }],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
      })) as never,
    });
    const service = new AssistantService(
      prisma as never,
      new AssistantUsageRepository(prisma as never),
      new AssistantTurnsRepository(prisma as never),
      new AnthropicAssistantModel(languageModel, 30_000),
      () => ({}),
    );
    await service.sendMessage(userId, "câu mới", "web", now);

    const prompt = languageModel.doGenerateCalls[0]?.prompt ?? [];
    const texts = JSON.stringify(prompt.filter((m) => m.role !== "system"));
    expect(texts).toContain("câu mới");
    expect(texts).not.toContain("hỏi xoá");
    expect(texts).not.toContain("hỏi giữ");
  });

  it("xoá phiên gửi đúng ba R2 key của phiên/chủ đó; phiên người khác không bị đụng", async () => {
    const owner = await createUser();
    const other = await createUser();
    const ownSession = randomUUID();
    const otherSession = randomUUID();
    const ownKeys = [
      `tro-ly/${owner}/${ownSession}/one.png`,
      `tro-ly/${owner}/${ownSession}/two.png`,
      `tro-ly/${owner}/${ownSession}/three.png`,
    ];
    const otherKey = `tro-ly/${other}/${otherSession}/other.png`;
    await client.query(
      `INSERT INTO he_thong.assistant_turns
       (user_id, pham_vi, phien_id, vai, kenh, noi_dung, tep_key, tep_mime, tep_ten)
       VALUES ($1, 'rieng', $2, 'hoc_vien', 'web', 'có tệp 1', $3, 'image/png', 'one.png'),
              ($1, 'rieng', $2, 'hoc_vien', 'web', 'có tệp 2', $4, 'image/png', 'two.png'),
              ($1, 'rieng', $2, 'hoc_vien', 'web', 'có tệp 3', $5, 'image/png', 'three.png'),
              ($6, 'rieng', $7, 'hoc_vien', 'web', 'có tệp', $8, 'image/png', 'other.png')`,
      [owner.toString(), ownSession, ...ownKeys, other.toString(), otherSession, otherKey],
    );

    const apiPrisma = new PrismaClient({ datasources: { db: { url: API_DATABASE_URL } } });
    const apiSessions = new AssistantSessionsService(new AssistantTurnsRepository(apiPrisma as never), {
      deleteAssistantAttachmentObjects: jest.fn(async (keys: readonly string[]) => {
        deletedObjectKeys.push(...keys);
        return [...keys];
      }),
    } as unknown as R2Client);
    try {
      await apiSessions.removeSession(owner, ownSession);
    } finally {
      await apiPrisma.$disconnect();
    }

    expect(deletedObjectKeys).toEqual(ownKeys);
    expect(await countTurns(ownSession)).toBe(0);
    expect(await countTurns(otherSession)).toBe(1);
    expect(await outboxKeys()).toEqual([]);
  });

  it("R2 lỗi sau xoá session vẫn giữ key trong outbox để cron ngày sau thử lại", async () => {
    const userId = await createUser();
    const sessionId = randomUUID();
    const key = `tro-ly/${userId}/${sessionId}/retry.png`;
    await client.query(
      `INSERT INTO he_thong.assistant_turns
       (user_id, pham_vi, phien_id, vai, kenh, noi_dung, tep_key, tep_mime, tep_ten)
       VALUES ($1, 'rieng', $2, 'hoc_vien', 'web', 'có tệp', $3, 'image/png', 'retry.png')`,
      [userId.toString(), sessionId, key],
    );
    const failing = new AssistantSessionsService(new AssistantTurnsRepository(prisma as never), {
      deleteAssistantAttachmentObjects: jest.fn().mockRejectedValue(new Error("R2 unavailable")),
    } as unknown as R2Client);

    await expect(failing.removeSession(userId, sessionId)).resolves.toBeUndefined();

    expect(await countTurns(sessionId)).toBe(0);
    expect(await outboxKeys()).toEqual([key]);
  });
  it("xoá phiên chờ khoá advisory của luồng: không chạy chen giữa một lượt ghi đang giữ khoá", async () => {
    const userId = await createUser();
    const phien = randomUUID();
    await seedPair({ userId }, phien, new Date(), "hỏi", "đáp");
    const holder = new Client({ connectionString: DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(hashtext('assistant_turns'), hashtext($1))", [`rieng:${userId}`]);

      let finished = false;
      const deletion = sessions.removeSession(userId, phien).then(() => {
        finished = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(finished).toBe(false);
      expect(await countTurns(phien)).toBe(2);

      await holder.query("COMMIT");
      await deletion;
      expect(await countTurns(phien)).toBe(0);
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      await holder.end();
    }
  });
});
