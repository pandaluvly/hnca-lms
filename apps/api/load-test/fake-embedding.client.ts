import { Injectable } from "@nestjs/common";
import type { EmbeddingClient } from "../src/modules/rag/rag.types";

/** Khớp chiều Gemini `gemini-embedding-2` thật (không set `outputDimensionality`,
 * xem `../src/modules/rag/gemini-embedding.client.ts`) — giữ đúng kích thước
 * vector để không đổi hành vi downstream (Qdrant collection thật cấu hình
 * theo chiều này). */
const EMBEDDING_DIMENSIONS = 3072;

/**
 * LOAD-RAG-01 (`docs/spec/10. SPEC-testing.md §8`) — implementation THAY THẾ
 * `GeminiEmbeddingClient`, CHỈ dùng cho load test qua `load-test/bootstrap.ts`
 * (`Test.createTestingModule().overrideProvider(EMBEDDING_CLIENT)`).
 * KHÔNG BAO GIỜ được wire vào `src/main.ts`/`rag.module.ts` — production
 * luôn dùng `GeminiEmbeddingClient` thật, file này sống ngoài `src/` để
 * không lẫn vào build/coverage/typecheck của app thật (`tsconfig.json`
 * include chỉ `src/**\/*.ts`).
 *
 * Panda chốt (2026-08-24, AskUserQuestion): trả vector NGAY LẬP TỨC, không
 * giả lập độ trễ Gemini — mục tiêu LOAD-RAG-01 là đo overhead CỦA APP (2
 * bước permission-check Postgres + Qdrant search thật), không phải benchmark
 * Gemini (hạ tầng bên thứ ba mình không kiểm soát được, và Gemini luôn tính
 * phí per-call — mock hẳn để N cao không tốn tiền).
 *
 * Vector SINH SẴN MỘT LẦN lúc khởi động (deterministic — `Math.sin`, không
 * `Math.random()`), KHÔNG sinh lại mỗi request: tránh CPU tạo vector giả ăn
 * vào chính số đo throughput mà load test đang muốn cô lập.
 *
 * GIỚI HẠN ĐÃ BIẾT (ghi vào `docs/spec/10. SPEC-testing.md §8` — không overclaim):
 * kết quả đo được của LOAD-RAG-01 KHÔNG phản ánh latency Gemini thật dưới
 * tải — chỉ đo phần app tự kiểm soát được (2 bước permission-check Postgres
 * + Qdrant search thật qua network). Muốn biết Gemini có degrade ở N cao hay
 * không phải đo riêng, ngoài phạm vi baseline này.
 */
@Injectable()
export class FakeEmbeddingClient implements EmbeddingClient {
  private readonly fixedVector: number[] = Array.from(
    { length: EMBEDDING_DIMENSIONS },
    (_, i) => Math.sin(i) * 0.5,
  );

  async embedQuery(_text: string): Promise<number[]> {
    return this.fixedVector;
  }
}
