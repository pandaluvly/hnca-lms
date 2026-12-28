# SPEC — apps/zalo-bot (Bé Thông trên Zalo)

> Mô tả hành vi HIỆN TẠI của `apps/zalo-bot/src/**`. Vùng này được `scripts/doc-drift.sh` canh: sửa code
> `apps/zalo-bot/` thì phải sửa file này. Đường dẫn dạng `file:dòng` là trong `apps/zalo-bot/src/`.
> Quyền DB của role bot: nguồn sự thật là các migration `db/migrations/*.sql` (mục 8), không phải bảng ở đây.

## 1. Vai trò và cách chạy

- App Node độc lập (ESM, `node:http` thuần, không framework), deploy riêng (`Dockerfile`, `CMD node dist/main.js`).
  `main.ts` gọi `bootstrap()`; lỗi lúc khởi động ⇒ `process.exit(1)`.
- **Chỉ webhook, không polling.** Zalo gọi `POST` vào bot; bot ghi tin vào DB, trả 200, rồi (sau khi đã trả) gọi `hnca-api`
  qua HTTP để lấy câu trả lời và gửi lại học viên qua Zalo Bot API. Bot nối **trực tiếp Postgres** (role `hnca_zalobot_user`),
  khác `apps/bot` (Telegram) không nối DB.
- Cổng: `PORT` (mặc định 3000) — `bootstrap.ts:93`.

### Biến môi trường (chỉ tên)

| Biến | Bắt buộc | Tác dụng |
| --- | --- | --- |
| `ZALO_WEBHOOK_SECRET` hoặc `ZALO_SECRET_TOKEN` | ✅ (thiếu ⇒ ném lỗi, app không lên) | Secret so với header webhook (`bootstrap.ts:94-98`) |
| `DATABASE_URL` | ✅ (trừ khi test tiêm `pool`) | Pool `pg` (`bootstrap.ts:102-106`) |
| `ZALO_BOT_TOKEN` | không | Dựng `ZaloClient`; thiếu ⇒ không gửi được tin nào, không có vòng nhắc/báo (`bootstrap.ts:113`) |
| `ZALO_API_BASE_URL` | không | Mặc định `https://bot-api.zapps.me` (`zalo.client.ts:81`) |
| `ZALO_ECHO_CONFIRM` | không | `"true"` mới bật echo xác nhận; mặc định **tắt** |
| `ZALO_PRIVACY_NOTICE` | không | `"false"` mới tắt thông báo lưu dữ liệu; mặc định **bật** |
| `HNCA_API_URL` + `ZALO_BOT_SERVICE_SECRET` | không (cần cả hai) | Bật trả lời hỏi đáp/liên kết; thiếu ⇒ warn `assistant_reply_disabled_missing_env`, bot chỉ ghi tin |
| `ZALO_API_TIMEOUT_MS` | không | Timeout gọi `hnca-api`; mặc định 60 000 ms (`assistant-api.ts:5`) |
| `HNCA_WEB_BASE_URL` | không | Bật 3 vòng nền (báo đơn website, nhắc lịch, cảm ơn) và dựng link trong tin; thiếu ⇒ cả 3 vòng tắt, warn `website_order_alert_disabled_missing_env` (`bootstrap.ts:187-212`) |
| `KUMA_PUSH_URL`, `KUMA_PUSH_INTERVAL_MS` | không | Heartbeat chính (mục 7.1) |
| `KUMA_ZALO_OUTBOUND_PUSH_URL`, `KUMA_ZALO_OUTBOUND_PUSH_INTERVAL_MS` | không | Canh trần tin gửi tháng (mục 7.1) |
| `KUMA_ZALO_INBOUND_PUSH_URL`, `KUMA_ZALO_INBOUND_PUSH_INTERVAL_MS`, `ZALO_INBOUND_SILENCE_HOURS` | không | Canh Zalo ngừng giao tin (mục 7.1) |
| `KUMA_WEBSITE_ORDER_ALERT_PUSH_URL`, `WEBSITE_ORDER_ALERT_INTERVAL_MS` | không | Canh vòng báo đơn website (mục 7.1) |
| `KUMA_SUBMISSION_ALERT_PUSH_URL`, `SUBMISSION_ALERT_INTERVAL_MS` | không | Canh vòng báo nộp bài, khảo sát (mục 6.4, 7.1) |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | không | Gắn header Cloudflare Access khi đẩy Kuma; chỉ gắn khi có **cả hai** |
| `PARSE_ALERT_CONSECUTIVE`, `PARSE_ALERT_WINDOW_MS`, `PARSE_ALERT_MIN_SAMPLES`, `PARSE_ALERT_RATIO` | không | Ngưỡng cảnh báo parse-fail (mục 7.2); giá trị sai kiểu/≤0 ⇒ dùng mặc định + warn |

### Endpoint (`server.ts`)

