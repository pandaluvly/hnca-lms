# SPEC — hnca-web (HNCA Learning & Operations Platform) — v4.10 (The Gold Standard / DDL Reconciliation Freeze)

> **Bản Đặc Tả Kỹ Thuật & Hợp Đồng Kỹ Thuật Triển Khai Cho Hệ Thống HNCA Platform**  
> Dự án: **Hưng Nghiệp Cùng AI (HNCA)**  
> Phiên bản: **v4.13 (Self-Service Profile `sdt`) — 07/09/2026**  
> *Thay đổi v4.12 → v4.13 (07/09/2026): thêm **`PATCH /v1/me`** vào §8 + **§8d MỚI**. Đóng nợ `sdt` — đo 2026-09-07: `/v1/me` **chỉ có `@Get`**, và chỗ DUY NHẤT ghi `sdt` là `INSERT` lúc lệnh 7 tạo user mới; với người đăng nhập Google trước (Google không hỏi số điện thoại) thì **KHÔNG AI** set được `sdt` — admin không được phép (§2 Account Claim: admin KHÔNG BAO GIỜ cấp danh tính), học viên không có đường. Đo PROD cùng ngày: cả 2 user đều `sdt IS NULL`. `sdt` là **field chết**, nên mọi `enrollment.created` mãi mang `sdt: null`. Ba lối vá cũ đều hụt — (a) chỉ ghi tài liệu cho một field chết; (b) response báo "đã bỏ qua" thì hết im lặng nhưng số vẫn không bao giờ được lưu; (c) "admin điền khi cột NULL" suy biến thành *admin luôn là người cấp số* vì `sdt` LUÔN null với user thật ⇒ ngoại lệ nuốt trọn §2. Chốt (d): **chính chủ tự nhập số của mình**, giữ trọn §2 và làm field sống lại. Chưa ai thiệt hôm nay (học viên với tới qua Telegram, chưa workflow n8n nào tiêu thụ `sdt`), nhưng phải xong TRƯỚC khi dựng bất kỳ luồng nhắn tin nào dùng số điện thoại — nếu không sẽ không có số nào để gửi.*  
> *Thay đổi v4.11 → v4.12 (06/09/2026): (a) **`cohort_sessions.zoom_*` → `meeting_*`** — 3 cột đổi tên (`zoom_meeting_id`→`meeting_id`, `zoom_join_url`→`meeting_url`, `zoom_recording_id`→`meeting_recording_id`) + thêm `meeting_provider`, `meeting_passcode`. Schema cũ khoá cứng một nhà cung cấp và **không có chỗ chứa passcode**, nên có meeting id cũng không vào lớp được; `db/migrations/015`. Kéo theo read-model R-03: field response `zoom_join_url` → **`meeting_url`** (đổi contract đọc, làm ngay lúc `apps/web` **chưa có consumer nào** — muộn hơn thì đắt). (b) Lệnh 6 `POST /v1/cohorts/:id/sessions` nhận thêm `meetingUrl`/`meetingProvider`/`meetingPasscode`/`meetingId`/`assignmentDeadline` — trước v4.12 **không route nào ghi được link vào lớp** — và **response của lệnh 6 nay được freeze tường minh** (gồm `meetingProvider`/`meetingUrl`/`assignmentDeadline`, KHÔNG gồm `meetingPasscode`/`meetingId`); trước đó §8 không đặc tả response của bất kỳ lệnh khởi sinh nào, nên shape là do agent tự chọn — review độc lập vòng 11 chỉ ra đúng đó là khoảng trống. (c) `:id/clone` freeze `409 VERSION_CODE_TAKEN`. (d) Lệnh 5 `POST /v1/cohorts` freeze `400 ARCHIVED_CURRICULUM` (INV-001 vế hai — `archived` KHÁC `chưa publish`, không dùng chung `UNPUBLISHED_CURRICULUM`). (e) `POST /v1/enrollments` ghi rõ trạng thái khởi tạo `status='active'`. (f) `enrollment.created` payload thêm `email` + `sdt` — xem đánh đổi PII ở `08. SPEC-security.md` §6.7. (g) **§8c MỚI — freeze Request Bounds & Response Shape cho CẢ 7 lệnh khởi sinh** (Panda chốt đóng dứt điểm 06/09 sau review độc lập vòng 11–13): trước v4.12, §8 không nói gì về giới hạn hợp lệ của từng field lẫn hình dạng response, nên mọi cận Zod và mọi field response đều do agent tự chọn — không sai nhưng không ai kiểm được, và lần chạy sau cho ra lựa chọn khác. §8c chép từ code đang chạy, từ nay đổi một ô là đổi contract. (h) Lệnh 3 và 4 bổ sung `404 NOT_FOUND` vào cột Expected Errors — code vẫn luôn phát mã này, chỉ là §8 chưa liệt kê. Panda chốt 06/09/2026, xem `.ai/CHECKPOINT-2026-09-06-7-lenh-khai-sinh-xong.md` §4.*  
> *Thay đổi v4.10 → v4.11 (03/09/2026): thêm **7 lệnh khai sinh dữ liệu** vào §8 — Panda duyệt qua `.ai/DR-auth-google-bootstrap.md`. Đóng lỗ hổng bootstrap phát hiện 03/09: v4.10 có 15 lệnh ghi nhưng **không lệnh nào TẠO MỚI** course/curriculum/lesson/cohort/user — mọi lệnh đều dạng `:id/...`, thao tác trên thứ đã tồn tại. Hệ quả đo thật trên PROD: DB nghiệp vụ **0 row toàn bộ**, không có đường hợp lệ nào khai sinh lớp học đầu tiên. Kèm 2 quyết định: đăng nhập **chỉ Google OAuth** (thu hẹp §2 "Google/Magic Link", bỏ nhánh magic link) và **không có tự đăng ký** — hệ thống tạo row `nguoi_dung` trước, học viên login Google để Claim.*  
> *Thay đổi v4.9 → v4.10 (30/08/2026): thêm `POST /v1/cohorts/:id/telegram-contexts` vào §8 Command Contract Matrix — Panda chốt qua AskUserQuestion (2 vòng): 1 route + 2 App Service tách theo `context_type` (`cohort_group`/`staff_operations`), reject mặc định + flag `replace_existing` khi cohort đã có context active cùng loại (không silent-replace bảng gác cổng authorization). Đóng gap "Việc 4" — trước v4.10 không có write-path nào (tự động hay thủ công) cho 2 loại context này, xem `.ai/PLAN-telegram-contexts-write-path.md`.*  
> *Thay đổi v4.8 → v4.9 (22/08/2026): đóng `CONTRA-07`/`CONTRA-08` — generic Web upload (`POST /v1/storage/complete-upload`) ghi metadata vào bảng riêng `he_thong.file_uploads` (§8, `db/migrations/008`), KHÔNG tái dùng `lop_hoc.upload_intents` (chỉ dành BTVN). `storage_key` của bảng mới thêm vào danh sách field cấm expose (§8b.3).*  
> *Thay đổi v4.7 → v4.8: đóng CONTRA-01/02/03/06/10 + D-02/D-03 (xem `§3.0 Changelog DDL`), và **bổ sung `§8b` Read-Model Contract** đóng CONTRA-18.*  
> Đánh giá Độ sẵn sàng Triển khai Độc lập (Agent-Autonomous Readiness): **9.5 / 10**  
> Tiêu chuẩn: Domain-Driven Design (DDD), Transactional Inbox & Outbox (Visibility Timeout Lease), Immutable Payments & Pre-Capacity Allocations Ledger, Connection-Scoped Multi-Provider, Reconciliation Cases Hub, Resource-Based RBAC, Zero-Trust Storage.

---

## 1. Kiến Trúc Tổng Thể & Ranh Giới Hệ Thống

```
                                 HNCA LEARNING PLATFORM
                                           │
          ┌────────────────────────────────┼────────────────────────────────┐
          │                                │                                │
      hnca-web                         hnca-api                          Bé Thông
  (Next.js Client)              (Core Monolith & Security)          (Telegram Bot Client)
          │                                │                                │
  ┌───────┼───────┐                        │                                │
  │       │       │                        │                                │
Student Trainer Admin                      │                                │
  │       │       │                        │                                │
  └───────┴───────┴────────────────────────┤                                │
                                           │                                │
                         ┌─────────────────┼─────────────────┐              │
                         │                 │                 │              │
                     PostgreSQL      Cloudflare R2       Vector DB          │
                     (Primary DB)   (Private Storage)   (LanceDB/RAG)       │
                         │                                   │              │
                         ├── Transactional Inbox (Webhooks) ─┤              │
                         └── Transactional Outbox (Events) ──┴──────────────┘
                                           │
                                  Notification Worker
                                    & n8n Automation
```

### Ranh giới Xác thực & Mô Hình Nhận Tài Khoản (Account Claim Model):
* **Better Auth sở hữu:** Credentials / OAuth identities, Sessions cookie, OAuth accounts, Verification tokens.
* **HNCA Core sở hữu:** `he_thong.nguoi_dung` profile, `user_roles`, `enrollments`, `trainer_assignments`.
* **Luồng Account Claim chuẩn xác (Không tạo User/Enrollment rác lúc checkout):**
  1. Khách vãng lai mua khóa học ➔ `POST /v1/orders` chỉ tạo `dang_ky.orders` (snapshot `customer_email`, `user_id = NULL`) và `dang_ky.payment_attempts`.
  2. Khách thực hiện thanh toán ➔ Payment Inbox Worker xác nhận tiền về và thực thi **Pre-Allocation Capacity Check**.
  3. Chỉ khi Capacity hợp lệ ➔ Mới ghi `dang_ky.payment_allocations`.
  4. Tìm `he_thong.nguoi_dung` theo `lower(trim(email))`:
     - Nếu đã có ➔ Gán `orders.user_id = existing_user.id`, tạo `lop_hoc.enrollments(status = 'active')`.
     - Nếu chưa có ➔ Tạo mới `he_thong.nguoi_dung(email, ho_ten, sdt, auth_user_id = NULL)`, tạo `lop_hoc.enrollments(status = 'active')`.
  5. Hệ thống gửi Email kích hoạt kèm Magic Link.
  6. Khi khách đăng nhập lần đầu bằng Google/Magic Link ➔ Better Auth verify email ➔ API thực thi Claim nguyên tử: `UPDATE he_thong.nguoi_dung SET auth_user_id = $better_auth_id WHERE lower(email) = lower($verified_email) AND (auth_user_id IS NULL OR auth_user_id = $better_auth_id)`.

### Máy chủ uỷ quyền OAuth cho client MCP (`.ai/DR-programs-va-mcp.md` D2)
Plugin `@better-auth/oauth-provider` trên chính Better Auth instance. Danh tính vẫn chỉ Google; access token gắn với người dùng Better Auth (`sub = auth."user".id`), resolve sang `nguoi_dung` cùng đường với cookie.

| Đường dẫn (origin = `BETTER_AUTH_URL`) | Ai gọi | Ghi chú |
|---|---|---|
| `GET /.well-known/oauth-authorization-server/api/auth` | client MCP | metadata RFC 8414; issuer = `<origin>/api/auth` |
| `GET /.well-known/openid-configuration/api/auth`, `GET /api/auth/.well-known/openid-configuration` | client MCP | metadata OIDC (cùng nội dung) |
| `GET /.well-known/oauth-protected-resource/mcp`, `GET /.well-known/oauth-protected-resource` | client MCP | metadata RFC 9728 của `/mcp`: `resource = <origin>/mcp`, `authorization_servers = [<origin>/api/auth]` |
| `POST /api/auth/oauth2/register` | client MCP, ẩn danh | DCR (RFC 7591); client được nối sẵn với tài nguyên `<origin>/mcp` |
| `GET /api/auth/oauth2/authorize` | trình duyệt | PKCE S256 bắt buộc; chưa đăng nhập ➔ `/oauth/dang-nhap`, chưa đồng ý ➔ `/oauth/dong-y` |
| `POST /api/auth/oauth2/consent` | trang `/oauth/dong-y` | `{accept, oauth_query}` ➔ `{url}` quay về client |
| `POST /api/auth/oauth2/token` | client MCP | `authorization_code` (kèm `code_verifier`, `resource`) và `refresh_token`; access token opaque 1 giờ |
| `POST /api/auth/oauth2/revoke` | client MCP | thu hồi access/refresh token |

- Token chỉ hợp lệ cho `/mcp` khi `aud` chứa đúng `<origin>/mcp` (`verifyMcpAccessToken`); token không có tài nguyên hoặc cấp cho tài nguyên khác bị từ chối.
- Không phiên đăng nhập nào tạo/sửa client hay tài nguyên qua endpoint quản trị của plugin; không có grant `client_credentials`.
- Bảng: 7 bảng `auth."oauth*"` (migration 040).

### Endpoint MCP (`.ai/DR-programs-va-mcp.md` D3)
`POST <origin>/mcp` — Streamable HTTP, stateless, trả JSON; ngoài prefix `/v1`. Chỉ nhận `Authorization: Bearer <access token>` của máy chủ trên (cookie không được nhận). Thiếu/sai token ➔ `401` + `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp"` (token sai thêm `error="invalid_token"`). `GET`/`DELETE /mcp` ➔ `405`.

Token resolve ra cùng actor với cookie. `tools/list` chỉ trả tool mà actor có ít nhất một role trong danh sách (RBAC không phân cấp, như `RbacGuard`). Lỗi nghiệp vụ trả `isError: true` với `{error: {code, message, details}}` — cùng `code` route REST trả.

| Tool | Roles | Gọi cùng service với | Ghi chú |
|---|---|---|---|
| `list_programs` | AA, SA | `GET /v1/admin/programs` | |
| `create_program` | AA | `POST /v1/programs` | |
| `list_courses` | AA, SA | `GET /v1/admin/courses`, `GET /v1/admin/programs/:id/courses` | `programId` ➔ cả chương trình; không có ➔ phân trang `limit`/`cursor` |
| `get_course` | AA, SA | `GET /v1/admin/curriculum-versions/:id` | course + mọi version, mỗi version cùng hình dạng R-28 |
| `create_course` | AA | `POST /v1/courses` | |
| `create_curriculum_version` | AA | `POST /v1/curriculum-versions` | |
| `add_lesson` | AA | `POST /v1/curriculum-versions/:id/lessons` | |
| `add_assignment` | AA | `POST /v1/lessons/:id/assignment` | version `draft` hoặc `published` |
| `publish_curriculum_version` | AA | `POST /v1/curriculum-versions/:id/publish` | audit `web.curriculum_version.publish` |
| `create_cohort` | AA | `POST /v1/cohorts` | |
| `add_cohort_sessions` | AA | `POST /v1/cohorts/:id/sessions` | |
| `assign_trainer` | AA, SA | `POST /v1/cohorts/:id/trainers` | audit `web.cohort.assign_trainer` |
| `open_enrollment` | AA | `POST /v1/cohorts/:id/open-enrollment` | audit `web.cohort.open_enrollment` |
| `grant_cohort_curriculum_access` | AA | `POST /v1/cohorts/:id/curriculum-access` | audit `web.cohort.grant_curriculum_access` |
| `enrollment_stats` | AA, SA | — (roles theo `GET /v1/admin/programs`) | program ➔ course ➔ cohort: `capacity`, `enrollmentsByStatus` (8 trạng thái), `seatsTaken` = số chỗ đã chiếm theo INV-006 (`EnrollmentService.countConsumedSeatsByCohort`: enrollment active + suspended cộng suất giữ chỗ `dang_ky.orders` còn hạn), cùng số với `enrolled_count` của R-26; `seatsLeft` = capacity − seatsTaken, không âm |
| `list_cohort_students` | AA, SA | — (roles theo `GET /v1/admin/programs`) | mỗi enrollment chỉ `{name: ho_ten, status}` |

- Lệnh ghi qua MCP ghi `audit_logs` đúng như route REST tương ứng (cùng `action`), `kenh` = `mcp` (route REST ghi `web`), `actor_id` = chủ token, `ip_address`/`user_agent` = `NULL`.

Tool học viên (role `student`; mọi tool lấy actor từ token, không nhận `userId`; chỉ dữ liệu của chính học viên):

| Tool | Gọi cùng service với | Ghi chú |
|---|---|---|
| `my_enrollments` | `GET /v1/me/enrollments` | lọc `status` |
| `my_schedule` | `GET /v1/me/cohorts/:id/sessions` | cùng cổng `CohortScope` (không ghi danh ➔ `FORBIDDEN`); trả hết các trang; buổi chưa mở che tên bài + `meeting_*` như R-03 |
| `my_assignments` | `GET /v1/me/assignments` | |
| `my_upcoming` | `GET /v1/me/cohorts/:id/sessions`, `GET /v1/me/assignments` | buổi sắp tới (thứ tự + `is_rescheduled` của bản ghi "sắp tới", nội dung che theo R-03) và bài `open`/`needs_revision`, hạn gần trước |
| `my_grades` | `GET /v1/me/assignments/:id/submissions` | một bài hoặc mọi bài đã nộp; điểm, trạng thái chấm, nhận xét |
| `get_session_materials` | `GET /v1/me/cohort-sessions/:id` | R-40 |
| `get_lesson` | — (roles theo `GET /v1/me/cohort-sessions/:id`) | enrollment `active`/`completed` ở lớp mà bài thuộc version lớp ghim VÀ có buổi đã release, hoặc version được cấp ở `cohort_curriculum_access` (mọi bài); khác ➔ `404 NOT_FOUND` |
| `save_assignment_draft` | `PUT /v1/me/assignments/:id/draft` | |
| `create_submission_upload_link` | `POST /v1/me/assignments/:id/upload-intents` (cổng mở bài) | link `<HNCA_WEB_BASE_URL>/nop-file?t=<token>`, dùng một lần, 30 phút, gắn học viên + bài + lớp |
| `my_pending_uploads` | — (roles theo `POST /v1/assignments/:id/submissions`) | vé upload chưa gắn bài nộp, còn hạn, file đã có trên R2 (cùng bước xác nhận lúc nộp) |
| `submit_assignment` | `POST /v1/assignments/:id/submissions` | cùng luật lượt nộp, enrollment, idempotency; mô tả tool bắt client cho học viên xem nội dung và xác nhận trước khi gọi |

- Route REST của học viên không ghi `audit_logs`; tool học viên cũng không. Dòng ghi mang actor qua `enrollment_id` (bài nộp, nháp) hoặc `user_id` (link tải file).

### Trang tải file cho MCP (`.ai/DR-programs-va-mcp.md` D3b)
Trang `apps/web` `/nop-file?t=<token>` dùng phiên cookie của chính học viên; hai route (AuthGuard + `@Roles("student")`, token trong body):

| Route | Body | Kết quả |
|---|---|---|
| `POST /v1/me/upload-links/inspect` | `{token}` | `200 {assignment: {id, title}, cohort: {id, code, title}, expires_at}` |
| `POST /v1/me/upload-links/upload-intents` | `{token, file_name, mime_type, size_bytes}` | `201 {upload_id, upload_url, expires_at}` — cùng cổng/giới hạn với `POST /v1/me/assignments/:id/upload-intents`; link đánh dấu đã dùng sau khi có vé |

- Token sai, của tài khoản khác, đã dùng hoặc hết hạn ➔ `400 INVALID_OR_EXPIRED_TOKEN` (không phân biệt). Lỗi của cổng (MIME, dung lượng, lượt nộp…) trả mã của cổng và không đốt link.
- Bảng `lop_hoc.submission_upload_links` (migration 043) chỉ lưu SHA-256 của token.

---

## 2. Kiến Trúc Thanh Toán Đa Cổng (Inbox Pattern & Allocations Ledger)

```
[PAYMENT PROVIDER] (SePay, payOS, Stripe, MoMo)
        │
        ▼ (POST /v1/webhooks/:provider/:connection_code)
[FAST WEBHOOK INGESTION]
  ├─ Verify signature raw bytes with Connection Bundle
  ├─ INSERT INTO dang_ky.payment_provider_events (Transactional Inbox: status = 'received')
  └─ FAST ACK ➔ Return HTTP 200 {"success": true} (< 100ms)
        │
        ▼ (Asynchronous Lease Polling via SKIP LOCKED)
[PAYMENT INBOX WORKER]
  ├─ Claim Lease: UPDATE status = 'processing', next_attempt_at = now() + 5m
  ├─ Ingest Payment ➔ INSERT INTO dang_ky.payments (Sự thật tài chính bất biến)
  ├─ Register Identifiers ➔ INSERT INTO dang_ky.payment_provider_identifiers
  ├─ Lock Target Order (SELECT FOR UPDATE)
  ├─ Pre-Allocation Check:
  │    ├─ Reservation valid? ➔ YES ➔ Allocate
  │    └─ Reservation expired? ➔ Lock Cohort (SELECT FOR UPDATE)
  │         ├─ Capacity available? ➔ YES ➔ Allocate
  │         └─ Cohort full? ➔ NO ➔ DO NOT allocate ➔ INSERT INTO payment_reconciliation_cases
  ├─ Net Allocated Amount Check (SUM(active allocations) == order.final_amount) ➔ order.status = 'paid'
  ├─ Resolve / Claim User ➔ Create lop_hoc.enrollments
  └─ Emit Domain Event ➔ INSERT INTO he_thong.outbox_events
```

---

## 3. Database Schema Chuẩn Hóa (PostgreSQL DDL)

### 3.0. Changelog DDL v4.7 → v4.8 (Reconciliation Freeze)

Toàn bộ thay đổi dưới đây đã được Panda duyệt ngày 20/08/2026 và **đã hiện thực hóa** thành `db/migrations/001..007.sql`. DDL trong file markdown này và file SQL phải luôn khớp — SQL là bản thi hành, markdown là bản giải thích.

| # | Bảng | Thay đổi | Đóng blocker |
|---|---|---|---|
| 1 | `he_thong.telegram_accounts` | `+ UNIQUE(user_id)` | `CONTRA-02` |
| 2 | `lop_hoc.cohort_sessions` | `+ duration_minutes INT NOT NULL DEFAULT 120` → mở khoá `end_time` cho API-BOT-18 | `CONTRA-06` |
| 3 | `lop_hoc.assignment_submissions` | `+ external_url TEXT` + `CHECK` bắt buộc có ít nhất một dạng nội dung | `CONTRA-10` |
| 4 | `ho_tro.escalation_tickets` | `bot_context` → `context_summary`; `+ reason`; **XOÁ `answer_text`**; `+ closed_at`, `close_reason` (vocabulary theo SPEC-bot §4.14), `reopen_count`, `updated_at`; mở rộng status enum (`reopened`, `resolved`) | `CONTRA-03` |
| 5 | `he_thong.outbox_events` | `+ status`, `max_attempts`, `lease_token`, `lease_expires_at`, `dead_letter_metadata` + 2 CHECK invariant + 3 partial index | `CONTRA-01` |
| 6 | `he_thong.notification_deliveries` | `+ 'processing'`, `'dead_letter'` vào status enum; `+ max_attempts`, `lease_token`, `lease_expires_at`, `dead_letter_metadata` + 2 CHECK + 2 partial index | `D-02` |
| 7 | `he_thong.notifications` | `user_id` → NULLABLE; `+ target_type`, `telegram_context_id` + CHECK exactly-one-target | `D-03` |

**Bổ sung v4.12 (`db/migrations/015`, Panda duyệt 06/09/2026):** `lop_hoc.cohort_sessions` đổi tên
`zoom_meeting_id`/`zoom_join_url`/`zoom_recording_id` → `meeting_id`/`meeting_url`/`meeting_recording_id`
và **thêm `meeting_provider`, `meeting_passcode`**. Lý do: tên cột khoá cứng nhà cung cấp, và thiếu
hẳn chỗ chứa passcode nên có meeting id vẫn không vào được lớp. `attendance_records.source` giữ
nguyên giá trị `'zoom_webhook'` — đó là **tên nguồn dữ liệu có thật**, không phải tên cột.

**Nguyên tắc DDL v4.8:** invariant nào có thể diễn tả bằng `CHECK` hoặc partial `UNIQUE` thì **phải** đặt ở tầng DB, không để riêng ở tầng application. Lý do: `hnca-api` và `hnca-worker` là hai codebase khác nhau cùng ghi vào một số bảng — invariant chỉ sống ở application layer sẽ bị một trong hai bên bỏ sót.



Tất cả bảng đều sử dụng chuẩn `BIGINT GENERATED ALWAYS AS IDENTITY`.

### 3.1. Identity, Users & Roles

```sql
CREATE SCHEMA IF NOT EXISTS he_thong;
CREATE SCHEMA IF NOT EXISTS lop_hoc;
CREATE SCHEMA IF NOT EXISTS dang_ky;
CREATE SCHEMA IF NOT EXISTS ho_tro;

-- 1. Tài khoản Người dùng tập trung (Case-Insensitive Email)
CREATE TABLE he_thong.nguoi_dung (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  auth_user_id        TEXT UNIQUE, -- NULL khi tạo qua Payment, gắn khi Claim
  email               TEXT NOT NULL,
  ho_ten              TEXT NOT NULL,
  avatar_url          TEXT,
  sdt                 TEXT,
  is_active           BOOLEAN DEFAULT TRUE,
  created_at          TIMESTAMPTZ DEFAULT now(),
  updated_at          TIMESTAMPTZ DEFAULT now()
);
CREATE UNIQUE INDEX uq_users_email_normalized ON he_thong.nguoi_dung (lower(trim(email)));

-- 2. Phân quyền Người dùng (RBAC Table)
CREATE TABLE he_thong.user_roles (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id) ON DELETE CASCADE,
  role                TEXT NOT NULL CHECK (role IN ('student', 'trainer', 'mentor', 'academic_admin', 'finance_admin', 'super_admin')),
  granted_at          TIMESTAMPTZ DEFAULT now(),
  UNIQUE(user_id, role)
);

-- 3. Liên kết tài khoản Telegram
CREATE TABLE he_thong.telegram_accounts (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT NOT NULL UNIQUE REFERENCES he_thong.nguoi_dung(id) ON DELETE CASCADE,
  telegram_user_id    BIGINT UNIQUE NOT NULL,
  telegram_username   TEXT,
  linked_at           TIMESTAMPTZ DEFAULT now()
);
-- CONTRA-02 (v4.8): UNIQUE(user_id) khoá cứng invariant 1-1 mà cross-core §2 yêu cầu.
-- Không có nó, một user link được nhiều tài khoản Telegram → actor context resolve ra nhiều danh tính.

-- 4. Bảng Audit Log Bất Biến (Append-only)
CREATE TABLE he_thong.audit_logs (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id            BIGINT REFERENCES he_thong.nguoi_dung(id),
  action              TEXT NOT NULL,
  resource_type       TEXT NOT NULL,
  resource_id         BIGINT NOT NULL,
  before_state        JSONB,
  after_state         JSONB,
  reason              TEXT,
  ip_address          TEXT,
  user_agent          TEXT,
  created_at          TIMESTAMPTZ DEFAULT now(),
  kenh                TEXT CHECK (kenh IS NULL OR kenh IN ('web','bot','zalo','mcp','worker','website'))  -- migration 044, 'website' từ 074; NULL = dòng ghi trước 044
);
```

### 3.2. Curriculum & Versioning Engine

```sql
-- 5. Chương trình đào tạo (Course)
CREATE TABLE lop_hoc.courses (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug                TEXT UNIQUE NOT NULL,
  title               TEXT NOT NULL,
  description         TEXT,
  thumbnail_key       TEXT,
  is_published        BOOLEAN DEFAULT TRUE,
  created_at          TIMESTAMPTZ DEFAULT now(),
  updated_at          TIMESTAMPTZ DEFAULT now()
);

-- 6. Phiên bản Nội dung Chương trình (Curriculum Versions)
CREATE TABLE lop_hoc.curriculum_versions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  course_id           BIGINT NOT NULL REFERENCES lop_hoc.courses(id),
  version_code        TEXT NOT NULL,
  title               TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  created_at          TIMESTAMPTZ DEFAULT now(),
  updated_at          TIMESTAMPTZ DEFAULT now(),
  UNIQUE(course_id, version_code)
);

-- 7. Bài học thuộc Phiên bản (Lessons)
CREATE TABLE lop_hoc.lessons (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  curriculum_version_id BIGINT NOT NULL REFERENCES lop_hoc.curriculum_versions(id),
  order_index         INT NOT NULL,
  title               TEXT NOT NULL,
  description         TEXT,
  video_provider      TEXT DEFAULT 'youtube' CHECK (video_provider IN ('youtube', 'cloudflare_stream')),
  video_id            TEXT,
  completion_policy   TEXT NOT NULL DEFAULT 'video_and_submission' 
                      CHECK (completion_policy IN ('video_only', 'video_and_submission', 'submission_passed', 'manual')),
  created_at          TIMESTAMPTZ DEFAULT now()
);

-- 8. Bài tập chuẩn gắn với Lesson
CREATE TABLE lop_hoc.assignments (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lesson_id           BIGINT UNIQUE NOT NULL REFERENCES lop_hoc.lessons(id),
  title               TEXT NOT NULL,
  prompt_markdown     TEXT NOT NULL,
  max_score           NUMERIC(4,2) DEFAULT 10.0,
  passing_score       NUMERIC(4,2) DEFAULT 5.0,
  max_attempts        INT DEFAULT 10,
  created_at          TIMESTAMPTZ DEFAULT now()
);

-- 9. Học liệu chuẩn gắn với Lesson
CREATE TABLE lop_hoc.lesson_resources (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lesson_id           BIGINT NOT NULL REFERENCES lop_hoc.lessons(id),
  title               TEXT NOT NULL,
  resource_type       TEXT NOT NULL CHECK (resource_type IN ('slide_pdf', 'template_file', 'external_link')),
  storage_key         TEXT,
  external_url        TEXT,
  file_size_bytes     BIGINT
);
```

**Snapshot của lớp và version mới** (`.ai/DR-programs-va-mcp.md` D4, migration 039):
- Lớp ghim một `curriculum_version_id` suốt đời. Version `published`/`archived` không nhận INSERT/UPDATE
  trên `lessons`, `assignments`, `lesson_resources` (trigger DB). Muốn đổi nội dung ⇒ clone sang version
  draft mới, sửa, publish.
- **Luật vận hành R2:** version mới dùng `storage_key` MỚI cho mọi file trên R2; KHÔNG BAO GIỜ ghi đè một
  object mà version đã publish đang tham chiếu. DB không chặn được việc ghi đè object trên R2 — ghi đè là
  đổi nội dung của snapshot mà lớp cũ đang học.
- `lop_hoc.cohort_curriculum_access` cấp thêm version để học viên của lớp đọc làm tài liệu tham khảo. Chỉ
  nhận version `published` của cùng khoá và MỚI HƠN version lớp đang ghim (`id` lớn hơn — `id` là identity
  tăng theo thứ tự tạo). Version đang ghim và version cũ hơn bị từ chối ở cả service lẫn trigger DB, vì
  đường đọc version được cấp (`get_lesson`) trả mọi bài của version đó, kể cả bài lớp chưa release.

### 3.3. Cohorts, Sessions, Enrollments & Attendance

```sql
-- 10. Lớp học cụ thể (Cohort)
CREATE TABLE lop_hoc.cohorts (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  course_id           BIGINT NOT NULL REFERENCES lop_hoc.courses(id),
  curriculum_version_id BIGINT NOT NULL REFERENCES lop_hoc.curriculum_versions(id),
  code                TEXT UNIQUE NOT NULL,
  title               TEXT NOT NULL,
  capacity            INT NOT NULL DEFAULT 30,
  start_date          DATE NOT NULL,
  end_date            DATE,
  timezone            TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  telegram_group_id   BIGINT,
  status              TEXT NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft', 'enrollment_open', 'upcoming', 'in_progress', 'completed', 'archived')),
  created_at          TIMESTAMPTZ DEFAULT now(),
  updated_at          TIMESTAMPTZ DEFAULT now()
);

-- 11. Buổi học thực tế của Cohort (Cohort Sessions)
CREATE TABLE lop_hoc.cohort_sessions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_id           BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  lesson_id           BIGINT NOT NULL REFERENCES lop_hoc.lessons(id),
  session_date        TIMESTAMPTZ NOT NULL,
  duration_minutes    INT NOT NULL DEFAULT 120 CHECK (duration_minutes BETWEEN 15 AND 600),
  meeting_provider    TEXT,     -- 'zoom' | 'google_meet' | ... — KHÔNG enum cứng, nhà cung cấp đổi được
  meeting_id          TEXT,
  meeting_url         TEXT,
  meeting_passcode    TEXT,
  meeting_recording_id TEXT,
  assignment_deadline TIMESTAMPTZ,
  calendar_event_uid  TEXT NOT NULL,
  calendar_sequence   INT NOT NULL DEFAULT 0,
  release_policy      TEXT NOT NULL DEFAULT 'scheduled' CHECK (release_policy IN ('scheduled', 'manual_open', 'locked')),
  released_at         TIMESTAMPTZ,
  status              TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'live', 'completed', 'cancelled')),
  created_at          TIMESTAMPTZ DEFAULT now(),
  updated_at          TIMESTAMPTZ DEFAULT now()
);

-- 12. Ghi danh Học viên vào Lớp (Enrollments)
CREATE TABLE lop_hoc.enrollments (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  cohort_id           BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  order_id            BIGINT, -- FK gắn sau
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'active', 'suspended', 'withdrawn', 'deferred', 'transferred', 'completed', 'refunded')),
  enrolled_at         TIMESTAMPTZ DEFAULT now(),
  activated_at        TIMESTAMPTZ,
  completed_at        TIMESTAMPTZ,
  UNIQUE(user_id, cohort_id)
);

-- 13. Điểm danh Chuyên cần (Attendance Records)
CREATE TABLE lop_hoc.attendance_records (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrollment_id       BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id),
  cohort_session_id   BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  status              TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('present', 'late', 'absent', 'excused', 'unknown')),
  attendance_minutes  INT DEFAULT 0,
  source              TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'zoom_webhook', 'csv_import')),
  updated_by          BIGINT REFERENCES he_thong.nguoi_dung(id),
  updated_at          TIMESTAMPTZ DEFAULT now(),
  UNIQUE(enrollment_id, cohort_session_id)
);

-- 14. Lịch sử thay đổi lịch học (Session Schedule Audit Trail)
CREATE TABLE lop_hoc.session_schedule_changes (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id          BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  old_session_date    TIMESTAMPTZ NOT NULL,
  new_session_date    TIMESTAMPTZ NOT NULL,
  old_deadline        TIMESTAMPTZ,
  new_deadline        TIMESTAMPTZ,
  reason              TEXT NOT NULL,
  changed_by          BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  created_at          TIMESTAMPTZ DEFAULT now()
);

-- 15. Phân công Trainer (Trainer Assignments)
CREATE TABLE lop_hoc.trainer_assignments (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trainer_id          BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  cohort_id           BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  role                TEXT NOT NULL DEFAULT 'lead_trainer' CHECK (role IN ('lead_trainer', 'mentor', 'assistant')),
  assigned_at         TIMESTAMPTZ DEFAULT now(),
  UNIQUE(trainer_id, cohort_id)
);

-- 16. Bảo lưu Học viên (Enrollment Deferrals)
CREATE TABLE lop_hoc.enrollment_deferrals (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  from_enrollment_id  BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id),
  to_enrollment_id    BIGINT REFERENCES lop_hoc.enrollments(id),
  reason              TEXT NOT NULL,
  expires_at          TIMESTAMPTZ NOT NULL,
  approved_by         BIGINT REFERENCES he_thong.nguoi_dung(id),
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'redeemed', 'expired', 'cancelled')),
  created_at          TIMESTAMPTZ DEFAULT now()
);

-- 17. Công nhận Tiến độ khi chuyển khóa (Credit Transfer Mapping)
CREATE TABLE lop_hoc.enrollment_credit_mappings (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  new_enrollment_id   BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id),
  source_enrollment_id BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id),
  new_lesson_id       BIGINT NOT NULL REFERENCES lop_hoc.lessons(id),
  source_lesson_id    BIGINT NOT NULL REFERENCES lop_hoc.lessons(id),
  credit_type         TEXT NOT NULL DEFAULT 'equivalent' CHECK (credit_type IN ('equivalent', 'manual_approved', 'must_retake')),
  approved_by         BIGINT REFERENCES he_thong.nguoi_dung(id)
);
```

### 3.4. Commercial Engine: Multi-Connection, Attempts, Allocations, Inbox & Reconciliation Cases

