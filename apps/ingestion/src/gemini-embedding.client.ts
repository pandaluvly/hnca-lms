import type { IngestionEnvConfig } from "./env.js";

const GEMINI_EMBEDDING_MODEL = "gemini-embedding-2";
const GEMINI_EMBED_CONTENT_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_EMBEDDING_MODEL}:embedContent`;

/**
 * Lỗi gọi Gemini embedding. `code` là mã cố định (`network`, `http_<status>`, `invalid_json`, `missing_values`) để
 * log của bài nguồn repo, vốn chỉ in tên lỗi và mã, vẫn nói được lý do.
 */
export class GeminiEmbeddingError extends Error {
  constructor(
    message: string,
    readonly code: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "GeminiEmbeddingError";
  }
}

interface GeminiEmbedContentResponse {
  embedding?: { values?: number[] };
}

/**
 * Bản song sinh của `apps/api/src/modules/rag/gemini-embedding.client.ts`
 * (KHÔNG import chéo app — xem docstring `db.ts`) — CÙNG model
 * `gemini-embedding-2`, nhưng `taskType: "RETRIEVAL_DOCUMENT"` (bất đối xứng
 * với `RETRIEVAL_QUERY` phía truy vấn, đúng khuyến nghị Gemini cho cặp
 * document/query — xem docstring bản gốc phía `apps/api`). Query embedding
 * và document embedding PHẢI dùng cùng model + cùng KHÔNG set
 * `outputDimensionality` để số chiều khớp nhau (nếu 1 bên rút gọn qua MRL mà
 * bên kia không, cosine similarity sẽ sai hoàn toàn — 2 vector khác không
 * gian).
 */
export class GeminiDocumentEmbeddingClient {
  constructor(private readonly env: Pick<IngestionEnvConfig, "GEMINI_API_KEY">) {}

  async embedDocument(text: string): Promise<number[]> {
    let response: Response;
    try {
      response = await fetch(GEMINI_EMBED_CONTENT_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.env.GEMINI_API_KEY,
        },
        body: JSON.stringify({
          content: { parts: [{ text }] },
          taskType: "RETRIEVAL_DOCUMENT",
        }),
      });
    } catch (err) {
      throw new GeminiEmbeddingError(
        `GeminiDocumentEmbeddingClient.embedDocument: network error — ${err instanceof Error ? err.message : String(err)}`,
        "network",
        { cause: err },
      );
    }

    if (!response.ok) {
      throw new GeminiEmbeddingError(
        `GeminiDocumentEmbeddingClient.embedDocument: HTTP ${response.status}`,
        `http_${response.status}`,
      );
    }

    let body: GeminiEmbedContentResponse;
    try {
      body = (await response.json()) as GeminiEmbedContentResponse;
    } catch (err) {
      throw new GeminiEmbeddingError("GeminiDocumentEmbeddingClient.embedDocument: response is not JSON", "invalid_json", {
        cause: err,
      });
    }
    const values = body.embedding?.values;
    if (!values || values.length === 0) {
      throw new GeminiEmbeddingError(
        "GeminiDocumentEmbeddingClient.embedDocument: response missing embedding.values",
        "missing_values",
      );
    }
    return values;
  }
}