| Method + path | Hành vi |
| --- | --- |
| `GET /health`, `/healthz`, `/readyz` | Luôn 200 `{status:"ok", parseAlert:<snapshot>}` khi process sống. **Không chạm DB**, không phụ thuộc parse-fail (`server.ts:123-133`) |
| `POST /webhook` hoặc `POST /` | Webhook Zalo (mục 2) |
| mọi route khác | 404 `{error:"Not Found"}` |

Tắt máy (SIGTERM/SIGINT, `bootstrap.ts:238-259`): đóng HTTP server (chờ tối đa 3 s rồi cắt kết nối) → dừng heartbeat (có
nhịp flush cuối, tối đa 3 lần thử) → dừng các vòng Kuma/nền → đóng pool. Thứ tự này cố định.

## 2. Đường nhận tin (webhook)

Thứ tự trong `server.ts:136-343`:

1. **Xác thực** — đọc secret từ một trong các header `x-bot-api-secret-token`, `x-secret-token`, `secret-token`,
   `x-zalo-secret-token` (`auth.ts:25-36`), so bằng SHA-256 + `timingSafeEqual`. Sai/thiếu ⇒ **401**, không đọc body, không ghi DB;
   log enum `webhook_unauthorized invalid_token|missing_token`.
2. **Đọc body** (không giới hạn kích thước). Lỗi đọc ⇒ 400; không phải JSON ⇒ 400 `Invalid JSON`.
3. **Parse** (`parser.ts`): nhận cả dạng thật `{event_name, message:{chat, from, message_id, text, ...}}` lẫn dạng bọc
   `{ok, result:{...}}` và dạng phẳng. Cần có `chatId` và `messageId`, thiếu một trong hai ⇒ parse thất bại. Mọi id giữ nguyên chuỗi.
   `chat_type` chỉ `PRIVATE`/`GROUP` (id bắt đầu `zgr-` ⇒ `GROUP`). `isBot` mặc định false.
   - Parse thất bại ⇒ đếm vào bộ đếm parse-fail, log **hình dạng** payload (tên khoá + tên kiểu, không giá trị), **không ghi DB,
     trả 200** `{ok:true, ignored:"unrecognized_payload"}` (Zalo xác minh webhook bằng tin mẫu không có `chat`/`from` và chỉ nhận khi 2xx).
   - Parse được ⇒ đếm thành công (đo sức khoẻ parser, không đợi ghi DB).
4. **Ghi bền** `he_thong.zalo_inbox_events` trước khi trả lời (`db.ts:26-72`): `INSERT … ON CONFLICT (chat_id, message_id) DO NOTHING`,
   lưu cả `raw_payload` (JSONB). Lỗi DB ⇒ **500** (Zalo được phép gửi lại). Kết quả `inserted` **không được dùng** ở các bước sau.
5. **Trả 200** `{success:true}` ngay. Mọi bước dưới chạy **sau khi đã trả 200**; lỗi ở đó chỉ log, không đổi phản hồi.
6. **Echo** (chỉ khi `ZALO_ECHO_CONFIRM=true`, người gửi không phải bot): gửi `Đã nhận tin [<id>] từ <tên>: <text>` (HTML đã escape), loại `echo`.
7. **Thông báo lưu dữ liệu** (mục 4) khi bật và người gửi không phải bot.
8. **Hỏi đáp / liên kết** (mục 3) khi có `HNCA_API_URL`+`ZALO_BOT_SERVICE_SECRET`, có Zalo client, người gửi không phải bot và có `fromId`.

## 3. Người dùng gửi gì, bot trả gì

Bot không có lệnh dạng `/xxx`: mọi tin văn bản đi cùng một đường, `hnca-api` quyết định nội dung. Bot chỉ chọn route và xử lý ngoại lệ
(`server.ts:273-340`, `assistant-api.ts`). Câu cố định nằm ở `copy.ts` (xưng "em", gọi "anh/chị", không dùng "bạn/mình/tôi").

| Tin đến | Bot làm |
| --- | --- |
| Chat riêng, văn bản | `POST /v1/channels/zalo/assistant/messages` `{zalo_user_id, message}`; trả `data.reply` |
| Chat riêng, ảnh (`message.image.received`) | như trên, thêm `image_url` (= `photo_url`); `message` = caption nếu có |
| Chat riêng, file không hỗ trợ (`message.unsupported.received`) | `POST …/assistant/unsupported-file`; trả `data.reply` (lỗi ⇒ `ERROR_COPY.NETWORK_ERROR`) |
| Nhóm, văn bản | `POST …/assistant/group-messages` `{zalo_user_id, zalo_chat_id, message}`; tiền tố `@<tên bot>` ở đầu tin bị bỏ nếu theo sau là khoảng trắng; tin chỉ gồm `@<tên bot>` (rỗng) ⇒ **không làm gì** |
| Nhóm, ảnh | chỉ hỏi khi caption **bắt đầu bằng** `@<tên bot>` (theo sau là hết chuỗi hoặc khoảng trắng); ngược lại bỏ qua |
| Nhóm, file không hỗ trợ | bỏ qua |
| Tin do bot gửi (`isBot`) hoặc không có `fromId` | bỏ qua |

