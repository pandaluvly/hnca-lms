import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import type { Pool } from "pg";
import { Registry, collectDefaultMetrics } from "prom-client";
import { createHealthServer, type HealthDeps } from "./health.js";

function fakePool(queryImpl: () => Promise<unknown>) {
  return { query: queryImpl } as unknown as Pool;
}

async function startServer(deps: HealthDeps): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = createHealthServer(deps);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// collectDefaultMetrics() cần được đăng ký để registry có nội dung thật khi
// scrape /metrics — registry rỗng (0 metric đăng ký) khiến test "body không
// rỗng" fail giả (registry.metrics() trả chuỗi rỗng), không phản ánh đúng
// registry thật (shared/metrics.ts luôn gọi collectDefaultMetrics() ngay khi
// tạo). Review round code thật phát hiện (không phải review plan).
const registry = new Registry();
collectDefaultMetrics({ register: registry });

test("healthz: LUÔN 200, kể cả khi pool.query throw (KHÔNG chạm DB — Forbidden #18)", async () => {
  const deps: HealthDeps = {
    pool: fakePool(() => {
      throw new Error("DB không được gọi ở healthz!");
    }),
    schemaGuardOk: true,
    commit: "testsha",
    isShuttingDown: () => false,
    metricsRegistry: registry,
  };
  const { baseUrl, close } = await startServer(deps);
  try {
    const res = await fetch(`${baseUrl}/healthz`);
    assert.equal(res.status, 200);
  } finally {
    await close();
  }
});

test("readyz: 503 khi DB sập (assertConnected trả false qua pool.query throw)", async () => {
  const deps: HealthDeps = {
    pool: fakePool(async () => {
      throw new Error("connection refused");
    }),
    schemaGuardOk: true,
    commit: "testsha",
    isShuttingDown: () => false,
    metricsRegistry: registry,
  };
  const { baseUrl, close } = await startServer(deps);
  try {
    const res = await fetch(`${baseUrl}/readyz`);
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.status, "db_unreachable");
  } finally {
    await close();
  }
});

test("readyz: 200 khi DB sống + schema guard pass + không shutdown", async () => {
  const deps: HealthDeps = {
    pool: fakePool(async () => ({ rows: [{ "?column?": 1 }] })),
    schemaGuardOk: true,
    commit: "testsha",
    isShuttingDown: () => false,
    metricsRegistry: registry,
  };
  const { baseUrl, close } = await startServer(deps);
  try {
    const res = await fetch(`${baseUrl}/readyz`);
    assert.equal(res.status, 200);
  } finally {
    await close();
  }
});

test("WRK-OPS-04: readyz -> 503 khi schema guard chưa pass (bootstrap chưa xong)", async () => {
  const deps: HealthDeps = {
    pool: fakePool(async () => ({ rows: [] })),
    schemaGuardOk: false,
    commit: "testsha",
    isShuttingDown: () => false,
    metricsRegistry: registry,
  };
  const { baseUrl, close } = await startServer(deps);
  try {
    const res = await fetch(`${baseUrl}/readyz`);
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.status, "schema_guard_failed");
  } finally {
    await close();
  }
});

test("WRK-OPS-04: readyz -> 503 NGAY khi đang shutdown, dù DB vẫn sống", async () => {
  const deps: HealthDeps = {
    pool: fakePool(async () => ({ rows: [] })),
    schemaGuardOk: true,
    commit: "testsha",
    isShuttingDown: () => true,
    metricsRegistry: registry,
  };
  const { baseUrl, close } = await startServer(deps);
  try {
    const res = await fetch(`${baseUrl}/readyz`);
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.status, "shutting_down");
  } finally {
    await close();
  }
});