```sql
-- 18. Danh mục Cổng & Connections
CREATE TABLE dang_ky.payment_providers (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code                TEXT UNIQUE NOT NULL, -- 'sepay', 'payos', 'stripe', 'momo', 'manual_bank'
  display_name        TEXT NOT NULL,
  provider_type       TEXT NOT NULL CHECK (provider_type IN ('bank_transfer_qr', 'gateway_checkout', 'manual')),
  is_active           BOOLEAN DEFAULT TRUE,
  created_at          TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE dang_ky.payment_provider_connections (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider_id         BIGINT NOT NULL REFERENCES dang_ky.payment_providers(id),
  code                TEXT UNIQUE NOT NULL, -- 'sepay_prod_vcb', 'stripe_live'
  environment         TEXT NOT NULL CHECK (environment IN ('sandbox', 'live')),
  secret_ref          TEXT NOT NULL, -- Reference tới Credential Bundle trong Secret Manager
  config_json         JSONB, -- Non-secret config: {"api_base_url": "https://userapi.sepay.vn/v2"}
  is_active           BOOLEAN DEFAULT TRUE,
  created_at          TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE dang_ky.payment_receiving_accounts (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  connection_id       BIGINT NOT NULL REFERENCES dang_ky.payment_provider_connections(id),
  provider_account_id TEXT, -- SePay Bank Account UUID
  bank_code           TEXT NOT NULL, -- 'VCB', 'ACB', 'MB'
  account_number      TEXT NOT NULL,
  account_holder_name TEXT NOT NULL,
  is_active           BOOLEAN DEFAULT TRUE,
  created_at          TIMESTAMPTZ DEFAULT now(),
  UNIQUE(connection_id, account_number)
);

-- 19. Coupons & Prices
CREATE TABLE dang_ky.coupons (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code                TEXT UNIQUE NOT NULL,
  discount_type       TEXT NOT NULL CHECK (discount_type IN ('fixed_amount', 'percentage')),
  discount_value      NUMERIC(12,2) NOT NULL,
  starts_at           TIMESTAMPTZ NOT NULL,
  expires_at          TIMESTAMPTZ NOT NULL,
  max_redemptions     INT DEFAULT 100,
  is_active           BOOLEAN DEFAULT TRUE,
  created_at          TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE dang_ky.coupon_redemptions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  coupon_id           BIGINT NOT NULL REFERENCES dang_ky.coupons(id),
  order_id            BIGINT NOT NULL, -- FK gắn sau
  user_id             BIGINT REFERENCES he_thong.nguoi_dung(id),
  redeemed_at         TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE dang_ky.cohort_prices (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_id           BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  price_amount        NUMERIC(12,2) NOT NULL,
  currency            TEXT NOT NULL DEFAULT 'VND',
  is_active           BOOLEAN DEFAULT TRUE,
  created_at          TIMESTAMPTZ DEFAULT now()
);
CREATE UNIQUE INDEX uq_one_active_price_per_cohort ON dang_ky.cohort_prices(cohort_id) WHERE is_active = TRUE;

-- 20. Đơn hàng Nội bộ (Orders Snapshot)
CREATE TABLE dang_ky.orders (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_code          TEXT UNIQUE NOT NULL, -- 'HNCA-2026-000123'
  cohort_id           BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  user_id             BIGINT REFERENCES he_thong.nguoi_dung(id),
  customer_name       TEXT NOT NULL,
  customer_email      TEXT NOT NULL,
  customer_phone      TEXT NOT NULL,
  telegram_username   TEXT,
  list_price          NUMERIC(12, 2) NOT NULL,
  discount_amount     NUMERIC(12, 2) DEFAULT 0,
  final_amount        NUMERIC(12, 2) NOT NULL,
  currency            TEXT NOT NULL DEFAULT 'VND',
  coupon_code         TEXT,
  status              TEXT NOT NULL DEFAULT 'pending_payment'
                      CHECK (status IN ('draft', 'pending_payment', 'partially_paid', 'paid', 'expired', 'cancelled', 'refunded')),
  reserved_until      TIMESTAMPTZ, -- Soft Reservation 30 phút
  paid_at             TIMESTAMPTZ,
  expired_at          TIMESTAMPTZ,
  cancelled_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ DEFAULT now(),
  updated_at          TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE lop_hoc.enrollments ADD CONSTRAINT fk_enrollments_order FOREIGN KEY (order_id) REFERENCES dang_ky.orders(id);
ALTER TABLE dang_ky.coupon_redemptions ADD CONSTRAINT fk_coupon_redemptions_order FOREIGN KEY (order_id) REFERENCES dang_ky.orders(id);
CREATE UNIQUE INDEX uq_coupon_order ON dang_ky.coupon_redemptions(coupon_id, order_id);

-- 21. Lần Thử Thanh Toán (Payment Attempts)
CREATE TABLE dang_ky.payment_attempts (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id            BIGINT NOT NULL REFERENCES dang_ky.orders(id),
  connection_id       BIGINT NOT NULL REFERENCES dang_ky.payment_provider_connections(id),
  receiving_account_id BIGINT REFERENCES dang_ky.payment_receiving_accounts(id),
  payment_code        TEXT, -- Provider-specific Code (VD: 'HNCA7F4A92BC')
  provider_reference  TEXT, -- Stripe pi_xxx hoặc payOS orderCode
  expected_amount     NUMERIC(12, 2) NOT NULL,
  currency            TEXT NOT NULL DEFAULT 'VND',
  status              TEXT NOT NULL DEFAULT 'created'
                      CHECK (status IN ('created', 'pending', 'succeeded', 'failed', 'expired', 'cancelled')),
  expires_at          TIMESTAMPTZ,
  instruction_json    JSONB,
  created_at          TIMESTAMPTZ DEFAULT now(),
  updated_at          TIMESTAMPTZ DEFAULT now()
);
CREATE UNIQUE INDEX uq_attempt_provider_ref ON dang_ky.payment_attempts(connection_id, provider_reference) WHERE provider_reference IS NOT NULL;
CREATE UNIQUE INDEX uq_attempt_payment_code ON dang_ky.payment_attempts(connection_id, payment_code) WHERE payment_code IS NOT NULL;

-- 22. Transactional Inbox cho Webhook (Fast-ACK < 100ms)
CREATE TABLE dang_ky.payment_provider_events (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  connection_id       BIGINT NOT NULL REFERENCES dang_ky.payment_provider_connections(id),
  provider_event_key  TEXT NOT NULL, -- SePay payload.id hoặc Stripe evt_xxx
  event_type          TEXT,
  request_headers_json JSONB,
  verification_meta   JSONB,
  payload_json        JSONB NOT NULL,
  raw_body            TEXT NOT NULL,
  processing_status   TEXT NOT NULL DEFAULT 'received' CHECK (processing_status IN ('received', 'processing', 'processed', 'ignored', 'failed')),
  attempts            INT NOT NULL DEFAULT 0,
  next_attempt_at     TIMESTAMPTZ DEFAULT now(),
  processing_started_at TIMESTAMPTZ,
  received_at         TIMESTAMPTZ DEFAULT now(),
  processed_at        TIMESTAMPTZ,
  error_message       TEXT,
  UNIQUE(connection_id, provider_event_key)
);

-- 23. Sổ cái Giao dịch Thanh toán Bất Biến (Payments Ledger)
CREATE TABLE dang_ky.payments (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  connection_id       BIGINT NOT NULL REFERENCES dang_ky.payment_provider_connections(id),
  amount              NUMERIC(12, 2) NOT NULL,
  currency            TEXT NOT NULL DEFAULT 'VND',
  direction           TEXT NOT NULL DEFAULT 'in' CHECK (direction IN ('in', 'out')),
  raw_description     TEXT,
  bank_reference      TEXT,
  account_number      TEXT,
  provider_metadata   JSONB,
  ingest_source       TEXT NOT NULL CHECK (ingest_source IN ('webhook', 'reconciliation', 'manual')),
  transaction_at      TIMESTAMPTZ NOT NULL,
  received_at         TIMESTAMPTZ DEFAULT now(),
  created_at          TIMESTAMPTZ DEFAULT now()
);

-- 24. Sổ cái Phân bổ Thanh toán (Payment Allocations Ledger)
CREATE TABLE dang_ky.payment_allocations (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_id          BIGINT NOT NULL REFERENCES dang_ky.payments(id),
  order_id            BIGINT NOT NULL REFERENCES dang_ky.orders(id),
  payment_attempt_id  BIGINT REFERENCES dang_ky.payment_attempts(id),
  allocated_amount    NUMERIC(12, 2) NOT NULL,
  match_method        TEXT NOT NULL CHECK (match_method IN ('payment_code', 'provider_reference', 'manual', 'reconciliation')),
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
  matched_by          BIGINT REFERENCES he_thong.nguoi_dung(id),
  created_at          TIMESTAMPTZ DEFAULT now(),
  reversed_at         TIMESTAMPTZ
);

-- 25. Bảng Mapping Đa Định Danh Provider
CREATE TABLE dang_ky.payment_provider_identifiers (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_id          BIGINT NOT NULL REFERENCES dang_ky.payments(id) ON DELETE CASCADE,
  connection_id       BIGINT NOT NULL REFERENCES dang_ky.payment_provider_connections(id),
  identifier_type     TEXT NOT NULL, -- 'webhook_id', 'api_v2_uuid', 'bank_reference'
  identifier_value    TEXT NOT NULL,
  created_at          TIMESTAMPTZ DEFAULT now(),
  UNIQUE(connection_id, identifier_type, identifier_value)
);

-- 26. Hộp Thư Xử Lý Sự Vụ Đối Soát (Payment Reconciliation Cases Hub)
CREATE TABLE dang_ky.payment_reconciliation_cases (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_id          BIGINT NOT NULL REFERENCES dang_ky.payments(id),
  order_id            BIGINT REFERENCES dang_ky.orders(id),
  case_type           TEXT NOT NULL CHECK (case_type IN (
    'late_payment_capacity_full',
    'ambiguous_transaction_match',
    'unmatched_payment',
    'overpayment',
    'identifier_conflict'
  )),
  status              TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'assigned', 'resolved', 'refunded', 'ignored')),
  metadata_json       JSONB,
  assigned_to         BIGINT REFERENCES he_thong.nguoi_dung(id),
  resolved_by         BIGINT REFERENCES he_thong.nguoi_dung(id),
  created_at          TIMESTAMPTZ DEFAULT now(),
  resolved_at         TIMESTAMPTZ
);

-- 27. Cursor Đối Soát Reconciliation Cho Worker
CREATE TABLE dang_ky.payment_reconciliation_cursors (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  connection_id       BIGINT NOT NULL REFERENCES dang_ky.payment_provider_connections(id),
  provider_account_id TEXT,
  cursor_value        TEXT,
  last_success_at     TIMESTAMPTZ,
  updated_at          TIMESTAMPTZ DEFAULT now(),
  UNIQUE(connection_id, provider_account_id)
);

-- 28. Sổ cái Hoàn tiền & Items (Hỗ trợ Multi-Payment Refund)
CREATE TABLE dang_ky.refunds (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id            BIGINT NOT NULL REFERENCES dang_ky.orders(id),
  refund_type         TEXT NOT NULL CHECK (refund_type IN ('full_refund_guarantee', 'overpayment', 'admin_exception', 'payment_reversal')),
  execution_mode      TEXT NOT NULL DEFAULT 'manual' CHECK (execution_mode IN ('manual', 'provider_api')),
  total_amount        NUMERIC(12, 2) NOT NULL,
  reason              TEXT NOT NULL,
  requested_by        BIGINT REFERENCES he_thong.nguoi_dung(id),
  approved_by         BIGINT REFERENCES he_thong.nguoi_dung(id),
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'rejected')),
  requested_at        TIMESTAMPTZ DEFAULT now(),
  processed_at        TIMESTAMPTZ
);

CREATE TABLE dang_ky.refund_items (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  refund_id           BIGINT NOT NULL REFERENCES dang_ky.refunds(id) ON DELETE CASCADE,
  payment_id          BIGINT NOT NULL REFERENCES dang_ky.payments(id),
  amount              NUMERIC(12, 2) NOT NULL,
  provider_refund_id  TEXT,
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed')),
  processed_at        TIMESTAMPTZ
);

-- 29. Sổ cái Tín dụng Học phí (Tuition Credits Ledger)
CREATE TABLE dang_ky.tuition_credit_accounts (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT UNIQUE NOT NULL REFERENCES he_thong.nguoi_dung(id),
  balance_amount      NUMERIC(12, 2) NOT NULL DEFAULT 0,
  updated_at          TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE dang_ky.tuition_credit_transactions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id          BIGINT NOT NULL REFERENCES dang_ky.tuition_credit_accounts(id),
  transaction_type    TEXT NOT NULL CHECK (transaction_type IN ('grant_deferral', 'redeem_order', 'expire', 'admin_adjust', 'revoke')),
  amount              NUMERIC(12, 2) NOT NULL,
  order_id            BIGINT REFERENCES dang_ky.orders(id),
  reason              TEXT NOT NULL,
  expires_at          TIMESTAMPTZ,
  created_at          TIMESTAMPTZ DEFAULT now()
);
```

### 3.5. Progress, Submissions & Feedback Engine

```sql
-- 30. Tiến độ học bài (Lesson Progress)
CREATE TABLE lop_hoc.lesson_progress (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrollment_id       BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id) ON DELETE CASCADE,
  lesson_id           BIGINT NOT NULL REFERENCES lop_hoc.lessons(id),
  status              TEXT NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started', 'in_progress', 'completed')),
  video_position_sec  INT NOT NULL DEFAULT 0 CHECK (video_position_sec >= 0),
  video_percent       INT NOT NULL DEFAULT 0 CHECK (video_percent BETWEEN 0 AND 100),
  last_accessed_at    TIMESTAMPTZ DEFAULT now(),
  completed_at        TIMESTAMPTZ,
  UNIQUE(enrollment_id, lesson_id)
);

-- 31. Bài nộp của Học viên (Assignment Submissions with Attempts)
CREATE TABLE lop_hoc.assignment_submissions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrollment_id       BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id) ON DELETE CASCADE,
  assignment_id       BIGINT NOT NULL REFERENCES lop_hoc.assignments(id),
  attempt_no          INT NOT NULL DEFAULT 1,
  submission_text     TEXT,
  external_url        TEXT,
  files_meta          JSONB,
  is_late             BOOLEAN NOT NULL DEFAULT FALSE,
  status              TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'needs_revision', 'passed', 'superseded')),
  submitted_at        TIMESTAMPTZ DEFAULT now(),
  superseded_at       TIMESTAMPTZ,
  -- Migration 033 (`.ai/DC-nop-lai-khi-cho-cham.md`): `superseded` = bản đang chờ chấm đã bị học viên nộp lại;
  -- bản thay mang CÙNG `attempt_no`. `superseded_at` có giá trị khi và chỉ khi `status = 'superseded'`.
  CONSTRAINT assignment_submissions_superseded_at_consistent CHECK ((status = 'superseded') = (superseded_at IS NOT NULL)),
  -- CONTRA-10 (v4.8): bài nộp phải có ít nhất MỘT trong ba dạng nội dung.
  -- Chặn từ tầng DB thay vì chỉ ở DTO -> worker/admin script cũng không tạo được bài nộp rỗng.
  CONSTRAINT chk_submission_non_empty CHECK (
    submission_text IS NOT NULL
    OR external_url IS NOT NULL
    OR (files_meta IS NOT NULL AND jsonb_array_length(COALESCE(files_meta -> 'files', '[]'::jsonb)) > 0)
  )
);
-- CONTRA-10 (v4.8): `external_url` cho luồng nộp BTVN bằng link (Google Docs / Drive / Canva) -
-- đường nộp phổ biến nhất của học viên. Trước v4.8 không có nơi lưu URL.
-- Validation URL (scheme https, độ dài <= 2048) thực thi ở tầng DTO (Zod), không ở CHECK constraint.
-- Migration 033: số lượt duy nhất chỉ áp cho bản chưa bị thay (bản `superseded` cùng `attempt_no` với bản thay nó).
CREATE UNIQUE INDEX uq_submissions_live_attempt ON lop_hoc.assignment_submissions(enrollment_id, assignment_id, attempt_no)
  WHERE status <> 'superseded';

-- 32. Đánh giá & Chấm điểm của Trainer (Submission Reviews)
CREATE TABLE lop_hoc.submission_reviews (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  submission_id       BIGINT NOT NULL REFERENCES lop_hoc.assignment_submissions(id) ON DELETE CASCADE,
  reviewer_id         BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  status              TEXT NOT NULL CHECK (status IN ('needs_revision', 'passed')),
  score               NUMERIC(4, 2),
  feedback_text       TEXT NOT NULL,
  reviewed_at         TIMESTAMPTZ DEFAULT now()
);

-- 33. Mẫu Nhận xét nhanh của Trainer (Quick Feedback Templates)
CREATE TABLE lop_hoc.quick_feedback_templates (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trainer_id          BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  title               TEXT NOT NULL,
  content             TEXT NOT NULL,
  category            TEXT DEFAULT 'general',
  is_shared           BOOLEAN DEFAULT TRUE
);

-- 34. Ticket Chuyển tiếp Câu hỏi Khó cho Mentor (Escalation Tickets)
CREATE TABLE ho_tro.escalation_tickets (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  cohort_id           BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  cohort_session_id   BIGINT REFERENCES lop_hoc.cohort_sessions(id),
  telegram_chat_id    BIGINT,
  telegram_message_id BIGINT,
  question            TEXT NOT NULL,
  reason              TEXT,
  context_summary     TEXT,
  status              TEXT NOT NULL DEFAULT 'open'
                      CHECK (status IN ('open', 'assigned', 'answered', 'reopened', 'resolved', 'closed')),
  assigned_to         BIGINT REFERENCES he_thong.nguoi_dung(id),
  answered_at         TIMESTAMPTZ,
  closed_at           TIMESTAMPTZ,
  close_reason        TEXT CHECK (close_reason IN ('student_confirmed', 'auto_timeout_48h', 'admin_override', 'duplicate')),
  reopen_count        INT NOT NULL DEFAULT 0 CHECK (reopen_count >= 0),
  created_at          TIMESTAMPTZ DEFAULT now(),
  updated_at          TIMESTAMPTZ DEFAULT now()
);
-- CONTRA-03 (v4.8): `bot_context` -> `context_summary` (khớp vocabulary cross-core/bot).
-- `answer_text` bị XOÁ. Multi-turn là mô hình duy nhất -> mọi câu trả lời nằm ở ho_tro.escalation_messages (migration 007).
-- Web hiển thị "câu trả lời mới nhất": SELECT ... FROM ho_tro.escalation_messages
--   WHERE ticket_id = :id AND sender_type <> 'student' ORDER BY created_at DESC LIMIT 1.
```

### 3.6. Universal Forms Engine (Staff Anonymous & Identified Modes)

```sql
CREATE TABLE lop_hoc.forms (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code                TEXT UNIQUE NOT NULL,
  title               TEXT NOT NULL,
  created_at          TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE lop_hoc.form_versions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_id             BIGINT NOT NULL REFERENCES lop_hoc.forms(id),
  version_code        TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'archived')),
  created_at          TIMESTAMPTZ DEFAULT now(),
  UNIQUE(form_id, version_code)
);

CREATE TABLE lop_hoc.form_questions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_version_id     BIGINT NOT NULL REFERENCES lop_hoc.form_versions(id),
  order_index         INT NOT NULL,
  question_type       TEXT NOT NULL CHECK (question_type IN ('rating_5', 'nps_10', 'short_text', 'long_text', 'single_choice', 'multiple_choice')),
  label               TEXT NOT NULL,
  is_required         BOOLEAN DEFAULT TRUE,
  options_json        JSONB
);

CREATE TABLE lop_hoc.form_assignments (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_version_id     BIGINT NOT NULL REFERENCES lop_hoc.form_versions(id),
  target_type         TEXT NOT NULL CHECK (target_type IN ('cohort_session', 'cohort', 'course')),
  target_id           BIGINT NOT NULL,
  response_mode       TEXT NOT NULL DEFAULT 'anonymous_to_staff' CHECK (response_mode IN ('identified', 'anonymous_to_staff')),
  is_active           BOOLEAN DEFAULT TRUE
);

CREATE TABLE lop_hoc.form_participations (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_assignment_id  BIGINT NOT NULL REFERENCES lop_hoc.form_assignments(id),
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  submitted_at        TIMESTAMPTZ DEFAULT now(),
  UNIQUE(form_assignment_id, user_id)
);

CREATE TABLE lop_hoc.form_responses (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_assignment_id  BIGINT NOT NULL REFERENCES lop_hoc.form_assignments(id),
  user_id             BIGINT REFERENCES he_thong.nguoi_dung(id), -- NOT NULL nếu identified, NULL nếu anonymous_to_staff
  anonymous_token     TEXT,
  submitted_at        TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE lop_hoc.form_answers (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  response_id         BIGINT NOT NULL REFERENCES lop_hoc.form_responses(id) ON DELETE CASCADE,
  question_id         BIGINT NOT NULL REFERENCES lop_hoc.form_questions(id),
  number_value        NUMERIC(4, 2),
  text_value          TEXT,
  json_value          JSONB
);
```

### 3.7. Transactional Outbox, Consumer Tracking & Notifications

```sql
CREATE TABLE he_thong.outbox_events (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id            UUID UNIQUE NOT NULL,
  event_type          TEXT NOT NULL,
  aggregate_type      TEXT NOT NULL,
  aggregate_id        BIGINT NOT NULL,
  payload_json        JSONB NOT NULL,
  correlation_id      TEXT,
  schema_version      INT NOT NULL DEFAULT 1,
  occurred_at         TIMESTAMPTZ DEFAULT now(),
  -- === Operational columns (CONTRA-01, v4.8) ===
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'processing', 'published', 'failed', 'dead_letter')),
  published_at        TIMESTAMPTZ,
  next_attempt_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts            INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts        INT NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  lease_token         UUID,
  lease_expires_at    TIMESTAMPTZ,
  last_error          TEXT,
  dead_letter_metadata JSONB,
  -- INV-OUTBOX-01: status='published' <=> published_at IS NOT NULL. Khoá cứng ở tầng DB.
  CONSTRAINT chk_outbox_published_consistency CHECK (
    (status = 'published' AND published_at IS NOT NULL)
    OR (status <> 'published' AND published_at IS NULL)
  ),
  -- INV-OUTBOX-02: đang processing thì bắt buộc có lease; không processing thì không được giữ lease.
  CONSTRAINT chk_outbox_lease_consistency CHECK (
    (status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status <> 'processing' AND lease_token IS NULL AND lease_expires_at IS NULL)
  )
);

-- Index claim chính. Partial index để chỉ chứa các row đang chờ -> luôn nhỏ dù bảng có triệu row đã published.
CREATE INDEX idx_outbox_claim
  ON he_thong.outbox_events (next_attempt_at, id)
  WHERE status = 'pending';

-- Index reclaim lease hết hạn (§2.4 cross-core).
CREATE INDEX idx_outbox_lease_reclaim
  ON he_thong.outbox_events (lease_expires_at)
  WHERE status = 'processing';

-- Index alert dead letter.
CREATE INDEX idx_outbox_dead_letter
  ON he_thong.outbox_events (occurred_at DESC)
  WHERE status = 'dead_letter';

CREATE TABLE he_thong.consumer_processed_events (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  consumer_name       TEXT NOT NULL,
  event_id            UUID NOT NULL REFERENCES he_thong.outbox_events(event_id),
  processed_at        TIMESTAMPTZ DEFAULT now(),
  UNIQUE(consumer_name, event_id)
);

CREATE TABLE he_thong.notifications (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- D-03 (v4.8): user_id NULLABLE để hỗ trợ thông báo gửi tới Group/Staff Topic (cross-core §12.1).
  user_id             BIGINT REFERENCES he_thong.nguoi_dung(id),
  target_type         TEXT NOT NULL DEFAULT 'user'
                      CHECK (target_type IN ('user', 'telegram_context')),
  telegram_context_id BIGINT,  -- FK tới he_thong.telegram_contexts, thêm ở migration 007
  source_event_id     UUID,
  type                TEXT NOT NULL,
  title               TEXT NOT NULL,
  body                TEXT NOT NULL,
  data_json           JSONB,
  created_at          TIMESTAMPTZ DEFAULT now(),
  read_at             TIMESTAMPTZ,
  -- Đúng một target được set, không bao giờ cả hai hoặc không cái nào.
  CONSTRAINT chk_notification_target CHECK (
    (target_type = 'user' AND user_id IS NOT NULL AND telegram_context_id IS NULL)
    OR (target_type = 'telegram_context' AND telegram_context_id IS NOT NULL AND user_id IS NULL)
  ),
  -- read_at chỉ có nghĩa với thông báo cá nhân.
  CONSTRAINT chk_notification_read_scope CHECK (
    read_at IS NULL OR target_type = 'user'
  )
);
-- Dedupe fan-out: một event chỉ sinh một notification cho mỗi user.
CREATE UNIQUE INDEX uq_notifications_event_user
  ON he_thong.notifications(source_event_id, user_id)
  WHERE source_event_id IS NOT NULL AND user_id IS NOT NULL;
-- Dedupe fan-out cho group/staff topic.
CREATE UNIQUE INDEX uq_notifications_event_context
  ON he_thong.notifications(source_event_id, telegram_context_id)
  WHERE source_event_id IS NOT NULL AND telegram_context_id IS NOT NULL;

CREATE TABLE he_thong.notification_deliveries (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  notification_id     BIGINT NOT NULL REFERENCES he_thong.notifications(id) ON DELETE CASCADE,
  channel             TEXT NOT NULL CHECK (channel IN ('telegram', 'web', 'push_ios', 'push_android', 'email')),
  dedupe_key          TEXT UNIQUE,
  -- D-02 (v4.8): thêm 'processing' và 'dead_letter'. Thiếu chúng thì worker FSM không chạy được.
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'skipped', 'dead_letter')),
  attempts            INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts        INT NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  next_retry_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_token         UUID,
  lease_expires_at    TIMESTAMPTZ,
  sent_at             TIMESTAMPTZ,
  error_message       TEXT,
  dead_letter_metadata JSONB,
  CONSTRAINT chk_delivery_lease_consistency CHECK (
    (status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status <> 'processing' AND lease_token IS NULL AND lease_expires_at IS NULL)
  ),
  CONSTRAINT chk_delivery_sent_consistency CHECK (
    (status = 'sent' AND sent_at IS NOT NULL) OR (status <> 'sent')
  )
);

CREATE INDEX idx_deliveries_claim
  ON he_thong.notification_deliveries (next_retry_at, id)
  WHERE status = 'pending';

CREATE INDEX idx_deliveries_lease_reclaim
  ON he_thong.notification_deliveries (lease_expires_at)
  WHERE status = 'processing';

CREATE TABLE he_thong.user_devices (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  platform            TEXT NOT NULL CHECK (platform IN ('ios', 'android', 'web_pwa')),
  push_token          TEXT NOT NULL,
  is_active           BOOLEAN DEFAULT TRUE,
  last_seen_at        TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE he_thong.notification_preferences (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  notification_type   TEXT NOT NULL,
  telegram_enabled    BOOLEAN DEFAULT TRUE,
  web_enabled         BOOLEAN DEFAULT TRUE,
  push_enabled        BOOLEAN DEFAULT TRUE,
  email_enabled       BOOLEAN DEFAULT FALSE,
  UNIQUE(user_id, notification_type)
);
```

### 3.8. Required Indexes Strategy

```sql
CREATE INDEX idx_user_roles_user_id ON he_thong.user_roles(user_id);
CREATE INDEX idx_curriculum_versions_course_id ON lop_hoc.curriculum_versions(course_id);
CREATE INDEX idx_lessons_curriculum_version_id ON lop_hoc.lessons(curriculum_version_id);
CREATE INDEX idx_cohorts_course_id ON lop_hoc.cohorts(course_id);
CREATE INDEX idx_cohort_sessions_cohort_id ON lop_hoc.cohort_sessions(cohort_id);
CREATE INDEX idx_enrollments_user_id ON lop_hoc.enrollments(user_id);
CREATE INDEX idx_enrollments_cohort_id ON lop_hoc.enrollments(cohort_id);
CREATE INDEX idx_attendance_cohort_session_id ON lop_hoc.attendance_records(cohort_session_id);
CREATE INDEX idx_orders_cohort_id ON dang_ky.orders(cohort_id);
CREATE INDEX idx_orders_user_id ON dang_ky.orders(user_id);
CREATE INDEX idx_payment_attempts_order ON dang_ky.payment_attempts(order_id);
CREATE INDEX idx_payment_allocations_order ON dang_ky.payment_allocations(order_id);
CREATE INDEX idx_payment_allocations_payment ON dang_ky.payment_allocations(payment_id);
CREATE INDEX idx_reconciliation_cases_payment ON dang_ky.payment_reconciliation_cases(payment_id);
CREATE INDEX idx_submissions_assignment_id ON lop_hoc.assignment_submissions(assignment_id);
CREATE INDEX idx_submission_reviews_submission_id ON lop_hoc.submission_reviews(submission_id);
CREATE INDEX idx_notifications_user_id ON he_thong.notifications(user_id);
CREATE INDEX idx_notification_deliveries_notification_id ON he_thong.notification_deliveries(notification_id);

CREATE UNIQUE INDEX uq_enrollments_order ON lop_hoc.enrollments(order_id) WHERE order_id IS NOT NULL;
CREATE INDEX idx_orders_status_reserved ON dang_ky.orders(status, reserved_until);
CREATE INDEX idx_inbox_unprocessed ON dang_ky.payment_provider_events(processing_status, next_attempt_at) WHERE processing_status IN ('received', 'processing');
CREATE INDEX idx_outbox_unprocessed ON he_thong.outbox_events(published_at, next_attempt_at) WHERE published_at IS NULL;
CREATE INDEX idx_deliveries_pending ON he_thong.notification_deliveries(status, next_retry_at) WHERE status = 'pending';
```

---

## 4. Ràng Buộc Miền Nghiệp Vụ Tuyệt Đối (Domain Invariants)

* **`INV-001` (Cohort Curriculum Binding & Archiving):** Khi Cohort chuyển sang `enrollment_open` hoặc `upcoming`, `curriculum_version` bắt buộc phải `published`. Khi phiên bản chuyển `archived`, nó chỉ bị cấm gán cho Cohort mới, các Cohort cũ vẫn đọc bình thường.
* **`INV-002` (Curriculum Lesson Alignment):** Mọi `cohort_sessions.lesson_id` **bắt buộc** phải thuộc về cùng `curriculum_version_id` của Cohort đó.
* **`INV-003` (Curriculum Immutability):** Khi `curriculum_versions.status = 'published'`, toàn bộ Lessons, Resources và Assignment Prompts thuộc phiên bản đó trở thành **Read-Only / Bất biến**. Chỉnh sửa nội dung bắt buộc phải Clone sang Version mới.
* **`INV-004` (Order-to-Enrollment Uniqueness):** Một `Order` khi chuyển sang `paid` chỉ được phép tạo hoặc kích hoạt tối đa **duy nhất 1 Enrollment** (`uq_enrollments_order`).
* **`INV-005` (User-Cohort Enrollment Uniqueness):** Một User chỉ có tối đa duy nhất một Enrollment record cho mỗi Cohort (`UNIQUE(user_id, cohort_id)`).
* **`INV-006` (Capacity Ceiling & Active Reservation Definition):**
  $$\text{Seat-Consuming Enrollment} := \text{enrollments WHERE cohort\_id = ? AND status IN ('active', 'suspended')}$$
  $$\text{Active Reservation} := \text{orders WHERE cohort\_id = ? AND status IN ('pending\_payment', 'partially\_paid') AND reserved\_until > now()}$$
  $$\text{Capacity Rule:} \quad \text{COUNT(Seat-Consuming Enrollments)} + \text{COUNT(Active Reservations)} \le \text{cohort.capacity}$$
* **`INV-007` (Payment Ledger Immutability):** Mọi bản ghi trong `dang_ky.payments` là bản ghi tài chính **bất biến**, tuyệt đối không được sửa đổi số tiền hoặc xóa bỏ. Mọi quan hệ ghép đơn được quản lý qua `dang_ky.payment_allocations`.
* **`INV-008` (Non-Destructive Refund):** Thao tác Hoàn tiền không bao giờ sửa/xóa record `payments` gốc, mà ghi thêm record vào `dang_ky.refunds` và `dang_ky.refund_items`. Hoàn tiền dư (`overpayment`) giữ nguyên `orders(status = 'paid')`, hoàn 100% học phí mới chuyển sang `orders(status = 'refunded')`.
* **`INV-009` (Anti-Abuse Full Refund):** Mỗi Học viên (`user_id`) chỉ được áp dụng chính sách Hoàn tiền 100% (`full_refund_guarantee`) tối đa **1 lần duy nhất** cho cùng 1 `Course`.
* **`INV-010` (Zero-Trust Private Storage):** Đối với file thuộc private storage / Cloudflare R2, Database chỉ lưu `storage_key`; tuyệt đối không lưu public hoặc presigned URL. Mọi đường link gửi về Client bắt buộc là Pre-signed URL có thời hạn tối đa 15 phút. URLs của tài liệu external link hoặc **link vào lớp** (`cohort_sessions.meeting_url`, bất kể nhà cung cấp — v4.12 đổi tên từ `zoom_join_url`) được phép lưu trực tiếp.
* **`INV-011` (Course-Curriculum Alignment):** `cohort.curriculum_version.course_id` **bắt buộc** phải bằng `cohort.course_id`.
* **`INV-012` (Tuition Credit Ledger Authority):** `dang_ky.tuition_credit_transactions` là Source of Truth tài chính duy nhất. Cột `balance_amount` chỉ là Cached Balance. Mọi thay đổi số dư bắt buộc thực hiện trong cùng một Transaction.
* **`INV-013` (Lesson Completion Policy Rules):**
  - `video_only`: `lesson_progress.video_percent >= 90`.
  - `video_and_submission`: `lesson_progress.video_percent >= 90` VÀ tồn tại bài nộp (`assignment_submissions.status IN ('submitted', 'passed')`).
  - `submission_passed`: Tồn tại bài nộp có `assignment_submissions.status = 'passed'`.
  - `manual`: Chỉ được đánh dấu `completed` bởi `academic_admin` hoặc `super_admin`.
* **`INV-014` (Payment Provider Isolation):** Core Business Logic của Order, Enrollment, Refund Policy, Capacity và Tuition Credit **tuyệt đối không phụ thuộc** vào một Payment Provider cụ thể. Tuyệt đối không có lệnh `if (provider === 'sepay')` bên trong Payment Domain/Core.
* **`INV-015` (Provider Transaction Uniqueness):** Một transaction từ provider connection chỉ được ingest đúng một lần (`UNIQUE(connection_id, identifier_type, identifier_value)`).
* **`INV-016` (Net Allocated Amount Order Fulfillment & Lifecycle Precedence):**
  - Trạng thái suy diễn từ Net Allocated Amount chỉ áp dụng khi Order đang ở lifecycle thanh toán (`pending_payment`, `partially_paid`). Các trạng thái `expired`, `cancelled`, `refunded` có độ ưu tiên cao hơn và **không bị tự động override** chỉ bởi tiền chuyển vào.
  - Khi Order ở `pending_payment` hoặc `partially_paid`:
    $$\text{Net Allocated Amount} := \sum \text{allocated\_amount FROM dang\_ky.payment\_allocations WHERE order\_id = ? AND status = 'active'}$$
    - Nếu $\text{Net Allocated Amount} < \text{order.final\_amount} \implies \text{orders.status} = \text{'partially\_paid'}$.
    - Nếu $\text{Net Allocated Amount} \ge \text{order.final\_amount} \implies \text{orders.status} = \text{'paid'}$.
* **`INV-017` (Payment Allocation Ceiling):**
  $$\sum \text{allocated\_amount FROM dang\_ky.payment\_allocations WHERE payment\_id = P AND status = 'active'} \le \text{payments.amount}$$
* **`INV-018` (Order Allocation Ceiling):**
  $$\sum \text{allocated\_amount FROM dang\_ky.payment\_allocations WHERE order\_id = O AND status = 'active'} \le \text{orders.final\_amount}$$
  Mọi khoản tiền vượt mức bắt buộc giữ ở trạng thái Unallocated và phát sinh `payment_reconciliation_cases(case_type = 'overpayment')`.

---

## 5. Hợp Đồng Tích Hợp Cổng Thanh Toán & SePay 2026 Protocol

### 5.1. SePay Adapter Contract (SePay 2026 Protocol)
* **SEPAY-INV-001 (Payment Code Format):** `payment_attempts.payment_code` của SePay bắt buộc có tiền tố `HNCA` + 8 ký tự alphanumeric (VD: `HNCA7F4A92BC`), không chứa ký tự đặc biệt.
* **SePay Webhook Verification (Fast Ingestion):**
  1. Capture chuỗi byte gốc `raw_body`.
  2. Đọc Headers `X-SePay-Signature` (dạng `sha256={hex_hash}`) và `X-SePay-Timestamp`.
  3. Từ chối nếu $| \text{now}() - \text{timestamp} | > 300\text{s}$ (Chống Replay Attack).
  4. $\text{expected} = \text{"sha256="} + \text{HMAC\_SHA256}(\text{SEPAY\_WEBHOOK\_SECRET}, \text{timestamp} + \text{"."} + \text{raw\_body})$.
  5. So khớp chữ ký bằng `crypto.timingSafeEqual`.
  6. `INSERT INTO dang_ky.payment_provider_events` với `provider_event_key = String(payload.id)`.
  7. **FAST ACK:** Trả về HTTP `200 OK` kèm `{"success": true}` trong dưới 100ms.

### 5.2. SePay Reconciliation & Multi-ID Correlation Strategy
* **API Endpoint:** `GET https://userapi.sepay.vn/v2/transactions?since_id=...&bank_account_id=...&transfer_type=in&per_page=100&timestamp_format=iso8601` với Header `Authorization: Bearer <SEPAY_API_TOKEN>`.
* **Thuật toán Correlation 4 Bước:**
  1. *Step 1 (Strong Key):* Khớp `reference_number` API v2 với `bank_reference` đã có trong DB.
  2. *Step 2 (Account & Time Window):* Khớp `account_number` + `amount` + `direction` + `transaction_at` (trong khoảng $\pm 10\text{s}$).
  3. *Step 3 (Payment Code):* Khớp `payment_code` bóc tách từ content.
  4. *Step 4 (Conflict Resolution):* Nếu tìm thấy đúng 1 Payment đã tồn tại ➔ Append identifier `api_v2_uuid` vào `dang_ky.payment_provider_identifiers`, không tạo Payment mới. Nếu có $>1$ candidate ➔ Tạo `payment_reconciliation_cases(case_type = 'ambiguous_transaction_match')`.

---

## 6. Ma Trận Chuyển Trạng Thái Thực Thể (Strict State Machines)

```
ORDER STATE MACHINE:
[draft] ──▶ [pending_payment] ──┬──▶ [paid] ──(Full Tuition Refund)──▶ [refunded]
                   │            ├──▶ [partially_paid] ──▶ [paid]
                   │            │           ├───────────▶ [expired]
                   │            │           └───────────▶ [cancelled]
                   ├──▶ [expired] ──(Re-check Capacity OK)──▶ [paid]
                   └──▶ [cancelled]

PAYMENT ATTEMPT STATE MACHINE:
[created] ──▶ [pending] ──┬──▶ [succeeded]
                          ├──▶ [failed]
                          ├──▶ [expired]
                          └──▶ [cancelled]

ENROLLMENT STATE MACHINE:
[pending] ──▶ [active] ──┬──▶ [completed]
                │        ├──▶ [suspended] ──▶ [active]
                │        ├──▶ [deferred] ──▶ [transferred]
                │        ├──▶ [withdrawn]
                │        └──▶ [refunded]

ASSIGNMENT ATTEMPT LIFECYCLE:
[Attempt N: submitted] ──┬──▶ [Attempt N: passed]
                         │
                         └──▶ [Attempt N: needs_revision] ──▶ [CREATE Attempt N+1: submitted]
```

---

## 7. Ma Trận Phân Quyền Chi Tiết (Resource-Based Authorization)

| Resource & Hành động | Student | Mentor | Lead Trainer | Academic Admin | Finance Admin | Super Admin |
|---|---|---|---|---|---|---|
| **Xem Lesson & Tài liệu** | Lớp mình học | Lớp phụ trách | Lớp phụ trách | Toàn bộ | — | Toàn bộ |
| **Nộp BTVN (Submit / Resubmit)** | Bài của mình | — | — | Override | — | Override |
| **Chấm điểm & Viết Feedback** | — | Lớp phụ trách | Lớp phụ trách | Toàn bộ | ❌ 403 | Toàn bộ |
| **Xem Doanh thu & Sổ cái Payment** | Đơn của mình | ❌ 403 | ❌ 403 | ❌ 403 | ✅ Toàn quyền | ✅ Toàn quyền |
| **Duyệt Thanh toán Thủ công / Refund**| — | ❌ 403 | ❌ 403 | ❌ 403 | ✅ Toàn quyền | ✅ Toàn quyền |
| **Đổi lịch Buổi học (Reschedule)** | — | Đề xuất | Đề xuất | ✅ Toàn quyền | ❌ 403 | ✅ Toàn quyền |
| **Publish / Clone Curriculum Version**| — | ❌ 403 | Đề xuất | ✅ Toàn quyền | ❌ 403 | ✅ Toàn quyền |
| **Xem Audit Log Hệ thống** | — | ❌ 403 | ❌ 403 | ❌ 403 | Audit Tài chính | ✅ Toàn quyền |

