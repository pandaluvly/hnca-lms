// =============================================================================
// L3 — TEST BẤT BIẾN: tool của trợ lý CHỈ ĐỌC, trừ đúng HAI tool ghi trong allow-list.
//
// Vì sao: `apps/api/src/modules/assistant/**` không sở hữu bảng nghiệp vụ nào — nó MƯỢN
// `CohortsService`/`SubmissionsService`/`RagQueryService`/`EnrollmentService` của module khác.
// Không có cổng nào khác canh việc một lời gọi GHI lọt vào tool, nên test này đọc mã nguồn.
//
// Tool ghi (`WRITE_TOOL_ALLOWLIST`, `.ai/DC-nop-bai-qua-zalo.md` §2–§3), đều chỉ cho học viên Zalo
// riêng sau khi xác nhận, mỗi tool đi qua ĐÚNG MỘT lời gọi service trong `assistant-submit.tools.ts`:
//  - `nop_bai_bang_anh` (DC phần A) — nộp ảnh đã gửi cho Bé Thông:
//    `submissionsService.submitFromAssistantAttachments(`.
//  - `nop_bai_bang_link` (DC phần C) — nộp link Drive/Docs/Canva/YouTube sau khi server kiểm link
//    (allow-list host, chống SSRF): `submissionsService.submitFromAssistantLink(`. Lý do cần tool
//    ghi riêng: Zalo không cho bot nhận tệp, link là đường nộp bài không phải ảnh duy nhất trong chat.
// Thêm tool ghi thứ ba ⇒ phải sửa allow-list ⇒ test "đúng hai tool ghi" đỏ, buộc người thêm đưa
// quyết định lên DC thay vì lặng lẽ mở rộng.
//
// Canh trên MÃ NGUỒN chạy thật (loại `.spec.ts`/`.test.ts`):
//  1. Lời gọi method trên 4 service chỉ được nằm trong allowlist đọc, hoặc là lời gọi ghi của
//     `WRITE_TOOL_ALLOWLIST` nằm đúng file được khai.
//  2. Cấm mọi `prisma.*.create|update|upsert|delete*`/`$executeRaw` và `$queryRaw` có SQL ghi NGOÀI các file
//     của module được phép ghi: `assistant-usage.repository.ts` (usage tracking),
//     `assistant-turns.repository.ts` (lịch sử hội thoại của chính học viên) — không phải dữ liệu
//     nghiệp vụ. `assistant-sessions.service.ts` KHÔNG được miễn: vẫn bị quét,
//     chỉ đúng lời gọi `this.turns.deletePrivateSession(` (ủy quyền xoá phiên của học viên cho
//     repository), `this.r2.deleteAssistantAttachmentObjects(` (xoá object sau khi repository
//     đã hard-delete phiên, hoặc bù trừ put R2 khi append thất bại), và
//     `this.r2.createPresignedGetUrl(` (ký URL cục bộ, không ghi R2) được bỏ qua — mọi
//     create/delete khác trong file đó vẫn đỏ.
//
// Đọc file bằng fs+regex, không cần DB — chạy được ở mọi máy/job.
// =============================================================================
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ASSISTANT_DIR = join(ROOT, "apps", "api", "src", "modules", "assistant");
const WRITE_ALLOWED_BASENAMES = ["assistant-usage.repository.ts", "assistant-turns.repository.ts"];

