const STALE_FACTOR = 3;
const FAILURE_STREAK_LIMIT = 3;

export interface CronLivenessSource {
  readonly name: string;
  readonly intervalMs: number;
  lastTickAt(): number;
  consecutiveFailures(): number;
}

export interface CronLivenessResult {
  ok: boolean;
  stale: Array<{ name: string; staleMs: number; thresholdMs: number }>;
  failing: Array<{ name: string; failures: number; limit: number }>;
}

/** Checks registered loops without treating an intentionally absent loop as unhealthy. */
export function createCronLivenessCheck(
  sources: readonly CronLivenessSource[],
  now: () => number = Date.now,
): () => CronLivenessResult {
  return () => {
    const at = now();
    const stale = sources
      .map((source) => {
        const thresholdMs = source.intervalMs * STALE_FACTOR;
        return { name: source.name, staleMs: at - source.lastTickAt(), thresholdMs };
      })
      .filter((entry) => entry.staleMs > entry.thresholdMs);
    const failing = sources
      .map((source) => ({
        name: source.name,
        failures: source.consecutiveFailures(),
        limit: FAILURE_STREAK_LIMIT,
      }))
      .filter((entry) => entry.failures >= entry.limit);

    return { ok: stale.length === 0 && failing.length === 0, stale, failing };
  };
}
