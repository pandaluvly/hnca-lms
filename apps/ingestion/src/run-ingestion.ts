import { loadIngestionEnv } from "./env.js";
import { runIngestionOnce } from "./ingestion-run.js";

/**
 * Entrypoint CLI chạy MỘT lượt rồi thoát (`pnpm --filter @hnca/ingestion run`).
 * Bản chạy lặp cho Coolify là `run-loop.ts`. Lượt có lỗi từng phần ⇒ exit code 1.
 */
async function main(): Promise<void> {
  const result = await runIngestionOnce(loadIngestionEnv());
  if (result.errorCount > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("[ingestion] FATAL:", err instanceof Error ? err.stack ?? err.message : err);
  process.exitCode = 1;
});
