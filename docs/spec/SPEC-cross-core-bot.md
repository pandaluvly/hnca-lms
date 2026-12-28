# SPEC-cross-core-bot — HNCA Core Integration Contract Specification

> **Bản Đặc Tả Hợp Đồng Tích Hợp Đa Hệ Thống (Cross-System Integration Contract Specification)**  
> **Dự án:** Hưng Nghiệp Cùng AI (HNCA Platform)  
> **Phiên bản:** v3.5 (Official Freeze / Canonical Contract — Ownership & Worker-Plane Reconciliation) — 22/08/2026  
> *Thay đổi v3.3 → v3.4 (22/08/2026): đóng `CONTRA-07`/`CONTRA-08` — thêm event `file.uploaded` (§4.2, 25 sự kiện) + bảng `he_thong.file_uploads` vào Ownership Matrix (§2). Panda duyệt: bảng riêng (không tái dùng `lop_hoc.upload_intents`, bảng đó gắn cứng BTVN).*  
> *Thay đổi v3.4 → v3.5 (22/08/2026): đóng `CONTRA-19` (phát hiện khi viết `08. SPEC-security.md`) — §7.1 "Công thức băm Canonical Request Hash" là văn bản tồn dư (stale) từ trước Reconciliation Freeze 20/08, không khớp công thức 8-thành-phần mà `04. SPEC-api-v2.5.md §9.1` và `SPEC-bot.md §3.1` đã đồng thuận và tự nhận là trích dẫn nguyên văn từ đây. Panda duyệt: công thức 8-thành-phần (có `CanonicalPathParams` + tách riêng `TelegramUserId`/`TelegramChatId`/`MessageThreadId`) thắng — đây là bản đã dùng thật trong code B-series hiện tại. Đồng thời sửa luôn mã lỗi đi kèm (`422 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH` → `409 IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD`, khớp `SPEC-api §9.2`) vì cùng nằm trong đoạn tồn dư đó.*  
> **Tài liệu tham chiếu cơ sở:** `SPEC-web.md` (v4.8 Gold Standard), `SPEC-bot.md` (v4.0 Gold Standard)  
> **Mục tiêu:** Là **Nguồn Sự Thật Duy Nhất (Single Source of Truth)** về ranh giới kiến trúc, phân định quyền sở hữu dữ liệu, hợp đồng API, danh mục sự kiện, máy trạng thái, giao thức tin cậy, và phân làn hạ tầng giữa:
> - `hnca-web` (Web Client / Dashboard / Portal)
> - `hnca-api` (Core Monolith & Security Authority)
> - `hnca-worker` (Background Job & Outbox/Inbox Processing Engine)
> - `hnca-bot` (Telegram AI Assistant — Bé Thông)
> - `Telegram Bot API` (Giao tiếp nhóm lớp & học viên)
> - `n8n` (Tự động hóa quy trình ngoại vi — Future SPEC-n8n.md)

### Changelog v3.2 → v3.3 (Reconciliation Freeze)

| # | Thay đổi | Lý do | Giải quyết |
|---|---|---|---|
| 1 | **Xoá hoàn toàn §3.2 (6 endpoint HTTP `/v1/worker/*`)**. Worker là DB-native processor duy nhất. | §3.2 mâu thuẫn trực tiếp với §1.1 ("Full Read/Write trực tiếp PostgreSQL qua `FOR UPDATE SKIP LOCKED`") và `SPEC-worker §15` ("cấm gọi API để mutate database"). Claim qua HTTP phá vỡ tính atomic của claim+process+commit. | `A-01` / `CONTRA-16` |
| 2 | **§1.2 Ma trận phụ thuộc:** `hnca-worker → hnca-api` đổi từ ✅ sang ❌. | Hệ quả của (1). Worker không gọi API. | `A-01` |
| 3 | **§2 Ownership:** cấp `Write Access` cho `hnca-worker` trên `lop_hoc.enrollments`, `dang_ky.orders`, `he_thong.notifications`, `ho_tro.escalation_tickets`, `ho_tro.telegram_escalation_threads`. | Worker *đã* được giao các trách nhiệm này ở §1.1 và Event Catalog (payment→enrollment, `order.paid`, notification fanout, 48h auto-close, staff_message_id mapping) nhưng bảng ownership lại cấm ghi. | `A-02` / `CONTRA-05` |
| 4 | **§2 Ownership:** gỡ `hnca-bot` khỏi `Write Access` của `lop_hoc.telegram_join_requests`. | Vi phạm trực tiếp Rule 2 "Zero Database Coupling" (§1.2) và "ZERO DB ACCESS" (§1.1). Bot ghi gián tiếp qua API-BOT-07. | `A-03` |
| 5 | **§2 Ownership:** thay `lop_hoc.form_templates` (không tồn tại) bằng `forms`, `form_versions`, `form_assignments`. | Vocabulary drift so với `SPEC-web §3.6` DDL thật. | `D-04` |
| 6 | **§2.3 mới:** Consumer Registry — freeze enum `consumer_name`. | `consumer_processed_events` dùng `UNIQUE(consumer_name, event_id)` làm dedupe primitive tối cao nhưng danh sách hợp lệ chưa bao giờ được đóng băng. Sai tên = dedupe vô hiệu = gửi trùng cho học viên. | `W-02` |
| 7 | **§3.3 mở rộng:** freeze chuỗi ký HMAC cho n8n webhook + timestamp window + replay defense. | Header `X-HNCA-Signature` tồn tại nhưng không nói ký cái gì → n8n không verify được. | `W-07` |
| 8 | **§7.3 viết lại:** Retry Matrix theo từng pipeline, thay cho một lịch retry duy nhất. | Cross-core cũ (1m/5m/15m/1h/6h) mâu thuẫn với Operational Freeze (base 5s, max 15m, 5 attempts) và với `SPEC-bot §6.1`. | `W-03` |
| 9 | **§2.4 mới:** Lease & Reclaim Contract cho mọi bảng có lease. | Không spec nào nói ai reclaim job stuck ở `processing` khi worker chết. | `R-02` |
| 10 | Sửa footer version (v1.0 → v3.3). | Version drift trong chính SSoT. | `A-05` |

---

## 1. System Architecture Boundary & Trust Topology

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                                 HNCA LEARNING PLATFORM                                 │
├──────────────────────────┬─────────────────────────────┬───────────────────────────────┤
│         hnca-web         │          HNCA CORE          │           hnca-bot            │
│      (Next.js App)       │  ┌───────────────────────┐  │     (Telegram Bot Client)     │
│                          │  │       hnca-api        │  │                               │
│  • Học viên & Trainer UI │  │   (Core HTTP Monolith)│  │  • grammY Long Polling Engine │
│  • Account Claim Flow    │  ├───────────────────────┤  │  • Vercel AI SDK Tool Calling │
│  • Assignment Review UI  │  │      hnca-worker      │  │  • Deterministic Fast Router  │
│  • Escalation Inbox UI   │  │(Outbox & Notification)│  │  • packages/telegram-gateway  │
│  • Form & Survey Views   │  └──────────┬────────────┘  │  • Bot Actor Context Envelope │
└─────────────┬────────────┴─────────────┼───────────────┴───────────────┬───────────────┘
              │                          │                               │
              │        HTTP / REST       │          HTTP / REST          │
              │   (JWT / Session Cookie) │       (Service API Key        │
              │                          │     + Actor Context Envelope) │
              ▼                          ▼                               ▼
    ┌────────────────────────────────────────────────────────────────────────────┐
    │                              PostgreSQL 16                                 │
    │  Schemas: he_thong, lop_hoc, dang_ky, ho_tro                               │
    │  (Chỉ duy nhất hnca-api và hnca-worker được kết nối trực tiếp vào Database)│
    └────────────────────────────────────┬───────────────────────────────────────┘
                                         │
                   ┌─────────────────────┴─────────────────────┐
                   ▼ (Transactional Outbox)                    ▼ (Vector Search)
    ┌─────────────────────────────┐             ┌──────────────────────────────┐
    │    he_thong.outbox_events   │             │       Vector Database        │
    │  notification_deliveries    │             │    (LanceDB / Embeddings)    │
    └──────────────┬──────────────┘             └──────────────────────────────┘
                   │
                   ▼ (hnca-worker Outbox Dispatcher via packages/telegram-gateway)
    ┌─────────────────────────────┐
    │    Shared Rate Limiter      │───▶ Gọi Telegram API (Push DM, Group Lớp, Topic Staff)
    │  (Dual-Lane Redis Bucket)   │───▶ Thực thi Entitlement Actions (kick/mute thành viên)
    │                             │───▶ Gọi Authenticated Webhook của n8n (External Automation)
    └─────────────────────────────┘
```

### 1.1. Service Responsibilities & Authority

| Service | Vai Trò & Trách Nhiệm Được Phép | Quyền Hạn Cơ Sở Dữ Liệu | Quyền Hạn Bên Thứ Ba |
|---|---|---|---|
| **`hnca-api`** | • Nguồn quyền lực nghiệp vụ tối cao (Business Authority).<br>• Xác thực & phân quyền (Better Auth, RBAC, Service Keys).<br>• Quản lý giao dịch thanh toán, ghi nhận đăng ký, khóa chỗ (Allocations Ledger).<br>• Quản lý định danh người dùng (`he_thong.nguoi_dung`, `telegram_accounts`).<br>• Cung cấp REST endpoints cho `hnca-web` và `hnca-bot`.<br>• Quản lý Transactional Inbox & Transactional Outbox. | **Full Read / Write** trực tiếp PostgreSQL 16 qua Connection Pool riêng biệt. | • Ký presigned URLs Cloudflare R2.<br>• Tiếp nhận Webhook từ SePay / Cổng thanh toán.<br>❌ **CẤM** gọi trực tiếp Telegram Bot API. |
| **`hnca-worker`** | • Xử lý bất đồng bộ từ Transactional Outbox (`he_thong.outbox_events`).<br>• Xử lý thanh toán từ Transactional Inbox (`dang_ky.payment_provider_events`).<br>• Quản lý sổ cái phân phối thông báo (`he_thong.notification_deliveries`).<br>• Thực thi các lệnh quản trị thành viên Telegram (`he_thong.telegram_action_receipts`).<br>• Chạy reconciliation jobs (Payment, Telegram Membership, Orphan Uploads). | **Full Read / Write** trực tiếp PostgreSQL 16 qua Connection Pool riêng biệt (sử dụng `FOR UPDATE SKIP LOCKED`). | • Gọi Telegram Bot API qua `packages/telegram-gateway`.<br>• Bắn Webhook có chữ ký HMAC sang `n8n`.<br>• Tương tác R2 dọn dẹp file mồ côi. |
| **`hnca-bot`** | • Client Adapter tiếp nhận Telegram Updates (Long Polling grammY V1).<br>• Phân luồng lệnh nhanh (Deterministic Fast Router, 0 token LLM).<br>• Điều phối Tool-calling của Trợ lý AI (Bé Thông via Vercel AI SDK).<br>• Đóng gói Actor Context Envelope chuyển tiếp sang `hnca-api`.<br>• Thực thi Two-Phase Join Request Protocol.<br>• Phục vụ trả lời tức thời cho học viên trong DM và Nhóm lớp. | ❌ **ZERO DB ACCESS**<br>(Tuyệt đối không giữ connection string, ORM hay Postgres client). | • Nhận updates từ Telegram Bot API.<br>• Gửi tin nhắn phản hồi trực tiếp (inline reply) qua `packages/telegram-gateway`.<br>• Tạo invite link có điều kiện.<br>❌ **CẤM** gọi n8n trực tiếp. |
| **`hnca-web`** | • Giao diện học viên (Xem bài học, tiến độ, tài nguyên, nộp BTVN).<br>• Giao diện giảng viên / Mentor (Chấm BTVN, duyệt escalation, xem lớp).<br>• Giao diện Quản trị viên (Khóa học, kỳ học, tài chính, phân quyền).<br>• Đăng ký & thanh toán đơn hàng khóa học (Checkout UI). | ❌ **ZERO DB ACCESS**<br>(Mọi đọc/ghi dữ liệu bắt buộc gọi HTTP REST sang `hnca-api`). | • Tải file trực tiếp lên Cloudflare R2 qua Presigned PUT URL.<br>• Nhận Session Cookie / Bearer Token từ Better Auth. |
| **`Telegram`** | • Nền tảng giao tiếp người dùng cuối (Học viên, Mentor, Trợ giảng).<br>• Cung cấp cập nhật (Updates: messages, callback queries, join requests, member status). | N/A (External Platform) | N/A |
| **`n8n`** | • Tự động hóa quy trình ngoại vi ngoài luồng lõi (Gửi email chào mừng, sync Google Sheets, thông báo nội bộ Slack/Zalo ngoài lề). | ❌ **ZERO DB ACCESS**<br>(Chỉ nhận Event Webhook qua HTTPS từ `hnca-worker`). | • Tương tác Google Workspace, Brevo/Resend Email, CRM bên ngoài.<br>❌ **CẤM** can thiệp dữ liệu tài chính hoặc trạng thái học tập lõi. |

### 1.2. Matrix Phụ Thuộc Hợp Lệ & Bị Cấm (Allowed vs Forbidden Dependencies)

```
        ┌────────────────────────────────────────────────────────┐
        │                 MA TRẬN GỌI TRỰC TIẾP                  │
        ├─────────────┬──────────┬─────────────┬──────────┬──────┤
        │ Caller \ Callee│ hnca-api │ hnca-worker │ hnca-bot │ n8n  │
        ├─────────────┼──────────┼─────────────┼──────────┼──────┤
        │ hnca-web    │    ✅    │     ❌      │    ❌    │  ❌  │
        │ hnca-bot    │    ✅    │     ❌      │    —     │  ❌  │
        │ hnca-worker │    ❌    │      —      │    ❌    │  ✅  │
        │ hnca-api    │    —     │     ❌      │    ❌    │  ❌  │
        │ n8n         │    ✅*   │     ❌      │    ❌    │  —   │
        └─────────────┴──────────┴─────────────┴──────────┴──────┘
        * n8n chỉ được gọi các Read-only hoặc Specific Trigger Endpoints có Service Key xác thực.
