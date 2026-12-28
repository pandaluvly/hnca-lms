// 3 endpoint đúng §3.4. `/healthz` TUYỆT ĐỐI không chạm DB (Forbidden #18 —
// "DB chậm ≠ worker chết"; để liveness phụ thuộc DB gây restart loop đúng lúc
// hệ thống tải nặng nhất). `/readyz` PHẢI chạm DB thật, live mỗi request (có
// timeout ngắn) — khác bootstrap-time cache, đúng theo review kế hoạch
// (`.ai/PLAN-worker-phase0.md` §3, sửa blocker #1 vòng review đầu).

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Pool } from "pg";
import type { Registry } from "prom-client";
import { assertConnected } from "../db/pool.js";

export interface HealthDeps {
  pool: Pool;
  /** Kết quả schema guard lúc bootstrap (§3.1 bước 3) — cố định trong vòng đời process. */
  schemaGuardOk: boolean;
  /**
   * Commit của bản đang chạy (`env.SOURCE_COMMIT`, nung vào image lúc build).
   * `curl` trả lời được "bản nào đang chạy" — không phải mở Coolify UI.
   * `"unknown"` nghĩa là đường truyền commit đang đứt.
   *
   * Đi kèm **MỌI câu trả lời có thân JSON** — 200, cả 4 nhánh 503, và nhánh
   * 500 của handler. Lúc endpoint đỏ chính là lúc cần biết bản nào đang đỏ
   * (reviewer bắt 2026-09-09: bản đầu chỉ gắn vào nhánh 200, tức mất dấu vết
   * đúng lúc cần nó nhất; vòng sau còn sót nhánh 500).
   * Ngoại lệ DUY NHẤT: 404 — nó `res.end()` không thân, cố ý giữ nguyên.
   */
  commit: string;
  isShuttingDown(): boolean;
  metricsRegistry: Registry;
  readyTimeoutMs?: number;
  /**
   * MỚI (Phase 1a, §0.5 PLAN-worker-phase1a.md v2) — optional để không phá
   * bootstrap hiện tại nếu không truyền (mặc định coi như healthy). Poller
   * đầu tiên (`n8n_dispatcher`) wire hàm này từ `onLoopError()` — không còn
   * là no-op, đúng nghĩa vụ bắt buộc để lại từ `poller.ts` Phase 0/v2.
   */
  isPollerHealthy?(): boolean;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function handleRequest(req: IncomingMessage, res: ServerResponse, deps: HealthDeps, readyTimeoutMs: number): Promise<void> {
  if (req.url === "/healthz") {
    // Forbidden #18: KHÔNG chạm DB. Process còn sống -> luôn 200.
    // `commit` là hằng chuỗi đọc từ closure — không I/O, không phá luật trên.
    sendJson(res, 200, { status: "ok", commit: deps.commit });
    return;
  }

  if (req.url === "/readyz") {
    if (deps.isShuttingDown()) {
      sendJson(res, 503, { status: "shutting_down", commit: deps.commit });
      return;
    }
    if (!deps.schemaGuardOk) {
      sendJson(res, 503, { status: "schema_guard_failed", commit: deps.commit });
      return;
    }
    if (deps.isPollerHealthy && !deps.isPollerHealthy()) {
      sendJson(res, 503, { status: "poller_unhealthy", commit: deps.commit });
      return;
    }
    const dbOk = await assertConnected(deps.pool, readyTimeoutMs);
    if (!dbOk) {
      sendJson(res, 503, { status: "db_unreachable", commit: deps.commit });
      return;
    }
    sendJson(res, 200, { status: "ok", commit: deps.commit });
    return;
  }

  if (req.url === "/metrics") {
    res.writeHead(200, { "content-type": deps.metricsRegistry.contentType });
    res.end(await deps.metricsRegistry.metrics());
    return;
  }

  res.writeHead(404);
  res.end();
}

export function createHealthServer(deps: HealthDeps): Server {
  const readyTimeoutMs = deps.readyTimeoutMs ?? 2_000;

  return createServer((req, res) => {
    void handleRequest(req, res, deps, readyTimeoutMs).catch((err) => {
      // Không để lỗi handler làm treo request/crash process phục vụ health check.
      if (!res.headersSent) {
        sendJson(res, 500, {
          status: "error",
          commit: deps.commit,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    });
  });
}
