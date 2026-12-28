// =============================================================================
// L3 — TEST BẤT BIẾN: không route nào vô chủ.
//
// Vì sao chính bất biến này: cụm FAIL "auth / phân quyền" đứng thứ hai của hnca —
// **109/325 lượt** (panda-os `docs/research/review-fail-clusters-2026-09.md` §3). Dạng lọt
// nguy hiểm nhất không phải guard viết sai, mà là **controller MỚI quên gắn guard**: code
// chạy, test xanh, review có thể không để ý, và route đứng trần ra internet.
//
// Test đọc THẲNG mã nguồn nên bắt được file mới thêm sau này. Chạy bằng `node --test`,
// không cần jest/prisma/DB.
// =============================================================================
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { PUBLIC_ROUTES } from './lib/public-routes-allowlist.mjs';
import { quetPublicTrongFile } from './lib/public-routes-scan.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const API_SRC = join(ROOT, 'apps', 'api', 'src');

/**
 * Controller được phép KHÔNG có `@UseGuards` cấp class — DANH SÁCH ĐÓNG, mỗi dòng một lý do.
 *
 * CỐ Ý không suy ra danh sách này từ code (kiểu "controller nào không có guard thì coi như
 * được miễn"): làm thế thì rule tự miễn cho mọi vi phạm và vĩnh viễn xanh — đúng cái bẫy
 * "rào câm" đã hạ pilot hr-saas 3 lần. Thêm dòng vào đây là một quyết định an ninh, phải
 * đi qua diff và có người đọc.
 */
const MIEN_TRU = new Map([
  [
    'modules/health/health.controller.ts',
    'health check: /health/live, /health/ready, /health/outbox — hạ tầng phải gọi được khi ' +
      'chưa/không có session; chính nó là thứ báo hệ thống còn sống (SPEC-deployment).',
  ],
  [
    'modules/assistant/assistant-health.controller.ts',
    'health check: /health/assistant — Kuma gọi không có session để canh Bé Thông (SPEC-deployment ' +
      '§6.2); chỉ trả cờ khoẻ và số đếm, lời gọi thử model có cache nên gọi nhiều không tốn thêm.',
  ],
]);

/**
 * Bỏ comment trước khi soi decorator. Repo này viết nguyên văn `@UseGuards(...)` trong văn
 * xuôi rất nhiều (chính các file controller cũng thế), nên đọc thô sẽ coi một controller có
 * header comment nhắc tới guard là "đã có guard" — rào câm (reviewer bắt 2026-09-15).
 */
function boComment(src) {
  return src
    // GIỮ NGUYÊN SỐ DÒNG: thay ký tự bằng khoảng trắng chứ không xoá. Xoá thẳng làm
    // `sachLines` lệch dòng so với `lines`, và nhánh @Public() đối chiếu theo chỉ số dòng
    // sẽ bỏ qua mọi route nằm sau một JSDoc nhiều dòng ⇒ rào câm (reviewer bắt 2026-09-15).
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');  // // ... (giữ 'http://' nhờ [^:])
}

function timFile(dir, duoi, ra = []) {
  for (const ten of readdirSync(dir)) {
    const p = join(dir, ten);
    if (statSync(p).isDirectory()) {
      if (ten === 'node_modules' || ten === 'dist' || ten === 'generated') continue;
      timFile(p, duoi, ra);
    } else if (ten.endsWith(duoi)) ra.push(p);
  }
  return ra;
}

const controllers = timFile(API_SRC, '.controller.ts').filter((p) => !p.endsWith('.spec.ts'));

test('quét được controller — nếu 0 file thì chính test này hỏng, không phải repo sạch', () => {
  assert.ok(
    controllers.length >= 10,
    `chỉ thấy ${controllers.length} controller trong apps/api/src — đường dẫn hoặc bộ lọc sai?`,
  );
});

