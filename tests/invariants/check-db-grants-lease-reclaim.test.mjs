// =============================================================================
// L3 — TEST BẤT BIẾN: `scripts/check-db-grants.mjs` thấy được cron lease-reclaim ghép SQL động.
//
// Cron `*_lease_reclaim` ghép `UPDATE ${schema}.${table} SET ${statusColumn} = …` từ `LEASE_RECLAIM_JOBS`, nên bộ quét
// SQL viết thẳng không thấy. Script có `docLeaseReclaim` đọc mảng cấu hình + mẫu SQL; test này chứng minh nó ĐỎ khi:
//   - mẫu SQL ghi thêm một cột mà file grants chưa cho UPDATE (payment_provider_events khai UPDATE theo cột);
//   - mẫu SQL đọc thêm một cột (WHERE) mà file grants chưa cho SELECT;
//   - file grants thiếu một cột cron cần (SELECT hoặc UPDATE);
//   - mảng/mẫu bị đổi tên hoặc thêm nội suy lạ — script không được im lặng bỏ qua cron;
//   - có call site mới của `renewLease`/`assertLeaseHeld` (ghép tên bảng từ tham số).
// và XANH khi cây nguyên vẹn. Mỗi ca chạy script THẬT trên một bản sao cây nguồn đã bị phá cố ý, không chạm cây gốc.
// Không cần DB.
// =============================================================================
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const REPOSITORY = "apps/worker/src/modules/reconciliation/lease-reclaim.repository.ts";
const CONFIG = "apps/worker/src/config/constants.ts";
const GRANTS = "db/grants/hnca_worker_user.sql";
const ZOOM_WEBHOOK_REPOSITORY = "apps/worker/src/modules/zoom-webhook/zoom-webhook.repository.ts";

/** Bản sao tối thiểu của cây nguồn mà script đọc: chính script, file grants, mã worker và `packages/*\/src`. */
function dungBanSao() {
  const goc = mkdtempSync(join(tmpdir(), "check-db-grants-"));
  mkdirSync(join(goc, "scripts"), { recursive: true });
  cpSync(join(ROOT, "scripts/check-db-grants.mjs"), join(goc, "scripts/check-db-grants.mjs"));
  cpSync(join(ROOT, "db/grants"), join(goc, "db/grants"), { recursive: true });
  const boNodeModules = { recursive: true, filter: (nguon) => !/[/\\](node_modules|dist)([/\\]|$)/.test(nguon) };
  cpSync(join(ROOT, "apps/worker/src"), join(goc, "apps/worker/src"), boNodeModules);
  for (const goi of readdirSync(join(ROOT, "packages"), { withFileTypes: true })) {
    if (goi.isDirectory()) cpSync(join(ROOT, "packages", goi.name, "src"), join(goc, "packages", goi.name, "src"), boNodeModules);
  }
  return goc;
}

function sua(goc, duongDan, tu, thanh) {
  const file = join(goc, duongDan);
  const noiDung = readFileSync(file, "utf8");
  assert.ok(noiDung.includes(tu), `ca phá cố ý không áp được: không thấy ${JSON.stringify(tu)} trong ${duongDan}`);
  writeFileSync(file, noiDung.replace(tu, thanh));
}

function chay(goc) {
  const ket = spawnSync(process.execPath, ["scripts/check-db-grants.mjs"], { cwd: goc, encoding: "utf8" });
  return { ma: ket.status, ra: `${ket.stdout}\n${ket.stderr}` };
}

async function voiBanSao(fn) {
  const goc = dungBanSao();
  try {
    return await fn(goc);
  } finally {
    rmSync(goc, { recursive: true, force: true });
  }
}

test("cây nguyên vẹn: script xanh", async () => {
  await voiBanSao((goc) => {
    const { ma, ra } = chay(goc);
    assert.equal(ma, 0, ra);
  });
});

test("mẫu SQL lease-reclaim ghi thêm cột `attempts`: payment_provider_events (UPDATE theo cột) đỏ", async () => {
  await voiBanSao((goc) => {
    sua(goc, REPOSITORY, "lease_token = NULL,", "lease_token = NULL,\n            attempts = 0,");
    const { ma, ra } = chay(goc);
    assert.equal(ma, 1, ra);
    assert.match(ra, /dang_ky\.payment_provider_events cột attempts bị UPDATE nhưng chưa khai GRANT UPDATE \(attempts\)/);
  });
});

test("mẫu SQL lease-reclaim đọc thêm cột `attempts` ở WHERE: kiểm SELECT theo cột đỏ", async () => {
  await voiBanSao((goc) => {
    sua(goc, REPOSITORY, "AND lease_expires_at < now()", "AND lease_expires_at < now()\n        AND attempts >= 0");
    const { ma, ra } = chay(goc);
    assert.equal(ma, 1, ra);
    assert.match(ra, /dang_ky\.payment_provider_events cột attempts bị đọc nhưng chưa khai GRANT SELECT \(attempts\)/);
  });
});