---

## 8. Danh Mục Hợp Đồng Lệnh API Cốt Lõi (Command Contract Matrix)

| Endpoint / Command | Actor tối thiểu | Preconditions & Server Validations | DB Transaction Boundaries | Domain Events Emitted | Expected Errors |
|---|---|---|---|---|---|
| `POST /v1/orders` | Public / User | Cohort `enrollment_open`, lock capacity (`INV-006`), lookup active price, validate coupon | `INSERT dang_ky.orders` (30m reservation), `INSERT payment_attempts` | `order.created` | `409 COHORT_FULL`, `404 COHORT_NOT_FOUND`, `400 INVALID_COUPON` |
| `POST /v1/webhooks/:provider/:connection_code` | Webhook Provider | Provider adapter verify signature raw bytes with Connection Bundle | `INSERT INTO dang_ky.payment_provider_events` (Transactional Inbox) | — | `401 INVALID_SIGNATURE`, `404 CONNECTION_NOT_FOUND` |
| `POST /v1/curriculum-versions/:id/publish` | `academic_admin` | Version `status = 'draft'`, ít nhất 1 lesson | `UPDATE curriculum_versions SET status = 'published'` (Khóa Immutability) | `curriculum.published` | `409 CURRICULUM_ALREADY_PUBLISHED`, `400 EMPTY_CURRICULUM` |
| `POST /v1/curriculum-versions/:id/clone` | `academic_admin` | Version nguồn `published` hoặc `archived` | Deep clone Lessons, Resources, Assignments sang Version mới (`draft`) | `curriculum.cloned` | `404 SOURCE_NOT_FOUND`, `409 VERSION_CODE_TAKEN` |
| `POST /v1/cohorts/:id/open-enrollment` | `academic_admin` | Cohort `status = 'draft'`, Curriculum linked `published` (`INV-001`), **`zalo_group_invite_url IS NOT NULL`** (email vào học phải có khối "Vào nhóm Zalo lớp"; điều kiện nằm cả trong `WHERE` của UPDATE CAS) | `UPDATE cohorts SET status = 'enrollment_open'` | `cohort.enrollment_opened` | `400 UNPUBLISHED_CURRICULUM`, `409 INVALID_STATE_TRANSITION`, `409 COHORT_MISSING_ZALO_GROUP` |
| `POST /v1/cohorts/:id/return-to-draft` body `{ reason: string }` | `academic_admin` | Body strict, `reason` trim 1–500 ký tự. Cohort `status IN ('enrollment_open','upcoming')` và **không còn ghi danh `status IN ('active','suspended')`** (cùng tập INV-006 coi là chiếm chỗ; `pending`/`withdrawn`/`deferred`/`transferred`/`completed`/`refunded` không chặn). `SELECT … FOR UPDATE` dòng cohort TRƯỚC khi đếm ghi danh — `POST /v1/enrollments` và đơn website khoá đúng dòng này rồi đọc lại `status`, nên ghi danh tạo song song hoặc thắng (lệnh này `409 COHORT_HAS_ENROLLMENTS`) hoặc gặp lớp `draft` (`POST /v1/enrollments` ⇒ `409 COHORT_NOT_ACCEPTING`; đơn website ⇒ đơn sang `needs_review` lý do `cohort_not_enrollable`), không bao giờ có lớp `draft` mang ghi danh còn hiệu lực. Điều kiện `status` nằm cả trong `WHERE` của UPDATE CAS. Không đổi buổi học, không đụng ghi danh. Audit `web.cohort.return_to_draft` (`before_state`/`after_state` = `status` + `updated_at`, `reason`) | `UPDATE cohorts SET status = 'draft', updated_at = :ts` + `INSERT audit_logs` cùng transaction | — (không phát outbox, không gửi thông báo) | `404 COHORT_NOT_FOUND`, `409 INVALID_STATE_TRANSITION`, `409 COHORT_HAS_ENROLLMENTS` |
| `PATCH /v1/cohorts/:id/zalo-group-invite-url` body `{ zalo_group_invite_url: string \| null }` | `academic_admin`, `super_admin` | Link là `null` hoặc dài tối đa 300 ký tự, bắt đầu `https://zalo.me/g/` và có mã mời; body strict. Đặt `null` khi lớp ở trạng thái nhận ghi danh (`enrollment_open`, `upcoming`, `in_progress`) bị từ chối — chỉ được đổi sang link khác; điều kiện nằm trong `WHERE` của UPDATE | `UPDATE lop_hoc.cohorts.zalo_group_invite_url` + audit `web.cohort.set_zalo_group_invite_url` cùng transaction | — | `422` body không hợp lệ, `404 COHORT_NOT_FOUND`, `409 COHORT_MISSING_ZALO_GROUP` |
| `POST /v1/staff/cohorts/:id/zalo-link-reminders` (body rỗng) | `academic_admin`, `super_admin` | Lớp có `zalo_group_invite_url`. `SELECT … FOR UPDATE` dòng cohort, rồi đọc audit `web.cohort.send_zalo_link_reminders` của lớp trong 1 giờ qua ⇒ có thì từ chối (mỗi lớp ≤ 1 lượt/giờ). Người nhận: enrollment `active` chưa có `zalo_links` đang hiệu lực; bỏ người đã có delivery `enrollment:{id}:link-reminder:{ngày VN}` (`skipped_recent`); tối đa 200 người/lượt. Response `{ queued, skipped_recent }` | Một outbox event mỗi người + audit `web.cohort.send_zalo_link_reminders` (`after_state` = `{queued, skipped_recent, reminder_date}`) cùng transaction; `queued = 0` thì không ghi gì. Worker gửi email theo mẫu email vào học, tiêu đề "Nhắc: nhắn Bé Thông để nhận lịch học — {lớp}", dedupe key `enrollment:{id}:link-reminder:{YYYY-MM-DD giờ VN}` | `enrollment.link_reminder_requested` (`enrollment_id`, `user_id`, `cohort_id`, `reminder_date`) | `404 COHORT_NOT_FOUND`, `409 COHORT_MISSING_ZALO_GROUP`, `429 TOO_MANY_REQUESTS` |
| `PATCH /v1/cohorts/:id/hoi-be-thong` body `{ cho_phep_hoi_be_thong: boolean }` | `academic_admin`, `super_admin` | Body strict | `UPDATE lop_hoc.cohorts.cho_phep_hoi_be_thong` + audit `web.cohort.set_hoi_be_thong` (giá trị cũ/mới) cùng transaction | — | `400 VALIDATION_FAILED`, `404 COHORT_NOT_FOUND` |
| `PATCH /v1/cohorts/:id/zoom-auto` body `{ zoom_auto: boolean }` | `academic_admin`, `super_admin` | Body strict. Khoá dòng lớp (`FOR UPDATE`). Bật cờ (`false → true`): lấy `pg_advisory_xact_lock(hashtext('zoom_host'), 0)` rồi kiểm mọi buổi tương lai chưa huỷ của lớp với buổi Zoom khác (lớp `zoom_auto` khác, hoặc buổi khác cùng lớp): khoảng `[session_date − 15′, session_date + duration + 15′]` chồng buổi kia ⇒ từ chối, cờ không đổi. Tắt cờ chỉ đổi cờ; meeting Zoom đã tạo không bị xoá | `UPDATE lop_hoc.cohorts.zoom_auto` + audit `web.cohort.set_zoom_auto` (giá trị cũ/mới) cùng transaction | — | `400 VALIDATION_FAILED`, `404 COHORT_NOT_FOUND`, `409 ZOOM_LICENSE_CONFLICT` |
| `PATCH /v1/cohort-sessions/:id/assignment-deadline` body `{ assignment_deadline: string(ISO-8601 có offset) \| null }` | `academic_admin`, `super_admin`, `trainer`, `mentor` (đúng lớp) | Body strict; `null` xoá hạn; hạn `>= session_date`; buổi đã huỷ vẫn sửa được. AA/SA sửa mọi lớp; trainer/mentor phải có `trainer_assignments` của lớp chứa buổi, kiểm trong transaction sau khi khoá dòng buổi và trước mọi kiểm khác ⇒ sai thì không ghi gì | `UPDATE lop_hoc.cohort_sessions.assignment_deadline` + audit `web.cohort_session.set_assignment_deadline` (cũ/mới) cùng transaction. Bài đã nộp giữ nguyên cờ nộp muộn | — | `400 VALIDATION_FAILED`, `400 DEADLINE_BEFORE_SESSION`, `403 NOT_ASSIGNED`, `404 SESSION_NOT_FOUND` |
| `POST /v1/cohorts/:id/curriculum-access` body `{ curriculumVersionId }` · `DELETE /v1/cohorts/:id/curriculum-access/:curriculumVersionId` | `academic_admin` | Grant only a `published` version of the cohort course that is newer than (`id` greater than) the cohort's pinned `curriculum_version_id`; the cohort keeps its pinned version | `INSERT` / `DELETE lop_hoc.cohort_curriculum_access` | — | Grant: `201 { created: true }`; duplicate grant: `201 { created: false }`; revoke: `200 { revoked: true }`; missing revoke: `200 { revoked: false }`; `404 COHORT_NOT_FOUND`, `409 INVALID_STATE_TRANSITION` |
| `PATCH /v1/cohort-sessions/:id/bai-tap-bat-buoc` body `{ bat_buoc: boolean }` | `academic_admin`, `super_admin`, `trainer`, `mentor` (đúng lớp) | Body strict; khoá dòng buổi trước khi đọc giá trị cũ; buổi đã huỷ vẫn sửa được. AA/SA sửa mọi lớp; trainer/mentor phải có `trainer_assignments` của lớp chứa buổi, kiểm sau khi khoá dòng buổi và trước khi ghi ⇒ sai thì không ghi gì | `UPDATE lop_hoc.cohort_sessions.bai_tap_bat_buoc` + audit `web.cohort_session.set_bai_tap_bat_buoc` (cũ/mới) cùng transaction. Cờ này quyết định buổi có tính vào điều kiện cấp chứng nhận hay không | — | `400 VALIDATION_FAILED`, `403 NOT_ASSIGNED`, `404 SESSION_NOT_FOUND` |
| `POST /v1/cohorts/:id/hoc-bu` body `{ enrollment_id, buoi_goc_id, buoi_bu_id }` (§8c.2 lệnh 9) | `academic_admin`, `super_admin` (staff + `CohortResourceGuard`) | `:id` là lớp GỐC của học viên (không có ⇒ `404 COHORT_NOT_FOUND`). Khoá dòng `enrollments` thuộc lớp `:id` (`FOR UPDATE`), trạng thái `active\|completed` (khác ⇒ `409 INVALID_STATE_TRANSITION`, `details.reason = ghi_danh_khong_hop_le`; không thuộc lớp ⇒ `404 NOT_FOUND`). `buoi_goc_id` thuộc lớp `:id`, chưa huỷ (không có ⇒ `404 SESSION_NOT_FOUND`), đã kết thúc và học viên chưa `present\|late` (khác ⇒ `409`, reason `khong_no_buoi`). `buoi_bu_id` tồn tại (`404 SESSION_NOT_FOUND`), thuộc lớp KHÁC (`400 VALIDATION_FAILED`, reason `cung_lop`), cùng khoá (`khac_khoa`), lớp chưa `archived` (`lop_da_luu_tru`), buổi chưa huỷ (`buoi_da_huy`) và còn ở tương lai (`buoi_da_qua`). Người dùng của ghi danh gốc KHÔNG được có ghi danh nào ở lớp chứa buổi bù ngoài `withdrawn\|transferred\|refunded` ⇒ nếu có, `409 INVALID_STATE_TRANSITION`, reason `da_ghi_danh_lop_bu`, message "Học viên đã ghi danh lớp này, chọn buổi ở lớp khác". Buổi vắng đã có dòng `da_xep` ⇒ `409`, reason `da_xep` (unique `uq_hoc_bu_dang_xep` bắt cả hai yêu cầu đồng thời) | `INSERT lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by)` + outbox + audit cùng transaction. Response 201 `{ id, enrollment_id, buoi_goc_id, buoi_bu_id, trang_thai: "da_xep" }` | `hoc_bu.scheduled` payload `{ hoc_bu_id, cohort_id (lớp gốc), user_id }`; audit `web.hoc_bu.assign` | `404 COHORT_NOT_FOUND`, `404 NOT_FOUND`, `404 SESSION_NOT_FOUND`, `400 VALIDATION_FAILED`, `409 INVALID_STATE_TRANSITION` |
| `POST /v1/hoc-bu/:id/huy` (không body) | `academic_admin`, `super_admin` | Dòng `hoc_bu` phải tồn tại (`404 NOT_FOUND`) và đang `da_xep` (đã huỷ ⇒ `409 INVALID_STATE_TRANSITION`, reason `da_huy`). Hai yêu cầu huỷ đồng thời: đúng một yêu cầu thắng | `UPDATE lop_hoc.hoc_bu SET trang_thai = 'da_huy', huy_by, huy_at WHERE id = :id AND trang_thai = 'da_xep'` + outbox + audit cùng transaction. Response 200 `{ id, trang_thai: "da_huy" }` | `hoc_bu.cancelled` payload `{ hoc_bu_id, cohort_id (lớp gốc), user_id }`; audit `web.hoc_bu.cancel` | `404 NOT_FOUND`, `409 INVALID_STATE_TRANSITION` |
| `POST /v1/cohort-sessions/:id/reschedule` | `academic_admin` | Session `status != 'completed'`. Không sửa `assignment_deadline`: dời buổi sang sau hạn nộp hiện có bị CHECK `chk_cohort_sessions_deadline_after_start` chặn — quản trị sửa hạn trước (`PATCH .../assignment-deadline`) rồi mới dời | Update `session_date`, increase `calendar_sequence + 1`, `INSERT session_schedule_changes`. Khoá dòng lớp (`SELECT … FOR UPDATE`) trước mọi việc ghi: ngày lớp đọc ở đây giữ nguyên tới lúc đồng bộ bên dưới, và hai lần dời buổi cùng lớp xếp hàng. Buổi chưa huỷ của lớp `zoom_auto = true`: `pg_advisory_xact_lock(hashtext('zoom_host'), 0)` rồi kiểm trùng giờ Zoom (khoảng `[giờ mới − 15′, giờ mới + duration + 15′]` chồng buổi Zoom chưa huỷ khác) TRƯỚC khi ghi giờ mới. Lớp `zoom_auto = false`: không lấy khoá host, không kiểm. **Sau khi ghi giờ mới, cùng transaction:** (1) buổi `release_policy = 'scheduled'` đang có `released_at` mà `session_date > now() + SESSION_RELEASE_LEAD_MINUTES` (cùng mốc `@hnca/shared` mà cron `session_release` dùng để mở) ⇒ `released_at = NULL` để cron mở lại đúng giờ — dời tới giờ còn trong cửa sổ lead hoặc đã qua, buổi chưa mở, và buổi `manual_open`/`locked` không bị đụng; (2) `cohorts.start_date` / `end_date` = ngày `Asia/Ho_Chi_Minh` của buổi `status <> 'cancelled'` sớm nhất / muộn nhất của lớp (lớp không còn buổi chưa huỷ, hoặc ngày đã khớp ⇒ không ghi), kèm `updated_at`. `audit_logs.before_state` thêm `cohort_start_date`, `cohort_end_date`; `after_state` thêm `released_at_cleared` (boolean), `cohort_start_date`, `cohort_end_date` | `session.rescheduled` | `409 SESSION_ALREADY_COMPLETED`, `400 DEADLINE_BEFORE_SESSION`, `409 ZOOM_LICENSE_CONFLICT` |
| `POST /v1/me/cohorts/:cohortId/lessons/:lessonId/progress` | `student` | Body strict `{ video_position_sec: int >= 0, video_percent: int 0..100 }`; `cohortId` là lớp trang đang xem: actor phải có enrollment `active` hoặc `completed` ĐÚNG cohort đó, và cohort ghim curriculum version chứa lesson; lesson phải có `cohort_session` đã release (`release_policy <> 'locked'`, `released_at <= now()`). Không tồn tại/khác lớp/khác version trả chung `404 LESSON_NOT_FOUND`; lesson hợp lệ nhưng chưa release trả `409 LESSON_NOT_RELEASED`. | Một transaction: `INSERT lesson_progress ... ON CONFLICT DO UPDATE`, cả `video_position_sec` và `video_percent` dùng `GREATEST(cũ, mới)`, rồi gọi `recomputeLessonProgress(tx, enrollment, lesson)` trước commit. | — | `400 VALIDATION_FAILED`, `404 LESSON_NOT_FOUND`, `409 LESSON_NOT_RELEASED` |
| `POST /v1/cohorts/:cohortId/lessons/:lessonId/progress/:enrollmentId/complete` | `trainer` (đúng cohort) / `academic_admin` / `super_admin` | Chỉ lesson cùng curriculum version của cohort, enrollment `active`/`completed` đúng cohort, có `cohort_session` đã release và `completion_policy = 'manual'`. Trainer phải có `trainer_assignments` đúng cohort; admin bypass scope. Không tồn tại/khác cohort/version ⇒ `404 LESSON_NOT_FOUND`; chưa release ⇒ `409 LESSON_NOT_RELEASED`; policy khác `manual` ⇒ `409 LESSON_NOT_MANUAL`. | Một transaction: upsert `lesson_progress(status='completed', completed_at)` giữ nguyên timestamp khi lặp, rồi `recomputeLessonProgress(tx, enrollment, lesson)` và audit `web.lesson_progress.manual_complete`. | — | `400 VALIDATION_FAILED`, `403 FORBIDDEN` (trainer sai cohort, do `CohortResourceGuard`), `404 LESSON_NOT_FOUND`, `409 LESSON_NOT_RELEASED`, `409 LESSON_NOT_MANUAL` |
| `POST /v1/assignments/:id/submissions` | `student` | Enrollment `active`. **Luật lượt (`.ai/DC-nop-lai-khi-cho-cham.md` H1/H4/H5, `planAttempt` trong `submissions.service.ts`):** có lượt `submitted` đang chờ chấm ⇒ **nộp lại**: bản cũ CAS `submitted -> superseded` (+ `superseded_at`), bản mới mang CÙNG `attempt_no`, không tính thêm lượt và không bị chặn bởi `max_attempts`; đã có lượt `passed` ⇒ `409 ALREADY_SUBMITTED`; còn lại ⇒ lượt mới, số lượt đã dùng (không tính bản `superseded`) `>= max_attempts` ⇒ `409 MAX_ATTEMPTS_REACHED`. Luật này quyết TRONG transaction sau khoá D29; CAS supersede nhận 0 dòng (giảng viên vừa chấm xong) ⇒ đọc lại và đi theo luật lượt mới, điểm không bao giờ gắn vào bản đã bị thay. Lượt nộp không kèm tệp mà chữ và link giống hệt bản đang chờ chấm (`findIdenticalPendingSubmission`) ⇒ trả về chính bản đó, chỉ xoá nháp: không supersede, không INSERT, không phát `submission.created`. `409 SUBMISSION_PENDING_REVIEW` dùng cho hai ca race: lượt chờ chấm đổi giữa chừng lúc đọc lại, hoặc partial UNIQUE `uq_submissions_live_attempt` chặn một lượt ghi đồng thời. **D20 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 2, thêm 11/09/2026 tối) — body nhận `cohort_id?`** (`uploadIds`/`submissionText`/`externalUrl` giữ camelCase cũ): một học viên có thể có hai enrollment active cùng giáo trình, có `cohort_id` ⇒ CHỈ enrollment của đúng lớp đó (không đủ điều kiện ⇒ `403 NOT_ENROLLED`, không rơi sang lớp khác); không có ⇒ luật tất định (lớp `live` trước `self_paced`, kích hoạt gần nhất, `id` lớn nhất). Mỗi `upload_id` đính kèm phải thuộc **ĐÚNG lớp** đã resolve cho lượt nộp này (`upload_intents.cohort_id` khớp) — vé xin ở lớp A đem nộp vào lớp B bị từ chối CÙNG mã `400 UPLOAD_INTENT_UNVERIFIED` như mọi ca "vé không hợp lệ" khác, không phân biệt. **D23 (`.ai/DR-web-hoc-vien-v1.md` §8, sửa 12/09/2026, đóng finding review job cc2b2488d57e trên `a41736a` + integration review G):** API-BOT-10 (`POST /v1/bot/assignments/submit`) NHẬN `cohort_id` trong body (`SubmitAssignmentViaBotInput.cohortId`) và `BotGatewayIngressService.submitAssignmentViaBot` NAY forward field đó xuống `SubmissionsService.resolveSubmissionContext`/`writeSubmission` — đường bot chọn ĐÚNG enrollment của lớp bot khai (không đủ điều kiện ⇒ `403 NOT_ENROLLED`, không rơi sang lớp khác), y hệt Web. Câu trước ("bot LUÔN chạy như không có `cohort_id`") mô tả một bug thật đã đóng, không phải hành vi hiện tại. **D21 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 3, sửa 12/09/2026) — xác nhận file THẬT trên R2 lúc nộp, thay giả định sai của D5** ("submission service đã kiểm `upload_intents`" — D5 SAI: không có code nào từng chuyển vé `pending -> verified`, mọi lượt nộp kèm file đều bị từ chối âm thầm cho tới bản sửa này). Với mỗi `upload_id` đủ điều kiện DB (đúng người/bài/lớp, trạng thái `pending`/`uploaded`/`verified`, chưa hết hạn), server gọi `R2Client.headObject(storage_key)` **trước khi mở transaction ghi**, CẢ Web lẫn Bot (D23, sửa 12/09/2026: `BotGatewayIngressService.submitAssignmentViaBot` gọi `SubmissionsService.resolveSubmissionContext` TRƯỚC KHI mở `this.prisma.$transaction` của chính nó — không còn giữ khoá dòng nào, kể cả idempotency, trong lúc chờ mạng; câu cũ "trước bất kỳ write nào bên trong transaction đã mở" mô tả bản trước D23, đã sửa). Có trần thời gian cho lệnh HEAD (kết nối 2s, request 5s, tối đa 2 lần thử — tệ nhất ≈ 12s, dưới lease idempotency 30s của bot): có object, dung lượng đúng bằng `expected_size_bytes` (≤ trần 25 MiB), content-type khớp `expected_mime` (nếu R2 trả) ⇒ coi là xác nhận, CAS gắn vào bài nộp như luồng cũ (§16.2, không đổi); thiếu/sai dung lượng/sai loại ⇒ từ chối CẢ lượt nộp bằng `400 FILE_NOT_VERIFIED_ON_STORAGE`, không tạo bài nộp, vé giữ nguyên; R2 lỗi mạng ⇒ `503 UPSTREAM_UNAVAILABLE` (lỗi tạm thời, KHÔNG đánh dấu hỏng vé). Dùng CHUNG một hàm verify cho cả web lẫn bot (`SubmissionsService.verifyUploadedFileOnStorage`, gọi từ `verifyUploads`) — không có bản sao riêng cho bot. | Nộp lại: `UPDATE assignment_submissions SET status = 'superseded', superseded_at = <giờ tiến trình API>` (CAS `status = 'submitted'`); rồi `INSERT assignment_submissions` (Gắn `is_late = now > deadline`). Nộp lặp giống hệt bản chờ chấm: chỉ `DELETE` nháp | `submission.created` (trừ ca nộp lặp giống hệt) | `403 NOT_ENROLLED`, `409 ALREADY_SUBMITTED`, `409 MAX_ATTEMPTS_REACHED`, `409 SUBMISSION_PENDING_REVIEW` (race), `400 FILE_NOT_VERIFIED_ON_STORAGE`, `503 UPSTREAM_UNAVAILABLE` |
| `POST /v1/submissions/:id/review` | `mentor` / `trainer` | Assigned to cohort, submission `status = 'submitted'` | `INSERT submission_reviews`, `UPDATE assignment_submissions(status = 'passed'\|'needs_revision')` | `submission.reviewed` | `403 NOT_ASSIGNED`, `409 SUBMISSION_ALREADY_REVIEWED` |
| `POST /v1/submissions/:id/ai-doc-giup` | `mentor` / `trainer` | **"AI đọc giúp" (`.ai/DC-ai-ho-tro-kiem-bai.md`, 04/10/2026).** Quyền như chấm bài (`SubmissionsRepository.findSubmissionForReview`: được gán lớp qua `trainer_assignments`; quản trị không có vai trainer/mentor ⇒ `403 FORBIDDEN`); không có bài và không được gán lớp trả CÙNG `404 NOT_FOUND`; bài không còn `submitted` ⇒ `409`. Không nhận body. Gửi model (qua `ASSISTANT_MODEL`: agy trước, Claude dự phòng; một lượt, không tool): đề bài, `submission_text` (cắt 20.000 ký tự), ≤ 5 tệp đọc từ R2 bằng bộ đọc của Bé Thông, số lần nộp, nộp muộn, cờ có link ngoài (không fetch link). Không gửi họ tên/email/SĐT/mã học viên/tên lớp/tên tệp. Tệp hỏng/lạ/quá lớn ⇒ bỏ qua, ghi `canh_bao`. Trần: chung 30 lượt/người/ngày + $10/ngày với Bé Thông (`reserveAssistantUsage`), thêm 3 lượt/bài/ngày đếm trong bộ nhớ tiến trình API. Response `data` = `{ tom_tat, doi_chieu_de[{yeu_cau, nhan_xet: co\|thieu\|chua_ro, dan_chung}], diem_manh[], can_xem_lai[], goi_y_nhan_xet[], canh_bao[] }` (Zod `aiDocGiupResultSchema` ở `@hnca/assistant`, `.strict()` — không có trường điểm/trạng thái). Không lưu bản soi, không ghi gì vào bài nộp hay bản chấm | `INSERT he_thong.assistant_usage (muc_dich = 'doc_bai')` + `UPDATE` dòng đó sau khi model trả | — | `404 NOT_FOUND`, `403 FORBIDDEN`, `409 SUBMISSION_ALREADY_REVIEWED`, `429 ASSISTANT_USER_DAILY_LIMIT`, `429 AI_DOC_GIUP_SUBMISSION_DAILY_LIMIT`, `503 ASSISTANT_SYSTEM_BUDGET_EXHAUSTED`, `502 ASSISTANT_UPSTREAM_ERROR`, `502 AI_DOC_GIUP_UNREADABLE` |
| `POST /v1/enrollments/:id/refund` | `finance_admin` | Order `paid`, chưa refund 100% trước đó | `INSERT dang_ky.refunds`, `INSERT dang_ky.refund_items`, `UPDATE orders(status = 'refunded')`, `UPDATE enrollments(status = 'refunded')` | `enrollment.refunded` | `400 NOT_ELIGIBLE_FOR_REFUND`, `409 ALREADY_REFUNDED` |
| `POST /v1/enrollments/:id/defer` | `academic_admin` | Enrollment `active`, từ Buổi 3 trở đi, chưa từng bảo lưu | `INSERT enrollment_deferrals`, `INSERT tuition_credit_transactions`, `UPDATE tuition_credit_accounts`, `UPDATE enrollments(status = 'deferred')` | `enrollment.deferred` | `409 DEFERRAL_ALREADY_USED` |
| `POST /v1/escalations/:id/reply` | `mentor` / `trainer` | Assigned to cohort, escalation `status IN ('open', 'assigned', 'reopened')` | `INSERT ho_tro.escalation_messages(sender_type='mentor')`<br>`UPDATE escalation_tickets(status='answered', answered_at=now())` | `escalation.answered` | `403 NOT_ASSIGNED`, `409 TICKET_ALREADY_CLOSED` |
| `POST /v1/forms/:id/responses` | Public / Student | Form active, user chưa từng submit (`form_participations`), user có ghi danh `active`/`completed` ở đối tượng form được gán (`target_type`/`target_id`; không đạt cũng trả `FORM_CLOSED`) | `INSERT form_participations`, `INSERT form_responses`, `INSERT form_answers` | `form.submitted` | `409 ALREADY_SUBMITTED`, `400 FORM_CLOSED` |
| `POST /v1/storage/presigned-upload` | Authenticated | Validate MIME (PDF, ZIP, JSON, PNG, DOCX, JPG, WebP, HEIC/HEIF), size $\le 50\text{MB}$ | Sinh Pre-signed PUT URL R2 server-side theo Taxonomy Key | — | `400 INVALID_MIME_TYPE`, `400 FILE_TOO_LARGE` |
| `POST /v1/storage/complete-upload` | Authenticated | Object tồn tại trên R2 (Xác thực qua HEAD Object API) | `INSERT he_thong.file_uploads` (đóng CONTRA-07/08 2026-08-22 — bảng riêng, KHÔNG dùng `lop_hoc.upload_intents` vì bảng đó gắn cứng BTVN/`assignment_id`) | `file.uploaded` | `404 OBJECT_NOT_FOUND_ON_STORAGE` |
| `POST /v1/cohorts/:id/telegram-contexts` | `academic_admin` | Cohort tồn tại; `context_type='cohort_group'` bắt buộc `message_thread_id=0`; `(telegram_chat_id, message_thread_id)` chưa bị context KHÁC chiếm; nếu cohort đã có context active cùng `context_type` mà thiếu `replace_existing:true` → reject (v4.10, không silent-replace bảng gác cổng authorization) | `context_type='cohort_group'`: `UPDATE cohorts SET telegram_group_id`; cả 2 loại: deactivate context active cũ (nếu `replace_existing:true`) + `INSERT he_thong.telegram_contexts` | — (không phát event — cấu hình nội bộ admin, không consumer nào cần phản ứng) | `404 COHORT_NOT_FOUND`, `400 INVALID_MESSAGE_THREAD_ID`, `409 TELEGRAM_CHAT_ALREADY_BOUND`, `409 CONTEXT_ALREADY_PROVISIONED` |
| `POST /v1/courses` | `academic_admin` | `slug` duy nhất, dạng kebab-case | `INSERT lop_hoc.courses` | — | `409 COURSE_SLUG_TAKEN` |
| `POST /v1/curriculum-versions` | `academic_admin` | Course tồn tại; `version_code` chưa dùng trong course đó (DDL `UNIQUE(course_id, version_code)`). **Luôn tạo `status='draft'`** — KHÔNG cho tạo thẳng `published` (INV-002: published là bất biến, phải đi qua `:id/publish`) | `INSERT lop_hoc.curriculum_versions` | — | `404 COURSE_NOT_FOUND`, `409 VERSION_CODE_TAKEN` |
| `POST /v1/curriculum-versions/:id/lessons` | `academic_admin` | Version `status='draft'` (INV-002); `order_index` chưa dùng trong version (DDL `UNIQUE(curriculum_version_id, order_index)`) | `INSERT lop_hoc.lessons` | — | `404 NOT_FOUND` (version không tồn tại), `409 CURRICULUM_NOT_DRAFT`, `409 ORDER_INDEX_TAKEN` |
| `POST /v1/lessons/:id/assignment` | `academic_admin` | Lesson thuộc version `draft` hoặc `published` (không `archived`; thêm bài tập về nhà sau buổi học, migration 077); lesson **chưa có** assignment (DDL `lesson_id` UNIQUE, 1-1); `passing_score <= max_score` (DDL `chk_passing_le_max`) | `INSERT lop_hoc.assignments` | — | `404 NOT_FOUND` (lesson hoặc version không tồn tại), `409 ASSIGNMENT_ALREADY_EXISTS`, `409 CURRICULUM_NOT_DRAFT`, `400 INVALID_SCORE_RANGE` |
| `POST /v1/cohorts` | `academic_admin` | `code` duy nhất toàn hệ thống; `curriculum_version_id` phải thuộc đúng `course_id` truyền vào; `end_date IS NULL OR >= start_date` (DDL `chk_cohort_dates`); curriculum version **không được `archived`** (INV-001 vế hai) → `400 ARCHIVED_CURRICULUM` — mã riêng, KHÔNG dùng `UNPUBLISHED_CURRICULUM` vì `archived` là *đã từng publish rồi đóng*, không phải *chưa publish*. **Luôn `status='draft'`** — mở tuyển sinh đi qua `:id/open-enrollment` đã freeze, giữ INV-001 (curriculum phải `published`) | `INSERT lop_hoc.cohorts` | — | `409 COHORT_CODE_TAKEN`, `400 CURRICULUM_COURSE_MISMATCH`, `400 INVALID_DATE_RANGE`, `400 ARCHIVED_CURRICULUM` |
| `POST /v1/cohorts/:id/sessions` | `academic_admin` | Cohort tồn tại; mỗi `lesson_id` phải thuộc đúng `curriculum_version_id` của cohort; `(cohort_id, lesson_id)` chưa tồn tại (DDL UNIQUE); `duration_minutes` trong [15, 600]. Nhận **mảng trần** (KHÔNG bọc `{ sessions }`) để xếp cả khoá trong 1 lần. Mỗi phần tử nhận thêm các field tuỳ chọn (v4.12): `meetingUrl` (URL hợp lệ, ≤2000 ký tự), `meetingProvider` (≤50), `meetingPasscode` (≤200), `meetingId` (≤200), `assignmentDeadline` (ISO-8601). **Giới hạn độ dài freeze ở tầng API, KHÔNG ở DDL** (cột là `TEXT` không giới hạn): chặn payload rác ngay cửa rẻ hơn để nó xuống tới DB, và 2000 ký tự đã dư cho mọi URL phòng học thật. Ghi ra đây vì trước v4.12 SPEC không nói gì về độ dài — im lặng thì mỗi lần đọc lại là một cách hiểu khác — đây là **đường ghi link vào lớp DUY NHẤT** hiện có. **Response (freeze v4.12, Panda chốt 06/09/2026)**: mảng phần tử gồm `id`, `cohortId`, `lessonId`, `sessionDate`, `durationMinutes`, `meetingProvider`, `meetingUrl`, `assignmentDeadline`, `calendarEventUid`, `calendarSequence`, `releasePolicy`, `status`, `createdAt`. `meetingPasscode` và `meetingId` **CỐ Ý KHÔNG** có trong response: mật khẩu phòng không dội lại cho chính người vừa gửi nó. Trả `meetingUrl` để admin vừa xếp cả khoá là thấy ngay link đã ghi đúng chưa, không phải gọi thêm một lệnh đọc | **1 transaction:** khoá cohort → `INSERT lop_hoc.cohort_sessions` cho cả mảng → với mỗi default `lead`/`assistant`/`technician` khác null còn có `trainer_assignments` trong cohort, `INSERT lop_hoc.session_staff ... ON CONFLICT (cohort_session_id, role) DO NOTHING`; default đã stale vì người không còn thuộc cohort thì **bỏ slot đó, vẫn tạo buổi**. Ghi nửa vời ⇒ lịch hoặc staffing sai, nên không được tách transaction. Lớp `zoom_auto = true`: sau khi khoá cohort và trước khi ghi, lấy `pg_advisory_xact_lock(hashtext('zoom_host'), 0)` rồi kiểm từng buổi mới (và các buổi mới với nhau) với buổi Zoom chưa huỷ sẵn có theo khoảng `[giờ − 15′, giờ + duration + 15′]`; trùng ⇒ cả mảng không ghi. Lớp `zoom_auto = false`: không lấy khoá host, không kiểm | — | `404 COHORT_NOT_FOUND`, `400 LESSON_NOT_IN_CURRICULUM`, `409 SESSION_ALREADY_EXISTS`, `400 INVALID_DURATION`, `400 DEADLINE_BEFORE_SESSION` (một phần tử có `assignmentDeadline < sessionDate`, cả mảng không ghi), `409 ZOOM_LICENSE_CONFLICT` |
| `POST /v1/enrollments` | `academic_admin` | Cohort `status IN ('enrollment_open','upcoming','in_progress')`. **`SELECT ... FOR UPDATE` row cohort TRƯỚC khi đếm sĩ số** — INV-006 chỉ định đây là điểm serialize DUY NHẤT chống overbooking. `UNIQUE(user_id, cohort_id)` (INV-007). Tìm `he_thong.nguoi_dung` theo `lower(email)`; **chưa có thì tạo mới với `auth_user_id = NULL`** — học viên tự gắn khi login Google lần đầu (Account Claim §2), admin KHÔNG bao giờ cấp danh tính | 1 transaction: `SELECT lop_hoc.cohorts FOR UPDATE` → `INSERT/SELECT he_thong.nguoi_dung` → `INSERT he_thong.user_roles('student')` → `INSERT lop_hoc.enrollments` với **`status='active'`, `activated_at=now()`** (v4.12 — admin ghi danh tay là đã xác nhận; đường thanh toán được chừa ở **phép đếm sĩ số**, `countConsumedSeats` đã đếm cả `dang_ky.orders` `pending_payment|partially_paid` còn hạn giữ chỗ, nên `POST /v1/orders` bật lên cũng không bị cướp chỗ. Chọn `pending` mới là thứ đẻ thêm bước tay) | `enrollment.created` (payload gồm `email` + `sdt` — xem `08. SPEC-security.md` §6.7) | `409 COHORT_FULL`, `409 ALREADY_ENROLLED`, `409 SDT_TAKEN`, `409 COHORT_NOT_ACCEPTING`, `409 COHORT_MISSING_ZALO_GROUP` (lớp chưa có link nhóm Zalo — kiểm ngay sau trạng thái, dưới khoá dòng cohort), `404 COHORT_NOT_FOUND` |
| `POST /v1/cohorts/:cohortId/enrollments/existing-user` body `{ user_id }` (Zod `.strict()`) | `academic_admin`, `super_admin` | **Gán học viên CÓ SẴN vào lớp** (`docs/spec/SPEC-gan-lop.md`, Panda chốt 26/10/2026). Một transaction, thứ tự: `SELECT lop_hoc.cohorts FOR UPDATE` (`404 COHORT_NOT_FOUND`) → trạng thái lớp `IN ('enrollment_open','upcoming','in_progress')` (`409 COHORT_NOT_ACCEPTING`) → lớp có link nhóm Zalo (`409 COHORT_MISSING_ZALO_GROUP`) → người dùng có role `student` (không có hoặc không phải student cùng `404 USER_NOT_FOUND`, không lộ vai) → đọc ghi danh `(user, cohort)` `FOR UPDATE`: `pending`/`active` ⇒ `409 ALREADY_ENROLLED`; `completed`/`refunded`/`transferred`/`deferred` ⇒ `409 ENROLLMENT_NOT_REOPENABLE` (`deferred`: bảo lưu đã cấp tín dụng học phí, lệnh này không đảo ngược); `withdrawn` ⇒ **mở lại** về `active` và cần suất mới (`consumed + 1 > capacity` ⇒ `409 COHORT_FULL`); `suspended` ⇒ mở lại, KHÔNG cộng suất vì đã nằm trong phép đếm INV-006; chưa có ⇒ INSERT `active`, `dong_y_nhan_tin = false`, cần suất mới. Không tạo/sửa `nguoi_dung` (không gọi `provisionStudent`, không nhận tên/email/sđt). Mở lại giữ `enrolled_at` và `dong_y_nhan_tin`, đặt `activated_at = now()`. Response `{ id, user_id, cohort_id, status: "active", activated_at, reopened, previous_status }`, `201` khi tạo mới, `200` khi mở lại. Audit `web.enrollment.assign_existing_user` (`before_state = { status: <cũ> | null }`, `after_state = { status: "active", cohort_id }`) | `SELECT lop_hoc.cohorts FOR UPDATE` → `SELECT lop_hoc.enrollments FOR UPDATE` → `INSERT lop_hoc.enrollments` (`status='active'`, `activated_at=now()`) hoặc `UPDATE lop_hoc.enrollments SET status='active', activated_at=now() WHERE id AND status=<cũ>` (số dòng ≠ 1 ⇒ `409 INVALID_STATE_TRANSITION`) → `INSERT he_thong.audit_logs` → `INSERT outbox_events`, cùng transaction | `enrollment.created` (payload như `POST /v1/enrollments` cộng `reopened: boolean` và `activated_at` ISO; worker `NOTIFICATION_FANOUT` dùng khoá dedupe email `enrollment:<id>:email:reopened:<activated_at>` khi `reopened`, nên ghi danh mở lại vẫn nhận email vào học + lời mời nhóm Zalo; `N8N_DISPATCHER` không đổi) | `404 COHORT_NOT_FOUND`, `404 USER_NOT_FOUND`, `409 COHORT_NOT_ACCEPTING`, `409 COHORT_MISSING_ZALO_GROUP`, `409 COHORT_FULL`, `409 ALREADY_ENROLLED`, `409 ENROLLMENT_NOT_REOPENABLE`, `409 INVALID_STATE_TRANSITION` |
| `POST /v1/enrollments/:id/withdraw` body `{ reason }` (Zod `.strict()`, `reason` trim 1–500 ký tự) | `academic_admin`, `super_admin` | **Rút học viên khỏi lớp, không hoàn tiền** (`docs/spec/SPEC-rut-ghi-danh.md`, Panda duyệt hướng 27/10/2026). Một transaction: đọc ghi danh `FOR UPDATE` (không có ⇒ `404 NOT_FOUND`) → nguồn hợp lệ `active\|suspended`, trạng thái khác (`pending`, `completed`, `deferred`, `transferred`, `refunded`, `withdrawn`) ⇒ `409 INVALID_STATE_TRANSITION` → CAS sang `withdrawn`. Không khoá dòng cohort (giảm số chỗ không gây overbooking); INV-006 chỉ đếm `active\|suspended` nên chỗ được trả ngay. Không đụng `hoc_bu`, bài nộp, điểm danh, tiến độ. Response `200 { id, status: "withdrawn" }`. Audit `web.enrollment.withdraw` (`before_state = { status: <cũ> }`, `after_state = { status: "withdrawn" }`, `reason`). Mở lại bằng `existing-user` | `SELECT lop_hoc.enrollments FOR UPDATE` → `UPDATE lop_hoc.enrollments SET status='withdrawn' WHERE id AND status IN ('active','suspended')` (số dòng ≠ 1 ⇒ `409 INVALID_STATE_TRANSITION`) → `INSERT he_thong.audit_logs` → `INSERT outbox_events`, cùng transaction | `enrollment.withdrawn` payload `{ enrollment_id, cohort_id, user_id }` (không có `reason`); worker `NOTIFICATION_FANOUT` gửi email + thông báo "Đã rút khỏi lớp học" cho đúng `user_id`, bắt buộc bất kể preference, không hoãn theo quiet hours, khoá dedupe email `enrollment:<id>:email:withdrawn:<event_id>`; không `N8N_DISPATCHER` | `404 NOT_FOUND`, `409 INVALID_STATE_TRANSITION`, `400 VALIDATION_FAILED` |
| `PATCH /v1/me` | Authenticated (mọi role — cùng authz với R-01: có session là đủ) | Body có `sdt` (khoá BẮT BUỘC hiện diện; chuỗi `1..20` sau `trim`, hoặc `null` để xoá số) và `danh_xung` tuỳ chọn (`anh` \| `chi` \| `null`). `.strict()` ⇒ field lạ là `400 VALIDATION_FAILED`, KHÔNG im lặng bỏ qua. **Không nhận `userId`/`email`/`hoTen`/`avatarUrl` dưới bất kỳ dạng nào** — target luôn là `id` của actor trong session (§8b.2 nguyên tắc 3), nên route này không có bề mặt IDOR và cũng không phải đường admin sửa hồ sơ người khác | **1 transaction:** `UPDATE he_thong.nguoi_dung SET sdt = :sdt, updated_at = now() WHERE id = :actor`, cộng `UPDATE ... SET danh_xung = :danh_xung` khi body có khoá `danh_xung` → đọc lại hồ sơ (shape R-01) **trong cùng transaction đó**. `UPDATE` giữ row lock tới lúc commit ⇒ hai PATCH cạnh tranh của cùng một người bị serialize, và response luôn là giá trị mà CHÍNH request này vừa ghi (xem §8d mục 6) | — (không phát event: xem §8d mục 4) | `400 VALIDATION_FAILED`, `401 UNAUTHORIZED`, `404 USER_NOT_FOUND`, `409 SDT_TAKEN` |