Chi tiết:

- **Tên bot** lấy động từ `getMe` lúc khởi động (`resolveBotDisplayName`); lỗi/không có ⇒ `undefined`, không crash, và không bỏ được tiền tố @ trong nhóm.
- **Typing**: trước mỗi lần gọi api, gửi `sendChatAction typing` (loại `typing`) song song; lỗi typing bị nuốt. Gửi trả lời xong chờ typing trước.
- **Gửi trả lời** qua bộ gửi có trần tháng (mục 5), loại `reply` (chat riêng) hoặc `group_reply` (nhóm).
- **`silent`** (`assistant_disabled` mà không có `reply`): không gửi gì. Có `reply` ⇒ gửi câu báo đó (`assistant_disabled_notice_sent`).
- **Lỗi từ api** (`assistant-api.ts:56-80`): `error.code` lạ ⇒ coi là `NETWORK_ERROR`. Bảng câu trả:

  | code | Trả lời |
  | --- | --- |
  | `ZALO_NOT_LINKED` (chat riêng) | chạy luồng liên kết (mục 3.1) |
  | `ZALO_NOT_LINKED` (nhóm) | `ERROR_COPY.ZALO_NOT_LINKED` |
  | `ZALO_GROUP_NOT_ASSIGNED` | câu "Nhóm này chưa được gắn với một lớp học…" |
  | `ZALO_GROUP_NOT_MEMBER` | "Em chỉ trả lời cho học viên và giảng viên của lớp này thôi ạ." |
  | `ASSISTANT_USER_DAILY_LIMIT`, `ASSISTANT_SYSTEM_BUDGET_EXHAUSTED`, `ASSISTANT_UPSTREAM_ERROR` | `buildAssistantErrorCopy` (từ `@hnca/assistant/copy`) kèm cách gọi: `details.cach_goi` của api; thiếu thì "anh/chị" (nhóm) hoặc `cachGoi(null, tên Zalo)` (chat riêng) |
  | `NETWORK_ERROR` (api trả lỗi không có `error.code` hợp lệ, thân không phải JSON) | `ERROR_COPY.NETWORK_ERROR` |
  | fetch ném lỗi / quá timeout | câu `ASSISTANT_UPSTREAM_ERROR` (cùng cách gọi dự phòng như trên), log `assistant_api_error=NETWORK_ERROR` |

### 3.1 Liên kết tài khoản (chat riêng)

**Không có mã liên kết, không có hạn mã.** Học viên nhắn **số điện thoại** vào chat; luồng không lưu trạng thái ở bot
(`server.ts:85-98`, `link-flow.ts`):

1. api trả `ZALO_NOT_LINKED` cho chat riêng → bot tìm SĐT trong tin (`extractPhoneCandidate`): chuẩn hoá NFKC, chấp nhận `0…`,
   `84…`, `0084…`, `+84…`, `+84 (0)…`, xen khoảng trắng/chấm/gạch/ngoặc; kết quả `0` + 9–10 chữ số. **Đúng một số** (nhắc lại cùng số thì vẫn
   là một) ⇒ dùng; không có hoặc từ hai số khác nhau ⇒ `null`.
2. `null` ⇒ trả `buildPhoneQuestion` (chào, tự giới thiệu "Em là Bé Thông…", xin SĐT đã đăng ký học).
3. Có số ⇒ `POST /v1/channels/zalo/link/by-phone` `{zalo_user_id, sdt, zalo_display_name}` **đúng một lần** (không retry). Api trả
   `result` ∈ `linked | pending | invalid_phone | ineligible` (kèm `cach_goi` khi `linked`). Bot trả `buildLinkResultReply`:
   `linked` (báo đã gửi email xác nhận cho chính chủ), `pending` (giảng viên sẽ liên kết giúp), `ineligible` (gọi hotline), `invalid_phone` (gửi lại, chỉ chữ số).
   Phản hồi lạ / lỗi mạng ⇒ `ERROR_COPY.NETWORK_ERROR`. Quy tắc phía api (giới hạn thử/ngày, ghép tự động) ở `zalo-link.service.ts`, không phải ở bot.
4. Tên hiển thị Zalo đi qua `escapeHtml` trước khi ghép vào tin (gửi `parse_mode: html`).

## 4. Thông báo lưu dữ liệu (nợ N9)

Mặc định bật. Một lần cho mỗi `chat_id` (cả chat riêng lẫn nhóm), gửi **sau** echo và **trước** bước hỏi đáp (`server.ts:240-271`):

- Giành chỗ nguyên tử trong `he_thong.zalo_privacy_notices` (`INSERT … ON CONFLICT DO UPDATE … WHERE sent_at IS NULL AND claimed_at < now()-10 phút`,
  `privacy-notice.ts:64-83`) → trả `claim_token`. Không giành được ⇒ không gửi.