test("file grants thiếu `lease_expires_at` ở SELECT: đỏ", async () => {
  await voiBanSao((goc) => {
    sua(goc, GRANTS, "GRANT SELECT (id, processing_status, lease_expires_at) ON dang_ky.payment_provider_events", "GRANT SELECT (id, processing_status) ON dang_ky.payment_provider_events");
    const { ma, ra } = chay(goc);
    assert.equal(ma, 1, ra);
    assert.match(ra, /dang_ky\.payment_provider_events cột lease_expires_at bị đọc nhưng chưa khai GRANT SELECT/);
  });
});

test("file grants thiếu `lease_token` ở UPDATE: đỏ", async () => {
  await voiBanSao((goc) => {
    sua(goc, GRANTS, "GRANT UPDATE (processing_status, lease_token, lease_expires_at) ON dang_ky.payment_provider_events", "GRANT UPDATE (processing_status, lease_expires_at) ON dang_ky.payment_provider_events");
    const { ma, ra } = chay(goc);
    assert.equal(ma, 1, ra);
    assert.match(ra, /dang_ky\.payment_provider_events cột lease_token bị UPDATE nhưng chưa khai GRANT UPDATE \(lease_token\)/);
  });
});

test("file grants bỏ hẳn quyền UPDATE của payment_provider_events: đỏ ở kiểm 1 dù cron ghép tên bảng động", async () => {
  await voiBanSao((goc) => {
    sua(goc, GRANTS, "GRANT UPDATE (processing_status, lease_token, lease_expires_at) ON dang_ky.payment_provider_events TO hnca_worker_user;", "");
    const { ma, ra } = chay(goc);
    assert.equal(ma, 1, ra);
    assert.match(ra, /dang_ky\.payment_provider_events cần UPDATE — code ghi ở: apps\/worker\/src\/modules\/reconciliation\/lease-reclaim\.repository\.ts/);
  });
});

test("đổi tên LEASE_RECLAIM_JOBS: script đỏ chứ không im lặng bỏ qua cron", async () => {
  await voiBanSao((goc) => {
    sua(goc, CONFIG, "export const LEASE_RECLAIM_JOBS = [", "export const LEASE_JOBS_RENAMED = [");
    const { ma, ra } = chay(goc);
    assert.equal(ma, 1, ra);
    assert.match(ra, /Không đọc được cơ chế SQL ghép động[\s\S]*LEASE_RECLAIM_JOBS/);
  });
});

test("mẫu SQL lease-reclaim thêm nội suy lạ: script đỏ", async () => {
  await voiBanSao((goc) => {
    sua(goc, REPOSITORY, "lease_token = NULL,", "lease_token = NULL,\n            attempts = ${config.intervalMs},");
    const { ma, ra } = chay(goc);
    assert.equal(ma, 1, ra);
    assert.match(ra, /nội suy chưa mô hình hoá/);
  });
});

test("call site mới của renewLease: script đỏ vì không thấy bảng/cột helper chạm", async () => {
  await voiBanSao((goc) => {
    writeFileSync(
      join(goc, "apps/worker/src/modules/reconciliation/dung-renew.ts"),
      'import { renewLease } from "../../runtime/lease.js";\nexport const f = (c: never) => renewLease(c, "payment_provider_events", 1, "t", 300, "dang_ky");\n',
    );
    const { ma, ra } = chay(goc);
    assert.equal(ma, 1, ra);
    assert.match(ra, /dung-renew\.ts gọi renewLease\/assertLeaseHeld/);
  });
});

test("INSERT thêm cột ngoài tập đã khai theo cột (zoom_participant_intervals): đỏ", async () => {
  await voiBanSao((goc) => {
    sua(
      goc,
      ZOOM_WEBHOOK_REPOSITORY,
      "(cohort_session_id, meeting_uuid, enrollment_id, registrant_id, participant_key, display_name, join_at, source)",
      "(cohort_session_id, meeting_uuid, enrollment_id, registrant_id, participant_key, display_name, join_at, source, assigned_by)",
    );
    const { ma, ra } = chay(goc);
    assert.equal(ma, 1, ra);
    assert.match(ra, /lop_hoc\.zoom_participant_intervals cột assigned_by bị INSERT nhưng chưa khai GRANT INSERT \(assigned_by\)/);
  });
});

test("INSERT không nêu danh sách cột (zoom_participant_intervals): đỏ", async () => {
  await voiBanSao((goc) => {
    sua(
      goc,
      ZOOM_WEBHOOK_REPOSITORY,
      "(cohort_session_id, meeting_uuid, enrollment_id, registrant_id, participant_key, display_name, join_at, source)\n     VALUES",
      "\n     VALUES",
    );
    const { ma, ra } = chay(goc);
    assert.equal(ma, 1, ra);
    assert.match(ra, /lop_hoc\.zoom_participant_intervals: không đọc được danh sách cột của một câu INSERT/);
  });
});