/** Lời gọi ủy quyền tới repository mà regex `delete*` bắt nhầm: file → đúng chuỗi lời gọi được bỏ qua. */
const DELEGATED_WRITE_CALLS = {
  "assistant-sessions.service.ts": /\bthis\.(?:turns\.deletePrivateSession|r2\.(?:deleteAssistantAttachmentObjects|createPresignedGetUrl))\s*\(/g,
  "assistant.service.ts": /\bthis\.r2\.deleteAssistantAttachmentObjects\s*\(/g,
};

/** `cohortsService`/`submissionsService`/`ragQueryService`/`enrollmentService` — TÊN THUỘC TÍNH
 * dùng trong `assistant.tools.ts` (`AssistantToolsDeps`), không phải tên class. Method nào KHÔNG
 * nằm trong danh sách bên phải mà xuất hiện sau MỘT trong bốn tên này là vi phạm. */
const SERVICE_METHOD_ALLOWLIST = {
  // `getPastSessionsForStudent`: SELECT buổi đã diễn ra + trạng thái bản ghi cho tool `xem_buoi_da_hoc`, không ghi.
  // `*ForCohort`: cùng truy vấn đọc cho bộ tool nhóm Zalo (actor là lớp, không phải người).
  cohortsService: new Set([
    "getUpcomingSessionsForStudent",
    "getPastSessionsForStudent",
    "getUpcomingSessionsForCohort",
    "getPastSessionsForCohort",
  ]),
  // `findAssistantLinkSubmitReplay`: SELECT bản ghi idempotency đã hoàn tất, không giữ chỗ.
  // `listStaffCohortSubmissions`: đọc hàng đợi chấm cho tool staff `bai_cho_cham`.
  // `listOpenAssignmentsForCohort`: tên + hạn bài đang mở của lớp cho tool nhóm Zalo.
  submissionsService: new Set([
    "getOpenAssignments",
    "findAssistantLinkSubmitReplay",
    "listStaffCohortSubmissions",
    "listOpenAssignmentsForCohort",
  ]),
  // `findAllowedKnowledgeScopes`: SELECT phạm vi tài liệu của học viên (me-knowledge.service.ts), không ghi.
  // `queryCohort*`: tra tài liệu của một lớp đã xác thực (nhóm Zalo, staff), embed + Qdrant, không ghi.
  // `queryAllKnowledgeDocuments`: SELECT mọi khoá/lớp + tra mọi tài liệu kho cho nhân sự, không ghi.
  ragQueryService: new Set([
    "queryKnowledge",
    "queryKnowledgeDocuments",
    "queryAllKnowledgeDocuments",
    "findAllowedKnowledgeScopes",
    "queryCohortKnowledge",
    "queryCohortKnowledgeDocuments",
  ]),
  // Đọc DUY NHẤT để enumerate cohort active cho RAG fan-out (Q1 = A, contract §3) + gắn
  // `cohort_code` cho `xem_bai_tap` — KHÔNG có trong bảng §5 của contract (bảng đó liệt kê 3
  // service chính của 3 tool), thêm ở đây vì cùng bản chất READ, cùng cần canh.
  enrollmentService: new Set(["listActiveEnrollmentCohorts"]),
};

/** Tool ghi được phép — ĐÚNG HAI mục. `file`: basename duy nhất được chứa lời gọi; `service`/`method`:
 * lời gọi ghi mà tool đó dùng. */
const WRITE_TOOL_ALLOWLIST = {
  nop_bai_bang_anh: {
    file: "assistant-submit.tools.ts",
    service: "submissionsService",
    method: "submitFromAssistantAttachments",
    registration: /ZALO_SUBMIT_TOOL_NAMES\.NOP_BAI_BANG_ANH\]/,
  },
  nop_bai_bang_link: {
    file: "assistant-submit.tools.ts",
    service: "submissionsService",
    method: "submitFromAssistantLink",
    registration: /ZALO_SUBMIT_TOOL_NAMES\.NOP_BAI_BANG_LINK\]/,
  },
};

function writeCallFor(service, method) {
  return Object.values(WRITE_TOOL_ALLOWLIST).find((entry) => entry.service === service && entry.method === method);
}

const WRITE_PATTERN = /\.(?:create\w*|update\w*|upsert|delete\w*)\s*\(|\$executeRaw/;
const QUERY_RAW_PATTERN = /\$queryRaw(?:<[^>]*>)?`([\s\S]*?)`/g;
const SQL_WRITE_PATTERN = /\b(?:INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|TRUNCATE)\b/i;

function rawQueriesThatWrite(source) {
  return [...source.matchAll(QUERY_RAW_PATTERN)]
    .filter((match) => SQL_WRITE_PATTERN.test(match[1]))
    .map(() => "$queryRaw (SQL ghi)");
}

function laFileTest(duongDan) {
  return /\.spec\.ts$|\.test\.ts$/.test(duongDan);
}

function timFile(dir, ra = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return ra;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === "dist") continue;
      timFile(p, ra);
    } else if (e.name.endsWith(".ts") && !laFileTest(e.name)) {
      ra.push(p);
    }
  }
  return ra;
}

const CODE_FILES = timFile(ASSISTANT_DIR);

test("quét được file nguồn của apps/api/src/modules/assistant — nếu quá ít thì chính test này hỏng, không phải module rỗng", () => {
  assert.ok(
    CODE_FILES.length >= 5,
    `chỉ thấy ${CODE_FILES.length} file trong ${relative(ROOT, ASSISTANT_DIR)} — đường dẫn sai?`,
  );
});

test("scanner THẤY ĐƯỢC ít nhất 1 lời gọi hợp lệ mỗi service trong allowlist — xác nhận regex đọc đúng assistant.tools.ts, không phải false negative vì 0 lời gọi nào khớp", () => {
  const noiDung = CODE_FILES.map((p) => readFileSync(p, "utf8")).join("\n");
  for (const [service, methods] of Object.entries(SERVICE_METHOD_ALLOWLIST)) {
    const coGoiHopLe = [...methods].some((m) =>
      new RegExp(`\\.${service}\\.${m}\\s*\\(`).test(noiDung),
    );
    assert.ok(coGoiHopLe, `KHÔNG thấy lời gọi hợp lệ nào cho "${service}" trong assistant/** — scanner hỏng hoặc code đã đổi tên?`);
  }
});

