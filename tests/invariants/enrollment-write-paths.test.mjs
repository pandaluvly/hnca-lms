// =============================================================================
// L3 — TEST BẤT BIẾN: chỉ BA đường tạo/mở lại ghi danh trong `apps/api`.
//
// Vì sao: điều kiện "lớp phải có link nhóm Zalo" (`COHORT_MISSING_ZALO_GROUP`) được kiểm ở tầng
// ứng dụng, trên từng đường ghi (`.ai/DC-email-vao-hoc-va-lien-ket-zalo.md` §2). Một đường ghi danh
// thứ ba (vd tool MCP/trợ lý tạo ghi danh) sẽ đi vòng qua điều kiện đó mà không test nào đỏ. Test
// này buộc người thêm đường mới phải sửa allow-list dưới đây, tức là phải quyết định có kiểm link
// nhóm hay không.
//
// Ba đường hiện có:
//  - admin `POST /v1/enrollments` ⇒ `EnrollmentService.createEnrollment` (kiểm link nhóm);
//  - admin `POST /v1/cohorts/:cohortId/enrollments/existing-user` ⇒ `EnrollmentService.assignExistingUser`
//    (gán học viên có sẵn: INSERT ghi danh mới hoặc UPDATE mở lại về `active`; kiểm link nhóm, KHÔNG
//    gọi `provisionStudent` vì không tạo/sửa hồ sơ);
//  - đơn website đã thanh toán ⇒ `WebsiteOrdersService` (lớp chưa mở đã bị giữ `cohort_not_enrollable`).
//
// Đường thứ tư không tạo ghi danh mà rút ghi danh: admin `POST /v1/enrollments/:id/withdraw` ⇒
// `EnrollmentService.withdrawEnrollment` là nơi DUY NHẤT gọi CAS `SET status = 'withdrawn'`, câu SQL
// chỉ nằm ở repository enrollment.
//
// Canh trên mã nguồn chạy thật (bỏ `.spec.ts`): lời gọi `provisionStudent(` và câu ghi
// `lop_hoc.enrollments` (`INSERT INTO lop_hoc.enrollments`, `prisma.enrollment.create*|upsert`,
// `UPDATE lop_hoc.enrollments SET status = 'active'`, `UPDATE lop_hoc.enrollments SET status = 'withdrawn'`).
// =============================================================================
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const API_SRC = join(ROOT, "apps", "api", "src");

const PROVISION_CALLERS = [
  "modules/enrollment/enrollment.service.ts",
  "modules/website-orders/website-orders.service.ts",
];
const ENROLLMENT_WRITERS = [
  "modules/enrollment/enrollment.repository.ts",
  "modules/website-orders/website-orders.repository.ts",
];

const PROVISION_CALL = /\.provisionStudent\s*\(/;
const ENROLLMENT_INSERT = /INSERT\s+INTO\s+lop_hoc\.enrollments\b|\.enrollment\.(?:create|createMany|upsert)\s*\(/i;
// Đường đưa một ghi danh về `active` bằng SQL thô: chỉ repository của module enrollment được có.
const ENROLLMENT_ACTIVATE = /UPDATE\s+lop_hoc\.enrollments\s+SET\s+status\s*=\s*'active'/i;
const ENROLLMENT_ACTIVATORS = ["modules/enrollment/enrollment.repository.ts"];
// Đường đưa một ghi danh sang `withdrawn` bằng SQL thô: chỉ repository của module enrollment được có.
const ENROLLMENT_WITHDRAW = /UPDATE\s+lop_hoc\.enrollments\s+SET\s+status\s*=\s*'withdrawn'/i;
const ENROLLMENT_WITHDRAWERS = ["modules/enrollment/enrollment.repository.ts"];

function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".spec.ts")) out.push(path);
  }
  return out;
}

function filesMatching(pattern) {
  return sourceFiles(API_SRC)
    .filter((file) => pattern.test(readFileSync(file, "utf8")))
    .map((file) => relative(API_SRC, file).split(sep).join("/"))
    .sort();
}

test("chỉ hai service gọi provisionStudent (đường tạo học viên + ghi danh)", () => {
  assert.deepEqual(filesMatching(PROVISION_CALL), [...PROVISION_CALLERS].sort());
});

test("chỉ hai repository ghi vào lop_hoc.enrollments", () => {
  assert.deepEqual(filesMatching(ENROLLMENT_INSERT), [...ENROLLMENT_WRITERS].sort());
});