| `POST /v1/cohort-sessions/:id/release` | `academic_admin` / `super_admin` | **Thêm v4.14, 2026-09-08** (`.ai/DR-staff-readmodel-luot-1.md` D4). Mở buổi học BẰNG TAY khi cron `session_release` không mở — `release_policy='manual_open'`, buổi lọt cửa sổ grace 24h, hoặc cron hỏng. Buổi phải tồn tại và `released_at IS NULL`. **Bất biến CAS:** mọi vị từ nằm trong `WHERE` của chính câu `UPDATE`, KHÔNG `SELECT` trước rồi mới ghi — check-then-write không khoá row, hai lời gọi cùng đọc thấy `NULL` rồi cùng ghi (`SPEC-worker-release-session §2` ghi cùng bất biến cho phía worker). `released_at` lấy `now()` của **database**, không phải đồng hồ Node | `UPDATE lop_hoc.cohort_sessions SET released_at = now() WHERE id = :id AND released_at IS NULL` — quyết định kết quả bằng **số dòng bị ảnh hưởng** | — (không phát event: cron không phát, lệnh tay cũng không, để hai đường mở buổi có cùng hệ quả) | `404 SESSION_NOT_FOUND`, `409 SESSION_ALREADY_RELEASED` |
| `POST /v1/cohorts/:id/trainers` | `academic_admin` / `super_admin` | **Thêm v4.14, 2026-09-08** (`DR-staff-readmodel-luot-1.md` D6). Gán giảng viên/mentor vào lớp — đường ghi `lop_hoc.trainer_assignments` **DUY NHẤT**; trước v4.14 bảng này chỉ có đường đọc (`P-STAFF`), nên không ai vào được màn staff. Người được gán phải đã có role `trainer`, `mentor` hoặc `academic_admin` trong `he_thong.user_roles` — kiểm TRƯỚC khi ghi, vì gán một học viên là cấp cho họ quyền chạm dữ liệu cả lớp. `role` chỉ nhận `trainer` \| `mentor`. **Idempotent**: `UNIQUE(trainer_id, cohort_id)` ⇒ gán lại trả OK, không ném lỗi trùng ra mặt người dùng | `INSERT lop_hoc.trainer_assignments ... ON CONFLICT DO NOTHING` | — | `404 COHORT_NOT_FOUND`, `404 USER_NOT_FOUND`, `400 NOT_A_TRAINER_OR_MENTOR` |
| `GET /v1/cohorts/:id/staff` | `trainer` / `mentor` (đúng lớp) / `academic_admin` / `super_admin` | Danh sách nhân sự của lớp, đúng `{user_id, ho_ten, role}`; role public là `trainer` / `mentor` / `assistant` / `technician`, không liệt kê user chưa có `trainer_assignments` | `SELECT trainer_assignments JOIN nguoi_dung` | — | `403 FORBIDDEN` |
| `GET /v1/cohorts/:id/staff/candidates` | `academic_admin` / `super_admin` | Danh sách `{user_id, ho_ten}` có ít nhất một role `trainer` / `mentor` / `academic_admin` và chưa thuộc lớp; không đưa học viên vào | `SELECT nguoi_dung JOIN user_roles` | — | `403 FORBIDDEN`, `404 COHORT_NOT_FOUND` |
| `GET /v1/cohorts/:id/san-sang-khai-giang` | `academic_admin` / `super_admin` | Khung "Sẵn sàng khai giảng" (`docs/spec/SPEC-san-sang-khai-giang.md`). Trả `{da_bat_dau, muc: [{ma, trang_thai, so_luong?, buoi?}]}`; `ma` là tập đóng theo thứ tự `mo_ghi_danh`, `lich_buoi`, `giang_vien`, `phu_trach_buoi`, `zoom`, `nhom_zalo`, `bai_tap`, `khao_sat`, `tai_lieu_tro_ly`; `trang_thai ∈ dat\|thieu\|luu_y`; `buoi` là số thứ tự buổi chưa huỷ (từ 1, theo ngày). `da_bat_dau` = buổi chưa huỷ đầu tiên có `session_date <= now()`. Phụ trách buổi = `session_staff` vai `lead`; phòng Zoom = `meeting_url` không rỗng (bỏ qua khi `cohorts.zoom_auto`); `bai_tap` dùng chung biểu thức SQL với cổng chứng nhận (`bat-buoc-nop-bai.sql.ts`); khảo sát = form `v1` của khoá đã phát hành và lớp chưa đóng form; tài liệu trợ lý = `knowledge_documents` đã nạp của lớp hoặc khoá (chỉ `luu_y`) | `SELECT cohorts, cohort_sessions, session_staff, assignments, trainer_assignments, forms, form_versions, form_assignments, knowledge_documents` | — | `403 FORBIDDEN`, `404 COHORT_NOT_FOUND` |
| `DELETE /v1/cohorts/:id/trainers/:trainerId` | `academic_admin` / `super_admin` | Transaction khoá cohort; chỉ **buổi `scheduled` trong tương lai** (`session_date > now()`) mất người đó. Slot quá khứ, `live`, `completed` và `cancelled` giữ lịch sử; default trỏ người đó thành null. Có ticket `open` / `assigned` / `answered` / `reopened` đang giao người đó trong lớp ⇒ 409 và không đổi gì. Lệnh set staffing khoá cùng cohort + session nên sau khi khoá removal được lấy, writer đồng thời phải chờ và kiểm lại `trainer_assignments` trước insert | `DELETE session_staff`, `UPDATE cohorts`, `DELETE trainer_assignments` | — | `404 COHORT_NOT_FOUND`, `409 STAFF_HAS_OPEN_ESCALATIONS` |
| `GET /v1/cohorts/:id/staffing-defaults` | `trainer` / `mentor` (đúng lớp) / `academic_admin` / `super_admin` | **Thêm 2026-10-08** (`DC-phan-cong-nhan-su-buoi.md` T-b). Trả `{lead_id, assistant_id, technician_id}`; trainer/mentor phải qua `CohortResourceGuard`, admin đọc mọi lớp | `SELECT cohorts.default_*_id` | — | `403 FORBIDDEN`, `404 COHORT_NOT_FOUND` |
| `PUT /v1/cohorts/:id/staffing-defaults` | `academic_admin` / `super_admin` | Body strict `{lead_id, assistant_id, technician_id}` (mỗi field ID hoặc `null`). Mỗi ID khác null phải có `trainer_assignments` đúng lớp, kiểm trong cùng transaction; thiếu ⇒ không ghi gì | `UPDATE cohorts SET default_*_id` | — | `404 COHORT_NOT_FOUND`, `422 STAFF_NOT_ASSIGNED_TO_COHORT` |
| `POST /v1/cohorts/:id/staffing-defaults/apply` | `academic_admin` / `super_admin` | Điền default vào từng slot trống `(session, role)` của các buổi không `cancelled`; không ghi đè slot gán tay. Defaults còn phải là người của lớp trong transaction | `INSERT session_staff ... ON CONFLICT (cohort_session_id, role) DO NOTHING` | — | `404 COHORT_NOT_FOUND`, `409 SESSION_STAFF_CONFLICT`, `422 STAFF_NOT_ASSIGNED_TO_COHORT` |
| `GET /v1/cohort-sessions/:id/staffing` | `trainer` / `mentor` (đúng lớp) / `academic_admin` / `super_admin` | Trả `{lead, assistant, technician, missingLead, missingAssistant}` từ `session_staff`; reader staff ngoài lớp bị từ chối | `SELECT session_staff` | — | `403 NOT_ASSIGNED`, `404 SESSION_NOT_FOUND` |
| `PUT /v1/cohort-sessions/:id/staff/:role` | `academic_admin` / `super_admin` | `role ∈ lead\|assistant\|technician`, body strict `{user_id}` (ID để gán hoặc `null` để gỡ). Người được gán phải có `trainer_assignments` đúng lớp trong transaction. Không SELECT-rồi-INSERT cho uniqueness: cùng slot hoặc cùng người ở hai role ⇒ 409 | `INSERT/DELETE session_staff` | — | `404 SESSION_NOT_FOUND`, `409 SESSION_STAFF_CONFLICT`, `422 STAFF_NOT_ASSIGNED_TO_COHORT` |
| `POST /v1/me/assignments/:id/upload-intents` | `student` | **Thêm v4.15, 2026-09-11; sửa v4.15.1, 2026-09-11 (remediation A-T3-rem); sửa v4.15.3, 2026-09-11 tối (D20)** (`.ai/DR-web-hoc-vien-v1.md` D5 + §8 D20, `.ai/PLAN-web-hoc-vien-A-api.md` Việc 3, `.ai/PLAN-web-hoc-vien-G.md` task 2). Body `{ file_name, mime_type, size_bytes, cohort_id? }`. `:id` = `assignments.id`. **D20 — nhận `cohort_id?`** (SPEC trước v4.15.3 ghi "KHÔNG nhận `cohort_id` từ client", ĐÃ SỬA: một học viên có thể có hai enrollment active cùng giáo trình, cần khai rõ lớp để hết đoán). Có `cohort_id` ⇒ CHỈ enrollment của đúng lớp đó; không có ⇒ luật tất định (lớp `live` trước `self_paced`, kích hoạt gần nhất, `id` lớn nhất — thay `LIMIT 1` không `ORDER BY` cũ). Vé ghi `upload_intents.cohort_id = ` lớp đã resolve — dùng khi nộp bài (xem gate "vé khác lớp" ở `POST /v1/assignments/:id/submissions` dưới). Không thuộc/không đủ điều kiện ⇒ gộp CHUNG `403 NOT_ENROLLED`, không phân biệt (IDOR), cùng gate release + curriculum-version của R-05 (`findOpenAssignmentsForUser`, MỘT câu SQL dùng chung, không viết JOIN thứ hai song song): assignment phải thuộc session **đã release** (`release_policy <> 'locked' AND released_at IS NOT NULL AND released_at <= now()`) **và** `l.curriculum_version_id = c.curriculum_version_id`. **Gate trạng thái attempt DÙNG CHUNG với `POST /v1/assignments/:id/submissions`** (v4.15.1 — trước đó thiếu, học viên xin được upload cho assignment đang `submitted` chờ chấm hoặc đã hết `max_attempts`, rồi submit ngay sau bị từ chối): cùng hàm `planAttempt` (`.ai/DC-nop-lai-khi-cho-cham.md` H1/H5): lượt đang chờ chấm ⇒ cho xin vé (nộp lại thay bản đó, kể cả khi đã dùng lượt cuối); đã `passed` ⇒ `409 ALREADY_SUBMITTED`; số lượt đã dùng (không tính bản `superseded`) `>= max_attempts` ⇒ `409 MAX_ATTEMPTS_REACHED`; `needs_revision` còn lượt KHÔNG bị chặn. Gate này là **advisory** (chỉ SELECT, không khoá): `POST /v1/assignments/:id/submissions` tự kiểm LẠI đúng gate này trong transaction của chính nó trước khi ghi, nên trạng thái có thể đổi giữa lúc xin upload và lúc submit thật (đúng hành vi, không phải lỗi). **KHÔNG áp dụng cho `/v1/bot/*` presign** (API-BOT-09 — bot vẫn có cùng khoảng trống này, CONTRA-PENDING, ngoài phạm vi remediation này). Sau các gate trên, gọi ĐÚNG `StorageService.createUploadIntent` mà bot dùng (API-BOT-09) — cùng luật MIME whitelist (PDF/ZIP/JSON/PNG/DOCX/JPG/WebP/HEIC/HEIF) + size ≤ 26214400 byte, **KHÔNG mang idempotency lock của bot** (route Web không dùng Generic Idempotency Store, cùng `POST /v1/assignments/:id/submissions`). `upload_id` trả về dùng NGAY được trong `POST /v1/assignments/:id/submissions` đã có — không có route "complete-upload" riêng cho BTVN | `INSERT lop_hoc.upload_intents` trong 1 transaction | — | `403 NOT_ENROLLED`, `409 ALREADY_SUBMITTED`, `409 MAX_ATTEMPTS_REACHED`, `400 INVALID_MIME_TYPE`, `400 FILE_SIZE_EXCEEDS_LIMIT` |
| `PUT /v1/me/assignments/:id/draft` | `student` | **Thêm 12/09/2026, sửa 12/09/2026 tối (D29)** (`.ai/DR-web-hoc-vien-v1.md` §9 D27 + §10 D29, `.ai/PLAN-web-hoc-vien-H.md` Task H1 + Task H4). Body `{ cohort_id?, submission_text?, external_url?, attempts_seen }` — PUT ghi đè TOÀN PHẦN (không phải PATCH): `submission_text`/`external_url` thiếu ⇒ coi là rỗng, KHÔNG giữ giá trị cũ. `cohort_id` cùng luật D20 (R-06/upload-intents). `attempts_seen` (D29, **BẮT BUỘC**, số nguyên ≥ 0) — số lượt nộp của `(enrollment, assignment)` client ĐANG THẤY; thiếu/sai kiểu ⇒ `400 VALIDATION_FAILED`. Gate = gate xin upload-intent (R-41, KHÔNG phải P-STUDENT của R-06): enrollment active khớp curriculum + `cohort_id`, và assignment thuộc buổi đã release — không đạt ⇒ `403 NOT_ENROLLED` đồng nhất. `submission_text` trần 20.000 ký tự (D24, Zod `.max(20000)` + CHECK DB migration 017 — hai lớp phòng thủ). **D29 — không còn "ai gửi request sau cùng luôn thắng" tuyệt đối như D27 gốc:** ghi/xoá nháp ở route này VÀ bước xoá nháp trong `writeSubmission` (nộp bài) giữ CHUNG một khoá `pg_advisory_xact_lock` theo `(enrollment_id, assignment_id)` (một hàm dẫn xuất khoá duy nhất, dùng ở cả hai đường); trong khoá, route này đếm số lượt nộp THẬT và so với `attempts_seen` — lệch ⇒ `409 DRAFT_STALE`, KHÔNG ghi, KHÔNG xoá gì (đóng race "nháp ma": một PUT cũ về server SAU một lượt nộp mới không còn ghi đè được state đã đổi). Khớp: cả hai trường nội dung rỗng (sau `.trim()`) ⇒ XOÁ nháp, response `data: null`; ngược lại trả nháp vừa ghi, đọc lại từ DB (không dội tiếng vọng body) | Trong khoá advisory: đếm `SELECT count(*) FROM lop_hoc.assignment_submissions WHERE enrollment_id = :enrollment_id AND assignment_id = :assignment_id`; khớp `attempts_seen` VÀ không rỗng ⇒ `INSERT ... ON CONFLICT (enrollment_id, assignment_id) DO UPDATE` (`UNIQUE` migration 017); khớp VÀ rỗng ⇒ `DELETE FROM lop_hoc.assignment_submission_drafts WHERE enrollment_id = :enrollment_id AND assignment_id = :assignment_id`; lệch ⇒ không câu ghi nào chạy | — (không phát event — nháp là trạng thái tạm, không phải sự kiện nghiệp vụ cần fan-out) | `403 NOT_ENROLLED`, `400 VALIDATION_FAILED`, `409 DRAFT_STALE` |
| `POST /v1/me/notifications/:id/read` | mọi role (session) | **Thêm v4.15.2, 2026-09-11** (`.ai/DR-web-hoc-vien-v1.md` D7, `.ai/PLAN-web-hoc-vien-A-api.md` Việc 4). Đánh dấu MỘT thông báo của chính actor đã đọc. `:id` = `he_thong.notifications.id`. Của mình (chưa đọc) ⇒ ghi `read_at`; của mình (đã đọc từ trước) ⇒ **idempotent**, không ghi lại, trả nguyên `read_at` cũ; không phải của mình hoặc không tồn tại (kể cả `target_type='telegram_context'`) ⇒ `404`, không phân biệt hai ca (§8b.2 nguyên tắc 2) | `UPDATE he_thong.notifications SET read_at = now() WHERE id = :id AND user_id = :actor AND target_type = 'user' AND read_at IS NULL` — quyết định 200-mới-ghi vs 200-idempotent vs 404 bằng **số dòng bị ảnh hưởng**, KHÔNG `SELECT` trước rồi mới ghi (cùng bất biến CAS `POST /v1/cohort-sessions/:id/release`); 0 dòng ⇒ một câu `SELECT` SAU đó (không phải trước) để phân biệt 404/200-idempotent | — | `404 NOT_FOUND` |
| `POST /v1/me/notifications/read-all` | mọi role (session) | **Thêm v4.15.2, 2026-09-11** (D7, Việc 4). Đánh dấu TOÀN BỘ thông báo chưa đọc của actor. Luôn `200`, kể cả khi không có dòng nào chưa đọc (`updated: 0`) | `UPDATE he_thong.notifications SET read_at = now() WHERE user_id = :actor AND target_type = 'user' AND read_at IS NULL` — response `{ updated: n }` = số dòng bị ảnh hưởng | — | — |
| `DELETE /v1/me/assistant/sessions/:id` | `student` | **Thêm 24/09/2026** (`.ai/DR-assistant-lich-su-hoi-thoai.md` §2b, `.ai/PLAN-assistant-lich-su.md` Task 3). Học viên tự xoá MỘT phiên hội thoại với Bé Thông của chính mình. `:id` = `assistant_turns.phien_id` (UUID; sai định dạng ⇒ `400 VALIDATION_FAILED`). Xoá mọi lượt của phiên ở mọi kênh (web + Zalo riêng chung một luồng); phiên đó không còn vào ngữ cảnh của câu hỏi sau. Không phải của mình, thuộc nhóm Zalo hoặc không tồn tại ⇒ `404 NOT_FOUND`, không phân biệt. Chạy dưới khoá advisory theo luồng, cùng khoá với đường ghi lượt | `DELETE FROM he_thong.assistant_turns WHERE pham_vi = 'rieng' AND user_id = :actor AND phien_id = :id` — 0 dòng ⇒ 404 | — (không phát event) | `404 NOT_FOUND`, `400 VALIDATION_FAILED` |
| `POST /v1/cohort-sessions/:id/recording` | `academic_admin` / `super_admin` / `trainer` / `mentor` (scoped) | **Thêm v4.15.3, 2026-09-11** (`.ai/DR-web-hoc-vien-v1.md` D4, `.ai/PLAN-web-hoc-vien-A-api.md` Việc 5). Body `{ url }`. AA/SA ghi được MỌI lớp; trainer/mentor CHỈ lớp mình được gán (`lop_hoc.trainer_assignments`, cùng predicate R-39/`findStaffCohortSummary`) — kiểm role KHÔNG ĐỦ, thiếu vế `trainer_assignments` là lỗ hổng thật (Acceptance T5 counterexample). `url` phải là link YouTube hợp lệ (`youtu.be/<id>`, `watch?v=<id>`, `/live/<id>`, có hoặc không scheme) — server tách **video id 11 ký tự** (`extractYoutubeVideoId`, hàm thuần, `cohorts.types.ts`); link khác/id sai độ dài ⇒ `400 UNSUPPORTED_RECORDING_URL`, từ chối TRƯỚC khi mở transaction (D3 — "không lưu thứ web không phát được"). Buổi phải **đã kết thúc**: `session_date + duration_minutes <= now()`. **Ghi đè được** — dán nhầm thì dán lại, mỗi lần ghi vẫn một dòng audit riêng | `UPDATE lop_hoc.cohort_sessions SET meeting_recording_id = :video_id, recording_set_at = now() WHERE id = :id AND (session_date + (duration_minutes \|\| ' minutes')::interval) <= now()` — **thêm 11/09/2026 (D13, DR §7):** `recording_set_at = now()` ghi CÙNG câu `UPDATE` này, kể cả khi ghi đè (dán lại thì cập nhật lại) — R-03 dùng cột này làm cửa sổ "recording mới" (D8, 7 ngày). Bất biến CAS NGUYÊN VĂN như `:id/release` (predicate "đã kết thúc" nằm trong chính `WHERE`, không `SELECT` rồi mới ghi); lookup `cohortId`/`meeting_recording_id` cũ (cho kiểm quyền + audit `before_state`) và audit write cùng MỘT transaction với CAS | — (không phát event — ngoài phạm vi run này, xem `session.released`/`recording.added` ở DR §6 Plan C) | `404 SESSION_NOT_FOUND`, `403 NOT_ASSIGNED`, `409 SESSION_NOT_ENDED`, `400 UNSUPPORTED_RECORDING_URL` |
| `PUT /v1/cohort-sessions/:id/location` | `academic_admin` / `super_admin` / `trainer` / `mentor` (scoped) | **Thêm F-T1, 2026-09-11; sửa remediation cùng ngày (Control ruling, review độc lập CHANGES_REQUESTED trên `56b070e`)** (`.ai/DR-web-hoc-vien-v1.md` §7 D16, `.ai/PLAN-web-hoc-vien-F-offline.md` Task 1). Body chấp nhận ĐÚNG MỘT trong hai hình: **set** `{ name: chuỗi non-empty, address: chuỗi non-empty, map_url: "https://…" \| null }` (map link TUỲ CHỌN) hoặc **clear** `{ name: null, address: null, map_url: null }` — trả buổi về thuần online khi venue huỷ nhưng buổi vẫn học qua Zoom (D16 "đổi được", không phải chỉ "sửa được"). Tổ hợp khác (null lẫn giá trị, chuỗi rỗng/toàn khoảng trắng) ⇒ `400 VALIDATION_FAILED` — kiểm bằng hàm thuần `normalizeSessionLocationInput` (`cohorts.types.ts`), KHÔNG round-trip DB. Cùng luật quyền D4/`:id/recording`: AA/SA ghi được MỌI lớp; trainer/mentor CHỈ lớp mình được gán (`lop_hoc.trainer_assignments`) — kiểm role KHÔNG ĐỦ, thiếu vế `trainer_assignments` là lỗ hổng thật. Ở hình "set", `map_url` khác `null` thì phải bắt đầu `https://` — kiểm RIÊNG ở SERVICE (không phải Zod) ⇒ `400 INVALID_LOCATION_MAP_URL`; CHECK DB `chk_session_location_map_url_https` (migration 016) là lưới an toàn thứ hai. **Ghi đè được, và xoá cũng là ghi đè** — sửa lại/xoá lại thì gọi lại, mỗi lần ghi vẫn một dòng audit riêng (kể cả clear) | `UPDATE lop_hoc.cohort_sessions SET location_name = :name, location_address = :address, location_map_url = :map_url, updated_at = now() WHERE id = :id` trong transaction cùng lookup `FOR UPDATE` (kiểm quyền + audit `before_state`, cùng khuôn `lockSessionForRecording`) — ba tham số bind độc lập, `null` (clear) đi qua CÙNG câu UPDATE, không có nhánh SQL riêng | `session.location_changed` — payload ĐÚNG `{ cohort_id, cohort_session_id }` (khác `session.rescheduled` không mang `old_*`/`new_*`); phát cho CẢ set lẫn clear (học viên phải được báo khi địa điểm biến mất, không chỉ khi đổi); worker fan-out (plan F task 2) dùng lại bộ tìm người nhận của `session.rescheduled` | `404 SESSION_NOT_FOUND`, `403 NOT_ASSIGNED`, `400 VALIDATION_FAILED`, `400 INVALID_LOCATION_MAP_URL` |
| `POST /v1/cohort-sessions/:id/zoom-intervals/assign` | `academic_admin` / `super_admin` (không có nhánh staff được gán lớp) | **Thêm 13/11/2026** (`.ai/DR-sua-tay-diem-danh.md` §2a, `.ai/DC-sua-tay-diem-danh.md` T1). Body `{ interval_ids: string[] (1..50, chuỗi số dương, không trùng), enrollment_id: string }`. Gán các khoảng Zoom CHƯA khớp của buổi cho một ghi danh `active`/`completed` của đúng lớp, đặt `assigned_by` = người làm, rồi đưa buổi về hàng đợi tính lại (`attendance_status = 'pending'`, `attendance_sync_attempts = 0`, `attendance_sync_next_at = now()`, `attendance_finalized_at` và `attendance_sync_first_failed_at` = NULL). Mọi điều kiện kiểm TRONG khoá dòng buổi; thứ tự kiểm: buổi tồn tại → đã kết thúc (`status <> 'cancelled'` và `session_date + duration_minutes <= now()`) → có phòng Zoom (`actual_ended_at IS NOT NULL`) → ghi danh thuộc lớp. Số khoảng cập nhật được khác số id gửi lên ⇒ rollback `409 KHOANG_DA_DOI`. Trả `200 { data: { attendance_status: "pending" } }`. Kết quả hiện sau lượt tính kế tiếp của worker (cỡ một phút) | transaction: `SELECT … FROM lop_hoc.cohort_sessions WHERE id = :id FOR UPDATE` (cùng khoá `lockPendingSession` của worker) → `SELECT 1 FROM lop_hoc.enrollments WHERE id AND cohort_id AND status IN ('active','completed')` → `UPDATE lop_hoc.zoom_participant_intervals SET enrollment_id, assigned_by WHERE id = ANY(:ids) AND cohort_session_id = :id AND enrollment_id IS NULL` → `UPDATE lop_hoc.cohort_sessions SET attendance_status = 'pending', …` → audit `web.attendance.assign_intervals` (`before_state { interval_ids, enrollment_id: null, attendance_status }`, `after_state { interval_ids, enrollment_id, attendance_status: "pending" }`) | — | `404 SESSION_NOT_FOUND`, `409 SESSION_NOT_ENDED`, `409 BUOI_KHONG_CO_ZOOM`, `409 GHI_DANH_KHONG_THUOC_LOP`, `409 KHOANG_DA_DOI`, `403 FORBIDDEN`, `400 VALIDATION_FAILED` |
| `POST /v1/cohort-sessions/:id/zoom-intervals/unassign` | `academic_admin` / `super_admin` | **Thêm 13/11/2026** (DR §2b, DC T1). Body `{ interval_ids: string[] (1..50, không trùng) }`. Bỏ gán các khoảng ĐÃ GÁN TAY (`assigned_by IS NOT NULL`): `enrollment_id` và `assigned_by` về NULL, rồi đưa buổi về tính lại như `assign`. Khoảng khớp qua registrant (`assigned_by IS NULL`) không bỏ gán được. Id không thuộc buổi này ⇒ `409 KHOANG_DA_DOI`. Trả `200 { data: { attendance_status: "pending" } }` | transaction: khoá dòng buổi `FOR UPDATE` → `SELECT … FROM lop_hoc.zoom_participant_intervals WHERE id = ANY(:ids) AND cohort_session_id = :id FOR UPDATE` → `UPDATE … SET enrollment_id = NULL, assigned_by = NULL WHERE id = ANY(:ids) AND cohort_session_id = :id AND assigned_by IS NOT NULL` (số dòng phải bằng số id) → đưa buổi về `pending` → audit `web.attendance.unassign_intervals` (`before_state { intervals: [{ id, enrollment_id }], attendance_status }`, `after_state { interval_ids, enrollment_id: null, attendance_status: "pending" }`) | — | `404 SESSION_NOT_FOUND`, `409 SESSION_NOT_ENDED`, `409 BUOI_KHONG_CO_ZOOM`, `409 KHOANG_DA_DOI`, `409 KHOANG_KHONG_BO_GAN_DUOC`, `403 FORBIDDEN`, `400 VALIDATION_FAILED` |
| `PUT /v1/cohort-sessions/:id/attendance/:enrollmentId` | `academic_admin` / `super_admin` | **Thêm 13/11/2026** (DR §2c, DC T1). Body là MỘT trong hai hình, mỗi hình `.strict()`: **ghi đè** `{ status: "present"\|"late"\|"absent"\|"excused", ly_do: chuỗi đã trim, 1..500 }` (thiếu hoặc toàn khoảng trắng ⇒ `400`) hoặc **trả về theo Zoom** `{ tra_ve_zoom: true }`; gửi cả hai ⇒ `400`. Ghi đè đặt dòng `attendance_records` thành `source = 'manual'`, `updated_by` = người làm, giữ `attendance_minutes`, KHÔNG đổi trạng thái buổi; chạy được cả buổi không có Zoom nhưng buổi phải đã kết thúc. `{ tra_ve_zoom: true }` cần buổi có phòng Zoom (`actual_ended_at` có giá trị) và rẽ hai nhánh theo dòng hiện tại, KHÔNG có nhánh `409` vì trạng thái dòng. **Trả về**: dòng tồn tại và là `manual`/`csv_import`/`self_checkin` hoặc `excused` ⇒ ghi `status = 'unknown'`, `source = 'zoom_webhook'` (worker chỉ ghi lại dòng `zoom_webhook` không `excused`) rồi đưa buổi về tính lại. **Tính lại** (Panda chọn 15/11/2026, `.ai/DC-sau-pr297.md` T1): dòng chưa có, hoặc `zoom_webhook` không `excused` ⇒ KHÔNG ghi gì vào `attendance_records`, chỉ đưa buổi về tính lại (cùng hình trạng với gán/bỏ gán khoảng: `pending`, `attempts = 0`, `next_at = now()`, `finalized_at` và `first_failed_at` NULL); buổi đang `pending` sẵn vẫn được, gọi lặp không lỗi. Trả `200 { data: { enrollment_id, status, source, attendance_status: "pending" } }`; nhánh tính lại trả `status`/`source` hiện có của dòng (`null` khi chưa có dòng) | transaction: khoá dòng buổi `FOR UPDATE` → kiểm ghi danh thuộc lớp → ghi đè: `INSERT … ON CONFLICT (enrollment_id, cohort_session_id) DO NOTHING` rồi (nếu đã có dòng) `SELECT … FOR UPDATE` + `UPDATE`; `tra_ve_zoom`: `SELECT … FOR UPDATE` dòng điểm danh rồi rẽ nhánh — trả về: `UPDATE … WHERE source <> 'zoom_webhook' OR status = 'excused'` + đưa buổi về `pending`; tính lại: chỉ đưa buổi về `pending` → audit: ghi đè và trả về ghi `web.attendance.override_status` (`before_state { enrollment_id, status, source }` — dòng chưa có thì `status`/`source` = null; `after_state` cùng hình; `reason` = lý do người nhập, trả về theo Zoom ghi null); tính lại ghi MỘT dòng `web.attendance.recompute_session` (`before_state { enrollment_id, status, source, attendance_status }` với `status`/`source` null khi chưa có dòng và `attendance_status` đọc sau khi khoá; `after_state` cùng `status`/`source` và `attendance_status: "pending"`; `reason` null; không đổi dòng của học viên nên không dùng chung action sửa tay) | — | `404 SESSION_NOT_FOUND`, `409 SESSION_NOT_ENDED`, `409 BUOI_KHONG_CO_ZOOM` (chỉ `tra_ve_zoom`), `409 GHI_DANH_KHONG_THUOC_LOP`, `409 INVALID_STATE_TRANSITION` (chỉ chốt phòng thủ: dòng đổi giữa lúc trả về, không xảy ra trong khoá), `403 FORBIDDEN`, `400 VALIDATION_FAILED` |
| `GET /v1/cohort-sessions/:id/diem-danh` | `academic_admin` / `super_admin` | **Thêm 13/11/2026** (DR §2, §5, DC T3). Dữ liệu một lần tải cho thẻ "Điểm danh" của `/quan-tri/[cohortId]/buoi/[sessionId]`; `Cache-Control: private, no-store`. Response `data`: `buoi { id, da_ket_thuc, ket_thuc_luc, co_zoom, hoc_qua_zoom, attendance_status: "pending"\|"provisional"\|"final"\|null }` · `tong_hop { so_hoc_vien, co_mat, muon, vang, co_phep, chua_ro }` · `hoc_vien[] { enrollment_id, ho_ten, status: "present"\|"late"\|"absent"\|"excused"\|"unknown"\|null (chưa có dòng), source: "manual"\|"zoom_webhook"\|"csv_import"\|"self_checkin"\|null, attendance_minutes, vao_luc (join_at sớm nhất trong các khoảng đã khớp, ISO), checkin_luc (ISO, `attendance_records.updated_at` khi source = self_checkin, còn lại null), sua_tay { boi, ly_do, luc } \| null (chỉ khi source = manual; ly_do lấy từ audit override_status mới nhất của ghi danh), chung_nhan { da_cap, khong_con_du_dieu_kien, mat_dieu_kien_neu: ("present"\|"late"\|"absent"\|"excused")[] } }` (ghi danh `active`/`completed`, sắp theo `ho_ten`) · `khoang_chua_khop[] { id, display_name, join_at, leave_at }` · `khoang_da_khop[] { id, enrollment_id, ho_ten, display_name, join_at, leave_at, gan_tay { boi } \| null }`. `da_ket_thuc` = `status <> 'cancelled'` và `session_date + duration_minutes <= now()`; `ket_thuc_luc` = `session_date + duration_minutes` (ISO, cùng mốc `da_ket_thuc` so với now); `co_zoom` = `actual_ended_at IS NOT NULL`; `hoc_qua_zoom` = `meeting_provider IS NOT DISTINCT FROM 'zoom'` (boolean, NULL ra false); hai danh sách khoảng rỗng khi `co_zoom = false`. `chung_nhan.da_cap` = có chứng nhận `hieu_luc`; `khong_con_du_dieu_kien` = đã cấp và theo dữ liệu hiện tại còn lý do không đạt (cùng `evaluateLearner` với `GET /v1/cohorts/:id/chung-nhan`); `mat_dieu_kien_neu` = trạng thái mà nếu đặt cho buổi này thì người đã cấp bị thiếu điểm danh của chính buổi này (rỗng khi chưa cấp, buổi đã huỷ, hoặc đã học bù). Chỉ đọc, không đổi gì | `SELECT` trong một transaction: `lop_hoc.cohort_sessions`, trạng thái chứng nhận của lớp (cùng bộ đọc `chung-nhan.state.ts` với `ChungNhanService`), `lop_hoc.attendance_records` + `he_thong.nguoi_dung`, `lop_hoc.zoom_participant_intervals`, `he_thong.audit_logs` (`web.attendance.override_status`) | — | `404 SESSION_NOT_FOUND`, `403 FORBIDDEN` |
| `POST /v1/cohort-sessions/:id/check-in/open` · `GET .../check-in/code` · `GET .../check-in/attendees` | `academic_admin` / `super_admin` / `trainer` / `mentor` (scoped) | **Thêm F-T3, 2026-09-11; sửa remediation cùng ngày (Control ruling, review độc lập CHANGES_REQUESTED trên `80bc345`)** (`.ai/DR-web-hoc-vien-v1.md` §7 D17, `.ai/PLAN-web-hoc-vien-F-offline.md` Task 3). Cùng luật quyền D4/D16: AA/SA mọi lớp; trainer/mentor CHỈ lớp được gán. `POST .../open` sinh `checkin_secret` ngẫu nhiên (32 byte hex) **CHỈ khi cột đang NULL** (mở lại KHÔNG đổi secret — mã staff đang chiếu không hết hạn oan), `checkin_opened_at` LUÔN cập nhật lại `now()`. `GET .../code` trả `code` (8 hex, `HMAC-SHA256(checkin_secret, session_id ‖ cửa sổ 30 giây)` rút gọn) + `expires_at` — `checkin_secret` chưa từng mở ⇒ `409 CHECKIN_NOT_OPENED`. `checkin_secret` **KHÔNG BAO GIỜ** xuất hiện trong bất kỳ response/audit nào của cả ba route (D17: "không bao giờ rời server"). **`GET .../attendees` — freeze remediation F-T3:** response ĐÚNG `{ count: number, names: string[] }`, `names` = `ho_ten` (chuỗi rỗng/null phòng thủ ⇒ `"Học viên"`, KHÔNG có thật vì `nguoi_dung.ho_ten` `NOT NULL`), xếp theo thứ tự check-in — **KHÔNG** `user_id`/`status`/`checked_in_at` (bản trước `80bc345` lộ cả ba, review độc lập bắt: D17/T3 chỉ xin "số + tên", không phải danh sách điểm danh nội bộ) | `UPDATE lop_hoc.cohort_sessions SET checkin_secret = :secret, checkin_opened_at = now(), updated_at = now() WHERE id = :id` trong transaction cùng lookup `FOR UPDATE` (audit `before_state`/`after_state` chỉ mang `checkin_opened_at`, cùng khuôn `:id/location`); `GET .../code` và `GET .../attendees` READ THUẦN, không transaction — `attendees` `SELECT u.ho_ten FROM lop_hoc.attendance_records ar JOIN lop_hoc.enrollments e ON e.id = ar.enrollment_id JOIN he_thong.nguoi_dung u ON u.id = e.user_id WHERE ar.cohort_session_id = :id ORDER BY ar.updated_at ASC` | `web.cohort_session.open_checkin` (chỉ `POST .../open`; `GET .../code`/`GET .../attendees` không ghi audit — route đọc) | `404 SESSION_NOT_FOUND`, `403 NOT_ASSIGNED`, `409 CHECKIN_NOT_OPENED` (`GET .../code`) |
| `POST /v1/cohort-sessions/:id/host-token` (không body) | `trainer` / `mentor` / `academic_admin` / `super_admin` + **người gọi là `session_staff` vai `lead` của ĐÚNG buổi hoặc là admin** (T6: trợ giảng/kỹ thuật viên của buổi nhận `403 ZOOM_HOST_LEAD_ONLY`, họ vào bằng `staff-join-token`) | **Thêm T7, 2026-10-13** (`.ai/DC-zoom-buoc-1.md` QĐ6, nghiệm thu 3 và 13). Thứ tự kiểm: đăng nhập → role staff (học viên `403 FORBIDDEN`) → buổi tồn tại → staff đúng buổi hoặc admin (`403 NOT_ASSIGNED`) → giảng viên chính hoặc admin (`403 ZOOM_HOST_LEAD_ONLY`) → lớp `zoom_auto = true`, buổi `meeting_provider = 'zoom'`, có `meeting_id`, `status` là `scheduled` hoặc `live` (`409 ZOOM_MEETING_NOT_READY`) → bây giờ nằm trong `[session_date − 30′, session_date + duration_minutes]`, kín hai đầu (`409 ZOOM_OUTSIDE_WINDOW`) → đủ `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`, `ZOOM_HOST_USER_ID`, `ZOOM_SDK_KEY`, `ZOOM_SDK_SECRET` (thiếu ⇒ `503 SERVICE_UNAVAILABLE`, không nêu biến nào) → gọi Zoom (`GET /meetings/{id}` lấy `password`, `GET /users/{host}/token?type=zak` lấy ZAK; Zoom lỗi ⇒ `503 UPSTREAM_UNAVAILABLE`). Response `{ meetingNumber, password, zak, sdkKey, signature, userName, userEmail \| null, expiresAt }` + `Cache-Control: no-store`. `signature` là JWT HS256 ký bằng `ZOOM_SDK_SECRET`: `appKey`/`sdkKey` = `ZOOM_SDK_KEY`, `mn`, `role: 1`, `iat` = bây giờ − 30 s, `exp` = `tokenExp` = `iat` + 2 giờ, `video_webrtc_mode: 1`. **ZAK lấy mới mỗi lần gọi (hạn ~2 giờ), không lưu ở DB, cache, log hay trình duyệt**; `password`, `signature` cũng không lưu/log | Không ghi DB. Đọc `cohort_sessions`, `cohorts.zoom_auto`, `session_staff`, `nguoi_dung`. Log chỉ có `op=<host_token\|host_key\|host_state\|presence> outcome=<issued\|forbidden\|not_found\|not_ready\|outside_window\|not_configured\|zoom_error> session=<id>` | — | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `403 NOT_ASSIGNED`, `403 ZOOM_HOST_LEAD_ONLY`, `404 SESSION_NOT_FOUND`, `409 ZOOM_MEETING_NOT_READY`, `409 ZOOM_OUTSIDE_WINDOW`, `503 SERVICE_UNAVAILABLE`, `503 UPSTREAM_UNAVAILABLE` |
| `GET /v1/cohort-sessions/:id/host-key` | Như `host-token` | **Thêm T7, 2026-10-13** (QĐ7). Cùng luật quyền, `zoom_auto`/meeting và khung giờ như `host-token`. Response `{ hostKey }` = `ZOOM_HOST_KEY` + `Cache-Control: no-store`; thiếu biến ⇒ `503 SERVICE_UNAVAILABLE`. Trang dạy ẩn mặc định, bấm mới gọi. Không log giá trị | Không ghi DB | — | Như `host-token` (không có `UPSTREAM_UNAVAILABLE`); chỉ giảng viên chính/admin (`403 ZOOM_HOST_LEAD_ONLY`) |
| `GET /v1/cohort-sessions/:id/host-state` | Như `host-token` | **Thêm T7, 2026-10-13.** Cho trang chủ giảng viên và thẻ "Phòng học" của trang một buổi staff (`/giang-vien` và `/quan-tri` `/[cohortId]/buoi/[sessionId]`; buổi Zoom do LMS tạo có `meeting_url = null`, nên thẻ này hiện nút theo `mode` thay cho câu "Chưa có link phòng học." — chỉ khi API không trả nút nào mới hiện câu đó) quyết định hiện nút "Bắt đầu dạy". Response `{ enabled, opensAt, closesAt, mode }` (`mode` = `host` cho giảng viên chính hoặc admin, `participant` cho trợ giảng/kỹ thuật viên của buổi; web dùng nó để hiện "Bắt đầu dạy" hay "Vào phòng hỗ trợ"; `enabled` = lớp `zoom_auto` + buổi có phòng Zoom + `status` `scheduled`/`live`; `opensAt` = `session_date − 30′`, `closesAt` = `session_date + duration_minutes`). Không nhìn đồng hồ, không gọi Zoom, không trả bí mật. Người không phụ trách buổi ⇒ `403 NOT_ASSIGNED` (web coi là "không có nút") | Không ghi DB | — | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `403 NOT_ASSIGNED`, `404 SESSION_NOT_FOUND` |
| `GET /v1/cohort-sessions/:id/presence` | Như `host-token` | **Thêm T7, 2026-10-13** (QĐ6, mục "danh sách có mặt"). Cùng luật quyền; yêu cầu lớp `zoom_auto` + buổi có phòng Zoom nhưng KHÔNG yêu cầu khung giờ hay `status` (xem lại sau buổi được). Đọc `zoom_participant_intervals` của buổi với `source = 'webhook'`. Response `{ inRoomCount, participants: [{ enrollmentId, hoTen, inRoom, firstJoinAt }], staff: [{ participantKey, customerKey, hoTen, role, inRoom, firstJoinAt }], unmatched: [{ displayName \| null, inRoom, firstJoinAt }] }`. `participants` = khoảng đã có `enrollment_id` (tên học viên lấy từ LMS); `staff` = khoảng có `registrant_id` trùng một dòng `zoom_staff_registrants` của buổi (trợ giảng/kỹ thuật viên; `hoTen` lấy từ LMS, `participantKey` là định danh người trong phòng do Zoom trả; `customerKey` là mã của đúng nhân sự đó ở buổi này, trùng mã `cohost-candidates` và `staff-join-token` trả, CHỈ giảng viên chính và admin nhận mã; trợ giảng/kỹ thuật viên gọi `presence` nhận `null`, cùng luật với `cohost-candidates`; cũng `null` khi thiếu `ZOOM_SDK_SECRET`); `unmatched` = các khoảng `enrollment_id IS NULL` còn lại, gom theo `participant_key`, **không bao giờ gán theo tên** dù `display_name` trùng tên một học viên. `inRoom` = có khoảng `leave_at IS NULL`. Không tính có mặt/muộn/vắng (việc đối soát T5). `Cache-Control: no-store` | Không ghi DB | — | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `403 NOT_ASSIGNED`, `404 SESSION_NOT_FOUND`, `409 ZOOM_MEETING_NOT_READY` |
| `POST /v1/me/cohort-sessions/:id/join-token` (không body) | `student` | **Thêm T6, 2026-10-30** (`.ai/DC-zoom-t6-vao-hoc-web.md`). Học viên vào phòng Zoom bằng trang web `/zoom/hoc.html` (Meeting SDK, `role: 0`). Thứ tự kiểm, **một câu SQL cho cổng quyền** (`ZoomJoinRepository.findLearnerJoinGate`, cùng vế với R-40): ghi danh `active`\|`completed` ĐÚNG lớp của buổi hoặc lịch học bù `da_xep` của ghi danh gốc; bài học đúng phiên bản giáo trình; ghi danh `suspended`, không ghi danh và buổi không tồn tại đều `403 NOT_ENROLLED` (không phân biệt) → lớp `zoom_auto`, `meeting_provider = 'zoom'`, có `meeting_id`, `status` `scheduled`\|`live` (`409 ZOOM_MEETING_NOT_READY`) → buổi đã mở (`release_policy <> 'locked'`, `released_at <= now()`) VÀ chưa quá `giờ kết thúc + 30′` theo `now()` của database (`409 ZOOM_OUTSIDE_WINDOW`) → có registrant `status = 'created'` của CHÍNH ghi danh mà cổng đã dùng (nối `zr.enrollment_id = e.id`), `join_url` là https, tên miền Zoom, có `tk` (`409 ZOOM_REGISTRANT_NOT_READY`; học bù thường rơi vào đây) → đủ `ZOOM_SDK_KEY`, `ZOOM_SDK_SECRET` (thiếu ⇒ `503 SERVICE_UNAVAILABLE`). Mật khẩu phòng lấy từ `cohort_sessions.meeting_passcode`, thiếu thì hỏi Zoom `GET /meetings/{id}` (Zoom lỗi ⇒ `503 UPSTREAM_UNAVAILABLE`). Response `{ meetingNumber, password, tk, sdkKey, signature, userName, userEmail, expiresAt }` + `Cache-Control: no-store`; `signature` là JWT như `host-token` nhưng `role: 0` và `exp` = `iat` + 40 phút; KHÔNG có ZAK. Không có trạng thái "đã dùng" ở server: chỉ POST có đăng nhập lấy được token, GET trang tĩnh (bot xem trước link) không tiêu gì | Không ghi DB. Đọc `cohort_sessions`, `cohorts`, `lessons`, `enrollments`, `hoc_bu`, `zoom_registrants`, `nguoi_dung`. Log chỉ có `op=learner_join outcome=<issued\|forbidden\|not_found\|not_ready\|outside_window\|registrant_missing\|not_configured\|zoom_error> session=<id>` | — | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `403 NOT_ENROLLED`, `409 ZOOM_MEETING_NOT_READY`, `409 ZOOM_OUTSIDE_WINDOW`, `409 ZOOM_REGISTRANT_NOT_READY`, `503 SERVICE_UNAVAILABLE`, `503 UPSTREAM_UNAVAILABLE` |
| `POST /v1/cohort-sessions/:id/staff-join-token` (không body) | `trainer` / `mentor` / `academic_admin` / `super_admin` + **người gọi là `session_staff` vai `assistant` hoặc `technician` của ĐÚNG buổi** | **Thêm T6, 2026-10-30.** Trợ giảng/kỹ thuật viên vào phòng như người tham gia (giảng viên chính và admin chưa phân công vai này nhận `403 NOT_ASSIGNED`: họ dùng `host-token`). Cùng điều kiện "buổi sẵn sàng" và khung giờ `[giờ buổi − 30′, giờ buổi + thời lượng]` như `host-token`. Lần đầu API tạo registrant Zoom cho người này (`POST /meetings/{id}/batch_registrants`, tự duyệt, không gửi email xác nhận, email và tên lấy từ LMS) rồi lưu `zoom_staff_registrants` (giữ `pg_advisory_xact_lock` theo buổi + người quanh lời gọi Zoom và đọc lại sau khi có khoá, nên các lời gọi cùng lúc nhận đúng một registrant); các lần sau dùng lại, trừ khi dòng đã lưu thuộc phòng khác (`meeting_id` lệch) thì tạo lại. Tài khoản chưa có email ⇒ `409 ZOOM_REGISTRANT_NOT_READY`. Response `{ meetingNumber, password, tk, sdkKey, signature, userName, userEmail, customerKey, joinUrl, expiresAt }` + `no-store`: `signature` `role: 0`; `customerKey` = `hn` + 30 ký tự HMAC-SHA256(`ZOOM_SDK_SECRET`, `cohost:v1:<buổi>:<người>`) để trang dạy nhận ra họ; `joinUrl` là link riêng của app Zoom (cùng registrant). Hàm dùng chung cho nhắc lịch về sau: `ZoomJoinService.resolveStaffPersonalJoinUrl(sessionId, userId)` | Ghi `lop_hoc.zoom_staff_registrants` (migration 069; UNIQUE buổi + người; `ON CONFLICT DO UPDATE`). Đọc `cohort_sessions`, `cohorts`, `session_staff`, `nguoi_dung`. Log: `op=staff_join outcome=<…> session=<id>` | — | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `403 NOT_ASSIGNED`, `404 SESSION_NOT_FOUND`, `409 ZOOM_MEETING_NOT_READY`, `409 ZOOM_OUTSIDE_WINDOW`, `409 ZOOM_REGISTRANT_NOT_READY`, `503 SERVICE_UNAVAILABLE`, `503 UPSTREAM_UNAVAILABLE` |
| `GET /v1/cohort-sessions/:id/cohost-candidates` | Như `host-token` (giảng viên chính của buổi hoặc admin; trợ giảng/kỹ thuật viên `403 ZOOM_HOST_LEAD_ONLY`) | **Thêm T6, 2026-10-30.** Cho trang dạy nâng đồng chủ trì. Cùng điều kiện "buổi sẵn sàng" và khung giờ như `host-token`. Response `{ candidates: [{ customerKey, hoTen, role }] }`: mỗi trợ giảng/kỹ thuật viên của buổi một dòng, `customerKey` đúng giá trị `staff-join-token` gắn cho họ. Trang dạy chỉ nâng người mang đúng mã (hoặc người mà webhook đã gắn với registrant của họ); không bao giờ khớp theo tên hiển thị. `no-store` | Không ghi DB. Đọc `cohort_sessions`, `session_staff`, `nguoi_dung` | — | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `403 NOT_ASSIGNED`, `403 ZOOM_HOST_LEAD_ONLY`, `404 SESSION_NOT_FOUND`, `409 ZOOM_MEETING_NOT_READY`, `409 ZOOM_OUTSIDE_WINDOW`, `503 SERVICE_UNAVAILABLE` |
| `GET /v1/me/cohort-sessions/:id/recording` | `student` | **Thêm T8, 2026-10-16** (`.ai/DC-zoom-buoc-1.md` T8, nghiệm thu 10). Xem lại bản ghi cloud Zoom đã chép sang R2. `:id` = `cohort_sessions.id`. **Quyền nằm trong câu SQL lấy khoá R2** (`ZoomRecordingRepository.findStudentRecordingRows`): ghi danh `active`\|`completed` ĐÚNG lớp của buổi, hoặc lịch học bù `da_xep` của ghi danh gốc `active`\|`completed` (buổi bù chưa `cancelled`), VÀ buổi đã mở (`release_policy <> 'locked'`, `released_at <= now()`) VÀ đã kết thúc theo `now()` của database. Không đủ điều kiện, hoặc buổi không tồn tại ⇒ `403 FORBIDDEN` (không phân biệt hai ca). Response `{ status: 'ready'\|'processing'\|'none', parts: [{ part, url, expires_at }], chapters: [{ start_sec, title }] }` + `Cache-Control: no-store`. `chapters` (T12) = chương đã duyệt (`session_video_chapters.approved_at IS NOT NULL`) xếp theo `start_sec`, giây tính từ đầu phần 1; chỉ đọc sau khi cổng đã cho qua và chỉ có khi `ready` (còn lại `[]`). `parts` = mỗi `meeting_uuid` một phần, xếp theo `recording_start` sớm nhất của phần; trong phần lấy MP4 đã `copied` theo thứ tự ưu tiên `shared_screen_with_speaker_view` → `shared_screen_with_gallery_view` → `speaker_view` → `active_speaker` → `gallery_view` → `shared_screen` → còn lại (`@hnca/shared` `selectRecordingParts`, dùng chung với worker). `url` = URL R2 ký **300 giây**, `Content-Type: video/mp4`, `Content-Disposition: inline`. `processing` = chưa phần nào xong nhưng còn dòng MP4 `pending`\|`copying` hoặc `failed` còn giờ thử lại; `none` = không có gì đang chờ. M4A/transcript không lộ ra | Không ghi DB. Đọc `cohort_sessions`, `enrollments`, `hoc_bu`, `zoom_recording_files` | — | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `400 VALIDATION_FAILED` |
| `GET /v1/cohort-sessions/:id/recording` | `academic_admin` / `super_admin` / `trainer` / `mentor` + **admin, hoặc có dòng `session_staff` của ĐÚNG buổi, hoặc được gán lớp của buổi (`trainer_assignments`)** | **Thêm T8, 2026-10-16.** Như route học viên về response, TTL 300 giây và `no-store`, nhưng không đòi buổi đã mở/đã kết thúc (staff xem trước được). Quyền cũng nằm trong câu SQL lấy khoá R2; người ngoài ⇒ `403 FORBIDDEN` | Không ghi DB | — | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `400 VALIDATION_FAILED` |
| `GET /v1/cohort-sessions/:id/recording/downloads` | `academic_admin` / `super_admin` / `trainer` + **admin mọi lớp, hoặc giảng viên được gán lớp của buổi (`trainer_assignments`)** — luật D4; chỉ có `session_staff` của buổi thì xem được (route trên) nhưng KHÔNG tải được | **Thêm 2026-11-02** (`.ai/PLAN-staff-ghi-hinh-khao-sat.md` A). Từng phần có file nào tải được: `{ parts: [{ part, mp4, m4a, vtt, srt, mp4_variants }] }` (năm cờ đầu boolean; `mp4_variants` là mảng `recording_type` của các bản MP4 tách khung khác bản ưu tiên cùng lượt họp, thêm 2026-12-10, rỗng khi chỉ có một bản). Phần đánh số theo MP4 như trình phát (`selectRecordingParts`); M4A và VTT lấy theo cùng `meeting_uuid` của phần (VTT = bản STT `done`, bản `STT_DISPLAY_PROVIDER` nếu có). Không ký URL, không ghi audit, `no-store`. Quyền nằm trong câu SQL lấy khoá R2 (`ZoomRecordingRepository.findDownloadRows`) | — | — | `403 NOT_ASSIGNED` (cả buổi không tồn tại), `400 VALIDATION_FAILED` |
| `GET /v1/cohort-sessions/:id/recording/download?part=<n>&kind=mp4\|m4a\|vtt\|srt[&recording_type=<loại>]` | như `.../recording/downloads` | **Thêm 2026-11-02.** `part` 1–99 (mặc định 1), `kind` bắt buộc. `recording_type` (thêm 2026-12-10; chữ thường, số, `_`) chỉ đi với `kind=mp4` và là một giá trị trong `mp4_variants` của phần đó (hoặc chính loại của bản ưu tiên): tải bản MP4 tách khung, tên file thêm `-<recording_type>`, audit thêm `recording_type`; không truyền thì vẫn là bản ưu tiên như cũ. Loại không có ở phần đó ⇒ `404`; đi với `kind` khác `mp4` hoặc sai dạng ⇒ `400`. `mp4`/`m4a`/`vtt`: ghi audit rồi `302` sang URL R2 ký 300 giây với `response-content-type` (`video/mp4`, `audio/mp4`, `text/vtt; charset=utf-8`) và `Content-Disposition: attachment; filename="<mã lớp>-buoi-<số bài>[-phan-<n>].<kind>"` (chỉ ghi phần khi buổi có hơn một phần; ký tự ngoài `[A-Za-z0-9._-]` của mã lớp thành `-`). `srt`: API đọc VTT từ R2, đổi sang SubRip (bỏ `WEBVTT`/`NOTE`/`STYLE`, mốc `HH:MM:SS,mmm`, đánh số lại) rồi trả thân `application/x-subrip; charset=utf-8` + `attachment`. Không watermark. `no-store` | Mỗi lần tải một dòng audit `web.cohort_session.download_recording` (`resource_type cohort_session`, `after_state { part, kind[, recording_type] }`), ghi TRƯỚC khi trả link/file | — | `403 NOT_ASSIGNED`, `404 RECORDING_FILE_NOT_FOUND` (phần/loại chưa có file; không ghi audit), `400 VALIDATION_FAILED`, `503 UPSTREAM_UNAVAILABLE` (SRT, R2 lỗi) |
| `GET /v1/cohort-sessions/:id/recording/rieng` | `academic_admin` / `super_admin` / `trainer` + admin mọi lớp, hoặc giảng viên được gán lớp của buổi (`trainer_assignments`); không có vai học viên | **Thêm 2026-12-09** (`.ai/DC-zoom-keo-het-file-ghi-hinh.md`). Danh sách file riêng của buổi: `{ files: [{ id, loai, ten_hien_thi, la_nhan_su, bat_dau, ket_thuc, dinh_dang, dung_luong }] }` (chỉ file đã chép xong; `la_nhan_su` = đã khớp đúng một nhân sự của buổi, không lộ `user_id`), `loai` ∈ `tieng_rieng` / `timeline` / `chat` / `summary` / `summary_buoc_tiep`. `no-store`. Giao diện: khối "File khác của buổi" trong thẻ Ghi hình của trang buổi phía nhân sự; `403` thì ẩn cả khối. Quyền nằm trong câu SQL (`ZoomRecordingRepository.findRiengRows`) | — | — | `403 NOT_ASSIGNED`, `400 VALIDATION_FAILED` |
| `GET /v1/cohort-sessions/:id/recording/rieng/:fileId/download` | như `.../recording/rieng` | **Thêm 2026-12-09.** `fileId` là `id` dòng trong danh sách. Ghi audit rồi `302` sang URL R2 ký 300 giây, `Content-Disposition: attachment; filename="<mã lớp>-buoi-<số bài>-<loai>-<id>.<đuôi>"` (không có tên hiển thị). `no-store` | Mỗi lần tải một dòng audit `web.cohort_session.download_recording_rieng` (`resource_type cohort_session`, `after_state { file_id, loai }`), ghi TRƯỚC khi trả link | — | `403 NOT_ASSIGNED`, `404 RECORDING_FILE_NOT_FOUND` (file chưa chép xong; không ghi audit), `400 VALIDATION_FAILED`, `503 UPSTREAM_UNAVAILABLE` |
| `GET /v1/cohort-sessions/:id/video-chapters` | `academic_admin` / `super_admin` / `trainer` / `mentor` + **admin, hoặc `session_staff` của ĐÚNG buổi, hoặc `trainer_assignments` của lớp** | **Thêm T12, 2026-11-02** (`.ai/DC-zoom-buoc-1.md` T12, phần staff nhập tay). Mọi chương của buổi, cả chương đang ẩn: `[{ id, start_sec, title, source, visible }]`, xếp theo `start_sec`. `visible` = `approved_at IS NOT NULL`. Quyền nằm trong câu SQL đọc chương; người ngoài hoặc buổi không tồn tại ⇒ `403 FORBIDDEN`. `Cache-Control: no-store` | Không ghi DB | — | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `400 VALIDATION_FAILED` |
| `POST /v1/cohort-sessions/:id/video-chapters` | `academic_admin` / `super_admin` / `trainer` / `mentor` (scoped) | **Thêm T12, 2026-11-02.** Body `{ start_sec, title }` (strict): `start_sec` số nguyên `0..86399`, `title` 1..200 ký tự sau khi bỏ khoảng trắng hai đầu. Ghi: AA/SA mọi lớp; trainer/mentor chỉ lớp mình được gán (`trainer_assignments`, cùng luật D4 của `POST .../recording`) — chỉ có `session_staff` thì xem được, không ghi được. Chương staff tạo hiện ngay cho học viên. Trả `201` + chương vừa tạo (hình như route GET) | Một transaction: `SELECT ... FROM cohort_sessions WHERE id = :id FOR UPDATE` (mọi lệnh ghi chương của buổi chạy nối tiếp), kiểm quyền, kiểm trùng `start_sec`, `INSERT session_video_chapters (source='staff', approved_at=now(), approved_by=actor, created_by=actor)`, audit `web.cohort_session.set_video_chapter` (`resource_type cohort_session`) | — | `404 SESSION_NOT_FOUND`, `403 NOT_ASSIGNED`, `409 CHAPTER_START_TAKEN`, `400 VALIDATION_FAILED` |
| `PATCH /v1/cohort-sessions/:id/video-chapters/:chapterId` | như `POST .../video-chapters` | **Thêm T12, 2026-11-02.** Body `{ start_sec?, title?, visible? }` (strict, ít nhất một trường; cùng ràng buộc như POST). `visible: false` = bỏ duyệt (`approved_at`, `approved_by` về NULL) — học viên không thấy nữa; `visible: true` = duyệt lại bởi người sửa. **Không có route xoá chương** (`hnca_api_user` không có DELETE trên bảng). Chương phải thuộc ĐÚNG buổi `:id` | Cùng transaction và khoá như POST; `UPDATE session_video_chapters ... WHERE id = :chapterId`; audit `web.cohort_session.set_video_chapter` có `before_state`/`after_state` | — | `404 SESSION_NOT_FOUND`, `404 NOT_FOUND` (chương không thuộc buổi), `403 NOT_ASSIGNED`, `409 CHAPTER_START_TAKEN`, `400 VALIDATION_FAILED` |
| `GET /v1/me/cohort-sessions/:id/transcript?part=<n>` | `student` | **Thêm T9a, 2026-10-17** (`.ai/DC-zoom-buoc-1.md` T9a). Trả file VTT của phần `part` (1–99, mặc định 1) của buổi. Gate trong MỘT câu SQL, không nhận `cohort_id` từ client: ghi danh `active\|completed` ở lớp của buổi, hoặc lịch học bù `da_xep` trỏ buổi này (buổi chưa huỷ, ghi danh gốc `active\|completed`); buổi đã phát hành (`release_policy <> 'locked'`, `released_at <= now()`) VÀ đã kết thúc (`session_date + duration_minutes <= now()`). Không đủ điều kiện, kể cả buổi không tồn tại ⇒ `403 NOT_ENROLLED` (không phân biệt hai ca). Phần = một lượt họp (`meeting_uuid`) có M4A `copied`, xếp theo id M4A đầu tiên của lượt. Bản chữ chọn theo `STT_DISPLAY_PROVIDER` (`openai` mặc định), thiếu thì dùng bản còn lại. Chưa có việc `done` cho phần đó, hoặc file đã mất khỏi R2 ⇒ `404 TRANSCRIPT_NOT_READY`. Response `text/vtt; charset=utf-8` + `Cache-Control: no-store` + `X-Content-Type-Options: nosniff` (không phải JSON) | Không ghi DB. Đọc `cohort_sessions`, `cohorts`, `lessons`, `enrollments`, `hoc_bu`, `zoom_recording_files`, `zoom_transcript_jobs`. Log chỉ có `op=transcript audience=<student\|staff> outcome=<served\|forbidden\|not_ready\|storage_missing\|storage_error>` | — | `400 VALIDATION_FAILED`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `403 NOT_ENROLLED`, `404 TRANSCRIPT_NOT_READY`, `503 UPSTREAM_UNAVAILABLE` |
| `GET /v1/cohort-sessions/:id/transcript?part=<n>` | `trainer` / `mentor` / `academic_admin` / `super_admin` | **Thêm T9a, 2026-10-17.** Như route học viên về phần, bản chữ và định dạng response; khác ở gate: admin, hoặc người có dòng `session_staff` của ĐÚNG buổi, hoặc giảng viên có `trainer_assignments` ở lớp của buổi. Không đòi buổi đã phát hành hay đã kết thúc (xem lại ngay sau buổi). Ngoài ra, kể cả buổi không tồn tại ⇒ `403 NOT_ASSIGNED` | Không ghi DB. Log như route học viên | — | `400 VALIDATION_FAILED`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `403 NOT_ASSIGNED`, `404 TRANSCRIPT_NOT_READY`, `503 UPSTREAM_UNAVAILABLE` |
| `POST /v1/stt/jobs/claim` (không body: dịch vụ không gửi body cũng không đặt `Content-Type`; API không đọc body nên một body thừa không đổi kết quả) | Dịch vụ `apps/stt`: `@Public()` + `Authorization: Bearer <STT_SERVICE_TOKEN>` | **Thêm T9a, 2026-10-17.** Token so bằng `timingSafeStringEqual`; sai ⇒ `401 INVALID_SERVICE_KEY`; `STT_SERVICE_TOKEN` chưa đặt ⇒ `503 SERVICE_UNAVAILABLE` (app vẫn khởi động). Trước khi giành: tạo dòng việc cho mọi lượt họp có M4A `copied` mà chưa có việc; việc `running` hết lease mà lần bỏ dở đã chạm trần ⇒ `failed` (`lease_expired`). Giành MỘT việc bằng một câu SQL `FOR UPDATE OF j SKIP LOCKED` + `UPDATE` kiểm lại điều kiện: `queued`, hoặc `failed` còn lượt (`attempts < 3`) và đã qua 6 giờ kể từ lúc hỏng, hoặc `running` đã hết lease (lease 30 phút) mà lần bỏ dở chưa chạm trần; file phụ đề của Zoom nếu có dòng không được còn `pending\|copying` (trừ khi M4A đã chép quá 24 giờ): `TRANSCRIPT` và `CC` xét riêng, mỗi loại theo đúng luật chờ này. `zoom_vtt_r2_key` là khoá của file `TRANSCRIPT` đã `copied`, không có thì của file `CC` đã `copied` (không có tên người nói), không có cả hai thì `null`. Việc chưa thử đi trước việc thử lại. Có việc ⇒ `200 { job_id, lease_token, audio_r2_key, zoom_vtt_r2_key \| null, output_prefix }` (`lease_token` là UUID sinh mới mỗi lần giành); hết việc ⇒ `204` không body | `queued\|failed\|running(hết lease)` → `running`, đặt `lease_until`, `lease_token`, `started_at`; giành lại việc `running` hết lease tính +1 `attempts` | — | `401 INVALID_SERVICE_KEY`, `503 SERVICE_UNAVAILABLE` |
| `POST /v1/stt/jobs/:id/heartbeat` body `{ lease_token }` | Dịch vụ `apps/stt` (như `claim`) | **Thêm T9a, 2026-10-17.** Gia hạn lease thêm 30 phút cho đúng lần giành việc đó. Việc không còn `running` với mã đó ⇒ `409 LEASE_LOST`. Response `200 { lease_until }` | `UPDATE lease_until` có điều kiện `status = 'running' AND lease_token = :token` | — | `400 VALIDATION_FAILED`, `401 INVALID_SERVICE_KEY`, `409 LEASE_LOST`, `503 SERVICE_UNAVAILABLE` |
| `POST /v1/stt/jobs/:id/complete` body `{ lease_token, vtt: { openai?, gemini? }, stats }` | Dịch vụ `apps/stt` (như `claim`) | **Thêm T9a, 2026-10-17.** Mỗi khoá VTT phải đúng `<output_prefix>transcript.<openai\|gemini>.vtt` (`output_prefix` = thư mục của M4A) và có ít nhất một khoá, sai ⇒ `400 VALIDATION_FAILED`; mỗi khoá phải có thật trên R2 (kích thước > 0), không thì `409 STT_OUTPUT_NOT_ON_STORAGE`; R2 không trả lời ⇒ `503 UPSTREAM_UNAVAILABLE`. `stats` là object số, tên khoá `[a-z0-9_]{1,40}`, ≤ 50 khoá. Gọi lại với cùng mã và cùng khoá sau khi đã `done` ⇒ `200` (dịch vụ thử lại được khi mất kết nối), khác khoá ⇒ `409 LEASE_LOST`. Hai `409` của route này khác nghĩa và dịch vụ phân theo `error.code` trong body: `LEASE_LOST` ⇒ bỏ việc (đã đổi tay); `STT_OUTPUT_NOT_ON_STORAGE` hoặc `409` không nhận ra ⇒ lỗi thật, dịch vụ báo `fail`. Response `200 { status: "done" }` | `running → done` bằng một câu UPDATE kiểm `lease_token`: ghi `vtt_r2_key_openai/gemini`, `stats`, `finished_at`, `lease_until = NULL`; **giữ `lease_token`** (lần gọi lại `complete` cùng mã sau khi đã `done` phải nhận ra chính nó để trả `200`; mã khác ⇒ `409 LEASE_LOST`) | — | `400 VALIDATION_FAILED`, `401 INVALID_SERVICE_KEY`, `409 LEASE_LOST`, `409 STT_OUTPUT_NOT_ON_STORAGE`, `503 SERVICE_UNAVAILABLE`, `503 UPSTREAM_UNAVAILABLE` |
| `POST /v1/stt/jobs/:id/fail` body `{ lease_token, error_code }` | Dịch vụ `apps/stt` (như `claim`) | **Thêm T9a, 2026-10-17.** `error_code` khớp `^[A-Za-z0-9_.:-]{1,64}$` (mã ngắn do dịch vụ đặt, không phải văn bản tự do). Response `200 { status: "failed", attempts }` | `running → failed`, `attempts + 1`, `last_error_code`, `finished_at`, `lease_until = NULL`; có điều kiện `status = 'running' AND lease_token`; `lease_token` được giữ (không còn `running` nên mọi lời gọi sau với mã đó vẫn ra `409 LEASE_LOST`; lần giành lại sinh mã mới) | — | `400 VALIDATION_FAILED`, `401 INVALID_SERVICE_KEY`, `409 LEASE_LOST`, `503 SERVICE_UNAVAILABLE` |
| `POST /v1/me/cohort-sessions/:id/check-in` | `student` | **Thêm F-T3, 2026-09-11** (`.ai/DR-web-hoc-vien-v1.md` §7 D17, `.ai/PLAN-web-hoc-vien-F-offline.md` Task 3). Body `{ token }` (chuỗi 1-128 ký tự sau trim — Zod chỉ kiểm kiểu/độ dài, KHÔNG kiểm khớp cửa sổ/HMAC, dồn hết về Service). Gate ĐÚNG thứ tự: enrollment `active` trên đúng cohort của session, suy từ `:id` — không nhận `cohort_id` từ client (§8b.2 nguyên tắc 3); học viên có lịch học bù `da_xep` trỏ buổi này (buổi chưa huỷ, ghi danh gốc `active\|completed`) thì điểm danh ghi vào ghi danh GỐC và lịch học bù được ưu tiên hơn ghi danh ở lớp chứa buổi; 0 dòng ⇒ `404 NOT_FOUND` (không phân biệt "session không tồn tại" với "lớp khác/chưa active", §8b.2 nguyên tắc 2) → buổi có địa điểm (`location_name IS NOT NULL`) ⇒ `409 SESSION_NO_LOCATION` → đã mở check-in ⇒ `409 CHECKIN_NOT_OPENED` → trong khung `[giờ bắt đầu − 30 phút, giờ kết thúc]` ("kết thúc" = `session_date + duration_minutes`, cùng công thức R-40/D4) ⇒ `409 CHECKIN_WINDOW_CLOSED` → `token` khớp mã cửa sổ hiện tại HOẶC ngay trước (bù lệch đồng hồ/độ trễ quét), so bằng `timingSafeStringEqual` (`crypto.timingSafeEqual`, KHÔNG `===` chuỗi trần) ⇒ sai cả hai ⇒ `400 INVALID_CHECKIN_CODE`. Trễ hơn giờ bắt đầu 15 phút ⇒ `late`, không thì `present`. Check-in hai lần: giữ NGUYÊN giờ/trạng thái lần đầu (KHÔNG ghi đè). Route này KHÔNG ghi audit (hành động tự thân của học viên, cùng luật `POST /v1/assignments/:id/submissions`) | `INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, source, updated_by, updated_at) VALUES (:enrollment_id, :session_id, :status, 'self_checkin', :actor, now()) ON CONFLICT (enrollment_id, cohort_session_id) DO NOTHING RETURNING status, updated_at` — 0 dòng RETURNING (đã có từ lần check-in trước) ⇒ `SELECT` LẠI SAU (statement riêng, không phải trong cùng CTE) để trả đúng giờ/trạng thái lần đầu | — (không phát event — tự check-in không phải sự kiện lớp học cần fan-out) | `404 NOT_FOUND`, `409 SESSION_NO_LOCATION`, `409 CHECKIN_NOT_OPENED`, `409 CHECKIN_WINDOW_CLOSED`, `400 INVALID_CHECKIN_CODE` |