- Gửi (loại `notice`); `ok=false` coi là thất bại. Thành công ⇒ `confirm` đặt `sent_at` (đóng vĩnh viễn). Thất bại **trước khi gửi được** ⇒ `release` xoá chốt
  (đúng token) để tin kế tiếp thử lại; lỗi **sau khi đã gửi** ⇒ không trả chỗ (chốt treo, giành lại sau 10 phút).
- Nội dung: chào "anh/chị <tên>", giới thiệu, nói nội dung được **lưu lại**, chỉ giảng viên đọc được, đừng gửi thông tin nhạy cảm, muốn xoá thì nhắn giảng viên.
  Không hứa mốc xoá nào (giữ vô thời hạn).

## 5. Tin đi và trần tháng

Mọi tin đi và lượt typing qua `createOutboundSender` (`outbound.ts:29-90`), được dựng khi có Zalo client:

- Trong **một transaction + `pg_advisory_xact_lock(hashtext(<tháng>))`** (tháng tính theo `Asia/Ho_Chi_Minh`): đếm dòng `he_thong.zalo_outbound_messages`
  của tháng; `>= 3000` (`ZALO_MONTHLY_CAP`) ⇒ không gửi (`reason:"cap"`, log `outbound_cap_reached`); gửi; **chỉ khi Zalo trả `ok:true`** mới `INSERT` một dòng `(thang, chat_id, loai)`.
- `typing` bị bỏ khi đếm `>= 2400` (`ZALO_OUTBOUND_ALERT_THRESHOLD`, 80%) để dành lượt cho tin thật. Typing thành công **cũng ghi một dòng** và cũng tính vào bộ đếm.
- `loai` ∈ `reply | group_reply | notice | echo | notification | typing | session_reminder | thank_you`. `reason` (`cap`/`send_failed`) chỉ trả về cho `session_reminder` và `thank_you`; các loại khác chỉ nhận `{ok:false}`.
- `ZaloClient` (`zalo.client.ts`): `sendMessage` timeout 10 s, `sendChatAction` timeout 5 s, mặc định `parse_mode: html`. HTTP không 2xx ⇒ trả `{ok:false}` (không ném); 2xx mà thân `ok:false` ⇒ cũng `{ok:false}`; timeout/lỗi mạng ⇒ ném, bộ gửi bắt và trả `{ok:false}` (log `outbound_send_failed`).
- Không có Zalo client ⇒ không có `sendOutbound`, không có vòng nền, và bot không gửi được gì. (Test có thể tiêm `zaloClient` mà không tiêm `sendOutbound`; khi đó các nhánh trong `server.ts` gửi thẳng `zaloClient.sendMessage`, không qua bộ đếm.)

## 6. Vòng nền và tin chủ động

Cả ba vòng dưới chỉ chạy khi có Zalo client **và** `HNCA_WEB_BASE_URL`; mỗi vòng quét ngay lúc khởi động rồi lặp 60 s, không cho hai nhịp chồng nhau.

### 6.1 Nhắc lịch buổi học (`session-reminder.ts`, loại `session_reminder`)

- **Nguồn**: `lop_hoc.cohort_sessions` có `status='scheduled'`, lớp chưa `archived`, và `session_date - 2h <= now() < session_date`
  (tức nhắc trong 2 giờ trước giờ học). Đích:
  - **nhóm** Zalo gắn lớp (`he_thong.zalo_group_cohorts`);
  - **từng học viên riêng**: ghi danh `active` của lớp + liên kết Zalo còn hiệu lực (`zalo_links.unlinked_at IS NULL`);
  - **học bù**: người được xếp (`hoc_bu.trang_thai='da_xep'`) vào buổi này từ ghi danh gốc `active|completed`, nếu họ không có ghi danh `active` ở chính lớp có buổi đó; nhắc riêng, link dẫn qua lớp gốc, thêm dòng "Buổi học bù".
- **Chống gửi trùng**: mỗi đích được "giành" nguyên tử bằng `INSERT … ON CONFLICT (session_id, session_date_at_send, zalo_chat_id) DO NOTHING` vào `he_thong.zalo_session_reminders`
  (điều kiện giành kiểm lại toàn bộ điều kiện đủ hạn). Đổi giờ buổi học ⇒ khoá mới ⇒ nhắc lại và thêm dòng "Lưu ý: buổi học đã đổi giờ."
  (phát hiện qua việc đã có dòng `sent` với `session_date_at_send` khác).
