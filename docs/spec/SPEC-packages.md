# SPEC — `packages/*` (hợp đồng export công khai)

> File này là spec mà `scripts/doc-drift.sh` buộc đi cùng khi diff chạm `packages/**`
> (dòng `^packages/:docs/spec/SPEC-packages.md` trong `MAP`): đổi một export, chữ ký hay hành vi của
> package ở đây thì sửa mục tương ứng trong file này trong cùng PR.
>
> Phạm vi: những gì `src/index.ts` của từng package (và các subpath khai trong `exports`) lộ ra.
> Mã nội bộ không re-export từ `index.ts` không phải hợp đồng và không liệt kê ở đây, trừ chỗ ghi
> rõ "không export".
>
> Cột "Nơi dùng" là các app import tên đó (đọc từ `import … from "@hnca/<tên>"` trong `apps/**`,
> `packages/**`, `tests/**`, `scripts/**`). "—" nghĩa là không có import nào ngoài chính package
> (spec của package không tính). Không package nào import package khác trong `packages/`.

| Package | npm | Entry | Module | Số export (giá trị + kiểu) |
|---|---|---|---|---:|
| `packages/assistant` | `@hnca/assistant` | `.`, `./copy`, `./doc-bai-schema` | ESM (`"type": "module"`), `dist/` | 45 + 15 |
| `packages/core` | `@hnca/core` | `.` | ESM, `dist/` | 5 + 3 |
| `packages/shared` | `@hnca/shared` | `main` = `dist/index.js` (không có `exports`) | CommonJS (không khai `type`), `dist/` | 29 + 16 |
| `packages/telegram-gateway` | `@hnca/telegram-gateway` | `.` | ESM, `dist/` | 10 + 26 |
| `packages/zoom-client` | `@hnca/zoom-client` | `.` | ESM, `dist/` | 3 + 15 |

Mọi package `private: true`, version `0.1.0`, build bằng `tsc -p tsconfig.json`; `main`/`types` trỏ `dist/`
nên app phải build package trước khi chạy (xem `apps/api/Dockerfile`).

---

## 1. `@hnca/assistant`

Persona, giới hạn, câu chữ cố định và schema tham số tool của trợ lý "Bé Thông". Nguồn duy nhất của
prompt: `tests/invariants/assistant-prompt-single-source.test.mjs` cấm chép nguyên văn persona ra ngoài
`packages/assistant/src`. Phụ thuộc runtime: `zod`.

Subpath: `@hnca/assistant/copy` (toàn bộ `copy.ts`) và `@hnca/assistant/doc-bai-schema` (toàn bộ
`doc-bai-schema.ts`, không import gì của Node nên web dùng được).

### 1.1 Prompt — `src/prompt.ts`

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `buildSystemPrompt(channel, learner?, options?)` | hàm | Compose system prompt theo kênh. `learner` chỉ có tác dụng ở kênh có khối giọng (web, Zalo, `web_staff`); `telegram` bỏ qua. `options` = `{ isStaff?, includeLearnerTools? }` (kiểu không export), chỉ `zalo` đọc: staff + `includeLearnerTools === false` ⇒ prompt chỉ có giới hạn staff; staff khác ⇒ giới hạn Zalo + giới hạn staff; không staff ⇒ giới hạn Zalo + luật nộp bài | apps/api, apps/bot |
| `AssistantChannel` | type | `"telegram" \| "web" \| "zalo" \| "zalo_group" \| "zalo_staff_group" \| "web_staff"` | apps/api |
| `AssistantLearner` | type | `{ danhXung: "anh" \| "chi" \| null; tenGoi: string \| null }` | apps/api |
| `VOICE_RULES` | hằng (string) | Khối giọng Bé Thông cho web và Zalo | — |
| `CORE_IDENTITY` | hằng (string) | Câu danh tính + khẩu hiệu | — |
| `CORE_LIMITS_HEADER` | hằng (string) | Tiêu đề khối "4 giới hạn BẮT BUỘC" | — |
| `CORE_CLOSING_TONE` | hằng (string) | Câu chốt giọng trả lời | — |

`prompt.ts` còn export `CORE_AI_IDENTITY_RULE` và `KNOWLEDGE_ANSWER_RULES` nhưng `index.ts` không re-export
hai tên này.