### 8e. Đánh dấu hoàn thành thủ công (T5)

Màn học viên không có control ghi cho policy `manual`. Trên trang học viên của staff, chỉ mỗi
lesson `manual` đã release nhưng chưa `completed` hiện nút **“Đánh dấu đã học”**; nút bị disable
trong lúc gửi và lỗi hiển thị tại chỗ. `GET /v1/staff/cohorts/:id/progress` trả mỗi học viên đang
active thêm `enrollment_id` và `manual_lessons[]` để UI không suy đoán policy từ tên bài.

| Contract | Zod response contract | UI contract |
|---|---|---|
| `POST /v1/cohorts/:cohortId/lessons/:lessonId/progress/:enrollmentId/complete` | `status: "completed"; completed_at: ISO datetime` | Gửi `POST` không body; sau thành công tải lại progress; student không thấy nút |

### 8a. Ghi chú chuẩn tắc cho 7 lệnh bootstrap (v4.11)

1. **Không lệnh nào tạo thẳng trạng thái "đã mở".** `curriculum_versions` luôn sinh ra `draft`,
   `cohorts` luôn sinh ra `draft`. Mọi chuyển trạng thái vẫn đi qua route đã freeze từ trước
   (`:id/publish`, `:id/open-enrollment`) — nếu cho tạo thẳng `published`/`enrollment_open` thì
   INV-001 và INV-002 bị vòng qua mà không ai thấy.
