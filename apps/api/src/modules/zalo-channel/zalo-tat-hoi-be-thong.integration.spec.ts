import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { MockLanguageModelV4 } from "ai/test";
import { Client } from "pg";
import { ASSISTANT_DISABLED_COPY } from "@hnca/assistant";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";
import { ASSISTANT_LANGUAGE_MODEL } from "../assistant/assistant.types";
import { R2Client } from "../storage/r2.client";
import { EMBEDDING_CLIENT, VECTOR_STORE_ADAPTER } from "../rag/rag.types";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import type { ResolvedWebUser } from "../../common/types/request-context.types";

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({ api: {}, handler: jest.fn() })),
}));

/**
 * `.ai/DC-lop-tat-hoi-be-thong.md` H2, H3, H5, H6 qua route Zalo thật trong `AppModule` thật. App
 * nối Postgres bằng role `hnca_api_user`; fixture dựng bằng `DATABASE_URL`. Model AI là
 * `MockLanguageModelV4` đếm số lần được gọi — chứng minh "không gọi AI" ở tầng SDK, không mock
 * `AssistantService`.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
const TEST_BOT_SECRET = "zalo-tat-hoi-key-for-e2e-test-at-least-32-chars";

function assertTestDatabase(url: string | undefined, name: string): string {
  const dbName = /\/([^/?]+)(\?.*)?$/.exec(url ?? "")?.[1];
  if (!url || !dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(`${name} must point at a test database; refusing integration test.`);
  }
  return url;
}
const fixtureUrl = assertTestDatabase(DATABASE_URL, "DATABASE_URL");
const apiUrl = assertTestDatabase(API_DATABASE_URL, "TEST_HNCA_API_USER_URL");

const MOCK_USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

describe("Lớp tắt hỏi Bé Thông — route Zalo qua AppModule, Postgres thật", () => {
  const prefix = `tat-hoi-${randomUUID().slice(0, 8)}`;
  let app: INestApplication;
  let baseUrl: string;
  let db: Client;
  let originalValues: Map<string, string | undefined>;
  let modelCalls = 0;
  const COOKIE_NAME = "hnca_tat_hoi_session";
  let webActor: ResolvedWebUser | null = null;
  let courseId = "";
  let versionId = "";
  const cohortIds: string[] = [];
  const userIds: string[] = [];
  const chatIds: string[] = [];

  const languageModel = new MockLanguageModelV4({
    doGenerate: async () => {
      modelCalls += 1;
      return {
        content: [{ type: "text" as const, text: "AI trả lời" }],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage: MOCK_USAGE,
        warnings: [],
      };
    },
  });

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    courseId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'CB') RETURNING id", [`${prefix}-c`])).rows[0]!.id;
    versionId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'v') RETURNING id", [courseId, `${prefix}-v`])).rows[0]!.id;

    const env = loadChaosDb01Env();
    originalValues = new Map([...Object.keys(env), "DATABASE_URL", "ZALO_BOT_SERVICE_SECRET"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL: apiUrl, ZALO_BOT_SERVICE_SECRET: TEST_BOT_SECRET });
    const { AppModule } = await import("../../app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ASSISTANT_LANGUAGE_MODEL)
      .useValue(languageModel)
      .overrideProvider(R2Client)
      .useValue({})
      .overrideProvider(VECTOR_STORE_ADAPTER)
      .useValue({ search: jest.fn().mockResolvedValue([]), searchKnowledgeDocuments: jest.fn().mockResolvedValue([]) })
      .overrideProvider(EMBEDDING_CLIENT)
      .useValue({ embedQuery: jest.fn().mockResolvedValue([0]) })
      .overrideProvider(AuthService)
      .useValue({ resolveSessionActor: (token: string) => (token === "actor" ? webActor : null) })
      .overrideProvider(HNCA_AUTH)
      .useValue({ $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE_NAME } } }) })
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    for (const [key, value] of originalValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await db.query("DELETE FROM he_thong.be_thong_tat_hoi_da_bao WHERE khoa = ANY($1::text[]) OR khoa = ANY($2::text[])", [userIds, chatIds]).catch(() => undefined);
    await db.query("DELETE FROM he_thong.zalo_group_cohorts WHERE zalo_chat_id = ANY($1::text[])", [chatIds]).catch(() => undefined);
    await db.query("DELETE FROM he_thong.assistant_turns WHERE user_id = ANY($1::bigint[]) OR cohort_id = ANY($2::bigint[])", [userIds, cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM he_thong.assistant_usage WHERE user_id = ANY($1::bigint[])", [userIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.trainer_assignments WHERE cohort_id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM he_thong.zalo_links WHERE user_id = ANY($1::bigint[])", [userIds]).catch(() => undefined);
    await db.query("DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])", [userIds]).catch(() => undefined);
    await db.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [userIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]).catch(() => undefined);
    await db.end();
  });

  beforeEach(() => {
    modelCalls = 0;
  });

  async function cohort(label: string, opts: { bat: boolean; endDate: string; chatId?: string }): Promise<string> {
    const id = (await db.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, end_date, status, cho_phep_hoi_be_thong)
       VALUES ($1, $2, $3, $3, DATE '2026-09-01', $4, 'in_progress', $5) RETURNING id`,
      [courseId, versionId, `${prefix}-${label}`, opts.endDate, opts.bat],
    )).rows[0]!.id;
    cohortIds.push(id);
    if (opts.chatId) {
      chatIds.push(opts.chatId);
      await db.query("INSERT INTO he_thong.zalo_group_cohorts (zalo_chat_id, cohort_id) VALUES ($1, $2)", [opts.chatId, id]);
    }
    return id;
  }

  async function linkedUser(label: string, roles: string[]): Promise<string> {
    const id = (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${prefix}-${label}@example.invalid`, label])).rows[0]!.id;
    userIds.push(id);
    for (const role of roles) await db.query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [id, role]);
    await db.query("INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'staff')", [id, `${prefix}-${label}`]);
    return id;
  }

  async function enroll(userId: string, cohortId: string): Promise<void> {
    await db.query("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now())", [userId, cohortId]);
  }

  async function post(path: string, body: object): Promise<{ status: number; json: { data?: { reply: string | null; assistant_disabled?: boolean } } }> {
    const response = await fetch(`${baseUrl}/v1/channels/zalo/assistant/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Service-Key": TEST_BOT_SECRET },
      body: JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as { data?: { reply: string | null; assistant_disabled?: boolean } } };
  }

  test("1-1, chỉ học lớp tắt cờ: tin 1 nhận đúng câu lop_tat, tin 2 reply null; không gọi AI lần nào", async () => {
    const c = await cohort("off-1", { bat: false, endDate: "2099-12-31" });
    const u = await linkedUser("hv-off", ["student"]);
    await enroll(u, c);

    const first = await post("messages", { zalo_user_id: `${prefix}-hv-off`, message: "hỏi" });
    expect(first).toEqual({ status: 200, json: { success: true, data: { reply: ASSISTANT_DISABLED_COPY.lop_tat, proposed_action: null, assistant_disabled: true } } });
    const second = await post("messages", { zalo_user_id: `${prefix}-hv-off`, message: "hỏi tiếp" });
    expect(second).toEqual({ status: 200, json: { success: true, data: { reply: null, proposed_action: null, assistant_disabled: true } } });
    expect(modelCalls).toBe(0);
  }, 30_000);

  test("1-1, chỉ còn lớp bật đã kết thúc ⇒ câu het_khoa, không gọi AI", async () => {
    const c = await cohort("ended", { bat: true, endDate: "2026-09-02" });
    const u = await linkedUser("hv-ended", ["student"]);
    await enroll(u, c);
    const res = await post("messages", { zalo_user_id: `${prefix}-hv-ended`, message: "hỏi" });
    expect(res.json.data).toEqual({ reply: ASSISTANT_DISABLED_COPY.het_khoa, proposed_action: null, assistant_disabled: true });
    expect(modelCalls).toBe(0);
  }, 30_000);

  test("1-1, học lớp bật còn hạn ⇒ AI trả lời như cũ", async () => {
    const c = await cohort("on", { bat: true, endDate: "2099-12-31" });
    const u = await linkedUser("hv-on", ["student"]);
    await enroll(u, c);
    const res = await post("messages", { zalo_user_id: `${prefix}-hv-on`, message: "hỏi" });
    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ reply: "AI trả lời", proposed_action: null });
    expect(modelCalls).toBe(1);
  }, 30_000);

  test("nhóm lớp tắt: giảng viên tag ⇒ AI trả lời và không giành chỗ; học viên tag 2 lần ⇒ 1 câu rồi null", async () => {
    const chatId = `${prefix}-chat-off`;
    const c = await cohort("group-off", { bat: false, endDate: "2099-12-31", chatId });
    const hv = await linkedUser("g-hv", ["student"]);
    await enroll(hv, c);
    const gv = await linkedUser("g-gv", ["trainer"]);
    await db.query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id) VALUES ($1, $2)", [gv, c]);

    const trainer = await post("group-messages", { zalo_user_id: `${prefix}-g-gv`, zalo_chat_id: chatId, message: "hỏi" });
    expect(trainer.json.data).toEqual({ reply: "AI trả lời", proposed_action: null });
    expect(modelCalls).toBe(1);

    const first = await post("group-messages", { zalo_user_id: `${prefix}-g-hv`, zalo_chat_id: chatId, message: "hỏi" });
    expect(first.json.data).toEqual({ reply: ASSISTANT_DISABLED_COPY.lop_tat, proposed_action: null, assistant_disabled: true });
    const second = await post("group-messages", { zalo_user_id: `${prefix}-g-hv`, zalo_chat_id: chatId, message: "hỏi nữa" });
    expect(second.json.data).toEqual({ reply: null, proposed_action: null, assistant_disabled: true });
    expect(modelCalls).toBe(1);
  }, 30_000);

  test("nhóm lớp tắt: mọi vai staff không gán lớp/không ghi danh tag ⇒ AI trả lời; người không vai / học viên lớp khác ⇒ 403", async () => {
    const chatId = `${prefix}-chat-staff-all`;
    await cohort("staff-all", { bat: false, endDate: "2099-12-31", chatId });
    for (const role of ["trainer", "mentor", "academic_admin", "finance_admin", "super_admin"]) {
      await linkedUser(`sa-${role}`, [role]);
      const res = await post("group-messages", { zalo_user_id: `${prefix}-sa-${role}`, zalo_chat_id: chatId, message: "hỏi" });
      expect({ role, status: res.status, data: res.json.data }).toEqual({ role, status: 200, data: { reply: "AI trả lời", proposed_action: null } });
    }
    expect(modelCalls).toBe(5);
    await linkedUser("sa-none", []);
    const other = await cohort("staff-all-other", { bat: true, endDate: "2099-12-31" });
    const hv = await linkedUser("sa-hv", ["student"]);
    await enroll(hv, other);
    for (const label of ["sa-none", "sa-hv"]) {
      const res = await post("group-messages", { zalo_user_id: `${prefix}-${label}`, zalo_chat_id: chatId, message: "hỏi" });
      expect({ label, status: res.status }).toEqual({ label, status: 403 });
    }
    expect(modelCalls).toBe(5);
  }, 60_000);

  test("1-1: chỉ có ghi danh completed ở lớp bật còn hạn ⇒ câu het_khoa", async () => {
    const c = await cohort("completed", { bat: true, endDate: "2099-12-31" });
    const u = await linkedUser("hv-completed", ["student"]);
    await db.query("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'completed', now())", [u, c]);
    const res = await post("messages", { zalo_user_id: `${prefix}-hv-completed`, message: "hỏi" });
    expect(res.json.data).toEqual({ reply: ASSISTANT_DISABLED_COPY.het_khoa, proposed_action: null, assistant_disabled: true });
    expect(modelCalls).toBe(0);
  }, 30_000);

  test("nhóm xét lớp CỦA NHÓM: học viên có lớp khác còn hỏi được vẫn bị chặn trong nhóm lớp tắt", async () => {
    const chatId = `${prefix}-chat-mixed`;
    const off = await cohort("mixed-off", { bat: false, endDate: "2099-12-31", chatId });
    const on = await cohort("mixed-on", { bat: true, endDate: "2099-12-31" });
    const hv = await linkedUser("m-hv", ["student"]);
    await enroll(hv, off);
    await enroll(hv, on);
    const res = await post("group-messages", { zalo_user_id: `${prefix}-m-hv`, zalo_chat_id: chatId, message: "hỏi" });
    expect(res.json.data).toEqual({ reply: ASSISTANT_DISABLED_COPY.lop_tat, proposed_action: null, assistant_disabled: true });
    expect(modelCalls).toBe(0);
  }, 30_000);

  test("nhóm lớp bật nhưng đã kết thúc ⇒ như lớp tắt, câu het_khoa", async () => {
    const chatId = `${prefix}-chat-ended`;
    const c = await cohort("group-ended", { bat: true, endDate: "2026-09-02", chatId });
    const hv = await linkedUser("e-hv", ["student"]);
    await enroll(hv, c);
    const res = await post("group-messages", { zalo_user_id: `${prefix}-e-hv`, zalo_chat_id: chatId, message: "hỏi" });
    expect(res.json.data).toEqual({ reply: ASSISTANT_DISABLED_COPY.het_khoa, proposed_action: null, assistant_disabled: true });
    expect(modelCalls).toBe(0);
  }, 30_000);

  test("web: học viên lớp tắt ⇒ GET /me duoc_hoi_be_thong=false, POST /me/assistant/messages 403 ASSISTANT_NOT_ENABLED, không gọi AI", async () => {
    const off = await cohort("web-off", { bat: false, endDate: "2099-12-31" });
    const hv = await linkedUser("web-off", ["student"]);
    await enroll(hv, off);
    webActor = { userId: hv, authUserId: `auth-${hv}`, email: `${prefix}-web-off@example.invalid`, roles: ["student"] };
    const headers = { "Content-Type": "application/json", Cookie: `${COOKIE_NAME}=actor` };

    const me = await fetch(`${baseUrl}/v1/me`, { headers });
    expect(me.status).toBe(200);
    expect(((await me.json()) as { data: { duoc_hoi_be_thong: boolean } }).data.duoc_hoi_be_thong).toBe(false);

    const ask = await fetch(`${baseUrl}/v1/me/assistant/messages`, { method: "POST", headers, body: JSON.stringify({ message: "hỏi" }) });
    expect(ask.status).toBe(403);
    expect(((await ask.json()) as { error: { code: string; details: unknown } }).error).toMatchObject({ code: "ASSISTANT_NOT_ENABLED", details: { ly_do: "lop_tat" } });
    expect(modelCalls).toBe(0);

    const on = await cohort("web-on", { bat: true, endDate: "2099-12-31" });
    await enroll(hv, on);
    const meOn = await fetch(`${baseUrl}/v1/me`, { headers });
    expect(((await meOn.json()) as { data: { duoc_hoi_be_thong: boolean } }).data.duoc_hoi_be_thong).toBe(true);
    webActor = null;
  }, 30_000);
});