test("chỉ repository enrollment đưa ghi danh về active bằng UPDATE thô", () => {
  assert.deepEqual(filesMatching(ENROLLMENT_ACTIVATE), [...ENROLLMENT_ACTIVATORS].sort());
});

test("chỉ repository enrollment rút ghi danh bằng UPDATE thô", () => {
  assert.deepEqual(filesMatching(ENROLLMENT_WITHDRAW), [...ENROLLMENT_WITHDRAWERS].sort());
});

const SERVICE = "modules/enrollment/enrollment.service.ts";

function methodBody(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `không tìm thấy ${signature}`);
  // Thân method kết thúc ở method kế tiếp cùng cấp thụt lề (hai khoảng trắng + từ khoá khai báo).
  const rest = source.slice(start + signature.length);
  const next = rest.search(/\n {2}(?:private |async |\/\*\*)/);
  return source.slice(start, next < 0 ? source.length : start + signature.length + next);
}

test("khoá cohort + kiểm link nhóm Zalo nằm trong một hàm chung, hai đường admin đều gọi nó", () => {
  const source = readFileSync(join(API_SRC, SERVICE), "utf8");
  const lockBody = methodBody(source, "private async lockEnrollableCohort(");
  const lock = lockBody.indexOf(".lockCohortForUpdate(");
  const gate = lockBody.indexOf("COHORT_MISSING_ZALO_GROUP");
  assert.ok(lock >= 0 && gate > lock, "lockEnrollableCohort phải khoá cohort rồi mới kiểm COHORT_MISSING_ZALO_GROUP");

  const create = methodBody(source, "async createEnrollment(");
  const assign = methodBody(source, "async assignExistingUser(");
  for (const [name, body] of [["createEnrollment", create], ["assignExistingUser", assign]]) {
    assert.ok(body.includes("this.lockEnrollableCohort("), `${name} phải gọi lockEnrollableCohort`);
  }
  assert.ok(
    create.indexOf("this.lockEnrollableCohort(") < create.indexOf(".provisionStudent("),
    "createEnrollment phải khoá cohort + kiểm link nhóm trước provisionStudent",
  );
});

test("assignExistingUser không tạo/sửa hồ sơ: không gọi provisionStudent, và khoá + kiểm lớp trước mọi lệnh ghi", () => {
  const source = readFileSync(join(API_SRC, SERVICE), "utf8");
  const assign = methodBody(source, "async assignExistingUser(");
  assert.ok(!assign.includes("provisionStudent"), "assignExistingUser không được gọi provisionStudent");
  const lock = assign.indexOf("this.lockEnrollableCohort(");
  for (const write of [".createEnrollment(", ".reopenEnrollmentCas("]) {
    const at = assign.indexOf(write);
    assert.ok(at >= 0 && lock >= 0 && lock < at, `lockEnrollableCohort phải đứng trước ${write}`);
  }
});

test("chỉ hai method của EnrollmentService ghi ghi danh mới qua repository (createEnrollment, assignExistingUser)", () => {
  const source = readFileSync(join(API_SRC, SERVICE), "utf8");
  const callers = ["async createEnrollment(", "async assignExistingUser("].filter((sig) =>
    methodBody(source, sig).includes("this.enrollmentRepo.createEnrollment("),
  );
  assert.deepEqual(callers, ["async createEnrollment(", "async assignExistingUser("]);
  assert.equal(source.split("this.enrollmentRepo.createEnrollment(").length - 1, 2, "có đường thứ ba ghi ghi danh mới trong EnrollmentService");
});

test("chỉ EnrollmentService.withdrawEnrollment gọi CAS rút ghi danh, và khoá dòng trước khi CAS", () => {
  const source = readFileSync(join(API_SRC, SERVICE), "utf8");
  assert.equal(source.split("this.enrollmentRepo.withdrawEnrollmentCas(").length - 1, 1, "CAS rút ghi danh bị gọi ngoài một chỗ");
  const withdraw = methodBody(source, "async withdrawEnrollment(");
  const lock = withdraw.indexOf("this.enrollmentRepo.lockEnrollmentForWithdraw(");
  const cas = withdraw.indexOf("this.enrollmentRepo.withdrawEnrollmentCas(");
  assert.ok(lock >= 0 && cas > lock, "withdrawEnrollment phải khoá dòng ghi danh rồi mới CAS");
  assert.ok(withdraw.includes('eventType: "enrollment.withdrawn"'), "withdrawEnrollment phải phát enrollment.withdrawn");
});