2. **`POST /v1/enrollments` là đường tạo `nguoi_dung` DUY NHẤT cho tới khi Phase 4 Commercial có
   route thật.** DDL `lop_hoc.enrollments` vốn đã ghi *"hnca-api: tạo thủ công"* — luồng này nằm
   trong thiết kế gốc, không phải phát sinh mới. Khi `POST /v1/orders` + webhook provider đi vào
   hoạt động, hai đường cùng tồn tại: worker tạo enrollment sau khi payment allocated, admin tạo
   tay cho ca ngoại lệ.
3. **RBAC không có phân cấp.** `RbacGuard` khớp chính xác (`requiredRoles.some(r => actorRoles.includes(r))`).
   `super_admin` **KHÔNG** tự động qua được route `@Roles("academic_admin")`. Tài khoản vận hành
   phải được cấp tường minh từng role cần dùng.
4. **Chưa đặc tả route sửa/xoá** cho 7 thực thể này. Lớp đầu tiên chưa cần; thêm khi có nhu cầu
   thật, không đặc tả trước.

---

---

### 8c. Request Bounds & Response Shape của 7 lệnh khởi sinh — Freeze v4.12

> **Đóng khoảng trống phát hiện 2026-09-06** (review độc lập vòng 11–13, Panda chốt đóng dứt
> điểm). Trước v4.12, §8 đặc tả precondition · transaction · event · mã lỗi, nhưng **không nói
> gì về hai thứ client chạm vào mỗi request**: giới hạn hợp lệ của từng field, và hình dạng
> response. Hệ quả đo được: mọi cận Zod và mọi field response của 7 lệnh đều do agent tự chọn —
> không sai, nhưng **không ai kiểm được là đúng hay sai**, và lần chạy sau cho ra lựa chọn khác.
>
> Bảng dưới đây **chép từ code đang chạy** (`apps/api/src/modules/**/dto/*.ts` và `*.types.ts`),
> không phải thiết kế mới. Từ nay đổi bất kỳ ô nào là **đổi contract**: sửa mục này trước, rồi
> mới sửa code — cùng luật đã áp cho `:id/clone` và lệnh 5/6 ở v4.12.

#### 8c.1. Quy ước chung (áp cho CẢ 7 lệnh)

* **`.strict()` ở mọi body**: field lạ ⇒ `400 VALIDATION_FAILED`, không im lặng bỏ qua. Đây là
  thứ chặn "tự thêm field" từ phía client, đối xứng với luật cấm agent tự nới contract.
* **Mọi `id` truyền trong body là CHUỖI thập phân dương** (`/^[1-9][0-9]*$/`), không phải number:
  khoá là `BIGINT`, qua JSON number sẽ mất chính xác từ 2^53.
* **Chuỗi mang ý nghĩa văn bản thì `.trim()` trước khi kiểm độ dài.** Câu này trước 2026-09-07
  ghi *"mọi chuỗi, trừ 5 field meeting của lệnh 6"* — **SAI**, và cổng canh §8c bắt được ngay khi
  vừa dựng: đo thật có **13 field** không `.trim()`, không phải 5. Phát biểu đúng theo hai nhóm:
  Hai nhóm KHÔNG `.trim()`, rời nhau, cộng lại đúng **13 lượt field** đã đo:
  - **4 field meeting của lệnh 6** — `meetingProvider`, `meetingId`, `meetingUrl`,
    `meetingPasscode`: cố ý giữ nguyên văn, vì passcode có thể chứa khoảng trắng ở biên một cách
    hợp lệ.
  - **9 lượt field định danh bằng REGEX hoặc DATETIME** — `courseId` (ở CẢ lệnh 2 và lệnh 5, nên
    tính 2 lượt), `curriculumVersionId`, `cohortId`, `lessonId`, `startDate`, `endDate`,
    `sessionDate`, `assignmentDeadline`: không `.trim()` vì **không cần** — chuỗi có khoảng trắng
    thừa đã trượt regex/`datetime` rồi. Thêm `.trim()` ở đây còn có hại: nó sẽ ÂM THẦM CHẤP NHẬN
    `" 12 "` như `"12"`, tức **nới** contract chứ không siết.

  (`sessionDate` thuộc nhóm sau, KHÔNG thuộc nhóm meeting — bản đầu 07/09 xếp nó vào cả hai, review
  độc lập vòng 2 bắt.)
* **Giới hạn độ dài freeze ở tầng API, KHÔNG ở DDL**: cột là `TEXT`/`VARCHAR` rộng hơn nhiều.
  Chặn payload rác ở cửa rẻ hơn để nó xuống tới DB. Con số chọn theo nguyên tắc "dư gấp nhiều
  lần dữ liệu thật", không phải theo giới hạn kỹ thuật.
* **`404 NOT_FOUND`** là mã chung cho "thực thể cha trong URL không tồn tại" ở lệnh 3 và 4
  (version / lesson). Đã bổ sung vào §8 v4.12 — trước đó code phát mã này mà §8 không liệt kê.

#### 8c.2. Giới hạn request theo từng lệnh

> **Cột "Máy kiểm" là hợp đồng do MÁY đọc** — `apps/api/src/common/contracts/spec-web-8c.spec.ts`
> parse đúng cột đó và đối chiếu với schema Zod đang chạy. Nó dùng một **văn phạm đóng**: mọi
> token trong ô phải nằm trong danh sách dưới, **token lạ làm test ĐỎ** chứ không bị bỏ qua.
> Văn xuôi giải thích thuộc cột "Ghi chú" — máy không đọc cột đó, nên viết gì cũng được.
>
> Token hợp lệ: `chuỗi a..b` · `số nguyên a..b` · `số nguyên` · `boolean` · `mảng a..b` · `> N` `>= N` `< N`
> `<= N` · `nullable` · `tuỳ chọn` · `mặc định \`X\`` · `enum \`a\` \| \`b\`` · `regex` ·
> `email` · `url` · `datetime` · `trim` · `refine` · `bội số \`X\``.
>
> `refine` = ràng buộc bằng HÀM (`.refine()`), thứ không tả được bằng cận. Nó phải được khai
> tường minh vì nếu không, một `.refine()` trong code sẽ vô hình với cổng — review độc lập vòng 2
> bắt đúng chỗ đó: `startDate`/`endDate` có kiểm "ngày lịch có thật" mà bảng không hề nhắc.
>
> Tách cột từ 2026-09-07 (review độc lập vòng 1 chỉ ra bản trước có **đường xanh giả**: parser chỉ
> cần nhận ra MỘT mảnh quen là cho qua, nên văn xuôi nối thêm vào ô có thể mang ràng buộc mới mà
> không ai kiểm). Ràng buộc **không đổi một chữ nào** so với v4.12 — chỉ tách chỗ máy đọc khỏi chỗ
> người đọc.

| Lệnh | Field | Máy kiểm | Ghi chú |
|---|---|---|---|
| **1** `POST /v1/courses` | `slug` | chuỗi 1..120, trim, regex | kebab-case |
|  | `title` | chuỗi 1..200, trim |  |
|  | `description` | chuỗi 1..5000, trim, nullable, tuỳ chọn |  |
|  | `programId` | regex, refine, nullable, tuỳ chọn | chuỗi id chương trình dương và ≤ 9223372036854775807 (trần `bigint` của Postgres; vượt ⇒ `400 VALIDATION_FAILED`) |
|  | `sortOrder` | số nguyên, tuỳ chọn | mặc định `0` |
| **2** `POST /v1/curriculum-versions` | `courseId` | regex, refine | chuỗi id thập phân dương (§8c.1) và ≤ 9223372036854775807 (trần `bigint` của Postgres; vượt ⇒ `400 VALIDATION_FAILED`) |
|  | `versionCode` | chuỗi 1..50, trim |  |
|  | `title` | chuỗi 1..200, trim |  |
| **3** `.../:id/lessons` | `orderIndex` | số nguyên 1..1000 |  |
|  | `title` | chuỗi 1..200, trim |  |
|  | `description` | chuỗi 1..5000, trim, nullable, tuỳ chọn |  |
|  | `videoProvider` | enum `youtube` \| `cloudflare_stream`, mặc định `youtube` |  |
|  | `videoId` | chuỗi 1..200, trim, nullable, tuỳ chọn |  |
|  | `completionPolicy` | enum `video_only` \| `video_and_submission` \| `submission_passed` \| `manual`, mặc định `video_and_submission` | Khớp ĐÚNG CHECK constraint migration 002 |
| **4** `POST /v1/lessons/:id/assignment` | `title` | chuỗi 1..200, trim |  |
|  | `promptMarkdown` | chuỗi 1..50000, trim |  |
|  | `maxScore` | > 0, <= 99.99, bội số `0.01`, mặc định `10` | Vừa `NUMERIC(4,2)` |
|  | `passingScore` | >= 0, <= 99.99, bội số `0.01`, mặc định `5` | Cận dưới KHÁC `maxScore` (`>= 0` vs `> 0`) — DDL đặt hai CHECK khác nhau, không gộp. Quan hệ `passingScore <= maxScore` do Service kiểm ⇒ `400 INVALID_SCORE_RANGE` (mã riêng, không phải `VALIDATION_FAILED`) |
|  | `maxAttempts` | số nguyên 1..100, mặc định `10` |  |
| **5** `POST /v1/cohorts` | `courseId` | regex, refine | chuỗi id thập phân dương và ≤ 9223372036854775807 (trần `bigint` của Postgres; vượt ⇒ `400 VALIDATION_FAILED`) |
|  | `curriculumVersionId` | regex, refine | chuỗi id thập phân dương và ≤ 9223372036854775807 (trần `bigint` của Postgres; vượt ⇒ `400 VALIDATION_FAILED`) |
|  | `code` | chuỗi 1..50, trim |  |
|  | `title` | chuỗi 1..200, trim |  |
|  | `capacity` | số nguyên 1..10000, mặc định `30` |  |
|  | `startDate` | regex, refine | `YYYY-MM-DD` **và phải là ngày lịch CÓ THẬT** — kiểm khứ hồi (parse rồi render ngược phải ra đúng chuỗi gốc), vì `2026-02-31` parse trượt sang `2026-03-03` mà không `NaN` |
|  | `endDate` | regex, refine, nullable, tuỳ chọn | Như `startDate`; `endDate >= startDate` do Service kiểm ⇒ `400 INVALID_DATE_RANGE` |
|  | `timezone` | chuỗi 1..64, trim, mặc định `Asia/Ho_Chi_Minh` |  |
|  | `choPhepHoiBeThong` | boolean, tuỳ chọn | boolean. Vắng ⇒ DEFAULT của cột `cho_phep_hoi_be_thong` (`TRUE`, migration 051) |
| **6** `.../:id/sessions` | body | mảng 1..100 | **Mảng trần**, KHÔNG bọc `{ sessions }`. Mảng rỗng ⇒ `400`: trả 201 cho request không tạo gì là nói dối; 100 dư cho khoá dài nhất |
|  | `lessonId` | regex, refine | chuỗi id thập phân dương và ≤ 9223372036854775807 (trần `bigint` của Postgres; vượt ⇒ `400 VALIDATION_FAILED`) |
|  | `sessionDate` | datetime | ISO-8601 **có offset** |
|  | `assignmentDeadline` | datetime, nullable, tuỳ chọn | ISO-8601 **có offset** |
|  | `durationMinutes` | số nguyên, mặc định `120` | Biên `[15,600]` do Service kiểm ⇒ `400 INVALID_DURATION` (mã riêng, không phải `VALIDATION_FAILED`) — **cố ý không** ở tầng Zod |
|  | `meetingProvider` | chuỗi 1..50, nullable, tuỳ chọn | **KHÔNG ép enum**, DDL cũng không có CHECK. Không `trim` — xem §8c.1 |
|  | `meetingId` | chuỗi 1..200, nullable, tuỳ chọn |  |
|  | `meetingPasscode` | chuỗi 1..200, nullable, tuỳ chọn | Không `trim`: passcode có thể cố ý chứa khoảng trắng ở biên |
|  | `meetingUrl` | url, <= 2000, nullable, tuỳ chọn |  |
| **7** `POST /v1/enrollments` | `cohortId` | regex, refine | chuỗi id thập phân dương và ≤ 9223372036854775807 (trần `bigint` của Postgres; vượt ⇒ `400 VALIDATION_FAILED`) |
|  | `email` | email, trim, <= 255 |  |
|  | `hoTen` | chuỗi 1..200, trim |  |
|  | `sdt` | chuỗi 1..20, trim, nullable, tuỳ chọn |  |
|  | `dongYNhanTin` | boolean | **BẮT BUỘC hiện diện** — staff phải nêu rõ học viên có đồng ý nhận tin hay không, không được tự suy diễn khi thiếu khoá |
| **8** `PATCH /v1/me` (§8d, v4.13) | `sdt` | chuỗi 1..20, trim, nullable | **BẮT BUỘC hiện diện** (KHÔNG `tuỳ chọn`) — khác lệnh 7 đúng chỗ này, và khác có chủ đích: ở lệnh 7 vắng `sdt` nghĩa là *admin không biết số*, còn ở đây vắng khoá nghĩa là *không nói gì cả*, mà một lệnh sửa không nói gì thì không có việc để làm (§8d mục 3) |
|  | `danh_xung` | enum `anh` \| `chi`, nullable, tuỳ chọn | Cách học viên tự chọn để được gọi. Vắng khoá = không đổi cột; `null` = "chưa chọn". Không phải giới tính, không suy ra từ tên (§8d mục 9) |
| **9** `POST /v1/cohorts/:id/hoc-bu` | `enrollment_id` | regex | chuỗi id thập phân dương, tối đa 19 chữ số (§8c.1) |
|  | `buoi_goc_id` | regex | như `enrollment_id` |
|  | `buoi_bu_id` | regex | như `enrollment_id` |

#### 8c.3. Response (201) theo từng lệnh

Mọi field id trả về là **chuỗi** (lý do như §8c.1); mọi timestamp là **ISO-8601 UTC kết thúc
bằng `Z`** (`READ-TZ-01`); mọi field tiền/điểm là **chuỗi** (`READ-MONEY-01`).

| Lệnh | Field response |
|---|---|
| **1** | `id`, `slug`, `title`, `description`, `thumbnailKey`, `isPublished`, `createdAt`, `updatedAt` |
| **2** | `id`, `courseId`, `versionCode`, `title`, `status`, `createdAt`, `updatedAt` |
| **3** | `id`, `curriculumVersionId`, `orderIndex`, `title`, `description`, `videoProvider`, `videoId`, `completionPolicy`, `createdAt` |
| **4** | `id`, `lessonId`, `title`, `promptMarkdown`, `maxScore`, `passingScore`, `maxAttempts`, `createdAt` |
| **5** | `id`, `courseId`, `curriculumVersionId`, `code`, `title`, `capacity`, `startDate`, `endDate`, `timezone`, `status`, `choPhepHoiBeThong`, `createdAt`, `updatedAt` |
| **6** | mảng: `id`, `cohortId`, `lessonId`, `sessionDate`, `durationMinutes`, `meetingProvider`, `meetingUrl`, `assignmentDeadline`, `calendarEventUid`, `calendarSequence`, `releasePolicy`, `status`, `createdAt` |
| **7** | `id`, `userId`, `cohortId`, `status`, `enrolledAt`, `activatedAt`, `userCreated` |
| **9** | `id`, `enrollment_id`, `buoi_goc_id`, `buoi_bu_id`, `trang_thai` (tên field snake_case như body của lệnh này) |

**Ba điều CỐ Ý không có trong response, đừng "sửa" thành có:**

1. **Lệnh 6 không trả `meetingPasscode` và `meetingId`.** Mật khẩu phòng không dội lại cho chính
   người vừa gửi nó; không màn hình nào cần hai field đó ngay sau khi tạo.