- **Trần**: đích `private` mà bộ đếm tháng `>= 2400` ⇒ đánh `failed` lý do `cap_reserved_for_group` (nhóm vẫn được gửi tới 3000). Gửi hỏng ⇒ `failed` (`send_failed` hoặc `cap`). **Không có retry**: dòng đã giành thì không giành lại.
- **Nội dung** (`copy.ts:104-119`), mỗi dòng ghép bằng `\n`:
  1. (chat riêng) `Chào <cách gọi>,` với cách gọi = `cachGoi(danh_xung, deriveTenGoi(ho_ten))` — danh xưng `anh`/`chị`/`anh/chị` theo `nguoi_dung.danh_xung`, tên gọi là **chữ cuối** của họ tên đã làm sạch; nhóm không có lời chào;
  2. (học bù) `Buổi học bù`;
  3. (đổi giờ) `Lưu ý: buổi học đã đổi giờ.`;
  4. `Nhắc lịch: Buổi <thứ tự>/<tổng> "<tên bài>" lớp <mã lớp> bắt đầu lúc HH:mm hôm nay. Vào lớp: <web>/buoi/<id>` (giờ theo `Asia/Ho_Chi_Minh`; thứ tự/tổng đếm buổi không `cancelled`);
  5. `Anh/chị vào sớm 5–10 phút để kiểm tra âm thanh nhé ạ.`
  Dữ liệu từ DB đi qua `escapeHtml`.
- **Người đứng lớp (cùng vòng, cùng `zalo_session_reminders`)**: `lop_hoc.session_staff` của buổi đến hạn × liên kết Zalo còn hiệu lực, nhắn RIÊNG (kind `session_reminder`), claim với `$4='staff'`; không bao giờ vào nhóm lớp. Nội dung theo vai (`session-staff-reminder-text.ts`, đồng bộ byte với `packages/shared`): giảng viên chính nhận link trang dạy `<web>/zoom/day.html?buoi=<id>` + đường dự phòng `/giang-vien`; trợ giảng/kỹ thuật nhận `https://zoom.us/j/<id>` + Meeting ID + passcode. Vế này chạy SAU học viên/nhóm với try/catch riêng (lỗi chỉ làm mất phần người đứng lớp; lỗi sau claim ⇒ `failed`); nếu một tài khoản Zalo vừa đứng lớp vừa học cùng buổi thì chỉ tin học viên được giành (khoá chống trùng theo `zalo_chat_id`). `DC-nhac-lich-nguoi-dung-lop.md`, migration 067.
- **Link riêng và đường vào dự phòng (chỉ tin nhắn riêng, thêm giữa dòng 4 và 5)**: `.ai/DC-zoom-link-rieng-hoc-vien.md` D3/D5.
  - `Link vào lớp của anh/chị (link riêng, vui lòng không chia sẻ): <join_url>` khi ghi danh `active` của người nhận có registrant Zoom `created` cho buổi (`zoom_registrants.enrollment_id` = chính ghi danh đó) và `release_policy <> 'locked'`; chỉ nhận `https:`. Người học bù (ghi danh gốc ở lớp khác) không có registrant của buổi bù nên không có dòng này.
  - `Nếu link không mở được: mở app Zoom → Join → nhập Meeting ID: 823 7035 7497 · Passcode: <passcode>` khi buổi có `meeting_provider='zoom'` và `meeting_id` (ID nhóm 3-4-4; thiếu passcode thì chỉ in ID), buổi không `locked`.
  - **Tin nhóm không bao giờ mang `join_url`, Meeting ID hay passcode**: cột `join_url`/`zoom_*` của nhánh nhóm trong `DUE_TARGETS_SQL` là `NULL` cố định và `buildSessionReminderText` chỉ đọc chúng từ `recipient` (vắng ở tin nhóm).

### 6.2 Cảm ơn cuối khoá (`thank-you.ts`, loại `thank_you`)

- **Chỉ gửi vào nhóm** gắn lớp. Thời điểm = 09:00 (giờ VN) của **ngày sau buổi cuối** (buổi không `cancelled` muộn nhất); gửi nếu `now ∈ [thời điểm, thời điểm + 48h)`; lớp chưa `archived`.
- Giành nguyên tử một lần cho mỗi `(cohort_id, zalo_chat_id)` ở `he_thong.zalo_cohort_thank_you`. Hỏng ⇒ `failed`, **không retry**; quá cửa sổ 48 h thì bỏ.
- Nội dung phụ thuộc khoá: `course.slug` thuộc `ZALO_SURVEY_FORM_BY_COURSE_SLUG` (hiện chỉ `co-ban`) ⇒ cảm ơn kèm link khảo sát `<web>/lop-cua-toi/<id>/khao-sat` (`buildThankYouText`); khoá khác ⇒ câu cảm ơn không có link (`thank-you.ts:96-98`). Tin này **không** xưng tên người nhận.

### 6.3 Báo đơn website cần xử lý (`website-order-alert.ts`, loại `notification`)

- Mỗi 60 s (`WEBSITE_ORDER_ALERT_INTERVAL_MS`), tối đa 20 đơn/nhịp, **mỗi đơn một transaction**: giành đơn `dang_ky.website_order_inbox` có `trang_thai='needs_review'` và `staff_notified_at IS NULL` bằng `FOR UPDATE SKIP LOCKED`
  (đơn chưa từng thử trước, rồi đơn thử lâu nhất).