### 1.2 Cách gọi và câu lỗi — `src/copy.ts` (cũng là subpath `./copy`)

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `DanhXung` | type | `"anh" \| "chi" \| null \| undefined` | — (qua `AssistantLearner`) |
| `sanitizeTenGoi(tenGoi)` | hàm | Thay ký tự điều khiển/định dạng bằng khoảng trắng, gộp khoảng trắng, cắt tối đa 30 ký tự; rỗng ⇒ `null` | — |
| `deriveTenGoi(hoTen)` | hàm | Chữ cuối của họ tên (đã bỏ ký tự điều khiển) qua `sanitizeTenGoi`; rỗng ⇒ `null` | apps/api, apps/web, apps/zalo-bot |
| `cachGoi(danhXung, tenGoi)` | hàm | `"anh"`/`"chị"`/`"anh/chị"` (danh xưng khác ⇒ `anh/chị`) kèm tên đã làm sạch nếu có | apps/api, apps/web, apps/zalo-bot |
| `vietHoaCachGoi(cachGoiThuong)` | hàm | Viết hoa chữ đầu (locale `vi-VN`) | apps/web |
| `dinhDangHotline(raw)` | hàm | Số di động 10 chữ số ⇒ `0900 000 000`; vắng hoặc sai dạng ⇒ `null` | apps/web |
| `HNCA_HOTLINE` | hằng (`string \| null`) | `dinhDangHotline(process.env.SUPPORT_PHONE)`, đọc lúc nạp module | apps/bot, apps/zalo-bot |
| `moiLienHe(hotline, ten?)` | hàm | `gọi hotline <số>`, hoặc `liên hệ đội ngũ hỗ trợ` khi `null` | apps/zalo-bot |
| `AssistantErrorCopyCode` | type | `ASSISTANT_USER_DAILY_LIMIT \| ASSISTANT_SYSTEM_BUDGET_EXHAUSTED \| ASSISTANT_STEP_LIMIT \| ASSISTANT_UPSTREAM_ERROR \| ASSISTANT_ATTACHMENT_TOO_LARGE \| ASSISTANT_ATTACHMENT_UNSUPPORTED` | — |
| `buildAssistantErrorCopy(code, cachGoi, hotline = HNCA_HOTLINE)` | hàm | Câu lỗi tiếng Việt cho web và Zalo, đã nhúng cách gọi (và lời mời liên hệ với `ASSISTANT_SYSTEM_BUDGET_EXHAUSTED`); web truyền số của mình | apps/api, apps/web, apps/zalo-bot |
| `AssistantDisabledReason` | type | `"lop_tat" \| "het_khoa"` | — |
| `ASSISTANT_DISABLED_COPY` | hằng (`Record<AssistantDisabledReason, string>`) | Một câu cố định cho mỗi lý do Bé Thông không trả lời | apps/api, apps/web |

### 1.3 Câu lỗi Telegram — `src/errors.ts`

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `TelegramApiErrorCode` | type | `UNAUTHORIZED \| ACCOUNT_DEACTIVATED \| FORBIDDEN \| CONTEXT_FORBIDDEN \| NOT_ENROLLED \| INVALID_SERVICE_KEY` | — |
| `TELEGRAM_API_ERROR_COPY` | hằng (`Record<TelegramApiErrorCode, string>`) | Mã lỗi hnca-api ⇒ câu tiếng Việt cho học viên trên Telegram | apps/bot |
| `TELEGRAM_DEFAULT_API_ERROR_COPY` | hằng | Câu cho mã lỗi không có trong bảng trên (kèm hotline) | apps/bot |
| `TELEGRAM_UNKNOWN_ERROR_COPY` | hằng | Câu cho lỗi không xác định được nguyên nhân | apps/bot |

Package chỉ giữ chuỗi; `ApiError`, log vận hành thuộc `apps/bot`.

### 1.4 Ý định — `src/intents.ts`

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `AssistantIntent` | type | `"ask_knowledge" \| "view_schedule" \| "view_assignments" \| "escalate_mentor"` | — |
| `SENSITIVE_INTENTS` | hằng (`readonly AssistantIntent[]`) | `["escalate_mentor"]`: ý định cần thẻ xác nhận trước khi giao diện thực hiện | — |

### 1.5 Tool đọc cho web và staff — `src/web-tools.ts`

Mọi schema tham số là `z.object(...).strict()` và không tool nào có tham số định danh người dùng.

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `WEB_TOOL_NAMES` | hằng | `xem_lich_hoc`, `xem_bai_tap`, `tra_cuu_tai_lieu` | apps/api |
| `WebToolName` | type | giá trị của `WEB_TOOL_NAMES` | — |
| `WEB_TOOL_DESCRIPTIONS` | hằng (`Record<WebToolName, string>`) | Mô tả tool đưa cho model | apps/api |
| `STAFF_GROUP_TOOL_NAMES` | hằng | `danh_sach_lop`, `lich_hoc_lop`, `bai_tap_lop`, `hoc_vien_lop`, `tim_hoc_vien`, `tra_cuu_tai_lieu`, `danh_ba_staff`, `bai_cho_cham` | apps/api |
| `StaffGroupToolName` | type | giá trị của `STAFF_GROUP_TOOL_NAMES` | — |
| `ZALO_PRIVATE_STAFF_TOOL_NAMES` | hằng | Như `STAFF_GROUP_TOOL_NAMES` nhưng `TRA_CUU_TAI_LIEU` = `tra_cuu_tai_lieu_lop` | apps/api |
| `STAFF_GROUP_TOOL_DESCRIPTIONS` | hằng (`Record<StaffGroupToolName, string>`) | Mô tả tool staff | apps/api |
| `xemLichHocParameters`, `xemBaiTapParameters` | zod schema | `{}` strict, 0 tham số | apps/api |
| `traCuuTaiLieuParameters` | zod schema | `{ cau_hoi: string 2..500 }` | apps/api |
| `lichHocLopParameters`, `baiTapLopParameters`, `hocVienLopParameters` | zod schema | `{ lop: string(trim 1..200) \| số nguyên dương }`, đầu ra chuẩn hoá thành string | apps/api |
| `timHocVienParameters` | zod schema | `{ tu_khoa: string trim 2..200 }` | apps/api |
| `danhBaStaffParameters` | zod schema | `{ tu_khoa?: string trim 1..200 }` | apps/api |
| `traCuuTaiLieuStaffParameters` | zod schema | `{ cau_hoi: string trim 2..500, lop?: như trên }` | apps/api |

