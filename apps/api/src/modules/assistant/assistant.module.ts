import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import type { EnvConfig } from "../../common/config/env.schema";
import { AuthModule } from "../auth/auth.module";
import { UsersModule } from "../users/users.module";
import { UsersService } from "../users/users.service";
import { CohortsModule } from "../cohorts/cohorts.module";
import { CohortsService } from "../cohorts/cohorts.service";
import { EnrollmentModule } from "../enrollment/enrollment.module";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { KnowledgeDocumentsModule } from "../knowledge-documents/knowledge-documents.module";
import { RagModule } from "../rag/rag.module";
import { RagQueryService } from "../rag/rag-query.service";
import { SubmissionsModule } from "../submissions/submissions.module";
import { StorageModule } from "../storage/storage.module";
import { SubmissionsService } from "../submissions/submissions.service";
import { PrismaService } from "../../common/database/prisma.service";
import { AssistantController } from "./assistant.controller";
import { AssistantHealthController } from "./assistant-health.controller";
import { AssistantHealthService } from "./assistant-health.service";
import { MeKnowledgeController } from "./me-knowledge.controller";
import { MeKnowledgeService } from "./me-knowledge.service";
import { AiDocGiupController } from "./ai-doc-giup.controller";
import { AI_DOC_GIUP_TOKEN_FACTORY, AiDocGiupService, randomAiDocGiupToken } from "./ai-doc-giup.service";
import { AssistantService } from "./assistant.service";
import { AssistantSessionsService } from "./assistant-sessions.service";
import { AssistantTurnsRepository } from "./assistant-turns.repository";
import { AssistantUsageRepository } from "./assistant-usage.repository";
import { AnthropicAssistantModel } from "./assistant-model.anthropic";
import { AgyFallbackAssistantModel } from "./assistant-model.agy";
import { AssistantAgyDailyRepository } from "./assistant-agy-daily.repository";
import { createAssistantToolFactory, createZaloGroupToolFactory, createZaloStaffGroupToolFactory } from "./assistant.tools";
import { AssistantStaffToolsRepository } from "./assistant-staff-tools.repository";
import { createZaloSubmitToolFactory } from "./assistant-submit.tools";
import { ASSISTANT_REQUEST_TIMEOUT_MS } from "./assistant.constants";
import {
  ASSISTANT_LANGUAGE_MODEL,
  ASSISTANT_AGY_LANGUAGE_MODEL,
  ASSISTANT_MODEL,
  ASSISTANT_MODEL_TIMEOUT_MS,
  ASSISTANT_TOOL_FACTORY,
  ASSISTANT_GROUP_TOOL_FACTORY,
  ASSISTANT_STAFF_GROUP_TOOL_FACTORY,
  ASSISTANT_ZALO_SUBMIT_TOOL_FACTORY,
  type AssistantGroupToolFactory,
  type AssistantZaloSubmitToolFactory,
  type AssistantModel,
  type AssistantStaffGroupToolFactory,
  type AssistantToolFactory,
} from "./assistant.types";

