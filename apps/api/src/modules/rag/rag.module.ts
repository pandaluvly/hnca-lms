import { Module } from "@nestjs/common";
import { CurriculumModule } from "../curriculum/curriculum.module";
import { EnrollmentModule } from "../enrollment/enrollment.module";
import { GeminiEmbeddingClient } from "./gemini-embedding.client";
import { QdrantVectorStoreAdapter } from "./qdrant-vector-store.adapter";
import { RagQueryService } from "./rag-query.service";
import { EMBEDDING_CLIENT, VECTOR_STORE_ADAPTER } from "./rag.types";

/**
 * `imports: [EnrollmentModule, CurriculumModule]` — `RagQueryService` gọi
 * `EnrollmentService.hasActiveEnrollment`/`CurriculumService
 * .resolveAllowedLessonsForRag` qua DI, KHÔNG import Repository của 2 module
 * đó (`docs/spec/07. SPEC-rag.md` §11: "RagModule Postgres tables owned: None" —
 * cùng nguyên tắc "All Domain Facades" B9/B10/B12).
 *
 * Không có `RagController` riêng — API-BOT-24 sống ở `BotGatewayController`
 * (§8.2 Ingress Class C pipeline dùng chung guard/idempotency-header check
 * của toàn bộ Bot Gateway, cùng cách API-BOT-18..23 dùng chung
 * `BotGatewayController` dù App Service thật ở `CohortsService`/
 * `CurriculumService`/`EnrollmentService`) — `RagModule` chỉ export
 * `RagQueryService` để `BotGatewayModule` import.
 */
@Module({
  imports: [EnrollmentModule, CurriculumModule],
  providers: [
    RagQueryService,
    { provide: VECTOR_STORE_ADAPTER, useClass: QdrantVectorStoreAdapter },
    { provide: EMBEDDING_CLIENT, useClass: GeminiEmbeddingClient },
  ],
  exports: [RagQueryService],
})
export class RagModule {}