### 1.6 Tool nộp bài Zalo — `src/submit-tools.ts`

Hai tool GHI duy nhất của trợ lý (`nop_bai_bang_anh`, `nop_bai_bang_link`); danh sách tool ghi được canh bởi
`tests/invariants/assistant-tools-read-only.test.mjs`.

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `ZALO_SUBMIT_TOOL_NAMES` | hằng | `bai_tap_dang_mo`, `nop_bai_bang_anh`, `nop_bai_bang_link` | apps/api |
| `ZaloSubmitToolName` | type | giá trị của `ZALO_SUBMIT_TOOL_NAMES` | — |
| `ZALO_SUBMIT_TOOL_DESCRIPTIONS` | hằng (`Record<ZaloSubmitToolName, string>`) | Mô tả tool | apps/api |
| `NOP_BAI_MAX_ANH` | hằng | `10` | — |
| `NOP_BAI_LINK_MAX_LENGTH` | hằng | `2048` | — |
| `baiTapDangMoParameters` | zod schema | `{}` strict | apps/api |
| `nopBaiBangAnhParameters` | zod schema | `{ assignment_id, cohort_id: số nguyên dương an toàn; attachment_ids: mảng 1..10 số nguyên dương }` | apps/api |
| `nopBaiBangLinkParameters` | zod schema | `{ assignment_id, cohort_id; url: string 1..2048 }` | apps/api |