- Gửi một tin tới **mỗi** nhóm nhân viên đang hoạt động (`he_thong.zalo_staff_groups.removed_at IS NULL`). Ít nhất một nhóm nhận ⇒ đặt `staff_notified_at`; không nhóm nào nhận ⇒ đặt `staff_alert_attempted_at`, nhịp sau thử lại. Không có nhóm nhân viên ⇒ không ghi gì, kết quả `no_staff_group`.
- Tin chỉ chứa mã đơn, mã lớp, lý do (nhãn tiếng Việt cho 5 lý do đã biết, còn lại "Cần nhân viên kiểm tra") và link `<web>/quan-tri/don-website`. Không đọc `payload`, không tên/email/SĐT.

### 6.4 Báo nộp bài và khảo sát (`submission-alert.ts`, loại `notification`)

Hợp đồng: `.ai/DC-be-thong-bao-nop-bai.md`. Mỗi 60 s (`SUBMISSION_ALERT_INTERVAL_MS`); cần `HNCA_WEB_BASE_URL`.

- Không có nhóm nhân viên đang hoạt động ⇒ không ghi gì, kết quả `no_staff_group` khi có việc đang chờ.
- Sự kiện (chỉ những lượt gửi từ mốc `he_thong.zalo_staff_alert_moc.bat_tu`) được ghi vào `he_thong.zalo_staff_alerts`:
  - bản nộp đầu tiên của cặp (ghi danh, bài tập): `attempt_no = 1` và không có bản nào trước nó. Nộp lại khi chờ chấm và lượt 2+ không báo. Link chấm trỏ bản đang hiệu lực mới nhất của cặp;
  - lượt gửi form `identified`: một tin có tên, kèm link trang lớp (form gắn buổi: trang buổi);
  - mọi form khác (`anonymous_to_staff`, `student_choice`): không báo từng lượt; một tin gom mỗi (form, ngày), gửi từ 21:00 giờ VN. Cửa sổ ngày D là [D-1 21:00, D 21:00). Gửi trễ sang ngày khác thì "hôm nay" thành "ngày dd/MM/yyyy". Sĩ số = ghi danh `active` | `completed`; form gắn cả khoá ghi "khoá <slug>" và đếm cả khoá.
- Mỗi dòng một transaction, giành bằng `FOR UPDATE SKIP LOCKED`, thứ tự: chưa từng thử trước, rồi thử lâu nhất. Ít nhất một nhóm nhận ⇒ `sent`; không nhóm nào ⇒ `failed`, nhịp sau thử lại.
- Tin không mang nội dung bài, link ngoài, tên tệp, câu trả lời; chữ do người dùng nhập bỏ ký tự điều khiển rồi escape HTML. Log chỉ enum.

## 7. Quan sát

### 7.1 Kuma Push — năm monitor, tất cả là **nhịp đều**, không phụ thuộc có tin đi hay không

Cơ chế chung `pushKuma` (`heartbeat.ts:55-95`): **`GET` bằng `fetch`** tới URL push (`status`, `msg` đặt qua `searchParams.set`), timeout 5 s, kèm header Cloudflare Access khi có đủ cặp biến.
**Có kiểm kết quả**: `!res.ok` ⇒ ném lỗi; thân không phải JSON ⇒ ném (ca Access trả trang login HTML với 200); JSON mà `ok !== true` ⇒ ném. Nơi gọi bắt lỗi và chỉ log (không retry trong nhịp).
Không có URL ⇒ monitor đó không dựng (warn một lần lúc khởi động). Nhịp lỗi/đọc DB lỗi ⇒ **không đẩy** (Kuma tự đỏ sau cửa sổ chờ).