/**
 * Mục 3+5 (`.ai/DC-be-thong-web-muc-3-5.md`) + mục 4 (`.ai/DC-be-thong-web-muc-4.md`) —
 * `POST /v1/me/assistant/messages`. `AuthModule` PHẢI có trong `imports`: `AuthGuard` cần
 * `AuthService` + `HNCA_AUTH` qua DI mà `AuthModule` KHÔNG `@Global()` (cùng lý do đã ghi ở
 * `MeModule` — thiếu nó Nest ném lỗi resolve lúc khởi động, mà unit test dựng controller bằng
 * `new` sẽ không bao giờ thấy).
 *
 * `CohortsModule`/`SubmissionsModule`/`RagModule`/`EnrollmentModule` thêm ở mục 4 — mượn
 * `CohortsService`/`SubmissionsService`/`RagQueryService`/`EnrollmentService` đã export sẵn cho
 * `createAssistantToolFactory` (3 tool đọc + enumerate cohort active cho RAG fan-out, Q1 = A),
 * KHÔNG tự query bảng nào ở đây (§2 Ownership Matrix — cùng nguyên tắc `MeModule`).
 *
 * `ASSISTANT_LANGUAGE_MODEL` là factory ĐỌC `ANTHROPIC_API_KEY` — trả `undefined` (KHÔNG gọi
 * `createAnthropic()`) khi thiếu key, để `AnthropicAssistantModel.isAvailable()` biết mà chặn
 * TRƯỚC khi `AssistantService` mở transaction giữ chỗ (env schema đã đổi biến này thành optional
 * — process boot được kể cả khi Panda chưa kịp đặt secret trên Coolify).
 *
 * `AiDocGiupController`/`AiDocGiupService` (`POST /v1/submissions/:id/ai-doc-giup`,
 * `.ai/DC-ai-ho-tro-kiem-bai.md`) nằm ở module này để dùng chung `ASSISTANT_MODEL`, bộ đọc tệp và
 * trần `assistant_usage` với Bé Thông; quyền đọc bài qua `SubmissionsRepository` của `SubmissionsModule`.
 *
 * `MeKnowledgeController`/`MeKnowledgeService` (`GET /v1/me/knowledge/*`, `.ai/DR-mcp-kho-kien-thuc.md`) tìm và
 * đọc kho kiến thức cho người dùng đã đăng nhập; service được export cho tool MCP `search_knowledge` và
 * `read_knowledge_document`. Đọc tài liệu qua `KnowledgeDocumentsRepository` của `KnowledgeDocumentsModule`.
 *
 * `ASSISTANT_TOOL_FACTORY`/`ASSISTANT_MODEL_TIMEOUT_MS` là seam DI cho test (`MockLanguageModelV4`,
 * timeout ngắn) — production nhận factory thật (3 tool đọc) và hằng số 30s thật.
 */