test('MỌI controller phải có @UseGuards cấp class (trừ danh sách miễn trừ có lý do)', () => {
  const vo_chu = [];
  for (const p of controllers) {
    const rel = relative(API_SRC, p);
    const src = boComment(readFileSync(p, 'utf8'));
    // Guard cấp class = @UseGuards(...) đứng TRƯỚC `export class`, không phải trong thân
    // method. Cắt ở `export class` để không tính nhầm @UseGuards gắn lẻ cho một route.
    const dauClass = src.indexOf('export class');
    const phanDau = dauClass === -1 ? src : src.slice(0, dauClass);
    if (/@UseGuards\s*\(/.test(phanDau)) continue;
    if (MIEN_TRU.has(rel)) continue;
    vo_chu.push(rel);
  }
  assert.deepEqual(
    vo_chu,
    [],
    'controller KHÔNG có guard cấp class và cũng không nằm trong danh sách miễn trừ: ' +
      JSON.stringify(vo_chu) +
      ' — gắn @UseGuards, hoặc thêm vào MIEN_TRU kèm lý do thật.',
  );
});

test('danh sách miễn trừ không được mục ruỗng: mỗi dòng phải trỏ tới file có thật + có lý do', () => {
  for (const [rel, lyDo] of MIEN_TRU) {
    const p = join(API_SRC, rel);
    assert.doesNotThrow(
      () => readFileSync(p, 'utf8'),
      `miễn trừ trỏ tới file không tồn tại: ${rel} — dọn danh sách, đừng để rác tích lại.`,
    );
    assert.ok(lyDo && lyDo.length > 30, `miễn trừ ${rel} phải có lý do cụ thể, không phải một chữ.`);
  }
});

test('@Public() chỉ được dùng ở route có ghi chú lý do ngay trên nó', () => {
  const thieu = [];
  for (const p of controllers) {
    const raw = readFileSync(p, 'utf8');
    const lines = raw.split('\n');
    const sachLines = boComment(raw).split('\n');
    lines.forEach((l, i) => {
      // Chỉ tính @Public() THẬT trong code: dòng tương ứng sau khi bỏ comment phải còn nó.
      if (!/^\s*@Public\(\)/.test(l)) return;
      if (!/@Public\(\)/.test(sachLines[i] || '')) return;
      // Lý do = chữ THẬT trong comment ngay trên (gom cả khối JSDoc), hoặc cuối chính dòng đó.
      // KHÔNG chấp nhận một dòng `*/` trơn: `*/` cũng khớp mọi regex "có ký tự sau dấu sao",
      // nên rule cũ coi MỌI khối JSDoc là đã-có-lý-do, kể cả khối rỗng.
      let chu = '';
      const cuoiDong = l.split('//')[1];
      if (cuoiDong) chu += cuoiDong;
      for (let j = i - 1; j >= 0 && j >= i - 8; j--) {
        const t = (lines[j] || '').trim();
        if (t === '' ) continue;
        if (!/^(\/\/|\/\*|\*)/.test(t)) break;          // hết khối comment
        chu += ' ' + t.replace(/^\/\*+|\*+\/$|^\*+|^\/\//g, '');
      }
      const coLyDo = chu.replace(/[^\p{L}\p{N}]/gu, '').length >= 12;
      if (!coLyDo) thieu.push(`${relative(API_SRC, p)}:${i + 1}`);
    });
  }
  assert.deepEqual(
    thieu,
    [],
    '@Public() không kèm lý do (mở một route ra internet mà không ai biết vì sao): ' +
      JSON.stringify(thieu),
  );
});

/**
 * T1b Task 4 (`.dely-dispatch/prompt-T1b-4.md`) — allowlist ĐÓNG cho `@Public()`, cùng tinh
 * thần `MIEN_TRU` ở trên nhưng cho route thay vì controller. Không suy ra từ code: một route
 * MỚI mang `@Public()` mà chưa có trong `PUBLIC_ROUTES` (`lib/public-routes-allowlist.mjs`)
 * phải làm test này đỏ, kể cả khi nó có lý do hợp lệ ngay trên dòng (test trên) — có lý do
 * không đồng nghĩa được PHÉP; phải qua allowlist, một quyết định riêng.
 */
test('mọi @Public() trong apps/api/src phải nằm trong allowlist đóng (tests/invariants/lib/public-routes-allowlist.mjs)', () => {
  const chuaDangKy = [];
  for (const p of controllers) {
    for (const occ of quetPublicTrongFile(p)) {
      if (!PUBLIC_ROUTES.has(occ.key)) {
        chuaDangKy.push(`${occ.relFile}:${occ.line} (${occ.verbPath ?? 'route không rõ'})`);
      }
    }
  }
  assert.deepEqual(
    chuaDangKy,
    [],
    '@Public() chưa đăng ký trong allowlist đóng — thêm route này vào PUBLIC_ROUTES kèm lý do, ' +
      'hoặc gỡ @Public() nếu route không thật sự cần công khai: ' + JSON.stringify(chuaDangKy),
  );
});

/** Chiều ngược lại: entry allowlist không còn khớp route thật nào trong code ⇒ rác, phải dọn. */
test('mọi entry trong allowlist @Public() vẫn còn khớp một route thật trong code (không entry mồ côi)', () => {
  const conThat = new Set();
  for (const p of controllers) {
    for (const occ of quetPublicTrongFile(p)) conThat.add(occ.key);
  }
  const moCoi = [...PUBLIC_ROUTES.keys()].filter((k) => !conThat.has(k));
  assert.deepEqual(
    moCoi,
    [],
    'allowlist có entry KHÔNG còn khớp route @Public() thật nào trong code (route đã bị gỡ ' +
      '@Public() hoặc đổi tên method mà quên dọn allowlist): ' + JSON.stringify(moCoi),
  );
});
