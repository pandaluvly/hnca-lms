import assert from "node:assert/strict";
import { test } from "node:test";
import { type AssistantErrorCopyCode, buildAssistantErrorCopy, cachGoi } from "./copy.js";
import { TELEGRAM_API_ERROR_COPY, TELEGRAM_DEFAULT_API_ERROR_COPY, TELEGRAM_UNKNOWN_ERROR_COPY } from "./errors.js";
import { VOICE_RULES } from "./prompt.js";

const ERROR_CODES: readonly AssistantErrorCopyCode[] = [
  "ASSISTANT_USER_DAILY_LIMIT",
  "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED",
  "ASSISTANT_STEP_LIMIT",
  "ASSISTANT_UPSTREAM_ERROR",
  "ASSISTANT_ATTACHMENT_TOO_LARGE",
  "ASSISTANT_ATTACHMENT_UNSUPPORTED",
];

const CACH_GOI_MAU = [cachGoi("anh", "Khang"), cachGoi("chi", "Lan"), cachGoi(null, "Khang"), cachGoi(null, null)];

/** Mọi câu viết sẵn của package này mà người dùng nhìn thấy. */
const FIXED_COPY: readonly string[] = [
  ...Object.values(TELEGRAM_API_ERROR_COPY),
  TELEGRAM_DEFAULT_API_ERROR_COPY,
  TELEGRAM_UNKNOWN_ERROR_COPY,
  ...ERROR_CODES.flatMap((code) => CACH_GOI_MAU.map((goi) => buildAssistantErrorCopy(code, goi))),
];

const TU_CAM = /(?<!\p{L})(?:bạn|mình|tôi|mentor)(?!\p{L})/iu;
const CHU_HOA_CHO_PHEP = new Set(["HNCA", "MB", "PDF", "TXT", "CSV"]);

test("câu viết sẵn không xưng hô 'bạn', 'mình', 'tôi' và không nhắc 'mentor'", () => {
  for (const cau of FIXED_COPY) assert.doesNotMatch(cau, TU_CAM, cau);
});

test("câu viết sẵn không viết HOA cả từ, trừ viết tắt đã biết", () => {
  for (const cau of FIXED_COPY) {
    const tuHoa = (cau.match(/\p{Lu}{2,}/gu) ?? []).filter((tu) => !CHU_HOA_CHO_PHEP.has(tu));
    assert.deepEqual(tuHoa, [], cau);
  }
});

test("câu viết sẵn tự xưng 'em' hoặc gọi học viên bằng anh/chị", () => {
  for (const cau of FIXED_COPY) assert.match(cau, /(?<!\p{L})(?:em|anh|chị|Anh|Chị|Em)(?!\p{L})/u, cau);
});

test("luật giọng trong prompt cấm 'mình' sở hữu và cấm viết HOA khi từ chối", () => {
  assert.match(VOICE_RULES, /kể cả sở hữu như "của mình"/);
  assert.match(VOICE_RULES, /Khi từ chối hoặc báo không làm được, viết chữ thường bình thường, không viết HOA/);
});