### 1.7 "AI đọc giúp" — `src/doc-bai.ts` và `src/doc-bai-schema.ts` (subpath `./doc-bai-schema`)

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `AI_DOC_GIUP_SYSTEM_PROMPT` | hằng (string) | System prompt của bước soi bài | apps/api |
| `AiDocGiupPart` | type | `{type:"text";text} \| {type:"image";image:Uint8Array;mediaType}` | — |
| `AiDocGiupTep` | type | Tệp đã đọc: `{nhan; kind:"text"; text}` hoặc `{nhan; kind:"image"; image; mediaType}` | apps/api |
| `AiDocGiupInput` | type | `{ deBai, attemptNo, isLate, coLinkNgoai, baiLam: string\|null, tep: AiDocGiupTep[] }` | — |
| `escapeAiDocGiupData(value, token)` | hàm | Thay mã khối của lượt bằng `[mã-đã-che]`, `<<<`/`>>>` thành `‹‹‹`/`›››` | — |
| `buildAiDocGiupMessage(input, token)` | hàm | Dựng các phần tin nhắn gửi model; `token` phải khớp `^[A-Za-z0-9]{16,}$` nếu không ném `Error`; ảnh tách thành phần `image` riêng | apps/api |
| `parseAiDocGiupOutput(text)` | hàm | Parse JSON (chấp nhận khung ```json) và kiểm bằng `aiDocGiupModelOutputSchema`; sai khuôn hoặc thừa khoá ⇒ `null` | apps/api |
| `AI_DOC_GIUP_NHAN_XET` | hằng | `["co","thieu","chua_ro"]` | — |
| `aiDocGiupModelOutputSchema` | zod schema | strict: `tom_tat`, `doi_chieu_de[≤20]{yeu_cau,nhan_xet,dan_chung}`, `diem_manh[≤5]`, `can_xem_lai[≤5]`, `goi_y_nhan_xet[≤10]`, `canh_bao[≤10]`; không có trường điểm | — |
| `AI_DOC_GIUP_MAX_CANH_BAO` | hằng | `30` | apps/api |
| `aiDocGiupResultSchema` | zod schema | `aiDocGiupModelOutputSchema` với `canh_bao` tối đa 30; khuôn response của `POST /v1/submissions/:id/ai-doc-giup` | apps/api, apps/web (qua `./doc-bai-schema`) |
| `AiDocGiupModelOutput`, `AiDocGiupResult` | type | `z.infer` của hai schema trên | apps/api (`AiDocGiupResult`) |

---

## 2. `@hnca/core`

Hàm thuần cho `apps/worker`, không phụ thuộc `pg`. Một file nguồn: `src/notification-policy.ts`.

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `NotificationChannel` | type | `"telegram" \| "web" \| "push_ios" \| "push_android" \| "email"` | — |
| `NotificationPreferenceRow` | type | `{ telegram_enabled, web_enabled, push_enabled, email_enabled, quiet_hours_enabled: boolean; quiet_hours_start, quiet_hours_end: "HH:MM:SS"; timezone: string }` | apps/worker |
| `DEFAULT_NOTIFICATION_PREFERENCE` | hằng (đã `Object.freeze`) | telegram/web/push bật, email tắt, quiet hours tắt, 22:00:00–07:00:00, `Asia/Ho_Chi_Minh`; người gọi muốn đổi phải spread | apps/worker |
| `URGENT_NOTIFICATION_TYPES` | hằng | `session_starting_soon`, `escalation_answered`, `payment_failed`, `zalo_link_created`, `session_reminder`, `session_staff_reminder`, `cohort_thank_you`, `chung_nhan_issued`, `hoc_bu_scheduled`, `hoc_bu_cancelled`, `enrollment_withdrawn`: loại bỏ qua quiet hours | — |
| `UrgentNotificationType` | type | phần tử của `URGENT_NOTIFICATION_TYPES` | — |
| `isInQuietHours(pref, nowInTz)` | hàm | `false` nếu quiet hours tắt; khoảng qua đêm (`start > end`): `now >= start \|\| now < end`; còn lại `now >= start && now < end`. `nowInTz` là chuỗi `HH:MM:SS` đã quy đổi múi giờ, so sánh từ điển. `start === end` ⇒ `false` | apps/worker |
| `isUrgentNotificationType(type)` | hàm (type guard) | `type` có thuộc `URGENT_NOTIFICATION_TYPES` | apps/worker |
| `enabledChannels(pref)` | hàm | Kênh đang bật theo preference, thứ tự `web`, `telegram`, `push_ios`+`push_android`, `email`; không xét khả dụng kỹ thuật | — |

---

## 3. `@hnca/shared`

Hằng số và hàm dùng chung giữa các app. Không có `exports`, không khai `"type": "module"`, nguồn import nội bộ không có đuôi
`.js`. Không có phụ thuộc runtime.

### 3.1 Che dữ liệu nhạy cảm

`src/redact.util.ts`

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `normalizeKey(key)` | hàm | Hạ chữ thường và bỏ mọi ký tự không phải chữ/số (khớp cả `snake_case` lẫn `camelCase`) | apps/api, apps/worker |
| `REDACT_KEYS` | hằng (`Set<string>`, đã `normalizeKey`) | Khoá che toàn phần thành `[REDACTED]`: `password`, `token`, `secret`, `authorization`, `presigned_url`, `storage_key`, `raw_body`, `request_headers_json`, `submission_text`, `external_url`, `message_text`, `push_token`, `lock_token`, `lease_token`, `token_hash`, `decision_nonce_hash`, `anonymous_token`, `email`, `sdt`, `phone`, `ho_ten` | apps/api, apps/worker |
| `PARTIAL_REDACT_KEYS` | hằng (`Set<string>`) | `account_number`: giữ 4 ký tự cuối dạng `****1234`; chuỗi ≤ 4 ký tự hoặc không phải string ⇒ `[REDACTED]` | apps/api, apps/worker |
| `redactSensitiveFields<T>(input: T): T` | hàm | Đệ quy qua object/mảng, trả bản sao mới (không mutate); `Date` và `Buffer` được sao nguyên | apps/api |

`src/redact-text.util.ts`

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `redactSecretsInText(text): string` | hàm | Che bí mật trong văn bản tự do: JWT-like, query param nhạy cảm, URL tuyệt đối (hạ về origin + `/[REDACTED-PATH]`, kể cả dạng percent-encode), đoạn path sau `reset`/`invite`/`invites`/`verify`/`confirm`/`activate`/`unsubscribe`/`push`/`auth`/`token`/`session`, rồi các mẫu bí mật khác. Quét toàn bộ văn bản trước, sau đó cắt đầu ra ở 16 384 ký tự và nối `[CẮT BỚT: N ký tự]` | apps/api, apps/worker |

### 3.2 Hằng và ánh xạ theo khoá học

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `SESSION_RELEASE_LEAD_MINUTES` | hằng | `60`: mốc lead dùng chung giữa job mở buổi (`apps/worker`) và thẻ chính động (`apps/web`) | apps/api, apps/web, apps/worker |
| `SURVEY_FORM_BY_COURSE_SLUG` | hằng | `{ "co-ban": "khao-sat-cuoi-khoa-co-ban" }` | — |
| `SurveyFormCode` | type | giá trị của `SURVEY_FORM_BY_COURSE_SLUG` | — |
| `surveyFormForCourseSlug(slug)` | hàm | Mã form khảo sát của khoá, `null` nếu khoá chưa có | apps/api, apps/worker |
| `COURSE_LANDING_URL_BY_SLUG` | hằng | `{ "co-ban": "https://coban.hungnghiepcungai.com" }`; khoá chưa có domain sống thì không có mục | — |
| `courseLandingUrl(slug)` | hàm | URL landing của khoá, `null` nếu không có mục (dùng `Object.hasOwn`) | apps/api |
| `DUONG_DAN_CHINH_SACH_QUYEN_RIENG_TU` | hằng | `"/chinh-sach-quyen-rieng-tu"` | — |
| `MUC_GHI_HINH_ID` | hằng | `"ghi-hinh"` (neo mục ghi hình) | apps/web |
| `LINK_CHINH_SACH_GHI_HINH` | hằng | `"/chinh-sach-quyen-rieng-tu#ghi-hinh"` | apps/web, apps/worker |

### 3.3 Cổng chặn xoá R2 — `src/protected-r2-keys.ts`

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `PROTECTED_R2_KEY_PREFIXES` | hằng (`readonly string[]`) | `["zoom-recordings/"]` | — |
| `ProtectedR2KeyError` | class (extends `Error`) | Ném khi xoá object thuộc vùng được bảo vệ | — |
| `isProtectedR2Key(key)` | hàm | Bỏ `/` đầu rồi so tiền tố | — |
| `assertNoProtectedR2Keys(keys)` | hàm | Ném `ProtectedR2KeyError` nếu BẤT KỲ khoá nào được bảo vệ | apps/api, apps/worker |

Được canh bởi `tests/invariants/r2-zoom-recordings-never-deleted.test.mjs`.

### 3.4 Chọn phần bản ghi Zoom — `src/zoom-recording-parts.ts`

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `MP4_RECORDING_TYPE_PRIORITY` | hằng (`readonly string[]`) | Thứ tự ưu tiên `recording_type`: `shared_screen_with_speaker_view`, `shared_screen_with_gallery_view`, `speaker_view`, `active_speaker`, `gallery_view`, `shared_screen`; loại ngoài danh sách xếp sau cùng | — |
| `RecordingFileCandidate` | type | `{ id, meetingUuid, recordingType: string\|null, recordingStart: Date\|null, r2Key }` (readonly) | — |
| `RecordingPart` | type | `{ part: number (từ 1), meetingUuid, r2Key }` | — |
| `selectRecordingParts(files)` | hàm | Mỗi `meetingUuid` một phần (bản ưu tiên nhất: loại ưu tiên, rồi `recordingStart` sớm hơn, rồi `id` nhỏ hơn); các phần xếp theo mốc bắt đầu sớm nhất trong phần (không có mốc ⇒ cuối), hoà thì theo `id` nhỏ nhất | apps/api, apps/worker |

`selectRecordingParts` bỏ qua mọi khoá R2 có đoạn `/rieng/` (file riêng không bao giờ thành phần trình phát). Hàm và hằng của file riêng ở `src/zoom-recording-rieng.ts`:

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `RIENG_LOAI`, `isRiengLoai` | hằng, hàm | `tieng_rieng`, `timeline`, `chat`, `summary`, `summary_buoc_tiep` | apps/worker, apps/api |
| `RIENG_KEY_SEGMENT`, `isRiengKey(key)` | hằng, hàm | Đoạn `/rieng/` trong khoá R2; `true` nếu khoá thuộc file riêng | `selectRecordingParts`, apps/api, apps/worker |
| `riengLoaiOfRecordingFile(fileType, recordingType)` | hàm | `TIMELINE`/`CHAT`/`SUMMARY` (+ `summary_next_steps`) sang loại; loại khác `undefined` | apps/worker |
| `riengExtension`, `riengContentType`, `riengFolderOf`, `riengLoaiOfFolder` | hàm | Đuôi, Content-Type, thư mục R2 theo loại | apps/worker, apps/api |
| `riengObjectKey(...)`, `RiengChu` | hàm, kiểu | Dựng khoá `zoom-recordings/<cohort>/<buổi>/<hash uuid>/rieng/<thư mục>/<zoomFileId>.<đuôi>` (buổi học) hoặc `zoom-recordings/thu-vien/<hash uuid>/rieng/<thư mục>/<zoomFileId>.<đuôi>` (bài video, `{ thuVien: true }`) | apps/worker |

### 3.5 Trạng thái buổi và lớp theo giờ thật — `src/session-state.ts`

Hàm thuần nhận cờ thời gian đã tính sẵn, nên chạy được với đồng hồ của DB lẫn đồng hồ trình duyệt. Không đổi cột
`cohort_sessions.status` hay `cohorts.status`.

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `SessionTimeFlags` | type | `{ started: boolean; ended: boolean }` (readonly) | — |
| `sessionTimeFlags(session, now)` | hàm | `session` = `{ sessionDate, endTime }` (`Date` hoặc chuỗi). `ended` = `now >= endTime`; `started` = `ended` hoặc `now >= sessionDate` | apps/web |
| `effectiveSessionStatus(status, flags)` | hàm | Chỉ đổi `scheduled`/`live`: `ended` ⇒ `completed`; `started` ⇒ `live`; còn lại giữ nguyên. `completed`, `cancelled` và giá trị lạ trả nguyên văn | apps/api, apps/web |
| `sessionHasEnded(session, now)` | hàm | `session` = `{ status, endTime }`. `cancelled` ⇒ `false`; còn lại `now >= endTime`. Không xét `actual_ended_at` | apps/web |
| `CohortSessionCounts` | type | `{ total, started, ended: number }` (readonly), không tính buổi huỷ | apps/web |
| `effectiveCohortStatus(status, counts)` | hàm | Chỉ đổi `enrollment_open`/`upcoming`/`in_progress`: `total > 0` và `ended >= total` ⇒ `completed`; chưa `in_progress` mà `started > 0` ⇒ `in_progress`; còn lại giữ nguyên. `draft`, `completed`, `archived` và giá trị lạ trả nguyên văn | apps/api, apps/web |

### 3.6 Tin nhắc người đứng lớp — `src/session-staff-reminder.ts`

Một nguồn câu chữ cho thư, thông báo trong app và tin Zalo riêng. File không import gì. `apps/zalo-bot` không import
`@hnca/shared`: nó giữ bản sao `apps/zalo-bot/src/session-staff-reminder-text.ts`, và
`apps/zalo-bot/src/session-staff-reminder-text.spec.ts` đòi hai file giống từng byte.

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `SessionStaffRole` | type | `"lead" \| "assistant" \| "technician"` | apps/worker |
| `ZOOM_HOST_OPEN_BEFORE_MINUTES` | hằng | `30`: giảng viên chính mở được phòng Zoom sớm hơn giờ buổi chừng này phút; cũng là mốc ghi trong tin nhắc | apps/api |
| `SessionStaffReminderInput` | type | `{ role, hoTen, danhXung: "anh" \| "chi" \| null, sessionId, sessionDate: Date, timeZone, cohortCode, sessionNumber, totalSessions, lessonTitle, isRescheduled, webBaseUrl, zoomMeetingId, zoomPasscode, locationName, locationAddress, leadName, assistantName, technicianName }`; các trường Zoom, địa điểm, tên người là `string \| null` | — |
| `sessionStaffReminderSubject(input)` | hàm | Nhận `sessionNumber`, `sessionDate`, `timeZone`, `isRescheduled`. Trả `"<Đổi giờ \| Nhắc lịch đứng lớp>: Buổi N bắt đầu lúc HH:mm hôm nay"`, giờ 24h theo `timeZone` | apps/worker |
| `sessionStaffReminderParagraphs(input)` | hàm | Mảng đoạn văn bản thường, chưa escape. Đổi giờ ⇒ đoạn đầu báo đổi giờ. Lời chào dùng danh xưng (`anh`/`chị`/`anh/chị`) và chữ cuối của `hoTen`. `lead`: giờ, lớp, buổi, địa điểm nếu có; có `zoomMeetingId` ⇒ link mở phòng `<webBaseUrl>/zoom/day.html?buoi=<sessionId>` từ mốc trước giờ buổi `ZOOM_HOST_OPEN_BEFORE_MINUTES` phút, link dự phòng `/giang-vien`, cách Admit và gán co-host; cuối cùng tên trợ giảng/kỹ thuật nếu có. `assistant`/`technician`: vai, lớp, tên giảng viên chính nếu có, địa điểm; có `zoomMeetingId` ⇒ link `https://zoom.us/j/<số>`, Meeting ID nhóm số theo độ dài 9/10/11, passcode nếu có; `technician` thêm câu trông phòng chờ. Các trường Zoom, địa điểm và tên người bị thay ký tự điều khiển bằng khoảng trắng, gộp khoảng trắng; rỗng thì coi như không có | apps/worker |

### 3.7 Luật hoàn thành bài học — `src/lesson-progress-rules.ts`

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `LESSON_PROGRESS_STATUSES` | hằng | `["not_started", "in_progress", "completed"]` | apps/api |
| `LessonProgressStatus` | type | phần tử của `LESSON_PROGRESS_STATUSES` | apps/api |
| `LESSON_PROGRESS_MISSING` | hằng | `["video", "submission", "passed", "manual"]` | apps/api |
| `LessonProgressMissing` | type | phần tử của `LESSON_PROGRESS_MISSING` | apps/api |
| `LessonProgressSignals` | type | `{ completionPolicy, deliveryMode: string; hasVideo, hasAssignment, hasAttendance, hasSubmission, hasPassedSubmission: boolean; videoPercent: number; existingStatus?: string }` | apps/api |
| `DerivedLessonProgress` | type | `{ status: LessonProgressStatus; missing: readonly LessonProgressMissing[] }` | apps/api |
| `deriveLessonProgress(signals)` | hàm | `existingStatus === "completed"` ⇒ giữ `completed`, `missing` rỗng. Điều kiện video: buổi `live` ⇒ có điểm danh; còn lại ⇒ không có video hoặc `videoPercent >= 90`. Theo `completionPolicy`: `video_only` ⇒ thiếu `video`; `video_and_submission` ⇒ thiếu `video` và/hoặc `submission` (bài không có bài tập coi như đã nộp); `submission_passed` ⇒ thiếu `passed`; giá trị khác ⇒ `["manual"]`. `missing` rỗng ⇒ `completed`; có tín hiệu (điểm danh với `live`, hoặc video có `videoPercent > 0`, hoặc có bài nộp) ⇒ `in_progress`; còn lại `not_started` | apps/api, apps/worker |

### 3.8 Kiểu bản ghi — `src/index.ts`

Năm `interface` khai trực tiếp trong `index.ts`, không có import nào ngoài package: `HocVien`, `NopBai`, `CauHoi`,
`ChuyenGiaoVien`, `NguoiDangKy` (trường dạng `snake_case`: `id`, `telegram_user_id`, `ho_ten`, `hoc_vien_id`, …).

---

## 4. `@hnca/telegram-gateway`

Cổng gọi Telegram Bot API: rate limit theo làn, tuần tự hoá theo chat, phân loại lỗi, kiểm quyền bot. Phụ thuộc runtime:
`ioredis`. `index.ts` dùng `export *` cho `types`, `errors/*`, `rate-limiter/token-bucket.interface`,
`rate-limiter/redis-token-bucket`, `client/telegram-client`, `gateway`.

Không export: `InProcessTokenBucket`, `GlobalLockSerializer`, `assertBotPermissionsFromConfig`.

### 4.1 Gateway — `src/gateway.ts`

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `TelegramGateway` | class | `new TelegramGateway(options: TelegramGatewayOptions & { serializer?, perChatMinIntervalMs? })`. Mặc định: `TelegramHttpClient`, `RedisTokenBucket`, `ChatSerializer`; `dryRun` mặc định theo `TELEGRAM_ENTITLEMENT_DRY_RUN === "true"`. Mỗi lệnh đi qua serializer theo `chat_id`, chờ token của làn (`lane` mặc định `batch`), và khi gặp 429 thì tạm dừng làn theo `Retry-After` rồi ném lại lỗi. Phương thức: `sendMessage`, `createChatInviteLink`, `banChatMember`, `unbanChatMember`, `restrictChatMember`, `approveChatJoinRequest`, `declineChatJoinRequest`, `getChatMember`, `assertBotGroupPermissions(chatId, botUserId)`, `close()`. Khi `dryRun` bật, `createChatInviteLink`, `banChatMember`, `unbanChatMember`, `restrictChatMember` chỉ log và trả giá trị giả, không gọi Telegram | apps/worker |

### 4.2 Kiểu — `src/types.ts`

| Nhóm | Export (đều là type/interface) |
|---|---|
| Rate limit | `RateLimitLane` (`"urgent" \| "batch"`), `TokenAcquireResult` (`{ allowed, waitMs, remainingTokens }`), `TokenBucket` (`acquire`, `acquireOrWait`; tuỳ chọn `pauseLane`, `isLanePaused`, `reset`, `close`) |
| Lỗi | `ErrorClassificationType` (`"rate_limited" \| "fatal" \| "retryable"`), `ErrorClassification` |
| Tham số lệnh | `SendMessageParams`, `CreateChatInviteLinkParams`, `BanChatMemberParams`, `UnbanChatMemberParams`, `RestrictChatMemberParams`, `ApproveChatJoinRequestParams`, `DeclineChatJoinRequestParams`, `GetChatMemberParams` (đều có `lane?`) |
| Dữ liệu Telegram | `TelegramMessage`, `TelegramInviteLink`, `TelegramChatPermissions`, `TelegramChatMember`, `TelegramApiResponse<T>` |
| Cấu hình | `GatewayLogger` (`info`, `warn`, `error`, `debug?`), `TelegramGatewayOptions` (`botToken`, `redisUrl?`, `redisClient?`, `apiBaseUrl?`, `dryRun?`, `logger?`, `rateLimits?: { urgentRps?, batchRps? }` mặc định 15/10, `tokenBucket?`, `client?`) |

Nơi dùng: chưa thấy app nào import trực tiếp các kiểu này (`apps/worker` chỉ import `TelegramGateway`).

### 4.3 Lỗi — `src/errors/`

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `TelegramGatewayError` | class (extends `Error`) | Gốc của các lỗi gateway | — |
| `TelegramApiError` | class | Thêm `classification`, `statusCode?`, `telegramErrorCode?`, `description?` | — |
| `TelegramRateLimitError` | class | Thêm `retryAfterSeconds` | — |
| `TelegramSecurityError` | class | Thêm `forbiddenPermission` | — |
| `classifyTelegramError(error)` | hàm | Trả `ErrorClassification`: `TelegramRateLimitError`, mã 429, mô tả "too many requests" hoặc `parameters.retry_after > 0` ⇒ `rate_limited` (`retryAfterSeconds` tối thiểu 1); mã 400/403 ⇒ `fatal` (mô tả khớp mẫu cố định hoặc không); 5xx và lỗi mạng (`ECONNRESET`, `ETIMEDOUT`, `ECONNREFUSED`, `EAI_AGAIN`, hết giờ, `fetch failed`) ⇒ `retryable`; phần còn lại xếp theo `src/errors/error-classifier.ts` | — |

### 4.4 Rate limit, serializer, client, kiểm quyền

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `RedisTokenBucket` | class (implements `TokenBucket`) | Token bucket trên Redis (script Lua), hai làn `urgent`/`batch`; khoá mặc định tiền tố `hnca:tg:ratelimit`; Redis lấy từ `redisClient`, `redisUrl`, `REDIS_URL` hoặc `redis://localhost:6379` | — |
| `RedisTokenBucketOptions` | type | `{ redisUrl?, redisClient?, keyPrefix?, urgentRps? (15), batchRps? (10) }` | — |
| `Serializer` | interface | `enqueue<T>(chatId, task): Promise<T>` | — |
| `ChatSerializer` | class (implements `Serializer`) | Hàng đợi riêng mỗi `chat_id`, cách nhau tối thiểu `minIntervalMs` (mặc định 1000); chat khác nhau chạy song song | — |
| `ChatSerializerOptions` | type | `{ minIntervalMs? }` | — |
| `ITelegramClient` | interface | 8 lệnh: `sendMessage`, `createChatInviteLink`, `banChatMember`, `unbanChatMember`, `restrictChatMember`, `approveChatJoinRequest`, `declineChatJoinRequest`, `getChatMember` | — |
| `TelegramHttpClient` | class (implements `ITelegramClient`) | Gọi HTTP tới `apiBaseUrl` (mặc định `https://api.telegram.org`); 429 ⇒ `TelegramRateLimitError` với `retry_after`; lỗi khác ⇒ `TelegramApiError` giữ `statusCode`/`error_code`/`description`; `ok: true` thiếu `result` ⇒ lỗi | — |
| `TelegramHttpClientOptions` | type | `{ botToken, apiBaseUrl?, fetchFn? }` | — |
| `BotPermissionClient` | interface | `getChatMember({ chat_id, user_id })` | — |
| `assertBotGroupPermissions({ client, chatId, botUserId })` | hàm | Hỏi `getChatMember` thật; bot là `administrator`/`creator` mà `can_delete_messages` hoặc `can_promote_members` là `true` ⇒ ném `TelegramSecurityError`; trả `TelegramChatMember` | — (apps/worker gọi qua `TelegramGateway.assertBotGroupPermissions`) |

---

## 5. `@hnca/zoom-client`

Client Zoom Server-to-Server OAuth. Không phụ thuộc runtime ngoài Node (`fetch` tiêm được qua `fetchFn`).

| Export | Loại | Mô tả | Nơi dùng |
|---|---|---|---|
| `ZoomClient` | class | `new ZoomClient(config: ZoomClientConfig)`. Token S2S cache và làm mới trước hạn 5 phút, một lượt làm mới chạy chung. Mặc định: API `https://api.zoom.us/v2`, token `https://zoom.us/oauth/token`, timeout yêu cầu 15 000 ms, timeout header tải 60 000 ms, timeout im lặng tải 60 000 ms. Phương thức: `createMeeting(hostUserId, input)`, `updateMeeting(meetingId, input)`, `deleteMeeting(meetingId)` (404 ⇒ `false`), `getMeeting(meetingId)`, `listRecordingFiles(meetingUuid)`, `openRecordingDownload(downloadUrl, downloadAccessToken)` (luồng, chỉ `https` trên `zoom.us`), `getZak(hostUserId)` (token mới mỗi lần, không cache), `listMeetingParticipants(meetingUuid)`, `addRegistrants(meetingId, registrants)`, `updateRegistrantStatus(meetingId, action, registrants)`. Giá trị bí mật (`joinUrl`, `password`, `downloadAccessToken`, ZAK) do người gọi giữ, không log | apps/api, apps/worker |
| `MAX_REGISTRANTS_PER_CALL` | hằng | `30`: trần registrant mỗi lời gọi `addRegistrants`/`updateRegistrantStatus` | apps/worker |
| `ZoomApiError` | class (extends `Error`) | Thuộc tính `kind`, `reason`, `status?`, `zoomCode?`, `retryAfterSeconds?`; `message` chỉ chứa chuỗi cố định và số (không chứa chữ tự do của Zoom); `toErrorCode()` trả chuỗi khớp `^[A-Za-z0-9_.:-]{1,64}$` dạng `<kind>:zoom_<code>` / `<kind>:http_<status>` / `<kind>:<reason>` | apps/api, apps/worker |
| `ZoomErrorKind` | type | `"rate_limited"` (429) `\| "transient"` (5xx, 408, hết giờ, đứt mạng, phản hồi hỏng) `\| "terminal"` (4xx còn lại) | — |
| `ZoomErrorReason` | type | `"http" \| "timeout" \| "network" \| "bad_response"` | — |
| `ZoomApiErrorInit` | type | tham số khởi tạo `ZoomApiError` | — |
| `ZoomClientConfig` | type | `{ accountId, clientId, clientSecret, fetchFn?, now?, apiBaseUrl?, tokenUrl?, requestTimeoutMs?, downloadHeaderTimeoutMs?, downloadIdleTimeoutMs? }` | — |
| `CreateMeetingInput`, `UpdateMeetingInput` | type | `{ topic, startTime: Date, durationMinutes }` (Update: mọi trường tuỳ chọn); meeting tạo ở múi giờ `Asia/Ho_Chi_Minh` | — |
| `ZoomMeeting` | type | `{ id, uuid, topic, startTime?, durationMinutes?, joinUrl?, password? }`; không có `start_url`. `joinUrl` là link của meeting, người gọi không lưu; `password` là passcode của meeting | — |
| `RegistrantInput` | type | `{ email, firstName, lastName }` (Zoom bắt buộc `last_name`) | — |
| `RegisteredRegistrant` | type | `{ email, registrantId, joinUrl }`; `joinUrl` là bí mật của riêng người đó | — |
| `RegistrantRef` | type | `{ id, email }` | — |
| `RegistrantStatusAction` | type | `"approve" \| "cancel"` | — |
| `RecordingFile` | type | `{ id, fileType, fileSize?, recordingType?, recordingStart?, downloadUrl? }` | — |
| `MeetingRecordings` | type | `{ downloadAccessToken, files: RecordingFile[] }` | — |
| `RecordingDownload` | type | `{ stream: Readable; contentLength?: number }` | — |
| `ReportParticipant` | type | `{ id?, userId?, name?, registrantId?, status?: string; joinTime: Date; leaveTime?: Date }`; chuỗi rỗng từ Zoom thành `undefined`; `leaveTime` `undefined` khi Zoom không trả giờ hợp lệ | apps/worker |

Hành vi ghi trong mã: `listRecordingFiles` bỏ phần tử thiếu `id`/`file_type`; bản ghi đã xoá ⇒ `ZoomApiError`
terminal `status` 404; `openRecordingDownload` báo 404/410 thành lỗi terminal mang `status` đó và luồng im quá
`downloadIdleTimeoutMs` thì đứt bằng lỗi `transient`; `addRegistrants` bỏ phần tử Zoom trả thiếu/hỏng (người gọi
đối chiếu theo email); `listMeetingParticipants` gọi `GET /report/meetings/{uuid}/participants` với
`page_size=300`, `include_fields=registrant_id`, đọc hết các trang theo `next_page_token` (tối đa 100 trang, quá thì
lỗi `transient` `bad_response`), mã hoá uuid hai lần nếu bắt đầu bằng `/` hoặc chứa `//`, bỏ dòng không phải object
hoặc thiếu `join_time` hợp lệ; thân trả về thiếu mảng `participants` ⇒ lỗi `transient` `bad_response`.
