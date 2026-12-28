// =============================================================================
// L3 — TEST BẤT BIẾN: prompt của "Bé Thông" chỉ có MỘT nguồn (`packages/assistant/src`).
//
// Vì sao: `apps/bot` và (sau này) `apps/api` đều cần đúng persona + 4 giới hạn BẮT BUỘC.
// Nếu ai đó dán nguyên văn prompt vào file khác thay vì import `@hnca/assistant`, sửa giới
// hạn ở một chỗ mà quên chỗ kia là đúng lớp lỗi "đổi spec phải sửa hết mọi bản sao" — cụm
// FAIL doc/spec lệch code đứng đầu của hnca (169/325 lượt, xem `scripts/doc-drift.sh`).
//
// Cách canh: quét NGUYÊN VĂN mã nguồn (KHÔNG bỏ comment trước khi soi, khác
// `auth-guard.test.mjs`) — một câu sentinel dán vào COMMENT vẫn là một bản sao chữ, vẫn có
// thể lệch với bản gốc lúc ai đó sửa persona mà không cập nhật comment; quét thô bắt được cả
// hai trường hợp. Không có chỗ nào hợp pháp để một file NGOÀI `packages/assistant/src` chứa
// nguyên văn câu sentinel, kể cả trong comment — nên không cần danh sách miễn trừ.
//
// Test đọc THẲNG mã nguồn nên bắt được file mới thêm sau này. Chạy bằng `node --test`,
// không cần build/tsx.
// =============================================================================
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCAN_ROOTS = ['apps', 'packages'];
const SOURCE_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];

// Chỗ DUY NHẤT được phép chứa nguyên văn — nguồn thật của prompt (`prompt.ts`) và mọi file
// dùng lại nó (spec, index re-export) trong cùng thư mục.
const ALLOWED_PREFIX = join('packages', 'assistant', 'src');

/**
 * Chuẩn hoá trước khi so khớp — không so trực tiếp trên chuỗi thô. Không có việc này, một
 * bản dán lệch NGUYÊN VĂN chỉ khác về mã hoá (dấu ngoặc kép cong, escape `\"`, khoảng trắng
 * đôi, tổ hợp NFD thay vì NFC) đọc bằng mắt là giống nhau tuyệt đối nhưng `.includes()` trên
 * chuỗi thô báo KHÔNG trùng. NFC gộp lại tổ hợp dấu tách rời; bỏ `"`/`“`/`”`/`` ` ``/`\` xoá
 * khác biệt do kiểu ngoặc kép hoặc ký tự escape; gộp khoảng trắng liên tiếp thành một xoá khác
 * biệt do số lượng khoảng trắng/xuống dòng khi dán lại.
 */
