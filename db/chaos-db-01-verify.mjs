// CHAOS-DB-01 (`docs/spec/10. SPEC-testing.md §9`) — lớp INFRA-RAW: xác nhận tầng
// network thấp nhất (TCP tới Postgres) THẬT SỰ chết sau `docker stop`, không
// treo/không trả kết quả giả.
//
// SỬA (review độc lập vòng 4, `mcp__fleet__review_diff`): bản trước ghi
// "chạy qua cùng driver `pg` bên dưới Prisma" — SAI. `apps/api` dùng
// `@prisma/client` mặc định (query engine riêng của Prisma, KHÔNG dùng thư
// viện npm `pg` — xác nhận qua `grep` `apps/api/package.json`: không có
// dependency `pg`/`@prisma/adapter-pg`/driver adapter nào). Script này dùng
// `pg` chỉ vì cần MỘT client Postgres node-native đơn giản để đo tầng TCP —
// KHÔNG phải để mô phỏng đúng driver Prisma dùng thật.
//
// Do đó lớp này CHỈ chứng minh "Postgres thật đã chết ở tầng network" — TỰ
// NÓ KHÔNG chứng minh `GET /health/ready` của `hnca-api` trả 503 (route đó
// gọi qua Prisma query engine, không qua script này). Lớp chứng minh đúng
// điều đó là lớp INFRA-HTTP mới (`.github/workflows/ci.yml`, step curl
// `/health/ready` trước/sau `docker stop`) — 2 lớp bổ sung nhau:
//   - INFRA-RAW (script này): Postgres tầng TCP đã chết chưa.
//   - INFRA-HTTP (curl trong CI): `hnca-api` thật, đang chạy, có phản ứng
//     ĐÚNG (503, không treo/không giả 200) khi Postgres chết hay không —
//     đây mới là kịch bản `CHAOS-DB-01` đã khai báo ở §9 ("GET /health/ready
//     → 503").
//
// Chạy trong CI (`.github/workflows/ci.yml`, job `api`, LUÔN đặt SAU bước
// `test`/`build`/khởi động `hnca-api` — sau khi cắt, Postgres của job không
// sống lại, mọi step phía sau KHÔNG được cần Postgres nữa):
//   1. `node db/chaos-db-01-verify.mjs expect-ok`   (TRƯỚC khi docker stop)
//   2. `docker stop <container postgres>`
//   3. `node db/chaos-db-01-verify.mjs expect-fail` (SAU khi docker stop)
//
// Khác `health.controller.spec.ts` (unit test, MOCK `$queryRaw` reject) —
// đây (cộng lớp INFRA-HTTP) là bản automation hoá đúng nghĩa "Chaos" (§9):
// lỗi hạ tầng THẬT, không phải lỗi logic giả lập. 3 lớp (UNIT/INFRA-RAW/
// INFRA-HTTP) bổ sung nhau, không lớp nào thay thế lớp khác.
import { Client } from "pg";

const mode = process.argv[2];
if (mode !== "expect-ok" && mode !== "expect-fail") {
  console.error("Usage: node db/chaos-db-01-verify.mjs <expect-ok|expect-fail>");
  process.exit(2);
}

const client = new Client({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 5000,
});

let queryOk = false;
let lastError;
try {
  await client.connect();
  await client.query("SELECT 1");
  queryOk = true;
} catch (err) {
  lastError = err;
} finally {
  try {
    await client.end();
  } catch {
    // Postgres đã chết (mode expect-fail) -> end() cũng có thể lỗi, bỏ qua.
  }
}

if (mode === "expect-ok") {
  if (!queryOk) {
    console.error(
      `CHAOS-DB-01 setup FAIL: SELECT 1 phải thành công TRƯỚC khi cắt Postgres, nhưng lỗi: ${lastError?.message}`,
    );
    process.exit(1);
  }
  console.log("CHAOS-DB-01 (expect-ok): PASS — Postgres còn sống trước khi cắt.");
  process.exit(0);
}

// mode === "expect-fail"
if (queryOk) {
  console.error(
    "CHAOS-DB-01 FAIL: SELECT 1 vẫn thành công dù Postgres đã bị dừng — fail-closed KHÔNG hoạt động, đây là bug thật (nguy hiểm hơn cả việc test tự fail).",
  );
  process.exit(1);
}
console.log(
  `CHAOS-DB-01 (expect-fail): PASS — SELECT 1 fail rõ ràng đúng như kỳ vọng sau khi cắt Postgres (${lastError?.message}).`,
);
process.exit(0);
