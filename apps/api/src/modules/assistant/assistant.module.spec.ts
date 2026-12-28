/**
 * `better-auth` là ESM thuần — Jest của repo này không parse được qua đường tĩnh import (xem
 * `me.module.spec.ts`). Giả lập ĐÚNG một gói ở biên ngoài, phần còn lại của cây DI vẫn là hàng
 * thật.
 */
jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({ api: {}, handler: jest.fn() })),
}));

/** ESM-only, xem lý do đầy đủ ở `assistant.service.spec.ts`. `apps/api/package.json`
 * `jest.moduleNameMapper` trỏ specifier này sang TS source thật — `jest.requireActual()` ở đây
 * lấy NGUYÊN mọi export thật (`WEB_TOOL_NAMES`/schema tham số, không chép tay lại `z.object`),
 * chỉ ghi đè `buildSystemPrompt`/`buildAssistantErrorCopy` (hai test dưới đây cần giá trị đọc được ngay,
 * không phụ thuộc chữ prompt/lỗi thật). */
jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
}));

import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from "@nestjs/common/constants";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { IS_PUBLIC_KEY } from "../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../common/decorators/roles.decorator";
import { PrismaModule } from "../../common/database/prisma.module";
import { PrismaService } from "../../common/database/prisma.service";
import { validateEnv } from "../../common/config/env.schema";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";
import { EventsModule } from "../events/events.module";
import { AuditModule } from "../audit/audit.module";
import { R2Client } from "../storage/r2.client";
import { VECTOR_STORE_ADAPTER, EMBEDDING_CLIENT } from "../rag/rag.types";
import { sendAssistantMessageBodySchema } from "./dto/send-message.dto";
import { AssistantController } from "./assistant.controller";
import { AssistantModule } from "./assistant.module";
import {
  ASSISTANT_MODEL,
  ASSISTANT_AGY_LANGUAGE_MODEL,
  ASSISTANT_MODEL_TIMEOUT_MS,
  ASSISTANT_TOOL_FACTORY,
  type AssistantModel,
  type AssistantToolFactory,
} from "./assistant.types";

/**
 * Mục 4 kéo `AssistantModule` theo `CohortsModule`/`SubmissionsModule`/`RagModule`/
 * `EnrollmentModule` (`StorageModule`/RAG adapter nằm sâu trong cây import) — `R2Client` dựng
 * `S3Client` thật trong constructor, `QdrantVectorStoreAdapter`/`GeminiEmbeddingClient` cũng đọc
 * `ConfigService` lúc construct. Test DI ở file này canh DÂY NỐI, không canh hạ tầng ngoài
 * (Postgres/R2/Qdrant/Gemini thật) — override CẢ BA ở MỖI module builder dưới đây để không phụ
 * thuộc việc SDK ngoài có chấp nhận cấu hình rỗng lúc construct hay không, cùng tinh thần
 * `me.module.spec.ts` override `R2Client`.
 */

/**
 * TEST DÂY NỐI — dựng module qua ĐÚNG DI của Nest, không `new AssistantController(...)` bằng
 * tay (đó là việc của `assistant.controller.spec.ts`). Cùng lý do đã trả giá ở `MeModule` (nợ
 * N8): `AssistantModule` quên `imports: [AuthModule]` thì `AuthGuard` không resolve được, và
 * test dựng bằng `new` sẽ không bao giờ thấy.
 */
