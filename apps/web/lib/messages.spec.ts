/**
 * `submitAssignmentErrorMessage` (`lib/messages.ts`, Plan B Task 3) — bảng lời cho lỗi nộp bài.
 *
 * Review remediation B-T3 (finding "messages.ts:48-57 lacks VALIDATION_FAILED"): `VALIDATION_FAILED`
 * là mã CHUNG của `ZodValidationPipe` (`apps/api/.../error-codes.ts`, 400) — có thể trồi lên từ bất
 * kỳ route nào trong luồng nộp bài (vd cross-field refine của `submitAssignmentBodySchema`). Bản đầu
 * bỏ sót mã này, khiến nó rơi vào câu CHUNG cùng với mọi lỗi không đọc được — không sai kỹ thuật
 * (`submitAssignmentErrorMessage` vẫn luôn trả một câu), nhưng thiếu ĐỘ PHÂN GIẢI: người dùng không
 * biết đây là lỗi Ở PHÍA MÌNH (sửa lại thông tin) hay lỗi Ở PHÍA MÁY CHỦ (đợi/báo).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { SUBMIT_ASSIGNMENT_GENERIC_ERROR, submitAssignmentErrorMessage } from "./messages.js";

/**
 * Mười một mã đang có câu riêng trong bảng — đối chiếu `lib/messages.ts`. D21 (`.ai/DR-web-hoc-vien-v1.md`
 * §8, `.ai/PLAN-web-hoc-vien-G.md` task 3, remediation review job 71c3c8fecca4 trên `3f6f445`, finding
 * "Minor") thêm hai mã cuối — `messages.spec.ts` trước bản này chỉ khoá 9 mã, bỏ sót cả hai mã D21 mới
 * (`FILE_NOT_VERIFIED_ON_STORAGE`, `UPSTREAM_UNAVAILABLE`), nên một lỗi gõ sai/xoá nhầm mapping của
 * riêng hai mã đó không có test nào bắt được.
 */
const MA_CO_CAU_RIENG: ReadonlyArray<[code: string, phaiChua: RegExp]> = [
  ["MAX_ATTEMPTS_REACHED", /hết số lần nộp/],
  ["SUBMISSION_PENDING_REVIEW", /đang chờ chấm/],
  ["NOT_ENROLLED", /chưa mở/],
  ["ASSIGNMENT_NOT_FOUND", /Không tìm thấy bài tập/],
  ["INVALID_MIME_TYPE", /Định dạng file/],
  ["FILE_SIZE_EXCEEDS_LIMIT", /dung lượng/],
  ["UPLOAD_INTENT_EXPIRED", /hết hạn/],
  ["UPLOAD_INTENT_UNVERIFIED", /chưa tải lên xong/],
  ["VALIDATION_FAILED", /chưa hợp lệ/],
  // D21 — object thiếu/sai dung lượng/sai loại lúc R2 HEAD xác nhận file (gộp một mã, xem
  // docstring `SUBMIT_ASSIGNMENT_ERROR_MESSAGES` ở `lib/messages.ts`).
  ["FILE_NOT_VERIFIED_ON_STORAGE", /tải xong/],
  // D21 — R2 lỗi mạng lúc xác nhận file (lỗi TẠM THỜI, câu phải nói "thử lại", KHÔNG phải "chọn lại file").
  ["UPSTREAM_UNAVAILABLE", /kết nối được kho lưu trữ/],
];

test("mỗi mã đã biết → đúng câu riêng (bảng đủ 11 mã, KHÔNG rơi vào câu chung)", () => {
  for (const [code, phaiChua] of MA_CO_CAU_RIENG) {
    const cau = submitAssignmentErrorMessage(code);
    assert.match(cau, phaiChua, `mã ${code} phải khớp ${phaiChua}, thực tế: "${cau}"`);
    // KHẲNG ĐỊNH PHỦ ĐỊNH có sức phân biệt nhất — mã ĐÃ CÓ trong bảng mà rơi vào câu chung là dấu
    // hiệu bảng thiếu đúng mã đó (counterexample thật đã xảy ra với `VALIDATION_FAILED`).
    assert.notEqual(cau, SUBMIT_ASSIGNMENT_GENERIC_ERROR, `mã ${code} không được rơi vào câu chung`);
  }
});

test("mã lạ hoặc `null` → câu CHUNG, không phải rỗng/undefined", () => {
  assert.equal(submitAssignmentErrorMessage(null), SUBMIT_ASSIGNMENT_GENERIC_ERROR);
  assert.equal(submitAssignmentErrorMessage("MA_KHONG_TON_TAI_TRONG_BANG"), SUBMIT_ASSIGNMENT_GENERIC_ERROR);
});

test("mười một mã không mã nào trùng câu với mã khác — tránh gộp nhầm hai lý do khác nhau", () => {
  const daThay = new Set<string>();
  for (const [code] of MA_CO_CAU_RIENG) {
    const cau = submitAssignmentErrorMessage(code);
    assert.ok(!daThay.has(cau), `câu "${cau}" bị dùng lại cho nhiều hơn một mã (mã đang xét: ${code})`);
    daThay.add(cau);
  }
});
