import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { EmbeddingClient } from "./rag.types";

const GEMINI_EMBEDDING_MODEL = "gemini-embedding-2";
const GEMINI_EMBED_CONTENT_URL =
  `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_EMBEDDING_MODEL}:embedContent`;

interface GeminiEmbedContentResponse {
  embedding?: { values?: number[] };
}

/**
 * `EmbeddingClient` implementation cho `gemini-embedding-2` (Google) — tên
 * model do Panda xác nhận trực tiếp 2026-08-22 (SPEC-rag §13 Q1 ghi
 * `gemini-embedding-001` là PROPOSED lúc đóng route, đã sửa ở đây theo tên
 * model thật). `docs/spec/07. SPEC-rag.md` §13 Q1 ĐÃ QUYẾT 2026-08-21: "qua API, không
 * self-host". Dùng `fetch` global (Node 22, đã có sẵn — KHÔNG thêm SDK
 * `@google/genai` mới, giữ footprint dependency tối thiểu cho một call REST
 * đơn giản duy nhất).
 *
 * `taskType: "RETRIEVAL_QUERY"` — PROPOSED (chi tiết triển khai được phép
 * tinh chỉnh, xem header SPEC-rag): Gemini embedding hỗ trợ task type bất
 * đối xứng cho truy vấn ("RETRIEVAL_QUERY") khác với tài liệu nguồn
 * ("RETRIEVAL_DOCUMENT", trách nhiệm của ingestion pipeline offline — §2,
 * ngoài phạm vi route này) — dùng đúng task type phía truy vấn cải thiện độ
 * chính xác retrieval, không tự tạo hành vi mới ngoài spec mô tả model.
 *
 * KHÔNG set `outputDimensionality` — §13 Q1 để "3072 chiều (có thể rút gọn
 * qua MRL — chưa đo thật)", nghĩa là kích thước rút gọn CHƯA được chốt; dùng
 * kích thước mặc định model trả về, tránh tự chọn số chưa được duyệt.
 */
@Injectable()
export class GeminiEmbeddingClient implements EmbeddingClient {
  private readonly logger = new Logger(GeminiEmbeddingClient.name);

  constructor(private readonly configService: ConfigService<EnvConfig, true>) {}

  async embedQuery(text: string): Promise<number[]> {
    const apiKey = this.configService.get("GEMINI_API_KEY", { infer: true });
    let response: Response;
    try {
      response = await fetch(GEMINI_EMBED_CONTENT_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          content: { parts: [{ text }] },
          taskType: "RETRIEVAL_QUERY",
        }),
      });
    } catch (err) {
      this.logger.error(
        `embedQuery: network error calling Gemini embedContent — ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to reach embedding provider.",
      });
    }

    if (!response.ok) {
      // KHÔNG log `text` (câu hỏi học viên) lẫn response body (có thể chứa
      // chi tiết lỗi phía Google) — chỉ status code, cùng nguyên tắc Zero
      // Sensitive Logging đã áp ở BotGatewayIngressService (failUpdate).
      this.logger.error(`embedQuery: Gemini embedContent HTTP ${response.status}`);
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: `Embedding provider returned HTTP ${response.status}.`,
      });
    }

    const body = (await response.json()) as GeminiEmbedContentResponse;
    const values = body.embedding?.values;
    if (!values || values.length === 0) {
      this.logger.error("embedQuery: Gemini embedContent response missing embedding.values");
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Embedding provider returned an empty embedding.",
      });
    }
    return values;
  }
}