| Monitor (biến URL) | Chu kỳ mặc định | `up` khi | `down` khi | Không đẩy khi |
| --- | --- | --- | --- | --- |
| `KUMA_PUSH_URL` (`heartbeat.ts`) | 60 s (`KUMA_PUSH_INTERVAL_MS`) | `select 1` ok, không parse-fail, vòng nền còn sống | parse-fail vượt ngưỡng, hoặc vòng nhắc/cảm ơn **im** (> 3× chu kỳ không có nhịp) hoặc **lỗi liên tiếp ≥ 3** | `select 1` lỗi/quá 5 s |
| `KUMA_ZALO_OUTBOUND_PUSH_URL` (`outbound.ts:100-151`) | 60 s (`KUMA_ZALO_OUTBOUND_PUSH_INTERVAL_MS`) | số dòng `zalo_outbound_messages` tháng này `< 2400` (msg `OK (n/3000)`) | `>= 2400` (msg `ZALO OUTBOUND 80% (n/3000)`) | đọc bộ đếm lỗi/quá 5 s |
| `KUMA_ZALO_INBOUND_PUSH_URL` (`inbound-silence.ts`) | 60 s (`KUMA_ZALO_INBOUND_PUSH_INTERVAL_MS`) | `max(received_at)` của `zalo_inbox_events` trong vòng `ZALO_INBOUND_SILENCE_HOURS` (mặc định 72 h) | quá cửa sổ hoặc chưa có tin nào | đọc DB lỗi |
| `KUMA_WEBSITE_ORDER_ALERT_PUSH_URL` (`website-order-alert.ts:198-223`) | mỗi nhịp vòng báo (60 s) | không còn đơn chờ báo (`idle`/`notified`) | còn đơn (`no_staff_group`/`send_failed`) | nhịp lỗi DB; chỉ đẩy khi vòng chạy (cần `HNCA_WEB_BASE_URL`) |
| `KUMA_SUBMISSION_ALERT_PUSH_URL` (`submission-alert.ts`) | mỗi nhịp vòng báo (60 s) | không còn sự kiện tới lượt chưa báo được (`idle`/`notified`) | còn (`no_staff_group`/`send_failed`) | nhịp lỗi DB; chỉ đẩy khi vòng chạy (cần `HNCA_WEB_BASE_URL`) |

Điều quan trọng cho việc dựng monitor:
- Monitor outbound **đo số dòng đã ghi trong DB, không đo kết quả gọi Zalo**. Zalo trả non-2xx hay `ok:false` ⇒ bộ gửi trả `{ok:false}`, **không ghi dòng** ⇒ **không làm `down`** và không để lại dấu nào ở Kuma (chỉ log `outbound_send_failed` khi ném).
  Không có monitor nào hiện báo "Zalo từ chối gửi".
- Cửa sổ chờ của mỗi push monitor phải `>= 2 ×` chu kỳ ở bảng (RULES §V9).
- Heartbeat chính mang theo `msg` có `PARSE FAIL: …` / `CRON STALE: …` / `CRON FAILING: …` khi `down`; `up` mang `OK (parse ok=n fail=m)`.

### 7.2 Cảnh báo parse-fail (`parse-alert.ts`)

Bộ đếm trong bộ nhớ (mất khi restart). Réo khi **một trong hai**: (C1) `>= 3` parse-fail liên tiếp, hoặc (C2) trong cửa sổ 15 phút có `>= 10` mẫu và tỉ lệ fail `>= 50%`.
Khi ngưỡng chạm thì **chốt** lại lý do; heartbeat đẩy `down` ít nhất một lần rồi mới xoá chốt (chỉ xoá sau khi push thành công, đúng chốt đã đọc).
`/health` hiển thị `snapshot()` nhưng không bao giờ đổi status theo nó.

### 7.3 GlitchTip/Sentry và log

- **Trong code `apps/zalo-bot` không có SDK Sentry/GlitchTip** (không phụ thuộc, không khởi tạo). Lỗi chưa bắt chỉ ra stdout/stderr; không có đường tự gửi về GlitchTip.
- Log là `console.*`. Khoá log quanh dữ liệu học viên/bên ngoài là **enum cố định**: `webhook_unauthorized`, `assistant_reply_failed`, `assistant_api_error=<mã đã biết>`,
  `link_api_error=BAD_RESPONSE|NETWORK_ERROR`, `unsupported_file_api_error=…`, `assistant_disabled_notice_sent|silenced`, `unsupported_file_reply_failed`,
  `outbound_cap_reached|send_failed|counter_read_failed|counter_write_failed`, `outbound_kuma_push_failed`, `inbound_kuma_push_failed`, `website_order_alert_*`,
  `session_reminder_tick_failed`, `thank_you_tick_failed`, và các `*_disabled_missing_env` lúc khởi động. Payload không đọc được chỉ log **hình dạng** (`describePayloadShape`: tên khoá + tên kiểu). Không log SĐT, tên, nội dung tin.
- Ngoại lệ có chữ tự do: `console.warn("Failed to send echo confirmation:", err)` / `("Failed to send privacy notice:", err)` in nguyên đối tượng lỗi; heartbeat in `err.message` của check/push.

## 8. Quyền DB của role bot

Role `hnca_zalobot_user` (đặt bằng `DATABASE_URL` của deploy). Nguồn sự thật là các migration (mỗi cái bọc `IF EXISTS pg_roles`), không phải bảng này; mọi quyền dưới đây theo **cột** trừ khi ghi khác:

| Bảng | Quyền | Migration | Dùng cho |
| --- | --- | --- | --- |
| `he_thong.zalo_inbox_events` | `INSERT`; `SELECT (id, chat_id, message_id, received_at)` | 014, 050 | ghi tin đến; đọc `max(received_at)` |
| `he_thong.zalo_privacy_notices` | `SELECT`, `DELETE`; `INSERT (chat_id)`; `UPDATE (claimed_at, claim_token, sent_at)` | 014 | chốt thông báo N9 |
| `he_thong.zalo_outbound_messages` | `SELECT`, `INSERT` (+ sequence) | 022 | bộ đếm tin tháng |
| `he_thong.zalo_group_cohorts` | `SELECT (zalo_chat_id, cohort_id)` | 054 | nhóm ⇄ lớp |
| `he_thong.zalo_links` | `SELECT (user_id, zalo_user_id, unlinked_at)` | 054 | đích nhắc riêng |
| `he_thong.nguoi_dung` | `SELECT (id, ho_ten, danh_xung)` | 054 | lời chào |
| `he_thong.zalo_session_reminders` | `SELECT`, `INSERT`, `UPDATE (status, failure_reason, sent_at, failed_at)` (+ sequence) | 054 | chốt nhắc lịch |
| `lop_hoc.session_staff` | `SELECT (cohort_session_id, user_id, role)` | 067 | người nhận nhắc đứng lớp |
| `lop_hoc.cohorts.timezone`, `lop_hoc.cohort_sessions (location_name, location_address)` | `SELECT` theo cột | 067 | giờ theo múi giờ lớp, địa điểm trong tin đứng lớp |
| `he_thong.zalo_cohort_thank_you` | `SELECT`, `INSERT`, `UPDATE (status, sent_at, failed_at, failure_reason)` (+ sequence) | 055 | chốt cảm ơn |
| `he_thong.zalo_staff_groups` | `SELECT (zalo_chat_id, removed_at)` | 045 | nhóm nhân viên |
| `dang_ky.website_order_inbox` | `SELECT (id, ma_don_hang, ma_lop, trang_thai, ly_do_review, staff_notified_at, staff_alert_attempted_at)`; `UPDATE (staff_notified_at, staff_alert_attempted_at)` | 045 | báo đơn |
| `lop_hoc.cohorts` | `SELECT (id, code, status, course_id, cho_phep_hoi_be_thong)` | 054, 055, 051 | nhắc/cảm ơn |
| `lop_hoc.cohort_sessions` | `SELECT (id, cohort_id, lesson_id, session_date, status, release_policy, meeting_provider, meeting_id, meeting_passcode)` | 054, 066 | buổi học; Meeting ID + passcode dự phòng của tin nhắn riêng |
| `lop_hoc.zoom_registrants` | `SELECT (cohort_session_id, enrollment_id, join_url, status)` | 066 | link vào lớp riêng của tin nhắn riêng |
| `lop_hoc.enrollments` | `SELECT (id, cohort_id, user_id, status)` | 054, 063 | ghi danh (khoá nối registrant) |
| `lop_hoc.lessons` | `SELECT (id, title)` | 054 | tên bài |
| `lop_hoc.courses` | `SELECT (id, slug)` | 055 | chọn mẫu cảm ơn |
| `lop_hoc.hoc_bu` | `SELECT (enrollment_id, buoi_bu_id, trang_thai)` | 063 | nhắc học bù |
| `he_thong.zalo_staff_alerts`, `he_thong.zalo_staff_alert_moc` | `SELECT`, `INSERT`, `UPDATE` | 079 | chốt báo nộp bài, khảo sát; mốc bật |
| `lop_hoc.assignment_submissions` | `SELECT (id, enrollment_id, assignment_id, attempt_no, status, is_late, submitted_at)` | 079 | báo nộp bài (không cột nội dung) |
| `lop_hoc.assignments` | `SELECT (id, title, lesson_id)` | 079 | tên bài tập |
| `lop_hoc.form_participations` | `SELECT (id, form_assignment_id, user_id, submitted_at)` | 079 | ai đã gửi, lúc nào |
| `lop_hoc.form_assignments`, `lop_hoc.form_versions`, `lop_hoc.forms` | `SELECT (id, form_version_id, target_type, target_id, response_mode)`, `(id, form_id)`, `(id, title)` | 079 | chế độ ẩn danh, tên form |

Role bị `REVOKE ALL` khỏi bảng trợ lý (`assistant_turns`, `assistant_agy_daily`, `tep_tro_ly_cho_xoa`, `be_thong_tat_hoi_da_bao`, `knowledge_documents`, `zoom_transcript_jobs`, …) và hàm `xoa_lich_su_tro_ly_qua_han`.
Bot **không có** quyền nào trên `form_responses` / `form_answers` (INV-016). Bot **không có** quyền đọc `text`, `from_display_name`, `raw_payload` của `zalo_inbox_events`, hay `payload` của `website_order_inbox`.
Migration 051 cấp `SELECT (cho_phep_hoi_be_thong)` trên `lop_hoc.cohorts` nhưng code bot hiện không đọc cột này (cờ được xét ở api).

## 9. Kiểm thử

`pnpm --filter @hnca/zalo-bot test` (unit) và `test:integration` (cần DB, chạy tuần tự); `typecheck`, `build`. CI: job `zalo-bot` trong `.github/workflows/ci.yml`.