test("WRK-OPS-04: readyz chuyển 200 -> 503 -> 200 theo đúng trạng thái shutdown flag (mô phỏng vòng đời thật)", async () => {
  let shuttingDown = false;
  const deps: HealthDeps = {
    pool: fakePool(async () => ({ rows: [] })),
    schemaGuardOk: true,
    commit: "testsha",
    isShuttingDown: () => shuttingDown,
    metricsRegistry: registry,
  };
  const { baseUrl, close } = await startServer(deps);
  try {
    assert.equal((await fetch(`${baseUrl}/readyz`)).status, 200);
    shuttingDown = true;
    assert.equal((await fetch(`${baseUrl}/readyz`)).status, 503);
    shuttingDown = false;
    assert.equal((await fetch(`${baseUrl}/readyz`)).status, 200);
  } finally {
    await close();
  }
});

test("readyz: 503 poller_unhealthy khi isPollerHealthy() trả false (Phase 1a, §0.5)", async () => {
  const deps: HealthDeps = {
    pool: fakePool(async () => ({ rows: [] })),
    schemaGuardOk: true,
    commit: "testsha",
    isShuttingDown: () => false,
    metricsRegistry: registry,
    isPollerHealthy: () => false,
  };
  const { baseUrl, close } = await startServer(deps);
  try {
    const res = await fetch(`${baseUrl}/readyz`);
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.status, "poller_unhealthy");
  } finally {
    await close();
  }
});

test("readyz: 200 khi isPollerHealthy() trả true", async () => {
  const deps: HealthDeps = {
    pool: fakePool(async () => ({ rows: [] })),
    schemaGuardOk: true,
    commit: "testsha",
    isShuttingDown: () => false,
    metricsRegistry: registry,
    isPollerHealthy: () => true,
  };
  const { baseUrl, close } = await startServer(deps);
  try {
    const res = await fetch(`${baseUrl}/readyz`);
    assert.equal(res.status, 200);
  } finally {
    await close();
  }
});

test("readyz: 200 khi isPollerHealthy KHÔNG được truyền (backward-compat với bootstrap Phase 0)", async () => {
  const deps: HealthDeps = {
    pool: fakePool(async () => ({ rows: [] })),
    schemaGuardOk: true,
    commit: "testsha",
    isShuttingDown: () => false,
    metricsRegistry: registry,
  };
  const { baseUrl, close } = await startServer(deps);
  try {
    const res = await fetch(`${baseUrl}/readyz`);
    assert.equal(res.status, 200);
  } finally {
    await close();
  }
});

test("metrics: trả 200 kèm content-type Prometheus, body không rỗng", async () => {
  const deps: HealthDeps = {
    pool: fakePool(async () => ({ rows: [] })),
    schemaGuardOk: true,
    commit: "testsha",
    isShuttingDown: () => false,
    metricsRegistry: registry,
  };
  const { baseUrl, close } = await startServer(deps);
  try {
    const res = await fetch(`${baseUrl}/metrics`);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get("content-type")?.includes("text/plain"));
    const body = await res.text();
    assert.ok(body.length > 0);
  } finally {
    await close();
  }
});

test("route không tồn tại -> 404", async () => {
  const deps: HealthDeps = {
    pool: fakePool(async () => ({ rows: [] })),
    schemaGuardOk: true,
    commit: "testsha",
    isShuttingDown: () => false,
    metricsRegistry: registry,
  };
  const { baseUrl, close } = await startServer(deps);
  try {
    const res = await fetch(`${baseUrl}/does-not-exist`);
    assert.equal(res.status, 404);
  } finally {
    await close();
  }
});

after(() => {
  registry.clear();
});