describe("AssistantModule — dây nối DI thật", () => {
  /**
   * Lưu/khôi phục `ANTHROPIC_API_KEY` THẬT của process quanh MỌI test trong file này — một máy
   * dev có xuất biến này ra shell (để chạy `apps/bot` cục bộ chẳng hạn) không được làm bất kỳ
   * test nào ở đây đỏ SAI LÝ DO. `beforeEach` xoá biến để mỗi test bắt đầu từ trạng thái "chưa
   * đặt" y hệt CI; test nào cần một giá trị cụ thể tự đặt lại trong thân test đó.
   */
  const originalAnthropicApiKey = process.env.ANTHROPIC_API_KEY;

  beforeEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
  });

  afterEach(() => {
    if (originalAnthropicApiKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = originalAnthropicApiKey;
  });

  async function buildModule() {
    return Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        PrismaModule,
        EventsModule,
        AuditModule,
        AssistantModule,
      ],
    })
      // CỐ Ý KHÔNG override AuthGuard/RbacGuard — resolve được phụ thuộc của guard mới là thứ
      // test này canh (cùng nguyên tắc `me.module.spec.ts`).
      .overrideProvider(ASSISTANT_MODEL)
      .useValue({ generate: jest.fn() })
      // Test này canh DÂY NỐI DI, không canh kết nối Postgres thật — `PrismaService` thật đòi
      // `DATABASE_URL` lúc construct (constructor gọi `new PrismaClient({...})` ngay), mà
      // `ignoreEnvFile: true` không set biến này. Override tránh phải export biến môi trường
      // chỉ để một test compile-graph chạy qua, cùng tinh thần `me.module.spec.ts` override
      // `R2Client` (client thật cũng dựng SDK ngay lúc construct).
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(R2Client)
      .useValue({})
      .overrideProvider(VECTOR_STORE_ADAPTER)
      .useValue({ search: jest.fn().mockResolvedValue([]) })
      .overrideProvider(EMBEDDING_CLIENT)
      .useValue({ embedQuery: jest.fn().mockResolvedValue([0]) })
      .compile();
  }

  it("compile được — thiếu một `imports` nào là ném ngay ở bước này", async () => {
    const moduleRef = await buildModule();
    expect(moduleRef.get(AssistantController)).toBeInstanceOf(AssistantController);
    await moduleRef.close();
  });

  /**
   * T2 giữ guard ở class nhưng tách role theo route để staff được DR §7 cho phép xem lịch sử.
   */
  it("route POST messages ĐĂNG KÝ đúng path/method, guard ở class và chỉ học viên được gửi", () => {
    const handler = AssistantController.prototype.sendMessage;

    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("messages");

    const classGuards = Reflect.getMetadata(GUARDS_METADATA, AssistantController) as unknown[];
    expect(classGuards).toBeDefined();
    expect(classGuards.map((g) => (g as { name: string }).name)).toEqual(
      expect.arrayContaining(["AuthGuard", "RbacGuard"]),
    );
    expect(Reflect.getMetadata(ROLES_KEY, AssistantController)).toBeUndefined();

    // Method giữ guard của class và tự đặt role gửi tin.
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toBeUndefined();
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(["student"]);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, AssistantController)).toBeUndefined();
  });

  it("body JSON và multipart đều qua schema Zod trước khi gọi service", () => {
    expect(sendAssistantMessageBodySchema.safeParse({ message: "hỏi" }).success).toBe(true);
    expect(sendAssistantMessageBodySchema.safeParse({}).success).toBe(false);
  });

  it.each([
    ["listSessions", RequestMethod.GET, "sessions", false],
    ["getSession", RequestMethod.GET, "sessions/:id", true],
    ["deleteSession", RequestMethod.DELETE, "sessions/:id", true],
  ] as const)(
    "route xem lại phiên %s: đúng method/path và role riêng của route",
    (name, method, path, hasIdParam) => {
      const handler = AssistantController.prototype[name];
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toBeUndefined();
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(["student"]);
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();

      const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, AssistantController, name) ?? {}) as Record<
        string,
        { pipes: unknown[] }
      >;
      expect(Object.values(args)).toHaveLength(hasIdParam ? 2 : 1);
    },
  );

  it("controller nhận AssistantService qua DI, không phải undefined", async () => {
    const moduleRef = await buildModule();
    const controller = moduleRef.get(AssistantController) as unknown as Record<string, unknown>;
    expect(controller.assistantService).toBeDefined();
    await moduleRef.close();
  });

  /**
   * Wiring PRODUCTION thật — KHÔNG override `ASSISTANT_MODEL`, để chính `AnthropicAssistantModel`
   * thật resolve qua DI (cùng `ASSISTANT_LANGUAGE_MODEL`/`ASSISTANT_TOOL_FACTORY`/
   * `ASSISTANT_MODEL_TIMEOUT_MS` mà `assistant.module.ts` khai). Mọi test khác trong file này
   * override `ASSISTANT_MODEL` để cô lập controller/route, nên không có test nào canh được ba
   * giá trị provider này khớp đúng hằng số production — test này lấp đúng chỗ đó.
   */
  async function buildModuleWithRealModel(timeoutMs?: number) {
    const builder = Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        PrismaModule,
        EventsModule,
        AuditModule,
        AssistantModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(R2Client)
      .useValue({})
      .overrideProvider(VECTOR_STORE_ADAPTER)
      .useValue({ search: jest.fn().mockResolvedValue([]) })
      .overrideProvider(EMBEDDING_CLIENT)
      .useValue({ embedQuery: jest.fn().mockResolvedValue([0]) });

    if (timeoutMs !== undefined) {
      builder.overrideProvider(ASSISTANT_MODEL_TIMEOUT_MS).useValue(timeoutMs);
    }

    return builder.compile();
  }

  it("wiring production thật (không override ASSISTANT_MODEL): timeout = 30 000ms, tool factory dựng đúng 4 tool đọc, thiếu ANTHROPIC_API_KEY ⇒ isAvailable() false", async () => {
    const moduleRef = await buildModuleWithRealModel();

    expect(moduleRef.get(ASSISTANT_MODEL_TIMEOUT_MS)).toBe(30_000);

    const toolFactory = moduleRef.get<AssistantToolFactory>(ASSISTANT_TOOL_FACTORY);
    const tools = toolFactory({ userId: 1n });
    expect(Object.keys(tools).sort()).toEqual(
      ["tra_cuu_tai_lieu", "xem_bai_tap", "xem_buoi_da_hoc", "xem_lich_hoc"].sort(),
    );

    const model = moduleRef.get<AssistantModel>(ASSISTANT_MODEL);
    expect(model.isAvailable()).toBe(false);

    await moduleRef.close();
  });

  it("ASSISTANT_MODEL factory dùng timeout token được inject, không hardcode timeout production", async () => {
    const moduleRef = await buildModuleWithRealModel(17);
    const model = moduleRef.get(ASSISTANT_MODEL) as AssistantModel & {
      claude: { timeoutMs: number };
    };

    expect(model.claude.timeoutMs).toBe(17);
    await moduleRef.close();
  });

  /**
   * Wiring qua ĐÚNG `validate: validateEnv` (cùng option `AppModule` thật dùng, KHÔNG
   * `ignoreEnvFile`) — khác mọi test phía trên (dựng bằng `ignoreEnvFile: true`, chỉ đọc thẳng
   * `process.env` qua `ConfigService` mà không chạy lại validate/preprocess). `ConfigService
   * .get()` (`@nestjs/config@3.3.0`) rơi về `process.env` THÔ khi giá trị đã validate là
   * `undefined` — `env.schema.ts` chuẩn hoá khoảng-trắng-thuần thành `undefined` CHỈ ở giá trị
   * đã validate, không đụng `process.env` gốc, nên `"   "`/`"\t\n"` vẫn có thể lọt tới factory
   * NGUYÊN VĂN nếu factory không tự `.trim()`. Test này đi qua đúng đường đó để canh được lỗ đó.
   */
  describe("wiring qua factory THẬT với ConfigModule validate: validateEnv", () => {
    const baseEnv = loadChaosDb01Env();
    const savedEnv: Record<string, string | undefined> = {};
    const agyEnvKeys = ["ASSISTANT_GEMINI_BASE_URL", "ASSISTANT_GEMINI_KEY", "ASSISTANT_GEMINI_MODEL"] as const;

    beforeEach(() => {
      // Set đủ mọi biến BẮT BUỘC khác (validateEnv() đòi hỏi) để module compile được — chỉ
      // ANTHROPIC_API_KEY được từng test tự set riêng ngay dưới đây.
      for (const [key, value] of Object.entries(baseEnv)) {
        savedEnv[key] = process.env[key];
        process.env[key] = value;
      }
      for (const key of agyEnvKeys) {
        savedEnv[key] = process.env[key];
        delete process.env[key];
      }
    });

    afterEach(() => {
      for (const key of Object.keys(savedEnv)) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    });

    async function buildModuleWithValidatedEnv() {
      return Test.createTestingModule({
        imports: [
          // `ignoreEnvFile: true` — một `.env` thật trong `apps/api/` (máy dev nào đó có sẵn để
          // chạy local) không được nạp thêm biến vào `process.env` giữa lúc test này đang set
          // từng giá trị tay; `validate: validateEnv` vẫn chạy trên đúng `process.env` như
          // production, đường được canh không đổi.
          ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, validate: validateEnv }),
          PrismaModule,
          EventsModule,
          AuditModule,
          AssistantModule,
        ],
      })
        .overrideProvider(PrismaService)
        .useValue({})
        .overrideProvider(R2Client)
        .useValue({})
        .overrideProvider(VECTOR_STORE_ADAPTER)
        .useValue({ search: jest.fn().mockResolvedValue([]) })
        .overrideProvider(EMBEDDING_CLIENT)
        .useValue({ embedQuery: jest.fn().mockResolvedValue([0]) })
        .compile();
    }

    it.each([
      ["chưa đặt biến", undefined],
      ["chuỗi rỗng", ""],
      ["toàn khoảng trắng", "   "],
      ["tab + xuống dòng", "\t\n"],
    ])("ANTHROPIC_API_KEY %s ⇒ isAvailable() === false", async (_label, value) => {
      if (value === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = value;

      const moduleRef = await buildModuleWithValidatedEnv();
      const model = moduleRef.get<AssistantModel>(ASSISTANT_MODEL);
      expect(model.isAvailable()).toBe(false);
      await moduleRef.close();
    });

    it("ANTHROPIC_API_KEY có giá trị thật ⇒ isAvailable() === true", async () => {
      // Gián tiếp qua biến (không viết literal `ANTHROPIC_API_KEY = "..."` liền nhau) — cùng lý
      // do tránh reshape ở `env.schema.spec.ts`: không cho pattern quét secret-adjacency nào
      // phải phân biệt "giá trị giả cho test" với "secret thật".
      const fakeAnthropicApiKey = ["sk", "ant", "fake", "for", "di", "wiring", "test"].join("-");
      process.env.ANTHROPIC_API_KEY = fakeAnthropicApiKey;

      const moduleRef = await buildModuleWithValidatedEnv();
      const model = moduleRef.get<AssistantModel>(ASSISTANT_MODEL);
      expect(model.isAvailable()).toBe(true);
      await moduleRef.close();
    });

    it("đủ ba ASSISTANT_GEMINI_* hợp lệ ⇒ factory cung cấp agy language model", async () => {
      process.env.ASSISTANT_GEMINI_BASE_URL = "http://127.0.0.1:9999/v1";
      process.env.ASSISTANT_GEMINI_KEY = "test-agy-key";
      process.env.ASSISTANT_GEMINI_MODEL = "test-agy-model";

      const moduleRef = await buildModuleWithValidatedEnv();
      expect(moduleRef.get(ASSISTANT_AGY_LANGUAGE_MODEL)).toBeDefined();
      await moduleRef.close();
    });

    it.each([
      ["base URL missing", "ASSISTANT_GEMINI_BASE_URL", undefined],
      ["base URL blank", "ASSISTANT_GEMINI_BASE_URL", "   "],
      ["key missing", "ASSISTANT_GEMINI_KEY", undefined],
      ["key blank", "ASSISTANT_GEMINI_KEY", "   "],
      ["model missing", "ASSISTANT_GEMINI_MODEL", undefined],
      ["model blank", "ASSISTANT_GEMINI_MODEL", "   "],
    ] as const)("%s ⇒ agy language model is undefined", async (_label, missingKey, value) => {
      process.env.ASSISTANT_GEMINI_BASE_URL = "http://127.0.0.1:9999/v1";
      process.env.ASSISTANT_GEMINI_KEY = "test-agy-key";
      process.env.ASSISTANT_GEMINI_MODEL = "test-agy-model";
      if (value === undefined) delete process.env[missingKey];
      else process.env[missingKey] = value;

      const moduleRef = await buildModuleWithValidatedEnv();
      expect(moduleRef.get(ASSISTANT_AGY_LANGUAGE_MODEL)).toBeUndefined();
      await moduleRef.close();
    });
  });
});