test("mọi lần chạm .cohortsService/.submissionsService/.ragQueryService/.enrollmentService.<method> (gọi thẳng hay .bind) chỉ nằm trong allowlist đọc, hoặc là lời gọi ghi đã khai ở đúng file", () => {
  const viPham = [];
  // Bắt mọi lần chạm `.service.method`, không chỉ lời gọi trực tiếp: `.method.bind(...)` gán alias rồi gọi sau.
  const pattern = /\.(cohortsService|submissionsService|ragQueryService|enrollmentService)\.(\w+)\b/g;
  for (const p of CODE_FILES) {
    const noiDung = readFileSync(p, "utf8");
    for (const m of noiDung.matchAll(pattern)) {
      const [, service, method] = m;
      if (SERVICE_METHOD_ALLOWLIST[service]?.has(method)) continue;
      const write = writeCallFor(service, method);
      if (write && p.endsWith(sep + write.file)) continue;
      viPham.push(
        write
          ? `${relative(ROOT, p)}: ${service}.${method}(...) — lời gọi ghi chỉ được nằm trong ${write.file}`
          : `${relative(ROOT, p)}: ${service}.${method}(...) — KHÔNG nằm trong allowlist đọc hay allow-list tool ghi`,
      );
    }
  }
  assert.deepEqual(viPham, [], `Lời gọi service ngoài allowlist đọc (mục 4 §5):\n${viPham.join("\n")}`);
});

test("KHÔNG file nào ngoài hai repository của module chứa prisma write (trừ lời gọi ủy quyền đã khai) (create/update/upsert/delete*/$executeRaw/$queryRaw)", () => {
  const viPham = [];
  for (const p of CODE_FILES) {
    if (WRITE_ALLOWED_BASENAMES.some((name) => p.endsWith(sep + name))) continue;
    const delegated = DELEGATED_WRITE_CALLS[p.split(sep).at(-1)];
    const goc = readFileSync(p, "utf8");
    const noiDung = delegated ? goc.replace(delegated, "") : goc;
    const found = [...(noiDung.match(new RegExp(WRITE_PATTERN, "g")) ?? []), ...rawQueriesThatWrite(noiDung)];
    if (found.length > 0) {
      viPham.push(`${relative(ROOT, p)}: ${found.join(", ")}`);
    }
  }
  assert.deepEqual(viPham, [], `Lời gọi ghi ngoài ${WRITE_ALLOWED_BASENAMES.join(", ")} (mục 4 §5, chỉ đọc):\n${viPham.join("\n")}`);
});

test("sanity — mọi file được miễn trừ THẬT SỰ có write (nếu không thì allowlist đang miễn trừ nhầm file rỗng)", () => {
  for (const basename of WRITE_ALLOWED_BASENAMES) {
    const repoFile = CODE_FILES.find((p) => p.endsWith(sep + basename));
    assert.ok(repoFile, `không tìm thấy ${basename} trong ${relative(ROOT, ASSISTANT_DIR)}`);
    const noiDung = readFileSync(repoFile, "utf8");
    assert.ok(WRITE_PATTERN.test(noiDung), `${basename} không khớp WRITE_PATTERN nào — allowlist miễn trừ file sai?`);
  }
});

test("sanity — lời gọi ủy quyền đã khai THẬT SỰ có trong file (allowlist không mồ côi)", () => {
  for (const [basename, pattern] of Object.entries(DELEGATED_WRITE_CALLS)) {
    const file = CODE_FILES.find((p) => p.endsWith(sep + basename));
    assert.ok(file, `không tìm thấy ${basename}`);
    assert.ok(readFileSync(file, "utf8").match(pattern), `${basename} không còn lời gọi ${pattern} — bỏ khỏi DELEGATED_WRITE_CALLS`);
  }
});

test("đúng HAI tool ghi trong allow-list — thêm tool ghi thứ ba phải qua DC, không sửa lặng lẽ", () => {
  assert.deepEqual(Object.keys(WRITE_TOOL_ALLOWLIST), ["nop_bai_bang_anh", "nop_bai_bang_link"]);
});

test("tool ghi đã khai THẬT SỰ tồn tại: file chứa đúng một lời gọi ghi và đăng ký đúng tên tool", () => {
  for (const [toolName, entry] of Object.entries(WRITE_TOOL_ALLOWLIST)) {
    const file = CODE_FILES.find((p) => p.endsWith(sep + entry.file));
    assert.ok(file, `không tìm thấy ${entry.file}`);
    const noiDung = readFileSync(file, "utf8");
    const calls = noiDung.match(new RegExp(`\\.${entry.service}\\.${entry.method}\\s*\\(`, "g")) ?? [];
    assert.equal(calls.length, 1, `${entry.file} phải có đúng 1 lời gọi ${entry.service}.${entry.method}(`);
    assert.match(noiDung, entry.registration, `${entry.file} không còn đăng ký tool ${toolName}`);
  }
});