function chuanHoa(chuoi) {
  return chuoi
    .normalize('NFC')
    .replace(/["“”`\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Các câu sentinel đặc trưng cho prompt của Bé Thông — chọn chuỗi ĐỦ DÀI + ĐẶC THÙ để
 * không trùng ngẫu nhiên với văn xuôi khác trong repo (không dùng riêng "Bé Thông" hay
 * "giới hạn" — hai chữ đó xuất hiện tự nhiên ở rất nhiều tài liệu/comment khác của dự án).
 * Phủ cả phần core (persona/tiêu đề) VÀ nguyên văn cả 4 giới hạn — dán riêng phần thân giới
 * hạn (không kèm dòng persona) vẫn phải bị bắt, không chỉ dán nguyên khối mới bị bắt. Mỗi
 * chuỗi giới hạn tránh trùng với các đoạn đã xuất hiện hợp pháp ở nơi khác trong repo (ví dụ
 * chuỗi trong `apps/bot/src/agent.spec.ts` khoá lại NGỮ NGHĨA bằng regex ngắn, không phải bản
 * sao nguyên văn dài — chọn đoạn dài hơn những regex đó để không báo động giả).
 */
const SENTINELS = [
  { ten: 'danh tính (persona)', chuoi: 'Bạn là "Bé Thông"' },
  { ten: 'tiêu đề khối giới hạn', chuoi: 'giới hạn BẮT BUỘC' },
  { ten: 'giới hạn 1 (escalate_mentor)', chuoi: 'luôn gọi tool escalate_mentor thay vì đoán trả lời' },
  { ten: 'giới hạn 2 (ghi_nhan_nop_bai)', chuoi: 'KHÔNG tự bịa nội dung/giao diện trang webapp đó' },
  { ten: 'giới hạn 3 (không đủ thẩm quyền)', chuoi: 'không tự nhận là đủ thẩm quyền' },
  { ten: 'giới hạn 4 (không tự đăng công khai)', chuoi: 'việc thông báo công khai (nếu có) do phần khác của hệ thống xử lý' },
  { ten: 'khối giọng: gọi học viên (không đoán anh/chị)', chuoi: 'Không đoán "anh" hay "chị" từ tên' },
  { ten: 'khối giọng: không nói như người thật', chuoi: 'không giả vờ có cảm xúc' },
];

function timFile(dir, ra = []) {
  for (const ten of readdirSync(dir)) {
    if (ten === 'node_modules' || ten === 'dist' || ten === 'coverage' || ten === '.next' || ten === 'generated') {
      continue;
    }
    const p = join(dir, ten);
    if (statSync(p).isDirectory()) {
      timFile(p, ra);
    } else if (SOURCE_EXT.some((duoi) => ten.endsWith(duoi))) {
      ra.push(p);
    }
  }
  return ra;
}

const tatCaFile = SCAN_ROOTS.flatMap((r) => timFile(join(ROOT, r)));

test('quét được file nguồn — nếu 0 file thì chính test này hỏng, không phải repo sạch', () => {
  assert.ok(tatCaFile.length >= 10, `chỉ thấy ${tatCaFile.length} file trong apps/**, packages/** — đường dẫn sai?`);
});

test('nguồn thật (packages/assistant/src) PHẢI chứa ĐỦ mọi sentinel — xác nhận scanner đọc đúng chữ, không phải false negative do encoding/quote khác kiểu', () => {
  const noiCoDu = tatCaFile.filter((p) => relative(ROOT, p).startsWith(ALLOWED_PREFIX + sep));
  for (const { ten, chuoi } of SENTINELS) {
    const chuoiChuan = chuanHoa(chuoi);
    const coChua = noiCoDu.some((p) => chuanHoa(readFileSync(p, 'utf8')).includes(chuoiChuan));
    assert.ok(coChua, `KHÔNG file nào trong ${ALLOWED_PREFIX} chứa sentinel "${ten}" (${JSON.stringify(chuoi)}) — scanner hỏng hoặc nguồn thật đã đổi chữ mà sentinel chưa cập nhật theo.`);
  }
});

test('KHÔNG file nào ngoài packages/assistant/src được chứa nguyên văn prompt (kể cả trong comment, kể cả dán lệch dấu ngoặc/khoảng trắng/NFD)', () => {
  const viPham = [];
  for (const p of tatCaFile) {
    const rel = relative(ROOT, p);
    if (rel.startsWith(ALLOWED_PREFIX + sep)) continue;
    const srcChuan = chuanHoa(readFileSync(p, 'utf8'));
    for (const { ten, chuoi } of SENTINELS) {
      if (srcChuan.includes(chuanHoa(chuoi))) viPham.push(`${rel} — chứa sentinel "${ten}"`);
    }
  }
  assert.deepEqual(
    viPham,
    [],
    'Prompt của Bé Thông bị chép ra ngoài packages/assistant/src — import buildSystemPrompt()/CORE_* từ ' +
      '@hnca/assistant thay vì dán lại chữ: ' +
      JSON.stringify(viPham),
  );
});