```

* **Quy tắc 1 (The Single Gate Rule):** `hnca-api` là cửa ngõ duy nhất sở hữu logic nghiệp vụ và định danh. `hnca-bot` và `hnca-web` bình đẳng như hai client adapters.
* **Quy tắc 2 (Zero Database Coupling):** `hnca-bot` và `hnca-web` KHÔNG BAO GIỜ được cấp quyền kết nối database trực tiếp.
* **Quy tắc 3 (No Bot-to-Worker Call):** `hnca-bot` không bao giờ gọi `hnca-worker`. Mọi yêu cầu xử lý nền phải đi qua Database Outbox/Inbox do `hnca-api` ghi nhận.
* **Quy tắc 4 (No Core-to-Telegram Sync Call):** `hnca-api` không bao giờ gọi Telegram API trực tiếp trong luồng request đồng bộ. Mọi tác vụ gửi tin nhắn chủ động hoặc quản trị thành viên đều do `hnca-worker` tiêu thụ từ Outbox/Deliveries.
* **Quy tắc 5 (DB-Native Worker Plane — v3.3):** `hnca-worker` **KHÔNG BAO GIỜ** gọi HTTP tới `hnca-api`. Worker nhận việc **duy nhất** qua PostgreSQL (`SELECT ... FOR UPDATE SKIP LOCKED`) và ghi kết quả trực tiếp trong cùng transaction. `hnca-api` **TUYỆT ĐỐI KHÔNG** mở bất kỳ endpoint `/v1/worker/*` nào.
  - *Lý do kiến trúc:* claim qua HTTP tách claim và process thành hai transaction rời → phải tự dựng visibility-timeout và tự xử lý crash-sau-claim-trước-complete. `FOR UPDATE SKIP LOCKED` cho atomic claim+process+commit miễn phí từ Postgres.
  - *Đánh đổi được chấp nhận:* `hnca-worker` giữ connection string và biết schema. Mọi thay đổi DDL phải deploy đồng thời `hnca-api` + `hnca-worker`.
* **Quy tắc 6 (Ownership ≠ Exclusivity):** Một bảng có **một** Owner Service (chủ sở hữu ngữ nghĩa, chịu trách nhiệm định nghĩa & migration), nhưng có thể có **nhiều** Physical Writer nếu và chỉ nếu mỗi writer ghi một tập cột / một giai đoạn vòng đời tách bạch, được liệt kê tường minh ở §2.2.

---

## 2. Database Ownership & Access Control Matrix

Hệ thống tuân thủ nghiêm ngặt nguyên tắc **Single Service Ownership (Một Bảng — Một Chủ Sở Hữu Duy Nhất)**.

| Schema | Tên Bảng (Table Name) | Owner Service | Read Access | Write Access | Mục Đích Dữ Liệu & Ranh Giới Nghiệp Vụ |
|---|---|---|---|---|---|
| `he_thong` | `nguoi_dung` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Hồ sơ người dùng tập trung (Email, họ tên, sđt, liên kết `auth_user_id`). |
| `he_thong` | `user_roles` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Phân quyền RBAC (`super_admin`, `academic_admin`, `finance_admin`, `trainer`, `mentor`, `student`). |
| `he_thong` | `telegram_accounts` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Bản đồ liên kết 1-1 giữa `user_id` và `telegram_user_id`. |
| `he_thong` | `telegram_link_tokens` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Token one-time binding tài khoản Telegram qua deep-link. |
| `he_thong` | `telegram_contexts` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Định nghĩa ngữ cảnh Telegram (DM, nhóm lớp, diễn đàn, topic staff). |
| `he_thong` | `telegram_chat_memberships` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api`, `hnca-worker` | Trạng thái thành viên trong nhóm Telegram (`pending_join`, `member`, `restricted`, `left`, `kicked`). |
| `he_thong` | `telegram_update_receipts` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api`, `hnca-worker` | Sổ cái Ingress Lease Fencing chống xử lý trùng lặp Telegram Updates. |
| `he_thong` | `telegram_action_receipts` | `hnca-worker` | `hnca-api`, `hnca-worker` | `hnca-worker` | State machine điều phối lệnh quản trị Telegram (kick, mute, invite) từ outbox. |
| `he_thong` | `idempotency_records` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Sổ cái Idempotency Store 2 giai đoạn kèm CAS Fencing token cho mọi API mutations. |
| `he_thong` | `bot_interactions` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Audit log tương tác bot (Token usage, latency, tool calls, **ZERO raw PII/BTVN**). |
| `he_thong` | `user_birthday_profiles` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Ngày sinh học viên phục vụ automated chúc mừng sinh nhật. |
| `he_thong` | `outbox_events` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api`, `hnca-worker` | Transactional Outbox lưu trữ domain events phát tán đa kênh. |
| `he_thong` | `consumer_processed_events` | `hnca-worker` | `hnca-worker` | `hnca-worker` | Tracking vị trí xử lý event của từng consumer (`hnca-worker`, `n8n_dispatcher`). |
| `he_thong` | `notifications` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api`, `hnca-worker`† | Sổ cái thông báo hợp nhất (hỗ trợ cả User DM lẫn Group/Staff Topic). |
| `he_thong` | `notification_deliveries` | `hnca-worker` | `hnca-api`, `hnca-worker` | `hnca-api`, `hnca-worker` | Trạng thái phát tán thông báo qua từng kênh (`telegram`, `web`, `email`, `push`). |
| `he_thong` | `notification_preferences` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Cấu hình bật/tắt nhận tin thông báo theo từng phân loại của học viên. |
| `he_thong` | `user_devices` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Token thiết bị di động / web push PWA của người dùng. |
| `he_thong` | `audit_logs` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Sổ cái kiểm toán bất biến ghi nhận mọi thao tác quản trị. |
| `he_thong` | `file_uploads` | `hnca-api` | `hnca-api` | `hnca-api` | Metadata upload file generic của Web (khác `lop_hoc.upload_intents` — bảng đó chỉ dành riêng BTVN, gắn cứng `assignment_id`). Đóng CONTRA-07/08 (2026-08-22). |
| `lop_hoc` | `courses` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Danh mục khóa học tổng thể (HNCA Nâng Cao, Cơ Bản...). |
| `lop_hoc` | `curriculum_versions` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Quản lý phiên bản giáo trình bất biến (`draft`, `published`, `archived`). |
| `lop_hoc` | `lessons` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Danh mục bài học theo phiên bản giáo trình. |
| `lop_hoc` | `assignments` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Định nghĩa bài tập về nhà (BTVN), hạn nộp, tiêu chí chấm. |
| `lop_hoc` | `lesson_resources` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Tài nguyên đính kèm bài học (Slide, video YouTube/Stream, file mẫu). |
| `lop_hoc` | `cohorts` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Quản lý lớp học cụ thể (K01, K02), sĩ số tối đa, trạng thái tuyển sinh. |
| `lop_hoc` | `cohort_sessions` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Lịch từng buổi học của lớp (`session_date` + `duration_minutes`, link vào lớp `meeting_url` + `meeting_provider` — v4.12, trung lập nhà cung cấp). |
| `lop_hoc` | `session_schedule_changes`| `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Lịch sử dời lịch / hoãn buổi học. |
| `lop_hoc` | `enrollments` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api`, `hnca-worker`† | Trạng thái ghi danh của học viên vào lớp (`pending`, `active`, `suspended`, `completed`, `withdrawn`, `deferred`, `refunded`). |
| `lop_hoc` | `attendance_records` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Điểm danh học viên theo từng buổi học. |
| `lop_hoc` | `trainer_assignments` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Phân công Trainer / Mentor phụ trách từng lớp. |
| `lop_hoc` | `enrollment_deferrals` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Hồ sơ bảo lưu khóa học của học viên. |
| `lop_hoc` | `enrollment_credit_mappings`| `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Ánh xạ việc sử dụng điểm tín chỉ học phí khi đăng ký lớp mới. |
| `lop_hoc` | `lesson_progress` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Tiến độ xem video & hoàn thành từng bài học của học viên. |
| `lop_hoc` | `assignment_submissions` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Bài nộp BTVN của học viên (Text, `external_url`, R2 storage, attempt count, `is_late`). |
| `lop_hoc` | `submission_reviews` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Nhận xét, chấm điểm và phản hồi từ Trainer/Mentor. |
| `lop_hoc` | `quick_feedback_templates` | `hnca-api` | `hnca-api` | `hnca-api` | Mẫu nhận xét nhanh do Trainer/Mentor tự tạo để tái sử dụng khi chấm bài. |
| `lop_hoc` | `upload_intents` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api`, `hnca-worker` | Vòng đời upload file có kiểm soát (Magic bytes verification, TTL, double-attach defense). |
| `lop_hoc` | `telegram_session_reminders`| `hnca-worker` | `hnca-api`, `hnca-worker` | `hnca-worker` | Tracking gửi tin nhắn nhắc lịch học trước buổi học (24h, 2h). |
| `lop_hoc` | `telegram_join_requests` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Sổ cái 2 giai đoạn duyệt yêu cầu tham gia nhóm lớp (`pending`, `approved`, `declined`). |
| `lop_hoc` | `forms` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Định danh form khảo sát / đánh giá cuối khóa (container). |
| `lop_hoc` | `form_versions` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Phiên bản bất biến của form (`draft`, `published`, `closed`). |
| `lop_hoc` | `form_assignments` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Gán form tới cohort / session / đối tượng cụ thể. |
| `lop_hoc` | `form_questions` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Chi tiết câu hỏi trong từng form khảo sát. |
| `lop_hoc` | `form_participations` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Khóa chống nộp lặp lại form khảo sát. |
| `lop_hoc` | `form_responses` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Phiên trả lời form khảo sát (hỗ trợ cả Anonymous và Identified). |
| `lop_hoc` | `form_answers` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Chi tiết câu trả lời khảo sát. |
| `dang_ky` | `payment_providers` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Danh mục nhà cung cấp cổng thanh toán (SePay, payOS, Stripe, MoMo). |
| `dang_ky` | `payment_provider_connections`| `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Thông tin kết nối và webhook secret cho từng tài khoản thanh toán. |
| `dang_ky` | `payment_receiving_accounts`| `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Tài khoản ngân hàng nhận tiền hiển thị trên mã VietQR. |
| `dang_ky` | `coupons` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Mã giảm giá, điều kiện áp dụng, hạn dùng. |
| `dang_ky` | `coupon_redemptions` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Lịch sử sử dụng mã giảm giá. |
| `dang_ky` | `cohort_prices` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Bảng giá niêm yết theo từng kỳ tuyển sinh. |
| `dang_ky` | `orders` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api`, `hnca-worker`† | Đơn hàng mua khóa học kèm cơ chế giữ chỗ 30 phút. |
| `dang_ky` | `payment_attempts` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Các nỗ lực thanh toán ứng với đơn hàng. |
| `dang_ky` | `payment_provider_events` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api`, `hnca-worker` | Transactional Inbox tiếp nhận Raw Webhook từ cổng thanh toán. |
| `dang_ky` | `payments` | `hnca-worker` | `hnca-api`, `hnca-worker` | `hnca-worker` | Sổ cái bất biến ghi nhận dòng tiền thực tế về tài khoản. |
| `dang_ky` | `payment_allocations` | `hnca-worker` | `hnca-api`, `hnca-worker` | `hnca-worker` | Phân bổ dòng tiền thanh toán cho đơn hàng sau khi kiểm tra sĩ số. |
| `dang_ky` | `payment_provider_identifiers`| `hnca-worker` | `hnca-api`, `hnca-worker` | `hnca-worker` | Index tra cứu đa mã định danh giao dịch ngân hàng. |
| `dang_ky` | `payment_reconciliation_cases`| `hnca-worker` | `hnca-api`, `hnca-worker` | `hnca-worker` | Hub ghi nhận các sự cố thanh toán (Thừa tiền, thiếu tiền, lớp đã đầy). |
| `dang_ky` | `payment_reconciliation_cursors`| `hnca-worker` | `hnca-api`, `hnca-worker` | `hnca-worker` | Cursor đồng bộ sao kê ngân hàng định kỳ. |
| `dang_ky` | `refunds` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Hồ sơ hoàn tiền cho học viên. |
| `dang_ky` | `refund_items` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Chi tiết dòng hoàn tiền gắn với từng khoản thanh toán. |
| `dang_ky` | `tuition_credit_accounts` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Tài khoản tín chỉ học phí tích lũy khi bảo lưu/chuyển lớp. |
| `dang_ky` | `tuition_credit_transactions`| `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Biến động số dư tín chỉ học phí. |
| `ho_tro` | `escalation_tickets` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api`, `hnca-worker`† | Phiếu hỗ trợ học viên chuyển tiếp từ Bot sang Giảng viên/Mentor. |
| `ho_tro` | `telegram_escalation_threads`| `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api`, `hnca-worker`† | Ánh xạ Ticket với tin nhắn trong Topic Staff trên Telegram. |
| `ho_tro` | `escalation_messages` | `hnca-api` | `hnca-api`, `hnca-worker` | `hnca-api` | Lịch sử tin nhắn trao đổi đa chiều (Student <-> Mentor) trong Ticket. |

> [!IMPORTANT]
> **† Giải thích Multi-Writer (v3.3 — bắt buộc đọc trước khi code).** Năm bảng dưới đây có **hai** physical writer. Ranh giới cột/giai đoạn được khóa cứng, không được mở rộng:
>
> | Bảng | `hnca-api` ghi gì | `hnca-worker` ghi gì | Cấm |
> |---|---|---|---|
> | `lop_hoc.enrollments` | Tạo enrollment thủ công (admin), `defer`, `refund`, `withdraw`, attendance-driven status | Tạo enrollment **sau khi payment allocated thành công** (`pending` → `active`) | Worker không được `defer`/`refund`/`withdraw`. API không được tạo enrollment từ payment inbox. |
> | `dang_ky.orders` | Tạo order, `expire` thủ công, `refund` | Chuyển `pending` → `paid` khi allocation đủ tiền; `pending` → `expired` (cron 30m) | Worker không được sửa `total_amount`, `coupon_id`, hay bất kỳ trường giá nào. |
> | `he_thong.notifications` | Tạo notification từ command đồng bộ (web/bot) | Tạo notification khi fan-out từ outbox event (reminder, escalation, membership) | Worker không được sửa `read_at`. API không được sửa notification do worker tạo. |
> | `ho_tro.escalation_tickets` | Mọi chuyển trạng thái do người thật gây ra: `open`, `assigned`, `answered`, `reopened`, `resolved` | **Chỉ** `answered` → `closed` khi quá 48h (auto-close cron), set `closed_at` + `close_reason='auto_48h'` | Worker không được assign, không được answer, không được resolve. |
> | `ho_tro.telegram_escalation_threads` | Tạo row `pending` khi ticket được tạo (chưa có `staff_message_id`) | Cập nhật `staff_message_id`, `staff_chat_id`, `thread_status` **sau khi** gọi Telegram API thành công | API không được ghi `staff_message_id` (API cấm gọi Telegram → không thể biết message id). |
>
> *Ghi chú: Bảng `telegram_join_requests` được `hnca-bot` cập nhật **gián tiếp** qua `POST /v1/bot/join-requests/complete` (API-BOT-07). `hnca-bot` KHÔNG có quyền ghi database — xem §1.2 Rule 2.*

---

### 2.2. Multi-Writer Column Boundary (Normative)

Quy tắc 6 (§1.2) được cụ thể hóa thành ràng buộc kiểm chứng được:

1. Mỗi multi-writer table phải có cột phân biệt nguồn ghi (`created_by_service` hoặc tương đương) HOẶC ranh giới trạng thái tách bạch như bảng trên.
2. Mọi write của `hnca-worker` lên multi-writer table phải nằm **trong cùng transaction** với việc đánh dấu event/job đã xử lý (outbox `published` / inbox `processed` / receipt `completed`). Không được commit business write rồi mới commit trạng thái job.
3. Mọi write của `hnca-worker` phải **idempotent theo `event_id`** — nghĩa là chạy lại cùng event không tạo row thứ hai. Guard bằng UNIQUE constraint hoặc `consumer_processed_events`, không bằng `SELECT ... IF NOT EXISTS`.
4. Vi phạm bất kỳ điểm nào ở trên là **ownership violation** và phải fail acceptance test `SSOT-01`.

---

### 2.3. Consumer Registry (Freeze)

`he_thong.consumer_processed_events` dùng `UNIQUE(consumer_name, event_id)` làm **dedupe primitive tối cao** của toàn hệ thống. Danh sách `consumer_name` hợp lệ được đóng băng dưới đây. Sai chính tả một ký tự = dedupe vô hiệu = học viên nhận tin nhắn trùng.

| `consumer_name` | Module worker | Tiêu thụ event | Side effect |
|---|---|---|---|
| `n8n_dispatcher` | `modules/outbox` | Mọi event có `n8n` trong Consumer Services | HTTPS POST signed HMAC → n8n |
| `telegram_notifier` | `modules/telegram` | `submission.reviewed`, `escalation.*`, `session.rescheduled`, `notification.created` | Gửi tin nhắn Telegram (DM / nhóm lớp / topic staff) |
| `telegram_entitlement` | `modules/telegram` | `enrollment.created`, `enrollment.status_changed`, `enrollment.refunded`, `enrollment.deferred` | Cấp/thu hồi quyền nhóm Telegram (invite / kick / restrict) |
| `notification_fanout` | `modules/notification` | `enrollment.created`, `submission.reviewed`, `escalation.answered`, `session.rescheduled`, `submission.created` (code xong 2026-08-27), `escalation.assigned` (code xong 2026-08-31), `order.paid`‡ | Tạo `notifications` + `notification_deliveries` theo `notification_preferences` |
| `escalation_bridge` | `modules/escalation` | `escalation.created`, `escalation.reopened` | Gửi ticket vào Topic Staff + ghi `telegram_escalation_threads.staff_message_id` |
| `payment_processor` | `modules/payment` | *(inbox, không phải outbox)* `payment_provider_events` | Ledger → allocation → enrollment |

> **Hard rule:** Thêm `consumer_name` mới = sửa file này (higher SSoT). Coding agent **không được** tự đặt tên consumer.

> **`submission.created`** (Panda chốt mở rộng theo `05. SPEC-worker-v2.0.md` §5.2, 2026-08-26, đóng Contradiction Register mục 1 của `PLAN-worker-phase2.md`): **code xong 2026-08-27** — `apps/worker`'s `OUTBOX_HANDLER_REGISTRY` (`config/constants.ts`) nay có cả 4 event. Target = mọi `trainer_assignments.trainer_id` role='mentor' của cohort thuộc `enrollment_id`.
>
> **`escalation.assigned`** (Panda chốt 2026-08-30, dely run `feat/escalation-assigned`): **code xong 2026-08-31** — `apps/worker`'s `OUTBOX_HANDLER_REGISTRY` (`config/constants.ts`) và `FANOUT_HANDLERS` (`notification-fanout.handler.ts`) đã tiêu thụ event này. Target = `[assigned_to_user_id]` lấy thẳng từ payload (không query DB để tránh race khi re-assign).
>
> **‡ `order.paid`:** vẫn CHƯA có handler `notification_fanout` — lý do khác, không liên quan quyết định trên: event này do CHÍNH `hnca-worker` phát ở Phase 4 (Payment Pipeline, chưa code), `payload_json` chưa định nghĩa. Xem `PLAN-worker-phase2.md` §0.3.
>
> **`notification.created` — KHÔNG đưa vào danh sách `notification_fanout` tiêu thụ** (khác `05. SPEC-worker-v2.0.md` §5.2 dòng 373, thấp hơn cross-core). Lý do: §5.2 mô tả pipeline 2 giai đoạn (giai đoạn 1 tạo `notifications` + emit `notification.created`; giai đoạn 2 — CÙNG consumer `notification_fanout` — tiêu thụ lại `notification.created` để tạo `notification_deliveries`). Phase 2 CHỦ ĐỘNG gộp 2 giai đoạn làm 1 (cùng transaction, cùng handler, không qua outbox event trung gian) để tránh event `notification.created` treo `pending` vĩnh viễn khi chưa ai claim (Contradiction Register mục 2, `PLAN-worker-phase2.md`) — đã PASS review độc lập. Nếu sau này tách lại 2 giai đoạn thật, sửa dòng này.

---

### 2.4. Lease & Reclaim Contract (Freeze)

Mọi bảng có cơ chế lease phải tuân thủ contract dưới đây. Không bảng nào được để trạng thái `processing` mà không có đường thoát.

| Bảng | Cột lease | Lease TTL | Ai reclaim | Chu kỳ reclaim | Điều kiện reclaim |
|---|---|---|---|---|---|
| `he_thong.outbox_events` | `lease_token`, `lease_expires_at` | 60s | `modules/reconciliation` (worker) | 5 phút | `status='processing' AND lease_expires_at < now()` → `status='pending'`, `lease_token=NULL`, `attempts` **không tăng** (crash ≠ failure nghiệp vụ) |
| `he_thong.notification_deliveries` | `lease_token`, `lease_expires_at` | 60s | `modules/reconciliation` | 5 phút | Như trên |
| `dang_ky.payment_provider_events` | `lease_token`, `lease_expires_at` | 300s (xử lý tiền chậm hơn) | `modules/reconciliation` | 10 phút | Như trên |
| `he_thong.telegram_action_receipts` | `lease_token`, `lease_expires_at` | 120s | `modules/reconciliation` | 5 phút | Như trên |
| `he_thong.telegram_update_receipts` | `lease_token`, `lease_generation` | 30s (bot renew mỗi 10s) | `hnca-api` Ingress Reclaim | Theo request (lazy) + cron 5m | `status='processing' AND lease_expires_at < now()` → CAS reclaim với `lease_generation + 1` |
| `he_thong.idempotency_records` | `lock_token`, `lock_generation`, `lease_expires_at` | 30s | `hnca-api` Phase-1 interceptor (lazy CAS reclaim) | Theo request | Xem §7.1 |

**Invariant reclaim (INV-LEASE-01):** reclaim do lease hết hạn **không** tăng `attempts`. Chỉ failure nghiệp vụ thật (handler ném lỗi) mới tăng `attempts`. Nếu không phân biệt, một worker hay bị OOM sẽ đẩy mọi event vào `dead_letter` mà không có lỗi thật nào.

---

## 3. Cross-Service API Contract Registry

Toàn bộ các cuộc gọi giữa các dịch vụ phải tuân thủ chuẩn REST JSON, xác thực qua Header, có Timeout và kiểm soát Idempotency nghiêm ngặt.

### 3.1. Nhóm API: Bot ➔ Core (`hnca-bot` ➔ `hnca-api`)

Tất cả API nhóm này yêu cầu Header Envelope:
```http
X-Service-Key: <HNCA_BOT_SERVICE_SECRET>
Idempotency-Key: <UUID_v4> (Bắt buộc cho POST/PUT/PATCH/DELETE)
X-Correlation-ID: <UUID_v4>
X-Bot-Actor-Telegram-User-Id: <telegram_user_id>
X-Bot-Actor-Telegram-Chat-Id: <telegram_chat_id>
X-Bot-Actor-Message-Thread-Id: <thread_id_hoac_0>
X-Bot-Actor-Telegram-Update-Id: <telegram_update_id>
```

#### API-BOT-01: Bootstrap Account Link (`POST /v1/bot/telegram/link`)
* **Mục đích:** Liên kết định danh Telegram với tài khoản học viên khi bấm `/start link_<token>`.
* **Quyền:** Public / Bootstrap Exception (Xác thực bằng `link_token`).
* **Timeout Expectation:** $1500\text{ms}$. Idempotency: Có (Hỗ trợ Reopen Idempotent nếu cùng `telegram_user_id`).
* **Request Schema:**
  ```json
  {
    "link_token": "a1b2c3d4e5f6...",
    "telegram_user": {
      "id": 987654321,
      "username": "hung_ai",
      "first_name": "Hưng",
      "last_name": "Nguyễn"
    }
  }
  ```
* **Response Schema (HTTP 200):**
  ```json
  {
    "success": true,
    "user_id": 105,
    "ho_ten": "Nguyễn Hưng",
    "email": "hung@example.com",
    "allowed_contexts": [
      {
        "cohort_id": 12,
        "cohort_code": "HNCA-K01",
        "telegram_chat_id": -1001987654321,
        "context_type": "cohort_group",
        "title": "HNCA K01 - Lớp Học Chính"
      }
    ]
  }
  ```
* **Error Codes:** `400 INVALID_OR_EXPIRED_TOKEN`, `409 TOKEN_ALREADY_USED_BY_OTHER_USER`.

---

#### API-BOT-02: Claim Ingress Update Lease (`POST /v1/bot/updates/claim`)
* **Mục đích:** Claim quyền xử lý Telegram Update chống race condition khi chạy multi-replica.
* **Timeout Expectation:** $500\text{ms}$. Idempotency: Có (CAS Lease Fencing).
* **Request Schema:**
  ```json
  {
    "update_id": 10543298,
    "lease_ttl_ms": 30000
  }
  ```
* **Response Schema (HTTP 200):**
  ```json
  {
    "status": "granted",
    "lease_token": "f47ac10b-58cc-4372-a567-0e02b2c3d479",
    "lease_generation": 1,
    "expires_at": "2026-08-20T10:00:30.000Z"
  }
  ```
* **Response Schema (HTTP 409 / Conflict):**
  ```json
  {
    "status": "already_processed",
    "processed_at": "2026-08-20T09:55:00.000Z"
  }
  ```

---

#### API-BOT-03: Complete Ingress Update (`POST /v1/bot/updates/complete`)
* **Mục đích:** Đánh dấu hoàn tất xử lý Update và giải phóng lease.
* **Timeout Expectation:** $500\text{ms}$.
* **Request Schema:**
  ```json
  {
    "update_id": 10543298,
    "lease_token": "f47ac10b-58cc-4372-a567-0e02b2c3d479",
    "lease_generation": 1,
    "execution_summary": {
      "action": "reply_schedule",
      "tokens_used": 0,
      "latency_ms": 120
    }
  }
  ```
* **Response Schema (HTTP 200):** `{"success": true}`.
* **Error Codes:** `409 LEASE_EXPIRED_OR_FENCED`.

---

#### API-BOT-04: Authorize Join Request (`POST /v1/bot/join-requests/authorize`)
* **Mục đích:** Kiểm tra điều kiện gia nhập nhóm lớp của học viên (Two-Phase Protocol - Phase 1).
* **Timeout Expectation:** $1000\text{ms}$.
* **Request Schema:**
  ```json
  {
    "telegram_chat_id": -1001987654321,
    "telegram_user_id": 987654321
  }
  ```
* **Response Schema (HTTP 200):**
  ```json
  {
    "decision": "approve",
    "reason": "ACTIVE_ENROLLMENT_VERIFIED",
    "join_request_id": 450,
    "decision_nonce": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    "user_id": 105,
    "cohort_id": 12
  }
  ```
* **Error / Rejection Response (HTTP 200):**
  ```json
  {
    "decision": "decline",
    "reason": "NO_ACTIVE_ENROLLMENT",
    "join_request_id": 451,
    "decision_nonce": "8c2deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6e"
  }
  ```

---

#### API-BOT-05: Complete Join Request Execution (`POST /v1/bot/join-requests/complete`)
* **Mục đích:** Bot báo cáo kết quả sau khi đã gọi Telegram `approveChatJoinRequest` / `declineChatJoinRequest` (Phase 2).
* **Timeout Expectation:** $1000\text{ms}$.
* **Request Schema:**
  ```json
  {
    "join_request_id": 450,
    "decision_nonce": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    "execution_status": "success",
    "telegram_error": null
  }
  ```
* **Response Schema (HTTP 200):** `{"success": true, "membership_status": "member"}`.

---

#### API-BOT-06: Create Upload Intent for BTVN (`POST /v1/bot/storage/upload-intent`)
* **Mục đích:** Tạo presigned URL upload file BTVN có gắn intent kiểm soát bảo mật.
* **Timeout Expectation:** $1500\text{ms}$.
* **Request Schema:**
  ```json
  {
    "assignment_id": 45,
    "cohort_id": 12,
    "file_name": "btvn_buoi2_hung.zip",
    "file_size_bytes": 10485760,
    "mime_type": "application/zip"
  }
  ```
* **Response Schema (HTTP 201):**
  ```json
  {
    "upload_intent_id": 890,
    "presigned_put_url": "https://storage.hnca.vn/uploads/assignments/12/45/105_nonce.zip?X-Amz-...",
    "storage_key": "uploads/assignments/12/45/105_nonce.zip",
    "expires_at": "2026-08-20T10:15:00.000Z",
    "max_size_bytes": 52428800
  }
  ```
* **Error Codes:** `400 INVALID_MIME_TYPE`, `400 FILE_SIZE_EXCEEDS_LIMIT`, `403 NOT_ENROLLED`.

---

#### API-BOT-07: Submit Assignment (`POST /v1/bot/assignments/submit`)
* **Mục đích:** Nộp bài tập về nhà từ Telegram (Text, URL hoặc đính kèm `upload_intent_id`).
* **Timeout Expectation:** $2000\text{ms}$. Idempotency: Bắt buộc.
* **Request Schema:**
  ```json
  {
    "assignment_id": 45,
    "cohort_id": 12,
    "submission_type": "file",
    "upload_intent_id": 890,
    "submission_text": "Em nộp bài tập buổi 2 ạ.",
    "external_url": null
  }
  ```
* **Response Schema (HTTP 200):**
  ```json
  {
    "submission_id": 1205,
    "attempt_number": 1,
    "status": "submitted",
    "is_late": false,
    "submitted_at": "2026-08-20T10:05:00.000Z"
  }
  ```
* **Error Codes:** `400 UPLOAD_INTENT_UNVERIFIED`, `409 ATTEMPT_ALREADY_ATTACHED`, `409 MAX_ATTEMPTS_REACHED`, `403 NOT_ENROLLED`.

---

#### API-BOT-08: Create Escalation Ticket (`POST /v1/bot/escalations`)
* **Mục đích:** Tạo phiếu chuyển tiếp câu hỏi của học viên tới Giảng viên / Mentor khi bot không giải quyết được.
* **Timeout Expectation:** $2000\text{ms}$. Idempotency: Bắt buộc.
* **Request Schema:**
  ```json
  {
    "cohort_id": 12,
    "question_text": "Em cài đặt n8n trên Docker gặp lỗi permission denied khi mount volume.",
    "category": "technical",
    "priority": "medium",
    "source_telegram_message_id": 5542
  }
  ```
* **Response Schema (HTTP 201):**
  ```json
  {
    "ticket_id": 302,
    "status": "open",
    "created_at": "2026-08-20T10:10:00.000Z",
    "staff_notification_required": true,
    "staff_context": {
      "telegram_chat_id": -1009988776655,
      "message_thread_id": 45
    }
  }
  ```

---

#### API-BOT-09: Resolve Escalation Deep Reply (`POST /v1/bot/escalations/resolve-reply`)
* **Mục đích:** Phân giải tin nhắn của Giảng viên trả lời trong Staff Topic để cập nhật Ticket và gửi phản hồi cho học viên.
* **Timeout Expectation:** $1500\text{ms}$.
* **Request Schema:**
  ```json
  {
    "staff_telegram_chat_id": -1009988776655,
    "staff_message_thread_id": 45,
    "reply_to_telegram_message_id": 8871,
    "reply_text": "Em thử chạy lệnh `sudo chown -R 1000:1000 ./data` là được nhé.",
    "staff_telegram_user_id": 11223344
  }
  ```
* **Response Schema (HTTP 200):**
  ```json
  {
    "ticket_id": 302,
    "student_user_id": 105,
    "student_telegram_user_id": 987654321,
    "ticket_status": "answered",
    "answer_text": "Em thử chạy lệnh `sudo chown -R 1000:1000 ./data` là được nhé."
  }
  ```
* **Error Codes:** `404 THREAD_NOT_FOUND`, `409 TICKET_ALREADY_CLOSED`.

---

#### API-BOT-10: Dynamic Query Tools APIs
Các endpoint cung cấp dữ liệu tức thì cho Bot Tool-Calling:
* `GET /v1/bot/students/upcoming-sessions` ➔ Trả về danh sách 3 buổi học kế tiếp của học viên.
* `GET /v1/bot/students/progress` ➔ Trả về tỷ lệ hoàn thành bài học, số bài BTVN đã đạt.
* `GET /v1/bot/assignments/open` ➔ Trả về danh sách bài tập đang mở, hạn nộp và trạng thái bài làm.
* `GET /v1/bot/curriculum/resources?lesson_id=X` ➔ Trả về slide, file đính kèm, video link của bài học.
* `PATCH /v1/bot/students/preferences` ➔ Cập nhật tùy chọn nhận thông báo nhắc lịch học qua Telegram.
* `GET /v1/bot/staff/cohorts/:id/summary` ➔ Dành cho Admin/Trainer tra cứu nhanh tiến độ lớp học.

---

### 3.2. Nhóm API: Worker ➔ Core — **KHÔNG TỒN TẠI** (v3.3)

> [!CAUTION]
> **Mục này cố ý để trống. `hnca-worker` KHÔNG có bất kỳ HTTP contract nào với `hnca-api`.**
>
> Phiên bản v3.2 từng định nghĩa 6 endpoint `/v1/worker/outbox/claim-batch`, `/v1/worker/outbox/complete`, `/v1/worker/deliveries/claim-batch`, `/v1/worker/deliveries/update-status`, `/v1/worker/reconciliation/memberships`, `/v1/worker/reconciliation/orphan-uploads`. **Toàn bộ đã bị xoá** trong v3.3 vì mâu thuẫn với §1.1 và `SPEC-worker §15`.
>
> **Điều này có nghĩa với coding agent:**
> - `hnca-api` **KHÔNG** được implement bất kỳ route nào khớp `/v1/worker/*`. Nếu thấy route như vậy trong code → xoá, đó là tàn dư v3.2.
> - `hnca-worker` **KHÔNG** được import HTTP client trỏ tới `hnca-api`.
> - Worker nhận việc **duy nhất** qua PostgreSQL. Xem `SPEC-worker v2.0` §4 cho claim protocol chuẩn.
>
> **Worker Data Plane chính thức:**
>
> ```sql
> -- Claim: atomic, không cần lease riêng vì transaction giữ lock
> BEGIN;
>   SELECT id, event_id, event_type, payload_json
>   FROM he_thong.outbox_events
>   WHERE status = 'pending' AND next_attempt_at <= now()
>   ORDER BY id
>   LIMIT :batch_size
>   FOR UPDATE SKIP LOCKED;
>
>   UPDATE he_thong.outbox_events
>      SET status = 'processing',
>          lease_token = :lease_token,
>          lease_expires_at = now() + interval '60 seconds'
>   WHERE id = ANY(:ids);
> COMMIT;
> ```
>
> Lease chỉ dùng cho **crash recovery** (worker chết sau khi COMMIT claim), không dùng cho mutual exclusion — `SKIP LOCKED` đã lo phần đó. Reclaim contract ở §2.4.

---

### 3.3. Nhóm API: Worker ➔ n8n Webhook Ingress Contract

Khi `hnca-worker` tiêu thụ domain events từ outbox, nó gửi webhook HTTPS sang `n8n`:

* **Endpoint:** `POST https://n8n.hnca.vn/webhook/v1/events`
* **Authentication Headers:**
  ```http
  X-HNCA-Signature: sha256=<hmac_hex>
  X-HNCA-Timestamp: 1724148000
  X-HNCA-Webhook-Secret: <N8N_SHARED_SECRET>
  Content-Type: application/json
  ```
* **Payload Envelope:**
  ```json
  {
    "event_id": "a5e8c10b-58cc-4372-a567-0e02b2c3d401",
    "event_type": "enrollment.status_changed",
    "aggregate_type": "enrollment",
    "aggregate_id": 105,
    "correlation_id": "req_88a9c1",
    "schema_version": 1,
    "occurred_at": "2026-08-20T10:00:00.000Z",
    "data": {
      "user_id": 105,
      "email": "hung@example.com",
      "ho_ten": "Nguyễn Hưng",
      "cohort_id": 12,
      "cohort_code": "HNCA-K01",
      "old_status": "pending",
      "new_status": "active"
    }
  }
  ```
* **Chuỗi Ký HMAC (Freeze v3.3 — normative):**

  ```
  signing_string = X-HNCA-Timestamp + "." + raw_request_body_utf8
  signature      = "sha256=" + hex(HMAC_SHA256(key = N8N_SHARED_SECRET, msg = signing_string))
  ```

  - `raw_request_body_utf8` là **byte gốc** worker gửi đi, **trước** mọi re-serialization. Worker phải serialize payload **một lần** rồi dùng đúng chuỗi đó cho cả ký lẫn gửi. Ký lại từ object đã parse là lỗi phổ biến nhất và sẽ luôn mismatch.
  - `X-HNCA-Timestamp` là Unix epoch **giây** (không phải millisecond).
  - So sánh phải dùng **timing-safe compare** (`crypto.timingSafeEqual`), không dùng `===`.
  - **Timestamp window:** n8n từ chối request có `|now - timestamp| > 300s` (±5 phút) với `401 STALE_SIGNATURE`.
  - **Replay defense:** n8n dedupe theo `event_id` trong payload (không theo signature). Cùng `event_id` đến lần thứ hai → trả `200 OK` và bỏ qua (at-least-once transport, exactly-once effect).
  - `X-HNCA-Webhook-Secret` là secret tĩnh **phụ trợ** cho lớp phòng thủ thứ hai (chặn traffic rác trước khi tính HMAC), **không thay thế** chữ ký.

* **SLA & Expectation:** n8n phải phản hồi HTTP `200 OK` trong vòng $3000\text{ms}$. Nếu timeout hoặc trả về `5xx`, `hnca-worker` sẽ kích hoạt Exponential Backoff theo `outbox_dispatch` lane (§7.3).
  - `2xx` → `published`.
  - `4xx` (trừ `408`, `429`) → **không retry**, chuyển thẳng `dead_letter`. Lỗi 4xx nghĩa là payload sai, retry vô nghĩa.
  - `408`, `429`, `5xx`, timeout, lỗi mạng → retry theo backoff.

---

## 4. Canonical Event Catalog

Tất cả domain events trong hệ thống được định nghĩa chuẩn tắc, lưu vào `he_thong.outbox_events` và phát tán theo tiêu chuẩn sau:

### 4.1. Event Envelope Chuẩn

```json
{
  "event_id": "UUID (v4, Bắt buộc, Unique)",
  "event_type": "String (Tên sự kiện theo chuẩn dot.notation)",
  "aggregate_type": "String (Tên thực thể gốc)",
  "aggregate_id": "BigInt (ID khóa chính của thực thể)",
  "correlation_id": "String (Trace ID gắn liền với request gốc)",
  "schema_version": "Integer (Mặc định 1)",
  "occurred_at": "ISO8601 UTC Timestamp",
  "data": "JSON Object (Chi tiết payload của sự kiện)"
}
```

### 4.2. Danh Mục 25 Sự Kiện Chuẩn Của Hệ Thống

| Tên Sự Kiện (`event_type`) | Aggregate Type | Producer | Consumers | Retry Policy | PII Classification | Ý Nghĩa Nghiệp Vụ |
|---|---|---|---|---|---|---|
| `order.created` | `order` | `hnca-api` | `n8n` | 5 lần, backoff | Confidential | Đơn hàng mua khóa học mới được tạo, bắt đầu giữ chỗ 30m. |
| `order.paid` | `order` | `hnca-worker` | `hnca-worker`, `n8n` | 5 lần, backoff | Confidential | Đơn hàng thanh toán thành công đủ tiền và đủ sĩ số. |
| `order.expired` | `order` | `hnca-worker` | `n8n` | 3 lần | Internal | Đơn hàng hết hạn giữ chỗ mà chưa thanh toán. |
| `order.refunded` | `order` | `hnca-api` | `hnca-worker`, `n8n` | 5 lần, backoff | Confidential | Đơn hàng được duyệt hoàn tiền. |
| `enrollment.created` | `enrollment` | `hnca-api` **và** `hnca-worker` | `hnca-worker` (`notification_fanout`, `telegram_entitlement`), `n8n` | 5 lần | Restricted PII | Hồ sơ ghi danh được tạo (kèm email, sđt học viên). **Hai producer là ĐÚNG thiết kế** (`SPEC-web §8a` mục 2): `hnca-api` phát khi admin ghi danh tay (`POST /v1/enrollments`), `hnca-worker` phát khi payment allocated. Cột này trước 06/09/2026 chỉ ghi `hnca-worker` — **nói sai**, đã sửa. |
| `enrollment.status_changed` | `enrollment` | `hnca-api`/`worker` | `hnca-worker`, `n8n` | 5 lần, backoff | Restricted PII | Trạng thái học tập thay đổi (`active`, `suspended`, `withdrawn`...). |
| `enrollment.deferred` | `enrollment` | `hnca-api` | `hnca-worker`, `n8n` | 5 lần | Internal | Học viên bảo lưu khóa học chuyển sang tín chỉ. |
| `enrollment.refunded` | `enrollment` | `hnca-api` | `hnca-worker`, `n8n` | 5 lần | Confidential | Học viên rút học phí, kích hoạt thu hồi quyền truy cập. |
| `submission.created` | `submission` | `hnca-api` | `hnca-worker`, `n8n` | 5 lần | Internal | Học viên nộp bài tập mới từ Web hoặc Bot. |
| `submission.reviewed` | `submission` | `hnca-api` | `hnca-worker` | 5 lần, backoff | Internal | Giảng viên chấm điểm và nhận xét BTVN. |
| `escalation.created` | `escalation` | `hnca-api` | `hnca-worker` | 5 lần | Internal | Phiếu hỗ trợ mới được tạo từ Bot Telegram. |
| `escalation.assigned` | `escalation` | `hnca-api` | `hnca-worker` | 3 lần | Internal | Phân công Mentor/Trainer xử lý phiếu hỗ trợ. |
| `escalation.answered` | `escalation` | `hnca-api` | `hnca-worker` | 5 lần, backoff | Internal | Giảng viên trả lời phiếu hỗ trợ, cần gửi DM cho học viên. |
| `escalation.closed` | `escalation` | `hnca-api` | `n8n` | 3 lần | Internal | Đóng phiếu hỗ trợ sau khi học viên xác nhận xong. |
| `escalation.reopened` | `escalation` | `hnca-api` | `hnca-worker` | 3 lần | Internal | Học viên hỏi thêm, mở lại luồng trao đổi. |
| `notification.created` | `notification` | `hnca-api`/`worker` | `hnca-worker` | 5 lần, backoff | Restricted PII | Thông báo mới được tạo trong Sổ cái thông báo. |
| `notification.delivered` | `notification` | `hnca-worker` | `n8n` | 3 lần | Internal | Thông báo đã được gửi thành công qua Telegram/Web. |
| `notification.failed` | `notification` | `hnca-worker` | `n8n` | 3 lần | Internal | Gửi thông báo thất bại sau khi hết số lần retry. |
| `membership.reconciliation_needed`| `membership` | `hnca-worker` | `hnca-worker` | 3 lần | Internal | Phát hiện lệch trạng thái Telegram so với Enrollment. |
| `membership.action_dispatched`| `membership` | `hnca-worker` | `n8n` | 3 lần | Internal | Lệnh kick/mute thành viên đã được gửi sang Telegram. |
| `curriculum.published` | `curriculum` | `hnca-api` | `n8n` | 3 lần | Public | Phiên bản giáo trình được xuất bản chính thức. |
| `curriculum.cloned` | `curriculum` | `hnca-api` | `n8n` | 3 lần | Public | Giáo trình được nhân bản sang phiên bản draft mới. |
| `cohort.enrollment_opened` | `cohort` | `hnca-api` | `n8n` | 3 lần | Public | Lớp học chính thức mở cổng tuyển sinh. |
| `session.rescheduled` | `session` | `hnca-api` | `hnca-worker`, `n8n` | 5 lần, backoff | Public | Buổi học bị đổi lịch, kích hoạt thông báo khẩn cho lớp. |
| `form.submitted` | `form` | `hnca-api` | `n8n` | 3 lần | Confidential | Khảo sát / Đánh giá cuối khóa được gửi. |
| `file.uploaded` | `file` | `hnca-api` | *(chưa có, đăng ký sẵn — đóng CONTRA-07 2026-08-22)* | 3 lần | Internal | Generic Web upload hoàn tất (`POST /v1/storage/complete-upload`), metadata ghi vào `he_thong.file_uploads`. |

### 4.3. Quy Chuẩn Phân Loại & Che Giấu Thông Tin Cá Nhân (PII Masking)

* **Public:** Không chứa thông tin cá nhân (Lịch học, tên khóa, tên bài tập).
* **Internal:** Chứa ID hệ thống, trạng thái (User ID, Cohort ID, Ticket ID).
* **Confidential PII:** Số tiền giao dịch, mã đơn hàng, ghi chú tài chính ➔ Mask số tài khoản khi log: `****1234`.
* **Restricted PII:** Email, số điện thoại, họ tên học viên ➔ **Tuyệt đối KHÔNG đưa vào bot prompt hoặc logging console**. Khi truyền sang n8n qua Webhook phải được mã hóa HTTPS và ký HMAC.

---

## 5. State Machine Registry

Tất cả các thực thể trạng thái quan trọng trong hệ thống được quản lý bởi các máy trạng thái hữu hạn (Finite State Machines) nghiêm ngặt.

### 5.1. Máy Trạng Thái Ghi Danh (Enrollment Lifecycle)

```mermaid
stateDiagram-v2
    [*] --> pending: Đăng ký / Giữ chỗ
    pending --> active: Thanh toán thành công
    pending --> withdrawn: Hết hạn / Hủy đơn
    active --> suspended: Tạm ngưng (Kỷ luật / Chưa đóng đủ tiền)
    suspended --> active: Kích hoạt lại
    active --> completed: Hoàn thành khóa học
    active --> deferred: Bảo lưu học phí
    active --> refunded: Hoàn tiền học phí
    suspended --> refunded: Hoàn tiền học phí
    completed --> [*]
    withdrawn --> [*]
    deferred --> [*]
    refunded --> [*]
```

| Trạng Thái Hiện Tại | Trạng Thái Kế Tiếp | Trigger / Lệnh API | Owner | Side Effects (Hệ Quả Hệ Thống) |
|---|---|---|---|---|
| `pending` | `active` | `order.paid` (Payment Ingestion) | `hnca-worker` | Tạo token link Telegram, gửi email chào mừng, cấp quyền tham gia nhóm. |
| `pending` | `withdrawn` | `order.expired` hoặc Admin Cancel | `hnca-api` | Giải phóng sĩ số lớp học (`capacity`). |
| `active` | `suspended` | `POST /v1/enrollments/:id/suspend` | `hnca-api` | Sinh outbox event ➔ `hnca-worker` gọi Telegram API Mute học viên trong nhóm. |
| `suspended` | `active` | `POST /v1/enrollments/:id/unsuspend`| `hnca-api` | Sinh outbox event ➔ `hnca-worker` gọi Telegram API Unmute học viên. |
| `active` | `completed` | Tự động khi kết thúc Buổi 9 | `hnca-api` | Cấp chứng chỉ, gửi form khảo sát tốt nghiệp. |
| `active` | `deferred` | `POST /v1/enrollments/:id/defer` | `hnca-api` | Cộng số dư `tuition_credit_accounts`, sinh outbox ➔ Kick khỏi nhóm lớp. |
| `active` | `refunded` | `POST /v1/enrollments/:id/refund` | `hnca-api` | Ghi sổ hoàn tiền `refunds`, sinh outbox ➔ Kick khỏi nhóm lớp Telegram. |

---

### 5.2. Máy Trạng Thái Thành Viên Telegram (Telegram Membership Lifecycle)

```mermaid
stateDiagram-v2
    [*] --> pending_join: Bấm Link / Gửi Request
    pending_join --> member: Bot Approve (Active Enrollment)
    pending_join --> left: Bot Decline / User Cancel
    member --> restricted: Mute (Enrollment Suspended)
    restricted --> member: Unmute (Enrollment Active)
    member --> kicked: Kick (Refunded / Deferred / Withdrawn)
    member --> left: User tự rời nhóm
    restricted --> kicked: Kick
    kicked --> [*]
    left --> [*]
```

| Trạng Thái Hiện Tại | Trạng Thái Kế Tiếp | Trigger | Owner | Side Effects |
|---|---|---|---|---|
| `pending_join` | `member` | `chat_join_request` approved | `hnca-bot` | Cập nhật `telegram_chat_memberships`, gửi tin nhắn chào mừng trong nhóm. |
| `pending_join` | `left` | `chat_join_request` declined | `hnca-bot` | Cập nhật `telegram_chat_memberships(status = 'left')`, gửi DM hướng dẫn học viên. |
| `member` | `restricted` | Outbox Action: Mute member | `hnca-worker` | Gọi `restrictChatMember` (chặn gửi tin nhắn trong nhóm). |
| `restricted` | `member` | Outbox Action: Unmute member | `hnca-worker` | Gọi `restrictChatMember` (khôi phục toàn bộ quyền chat). |
| `member` / `restricted`| `kicked` | Outbox Action: Ban/Kick member | `hnca-worker` | Gọi `banChatMember` sau đó `unbanChatMember` (để học viên bị đẩy ra ngoài). |
| `member` | `left` | Event `chat_member` (user left) | `hnca-api` | Ghi nhận học viên tự rời nhóm, kích hoạt cảnh báo chăm sóc nếu đang `active`. |

---

### 5.3. Máy Trạng Thái Upload & Intent File (File Upload Lifecycle)

```mermaid
stateDiagram-v2
    [*] --> pending: Tạo Intent & Presigned URL
    pending --> uploaded: Client PUT file lên R2
    uploaded --> verified: Worker sniff Magic Bytes hợp lệ
    uploaded --> rejected: Magic Bytes sai / File rỗng / Quá cỡ
    verified --> attached: Gắn thành công vào BTVN (CAS Lock)
    pending --> expired: Quá hạn 2 giờ chưa upload
    rejected --> [*]: Xóa file R2
    expired --> [*]: Xóa file R2
    attached --> [*]
```

| Trạng Thái | Kế Tiếp | Trigger | Owner | Side Effects |
|---|---|---|---|---|
| `pending` | `uploaded` | Client hoàn tất tải file lên R2 | `hnca-api` | Kích hoạt xác thực server-side (Range GET 0-511 bytes). |
| `uploaded` | `verified` | Magic bytes khớp MIME cho phép | `hnca-api` | Đánh dấu file hợp lệ, sẵn sàng gắn vào bài nộp BTVN. |
| `uploaded` | `rejected` | Magic bytes không khớp MIME/Corrupted | `hnca-api` | Đánh dấu từ chối, lên lịch xóa file vật lý trên R2. |
| `verified` | `attached` | `POST /v1/assignments/submit` | `hnca-api` | Khóa `FOR UPDATE` chống double-attach, liên kết với `submission_id`. |
| `pending` / `uploaded` | `expired` | Quá hạn 2h (`expires_at < now()`) | `hnca-worker` | Orphan Cleanup Worker xóa object trên R2 và đánh dấu `expired`. |

---

### 5.4. Máy Trạng Thái Phiếu Hỗ Trợ Đóng Kín (Closed-Loop Escalation Lifecycle)

```mermaid
stateDiagram-v2
    [*] --> open: Học viên cần hỗ trợ từ Bot
    open --> assigned: Gán Trainer / Mentor
    open --> answered: Giảng viên trả lời trực tiếp qua Topic/Web
    assigned --> answered: Giảng viên trả lời
    answered --> closed: Học viên bấm [Đã hiểu] / Timeout 48h
    answered --> open: Học viên bấm [Cần hỏi thêm] / Phản hồi lại
    closed --> [*]
```

| Trạng Thái | Kế Tiếp | Trigger | Owner | Side Effects |
|---|---|---|---|---|
| `open` | `assigned` | Admin gán Mentor phụ trách | `hnca-api` | Thông báo cho Mentor qua Telegram/Web. |
| `open` / `assigned` | `answered` | Giảng viên reply tại Staff Topic / Web | `hnca-api` | Gửi tin nhắn chứa câu trả lời vào DM học viên kèm 2 nút bấm tương tác. |
| `answered` | `closed` | Học viên bấm `[✅ Đã hiểu]` hoặc sau 48h | `hnca-api` | Đóng ticket, cập nhật trạng thái trong Topic Staff Telegram. |
| `answered` | `open` | Học viên bấm `[❓ Cần hỏi thêm]` | `hnca-api` | Mở lại ticket, gửi tiếp câu hỏi vào thread Topic Staff. |

---

### 5.5. Máy Trạng Thái Lệnh Quản Trị Telegram Nền (Telegram Action Receipts)

```mermaid
stateDiagram-v2
    [*] --> pending: Sinh từ Outbox Event
    pending --> processing: Worker claim lease (30s)
    processing --> completed: Telegram API trả lời thành công
    processing --> failed: Telegram API lỗi (Network, Rate Limit)
    failed --> pending: Next retry time (Backoff 1m/5m/15m/1h)
    failed --> dead_letter: Quá 5 lần retry thất bại
    completed --> [*]
    dead_letter --> [*]: Báo động Staff Triage Topic
```

#### 5.5.1. Hợp Đồng `payload_json` Cho `telegram_action_receipts` (Freeze — Phase 3A task 3.1)

Worker đọc `outbox_events.payload_json` của event sinh ra receipt và ánh xạ `action_type` → Telegram API
(`apps/worker/src/modules/telegram/telegram-action.executor.ts`, §7.3). **Producer** (`telegram_notifier` task 3.2,
kênh telegram của delivery poller task 3.4, và mọi producer receipt về sau) **phải** tuân đúng hình dạng dưới đây —
đây là hợp đồng liên-task, không phải chi tiết cài đặt.

| `action_type` | Trường bắt buộc trong `payload_json` | Trường tuỳ chọn | Ghi chú |
|---|---|---|---|
| `send_dm`, `send_group`, `send_staff_topic` | `text` — **string, KHÔNG rỗng** | `message_thread_id` — **number** (JSON number, không phải chuỗi) | `message_thread_id` chỉ có nghĩa với topic của staff group |
| `create_invite_link` | — | — | Worker tự đặt `member_limit = 1`; link trả về nằm ở `external_result.invite_link` |
| `kick_member`, `ban`, `restrict_member`, `restrict`, `approve_join`, `decline_join` | — | — | Định danh người dùng lấy từ `he_thong.telegram_accounts` theo `user_id` của receipt, **không** lấy từ payload |

Quy tắc bắt buộc kèm theo:

* **Sai hình dạng ⇒ KHÔNG gửi bừa.** Thiếu/rỗng `text`, hoặc `action_type` ngoài bảng ánh xạ ⇒ worker ném lỗi
  hợp đồng (`status 400`) ⇒ `classifyError` xếp `terminal` ⇒ đi **thẳng** `dead_letter`, không quay vòng 5 attempt (§7.3).
* `message_thread_id` **không** được ép kiểu: chuỗi `"99"` bị bỏ qua như thể không có, vì gửi nhầm topic tệ hơn không gửi.
* `target_chat_id` / `user_id` / `enrollment_id` là **cột của receipt**, không nằm trong `payload_json`. Mọi giá trị
  BIGINT giữ dạng **chuỗi** suốt đường đi (chat_id supergroup vượt xa `2^53` là hợp lệ) — cấm `Number()` hoá trước khi so sánh.
* `enrollment_id` NULL là hợp lệ (receipt không gắn học viên). Khi đó R1 lớp 1 **và** R2 re-verify đều bị bỏ qua, tức
  `target_chat_id` đóng băng trong receipt sẽ **không** được đối chiếu lại với `cohorts.telegram_group_id` lúc thực thi —
  producer nào không gắn `enrollment_id` phải tự chịu trách nhiệm về tính đúng của `target_chat_id`.

---

## 6. Authentication, Authorization & Context Propagation

### 6.1. Web Authentication (User & Staff)
* **Nhà cung cấp danh tính:** Better Auth tích hợp trong `hnca-api`.
* **Cơ chế xác thực:** Session Cookie (`HttpOnly`, `SameSite=Lax`, `Secure`) cho Web Dashboard; Bearer JWT cho Mobile/PWA.
* **Mô hình phân quyền:** Resource-Based Role-Based Access Control (RBAC).
  - `super_admin`: Toàn quyền hệ thống, quản lý cấu hình, xem doanh thu.
  - `academic_admin`: Quản lý giáo trình, mở lớp, phân công giảng viên, hoãn/bảo lưu.
  - `finance_admin`: Quản lý cổng thanh toán, đối soát, duyệt hoàn tiền (`refund`).
  - `trainer` / `mentor`: Xem lớp được phân công, chấm BTVN, trả lời ticket hỗ trợ.
  - `student`: Xem bài học, tài nguyên, nộp BTVN, tạo ticket của lớp mình ghi danh `active`.

---

### 6.2. Bot Service Authentication & Actor Context Envelope

`hnca-bot` sử dụng **Service Secret Key** kết hợp **Actor Context Envelope** cho mọi API gửi sang `hnca-api`:

```http
POST /v1/bot/assignments/submit HTTP/1.1
Host: api.hnca.vn
Content-Type: application/json
X-Service-Key: sec_bot_9f8a7b6c5d4e3f2a1
Idempotency-Key: c9b2f678-745a-4b92-938e-8a12c4b8e192
X-Correlation-ID: corr_upd_10543298_step1
X-Bot-Actor-Telegram-User-Id: 987654321
X-Bot-Actor-Telegram-Chat-Id: -1001987654321
X-Bot-Actor-Message-Thread-Id: 0
X-Bot-Actor-Telegram-Update-Id: 10543298
```

#### Quy Tắc Phân Giải Ngữ Cảnh Phía Server (Server-Side Context Resolution):
1. `hnca-api` kiểm tra `X-Service-Key`. Nếu không khớp ➔ Trả về `401 Unauthorized`.
2. `hnca-api` tra cứu `he_thong.telegram_accounts WHERE telegram_user_id = X-Bot-Actor-Telegram-User-Id` để lấy `user_id`, rồi kiểm `nguoi_dung.is_active`. Ba kết quả (cập nhật 07/09/2026 — bản trước freeze `403 BOT_ACTOR_NOT_LINKED`, mã đó **chưa bao giờ tồn tại trong code**; §11.2 của `04. SPEC-api-v2.5.md` mới là Error Vocabulary có thật):
   - **Không thấy** và không phải route Bootstrap ➔ `401 UNAUTHORIZED`.
   - **Thấy nhưng `is_active = false`** ➔ `403 ACCOUNT_DEACTIVATED`. Mã RIÊNG, cố ý không gộp: `apps/bot` map câu trả lời cho học viên THEO MÃ, và câu của `UNAUTHORIZED` bảo họ đi gõ `/start` — với người vừa bị dừng tài khoản thì đó là vòng lặp không bao giờ xong.
   - **Thấy và đang hoạt động** ➔ gán actor, đi tiếp.
   ⚠️ Ba kết quả trên áp cho **route Class C**. Hai route Class B dưới đây KHÔNG dùng lỗi HTTP cho
   ca "chưa liên kết" và ca "bị vô hiệu hoá" — chúng trả kết quả nghiệp vụ trong body 200 theo hợp
   đồng riêng đã freeze; ca "đang hoạt động" thì vẫn approve/update bình thường:
   - `POST /v1/bot/join-requests/authorize` ➔ `200 { decision: "decline", reason: ... }` (§13.2)
   - `POST /v1/bot/memberships/sync` ➔ `200 { success: true, updated: false, message }` (CONTRA-11)

   > **Gọi bằng ROUTE PATH, không bằng mã `API-BOT-nn`, và đây không phải văn phong tuỳ tiện:**
   > file NÀY đánh số khác `04. SPEC-api-v2.5.md`. Ở đây `API-BOT-04` mới là *Authorize Join
   > Request*, còn `API-BOT-06`/`API-BOT-08` là *Create Upload Intent* / *Create Escalation Ticket*
   > (xem §3.1). Bản đầu của mục này 07/09/2026 chép nhầm mã từ file kia sang — review độc lập bắt.
   > Hai hệ đánh số cùng tồn tại là một cái bẫy có thật; route path thì không mơ hồ ở cả hai file.
3. `hnca-api` đối chiếu `X-Bot-Actor-Telegram-Chat-Id` với `he_thong.telegram_contexts` để xác định ngữ cảnh tương tác (`dm`, `cohort_group`, `forum_general`, `session_topic`, `staff_operations`).
4. **LLM Zero Authority:** LLM không bao giờ nhận `user_id` hay tự quyết định phân quyền. Quyền hạn hoàn toàn do Core giải quyết dựa trên Actor Context Envelope.

---

### 6.3. Worker Authentication & DB Isolation
* `hnca-worker` chạy chung mạng nội bộ (`hnca-net`) với Postgres và `hnca-api`.
* Sử dụng DB User chuyên dụng `hnca_worker_user` với quyền hạn giới hạn theo schema cần thiết.
* Tranh chấp tài nguyên xử lý nền được bảo vệ qua mẫu **Lease Claim với `FOR UPDATE SKIP LOCKED`**.

---

### 6.4. n8n Webhook HMAC Signature Protocol

Mọi webhook phát tán từ `hnca-worker` sang `n8n` đều được ký mật mã học:

* **Công thức tạo chữ ký:**
  $$\text{Signature} = \text{HMAC-SHA256}(\text{Key} = \text{N8N\_WEBHOOK\_SECRET}, \text{Message} = \text{Timestamp} + \text{"."} + \text{RawBody})$$
* **Headers gửi kèm:**
  - `X-HNCA-Signature`: `sha256=<hex_digest>`
  - `X-HNCA-Timestamp`: `<unix_timestamp_seconds>`
* **Quy tắc xác minh phía n8n:**
  1. Kiểm tra độ lệch thời gian: $|\text{CurrentTime} - \text{Timestamp}| \le 300\text{s}$ (Chống tấn công phát lại - Replay Attack).
  2. Tính toán lại HMAC trên raw body và đối chiếu thời gian hằng số (Timing-safe comparison).

---

### 6.5. Correlation ID & Distributed Tracing Contract
* Mọi request bắt đầu từ Web hoặc Bot Update phải sinh một `correlation_id` duy nhất dạng `UUIDv4` hoặc `<client>_<trace_id>`.
* `correlation_id` bắt buộc phải được truyền xuyên suốt:
  $$\text{Telegram Update} \longrightarrow \text{hnca-bot} \xrightarrow{\text{Envelope}} \text{hnca-api} \xrightarrow{\text{Transaction}} \text{outbox\_events} \longrightarrow \text{hnca-worker} \xrightarrow{\text{Webhook}} \text{n8n}$$
* Mọi dòng log ứng dụng và audit record đều phải đính kèm `correlation_id`.

---

## 7. Reliability, Concurrency & Failure Recovery Contract

### 7.1. Isolation-Safe Idempotency Store & CAS Fencing Protocol

Để đảm bảo an toàn tuyệt đối khi mạng chập chờn hoặc client gửi lại request nhiều lần, hệ thống sử dụng bảng `he_thong.idempotency_records` với cơ chế **Compare-And-Swap (CAS) Fencing**:

```
[Incoming Request with Idempotency-Key & Canonical Hash]
                       │
                       ▼
┌─────────────────────────────────────────────────────────────┐
│ Giai đoạn 1: Pre-Transaction Reservation & CAS Reclaim       │
│ INSERT INTO idempotency_records (...)                       │
│ ON CONFLICT (service_name, route, idempotency_key) DO UPDATE│
│ SET lock_token = gen_random_uuid(),                         │
│     lock_generation = idempotency_records.lock_generation+1 │
│ WHERE idempotency_records.status = 'processing'             │
│   AND idempotency_records.lease_expires_at < now()          │
│ RETURNING status, lock_token, response_body;                │
└──────────────────────────────┬──────────────────────────────┘
                               │
            ┌──────────────────┴──────────────────┐
            ▼                                     ▼
   [status == 'completed']              [status == 'processing']
            │                                     │
   Trả về response_body cached          Kiểm tra lock_token vừa lấy
   (HTTP Status tương ứng)                        │
                                        ┌─────────┴─────────┐
                                        ▼                   ▼
                                 [Khớp Lock Token]   [Không Khớp Lock]
                                        │                   │
                                Thực thi nghiệp vụ    Trả về HTTP 409
                                trong DB Transaction  CONCURRENT_REQUEST
                                        │
                                        ▼
┌─────────────────────────────────────────────────────────────┐
│ Giai đoạn 2: Commit Business Writes + Complete Idempotency   │
│ BEGIN TRANSACTION;                                          │
│   -- Ghi nghiệp vụ chính (Order, Submission, Outbox...)     │
│   UPDATE he_thong.idempotency_records                       │
│   SET status = 'completed',                                 │
│       response_status = 200,                                │
│       response_body = $result_json                          │
│   WHERE service_name = $svc AND idempotency_key = $key      │
│     AND lock_token = $my_lock_token;                        │
│ COMMIT;                                                     │
└─────────────────────────────────────────────────────────────┘
```

#### Công thức băm Canonical Request Hash (CONTRA-19 đóng, v3.5 — khớp `SPEC-api §9.1`/`SPEC-bot §3.1`):
$$\text{RequestHash} = \text{SHA-256}(\text{Method} + \text{":"} + \text{CanonicalRoute} + \text{":"} + \text{CanonicalPathParams} + \text{":"} + \text{SortedQueryParams} + \text{":"} + \text{TelegramUserId} + \text{":"} + \text{TelegramChatId} + \text{":"} + \text{MessageThreadId} + \text{":"} + \text{CanonicalJSON}(\text{Body}))$$

*Nếu request gửi lại với cùng `Idempotency-Key` nhưng `RequestHash` khác nhau ➔ API lập tức từ chối với mã lỗi `409 IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD`.*

---

### 7.2. Ingress Lease Fencing & Long-Polling Offset Policy

Đối với `hnca-bot` chạy Long-Polling với Telegram:
1. Khi nhận `Update`, Bot gọi `POST /v1/bot/updates/claim` để lấy `lease_token` và `lease_generation`.
2. Nếu `status == 'granted'`, Bot tiến hành xử lý tương tác.
3. Nếu xử lý kéo dài quá $20\text{s}$, Bot gọi `POST /v1/bot/updates/renew-lease`.
4. Sau khi gửi xong tin nhắn Telegram, Bot gọi `POST /v1/bot/updates/complete`.
5. **Chính sách Offset Telegram:** Bot chỉ commit offset với Telegram Bot API (`getUpdates(offset = update_id + 1)`) sau khi Update đã được đánh dấu `complete` hoặc `fail` trong Core Database.

---

### 7.3. Exponential Backoff, Jitter & Dead Letter Policy

Công thức chung cho mọi pipeline:

$$T_{\text{wait}} = \min(T_{\text{max}},\ T_{\text{base}} \times 2^{\text{attempt}-1}) \times (1 \pm \text{Jitter})$$

với `Jitter = 0.20` (random uniform trong $[0.8, 1.2]$), `attempt` bắt đầu từ 1.

**Jitter là bắt buộc, không phải tùy chọn.** Không có jitter, N event fail cùng lúc (ví dụ n8n sập) sẽ retry đồng loạt cùng thời điểm — thundering herd làm n8n sập lại ngay khi vừa hồi phục.

#### Retry Matrix theo Pipeline (Freeze v3.3)

Mỗi pipeline có đặc tính thất bại khác nhau nên không dùng chung một lịch retry. Đây là bảng chuẩn duy nhất; `SPEC-worker` và `SPEC-bot` phải tham chiếu bảng này, không được định nghĩa lại.

| Pipeline | Bảng | `T_base` | `T_max` | `max_attempts` | Tổng thời gian sống | Khi cạn attempts |
|---|---|---|---|---|---|---|
| **Outbox dispatch** (→ n8n) | `outbox_events` | 5s | 15m | 5 | ~30 phút | `status='dead_letter'` + alert Topic Staff Triage |
| **Notification delivery** | `notification_deliveries` | 30s | 1h | 5 | ~2 giờ | `status='dead_letter'`, notification vẫn hiển thị trên Web |
| **Telegram action** (kick/mute/invite) | `telegram_action_receipts` | 1m | 1h | 5 | ~2.5 giờ | `status='dead_letter'` + alert Staff (cần can thiệp tay) |
| **Payment inbox** | `payment_provider_events` | 1m | 6h | 8 | ~24 giờ | `processing_status='failed'` + **bắt buộc** tạo `payment_reconciliation_cases` |
| **Telegram ingress** (bot claim) | `telegram_update_receipts` | — | — | 3 | — | Bot gọi `POST /v1/bot/updates/fail` với `reason='dead_letter'` |

**Ghi chú thiết kế:**
- **Outbox dispatch** aggressive nhất (base 5s): n8n sập thường là sự cố ngắn, và event tồn đọng làm chậm mọi thứ phía sau.
- **Payment inbox** kiên nhẫn nhất (8 attempts / 24h): đây là tiền. Thà retry lâu còn hơn đẩy vào dead_letter rồi cần người xử lý tay. Và **không bao giờ** để một payment event chết im lặng — luôn phải sinh reconciliation case.
- **Telegram action** base 1m vì lỗi thường là 429 rate limit hoặc user đã rời nhóm — retry ngay không giúp gì.
- `429` từ Telegram có `Retry-After: X` → dùng **giá trị X** thay cho công thức backoff, không cộng dồn.

#### Phân biệt Retryable vs Terminal (bắt buộc)

Không phải lỗi nào cũng đáng retry. Retry một lỗi terminal là lãng phí 5 lần và làm chậm hàng đợi.

| Loại lỗi | Ví dụ | Xử lý |
|---|---|---|
| **Retryable** | timeout, `ECONNRESET`, HTTP `408`/`429`/`5xx`, Postgres deadlock (`40P01`), serialization failure (`40001`) | Tăng `attempts`, lùi `next_attempt_at` theo backoff |
| **Terminal** | HTTP `4xx` (trừ 408/429), payload sai schema, FK violation, `user_id` không tồn tại, Telegram `Forbidden: bot was blocked by the user` | **Không retry.** Đi thẳng `dead_letter` với `last_error` ghi rõ lý do |
| **Lease expiry** | worker crash / OOM | Reclaim theo §2.4, **`attempts` không tăng** (`INV-LEASE-01`) |

#### Dead Letter Contract

Mọi row vào `dead_letter` phải có `dead_letter_metadata JSONB` với tối thiểu:

```json
{
  "failed_at": "2026-08-20T10:00:00.000Z",
  "attempts": 5,
  "last_error_class": "HttpError",
  "last_error_message": "n8n returned 502 Bad Gateway",
  "consumer_name": "n8n_dispatcher",
  "correlation_id": "req_88a9c1"
}
```

- **Zero Sensitive Data Invariant vẫn áp dụng** cho `dead_letter_metadata`: không lưu presigned URL, raw BTVN, token, credential.
- Dead letter **không tự động replay**. Replay là hành động thủ công của Staff (đặt lại `status='pending'`, `attempts=0`, `next_attempt_at=now()`) sau khi đã sửa nguyên nhân gốc.
- Alert bắt buộc: mỗi row mới vào `dead_letter` phải phát một tin nhắn vào Topic Staff Triage trong vòng 5 phút (do `modules/reconciliation` cron đảm nhiệm).

---

### 7.4. Ma Trận Khôi Phục Sự Cố Hệ Thống (Failure Recovery Matrix)

| Kịch Bản Sự Cố | Service Phát Hiện | Cơ Chế Phát Hiện | Hành Động Tự Động Khôi Phục | Hành Động Can Thiệp Thủ Công |
|---|---|---|---|---|
| **Webhook Cổng Thanh toán timeout / rớt mạng** | `hnca-worker` | SePay retry hoặc Payment Cursor Polling 15m. | Ingest vào Inbox `dang_ky.payment_provider_events`, tự động claim và xử lý đối soát. | Nếu sai lệch số tiền $\to$ Báo Case Hub để Admin duyệt thủ công. |
| **Học viên chuyển tiền khi Lớp học vừa hết chỗ** | `hnca-worker` | Pre-Allocation Capacity Check thất bại (`INV-006`). | Ghi nhận tiền vào `dang_ky.payments`, **KHÔNG tạo enrollment**, tự động tạo `payment_reconciliation_cases`. | Admin chuyển lớp khác hoặc thực hiện hoàn tiền (`refund`). |
| **Bot Crash giữa lúc xử lý Telegram Update** | `hnca-api` | Ingress Lease hết hạn (`lease_expires_at < now()`). | Ingress Reclaim Cron mở lại trạng thái để instance khác claim lại Update. | Không cần can thiệp. |
| **Telegram API trả về mã lỗi 429 Too Many Requests** | `packages/telegram-gateway` | HTTP Status 429 kèm header `Retry-After: X`. | Shared Rate Limiter tự động pause lane tương ứng trong $X$ giây, đưa tin nhắn vào queue retry. | Không cần can thiệp. |
| **File BTVN tải lên R2 nhưng không bấm Nộp** | `hnca-worker` | Orphan Cleanup Cron chạy mỗi giờ quét `upload_intents` có `expires_at < now()`. | Gọi S3 Delete Object trên R2, cập nhật `upload_intents(status = 'expired')`. | Không cần can thiệp. |
| **Học viên bị kick khỏi nhóm nhưng trạng thái DB vẫn member** | `hnca-worker` | Remote-State Reconciliation Cron chạy định kỳ 15m gọi `getChatMember`. | Phát hiện lệch trạng thái $\to$ Tự động cập nhật `telegram_chat_memberships` về `kicked` hoặc `left`. | Cảnh báo CSKH nếu học viên đang có enrollment `active`. |
| **n8n Webhook endpoint bị sập (502/504)** | `hnca-worker` | Worker nhận lỗi HTTP $\ge 500$ khi dispatch outbox event. | Tăng `attempts + 1`, lùi `next_attempt_at` theo Exponential Backoff. Event an toàn trong Postgres. | Khởi động lại container n8n. |

---

## 8. Telegram Integration & Gateway Contract

### 8.1. Telegram ID Taxonomy & Context Resolution

```sql
-- Context Type Enumeration trong he_thong.telegram_contexts
'dm'               -- Direct Message 1-1 giữa Học viên và Bé Thông
'cohort_group'     -- Supergroup chính của từng Khóa Lớp (HNCA K01, K02)
'forum_general'    -- Diễn đàn chung toàn bộ học viên HNCA
'session_topic'    -- Topic diễn đàn theo từng buổi học (B1 -> B9)
'staff_operations' -- Nhóm / Topic nội bộ của Giảng viên & Trợ giảng tiếp nhận Escalation
```

### 8.2. Two-Phase Join Request Protocol

Để đảm bảo không bao giờ duyệt nhầm người lạ vào nhóm lớp:

```mermaid
sequenceDiagram
    autonumber
    actor Student as Học viên
    participant TG as Telegram Supergroup
    participant Bot as hnca-bot
    participant Core as hnca-api
    participant DB as PostgreSQL

    Student->>TG: Bấm Link Mời (creates_join_request = true)
    TG->>Bot: Event chat_join_request (user_id, chat_id)
    Note over Bot,Core: Phase 1: Authorize (Zero Telegram Action)
    Bot->>Core: POST /v1/bot/join-requests/authorize
    Core->>DB: Kiểm tra telegram_accounts + enrollments(status = 'active')
    DB-->>Core: Khớp Enrollment K01 (user_id: 105)
    Core->>DB: INSERT INTO lop_hoc.telegram_join_requests (decision = 'approve', nonce)
    Core-->>Bot: HTTP 200 { decision: 'approve', join_request_id: 450, nonce: '...' }
    
    Note over Bot,TG: Phase 2: Execute & Complete
    alt decision == 'approve'
        Bot->>TG: bot.api.approveChatJoinRequest(chat_id, user_id)
    else decision == 'decline'
        Bot->>TG: bot.api.declineChatJoinRequest(chat_id, user_id)
    end
    TG-->>Bot: Execution Result (Success / Error)
    Bot->>Core: POST /v1/bot/join-requests/complete (join_request_id, nonce, status)
    Core->>DB: UPDATE telegram_chat_memberships (status = 'member')
    Core-->>Bot: HTTP 200 OK
    Bot->>TG: Gửi tin nhắn chào mừng học viên vào nhóm
```

---

### 8.3. Shared Distributed Rate Limiter (`packages/telegram-gateway`)

Để không bao giờ vượt quá ngưỡng giới hạn khắt khe của Telegram Bot API ($30\text{ msg/s}$ toàn bot, $1\text{ msg/s}$ trên từng nhóm/chat):

* **Kiến trúc:** Token Bucket phân tán trên Redis dùng chung giữa `hnca-bot` và `hnca-worker`.
* **Phân Làn Ưu Tiên (Dual-Lane Priority):**
  - **Urgent Lane ($15\text{ rps}$ ceiling):** Dành riêng cho tin nhắn phản hồi trực tiếp của học viên trong DM/Nhóm, lệnh duyệt Join Request, và cảnh báo khẩn cấp.
  - **Batch Lane ($10\text{ rps}$ ceiling):** Dành cho `hnca-worker` gửi thông báo lịch học hàng loạt, broadcast thông báo lớp, và n8n automation.
  - **Global Ceiling Buffer:** $5\text{ rps}$ dự phòng chống giật spike.
* **Per-Chat Serializer:** Sử dụng Redis Lock hoặc local keyed-queue để đảm bảo không bao giờ gửi quá $1\text{ msg/s}$ trên cùng một `telegram_chat_id`.

---

### 8.4. Quyền Hạn Bắt Buộc Của Bot Trong Nhóm Telegram

* **Quyền BẮT BUỘC phải cấp khi thêm bot vào nhóm:**
  - `can_invite_users = true` (Để tạo invite links và duyệt join requests).
  - `can_restrict_members = true` (Để mute/kick học viên khi thay đổi trạng thái enrollment).
* **Quyền CÓ ĐIỀU KIỆN:**
  - `can_manage_topics = true` (Bắt buộc nếu nhóm lớp bật tính năng Forum Topics).
* **Quyền BỊ CẤM TUYỆT ĐỐI (Security Invariant):**
  - `can_promote_members = false` (Không cấp quyền quản trị cho bot khác/user).
  - `can_delete_messages = false` (Bot không được phép xóa tin nhắn của học viên).

---

## 9. RAG, Knowledge Retrieval & AI Boundary Contract

### 9.1. Phân Quyền & Ranh Giới Quyết Định của Trợ Lý AI

```
┌────────────────────────────────────────────────────────────────────────┐
│                        AI TRUST BOUNDARY RULES                         │
├──────────────────────────────────┬─────────────────────────────────────┤
│      AI ĐƯỢC PHÉP (ALLOWED)      │       AI BỊ CẤM (FORBIDDEN)         │
├──────────────────────────────────┼─────────────────────────────────────┤
│ • Giải thích kiến thức bài học   │ ❌ Tự ý cấp quyền truy cập lớp học  │
│   dựa trên tài liệu RAG đã cấp.  │ ❌ Tự ý xác nhận đã đóng học phí.   │
│ • Tra cứu lịch học, deadline qua │ ❌ Tự chấm BTVN đạt/không đạt       │
│   Tool Calling có xác thực.      │    (Chỉ Trainer/Mentor được chấm).  │
│ • Hướng dẫn học viên cách nộp bài│ ❌ Tự ý thay đổi sĩ số/giá tiền.    │
│   hoặc format câu lệnh kỹ thuật. │ ❌ Nhận diện hoặc xử lý mật khẩu/   │
│ • Tạo ticket chuyển tiếp khi gặp │    thông tin thẻ ngân hàng.         │
│   câu hỏi ngoài tầm hiểu biết.   │ ❌ Trả lời kiến thức của khóa học   │
│ • Tự động trích dẫn bài học/video│    mà học viên chưa ghi danh.       │
└──────────────────────────────────┴─────────────────────────────────────┘
```

### 9.2. Server-Resolved Entitlement & Context Cache API

1. Khi học viên hỏi một câu hỏi kiến thức, `hnca-bot` gọi `POST /v1/bot/rag/query`.
2. `hnca-api` **tự động kiểm tra danh sách `cohort_id` mà học viên đang có `enrollments(status = 'active')`**.
3. `hnca-api` giới hạn không gian tìm kiếm Vector DB (`LanceDB`) **CHỈ trong phạm vi các bài học đã được mở (`published` và buổi học đã diễn ra)** của đúng lớp học đó.
4. **Untrusted Document Invariant:** Mọi tài liệu vector trả về cho LLM đều được đóng gói trong tag phân tách `<curriculum_context>` kèm chỉ thị hệ thống chống Prompt Injection từ tài liệu ngoài.

### 9.3. Tiêu Chuẩn Trích Dẫn & Phân Giải Đa Khóa Học (Disambiguation)
* **Quy chuẩn trích dẫn bắt buộc:** Mọi câu trả lời từ RAG bắt buộc phải đính kèm nguồn: `[Bài X: Tên Bài Học - Phút MM:SS]` hoặc `[Slide Bài X, Trang Y]`.
* **Phân giải đa khóa học:** Nếu học viên tham gia cùng lúc $> 1$ khóa học đang mở (ví dụ: vừa học Cơ Bản vừa học Nâng Cao), khi học viên hỏi chung chung *"Hạn nộp bài tập khi nào?"*, Bot bắt buộc phải hiển thị menu chọn khóa học (`InlineKeyboardMarkup`) thay vì tự suy đoán.

---

## 10. Deployment Topology & Environment Configuration

### 10.1. Sơ Đồ Cấu Hình Hạ Tầng & Mạng Phân Tách

```
┌────────────────────────────────────────────────────────────────────────┐
│                        CLOUDFLARE EDGE NETWORK                         │
│   • DNS, SSL Termination, DDoS Protection, CDN                         │
│   • Cloudflare R2 Bucket: hnca-storage-prod (Private, S3 API)          │
└───────────────────┬────────────────────────────────┬───────────────────┘
                    │                                │
                    ▼ (Public HTTPS)                 ▼ (Public HTTPS)
        ┌───────────────────────┐        ┌───────────────────────────────┐
        │      VERCEL EDGE      │        │     PANDIFY VPS (Coolify)     │
        │   ┌───────────────┐   │        │   ┌───────────────────────┐   │
        │   │   hnca-web    │   │        │   │       hnca-bot        │   │
        │   │ (Next.js App) │   │        │   │ (Node.js/grammY)      │   │
        │   └───────┬───────┘   │        │   └──────────┬────────────┘   │
        └───────────┼───────────┘        └──────────────┼────────────────┘
                    │                                   │
                    │ HTTP REST (Session/Bearer)        │ HTTP REST (Service Key)
                    │                                   ▼ (Internal Docker Network)
                    │                    ┌───────────────────────────────┐
                    │                    │   Coolify Network: hnca-net   │
                    └───────────────────▶│   ┌───────────────────────┐   │
                                         │   │       hnca-api        │   │
                                         │   │ (Port 3001, Express)  │   │
                                         │   └──────────┬────────────┘   │
                                         │              │                │
                                         │   ┌──────────┴────────────┐   │
                                         │   │      hnca-worker      │   │
                                         │   │ (Outbox/Inbox Runner) │   │
                                         │   └──────────┬────────────┘   │
                                         │              │                │
                                         │   ┌──────────┴────────────┐   │
                                         │   │  postgres-hnca-prod   │   │
                                         │   │     (PostgreSQL 16)   │   │
                                         │   └───────────────────────┘   │
                                         │   ┌───────────────────────┐   │
                                         │   │      redis-hnca       │   │
                                         │   │    (Redis 7 Cache)    │   │
                                         │   └───────────────────────┘   │
                                         └───────────────────────────────┘
```

### 10.2. Quy Định Network Isolation Cốt Lõi
* `postgres-hnca-prod` và `redis-hnca` **tuyệt đối không mở port ra Public Internet**.
* `hnca-api` và `hnca-worker` là hai thành phần duy nhất được gắn vào Docker network `hnca-net` để kết nối Postgres.
* `hnca-bot` gọi `hnca-api` qua network alias tĩnh: `http://hnca-api:3001`.
* `hnca-web` gọi `hnca-api` qua Public Domain có HTTPS (`https://api.hnca.vn`).

---

### 10.3. Bảng Tham Chiếu Biến Môi Trường (Environment Variables Registry)

| Component | Tên Biến Môi Trường | Mục Đích Sử Dụng | Yêu Cầu Bảo Mật |
|---|---|---|---|
| `hnca-api` | `DATABASE_URL` | Chuỗi kết nối PostgreSQL 16 (`postgres://...`). | 🔴 Cực kỳ bảo mật, không log. |
| `hnca-api` | `BETTER_AUTH_SECRET` | Khóa ký Session & Token của Better Auth. | 🔴 Mật mã học, $\ge 32$ ký tự. |
| `hnca-api` | `BOT_SERVICE_SECRET` | Secret Key xác thực request từ `hnca-bot`. | 🔴 Mật khẩu dùng chung API-Bot. |
| `hnca-api` | `BOT_SERVICE_SECRET_PREVIOUS` (optional) | Dual-secret rotation overlap window — `08. SPEC-security.md §5.3`, đóng S-03. Chỉ set trong lúc rotate `BOT_SERVICE_SECRET`; không mặc định. | 🔴 Cùng lớp nhạy cảm với `BOT_SERVICE_SECRET`. |
| `hnca-api` | `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | Cấp phép sinh Presigned PUT/GET URLs cho Cloudflare R2. | 🔴 Quyền ghi Cloudflare Storage. |
| `hnca-api` | `SEPAY_WEBHOOK_TOKEN` | Token xác thực Webhook từ cổng thanh toán SePay. | 🔴 Khóa xác thực tài chính. |
| `hnca-worker`| `DATABASE_URL` | Chuỗi kết nối PostgreSQL dành riêng cho Worker. | 🔴 Cực kỳ bảo mật. |
| `hnca-worker`| `REDIS_URL` | Chuỗi kết nối Redis Rate Limiter (`redis://...`). | 🟡 Nội bộ VPS. |
| `hnca-worker`| `TELEGRAM_BOT_TOKEN` | Token Bot Telegram phục vụ gửi thông báo và quản trị nhóm. | 🔴 Khóa điều khiển Bot Telegram. |
| `hnca-worker`| `N8N_WEBHOOK_URL` / `N8N_WEBHOOK_SECRET` | URL và khóa HMAC ký webhook gửi sang n8n. | 🔴 Khóa ký dữ liệu liên hệ thống. |
| `hnca-bot` | `TELEGRAM_BOT_TOKEN` | Token Bot Telegram dùng cho grammY Long Polling. | 🔴 Khóa điều khiển Bot Telegram. |
| `hnca-bot` | `HNCA_API_URL` | Địa chỉ nội bộ gọi `hnca-api` (`http://hnca-api:3001`). | 🟢 URL nội bộ. |
| `hnca-bot` | `BOT_SERVICE_SECRET` | Secret Key gửi trong header `X-Service-Key`. | 🔴 Khớp với cấu hình của API. |
| `hnca-bot` | `AI_PROVIDER` / `AI_API_KEY` | Provider LLM (Anthropic Claude / OpenAI / Gemini). | 🔴 API Key dịch vụ AI. |

---

## 11. Cross-System Integration Acceptance Tests

Hệ thống bắt buộc phải vượt qua 10 kịch bản kiểm thử tích hợp đầu-cuối (End-to-End Cross-System Acceptance Scenarios) trước khi đưa vào vận hành thực tế:

### Kịch Bản 1: Thanh Toán Thành Công ➔ Kích Hoạt Ghi Danh ➔ Cấp Quyền Telegram
* **Điều kiện ban đầu:** Học viên A mua khóa học K01 (còn chỗ), quét mã VietQR chuyển tiền đúng cú pháp.
* **Luồng tích hợp:**
  1. Cổng thanh toán gửi Webhook ➔ `hnca-api` ghi vào `dang_ky.payment_provider_events` (HTTP 200 Fast ACK).
  2. `hnca-worker` claim event, kiểm tra số tiền và sĩ số $\to$ Ghi `dang_ky.payments` và `dang_ky.payment_allocations`.
  3. `hnca-worker` cập nhật `dang_ky.orders(status = 'paid')` và tạo `lop_hoc.enrollments(status = 'active')`.
  4. Core sinh `he_thong.telegram_link_tokens` và phát domain event `enrollment.status_changed` sang Outbox.
  5. `hnca-worker` bắn webhook sang `n8n` để gửi email kích hoạt kèm Magic Link và link Telegram Bot.
  6. Học viên bấm link vào Bot Telegram (`/start link_<token>`) ➔ Bot gọi API `/v1/bot/telegram/link`.
  7. Core bind `telegram_accounts`, trả về Invite Link có `creates_join_request = true`.
  8. Học viên bấm vào Link nhóm ➔ Bot tiếp nhận `chat_join_request` ➔ Thực thi Two-Phase Protocol ➔ Tự động duyệt vào nhóm và gửi tin nhắn chào mừng.
* **Kết quả kỳ vọng:** Học viên ở trạng thái `active`, vào đúng nhóm lớp, `telegram_chat_memberships` ghi nhận `status = 'member'`.

---

### Kịch Bản 2: Hoàn Tiền Học Phí ➔ Thu Hồi Quyền Truy Cập Telegram
* **Điều kiện ban đầu:** Học viên A đang học lớp K01, Admin duyệt hoàn tiền trên Web (`POST /v1/enrollments/:id/refund`).
* **Luồng tích hợp:**
  1. `hnca-api` cập nhật `enrollments(status = 'refunded')`, ghi `dang_ky.refunds`, sinh outbox event `enrollment.refunded`.
  2. `hnca-worker` tiêu thụ outbox event, tạo `he_thong.telegram_action_receipts(action_type = 'kick_member')`.
  3. `hnca-worker` gọi `packages/telegram-gateway` ➔ Thực thi `banChatMember` sau đó `unbanChatMember` trên Telegram Group K01.
  4. Cập nhật `telegram_chat_memberships(status = 'kicked')`.
* **Kết quả kỳ vọng:** Học viên bị đẩy ra khỏi nhóm lớp Telegram ngay lập tức; không thể truy cập tài liệu bài học trên Web.

---

### Kịch Bản 3: Nộp BTVN Bằng File Từ Telegram ➔ Hiển Thị Trên Dashboard Giảng Viên
* **Điều kiện ban đầu:** Học viên A dùng lệnh `/nopbai` trong DM Telegram, chọn Bài 2 và đính kèm file ZIP ($10\text{MB}$).
* **Luồng tích hợp:**
  1. Bot gọi `POST /v1/bot/storage/upload-intent` ➔ Core trả về `upload_intent_id` và Presigned PUT URL.
  2. Bot tải file từ Telegram Server và PUT trực tiếp lên Cloudflare R2.
  3. Bot gọi `POST /v1/bot/assignments/submit` kèm `upload_intent_id`.
  4. Core thực hiện Range GET 512 bytes đầu tiên để xác thực Magic Bytes (chuẩn ZIP `50 4B 03 04`).
  5. Core khóa `FOR UPDATE` intent, tạo bản ghi `lop_hoc.assignment_submissions(status = 'submitted')`.
  6. Giảng viên mở Web Dashboard ➔ Thấy bài nộp mới của học viên A kèm link tải file an toàn.
* **Kết quả kỳ vọng:** Bài tập được nộp thành công, chống double-attach, hiển thị đầy đủ trên Web.

---

### Kịch Bản 4: Giảng Viên Chấm Bài Trên Web ➔ Bắn Thông Báo Telegram Cho Học Viên
* **Điều kiện ban đầu:** Giảng viên chấm bài trên Web (`POST /v1/submissions/:id/review`), chấm Đạt kèm lời khen.
* **Luồng tích hợp:**
  1. `hnca-api` ghi nhận `submission_reviews`, cập nhật `assignment_submissions(status = 'passed')`.
  2. Core tạo bản ghi trong `he_thong.notifications` và `he_thong.notification_deliveries(channel = 'telegram')`.
  3. `hnca-worker` claim delivery job ➔ Gọi Telegram Gateway gửi tin nhắn DM cho học viên kèm chi tiết điểm và nhận xét.
  4. Cập nhật `notification_deliveries(status = 'sent')`.
* **Kết quả kỳ vọng:** Học viên nhận được tin nhắn thông báo kết quả tức thì trong DM Bot Telegram.

---

### Kịch Bản 5: Học Viên Tạo Ticket Hỗ Trợ ➔ Giảng Viên Trả Lời Trực Tiếp Trong Topic Staff
* **Điều kiện ban đầu:** Học viên hỏi bài tập kỹ thuật trong DM Bot, Bot không giải quyết được và hỏi ý kiến tạo Ticket.
* **Luồng tích hợp:**
  1. Học viên bấm `[Tạo phiếu hỗ trợ]` ➔ Bot gọi `POST /v1/bot/escalations`.
  2. Core tạo `ho_tro.escalation_tickets(status = 'open')` và `he_thong.notification_deliveries`.
  3. `hnca-worker` bắn tin nhắn vào Topic Staff trên Telegram chứa nội dung câu hỏi và thông tin học viên.
  4. Giảng viên bấm Reply trực tiếp trên tin nhắn trong Topic Staff Telegram.
  5. Bot bắt event message reply ➔ Gọi `POST /v1/bot/escalations/resolve-reply`.
  6. Core phân giải ticket từ thread message, lưu vào `ho_tro.escalation_messages`, chuyển trạng thái `answered`.
  7. Bot gửi câu trả lời của Giảng viên vào DM học viên kèm 2 nút: `[✅ Đã hiểu]` và `[❓ Cần hỏi thêm]`.
* **Kết quả kỳ vọng:** Luồng trao đổi đóng kín (closed-loop) hai chiều giữa Telegram DM học viên và Topic Staff của Giảng viên hoạt động trơn tru.

---

### Kịch Bản 6: n8n Nhận Sự Kiện Đúng 1 Lần Duy Nhất (Idempotent Webhook Delivery)
* **Điều kiện ban đầu:** Lớp học đổi lịch buổi học (`session.rescheduled`).
* **Luồng tích hợp:**
  1. `hnca-worker` gửi Webhook sang n8n kèm header `X-HNCA-Signature` và `event_id`.
  2. n8n xử lý nhưng kết nối mạng chập chờn khiến worker không nhận được ACK $\to$ Worker retry sau 1 phút.
  3. n8n tiếp nhận request lần 2, kiểm tra `event_id` trong Deduplication Key store của n8n $\to$ Bỏ qua xử lý lặp, trả về HTTP 200.
  4. Worker ghi nhận `he_thong.consumer_processed_events` hoàn tất.
* **Kết quả kỳ vọng:** Học viên chỉ nhận duy nhất 1 email/tin nhắn thông báo đổi lịch, không bị spam tin lặp lại.

---

### Kịch Bản 7: Race Condition Hai Request Nộp Bài Cùng Lúc (Idempotency CAS Fencing)
* **Điều kiện ban đầu:** Do chập chờn mạng, client Telegram gửi liên tiếp 2 request nộp BTVN với cùng `Idempotency-Key` trong khoảng thời gian $50\text{ms}$.
* **Luồng tích hợp:**
  1. Request 1 đến Core $\to$ Insert `idempotency_records` thành công với `status = 'processing'` và `lock_token = T1`.
  2. Request 2 đến Core $\to$ Kiểm tra thấy bản ghi đang `processing` và lease còn hiệu lực $\to$ Lập tức trả về `409 CONCURRENT_REQUEST_IN_PROGRESS`.
  3. Request 1 xử lý xong, commit transaction và cập nhật `status = 'completed'` kèm `response_body`.
  4. Nếu sau đó Request 3 gửi lại $\to$ Core đọc cache từ `idempotency_records` và trả về kết quả thành công ngay lập tức mà không thực thi lại logic DB.
* **Kết quả kỳ vọng:** Không tạo 2 bản ghi nộp bài trùng lặp; bảo toàn tính toàn vẹn dữ liệu.

---

### Kịch Bản 8: Đột Biến Tin Nhắn Vượt Ngưỡng Telegram API (Dual-Lane Rate Limiter)
* **Điều kiện ban đầu:** Worker phát tán broadcast thông báo cho $500$ học viên cùng lúc trong khi học viên B đang chat 1-1 với Bot.
* **Luồng tích hợp:**
  1. Shared Rate Limiter đưa tin nhắn broadcast vào **Batch Lane** (giới hạn $10\text{ rps}$).
  2. Tin nhắn chat 1-1 của học viên B được đưa vào **Urgent Lane** (giới hạn $15\text{ rps}$).
  3. Urgent Lane được ưu tiên nhả token trước $\to$ Học viên B nhận phản hồi tức thì ($< 1.5\text{s}$).
  4. Broadcast 500 tin nhắn được nhả đều đặn theo token bucket mà không gây lỗi Telegram `429 Too Many Requests`.
* **Kết quả kỳ vọng:** Hệ thống không bao giờ bị nghẽn tin nhắn tương tác trực tiếp; tuân thủ tuyệt đối quota Telegram.

---

### Kịch Bản 9: Đối Soát Tự Động Trạng Thái Thành Viên Telegram (Remote-State Reconciler)
* **Điều kiện ban đầu:** Học viên tự bấm rời khỏi nhóm lớp trên Telegram nhưng do bot offline lúc đó nên event bị miss.
* **Luồng tích hợp:**
  1. Cronjob định kỳ 15 phút của `hnca-worker` kích hoạt quét đối soát.
  2. Worker gọi API Telegram `getChatMember(chat_id, user_id)` để lấy trạng thái thực tế trên server Telegram.
  3. Phát hiện trạng thái thực tế là `left` trong khi DB Core đang lưu `member`.
  4. Worker tự động cập nhật `telegram_chat_memberships(status = 'left')` và phát sinh sự kiện audit log.
* **Kết quả kỳ vọng:** Cơ sở dữ liệu tự động chữa lành và đồng bộ trạng thái thực tế (Eventual Consistency).

---

### Kịch Bản 10: Học Viên Học Song Song Hai Khóa (Multi-Cohort Disambiguation Flow)
* **Điều kiện ban đầu:** Học viên A đang có 2 enrollment `active` tại cả lớp K01 (Cơ bản) và K02 (Nâng cao).
* **Luồng tích hợp:**
  1. Học viên gõ tin nhắn vào DM Bot: *"Buổi học tiếp theo của mình vào thứ mấy?"*
  2. Bot gọi Core API $\to$ Core phát hiện có 2 lớp học `active` $\to$ Trả về danh sách options.
  3. Bot không tự suy đoán, hiển thị Inline Keyboard:
     `[Lớp K01 - HNCA Cơ Bản]` | `[Lớp K02 - HNCA Nâng Cao]`
  4. Học viên bấm chọn `K02` $\to$ Bot gọi tool `get_upcoming_sessions` với `cohort_id = 2` và trả về đúng lịch học của lớp Nâng cao.
* **Kết quả kỳ vọng:** Không trộn lẫn thông tin hoặc tài liệu giữa các lớp học khác nhau.

---

## 12. Cross-SPEC Conflict Identification & Open Questions Hub

Để đồng bộ hoàn toàn giữa `SPEC-web.md` (v4.7) và `SPEC-bot.md` (v4.0), bảng tổng hợp dưới đây xác định các điểm khác biệt và chốt quy chuẩn kỹ thuật chính thức:

### 12.1. Ma Trận Đối Chiếu & Điểm Chốt Thống Nhất (The Gold Standard Consensus)

| Hạng Mục Kỹ Thuật | Trạng Thái trong `SPEC-web` (v4.7) | Trạng Thái trong `SPEC-bot` (v4.0) | **Quy Chuẩn Thống Nhất Chính Thức (SPEC-cross v1.0)** |
|---|---|---|---|
| **Sổ Cái Thông Báo (Notification Ledger)** | Chỉ hỗ trợ gửi cho cá nhân User (`user_id NOT NULL`). | Mở rộng hỗ trợ gửi tới Cả Nhóm / Staff Topic (`target_type`, `telegram_context_id`, `user_id NULLABLE`). | **Chốt theo `SPEC-bot`:** `he_thong.notifications` cho phép `user_id NULLABLE` khi gửi tới Group Context/Staff Topic; `notification_deliveries` dùng chung cho toàn bộ kênh. |
| **Bảo Mật File Upload BTVN** | Client gửi metadata, server kiểm tra `HEAD Object` trên R2. | Giao thức Upload Intent 2 giai đoạn kèm Range GET (0-511 bytes) kiểm tra Magic Bytes & CAS Lock. | **Chốt theo `SPEC-bot`:** Áp dụng đầy đủ `lop_hoc.upload_intents` + Sniff Magic Bytes phía server + Double-Attach Defense (`FOR UPDATE`). |
| **Quản Lý Phiếu Hỗ Trợ (Escalation)** | Bảng đơn `ho_tro.escalation_tickets` lưu 1 câu trả lời đơn `answer_text`. | Mở rộng mô hình hội thoại đa chiều qua `ho_tro.telegram_escalation_threads` & `ho_tro.escalation_messages`. | **Chốt theo `SPEC-bot` (v3.3 — đóng CONTRA-03):** Multi-turn là mô hình **duy nhất**. Cột `answer_text` bị **XOÁ** khỏi `escalation_tickets`; cột `bot_context` đổi tên thành `context_summary`. Mọi câu trả lời (lượt 1 và các lượt sau) đều là row trong `escalation_messages`. Web muốn hiển thị "câu trả lời mới nhất" thì query `ORDER BY created_at DESC LIMIT 1` — **không** cache lại vào cột riêng. Lý do: hai chỗ cùng lưu một sự thật sẽ drift ngay lượt trả lời thứ hai. |
| **Xử Lý Lệnh Quản Trị Thành Viên** | Phát sinh sự kiện Outbox chung. | Quản lý vòng đời lệnh qua state machine `he_thong.telegram_action_receipts` có backoff retry. | **Chốt theo `SPEC-bot`:** Mọi lệnh Kick/Mute/Invite bắt buộc đi qua `telegram_action_receipts` do `hnca-worker` phụ trách thực thi. |
| **Xác Thực Telegram Update (Ingress)** | Chưa định nghĩa chi tiết. | Ingress Lease CAS Fencing (`lease_token`, `lease_generation`) với các route `/claim`, `/renew-lease`, `/complete`, `/fail`. | **Chốt theo `SPEC-bot`:** Chuẩn hóa toàn bộ Ingress Lease Fencing trong `he_thong.telegram_update_receipts`. |
| **Idempotency Record Schema** | Lưu `key` và `response`. | Bổ sung `lock_token`, `lock_generation`, `lease_expires_at`, `retention_expires_at` và CAS Reclaim. | **Chốt theo `SPEC-bot`:** Bảng `he_thong.idempotency_records` áp dụng đầy đủ CAS Fencing. |

---

### 12.2. Danh Mục Câu Hỏi Mở (Open Questions for Panda)

> [!NOTE]
> Các câu hỏi dưới đây là các quyết định vận hành cần Panda phê duyệt trước khi triển khai môi trường Production:

1. **Chính Sách Khóa Học Cơ Bản (Phễu) vs Khóa Nâng Cao:**
   - *Hiện tại:* Khóa Nâng Cao vận hành qua Bot Telegram. Khóa Cơ Bản vận hành qua nhóm Zalo (đứng ngoài hệ thống tracking).
   - *Câu hỏi:* Trong tương lai khi có `SPEC-n8n`, có cần n8n kéo webhook từ form Zalo/Landing Page để ghi vào `dang_ky.orders` (với `cohort_type = 'basic_zalo'`) để thống kê doanh thu tập trung trong HNCA Core hay không?
2. **Thời Gian Lưu Trữ File Upload Mồ Côi (Orphan Retention):**
   - *Đề xuất trong Spec:* 2 giờ kể từ khi cấp Presigned URL nếu không được gắn vào `assignment_submissions` thì Cronjob sẽ xóa vĩnh viễn trên R2. Thời gian này đã tối ưu cho trải nghiệm học viên mạng yếu chưa? (Đề xuất: Giữ 2 giờ là chuẩn).
> [!NOTE]
> **Trạng thái v3.3:** Câu hỏi 2 và 3 đã được chốt theo đề xuất trong spec (Orphan retention **2 giờ**, Reopen window **48 giờ**). Câu hỏi 1 (khóa Cơ Bản qua Zalo) vẫn mở, chuyển sang `SPEC-n8n` — không chặn implementation hiện tại.

3. **Chính Sách Mở Lại Ticket Hỗ Trợ (Escalation Reopen Window):**
   - *Đề xuất trong Spec:* Học viên có quyền bấm `[❓ Cần hỏi thêm]` trong vòng 48 giờ sau khi Giảng viên trả lời. Sau 48 giờ, ticket tự động chuyển sang `closed` và mọi câu hỏi mới sẽ tạo Ticket mới. Thời hạn 48 giờ có phù hợp với lịch trực của Mentor không?

---

*Hết nội dung đặc tả kỹ thuật SPEC-cross-core-bot.md (Phiên bản **v3.5** — Canonical Contract / Ownership & Worker-Plane Reconciliation Freeze).*