@Module({
  imports: [AuthModule, CohortsModule, SubmissionsModule, RagModule, EnrollmentModule, StorageModule, UsersModule, KnowledgeDocumentsModule],
  controllers: [AssistantController, MeKnowledgeController, AiDocGiupController, AssistantHealthController],
  providers: [
    AssistantService,
    MeKnowledgeService,
    AiDocGiupService,
    { provide: AI_DOC_GIUP_TOKEN_FACTORY, useValue: randomAiDocGiupToken },
    AssistantUsageRepository,
    AssistantAgyDailyRepository,
    AssistantTurnsRepository,
    AssistantStaffToolsRepository,
    AssistantSessionsService,
    {
      provide: AssistantHealthService,
      inject: [ASSISTANT_AGY_LANGUAGE_MODEL, AssistantUsageRepository],
      useFactory: (agy: LanguageModel | undefined, usage: AssistantUsageRepository): AssistantHealthService =>
        new AssistantHealthService(agy, usage),
    },
    {
      provide: ASSISTANT_MODEL,
      inject: [ASSISTANT_LANGUAGE_MODEL, ASSISTANT_AGY_LANGUAGE_MODEL, AssistantAgyDailyRepository, ConfigService, ASSISTANT_MODEL_TIMEOUT_MS],
      useFactory: (
        claude: LanguageModel | undefined,
        agy: LanguageModel | undefined,
        daily: AssistantAgyDailyRepository,
        configService: ConfigService<EnvConfig, true>,
        timeoutMs: number,
      ): AssistantModel => new AgyFallbackAssistantModel(
        new AnthropicAssistantModel(claude, timeoutMs),
        agy ? new AnthropicAssistantModel(agy, timeoutMs, 0) : undefined,
        daily,
        configService.get("ASSISTANT_GEMINI_DAILY_CAP", { infer: true }),
        configService.get("ASSISTANT_GEMINI_COOLDOWN_S", { infer: true }) * 1000,
        configService.get("ASSISTANT_QUESTION_DEADLINE_MS", { infer: true }),
        configService.get("ASSISTANT_GEMINI_TIMEOUT_MS", { infer: true }),
      ),
    },
    {
      provide: ASSISTANT_LANGUAGE_MODEL,
      inject: [ConfigService],
      useFactory: (configService: ConfigService<EnvConfig, true>): LanguageModel | undefined => {
        // `ConfigService.get()` rơi về `process.env` thô khi giá trị đã validate là `undefined`
        // (`@nestjs/config@3.3.0`) — `env.schema.ts` chuẩn hoá chuỗi rỗng/khoảng trắng thành
        // `undefined` CHỈ ở tầng validate, không đụng `process.env` gốc, nên `"   "`/`"\t\n"` vẫn
        // có thể lọt tới đây nguyên văn. `.trim()` ở CHÍNH factory này là nơi cuối cùng chặn nó —
        // thiếu bước này, model coi khoảng-trắng-thuần là "có key" và gọi Anthropic thật với key
        // rỗng, tốn một trong 30 câu/ngày của học viên cho một câu trả lời chắc chắn lỗi.
        const apiKey = configService.get("ANTHROPIC_API_KEY", { infer: true })?.trim();
        if (!apiKey) return undefined;
        const anthropic = createAnthropic({ apiKey });
        return anthropic(configService.get("ASSISTANT_LLM_MODEL", { infer: true }));
      },
    },
    {
      provide: ASSISTANT_AGY_LANGUAGE_MODEL,
      inject: [ConfigService],
      useFactory: (configService: ConfigService<EnvConfig, true>): LanguageModel | undefined => {
        const baseURL = configService.get("ASSISTANT_GEMINI_BASE_URL", { infer: true })?.trim();
        const apiKey = configService.get("ASSISTANT_GEMINI_KEY", { infer: true })?.trim();
        const model = configService.get("ASSISTANT_GEMINI_MODEL", { infer: true })?.trim();
        if (!baseURL || !apiKey || !model) return undefined;
        return createOpenAICompatible({ baseURL, apiKey, name: "agy" }).chatModel(model);
      },
    },
    {
      provide: ASSISTANT_GROUP_TOOL_FACTORY,
      inject: [CohortsService, SubmissionsService, RagQueryService, EnrollmentService, PrismaService],
      useFactory: (
        cohortsService: CohortsService,
        submissionsService: SubmissionsService,
        ragQueryService: RagQueryService,
        enrollmentService: EnrollmentService,
        prisma: PrismaService,
      ): AssistantGroupToolFactory =>
        createZaloGroupToolFactory({ cohortsService, submissionsService, ragQueryService, enrollmentService, prisma }),
    },
    {
      provide: ASSISTANT_TOOL_FACTORY,
      inject: [CohortsService, SubmissionsService, RagQueryService, EnrollmentService, PrismaService, UsersService],
      useFactory: (
        cohortsService: CohortsService,
        submissionsService: SubmissionsService,
        ragQueryService: RagQueryService,
        enrollmentService: EnrollmentService,
        prisma: PrismaService,
        usersService: UsersService,
      ): AssistantToolFactory =>
        createAssistantToolFactory({ cohortsService, submissionsService, ragQueryService, enrollmentService, prisma, usersService }),
    },
    {
      provide: ASSISTANT_STAFF_GROUP_TOOL_FACTORY,
      inject: [CohortsService, SubmissionsService, RagQueryService, EnrollmentService, PrismaService, AssistantStaffToolsRepository],
      useFactory: (cohortsService: CohortsService, submissionsService: SubmissionsService, ragQueryService: RagQueryService, enrollmentService: EnrollmentService, prisma: PrismaService, staffToolsRepository: AssistantStaffToolsRepository): AssistantStaffGroupToolFactory =>
        createZaloStaffGroupToolFactory({ cohortsService, submissionsService, ragQueryService, enrollmentService, prisma, staffToolsRepository }),
    },
    {
      provide: ASSISTANT_ZALO_SUBMIT_TOOL_FACTORY,
      inject: [SubmissionsService, AssistantTurnsRepository],
      useFactory: (submissionsService: SubmissionsService, turns: AssistantTurnsRepository): AssistantZaloSubmitToolFactory =>
        createZaloSubmitToolFactory({ submissionsService, turns }),
    },
    { provide: ASSISTANT_MODEL_TIMEOUT_MS, useValue: ASSISTANT_REQUEST_TIMEOUT_MS },
  ],
  exports: [AssistantService, MeKnowledgeService],
})
export class AssistantModule {}