// `commit` — thêm 2026-09-09. Trước đó `/healthz` chỉ trả `{status:"ok"}`, nên
// câu "bản nào đang chạy trên prod?" chỉ trả lời được bằng cách mở Coolify UI
// dò Deployments. Ngày 09/09 đúng câu hỏi đó chặn việc xác nhận một lần deploy.
test("healthz: mang `commit` của bản đang chạy — trả lời 'bản nào đang chạy' bằng một lệnh curl", async () => {
  const deps: HealthDeps = {
    pool: fakePool(() => {
      throw new Error("DB không được gọi ở healthz!");
    }),
    schemaGuardOk: true,
    commit: "dbd022e",
    isShuttingDown: () => false,
    metricsRegistry: registry,
  };
  const { baseUrl, close } = await startServer(deps);
  try {
    const res = await fetch(`${baseUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok", commit: "dbd022e" });
  } finally {
    await close();
  }
});

test("readyz: cũng mang `commit` ở nhánh 200 — hai endpoint không được nói hai bản khác nhau", async () => {
  const deps: HealthDeps = {
    pool: fakePool(async () => ({ rows: [{ "?column?": 1 }] })),
    schemaGuardOk: true,
    commit: "dbd022e",
    isShuttingDown: () => false,
    metricsRegistry: registry,
  };
  const { baseUrl, close } = await startServer(deps);
  try {
    const res = await fetch(`${baseUrl}/readyz`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok", commit: "dbd022e" });
  } finally {
    await close();
  }
});

test("readyz: ĐỦ CẢ BỐN nhánh 503 mang `commit` — lúc đỏ mới là lúc cần biết bản nào", async () => {
  // Reviewer bắt 2026-09-09: bản đầu chỉ gắn `commit` vào nhánh 200, tức mất
  // dấu vết đúng lúc cần nó nhất. Chấm ĐỦ CẢ BỐN nhánh 503 — mỗi nhánh hỏng
  // được độc lập nên bỏ nhánh nào cũng là để hở đúng nhánh đó.
  const dungBoThuong: HealthDeps = {
    pool: fakePool(async () => ({ rows: [] })),
    schemaGuardOk: true,
    commit: "dbd022e",
    isShuttingDown: () => true,
    metricsRegistry: registry,
  };
  {
    const { baseUrl, close } = await startServer(dungBoThuong);
    try {
      const res = await fetch(`${baseUrl}/readyz`);
      assert.equal(res.status, 503);
      assert.deepEqual(await res.json(), { status: "shutting_down", commit: "dbd022e" });
    } finally {
      await close();
    }
  }

  const schemaHong: HealthDeps = {
    pool: fakePool(async () => ({ rows: [] })),
    schemaGuardOk: false,
    commit: "dbd022e",
    isShuttingDown: () => false,
    metricsRegistry: registry,
  };
  {
    const { baseUrl, close } = await startServer(schemaHong);
    try {
      const res = await fetch(`${baseUrl}/readyz`);
      assert.equal(res.status, 503);
      assert.deepEqual(await res.json(), { status: "schema_guard_failed", commit: "dbd022e" });
    } finally {
      await close();
    }
  }

  // Hai nhánh dưới đây thiếu ở bản đầu của chính test này (reviewer bắt ở vòng
  // 2): một test mang tên "các nhánh 503" mà bỏ nửa số nhánh thì không phân
  // biệt được bản đúng với bản hở đúng hai nhánh nó không chấm.
  const pollerHong: HealthDeps = {
    pool: fakePool(async () => ({ rows: [] })),
    schemaGuardOk: true,
    commit: "dbd022e",
    isShuttingDown: () => false,
    metricsRegistry: registry,
    isPollerHealthy: () => false,
  };
  {
    const { baseUrl, close } = await startServer(pollerHong);
    try {
      const res = await fetch(`${baseUrl}/readyz`);
      assert.equal(res.status, 503);
      assert.deepEqual(await res.json(), { status: "poller_unhealthy", commit: "dbd022e" });
    } finally {
      await close();
    }
  }

  const dbSap: HealthDeps = {
    pool: fakePool(() => {
      throw new Error("DB sập");
    }),
    schemaGuardOk: true,
    commit: "dbd022e",
    isShuttingDown: () => false,
    metricsRegistry: registry,
  };
  {
    const { baseUrl, close } = await startServer(dbSap);
    try {
      const res = await fetch(`${baseUrl}/readyz`);
      assert.equal(res.status, 503);
      assert.deepEqual(await res.json(), { status: "db_unreachable", commit: "dbd022e" });
    } finally {
      await close();
    }
  }
});