2. **Lệnh 3/4/6 không trả `updatedAt`.** Lý do KHÁC NHAU theo từng lệnh, đừng gộp:
   * **Lệnh 3 và 4**: model `Lesson` và `Assignment` **không có cột `updatedAt`** trong schema —
     không có gì để trả, không phải lựa chọn thiết kế. (Bản đầu của mục này viết "vừa tạo thì
     `updatedAt == createdAt`" — SAI, vì cột không tồn tại; sửa 06/09 sau review vòng 17.)
   * **Lệnh 6**: `cohort_sessions` CÓ cột `updated_at`, nhưng vừa tạo thì nó bằng `created_at`
     nên trả cả hai là nói cùng một điều hai lần. Đây mới là lựa chọn thiết kế.
3. **Lệnh 7 KHÔNG trả `email`/`hoTen`/`sdt` của học viên.** Admin vừa gõ chúng nên không cần
   nhận lại, và §8b.3 cấm rải PII ra mọi response. `userCreated` là thứ admin THẬT SỰ cần biết:
   phân biệt "vừa khai sinh hồ sơ mới" với "gắn vào hồ sơ đã có".

**CƠ CHẾ CANH — có thật từ 2026-09-07, và đây là phạm vi CHÍNH XÁC của nó.**

Bảng §8c.2 nay được một test đọc THẲNG TỪ FILE NÀY rồi đối chiếu với schema Zod đang chạy:
`apps/api/src/common/contracts/spec-web-8c.spec.ts`. Nó KHÔNG chép lại bảng vào code — chép lại
là đẻ bản sao thứ ba để lệch tiếp. Sửa một cận Zod mà quên sửa bảng (hoặc ngược lại) ⇒ **đỏ**.

Test canh ĐÚNG các chiều sau, và chỉ các chiều đó:
1. **Tập tên field** khớp tuyệt đối hai chiều — thừa hay thiếu một field đều đỏ.
2. **Cận `1..N` · `<= N` · `số nguyên a..b`** khớp `min`/`max` thật của schema.
3. **`nullable`** ⇔ schema nhận `null`; **`tuỳ chọn`** ⇔ schema nhận vắng mặt. Đây là chiều đã
   đẻ ra §8d mục 3 (`.nullable()` vs `.nullish()`), nên nó đáng được canh nhất.
4. **`mặc định X`** ⇔ schema có `.default()` đúng giá trị đó.
5. **`.strict()`** ở mọi body — §8c.1 nói "mọi body", nên đây là chỗ kiểm câu đó.

**Ô nào test KHÔNG hiểu thì nó ĐỎ, không bỏ qua.** Đây là điều quan trọng nhất: một parser âm
thầm skip ô lạ sẽ tạo lại đúng thứ bảng này sinh ra để chống — một cổng báo sạch về thứ nó không
đọc (cùng bệnh với `ignores` của ESLint, đóng cùng ngày).

**CÒN HỞ, khai thẳng:** phần **§8c.3 (hình dạng response) CHƯA được canh tự động** — response
dựng bằng TypeScript interface, mà interface bị xoá lúc chạy nên không có gì để soi ở runtime.
Muốn đóng nốt thì phải có hàm map thuần cho từng lệnh (kiểu `toMeProfileDto` của §8d) rồi soi
`Object.keys()` của kết quả. Cho tới lúc đó §8c.3 vẫn chỉ mạnh bằng sự cẩn thận của người sửa —
đừng đọc "§8c đã có cơ chế canh" thành "cả §8c đã được canh".

---

### 8d. `PATCH /v1/me` — chính chủ sở hữu `sdt` (freeze v4.13, 07/09/2026)

1. **Vì sao là route của chính chủ, không phải route của admin.** §2 (Account Claim Model) đóng
   băng nguyên tắc *admin KHÔNG BAO GIỜ cấp danh tính*. Lệnh 7 cố ý **không ghi đè** `ho_ten`/`sdt`
   của người đã tồn tại (§8a mục 4). Nếu mở cho admin "điền khi cột đang NULL" thì vì `sdt` **luôn**
   NULL với user thật, ngoại lệ đó nuốt trọn nguyên tắc — mọi số điện thoại trong hệ thống sẽ do
   admin cấp. Đường duy nhất giữ được §2 là để người sở hữu email tự nhập số của mình.

2. **Response = ĐÚNG hình dạng R-01**, không phải một shape thứ hai.
   ```jsonc
   { "success": true,
     "data": { "id": 105, "email": "...", "ho_ten": "...", "avatar_url": null,
               "sdt": "0901234567", "danh_xung": null, "gioi_thieu_ngan": null, "roles": ["student"],
               "telegram_linked": true, "telegram_username": "hungnv",
               "duoc_hoi_be_thong": true, "co_quyen_thu_vien": true } }
   ```
   Trả **giá trị đọc lại từ DB sau khi ghi**, không dội lại giá trị client gửi lên — đó là cách
   duy nhất để client thấy đúng thứ đã lưu (cùng lý do `ProvisionedStudent.sdt` trả giá trị DB,
   v4.12). Client gọi PATCH xong **không cần** gọi thêm R-01.

3. **`null` là xoá số, không phải "bỏ qua".** Khoá `sdt` bắt buộc hiện diện trong body, nên
   *"gửi `null`"* và *"không gửi gì"* không thể lẫn nhau — không có ca im lặng. Body rỗng `{}` là
   `400 VALIDATION_FAILED`.

4. **Không phát domain event, không ghi `audit_logs`.** Không event: chưa consumer nào phản ứng
   với việc đổi số, và `enrollment.created` lấy `sdt` tại thời điểm ghi danh chứ không theo dõi
   thay đổi sau đó (một `enrollment.created` đã phát ra KHÔNG được sửa lại — outbox là bất biến).
   Không audit: `08. SPEC-security.md` §7.3 là ma trận **thao tác quản trị** — người sửa và người
   bị sửa ở đây là cùng một người, không có chênh lệch quyền lực để soi. Mở tập đóng
   `AUDIT_ACTIONS` cho một self-service là làm loãng đúng thứ §7.3 dựng ra để canh.

5. **Định dạng số điện thoại CỐ Ý chưa freeze** — cận đúng bằng cận của `sdt` ở lệnh 7 (§8c:
   `1..20`, sau `trim`), không hơn. Siết charset ở đây mà không siết ở lệnh 7 tạo **hai luật cho
   cùng một cột**: admin vẫn ghi được chuỗi mà chính chủ bị từ chối, và dữ liệu vẫn không đáng tin
   hơn. Muốn số điện thoại đúng dạng thì phải đổi **cả hai chỗ** trong một lần — đó là thay đổi
   contract riêng, không lẫn vào v4.13.

6. **Đồng thời (concurrency):** ghi và đọc lại nằm trong **một transaction**. Lập luận "chỉ một
   câu ghi thì transaction không mua được gì" là SAI và đã bị review độc lập bác 07/09/2026 —
   cùng loại sai lầm đã trả giá ở `CohortsService` (`:id/open-enrollment`). Không có transaction,
   hai PATCH cạnh tranh cho ra ca: T1 ghi `A`, T2 ghi `B` rồi commit, T1 đọc lại thấy `B` và trả
   `B` cho người vừa gửi `A` — response nói dối về việc vừa xảy ra, đúng thứ mục 2 hứa là không.
   Có transaction thì `UPDATE` giữ row lock tới commit, người ghi sau phải chờ, và mỗi response
   nói đúng lần ghi của chính nó. Đây **không** phải check-then-write: không có trạng thái cũ nào
   được kiểm trước khi ghi, nên `SELECT ... FOR UPDATE` riêng là thừa.

7. **PII:** `sdt` đã nằm trong tập redact (`08. SPEC-security.md` §6.3) nên không được log kể cả
   trong `details` của lỗi validation. Route trả `Cache-Control: private, no-store` như R-01.

8. **Trùng số:** nếu unique `sdt_chuan` thuộc một người khác, route trả `409 SDT_TAKEN`; lưu lại số của chính mình, kể cả khác cách viết, vẫn thành công.

9. **Danh xưng (`danh_xung`).** Cột `he_thong.nguoi_dung.danh_xung` (migration 024) nhận `anh`, `chi` hoặc NULL. Học viên tự chọn trên `/ho-so`; nó không phải giới tính và không bao giờ được suy ra từ họ tên. Khoá vắng mặt trong body thì cột giữ nguyên; `null` đưa cột về "chưa chọn". Body vẫn cần khoá `sdt` (mục 3), nên `/ho-so` gửi cả hai khoá khi bấm Lưu. Trợ lý dùng giá trị này để gọi học viên là "anh" hoặc "chị"; NULL thì gọi "anh/chị".

## 8b. Hợp Đồng Read-Model (Read-Model Contract) — Freeze v4.8

> **Đóng `CONTRA-18`.** Trước v4.8, `SPEC-web §8` chỉ đặc tả **Command** (POST/PATCH). Không một `GET` nào được freeze, trong khi toàn bộ màn hình Web đều cần chúng. Hệ quả: coding agent buộc phải tự sáng tác ~30 endpoint, tự chọn shape response, tự quyết pagination — và mỗi lần chạy lại cho ra một thiết kế khác.
>
> Mục này freeze toàn bộ read surface của `hnca-web`. `SPEC-api` triển khai đúng theo đây, không thêm không bớt.

### 8b.1. Quy Ước Chung (Normative)

#### Envelope

```jsonc
// Thành công — list
{ "success": true, "data": [ ... ], "next_cursor": "eyJpZCI6MTIzfQ" }   // null khi hết trang

// Thành công — detail
{ "success": true, "data": { ... } }

// Lỗi: theo Canonical Error Format (SPEC-api §11.1)
{ "success": false, "error": { "code": "...", "message": "...", "details": null, "correlation_id": "..." } }
```

Không có biến thể nào khác. Không trả mảng trần, không trả `{ items, total }`.

#### Pagination — cursor-based, không offset

| Param | Kiểu | Mặc định | Tối đa |
|---|---|---|---|
| `limit` | int | 20 | 100 |
| `cursor` | string (opaque) | — | — |

`cursor` là base64 của `{"id": <last_id>}` (hoặc `{"k": <sort_key>, "id": <last_id>}` khi sort theo cột khác). Client **không** được parse cursor.

```sql
-- Mẫu keyset pagination chuẩn
WHERE (<authz predicate>)
  AND ($cursor_id IS NULL OR id < $cursor_id)
ORDER BY id DESC
LIMIT $limit + 1;   -- fetch dư 1 row để biết còn trang sau; KHÔNG trả row dư về client
```

**Vì sao không dùng `OFFSET`:** dữ liệu chèn/xoá giữa lúc phân trang làm offset trượt — người dùng thấy lặp hoặc mất bản ghi. Với danh sách bài chờ chấm (liên tục có bài mới) thì lỗi này xảy ra hằng ngày.

**Không trả `total_count` mặc định.** `COUNT(*)` trên bảng lớn là full scan. Endpoint nào thật sự cần tổng số phải khai báo tường minh ở §8b.4 và dùng cột đếm sẵn hoặc `count` có giới hạn.

#### Filter & Sort

- Chỉ chấp nhận filter/sort có trong bảng đặc tả từng endpoint. Param lạ → **`400 VALIDATION_FAILED`**, không im lặng bỏ qua.
- Không có filter tự do dạng `?where=`, `?q[status][eq]=`, hay bất kỳ query language nào truyền từ client.
- Mọi cột được phép sort đều phải có index tương ứng ở `db/migrations/`.

#### Timezone & định dạng

- Mọi timestamp trả về là **ISO-8601 UTC** (`2026-08-20T10:00:00.000Z`). Không tự đổi sang giờ Việt Nam ở tầng API.
- Client hiển thị theo `cohort.timezone` (mặc định `Asia/Ho_Chi_Minh`) — response luôn kèm `timezone` khi ngữ cảnh là cohort.
- Tiền: `{"amount": "1500000.00", "currency": "VND"}` — **string**, không phải number. `NUMERIC(12,2)` vượt độ chính xác an toàn của JS `number`; serialize thành float sẽ làm sai số tiền.

#### Caching

- Mặc định `Cache-Control: private, no-store`. Dữ liệu học viên không được cache ở proxy trung gian.
- Ngoại lệ duy nhất: `GET /v1/courses` và `GET /v1/cohorts?status=enrollment_open` (dữ liệu marketing công khai) → `public, max-age=60`.

---

### 8b.2. Ba Nguyên Tắc Authorization (bắt buộc)

1. **Predicate nằm trong `WHERE` của chính query**, không lọc ở tầng application sau khi đã fetch. Fetch rồi lọc nghĩa là dữ liệu người khác đã rời khỏi database — chỉ cần một nhánh code quên lọc là rò rỉ.
2. **0 row = từ chối.** Không bao giờ fallback sang scope rộng hơn khi query rỗng.
3. **Không nhận `user_id` / `cohort_id` từ client để mở rộng quyền.** Actor luôn suy ra từ session; scope luôn suy ra từ resource được yêu cầu.

Predicate cụ thể xem `SPEC-api §12.3`. Ba predicate dùng lại nhiều nhất:

```sql
-- P-STUDENT: học viên chạm cohort
EXISTS (SELECT 1 FROM lop_hoc.enrollments e
         WHERE e.user_id = :actor AND e.cohort_id = :cohort
           AND e.status IN ('active','completed','suspended'))

-- P-STAFF: trainer/mentor chạm cohort
EXISTS (SELECT 1 FROM lop_hoc.trainer_assignments ta
         WHERE ta.trainer_id = :actor AND ta.cohort_id = :cohort)

-- P-ADMIN: academic_admin / finance_admin / super_admin -> bỏ qua P-STAFF theo §7
```

---

### 8b.3. Danh Sách Field CẤM Xuất Hiện Trong Bất Kỳ Response Nào

| Cột | Bảng | Lý do |
|---|---|---|
| `storage_key` | `lesson_resources`, `upload_intents`, `he_thong.file_uploads` | Lộ cấu trúc bucket R2. Chỉ trả presigned GET URL có TTL. |
| `secret_ref` | `payment_provider_connections` | Con trỏ tới Secret Manager. |
| `raw_body`, `request_headers_json` | `payment_provider_events` | Chứa payload thô của cổng thanh toán. |
| `token_hash` | `telegram_link_tokens` | |
| `decision_nonce_hash` | `telegram_join_requests` | |
| `lock_token`, `lease_token` | mọi bảng | Nội bộ hệ thống. Lộ ra cho phép giả mạo fence. |
| `push_token` | `user_devices` | |
| `account_number` | `payments`, `payment_receiving_accounts` | Chỉ trả 4 số cuối: `"****1234"`. |
| `anonymous_token` | `form_responses` | Lộ ra là phá vỡ tính ẩn danh. |
| `summary_content` | `bot_interactions` | Bảng này không có endpoint public. |

**Cách thực thi:** mỗi read endpoint khai báo `select` tường minh ở repository. **Cấm `SELECT *`**, cấm trả thẳng entity Prisma ra controller. Một cột nhạy cảm thêm vào bảng sau này sẽ tự động rò rỉ nếu dùng `SELECT *`.

---

### 8b.4. Đặc Tả Endpoint

Ký hiệu actor: `S` = student · `M` = mentor · `T` = trainer · `AA` = academic_admin · `FA` = finance_admin · `SA` = super_admin.

#### A. Học viên — `/v1/me/*`

Toàn bộ nhóm này scope theo actor session. **Không có** biến thể `/v1/students/:id/*` cho học viên tự xem — điều đó tạo bề mặt IDOR không cần thiết.

| # | Endpoint | Actor | Query params | Authz |
|---|---|---|---|---|
| R-01 | `GET /v1/me` | mọi role | — | session |
| R-02 | `GET /v1/me/enrollments` | S | `status?` | `user_id = :actor` |
| R-03 | `GET /v1/me/cohorts/:id/sessions` | S | `limit`, `cursor` | P-STUDENT |
| R-04 | `GET /v1/me/cohorts/:id/progress` | S | — | P-STUDENT |
| R-05 | `GET /v1/me/assignments` | S | `cohort_id?`, `status?` | P-STUDENT |
| R-06 | `GET /v1/me/assignments/:id/submissions` | S | `cohort_id?` (D20) | qua enrollment |
| R-07 | `GET /v1/me/orders` | S | `status?`, `limit`, `cursor` | `orders.user_id = :actor` |
| R-08 | `GET /v1/me/notifications` | S,M,T,AA,FA,SA | `unread_only?`, `limit`, `cursor` | `user_id = :actor AND target_type='user'` |
| R-09 | `GET /v1/me/notification-preferences` | mọi role | — | `user_id = :actor` |
| R-10 | `GET /v1/me/tuition-credit` | S | — | `user_id = :actor` |
| R-40 | `GET /v1/me/cohort-sessions/:id` | S | — | enrollment `active`\|`completed` (DR D11 — sửa D2/D3, vẫn hẹp hơn P-STUDENT của R-03 vì chặn `suspended`), qua session, không nhận `cohort_id`, + Gate release. **Học bù:** lịch `hoc_bu.trang_thai = 'da_xep'` trỏ đúng buổi (buổi chưa huỷ, ghi danh gốc `active\|completed`) cũng mở được buổi, và khi có lịch thì quyền đi theo lịch đó kể cả khi học viên cũng ghi danh lớp chứa buổi; đi theo lịch học bù thì `assignment = null`. Response mang `cohort` của ghi danh mà quyền xem đi theo (xem bảng field dưới R-40) |
| R-41 | `GET /v1/me/assignments/:id/draft` | S | `cohort_id?` (D20) | qua enrollment `active` + Gate release (D27 — CÙNG gate với xin upload-intent, không phải P-STUDENT của R-06) |
| R-42 | `GET /v1/me/assistant/sessions` | S | — | `user_id = :actor AND pham_vi = 'rieng'` |
| R-43 | `GET /v1/me/assistant/sessions/:id` | S | — | `user_id = :actor AND pham_vi = 'rieng' AND phien_id = :id`; không khớp ⇒ `404 NOT_FOUND` |
| R-47 | `GET /v1/me/cohorts/:id/hoc-bu` | S | — | P-STUDENT (như R-03/R-04, qua `CohortResourceGuard`: người ngoài lớp ⇒ `403 FORBIDDEN`); chỉ lịch `da_xep` của chính actor ở lớp GỐC `:id`, buổi bù chưa huỷ, theo giờ buổi bù |

**R-01 `GET /v1/me`**
```jsonc
{ "id": 105, "email": "hung@example.com", "ho_ten": "Nguyễn Hưng",
  "avatar_url": null, "sdt": "0901234567", "danh_xung": "anh",
  "gioi_thieu_ngan": "Mentor mảng nội dung",
  "roles": ["student"],
  "telegram_linked": true, "telegram_username": "hungnv",
  "duoc_hoi_be_thong": true, "co_quyen_thu_vien": true }
```
> `danh_xung` là `"anh"`, `"chi"` hoặc `null` (chưa chọn).
> `gioi_thieu_ngan`: câu giới thiệu ngắn hiện ở trang tác giả mục Tài liệu (tối đa 300 ký tự), `null` khi chưa đặt. Đọc ở cả `GET` và `PATCH /v1/me`; ghi qua `PATCH /v1/me/gioi-thieu`. Web điền sẵn ô "Giới thiệu ngắn" ở `/ho-so` từ đây.
> `duoc_hoi_be_thong`: người này có được hỏi Bé Thông không — staff, hoặc có ghi danh `active` ở lớp bật cờ `cho_phep_hoi_be_thong` và lớp chưa kết thúc (`.ai/DC-lop-tat-hoi-be-thong.md` H1). `false` ⇒ web ẩn ô hỏi; `POST /v1/me/assistant/messages` trả `403 ASSISTANT_NOT_ENABLED` kèm `details.ly_do` (`lop_tat` | `het_khoa`).
> `co_quyen_thu_vien`: người này đọc được mục Tài liệu — vai giảng viên/mentor/admin, hoặc có ghi danh `active`/`completed` ở bất kỳ lớp nào (`ThuVienAccessService.coQuyenDoc`, `.ai/DR-thu-vien-tai-lieu.md` §4). Web hiện mục nav "Tài liệu" theo cờ này, không tự lặp luật quyền.
> `telegram_linked` là boolean dẫn xuất từ `EXISTS(telegram_accounts)`. Không trả `telegram_user_id` — client không cần và nó là định danh của nền tảng khác.
> **Đường GHI của hồ sơ này là `PATCH /v1/me` (§8 + §8d, v4.13)** — chỉ sửa được `sdt` và `danh_xung`, và response của nó trả về ĐÚNG shape R-01 này. Các field còn lại chưa có route sửa: `email` là khoá nghiệp vụ (§2), `ho_ten`/`avatar_url` chưa đặc tả (§8a mục 4).

**Mục Tài liệu — trường đọc web dùng** (route đủ: `apps/api/src/modules/thu-vien/*.controller.ts`, `.ai/TIEN-DO-thu-vien-pr3a.md`)
- `GET /v1/thu-vien/cua-toi`: mỗi phần tử có thêm `so_thich` và `so_binh_luan` (int; bình luận đã xoá không tính). Web chỉ hiện hai số ở bài `da_dang`.
- `GET /v1/thu-vien/tong-quan`: mỗi phần tử `tac_gia_noi_bat` có thêm `so_nguoi_theo_doi` (int) và `dang_theo_doi` (bool, theo người xem; `false` ở chính họ); `data` có thêm `so_dang_theo_doi` (int, số tác giả người xem đang theo dõi). Web đặt mặc định 0/false khi vắng.

**R-02 `GET /v1/me/enrollments`**
```jsonc
{ "id": 88, "status": "active", "enrolled_at": "...", "activated_at": "...",
  "cohort": { "id": 12, "code": "HNCA-K01", "title": "HNCA Nâng Cao K01",
              "status": "in_progress", "delivery_mode": "live",
              "start_date": "2026-09-01",
              "timezone": "Asia/Ho_Chi_Minh",
              "course": { "id": 1, "slug": "hnca-nang-cao", "title": "..." } },
  "progress": { "lessons_total": 9, "lessons_completed": 4,
                "assignments_total": 9, "assignments_passed": 3 } }
```
> `progress` là aggregate. **Bắt buộc tính bằng một query có `GROUP BY`**, không phải N+1 (mỗi enrollment một query đếm). Học viên học song song 2 khoá là trường hợp thật (`Kịch Bản 10` của cross-core).
>
> **`delivery_mode`** (DR-web-hoc-vien-v1 §7 D15, thêm 11/09/2026 — Control addition, plan C task 6) —
> `'live' | 'self_paced'`, đọc thẳng từ `lop_hoc.cohorts.delivery_mode` (migration `016`, mặc định
> `'live'` cho mọi lớp hiện có — không đổi hành vi). Web dùng field này để chọn giao diện: lớp
> `self_paced` thay khối đếm giờ + "Các buổi sắp tới" bằng tiến độ + "Bài tiếp theo", đổi tab "Lịch
> học" thành "Bài học".
>
> **`cohort.status` và `progress.lessons_completed` của lớp `live` suy từ giờ thật** (thêm 31/10/2026): không tiến trình
> nào đổi `cohorts.status` hay `cohort_sessions.status` khi lớp khai giảng / buổi diễn ra, nên cột đứng yên ở `enrollment_open` /
> `scheduled`. Câu SQL của R-02 gom thêm các buổi không huỷ của lớp (CTE `session_clock`: đã bắt đầu = `session_date <= now()`; đã kết thúc =
> `session_date + duration_minutes <= now()`, `now()` của database; không đọc cột `status` hay `actual_ended_at`). Từ đó `cohort.status` = `effectiveCohortStatus` (`@hnca/shared`):
> `enrollment_open`/`upcoming` mà đã có buổi bắt đầu ⇒ `in_progress`; `enrollment_open`/`upcoming`/`in_progress` mà mọi buổi đã
> kết thúc ⇒ `completed`; `draft`, `completed`, `archived`, giá trị lạ và lớp chưa có buổi nào giữ nguyên cột. `lessons_completed` =
> `min(max(bài đã ghi nhận hoàn thành, số bài của buổi đã kết thúc), lessons_total)`. Lớp `self_paced` giữ nguyên cả hai (buổi của lớp
> tự học chung một ngày kích hoạt, không phải lịch). Không ghi DB; không có job nào đổi hai cột trạng thái.

**R-03 `GET /v1/me/cohorts/:id/sessions`** — Áp `INV-RAG-001` cho `is_released`:
```jsonc
{ "id": 301, "session_date": "2026-09-01T13:00:00.000Z", "duration_minutes": 120,
  "end_time": "2026-09-01T15:00:00.000Z",          // dẫn xuất, không lưu
  "status": "completed", "is_released": true,
  "lesson_progress": { "status": "in_progress", "missing": ["submission"] },
  "lesson": { "id": 7, "order_index": 1, "title": "Buổi 1 — ..." },
  "assignment_deadline": "2026-09-08T16:59:59.000Z",
  "meeting_provider": "zoom", "meeting_url": "https://...",
  "meeting_passcode": "...",         // cả 3 = null nếu chưa released
  "recording_set_at": "2026-09-01T15:30:00.000Z",  // xem điều kiện dưới đây
  "location": { "name": "Văn phòng HNCA Q1", "address": "123 ...",
                "map_url": "https://maps.google.com/..." } }  // null nếu buổi thuần online
```
| Field | Zod shape |
| --- | --- |
| `lesson_progress.status` | `enum(not_started,in_progress,completed)` |
| `lesson_progress.missing` | `array(enum(video,submission,passed,manual))` |
> `lesson_progress` là trạng thái thật của ĐÚNG enrollment và lesson đang trả, không suy từ `R-02.progress.lessons_completed`. R-03 và R-40 trả cùng shape. `missing=[]` khi đã `completed`; còn lại tính cùng quy tắc với recompute: tự học đạt video khi `video_percent >= 90`, live đạt video bằng điểm danh `present|late`, lesson không video/không assignment coi phần tương ứng là đạt. `video_only` thiếu `video`; `video_and_submission` thiếu từng phần `video`/`submission`; `submission_passed` thiếu `passed`; `manual` thiếu `manual` tới khi giảng viên xác nhận. Web chỉ map enum sang chữ, không suy lại điều kiện hay hiện nút "Đã học xong" cho học viên.
> **Buổi chưa release vẫn xuất hiện trong danh sách** (học viên cần thấy lịch), nhưng `lesson.title` rút gọn, `meeting_url` / `meeting_passcode` / `meeting_provider` và mọi resource trả `null`.
> **`status` của R-03 và R-40 suy từ giờ thật** (thêm 31/10/2026): `effectiveSessionStatus` (`@hnca/shared`) áp lên cột
> `cohort_sessions.status` với cờ giờ của database: `scheduled`/`live` mà `session_date + duration_minutes <= now()`
> ⇒ `completed`; đã tới `session_date` ⇒ `live`; `cancelled`, `completed` và giá trị lạ giữ nguyên. **Một định nghĩa duy nhất của
> "buổi đã kết thúc"**: không huỷ VÀ `session_date + duration_minutes <= now()` (`now()` của database). `actual_ended_at` KHÔNG tham gia:
> worker ghi cột đó ở mỗi lượt Zoom `meeting.ended`, kể cả khi giảng viên vào thử trước giờ hoặc rớt mạng rồi mở lại phòng, và không bao giờ
> xoá, nên không nói buổi đã hết (nó vẫn dùng cho điểm danh). Cờ `is_ended` trong SQL của R-03/R-40 dùng đúng định nghĩa đó, nên nó vừa
> quyết định `status = completed` vừa là cổng của `recording`/`recording_set_at`. Route xem lại bản ghi R2
> (`GET /v1/me/cohort-sessions/:id/recording`) và route phụ đề học viên giữ cổng `session_date + duration_minutes <= now()` như cũ. Web
> hỏi cùng luật giờ đó (`sessionHasEnded`, `@hnca/shared`; trong web là `buoiDaKetThuc`) ở lịch học (Đã học / Tiếp theo), JIT, trang chi
> tiết buổi và thẻ "Buổi đã học gần nhất". Các nơi đọc buổi qua R-03 (web, công cụ `my_schedule` của Bé Thông) nhận cùng giá trị.
>
> **`meeting_url` của lớp Zoom tự động** (`cohorts.zoom_auto`, thêm 29/10/2026): job worker để `cohort_sessions.meeting_url` NULL vì link vào lớp là của từng ghi danh. R-03 và R-40 (cùng `GET /v1/me/cohort-sessions/:id`) trả `COALESCE(cohort_sessions.meeting_url, zoom_registrants.join_url)` với registrant `status='created'` của CHÍNH ghi danh mở cổng của người gọi (lớp chứa buổi, hoặc ghi danh gốc khi vào bằng lịch học bù — ghi danh gốc ở lớp khác không có registrant của buổi bù nên `null`). Link nhập tay của buổi thắng. Mọi cổng giữ nguyên (đã release; R-03 còn đòi ghi danh không `suspended`); `join_url` của người này không bao giờ xuất hiện ở response của người khác. `meeting_passcode` giờ có giá trị cho buổi do job tạo (worker lưu password Zoom trả về). Xem `.ai/DC-zoom-link-rieng-hoc-vien.md`.
> **Enrollment `suspended`** vẫn thấy lịch, tên bài (khi đã release), deadline và địa điểm, nhưng `meeting_url` / `meeting_passcode` / `meeting_provider` luôn `null`, kể cả buổi đã release (cùng quy tắc với bot/MCP/trợ lý). Cổng nằm trong SQL của `findStudentSessions`; controller không che lại.
> **`location`** (DR-web-hoc-vien-v1 §7 D16, thêm 11/09/2026, PLAN-web-hoc-vien-F-offline Task 1) —
> địa điểm buổi offline/hybrid (migration `016`: `location_name`/`location_address`/`location_map_url`).
> **KHÔNG qua cổng release** (khác `meeting_url` ngay trên — người phải đi lại cần biết địa điểm
> TRƯỚC khi buổi mở). `null` khi buổi không có phần tại chỗ (thuần online); `location_name IS NOT NULL`
> là cổng hiện diện. Đổi được qua `PUT /v1/cohort-sessions/:id/location` (§8).
> **`recording_set_at`** (DR-web-hoc-vien-v1 §7 D13, thêm 11/09/2026) — mốc staff dán/ghi lại
> recording (migration `016`). Trả giá trị **CÙNG cổng** với field `recording` của R-40: buổi đã
> release **và** `end_time <= now()` **và** đã có `meeting_recording_id`; thiếu bất kỳ vế nào ⇒
> `null`. Web dùng làm cửa sổ "recording mới" (D8, 7 ngày, `apps/web/lib/todo.ts`) — không phải
> mốc buổi kết thúc. Route này KHÔNG trả `meeting_recording_id`/id video — chỉ R-40 (`GET
> /v1/me/cohort-sessions/:id`) mới trả `recording.video_id`.
> **v4.12 — đổi tên field response:** `zoom_join_url` → `meeting_url`. Đây là **thay đổi phá vỡ contract đọc**,
> chấp nhận vì `apps/web` chưa có commit nào ⇒ **chưa consumer nào vỡ**. `meeting_id` **không** expose ở
> route này (không dùng tới, §8b.3 tinh thần "chỉ trả thứ màn hình cần"). `meeting_recording_id` **có** expose,
> nhưng KHÔNG ở route này — xem **R-40** (`GET /v1/me/cohort-sessions/:id`, DR-web-hoc-vien-v1 D2): chi tiết
> MỘT buổi (đề cương, học liệu, bài tập, recording, video) tách khỏi danh sách buổi vì cần đúng cohort của
> học viên để áp gate release (`lessons/:id` không tự biết học viên đang ở lớp nào). Ẩn hẳn buổi chưa tới
> sẽ khiến học viên không biết lịch học của chính mình.

**R-05 `GET /v1/me/assignments`** — `status` ∈ `open` | `submitted` | `passed` | `needs_revision` | `overdue`:
```jsonc
{ "assignment_id": 21, "title": "BTVN Buổi 1", "max_attempts": 3,
  "cohort_id": 12, "session_id": 301,
  "deadline": "2026-09-08T16:59:59.000Z", "is_overdue": false,
  "latest_submission": { "id": 501, "attempt_no": 1, "status": "needs_revision",
                         "submitted_at": "...", "is_late": false },
  "attempts_used": 1, "attempts_remaining": 2 }
```
> `attempts_remaining = max_attempts - attempts_used`, kẹp sàn tại 0. Chỉ trả assignment thuộc session **đã release** — bài của buổi tương lai không được lộ đề trước.
>
> **Thứ tự trả về (D19, `.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 1).** Sắp theo
> **hạn hiệu lực tăng dần** (`EFFECTIVE_ASSIGNMENT_DEADLINE_SQL`, D15 — CHÍNH biểu thức tính field
> `deadline` phía trên, kể cả lớp `self_paced` nơi hạn tính riêng theo `activated_at` của từng học viên),
> **bài KHÔNG có hạn xếp SAU CÙNG**, rồi theo thứ tự bài học trong giáo trình (`lessons.order_index`), cuối
> cùng `assignment.id` làm khoá phụ tất định. Bot (API-BOT-11, `getOpenAssignments`) dùng CHUNG câu query
> (`findOpenAssignmentsForUser`) nên thừa hưởng ĐÚNG thứ tự này — không lệch nhau. Thay thế thứ tự cũ
> (`ORDER BY e.id ASC, a.id ASC`, remediation A-T2-split) — Panda chốt "theo hạn nộp gần nhất".
>
> **Đã code (PLAN-web-hoc-vien-A-api Việc 2, DR-web-hoc-vien-v1 D6).** `status` là DẪN XUẤT (không phải cột DB), tính bởi `computeAssignmentStatus` (`submissions/assignment-status.util.ts`), KHÔNG trả trong body — chỉ dùng để lọc `?status=`. Bot API-BOT-11 (`getOpenAssignments`) dùng CHUNG hàm này cho `is_overdue`. Thứ tự ưu tiên:
>
> | # | Điều kiện | Kết quả |
> |---|---|---|
> | 1 | `latest_submission.status = "passed"` | `passed` |
> | 2 | `latest_submission.status = "submitted"` (bất kể hạn; nộp muộn đã có `is_late`) | `submitted` |
> | 3 | `latest_submission.status = "needs_revision"` (bất kể hạn) | `needs_revision` |
> | 4 | chưa nộp lần nào (`latest_submission = null`) **và** `deadline` khác null **và** `now > deadline` | `overdue` |
> | 5 | còn lại (chưa nộp lần nào, chưa quá hạn hoặc không có hạn) | `open` |
>
> `is_overdue = (status = "overdue")` — chỉ bài chưa nộp lần nào mà đã qua hạn. So `now > deadline` dùng `>` NGHIÊM NGẶT — `deadline === now` KHÔNG overdue.

**R-06 `GET /v1/me/assignments/:id/submissions`** — toàn bộ attempt, kèm review:
```jsonc
{ "id": 501, "attempt_no": 1, "status": "needs_revision",
  "submission_text": "...", "external_url": "https://docs.google.com/...",
  "files": [ { "file_name": "bai-1.pdf", "size_bytes": 204800,
               "download_url": "https://r2.../presigned?...", "expires_at": "..." } ],
  "is_late": false, "submitted_at": "...",
  "review": { "status": "needs_revision", "score": "6.50",
              "feedback_text": "...", "reviewed_at": "...",
              "reviewer": { "ho_ten": "Mentor A" } } }
```
> `files` dựng từ `files_meta` JSONB; `download_url` là **presigned GET TTL 15 phút** sinh tại thời điểm request. `storage_key` không bao giờ rời server. `review.reviewer` chỉ trả `ho_ten` — học viên không cần email/id của mentor.
>
> **`submission_text` hiển thị trên web (D25, `.ai/DR-web-hoc-vien-v1.md` §9, thêm 12/09/2026 chiều).** Web nay hiển thị lại `submission_text` trong lịch sử nộp bài (trước đó route đã trả field này nhưng không nơi nào hiện) — qua cùng bộ hiển thị Markdown an toàn dùng cho đề bài (`docs/spec/SPEC-web-ui.md §4.6.1a`), không phải chữ thô.
>
> **`?cohort_id=` (D20, `.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 2, thêm
> 11/09/2026 tối).** Bài tập gắn với giáo trình, không gắn với lớp — một học viên có thể có HAI
> enrollment active cùng giáo trình (vd lớp live K12 + khoá tự học cùng giáo trình). Có `cohort_id`
> ⇒ CHỈ lịch sử nộp của enrollment ở đúng lớp đó; không thuộc/không đủ điều kiện ⇒ `404
> ASSIGNMENT_NOT_FOUND` (đồng nhất, không rơi sang lớp khác — §8b.2 nguyên tắc 2). Không truyền ⇒
> luật tất định: enrollment lớp `live` trước `self_paced`, rồi kích hoạt (`activated_at`) gần nhất,
> cuối cùng `id` lớn nhất — thay `LIMIT 1` KHÔNG `ORDER BY` cũ (kết quả phụ thuộc kế hoạch truy vấn
> Postgres, không tất định). Web LUÔN gửi `cohort_id` (biết lớp từ URL
> `/lop-cua-toi/:cohortId/...`); bot/client cũ không gửi ⇒ hưởng luật tất định.
>
> **Đã code (PLAN-web-hoc-vien-A-api Việc 2, DR-web-hoc-vien-v1 D6).** Assignment không tồn tại **hoặc** không thuộc curriculum của lớp actor đang active ⇒ `404 ASSIGNMENT_NOT_FOUND`, đồng nhất cho cả hai case (§8b.2 nguyên tắc 2, tránh lộ tồn tại bài của lớp khác) — **sửa `READ-AUTH-01`** (§8b.6) từ `403 NOT_ENROLLED` sang đúng mã này, cùng họ với gate 404 của R-40 (D2).
>
> **Nộp bài THÀNH CÔNG xoá nháp** (D27, `.ai/DR-web-hoc-vien-v1.md` §9, Plan H task H1; khoá thêm ở
> §10 D29, Task H4) — xem **R-41** phía dưới: `SubmissionsService.writeSubmission` GIỮ khoá
> advisory (cùng hàm dẫn xuất với `PUT .../draft`, xem dưới) rồi xoá `lop_hoc
> .assignment_submission_drafts` của ĐÚNG `(enrollment_id, assignment_id)` **trong CÙNG transaction**
> ghi bài nộp (Web lẫn Bot, hàm dùng chung — D23). Nộp thất bại (vd `FILE_NOT_VERIFIED_ON_STORAGE`)
> ⇒ transaction rollback, nháp giữ nguyên.

**R-41 `GET /v1/me/assignments/:id/draft`** — nháp bài nộp CỦA CHÍNH actor (D27, `.ai/DR-web-hoc-vien-v1.md`
§9, `.ai/PLAN-web-hoc-vien-H.md` Task H1, thêm 12/09/2026). `:id` = `assignments.id`.
```jsonc
{ "submission_text": "Đang soạn dở...", "external_url": null,
  "updated_at": "2026-09-12T10:00:00.000Z" }
```
> Chưa từng lưu nháp ⇒ `data: null` (`200`, không phải lỗi — mở trang lần đầu là ca bình thường).
>
> **`?cohort_id=` (D20)** — cùng luật chọn lớp R-06/upload-intents: có ⇒ CHỈ nháp của đúng lớp đó;
> không có ⇒ luật tất định (live trước self_paced, kích hoạt gần nhất, `id` lớn nhất). Web LUÔN
> gửi (biết lớp từ URL).
>
> **Gate = gate xin upload-intent, KHÔNG PHẢI P-STUDENT của R-06** (D27: "cùng gate truy cập với
> nộp bài"): enrollment `active` khớp curriculum + `cohort_id` (`findActiveEnrollmentForAssignment`)
> **và** assignment thuộc buổi **đã release** (`findOpenAssignmentsForUser` — cùng câu SQL R-05/
> upload-intents dùng, không viết JOIN thứ hai song song). Không đạt bất kỳ điều nào ⇒ **MỘT** mã
> lỗi duy nhất `403 NOT_ENROLLED` — không phân biệt "không tồn tại"/"không có enrollment"/"chưa
> release", cùng luật `NOT_OPEN_ERROR` của `POST /v1/me/assignments/:id/upload-intents` (§8b.2
> nguyên tắc 2, không lộ tồn tại resource).
>
> **Đường GHI của nháp này là `PUT /v1/me/assignments/:id/draft`** (§8, D27, sửa D29) — cùng gate,
> ghi đè toàn phần (không phải PATCH từng trường), cả hai trường nội dung rỗng ⇒ xoá. Bảng
> `lop_hoc.assignment_submission_drafts` (migration 017) khoá theo `(enrollment_id, assignment_id)`
> UNIQUE — **không phải** `user_id` trần, để một học viên có hai enrollment active cùng giáo trình
> (D20) có hai nháp tách biệt, không lẫn lớp. Nháp chỉ giữ chữ + link, **không giữ file** (file vẫn
> chọn lúc bấm nộp qua vé upload có hạn, D5).
>
> **D29 (`.ai/DR-web-hoc-vien-v1.md` §10, sửa 12/09/2026 tối) — chốt race "nháp ma".** Đo được
> cùng ngày: nhiều PUT nháp bay song song, một PUT CŨ về server **SAU** khi `writeSubmission` đã
> xoá nháp vì vừa nộp bài xong ⇒ tạo lại một nháp cho một attempt đã qua. PUT giờ đòi thêm trường
> **BẮT BUỘC** `attempts_seen` (số lượt nộp client đang thấy); ghi/xoá nháp ở route này và bước xoá
> nháp trong `writeSubmission` (nộp bài, Web lẫn Bot — hàm dùng chung, D23) giữ CHUNG một khoá
> `pg_advisory_xact_lock` theo `(enrollment_id, assignment_id)` — MỘT hàm dẫn xuất khoá duy nhất,
> không có bản sao thứ hai. Trong khoá, PUT đếm số lượt nộp THẬT (cùng transaction, SAU khi đã giữ
> khoá — không phải kiểm-rồi-ghi ở hai lệnh rời) và so với `attempts_seen`; lệch ⇒ `409
> DRAFT_STALE`, không ghi, không xoá gì. Câu "PUT ghi đè, ai lưu sau thắng" ở D27 gốc mô tả đúng
> phần NỘI DUNG ghi đè (không gộp hai lần lưu), nhưng **không còn đúng tuyệt đối cho việc "request
> nào tới server sau thì thắng"** — một PUT tới sau vẫn có thể bị từ chối nếu `attempts_seen` của
> nó đã cũ so với một lượt nộp bài đã xảy ra xen giữa.

**R-42 `GET /v1/me/assistant/sessions`** — các phiên hội thoại với Bé Thông của CHÍNH actor (web + Zalo riêng chung một
luồng; không bao giờ có phiên nhóm Zalo). Mới nhất trước, tối đa 100 phiên (`.ai/DR-assistant-lich-su-hoi-thoai.md` §2d).
```jsonc
{ "sessions": [
  { "id": "6f1c1a52-6a3e-4b7e-9c58-1f5d5d0d2a11",
    "started_at": "2026-09-24T01:00:00.000Z", "last_at": "2026-09-24T02:10:00.000Z",
    "is_current": true, "first_question": "Chia nhỏ bài tập là sao ạ?" } ] }
```
> `sessions` tối đa 100 phần tử — web parse `.max(100)` khớp trần api; nhiều hơn là lỗi shape.
> `is_current` = lượt cuối trong 24 giờ gần nhất (câu hỏi tiếp theo nối vào phiên này). `first_question` gọn khoảng trắng, tối đa
> 80 ký tự (kết thúc `…` khi bị cắt).

**R-43 `GET /v1/me/assistant/sessions/:id`** — các lượt của một phiên, cũ → mới. `:id` UUID (sai định dạng ⇒ `400 VALIDATION_FAILED`).
```jsonc
{ "id": "6f1c1a52-6a3e-4b7e-9c58-1f5d5d0d2a11", "started_at": "...", "last_at": "...", "is_current": true,
  "turns": [ { "role": "user", "content": "...", "channel": "web", "created_at": "..." },
             { "role": "assistant", "content": "...", "channel": "web", "created_at": "..." } ] }
```
> Phiên của người khác, của nhóm Zalo hay không tồn tại ⇒ `404 NOT_FOUND`, không phân biệt (§8b.2 nguyên tắc 2).

**Workspace giảng viên** (`.ai/DC-be-thong-giang-vien-web.md` H7) — `GET /v1/me/assistant/staff/sessions`,
`GET /v1/me/assistant/staff/sessions/:id`, `DELETE /v1/me/assistant/staff/sessions/:id`, vai `trainer`/`mentor`/
`academic_admin`/`super_admin`. Cùng shape và luật 404 với R-42/R-43/xoá phiên, nhưng đọc luồng
`user_id = :actor AND pham_vi = 'giang_vien'` (`channel` của lượt là `web_staff`); không bao giờ trả phiên `rieng`
của cùng người và route học viên không bao giờ trả phiên `giang_vien`.

**R-47 `GET /v1/me/cohorts/:id/hoc-bu` — shape mỗi mục** (`data` là mảng, sắp theo giờ buổi bù; không có lịch ⇒ `[]`)

| Field | Zod shape |
| --- | --- |
| `id` | `string` |
| `buoi_goc.so_thu_tu` | `number` |
| `buoi_goc.ten_buoi` | `string` |
| `buoi_bu.id` | `number` |
| `buoi_bu.session_date` | `string` |
| `buoi_bu.duration_minutes` | `number` |
| `buoi_bu.end_time` | `string` |
| `buoi_bu.timezone` | `string` |

`buoi_bu.timezone` là múi giờ của lớp CHỨA buổi bù (quy ước S-19): giờ buổi bù hiển thị theo đó, không theo lớp gốc.
`buoi_bu.id` mở chi tiết qua R-40. Route không lộ gì khác của lớp sau.

**R-40 `GET /v1/me/cohort-sessions/:id`** — chi tiết MỘT buổi của lớp mình (DR-web-hoc-vien-v1 D2, thêm 10/09/2026). Shape R-03 của buổi đó, cộng:
```jsonc
{ "id": 301, "session_date": "2026-09-01T13:00:00.000Z", "duration_minutes": 120,
  "cohort": { "id": 12, "code": "HNCA-K01", "title": "..." },
  "end_time": "2026-09-01T15:00:00.000Z", "status": "completed", "is_released": true,
  "lesson": { "id": 7, "order_index": 1, "title": "Buổi 1 — ...", "description": "..." },
  "assignment_deadline": "2026-09-08T16:59:59.000Z",
  "meeting_provider": "zoom", "meeting_url": "https://...", "meeting_passcode": "...",
  "resources": [ { "id": 88, "title": "Slide Buổi 1", "resource_type": "slide_pdf",
                   "file_size_bytes": 2048000,
                   "download_url": "https://r2.../presigned?...", "expires_at": "..." } ],
  "assignment": { "id": 21, "title": "BTVN Buổi 1", "prompt_markdown": "...",
                  "max_attempts": 3, "deadline": "2026-09-08T16:59:59.000Z" },
  "recording": { "provider": "youtube", "video_id": "dQw4w9WgXcQ" },
  "video": { "provider": "youtube", "video_id": "abcdEFGH123" },
  "location": { "name": "Văn phòng HNCA Q1", "address": "123 ...",
                "map_url": "https://maps.google.com/..." } }
```
> Bảng điều kiện field mới, đúng `DR-web-hoc-vien-v1` §D2 (+ D16 cho `location`):

| Field | Có giá trị khi | Ngược lại |
|---|---|---|
| `lesson.description` | buổi **đã release** | `null` |
| `resources[]` (shape R-15: `download_url`+`expires_at`, hoặc `external_url`) | đã release | `[]` |
| `assignment` | đã release **và** lesson có assignment | `null` |
| `recording` `{ provider: "youtube", video_id }` | đã release **và** `end_time <= now()` **và** `meeting_recording_id` có | `null` |
| `video` `{ provider, video_id }` | đã release **và** `lessons.video_id` có | `null` |
| `location` `{ name, address, map_url }` (D16, 11/09/2026) | `location_name` có — **KHÔNG qua cổng release** | `null` |
| `cohort` `{ id, code, title }` | **luôn có** (không qua cổng release; học viên đã qua cổng enrollment mới tới được row) — là lớp của GHI DANH mà quyền xem buổi đi theo, lấy trong CHÍNH câu SQL gate: ghi danh thường ⇒ lớp chứa buổi; đi theo lịch học bù `da_xep` ⇒ lớp của ghi danh GỐC (kể cả khi học viên cũng ghi danh lớp chứa buổi, vì quyền đi theo lịch học bù), cùng `:cohortId` trong link `/lop-cua-toi/{cohortId}/buoi/{id buổi bù}` và cùng ghi danh nhận điểm danh của check-in. Không nhận `cohort_id` từ client. Chỉ R-40 có field này, R-03 không | — |

> **Gate release NGUYÊN VĂN predicate B phía dưới** (`l.curriculum_version_id = c.curriculum_version_id`
> bắt buộc), kiểm CHÍNH trong `WHERE`/`JOIN` của query — không lọc ở application sau khi fetch (§8b.2
> nguyên tắc 1). Session không thuộc lớp mà actor có enrollment `active` **hoặc** `completed` —
> nghĩa là `status IN ('active', 'completed')` **(D11, DR §7 — sửa D2/D3, Panda DUYỆT 11/09/2026:
> học viên đã học xong vẫn xem lại được buổi và recording của lớp mình)**. Vẫn HẸP HƠN P-STUDENT
> của R-03 (vốn còn nhận cả `suspended`) — `suspended` vẫn bị chặn `404` ở route này, khoá là khoá
> thật, không chỉ ẩn khỏi danh sách lịch — hoặc session không tồn
> tại (kể cả buổi trỏ nhầm curriculum version) ⇒ `404 NOT_FOUND` — không phân biệt các ca đó (§8b.2
> nguyên tắc 2, tránh tự xây oracle dò quyền). `recording.video_id`/`video.video_id` là id YouTube 11 ký tự
> (D3/A-1) — server đã tách từ URL staff dán lúc ghi (§8 lệnh `POST /v1/cohort-sessions/:id/recording`),
> không tách lại ở đây. `meeting_recording_id` (cột thô) không bao giờ tên field trong response — luôn đi
> qua `recording.video_id`.

**R-07 `GET /v1/me/orders`**
```jsonc
{ "id": 44, "order_code": "HNCA-2026-000123", "status": "paid",
  "list_price": "3000000.00", "discount_amount": "300000.00",
  "final_amount": "2700000.00", "currency": "VND",
  "coupon_code": "SOMMER10", "reserved_until": null, "paid_at": "...",
  "cohort": { "id": 12, "code": "HNCA-K01", "title": "..." },
  "payment_instruction": { "bank_code": "VCB", "account_number": "****1234",
                           "account_holder_name": "CONG TY ...",
                           "payment_code": "HNCA7F4A92BC",
                           "qr_url": "https://...", "expires_at": "..." } }
```
> `payment_instruction` chỉ xuất hiện khi `status = 'pending_payment'` và lấy từ `payment_attempts.instruction_json` của attempt còn hiệu lực. **Không trả sổ cái `payments` / `payment_allocations`** cho học viên — đó là dữ liệu tài chính nội bộ, học viên chỉ cần biết đơn đã thanh toán hay chưa.

**R-08 `GET /v1/me/notifications`** — chuông cá nhân, mở cho **mọi vai** (DR-web-hoc-vien-v1 D7, thêm 11/09/2026):
```jsonc
{ "id": 501, "type": "submission.reviewed", "title": "Bài đã được chấm",
  "body": "Mentor A đã chấm bài Buổi 1 của bạn.",
  "data_json": { "submission_id": 88 },
  "created_at": "2026-09-10T03:00:00.000Z", "read_at": null }
```
> Envelope MỞ RỘNG `ListEnvelope` chuẩn với một field: `unread_count` — tổng số dòng chưa đọc của
> actor, tính SONG SONG với trang hiện tại (không phụ thuộc `unread_only`/`cursor` của lần gọi).
> `WHERE user_id = :actor AND target_type = 'user'` — luôn cả hai vế, dù `target_type='telegram_context'`
> tự loại đã do DDL `chk_notification_target` (`user_id IS NULL` bắt buộc ở nhánh đó). Sort
> `ORDER BY id DESC`, cursor chỉ mang `id` (không có `k` như R-03) — `id` tự tăng nên đồng biến
> với `created_at`. `unread_only=true|false` lọc rõ ràng (KHÔNG dùng coerce-boolean của Zod: mọi
> chuỗi non-empty đều thành `true` là bẫy đã biết, `?unread_only=false` phải nghĩa là "mọi thông
> báo" chứ không phải bị hiểu nhầm thành bật lọc).

`POST /v1/me/notifications/:id/read` và `POST /v1/me/notifications/read-all` — hai lệnh GHI của
R-08 (DR D7, xem bảng lệnh §8): đánh dấu đã đọc bằng **một câu `UPDATE` có điều kiện**
(`WHERE id[=:id] AND user_id=:actor AND target_type='user' AND read_at IS NULL`), không
đọc-rồi-ghi. `:id/read` của mình ⇒ `200` (idempotent khi đã đọc trước đó, trả nguyên `read_at` cũ
— không dội `now()` của lần gọi này); không phải của mình hoặc không tồn tại ⇒ `404 NOT_FOUND`,
không phân biệt hai ca (§8b.2 nguyên tắc 2). `read-all` ⇒ `{ updated: n }`, chỉ đụng dòng của actor.

**R-10 `GET /v1/me/tuition-credit`**
```jsonc
{ "balance_amount": "500000.00", "currency": "VND",
  "transactions": [ { "type": "grant_deferral", "amount": "3000000.00",
                      "reason": "Bảo lưu K01", "expires_at": "...", "created_at": "..." } ] }
```

---

#### B. Nội dung khoá học — `/v1/cohorts/*`, `/v1/lessons/*`

| # | Endpoint | Actor | Query params | Authz |
|---|---|---|---|---|
| R-11 | `GET /v1/courses` | public | `limit`, `cursor` | `is_published = TRUE` |
| R-12 | `GET /v1/cohorts` | public / staff | `status?`, `course_id?` | public: chỉ `enrollment_open` |
| R-13 | `GET /v1/cohorts/:id` | public / S / staff | — | tuỳ role (xem dưới) |
| R-14 | `GET /v1/lessons/:id` | S / staff | — | P-STUDENT + released, hoặc P-STAFF |
| R-15 | `GET /v1/lessons/:id/resources` | S / staff | — | như R-14 |

> **DR-web-hoc-vien-v1 D2 (10/09/2026):** phía **học viên**, `lessons/:id` không tự biết học viên
> đang xem ở lớp nào (một lesson dùng chung cho mọi cohort cùng curriculum version), nên gate
> release (dưới) không đủ dữ liệu để áp đúng — thêm `?cohort_id=` sẽ phải dựng lại đúng join mà
> session đã có sẵn. Vì vậy học viên đi qua **R-40** `GET /v1/me/cohort-sessions/:id` (§8b.4 nhóm
> A) thay cho R-14/R-15, KHÔNG dùng `lessons/:id` nguyên văn — hỏi theo session thì cohort,
> enrollment, release và giờ kết thúc đều nằm sẵn trên một dòng. R-14/R-15 dưới đây giữ nguyên
> đặc tả cho **staff** (`P-STAFF`, không cần released) — phần thân actor `S` trong bảng trên chỉ
> còn ý nghĩa lịch sử, route thật cho học viên là R-40.

**R-12/R-13 — hai mức chi tiết theo actor:**

| Actor | Trường được trả |
|---|---|
| Public (trang bán hàng) | `id, code, title, start_date, timezone, status, price, seats_available` |
| Học viên đã ghi danh | thêm `telegram_group_id`, `sessions[]`, `curriculum_version` |
| Staff phụ trách / admin | thêm `capacity`, `enrolled_count`, `revenue_summary` |

> `seats_available = capacity - COUNT(enrollments đang chiếm chỗ)`. Trả về cho public là **có chủ đích** (tạo cảm giác khan hiếm, hỗ trợ quyết định) nhưng `capacity` tuyệt đối thì chỉ staff thấy — đối thủ không cần biết quy mô lớp.

**R-15 `GET /v1/lessons/:id/resources`**
```jsonc
{ "id": 88, "title": "Slide Buổi 1", "resource_type": "slide_pdf",
  "file_size_bytes": 2048000,
  "download_url": "https://r2.../presigned?...", "expires_at": "..." }
```
> `resource_type` giữ nguyên vocabulary DDL: `slide_pdf` | `template_file` | `external_link` (CONTRA-13). Với `external_link` trả `external_url` thay cho `download_url`.
> `download_url` của `slide_pdf` (qua R-40 và `get_lesson`) được ký kèm `response-content-type=application/pdf` + `response-content-disposition=inline; filename="<ASCII>.pdf"` để trình duyệt di động mở xem thay vì tải về; loại khác không có hai tham số này. TTL vẫn 900 giây.

**Gate release (dùng chung R-14, R-15)** — cùng predicate với `INV-RAG-001`:
```sql
JOIN lop_hoc.cohort_sessions cs ON cs.lesson_id = l.id AND cs.cohort_id = :cohort
WHERE l.curriculum_version_id = c.curriculum_version_id   -- khớp đúng version của cohort
  AND cs.release_policy <> 'locked'
  AND cs.released_at IS NOT NULL AND cs.released_at <= now()
```
> Điều kiện `l.curriculum_version_id = c.curriculum_version_id` dễ bị quên nhất. Thiếu nó, học viên K01 đọc được nội dung version mới đang soạn cho K02.

---

#### C. Giảng viên & Mentor — `/v1/staff/*`

| # | Endpoint | Actor | Query params | Authz |
|---|---|---|---|---|
| R-16 | `GET /v1/staff/cohorts` | M,T,AA,SA | `status?`, `limit`, `cursor` | P-STAFF (admin: toàn bộ) |
| R-17 | `GET /v1/staff/cohorts/:id/roster` | M,T,AA,SA | `status?`, `limit`, `cursor` | P-STAFF |
| R-18 | `GET /v1/staff/cohorts/:id/submissions` | M,T,AA,SA | `status?`, `assignment_id?`, `limit`, `cursor` | P-STAFF |
| R-19 | `GET /v1/staff/submissions/:id` | M,T,AA,SA | — | join qua trainer_assignments |
| R-20 | `GET /v1/staff/cohorts/:id/attendance` | M,T,AA,SA | `session_id?` | P-STAFF |
| R-21 | `GET /v1/staff/feedback-templates` | M,T | — | `trainer_id = :actor OR is_shared` |
| R-22 | `GET /v1/staff/cohorts/:id/summary` | M,T,AA,SA | — | P-STAFF |
| **R-39** | `GET /v1/staff/cohorts/:id/sessions` | M,T,AA,SA | `limit`, `cursor` | P-STAFF (admin: toàn bộ) |
| **R-46** | `GET /v1/staff/cohorts/:id/zalo-link-status` | T,AA,SA | — | P-STAFF (admin: toàn bộ; mentor KHÔNG) |

**R-16 `GET /v1/staff/cohorts` — shape mỗi lớp**

| Field | Zod shape |
| --- | --- |
| `id` | `string` |
| `code` | `string` |
| `title` | `string` |
| `status` | `string` |
| `start_date` | `string` |
| `end_date` | `string \| null` |
| `timezone` | `string` |
| `capacity` | `number` |
| `enrolled_count` | `number` |
| `my_role` | `string` |
| `delivery_mode` | `enum(live,self_paced)` |
| `self_paced_pace_days` | `number \| null` |
| `zalo_group_invite_url` | `string \| null \| undefined` |
| `cho_phep_hoi_be_thong` | `boolean \| undefined` |

**R-46 `GET /v1/staff/cohorts/:id/zalo-link-status`** — màn "Đã nhắn Bé Thông x/y" của lớp
(DC-email-vào-học-và-liên-kết-Zalo §3). Quyền: `trainer` được phân đúng lớp (`@CohortScope` +
`CohortResourceGuard`), `academic_admin`, `super_admin`; mentor, trainer lớp khác, student ⇒ `403`.
Một câu SQL: enrollments `status='active'` LEFT JOIN `he_thong.zalo_links` (`unlinked_at IS NULL`)
LEFT JOIN lần gửi email nhắc liên kết gần nhất (`notification_deliveries.sent_at`, dedupe key
`enrollment:{id}:link-reminder:%`, `status='sent'`). Zod strict `zaloLinkStatusResponseSchema`:

```
{ linked_count: int, total: int,
  students: [{ enrollment_id: string, user_id: string, ho_ten: string,
               linked: boolean, linked_at: ISO|null, last_reminder_sent_at: ISO|null }] }
```

Sắp xếp: chưa liên kết trước, rồi `ho_ten`. **Không** trả `zalo_user_id`, email, SĐT.

**R-39 `GET /v1/staff/cohorts/:id/sessions`** — thêm 2026-09-08 (Panda chốt, `SPEC-web-staff.md` §7-Q3).

Mỗi session thêm `staffing = {lead, assistant, technician, missingLead, missingAssistant}`; mỗi role là `{user_id, ho_ten}` hoặc `null`. Cờ thiếu tính từ chính `session_staff`, không suy từ defaults của cohort.

Danh mục trước đó **thiếu** đường cho giảng viên/mentor xem buổi học: R-30
`/v1/admin/cohorts/:id/sessions` chỉ mở cho `AA,SA`, còn nhóm `/v1/staff/*` không có mục nào trả
buổi. Hai phương án bị loại và **lý do**, ghi lại để không ai đề xuất lại:

| Phương án bị loại | Vì sao |
|---|---|
| Nới R-30 cho trainer/mentor | URL ghi `/v1/admin/` mà giảng viên dùng ⇒ đọc nhầm quyền; và một route phải mang **hai** vị từ phạm vi khác nhau (admin toàn bộ · trainer chỉ lớp được phân công) |
| Nhét `sessions[]` vào R-22 summary | Summary phình, **không phân trang được** — lớp nhiều buổi thì response nặng dần mà không có đường cắt |

⚠️ **KHÁC R-03 một điểm sống còn:** R-03 (`/v1/me/cohorts/:id/sessions`) áp `INV-RAG-001` — buổi
chưa `released_at` thì **giấu** `meeting_url` và tên bài. R-39 **KHÔNG giấu**: nhìn thấy buổi chưa
mở chính là việc staff cần làm. Ràng buộc "không lộ tên bài của giáo trình còn lại"
(`SPEC-worker-release-session §2.4`) nhắm vào **học viên**, không nhắm vào staff phụ trách lớp.
Chép `INV-RAG-001` sang đây "cho an toàn" sẽ làm màn staff vô dụng.

**Thêm v4.15.3, 2026-09-11 (D4, Việc 5):** response mỗi buổi có thêm `meeting_recording_id`
(`string | null`) — link recording staff đã dán qua `POST /v1/cohort-sessions/:id/recording`,
đã là video id YouTube 11 ký tự (server tách lúc ghi, không tách lại ở đây). Cùng tinh thần
"R-39 không áp `INV-RAG-001`" ở trên: field này lấy nguyên giá trị thô, không gate theo
`is_released`/`end_time` như `recording.video_id` phía học viên (R-40) — staff cần thấy đã dán
link cho buổi nào để biết buổi nào còn thiếu, kể cả buổi chưa mở.

**Thêm v4.15.4, 2026-09-11 (remediation F-INT-REM2, DR §7 D16, PLAN-web-hoc-vien-F-offline Task
5):** response mỗi buổi có thêm `location` — `{name, address, map_url} | null`, CÙNG cột SQL và
CÙNG hình `CohortSessionLocationDto` với R-03/R-40 (`toLocationDto`, một nguồn duy nhất). Trước
bản này R-39 không trả field này, nên ô sửa địa điểm phía staff (`SessionLocationForm`, §12.1
`SPEC-web-ui-staff.md`) luôn rỗng dù buổi đã có địa điểm — staff không đọc lại được giá trị đang
lưu, chỉ ghi đè mù. Cùng tinh thần "R-39 không áp `INV-RAG-001`" ở trên: field này KHÔNG gate theo
`is_released` (địa điểm vốn đã không qua cổng release ở R-03/R-40, D16 mục 1); chỉ gate theo
P-STAFF sẵn có của R-39 (admin toàn quyền, trainer/mentor chỉ lớp được gán) — không có staff nào
thấy địa điểm của một buổi mà họ không thấy được buổi đó.

**R-17 `GET /v1/staff/cohorts/:id/roster`**
```jsonc
{ "enrollment_id": 88, "status": "active", "enrolled_at": "...",
  "student": { "id": 105, "ho_ten": "Nguyễn Hưng", "email": "hung@example.com",
               "telegram_linked": true },
  "attendance": { "present": 3, "late": 1, "absent": 0, "total_sessions": 4 },
  "submissions": { "passed": 3, "needs_revision": 1, "pending_review": 0, "not_submitted": 1 } }
```
> Hai khối aggregate bắt buộc tính bằng `GROUP BY` gộp, **không** N+1. Lớp 300 học viên × 2 query/người = 600 round-trip cho một lần mở màn hình.
>
> `sdt` **không** nằm trong roster mặc định. Mentor cần gọi điện thì dùng R-19 hoặc màn hình chi tiết — hạn chế bề mặt PII ở danh sách hàng loạt.

**R-18 `GET /v1/staff/cohorts/:id/submissions`** — màn hình "bài chờ chấm", dùng nhiều nhất:
```jsonc
{ "id": 501, "attempt_no": 2, "status": "submitted", "is_late": true,
  "submitted_at": "...",
  "student": { "id": 105, "ho_ten": "Nguyễn Hưng" },
  "assignment": { "id": 21, "title": "BTVN Buổi 1", "max_score": "10.00", "passing_score": "5.00" },
  "has_files": true, "has_external_url": false,
  "previous_review": { "status": "needs_revision", "score": "6.50", "reviewed_at": "..." } }
```
> Danh sách **không** trả `submission_text` (có thể vài nghìn ký tự × 100 bài). Nội dung đầy đủ ở R-19. `has_files` / `has_external_url` là boolean để UI hiện icon.
>
> Mặc định `status=submitted` + `ORDER BY submitted_at ASC` (bài chờ lâu nhất lên đầu) — đây là thứ tự công bằng cho học viên, không phải mới nhất lên đầu.

**R-19 `GET /v1/staff/submissions/:id`** — như R-06 nhưng thêm ngữ cảnh chấm:
```jsonc
{ "...": "toàn bộ field của R-06",
  "student": { "id": 105, "ho_ten": "...", "email": "...", "sdt": "..." },
  "attempt_history": [ { "attempt_no": 1, "status": "needs_revision",
                         "submitted_at": "...", "review_summary": "..." } ],
  "link_access_unverified": false,
  "can_review": true, "cannot_review_reason": null }
```
> `link_access_unverified` = cột cùng tên (migration 032): `true` khi bài nộp bằng link mà hệ thống chưa kiểm được link có mở công khai được không — UI giảng viên hiện nhãn cạnh link bài nộp.
>
> `can_review = false` khi submission đã có review (`uq_review_one_per_submission`) hoặc `status <> 'submitted'`. Trả cờ này để UI disable nút **trước** khi mentor gõ xong nhận xét rồi mới nhận `409` — hai mentor mở cùng một bài là chuyện thường.

**R-22 `GET /v1/staff/cohorts/:id/summary`**
```jsonc
{ "cohort": { "id": 12, "code": "HNCA-K01", "status": "in_progress" },
  "enrollment": { "capacity": 30, "active": 27, "deferred": 1, "withdrawn": 2 },
  "sessions": { "total": 9, "completed": 4, "next_session_at": "..." },
  "submissions": { "pending_review": 5, "overdue_review": 1 },
  "escalations": { "open": 2, "answered_awaiting": 1 },
  "attendance_rate": 0.92 }
```
> `overdue_review` = bài `submitted` quá 48h chưa chấm. Đây là con số quan trọng nhất trên màn hình — nó cho biết mentor có đang bỏ rơi lớp không.

---

#### D. Escalation — `/v1/escalations/*`

| # | Endpoint | Actor | Query params | Authz |
|---|---|---|---|---|
| R-23 | `GET /v1/escalations` | S / M,T,AA,SA | `status?`, `cohort_id?`, `limit`, `cursor` | S: `user_id = :actor`; staff: P-STAFF |
| R-24 | `GET /v1/escalations/:id` | S / staff | — | như trên |
| R-25 | `GET /v1/escalations/:id/messages` | S / staff | `limit`, `cursor` | qua ticket |

**R-24 / R-25**
```jsonc
// R-24
{ "id": 77, "status": "answered", "question": "...", "reason": "...",
  "context_summary": "...", "reopen_count": 1,
  "created_at": "...", "answered_at": "...", "closed_at": null, "close_reason": null,
  "cohort": { "id": 12, "code": "HNCA-K01" },
  "assigned_to": { "id": 9, "ho_ten": "Mentor A" },
  "latest_answer": { "message_text": "...", "sender_type": "mentor", "created_at": "..." },
  "message_count": 4,
  "can_reopen": true, "reopen_deadline": "2026-08-22T10:00:00.000Z" }
```
```jsonc
// R-25 — nguồn sự thật duy nhất cho mọi câu trả lời (CONTRA-03)
{ "id": 900, "sender_type": "mentor", "message_text": "...",
  "sender": { "ho_ten": "Mentor A" },      // null khi sender_type = 'bot' | 'system'
  "attachments": [ { "file_name": "...", "download_url": "...", "expires_at": "..." } ],
  "created_at": "..." }
```
> `latest_answer` ở R-24 lấy bằng `ORDER BY created_at DESC LIMIT 1` trên `escalation_messages` với `sender_type <> 'student'` — **không** có cột cache. Cột `answer_text` đã bị xoá ở v4.8; nếu thấy code đọc nó thì đó là tàn dư v4.7.
>
> `reopen_deadline = answered_at + 48h`, `can_reopen = (status='answered' AND now() < deadline)`. Trả sẵn để UI không phải tự tính lệch múi giờ.
>
> R-25 sort **ASC** (hội thoại đọc từ trên xuống), khác với mọi list khác sort DESC. Cursor dùng `id > :cursor_id`.

---

#### E. Quản trị học vụ — `academic_admin`

| # | Endpoint | Actor | Query params |
|---|---|---|---|
| R-26 | `GET /v1/admin/courses` | AA,SA | `limit`, `cursor` |
| R-27 | `GET /v1/admin/curriculum-versions` | AA,SA | `course_id?`, `status?` |
| R-28 | `GET /v1/admin/curriculum-versions/:id` | AA,SA | — |
| R-29 | `GET /v1/admin/cohorts` | AA,SA | `status?`, `course_id?`, `limit`, `cursor` |
| R-30 | `GET /v1/admin/cohorts/:id/sessions` | AA,SA | — |
| R-31 | `GET /v1/admin/forms/:id/responses` | AA,SA | `limit`, `cursor` |
| R-48 | `GET /v1/cohorts/:id/hoc-bu` | AA,SA | — |
| R-49 | `GET /v1/cohorts/:id/hoc-bu/buoi-bu` | AA,SA | `buoi_goc_id` (bắt buộc) |
| R-50 | `GET /v1/cohorts/:id/hoc-bu/goi-y` | AA,SA | — |
| R-51 | `GET /v1/admin/learners-without-class` | AA,SA | `limit` (1..100, mặc định 50), `cursor` |
| R-52 | `GET /v1/admin/learner-hub-counts` | AA,SA | — |

**R-51 `GET /v1/admin/learners-without-class`** (`docs/spec/SPEC-gan-lop.md`) — danh sách học viên chưa có lớp, cùng một định nghĩa với khối "Cần chú ý" của `GET /v1/admin/overview` (một vị từ SQL dùng chung `LEARNER_WITHOUT_CLASS_PREDICATE`: role `student` và không có ghi danh `pending`/`active`). Envelope `{ success, next_cursor, data }`, cursor theo `u.id` tăng dần. Mỗi dòng `{ user_id, ho_ten, email, sdt, last_enrollment: { cohort_id, cohort_code, status } | null }`; `last_enrollment` là ghi danh mới nhất (`enrolled_at DESC, id DESC`) bất kể trạng thái, `null` khi chưa từng có.

**R-52 `GET /v1/admin/learner-hub-counts` — số việc đang chờ trên các thẻ của `/quan-tri/hoc-vien`** (envelope `{ success, data }`, `Cache-Control: private, no-store`, chỉ đọc). Mỗi số lấy từ đúng hàm của trang đích: `website_orders_needs_review` = `countNeedsReview` (đơn `trang_thai = 'needs_review'`, cùng số với `GET /v1/admin/website-orders/summary` và tab mặc định của `/quan-tri/don-website`); `learners_without_class` = `countLearnersWithoutClass` (vị từ `LEARNER_WITHOUT_CLASS_PREDICATE` của R-51); `zalo_link_requests_pending` = số dòng của `GET /v1/admin/zalo-link-requests?status=pending` (danh sách đó không phân trang). Một nguồn lỗi ⇒ cả lời gọi lỗi, không trả 0 thay cho số chưa đếm được.

| Field | Zod shape |
| --- | --- |
| `website_orders_needs_review` | `number` |
| `learners_without_class` | `number` |
| `zalo_link_requests_pending` | `number` |

**R-28** trả cây đầy đủ: `lessons[]` → `assignment`, `resources[]`. Có `is_editable` (= `status='draft'`) để UI khoá form thay vì để admin sửa xong mới nhận `409` (INV-002).

**R-26** là route duy nhất của `GET /v1/admin/courses` (`.ai/DR-programs-va-mcp.md` D5). Mỗi dòng: `id`, `slug`, `title`, `description`, `thumbnailKey`, `thumbnailUrl` (presigned GET R2 TTL 900 giây; `null` khi chưa có ảnh bìa hoặc key không thuộc `course-thumbnails/<id>/` của chính khoá), `programId` (có thể `null`), `sortOrder`, `isPublished`, `createdAt`, `updatedAt`, `hien_tren_danh_muc` (course hiện trên trang "Khóa học" của học viên), `open_cohorts` (số lớp `enrollment_open`/`upcoming`) và `cohorts` — mọi lớp của course (mọi trạng thái, theo `start_date` rồi `id`), mỗi lớp `{ id, code, title, status, delivery_mode, capacity, enrolled_count }`; `enrolled_count` là số chỗ đã chiếm theo INV-006 (ghi danh `active`/`suspended` + giữ chỗ `pending_payment`/`partially_paid` còn hạn), cùng định nghĩa enrollment dùng khi kiểm sĩ số. Lớp và số chỗ lấy một query mỗi loại cho cả trang. MCP `list_courses` trả cùng dạng dòng. Cursor theo `id` tăng dần; `limit` mặc định 20, tối đa 100; envelope có `next_cursor`. Thẻ "Khóa học" của `/quan-tri` đi hết cursor. Công tắc cờ là `PATCH /v1/admin/courses/:id/danh-muc` (`.ai/DC-khoa-hoc-danh-muc.md`). Ảnh bìa chỉ ghi qua `POST /v1/admin/courses/:id/anh-bia/upload-url` → `PUT /v1/admin/courses/:id/anh-bia`, gỡ bằng `DELETE` cùng đường dẫn; `POST /v1/courses` không nhận `thumbnailKey`.

**R-48 `GET /v1/cohorts/:id/hoc-bu` — nợ buổi của lớp** (`:id` là lớp GỐC; `data.no_buoi` là mảng, mỗi dòng một học viên × một buổi đã kết thúc mà chính họ chưa `present\|late`, ghi danh `active\|completed`; sắp theo họ tên, ghi danh, thứ tự buổi)

| Field | Zod shape |
| --- | --- |
| `enrollment_id` | `string` |
| `ho_ten` | `string` |
| `email` | `string` |
| `buoi_goc.id` | `string` |
| `buoi_goc.so_thu_tu` | `number` |
| `buoi_goc.ten_buoi` | `string` |
| `buoi_goc.ngay` | `string` |
| `trang_thai` | `enum(chua_xep,da_xep,da_hoc,vang_buoi_bu,buoi_bu_bi_huy)` |
| `hoc_bu` | `object \| null` |
| `hoc_bu.id` | `string` |
| `hoc_bu.buoi_bu_id` | `string` |
| `hoc_bu.lop_id` | `string` |
| `hoc_bu.ten_lop` | `string` |
| `hoc_bu.timezone` | `string` |
| `hoc_bu.ngay` | `string` |

`hoc_bu` là lịch `da_xep` hiện hành (`null` khi `chua_xep`); `hoc_bu.timezone` là múi giờ của lớp chứa buổi bù.

**R-49 `GET /v1/cohorts/:id/hoc-bu/buoi-bu?buoi_goc_id=` — buổi có thể chọn để học bù** (`data.buoi` là mảng: buổi chưa huỷ, còn ở tương lai, của lớp KHÁC cùng khoá, lớp chưa `archived`; `goi_y` đứng trước, rồi theo giờ. `buoi_goc_id` không thuộc lớp `:id` ⇒ `404 SESSION_NOT_FOUND`, thiếu hoặc sai dạng ⇒ `400 VALIDATION_FAILED`)

| Field | Zod shape |
| --- | --- |
| `id` | `string` |
| `lop_id` | `string` |
| `ten_lop` | `string` |
| `timezone` | `string` |
| `ngay` | `string` |
| `thoi_luong_phut` | `number` |
| `so_thu_tu` | `number` |
| `ten_buoi` | `string` |
| `goi_y` | `boolean` |

`goi_y = true` chỉ khi buổi khớp CẢ `order_index` lẫn `title` của bài ở buổi vắng (khớp một vế không đủ). `timezone` là múi giờ của lớp chứa buổi bù.

**R-50 `GET /v1/cohorts/:id/hoc-bu/goi-y` — gợi ý trên lớp sau** (`:id` là lớp có buổi sắp tới; `data.buoi` là mảng, mỗi phần tử một buổi chưa huỷ còn ở tương lai của lớp `:id` mà học viên các lớp khác cùng khoá đang nợ buổi cùng `order_index` bài và chưa có lịch `da_xep`)

| Field | Zod shape |
| --- | --- |
| `buoi_id` | `string` |
| `so_thu_tu` | `number` |
| `so_hoc_vien` | `number` |
| `hoc_vien[].enrollment_id` | `string` |
| `hoc_vien[].ho_ten` | `string` |
| `hoc_vien[].lop_id` | `string` |
| `hoc_vien[].ten_lop` | `string` |
| `hoc_vien[].buoi_goc_id` | `string` |

R-48/R-49/R-50 chỉ cho `academic_admin`/`super_admin` (giảng viên và học viên ⇒ `403`, chưa đăng nhập ⇒ `401`).

**R-44 `GET /v1/admin/programs`** và **R-45 `GET /v1/admin/programs/:id/courses`** chỉ cho AA,SA. R-44 trả danh sách program; R-45 trả course của đúng program, theo `(sort_order, id)` tăng dần, và `404 NOT_FOUND` nếu program không tồn tại.

**`POST /v1/programs`** chỉ cho AA. Body `{ slug, title, description? }`; `slug` là kebab-case 1..120, `title` là chuỗi trim 1..200, `description` là chuỗi trim 1..5000 hoặc `null`. Trường `isPublished` không nhận từ client; program mới dùng default DB `true`.

**R-31 — điểm nhạy cảm nhất của nhóm này:**
```jsonc
{ "response_id": 1200, "submitted_at": "...",
  "respondent": null,                        // LUÔN null khi response_mode='anonymous_to_staff'
  "answers": [ { "question_id": 55, "label": "Bạn đánh giá buổi học?",
                 "question_type": "rating_5", "number_value": 4 } ] }
```
> Khi `form_assignments.response_mode = 'anonymous_to_staff'`, `respondent` **luôn** `null` — kể cả với `super_admin`. Không có cờ nào bật lộ danh tính.
>
> Query **cấm** join `form_participations` (bảng biết ai đã nộp) với `form_responses` (bảng biết nộp gì). Hai bảng cố ý tách rời; join lại là phá vỡ lời hứa ẩn danh với học viên. Muốn biết ai chưa nộp thì query `form_participations` **riêng**, không kèm câu trả lời.

---

#### F. Tài chính — `finance_admin`

Theo §7, `mentor` / `trainer` / `academic_admin` nhận **`403`** ở toàn bộ nhóm này.

| # | Endpoint | Actor | Query params |
|---|---|---|---|
| R-32 | `GET /v1/finance/orders` | FA,SA | `status?`, `cohort_id?`, `from?`, `to?`, `limit`, `cursor` |
| R-33 | `GET /v1/finance/orders/:id` | FA,SA | — |
| R-34 | `GET /v1/finance/payments` | FA,SA | `connection_id?`, `from?`, `to?`, `limit`, `cursor` |
| R-35 | `GET /v1/finance/reconciliation-cases` | FA,SA | `status?`, `case_type?`, `limit`, `cursor` |
| R-36 | `GET /v1/finance/refunds` | FA,SA | `status?`, `limit`, `cursor` |
| R-37 | `GET /v1/finance/cohorts/:id/revenue` | FA,SA | — |

**R-33 `GET /v1/finance/orders/:id`** — dựng lại toàn bộ dòng tiền của một đơn:
```jsonc
{ "...": "field của R-07",
  "customer": { "user_id": 105, "ho_ten": "...", "email": "...", "sdt": "..." },
  "attempts": [ { "id": 70, "connection_code": "sepay_prod_vcb", "payment_code": "HNCA7F4A92BC",
                  "expected_amount": "2700000.00", "status": "succeeded", "created_at": "..." } ],
  "allocations": [ { "id": 90, "allocated_amount": "2700000.00", "match_method": "payment_code",
                     "status": "active", "created_at": "...",
                     "payment": { "id": 300, "amount": "2700000.00",
                                  "bank_reference": "FT2609...", "account_number": "****1234",
                                  "transaction_at": "...", "ingest_source": "webhook" } } ],
  "total_allocated": "2700000.00", "balance_due": "0.00",
  "enrollment": { "id": 88, "status": "active" },
  "refunds": [], "reconciliation_cases": [] }
```
> Đây là màn hình để trả lời câu hỏi *"tiền của học viên này đi đâu"*. Nó phải hiển thị đủ **cả** `allocations` **lẫn** `reconciliation_cases` — một đơn có case mở nghĩa là có tiền chưa được xử lý trọn vẹn.
>
> `balance_due = final_amount - total_allocated`. Âm nghĩa là thừa tiền (phải có case `overpayment` tương ứng).

**R-35 `GET /v1/finance/reconciliation-cases`** — mặc định `status=open`, sort `created_at ASC`:
```jsonc
{ "id": 12, "case_type": "late_payment_capacity_full", "status": "open",
  "created_at": "...", "age_hours": 26,
  "payment": { "id": 300, "amount": "2700000.00", "transaction_at": "...",
               "raw_description": "NGUYEN HUNG HNCA7F4A92BC" },
  "order": { "id": 44, "order_code": "HNCA-2026-000123", "status": "paid" },
  "metadata": { "...": "từ metadata_json" },
  "suggested_action": "refund_or_transfer" }
```
> `age_hours` và sort ASC là có chủ đích: case ở đây là **tiền thật của học viên thật đang kẹt**. Case cũ nhất phải nổi lên đầu, không phải case mới nhất.
>
> `suggested_action` suy ra từ `case_type` (bảng tra cứu tĩnh trong code, không lưu DB): `late_payment_capacity_full` → `refund_or_transfer`; `overpayment` → `refund_difference`; `underpayment` → `request_additional_payment`; `unmatched_payment` / `ambiguous_transaction_match` → `manual_match`. Đây là **gợi ý**, không phải hành động tự động.

**R-37 `GET /v1/finance/cohorts/:id/revenue`**
```jsonc
{ "cohort": { "id": 12, "code": "HNCA-K01" },
  "orders": { "total": 30, "paid": 27, "pending_payment": 2, "expired": 1, "refunded": 0 },
  "revenue": { "gross": "81000000.00", "refunded": "0.00", "net": "81000000.00",
               "pending": "5400000.00", "currency": "VND" },
  "unallocated_payments_count": 1 }
```
> `gross` tính từ `SUM(payment_allocations.allocated_amount) WHERE status='active'` — **không** phải `SUM(orders.final_amount) WHERE status='paid'`. Order có thể `paid` do admin sửa tay; sổ cái allocation mới là tiền thật về tài khoản.

---

#### G. Audit — `super_admin`

| # | Endpoint | Actor | Query params |
|---|---|---|---|
| R-38 | `GET /v1/admin/audit-logs` | SA (FA: chỉ resource tài chính) | `resource_type?`, `resource_id?`, `actor_id?`, `kenh?` (`web`/`bot`/`zalo`/`mcp`/`worker`/`website`), `from?`, `to?`, `limit`, `cursor` |

> §7 cho `finance_admin` xem "Audit Tài chính": khi actor là FA, thêm predicate `resource_type IN ('order','payment','payment_allocation','refund','tuition_credit','enrollment')`. `before_state` / `after_state` phải qua cùng hàm redact với logger trước khi trả về.
>
> **Sửa 2026-08-28 (đồng bộ với `08. SPEC-security.md` §7.5, sửa 2026-08-27):** thêm `'enrollment'`
> vào whitelist — `refundEnrollment`/`deferEnrollment` (lô 3b, §7.3) ghi `resource_type='enrollment'`
> (khớp tập đóng `AUDIT_RESOURCE_TYPES` đã freeze ở lô 3a, không có `'refund'`/`'payment'`/
> `'tuition_credit'` rời). Bản gốc dòng này (5 giá trị, thiếu `'enrollment'`) sẽ khiến `finance_admin`
> đọc thiếu đúng 2 loại audit record refund/defer — xem chi tiết ở `08. SPEC-security.md` §7.5.

---

### 8b.5. Chống N+1 (bắt buộc)

Ba endpoint dưới đây là nơi N+1 chắc chắn xuất hiện nếu viết ngây thơ. Repository **bắt buộc** dùng một query gộp:

| Endpoint | Cách sai (N+1) | Cách đúng |
|---|---|---|
| R-02 `/me/enrollments` | Mỗi enrollment một query đếm progress | `LEFT JOIN LATERAL` hoặc CTE `GROUP BY enrollment_id` một lần |
| R-17 roster | Mỗi học viên hai query (attendance + submissions) | Hai CTE `GROUP BY enrollment_id`, join vào danh sách |
| R-18 submissions | Mỗi bài một query lấy review trước đó | `LEFT JOIN LATERAL (... ORDER BY attempt_no DESC LIMIT 1)` |

Acceptance test bắt buộc đo **số query thực tế** (`pg_stat_statements` hoặc query counter trong test harness), không chỉ đo thời gian phản hồi — với 30 bản ghi test thì N+1 vẫn "đủ nhanh" nhưng sẽ sập ở lớp 300 người.

---

### 8b.6. Ma Trận Kiểm Thử Nghiệm Thu

| ID | Kịch bản | Kỳ vọng |
|---|---|---|
| `READ-AUTH-01` | Học viên A gọi R-06 với `assignment_id` của lớp B | `404 ASSIGNMENT_NOT_FOUND`, không rò rỉ sự tồn tại của bài (sửa từ `403 NOT_ENROLLED` — PLAN-web-hoc-vien-A-api Việc 2, xem ghi chú tại R-06) |
| `READ-AUTH-02` | Mentor gọi R-18 với cohort không phụ trách | `403 NOT_ASSIGNED` |
| `READ-AUTH-03` | Mentor gọi bất kỳ endpoint nhóm F | `403 FORBIDDEN` |
| `READ-AUTH-04` | `academic_admin` gọi R-34 | `403 FORBIDDEN` (§7) |
| `READ-AUTH-05` | Học viên gọi R-23 → chỉ thấy ticket của chính mình | 0 ticket của người khác |
| `READ-REL-01` | R-14 với lesson thuộc curriculum_version khác của cohort | `403 LOCKED_CURRICULUM_ACCESS` |
| `READ-REL-02` | R-03 với buổi chưa release | Buổi vẫn hiện, `meeting_url` = `meeting_passcode` = `meeting_provider` = `null`, resources rỗng |
| `READ-REL-03` | R-05 với assignment của buổi chưa release | Không xuất hiện trong danh sách |
| `READ-ANON-01` | R-31 trên form `anonymous_to_staff` bằng `super_admin` | `respondent = null` toàn bộ |
| `READ-ANON-02` | Kiểm SQL của R-31 | Không join `form_participations` |
| `READ-LEAK-01` | Quét mọi response của 38 endpoint | Không field nào thuộc §8b.3 |
| `READ-LEAK-02` | R-06 / R-15 | Trả `download_url` presigned, không `storage_key` |
| `READ-PAGE-01` | Phân trang qua 3 trang, chèn bản ghi mới giữa chừng | Không lặp, không mất bản ghi |
| `READ-PAGE-02` | `limit=500` | Kẹp về 100, không lỗi |
| `READ-PAGE-03` | `cursor` rác | `400 VALIDATION_FAILED`, không 500 |
| `READ-PAGE-04` | Param filter lạ (`?foo=bar`) | `400 VALIDATION_FAILED` |
| `READ-N1-01` | R-17 với 300 học viên | Số query ≤ 4, không phụ thuộc số học viên |
| `READ-N1-02` | R-02 với học viên có 2 enrollment | Số query ≤ 3 |
| `READ-MONEY-01` | Mọi field tiền | Kiểu **string**, không phải number |
| `READ-MONEY-02` | R-37 `gross` | Tính từ `payment_allocations`, không từ `orders.final_amount` |
| `READ-TZ-01` | Mọi timestamp | ISO-8601 UTC kết thúc bằng `Z` |
| `READ-ESC-01` | R-24 sau khi mentor trả lời 2 lượt | `latest_answer` là lượt thứ 2 |
| `READ-ESC-02` | Kiểm code R-24 | Không đọc cột `answer_text` (đã xoá ở v4.8) |
| `READ-CACHE-01` | Mọi endpoint trừ R-11/R-12 public | `Cache-Control: private, no-store` |

---

### 8b.7. Điều Chưa Freeze (cố ý)

Ba thứ dưới đây **chưa** thuộc read-model v4.8 và agent không được tự thêm:

1. **Search / full-text.** Chưa có yêu cầu sản phẩm. Thêm `?q=` sẽ kéo theo quyết định về index GIN, ranking, và phân quyền trên kết quả tìm kiếm — cần spec riêng.
2. **Export CSV/Excel.** Cần quyết định về giới hạn dung lượng, sinh bất đồng bộ, và audit ai đã export dữ liệu học viên.
3. **Realtime (SSE/WebSocket).** Màn hình "bài chờ chấm" polling 30s là đủ ở scale hiện tại. Realtime cần spec riêng về auth cho long-lived connection.

Cần một trong ba thứ này → dừng, báo blocker, không tự thiết kế.


## 9. Tầng Tin Cậy, Concurrency & Dual-Worker System (Inbox + Outbox)

```sql
-- 1. Payment Inbox Worker: Claim Lease (Visibility Timeout Pattern)
BEGIN;
SELECT id, connection_id, provider_event_key, payload_json, raw_body
FROM dang_ky.payment_provider_events
WHERE processing_status IN ('received', 'processing')
  AND next_attempt_at <= now()
ORDER BY id
FOR UPDATE SKIP LOCKED
LIMIT 50;

UPDATE dang_ky.payment_provider_events
SET processing_status = 'processing',
    processing_started_at = now(),
    next_attempt_at = now() + INTERVAL '5 minutes'
WHERE id = ANY($claimed_ids);
COMMIT;

-- 2. Domain Outbox Worker (Phát tán sự kiện Đa Kênh)
SELECT id, event_id, event_type, aggregate_type, aggregate_id, payload_json, correlation_id
FROM he_thong.outbox_events
WHERE published_at IS NULL
  AND next_attempt_at <= now()
ORDER BY id
FOR UPDATE SKIP LOCKED
LIMIT 100;
```

---

## 10. Tiêu Chuẩn Phi Chức Năng (NFR) & Vận Hành (SLA)

* **Hiệu năng API:** P95 Response Time $< 300\text{ms}$ (thông thường), $< 1000\text{ms}$ (dashboard/aggregations). Webhook Fast-ACK $< 100\text{ms}$.
* **Availability Target:** $99.9\%$ Uptime.
* **Backup & DR:** Snapshot PostgreSQL hàng ngày. RPO $\le 24\text{h}$, RTO $\le 4\text{h}$.
* **Timezone Standard:** Mọi record lưu UTC (`TIMESTAMPTZ`). UI luôn hiển thị theo `cohort.timezone` (mặc định `'Asia/Ho_Chi_Minh'`).
* **Format Lỗi Cấu Trúc:**
  ```json
  {
    "error": {
      "code": "PAYMENT_AMOUNT_MISMATCH",
      "message": "Số tiền chuyển khoản (2.900.000đ) không khớp với giá trị đơn hàng (3.000.000đ).",
      "status": 400,
      "details": { "expected": 3000000, "received": 2900000 }
    }
  }
  ```

### Vận hành thủ công — script tạo lớp thường trực (tự học)

D15 (DR §7): `POST /v1/cohorts` cố ý KHÔNG có `deliveryMode`/pace field — tạo một cohort
`delivery_mode='self_paced'` đúng mô hình D15 (mở hết bài ngay, hạn mềm theo nhịp) hiện chỉ có
MỘT đường: `db/create-self-paced-cohort.mjs` (Node, `pg`), chạy tay cho tới khi có wizard staff
(lát C ngoài tầm).

* **Mục đích:** insert MỘT `cohorts` row (`delivery_mode='self_paced'`) + MỘT `cohort_sessions`
  row / lesson của `curriculum_version` đích, tất cả `release_policy='manual_open'` +
  `released_at=now()` (mở hết ngay khi kích hoạt).
* **Tham số:** `--curriculum-version-id` (bắt buộc, phải `published`), `--code` (bắt buộc, duy
  nhất), `--title` (bắt buộc), `--start-date` (mặc định hôm nay theo giờ Asia/Ho_Chi_Minh),
  `--pace-days` (rỗng hoặc `0` ⇒ không hạn — lưu `NULL`, KHÔNG BAO GIỜ lưu `0`; số nguyên dương
  ⇒ hạn mềm ngày đó), `--capacity` (mặc định 100000), `--timezone` (mặc định
  `Asia/Ho_Chi_Minh`), `--yes` (bắt buộc để ghi thật — không có cờ này chỉ đọc DB và in kế hoạch,
  không ghi gì).
* **Ví dụ (ghi thật):**
  ```
  DATABASE_URL=postgresql://user:pass@host:5432/hnca \
    node db/create-self-paced-cohort.mjs \
      --curriculum-version-id 42 --code SELF-PACED-01 --title "Khoá X (tự học)" \
      --pace-days 14 --yes
  ```
* **Chỉ chạy với `DATABASE_URL` tường minh trên dòng lệnh** — script KHÔNG BAO GIỜ đọc
  `.env`/`--env-file` (`/.env` và `apps/api/.env` có thể trỏ DB production). Luôn in rõ
  host/tên DB đích trước khi làm bất cứ điều gì; ghi thật đòi `--yes`, một transaction cho cả
  cohort lẫn toàn bộ session — lỗi ở bất kỳ bước nào (kể cả `--code` trùng) ROLLBACK, không để
  lại ghi dở dang.

---

## 11. Ma Trận Kiểm Thử Nghiệm Thu (Acceptance Test Matrix)

### Nhóm SEP (SePay Integration & Security)
* **`SEP-01` (HMAC Valid Webhook Fast ACK):** Sandbox webhook gửi đúng HMAC SHA-256 raw bytes ➔ Return HTTP 200 `{"success": true}` trong $<100\text{ms}$, event được đưa vào Inbox.
* **`SEP-02` (HMAC Tampered Body):** Thay đổi 1 ký tự trong body ➔ Bị từ chối ngay lập tức với HTTP 401 Unauthorized.
* **`SEP-03` (Replay Attack):** Timestamp gửi lệch quá 300 giây ➔ Return HTTP 401 Unauthorized.
* **`SEP-04` (Webhook Deduplication):** Gửi cùng `payload.id` 10 lần liên tiếp ➔ Đúng 1 record Event trong Inbox, đúng 1 Payment, đúng 1 Enrollment, return 200 `{"success": true}`.
* **`SEP-05` (Wrong Receiving Account):** Webhook đúng HMAC nhưng `accountNumber` không thuộc HNCA ➔ Ghi vết audit, processing_status = 'ignored', không tạo Enrollment.
* **`SEP-06` (No Payment Code):** `code = null` ➔ Ghi nhận Payment `unmatched`, tạo `payment_reconciliation_cases(case_type = 'unmatched_payment')`.
* **`SEP-07` (Cumulative Underpayment):** Đơn 3tr, chuyển lần 1 được 2tr ➔ Đơn chuyển `partially_paid`. Chuyển lần 2 được 1tr ➔ Đơn chuyển `paid` và tạo Enrollment.
* **`SEP-08` (Reconciliation Recovery & Multi-ID Dedupe):** Webhook ID `92704` gửi trước, sau đó SePay API v2 Reconciliation quét UUID `a1b2c3d4...` cho cùng 1 giao dịch ➔ Không tạo duplicate Payment nhờ bảng `payment_provider_identifiers`.
* **`SEP-09` (Rate-Limit 429 Handling):** SePay API v2 trả về 429 ➔ Client tự động đọc `Retry-After` và retry an toàn.
* **`SEP-10` (Late Payment Capacity Overflow):** Order hết hạn 30m, slot đã bị người khác mua hết ➔ Ghi nhận Payment, không tạo Allocation/Enrollment, tạo `payment_reconciliation_cases(case_type = 'late_payment_capacity_full')`.

### Nhóm PAY (Multi-Provider Commercial & Policy)
* **`PAY-06` (Cross-Provider Double Payment):** Cùng 1 Order 3tr nhận được cả SePay 3tr và Stripe 3tr ➔ Kết quả: 2 records Payment bất biến, đúng 3tr được Allocate cho Order, đúng 1 Enrollment được tạo, 3tr còn lại ở trạng thái Unallocated/Excess và tạo `payment_reconciliation_cases(case_type = 'overpayment')`.

### Nhóm CUR & SCH (Curriculum & Reschedule)
* **`CUR-01` (Published Immutability):** Cố tình gửi lệnh sửa Title của Lesson thuộc Curriculum đã `published` ➔ Bị từ chối với lỗi `403 CURRICULUM_LOCKED`.
* **`CUR-02` (Version Independence):** Clone `v1` sang `v2`, cập nhật slide mới ở `v2` ➔ Học viên thuộc Cohort K01 (trỏ vào `v1`) vẫn xem đúng slide cũ.
* **`SCH-01` (Reschedule Audit & Notification):** Dời Buổi 3 sang ngày mới ➔ `calendar_sequence` tăng thêm 1, thông báo cũ bị hủy, thông báo mới phát sinh chính xác.

### Nhóm SUB, REF & CREDIT (Submissions & Policy)
* **`SUB-01` (Attempt Isolation):** Học viên nộp bài lần 2 sau khi nhận feedback `needs_revision` ➔ Lịch sử nộp và feedback lần 1 vẫn được bảo toàn nguyên vẹn dưới Attempt 1, bài mới lưu ở Attempt 2.
* **`REF-01` (Full Refund Guarantee):** Gửi yêu cầu hoàn tiền trước khi Buổi 3 bắt đầu ➔ Hoàn 100%, thu hồi quyền LMS, ghi nhận vào `dang_ky.refunds(refund_type = 'full_refund_guarantee')`, cấm tái sử dụng chính sách lần 2.
* **`CREDIT-01` (Tuition Credit Ledger Authority):** Grant +3tr, Redeem -2.5tr ➔ Kết quả: `SUM(transactions.amount) = 500k`, `cached balance_amount = 500k`.
