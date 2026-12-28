import { randomUUID } from "node:crypto";
import autocannon from "autocannon";

/**
 * LOAD-RAG-01 (`docs/spec/10. SPEC-testing.md §8`) — N request đồng thời tới
 * `POST /v1/bot/rag/query` (API-BOT-24), chạy 4 bậc tuần tự (10 -> 50 -> 100
 * -> 1000, Panda chốt 2026-08-24 AskUserQuestion) để thấy đường cong
 * degrade, không chỉ 1 điểm. KHÔNG tự đặt ngưỡng pass/fail (RPS/p95) —
 * script này CHỈ đo và in baseline, đúng quyết định "đo trước, chốt số sau"
 * đã áp dụng cho coverage (§12).
 *
 * Chạy nhắm `hnca-api` đã khởi động qua `load-test/bootstrap.ts`
 * (EMBEDDING_CLIENT mock, KHÔNG gọi Gemini thật — xem docstring
 * `fake-embedding.client.ts` cho lý do + giới hạn đã biết). Qdrant SEARCH
 * thật (network thật) + 2 bước permission-check Postgres THẬT — đây mới là
 * phần app tự kiểm soát mà LOAD-RAG-01 muốn đo.
 *
 * KHÔNG BAO GIỜ trỏ `LOAD_TEST_BASE_URL` vào domain production
 * (`hnca-api` thật đang phục vụ) — luôn chạy nhắm instance
 * `load-test/bootstrap.ts` tự khởi động cục bộ, trỏ DATABASE_URL=hnca_test
 * (RULES §E8 🔴, đã ghi rõ ở `docs/spec/10. SPEC-testing.md §8` dòng "Load test
 * nhắm production thật").
 *
 * Đơn giản hoá ĐÃ GHI RÕ (không overclaim): dùng CHUNG 1 cặp
 * Idempotency-Key/X-Correlation-ID (UUIDv4 hợp lệ) cho toàn bộ request của
 * MỖI bậc — an toàn vì route Class C Read-only Dispatch này "Idempotency-Key
 * header vẫn bắt buộc qua BotHeaderFormatGuard nhưng không chạm Generic
 * Idempotency Store" (docstring `RagQueryService`/`bot-gateway.controller.ts`
 * §API-BOT-24) — không có state dedupe nào bị ảnh hưởng bởi việc dùng lại
 * cùng 1 khoá.
 *
 * Env cần thiết (xem `load-test/README.md` cho runbook đầy đủ):
 *   LOAD_TEST_BASE_URL           mặc định http://localhost:3001
 *   LOAD_TEST_BOT_SERVICE_SECRET PHẢI khớp BOT_SERVICE_SECRET của bootstrap
 *   LOAD_TEST_TELEGRAM_USER_ID   in ra từ `db/rag-load-test-seed.mjs seed`
 *   LOAD_TEST_TELEGRAM_CHAT_ID   in ra từ `db/rag-load-test-seed.mjs seed`
 *   LOAD_TEST_COHORT_ID          in ra từ `db/rag-load-test-seed.mjs seed`
 */

const BASE_URL = process.env.LOAD_TEST_BASE_URL ?? "http://localhost:3001";
const BOT_SERVICE_SECRET = requireEnv("LOAD_TEST_BOT_SERVICE_SECRET");
const TELEGRAM_USER_ID = requireEnv("LOAD_TEST_TELEGRAM_USER_ID");
const TELEGRAM_CHAT_ID = requireEnv("LOAD_TEST_TELEGRAM_CHAT_ID");
const COHORT_ID = Number(requireEnv("LOAD_TEST_COHORT_ID"));

/** 4 bậc — Panda chốt 2026-08-24 (AskUserQuestion). Mỗi bậc chạy `DURATION_SEC`
 * giây, dừng lại `PAUSE_BETWEEN_TIERS_MS` giữa các bậc cho kết nối cũ đóng hẳn. */
const TIERS = [10, 50, 100, 1000] as const;
const DURATION_SEC = 10;
const PAUSE_BETWEEN_TIERS_MS = 3000;

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`Thiếu biến môi trường bắt buộc: ${name} — xem load-test/README.md.`);
    process.exit(2);
  }
  return value;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runTier(connections: number): Promise<void> {
  // Idempotency-Key/X-Correlation-ID RIÊNG cho mỗi bậc (không riêng từng
  // request — xem "Đơn giản hoá" ở docstring đầu file).
  const idempotencyKey = randomUUID();
  const correlationId = randomUUID();

  console.log(`\n=== LOAD-RAG-01 — bậc N=${connections} (${DURATION_SEC}s) ===`);

  const result = await autocannon({
    url: `${BASE_URL}/v1/bot/rag/query`,
    connections,
    duration: DURATION_SEC,
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-service-key": BOT_SERVICE_SECRET,
      "x-bot-actor-telegram-user-id": TELEGRAM_USER_ID,
      "x-bot-actor-telegram-chat-id": TELEGRAM_CHAT_ID,
      "x-bot-actor-telegram-update-id": "1",
      "idempotency-key": idempotencyKey,
      "x-correlation-id": correlationId,
    },
    body: JSON.stringify({
      cohort_id: COHORT_ID,
      query_text: "Buổi 1 học gì?",
    }),
  });

  console.log(`RPS          avg=${result.requests.average} p99=${result.requests.p99}`);
  console.log(
    `Latency(ms)  avg=${result.latency.average} p50=${result.latency.p50} ` +
      `p97_5=${result.latency.p97_5} p99=${result.latency.p99} max=${result.latency.max}`,
  );
  console.log(
    `2xx=${result["2xx"]} non2xx=${result.non2xx} errors=${result.errors} timeouts=${result.timeouts}`,
  );
  if (result.non2xx > 0 || result.errors > 0 || result.timeouts > 0) {
    console.warn(
      `  (⚠ có non-2xx/errors/timeouts ở bậc N=${connections} — KHÔNG tự coi là FAIL, ` +
        "chỉ ghi lại baseline, xem log chi tiết hnca-api để hiểu nguyên nhân trước khi cập nhật spec §8.)",
    );
  }
}

async function main(): Promise<void> {
  console.log(`LOAD-RAG-01 — nhắm ${BASE_URL} — cohort_id=${COHORT_ID}`);
  for (const connections of TIERS) {
    await runTier(connections);
    await sleep(PAUSE_BETWEEN_TIERS_MS);
  }
  console.log("\nLOAD-RAG-01 — hết 4 bậc. Copy kết quả trên vào docs/spec/10. SPEC-testing.md §8.");
}

main().catch((err: unknown) => {
  console.error("LOAD-RAG-01 run-autocannon fatal error:", err);
  process.exit(1);
});
