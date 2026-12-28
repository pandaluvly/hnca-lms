import { loadIngestionEnv } from "./env.js";
import { runIngestionOnce } from "./ingestion-run.js";
import { abortableSleep, runIngestionLoop } from "./ingestion-loop.js";
import { pushKumaUp } from "./kuma-push.js";

/**
 * Entrypoint tiến trình Coolify `hnca-ingestion`: chạy một lượt nạp, nghỉ
 * `INGESTION_INTERVAL_SECONDS`, lặp mãi. SIGTERM/SIGINT ⇒ chờ lượt đang chạy
 * xong rồi thoát 0.
 */
async function main(): Promise<void> {
  const env = loadIngestionEnv();
  const controller = new AbortController();
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, () => {
      console.log(`[ingestion-loop] ${sig} received, stopping after current run`);
      controller.abort();
    });
  }

  const kumaUrl = env.KUMA_PUSH_URL;
  if (!kumaUrl) {
    console.warn("[ingestion-loop] KUMA_PUSH_URL not set: running without push monitor (RULES §V9)");
  }
  console.log(`[ingestion-loop] started interval_seconds=${env.INGESTION_INTERVAL_SECONDS}`);

  await runIngestionLoop({
    runOnce: () => runIngestionOnce(env),
    sleep: abortableSleep,
    pushHeartbeat: kumaUrl
      ? () => pushKumaUp(kumaUrl, env.CF_ACCESS_CLIENT_ID, env.CF_ACCESS_CLIENT_SECRET)
      : undefined,
    intervalMs: env.INGESTION_INTERVAL_SECONDS * 1000,
    signal: controller.signal,
    log: (line) => console.log(line),
  });
}

main().catch((err) => {
  console.error(`[ingestion-loop] fatal error=${err instanceof Error ? err.name : "non_error"}`);
  process.exitCode = 1;
});
