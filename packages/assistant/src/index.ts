export {
  buildSystemPrompt,
  CORE_IDENTITY,
  CORE_LIMITS_HEADER,
  CORE_CLOSING_TONE,
  VOICE_RULES,
} from "./prompt.js";
export type { AssistantChannel, AssistantLearner } from "./prompt.js";

export {
  ASSISTANT_DISABLED_COPY,
  buildAssistantErrorCopy,
  cachGoi,
  deriveTenGoi,
  dinhDangHotline,
  HNCA_HOTLINE,
  moiLienHe,
  sanitizeTenGoi,
  vietHoaCachGoi,
} from "./copy.js";
export type { AssistantDisabledReason, AssistantErrorCopyCode, DanhXung } from "./copy.js";

export {
  TELEGRAM_API_ERROR_COPY,
  TELEGRAM_DEFAULT_API_ERROR_COPY,
  TELEGRAM_UNKNOWN_ERROR_COPY,
} from "./errors.js";
export type { TelegramApiErrorCode } from "./errors.js";

export { SENSITIVE_INTENTS } from "./intents.js";
export type { AssistantIntent } from "./intents.js";

export {
  WEB_TOOL_NAMES,
  WEB_TOOL_DESCRIPTIONS,
  STAFF_GROUP_TOOL_NAMES,
  ZALO_PRIVATE_STAFF_TOOL_NAMES,
  STAFF_GROUP_TOOL_DESCRIPTIONS,
  xemLichHocParameters,
  xemBaiTapParameters,
  xemBuoiDaHocParameters,
  traCuuTaiLieuParameters,
  lichHocLopParameters,
  baiTapLopParameters,
  hocVienLopParameters,
  timHocVienParameters,
  traCuuTaiLieuStaffParameters,
  danhBaStaffParameters,
} from "./web-tools.js";
export type { WebToolName, StaffGroupToolName } from "./web-tools.js";

export {
  ZALO_SUBMIT_TOOL_NAMES,
  ZALO_SUBMIT_TOOL_DESCRIPTIONS,
  NOP_BAI_MAX_ANH,
  NOP_BAI_LINK_MAX_LENGTH,
  baiTapDangMoParameters,
  nopBaiBangAnhParameters,
  nopBaiBangLinkParameters,
} from "./submit-tools.js";
export type { ZaloSubmitToolName } from "./submit-tools.js";

export {
  AI_DOC_GIUP_SYSTEM_PROMPT,
  buildAiDocGiupMessage,
  escapeAiDocGiupData,
  parseAiDocGiupOutput,
} from "./doc-bai.js";
export type { AiDocGiupInput, AiDocGiupPart, AiDocGiupTep } from "./doc-bai.js";
export {
  AI_DOC_GIUP_MAX_CANH_BAO,
  AI_DOC_GIUP_NHAN_XET,
  aiDocGiupModelOutputSchema,
  aiDocGiupResultSchema,
} from "./doc-bai-schema.js";
export type { AiDocGiupModelOutput, AiDocGiupResult } from "./doc-bai-schema.js";
