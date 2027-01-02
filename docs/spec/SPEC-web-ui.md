# SPEC — UI của `apps/web`, lát cắt JIT-0 (v2, 2026-09-07 tối)

> ## Đổi gì so với v1 (sáng 07/09)
>
> v1 chốt ba màn *Login → Lớp của tôi → Lịch học*. Bản v2 nuốt hướng
> `design/DESIGN-DIRECTION-V2-jit-be-thong.md` sau phiên phản biện
> (`.ai/PHAN-BIEN-2026-09-07-jit-be-thong.md`, review độc lập PASS):
>
> | | v1 | v2 |
> |---|---|---|
> | Luồng | Login → Lớp của tôi → Lịch học | Login → **Home của lớp** (nếu đúng 1 lớp); nhiều lớp mới qua "Lớp của tôi" |
> | Màn chính | "Lịch học" | **Home — việc cần làm lúc này** (Dynamic Primary Card) |
> | Tên | Hướng Nghiệp Cùng AI | **Hưng Nghiệp Cùng AI** (Panda chốt 07/09) |
> | Màu/font | cố ý không chốt | trỏ về **`.ai/DESIGN-TOKENS.md`** (đã dựng) |
> | Bé Thông | không nhắc | **không làm ở v2 này**, nhưng phải chừa chỗ — §9 |
>
> **Giữ nguyên từ v1, không đụng:** one-origin (§2.2), fetch ở client (§2.1), không tự lưu session
> (§2.3), bốn trạng thái không-vui (§6), và **đúng bề mặt mạng ở bảng dưới**: 3 route
> read-model (R-01/R-02/R-03) + 2 route xác thực. (Bản nháp ghi "4 endpoint" — đếm sai, review
> độc lập bắt.)
>
> ## ⚠️ ĐIỀU KIỆN TIÊN QUYẾT — không phải việc của UI, nhưng UI vô nghĩa nếu thiếu
>
> `cohort_sessions.released_at` hiện **không có dòng code nào ghi vào** (6 nơi đọc, 0 nơi ghi), và
> **9/9 buổi trên prod đang `NULL`**. Vì `is_released` là dẫn xuất ba vế trong SQL, R-03 đang che
> `meeting_url` và rút gọn tên bài thành "Buổi N" cho **mọi** buổi.
>
> ⇒ Không mở được `released_at` thì Dynamic Primary Card sẽ hiện nút **[Vào phòng học]** trỏ vào
> `null` — hỏng âm thầm, trang không đỏ, health vẫn xanh.
>
> **Panda chốt 07/09: phương án B rồi C** — trước mắt một job trong `apps/worker` tự bật
> `released_at` (spec riêng: `docs/spec/SPEC-worker-release-session.md`); màn staff bấm tay (C) ghi vào
> `ROADMAP.md` làm sau. **Deadline thật: 14/09 khai giảng K01.**

> **File này là spec MÀN HÌNH.** `SPEC-web.md` mang tên "web" nhưng nội dung là hợp đồng
> **backend** (DDL, domain invariant, command matrix, read-model). Không có wireframe, không có
> luồng người dùng — nên luật `No spec → no code` chặn `apps/web` ngay ở đó. File này mở đúng
> cái chặn ấy, và **chỉ mở bằng đúng lát cắt tối thiểu**.
>
> **Quan hệ với các spec khác:** file này KHÔNG định nghĩa endpoint nào. Toàn bộ bề mặt mạng mà
> lát cắt này chạm tới đúng bằng:
>
> | Nguồn | Endpoint | Freeze ở đâu |
> |---|---|---|
> | Read-model | R-01 `GET /v1/me` · R-02 `GET /v1/me/enrollments` · R-03 `GET /v1/me/cohorts/:id/sessions` | `SPEC-web.md §8b.4` |
> | Xác thực | `POST /api/auth/sign-in/social` · `POST /api/auth/sign-out` | Better Auth mount, `apps/api/src/main.ts:20` |
>
> Cần thêm bất kỳ endpoint nào ngoài bảng trên ⇒ **dừng, báo blocker**, không tự thêm và không tự
> chọn shape response.

---

## 1. Phạm vi — và ranh giới cứng

### 1.1. Trong phạm vi (v2)

Bốn màn, nhưng người học **một lớp** chỉ đi qua hai:

```
                        ┌─ đúng 1 lớp ─▶  HOME của lớp  ──▶  Lịch học đầy đủ
Đăng nhập Google  ──────┤
                        └─ nhiều lớp ──▶  "Lớp của tôi"  ──▶  HOME  ──▶  Lịch học
```

**Vì sao bỏ bước "Lớp của tôi" khi chỉ có một lớp:** màn đó lúc ấy là một danh sách một dòng, bắt
người học bấm thêm một lần để tới thứ họ vào đây để xem. Prod hôm nay có **1 khoá · 1 lớp · 1 học
viên** nên đây là đường đi mặc định, không phải trường hợp hiếm.

Màn "Lớp của tôi" **không bị xoá** — nó vẫn là màn đúng khi học song song 2 khoá (ca thật đã ghi
nhận), và vẫn là chỗ quay về từ Home.

### 1.2. NGOÀI phạm vi — liệt kê tường minh để không ai tự nới

| Không làm ở v2 này | Vì sao |
|---|---|
| Nộp bài / xem điểm / phản hồi | Cần R-05, R-06 — **chưa có trong code** |
| Tiến độ học (progress bar chi tiết) | Cần R-04 — chưa có |
| Đơn hàng, thanh toán, học phí | Cần R-07, R-10 + Phase 4 Commercial — chưa code |
| Thông báo trong app | Cần R-08, R-09 — chưa có |
| Màn hình cho trainer / mentor / admin | Vẫn ngoài phạm vi **của v2 học viên** — nhưng lý do cũ *"toàn bộ read-model staff chưa có"* **đã hết đúng** (R-16, R-39 và lệnh mở buổi đã chạy trên `main` từ 2026-09-09). Màn staff nay có spec riêng: **`docs/spec/SPEC-web-ui-staff.md`** (lát A: mở buổi bằng tay). Đừng đọc dòng này như "không bao giờ làm" |
| Sửa hồ sơ (`ho_ten`, `avatar_url`) | `SPEC-web §8b.4 R-01` ghi rõ: **chưa đặc tả route sửa** |
| Đăng ký / mua khoá trên web | Đang bán tay qua Zalo (checkpoint 07/09 §5) |
| **Bé Thông (chat trợ lý) trên web** | Panda chốt 07/09: **vào V2**. Nhưng **phải chừa chỗ** — ràng buộc ở §9 |
| 5 trạng thái còn lại của Dynamic Primary Card | Cần "đã nộp chưa" · phản hồi mentor · tài liệu — chưa có route web (§4.2.1) |

**Read-model hiện có 6/39** (R-01, R-02, R-03, R-38, **R-16, R-39** — hai cái sau thêm 2026-09-09,
phục vụ màn staff, xem `docs/spec/SPEC-web-ui-staff.md`). 33 cái còn thiếu chặn web **đầy đủ**,
nhưng **không** chặn lát cắt này — đó là toàn bộ lý do lát cắt được chọn như vậy.

### 1.3. Ba thứ `SPEC-web §8b.7` CẤM tự thiết kế — đã đối chiếu

| Thứ bị cấm | Lát cắt này có cần không |
|---|---|
| Search / full-text | **Không.** Danh sách lớp của một học viên là 1-3 dòng, không cần tìm kiếm |
| Export CSV/Excel | **Không.** |
| Realtime (SSE/WebSocket) | **Không.** Xem ghi chú dưới — đồng hồ đếm ngược KHÔNG phải realtime |

Không màn hình nào chạm vào ba thứ này ⇒ không có blocker từ §8b.7.

> **Đồng hồ đếm ngược của Dynamic Primary Card — đã kiểm, KHÔNG đụng lệnh cấm.**
> `SPEC-web §8b.7` mục 3 ghi nguyên văn:
>
> > **Realtime (SSE/WebSocket).** Màn hình "bài chờ chấm" polling 30s là đủ ở scale hiện tại. Realtime cần spec riêng về auth cho long-lived connection.
>
> Lệnh cấm nhắm vào **kết nối dài** và lý do là **auth cho long-lived connection**; chính câu đó
> còn tự bless polling. Card "BẮT ĐẦU SAU 28 PHÚT" dựng bằng `setInterval` **phía client**, đếm từ
> `session_date`/`end_time` mà R-03 đã trả — không thêm kết nối, không thêm request.
>
> Hai ràng buộc bắt buộc:
> 1. **Đồng hồ client KHÔNG phải nguồn sự thật về quyền vào lớp.** Nó chỉ hiển thị. Quyền vẫn do
>    `is_released` từ server quyết — đây đúng lý do repo đã chốt tính `is_released` bằng `now()`
>    của **database** (`cohorts.repository.ts:551`), không phải đồng hồ tiến trình.
> 2. **Đếm theo PHÚT, không theo giây** (`DESIGN-TOKENS.md §5`) — số nhảy từng giây là chuyển động
>    liên tục không tắt được, vi phạm `prefers-reduced-motion`.

---

## 2. Quyết định kỹ thuật (và lý do)

### 2.1. Dữ liệu lấy ở client, KHÔNG fetch trong SSR

Mọi lời gọi có xác thực chạy **ở trình duyệt**, không chạy trong server component / route handler
của Next.

**Vì sao:** sau khi chốt one-origin (§2.2), trình duyệt tự gửi cookie `__Host-…` cho mọi request
same-origin — không cần cấu hình gì. Ngược lại, fetch trong SSR phải **tự chuyển tiếp cookie**
từ request gốc sang request nội bộ; quên một chỗ thì trang không lỗi, nó chỉ **trả về dữ liệu của
người chưa đăng nhập**. Đó là hỏng âm thầm, đúng loại repo này đi bắt.

v1 không có nhu cầu SEO (toàn bộ nằm sau đăng nhập) nên SSR không đổi lại được gì.

> Đây là quyết định của v1, không phải ràng buộc vĩnh viễn. Hướng (b) ở §3 **giữ nguyên khả năng
> dùng SSR/ISR về sau** — khác với hướng (a) đã bị loại.

### 2.2. One-origin — ràng buộc kế thừa, không phải lựa chọn ở đây

`DR-auth-one-origin.md` đã chốt: biên Web phục vụ trên **đúng một origin**
`https://app.hungnghiepcungai.com`, để session cookie mang được tiền tố `__Host-`.

Hệ quả bắt buộc với UI:

- Mọi lời gọi API dùng **đường dẫn tương đối** (`/v1/me`, `/api/auth/...`).
  **CẤM** hardcode `https://api.hungnghiepcungai.com` trong `apps/web` — làm vậy là cookie
  `__Host-` không được gửi kèm (khác origin), và ta vừa dựng lại đúng nợ mà `__Host-` đóng.
- **CẤM** đặt biến môi trường kiểu `NEXT_PUBLIC_API_BASE_URL` trỏ ra host khác. Không có base URL.

### 2.3. Không tự dựng tầng lưu session ở client

Không lưu token vào `localStorage` / `sessionStorage` / state toàn cục. Nguồn sự thật về "đã đăng
nhập hay chưa" là **cookie `__Host-` do trình duyệt giữ**, và cách duy nhất để biết là gọi
`GET /v1/me`. Tự cache trạng thái đăng nhập sẽ lệch với thực tế khi session hết hạn hoặc bị thu hồi
(ví dụ `is_active=false` — đường vừa vá ở `d68e067`).

---

## 3. Cách phục vụ dưới one-origin — hướng (b), Panda chốt 07/09

`/v1/*`, `/api/auth/*`, `/health*` → `hnca-api`. Còn lại → `apps/web`.

Ba path prefix trên là **toàn bộ** bề mặt của api trên origin này, đo từ
`apps/api/src/configure-http-app.ts` (`setGlobalPrefix("v1", { exclude: ["health", "health/{*path}", "mcp"] })`)
và `BETTER_AUTH_BASE_PATH = "/api/auth"` (`main.ts:20`) — không phải ước lượng.

### Quan hệ với `DR-auth-one-origin.md` §7 — phải hoà giải, không được để hai bản nói ngược

`DR-auth-one-origin.md` §7 (mục "Deferred") phác một cách khác: `app.hungnghiepcungai.com` trỏ
thẳng vào `apps/web`, rồi **web tự proxy `/api/*`** về `http://hnca-api:3001`.

Đó là **ghi chú hoãn**, không phải quyết định đã chốt — và nó **thiếu**: chỉ nhắc `/api/*`, không
nhắc `/v1/*` lẫn `/health*`, mà `/v1/*` mới là phần lớn bề mặt API.

**Panda chốt hướng (b) ngày 07/09/2026**: tách path ở Traefik, web **không** proxy gì cả. Cách này
giữ `apps/web` là ứng dụng thuần front-end, không biến nó thành một tầng mạng phải tự bảo trì.

✅ **`DR-auth-one-origin.md §7` đã được cập nhật theo trong cùng thay đổi này** — ô "Deferred" cũ đã
gạch đi và trỏ về đây, nên hiện không còn hai bản nói ngược nhau.

### Ba chốt cứng khi lắp routing

1. **Tắt `is_stripprefix_enabled` cho `hnca-api`.** Coolify tự gắn middleware `stripprefix` khi
   path khác `/` (`bootstrap/helpers/docker.php:684`) ⇒ `/v1/me` bị cắt thành `/me` ⇒ **chết toàn
   bộ API**. Hiện cờ này đang là `t`.
2. **`/health` phải nằm trong danh sách path của api.** Quên ⇒ monitor Kuma đi vào Next.js, Next
   trả 200 cho trang không tồn tại ⇒ **monitor xanh trong khi API chết**. Đúng ca
   "ping suông sẽ xanh y hệt lúc dây đứt" (RULES §V9).
3. **Đặt `priority` tường minh cho router của api.** Coolify không set priority; hiện Traefik xếp
   theo độ dài rule nên `/v1` thắng `/` — đúng, nhưng là **may, không phải thiết kế**.

Cả ba đều **không làm deploy đỏ** khi sai. Phải kiểm bằng phép đo riêng (§7).

---

## 4. Màn hình

Đường dẫn đặt tiếng Việt không dấu, thống nhất với giọng sản phẩm.

| Route | Tên | Ai xem được |
|---|---|---|
| `/` | Điều hướng, không có giao diện | mọi người |
| `/dang-nhap` | Đăng nhập | chưa đăng nhập |
| `/lop-cua-toi` | Lớp của tôi | đã đăng nhập |
| **`/lop-cua-toi/[cohortId]`** | **Home — việc cần làm lúc này** | đã đăng nhập + có enrollment ở lớp đó |
| `/lop-cua-toi/[cohortId]/lich-hoc` | Lịch học đầy đủ | đã đăng nhập + có enrollment ở lớp đó |

### 4.0. `/` — điều hướng

Gọi `GET /v1/me`:
- `401` → chuyển tới `/dang-nhap`
- lỗi khác → hiện màn hình lỗi (§6.3). **Không** mặc định coi là chưa đăng nhập: đẩy người đang
  đăng nhập về trang đăng nhập khi API sự cố là hành vi gây hoang mang và che mất sự cố thật.
- `200` → gọi tiếp **R-02** rồi rẽ theo **số lớp**:

| Số enrollment | Đi đâu |
|---|---|
| **đúng 1 ghi danh nhóm "vào được"** (§4.3) | `/lop-cua-toi/{id}` — Home của lớp đó |
| **khác** (0 hoặc ≥ 2 ghi danh nhóm "vào được"; ghi danh chờ/đã rời không tính) | `/lop-cua-toi` |
| **0** | `/lop-cua-toi` — để nó hiện màn "chưa thấy lớp nào" (§6.2). **Không** tự dựng màn rỗng thứ hai |

> **Lỗi phải tránh:** rẽ nhánh này cần R-02, mà R-02 có thể lỗi. R-02 lỗi ⇒ **màn hình lỗi**, KHÔNG
> đoán bừa sang `/lop-cua-toi` — vì `/lop-cua-toi` khi đó cũng sẽ lỗi, và người dùng thấy hai lần
> chuyển trang rồi mới thấy lỗi.

### 4.1. `/dang-nhap`

> Bố cục (một thẻ trắng giữa màn) và chữ trên màn: `SPEC-giao-dien-phase1.md §4`. Khung dưới chỉ giữ để thấy
> thứ tự các khối.

```
┌────────────────────────────────────────┐
│                                        │
│              HNCA                      │
│      Hưng Nghiệp Cùng AI               │
│                                        │
│   ┌────────────────────────────────┐   │
│   │  [G]  Đăng nhập bằng Google    │   │
│   └────────────────────────────────┘   │
│                                        │
│   Dùng đúng email bạn đã đăng ký       │
│   khoá học.                            │
│                                        │
└────────────────────────────────────────┘
```

**Hành vi nút:** `POST /api/auth/sign-in/social` với `{ provider: "google", callbackURL: "/lop-cua-toi" }`,
rồi chuyển trình duyệt tới URL Google trả về.

> Đã đo sống 07/09: endpoint này sinh URL Google với
> `redirect_uri=https://app.hungnghiepcungai.com/api/auth/callback/google`, scope `email profile openid`.

**Dòng chữ "Dùng đúng email bạn đã đăng ký khoá học" là bắt buộc, không phải trang trí.** Theo
Account Claim Model (`SPEC-web §1`), tài khoản được nhận qua `lower(trim(email))`. Đăng nhập bằng
Google khác email ⇒ đăng nhập **thành công** nhưng **không có lớp nào** — người dùng sẽ tưởng mất
lớp. Xem §6.2.

**Đăng xuất:** `POST /api/auth/sign-out`, rồi chuyển về `/dang-nhap`. (Đo 07/09: endpoint trả `200`.)

**Chưa làm ở v1:** Magic Link. `SPEC-web §1` có nhắc trong luồng kích hoạt, nhưng chưa đo được là
đường đó đã sống; thêm vào đây là sáng tác. Cần → báo blocker.

### 4.2. `/lop-cua-toi/[cohortId]` — HOME, "việc cần làm lúc này"

Nguồn: **R-02** (thông tin lớp + tiến độ), **R-03** (danh sách buổi) và **R-05** (bài tập của học viên).

#### 4.2.1. Dynamic Primary Card — chín trạng thái

Engine chọn một trạng thái từ R-02, R-03 và R-05 theo thứ tự tất định.

Chọn bằng **luật tất định, không AI** (v2 §40). Xét theo thứ tự, dừng ở cái đầu tiên khớp:

| # | Trạng thái | Điều kiện | Eyebrow | Hành động chính |
|---|---|---|---|---|
| **A** | `class-live` | lớp live đang diễn ra | ĐANG DIỄN RA | **[Vào lớp ngay]** |
| **B** | `class-starting` | lớp live bắt đầu trong cửa sổ release | BẮT ĐẦU SAU *N* PHÚT | **[Vào phòng học]** |
| **C** | `deadline` | còn lượt, cần nộp/sửa, hạn còn tối đa 12 giờ | SẮP ĐẾN HẠN | [Mở bài cần nộp] |
| **D** | `feedback` | còn lượt và cần nộp lại | CẦN SỬA BÀI | [Xem bài cần sửa] |
| **E** | `assignment` | còn lượt, chưa nộp | BÀI TẬP TIẾP THEO | [Xem bài tập] |
| **F** | `new-material` | recording được đặt trong 7 ngày | NỘI DUNG MỚI | [Xem lại nội dung] |
| **G** | `continue-lesson` | lớp tự học còn bài tiếp theo | BÀI HỌC TIẾP THEO | [Tiếp tục bài học] |
| **H** | `next-session` | lớp live còn buổi phía trước | BUỔI HỌC TIẾP THEO | [Xem chi tiết] |
| **I** | `idle` | không còn việc hay buổi phù hợp | TIẾN ĐỘ KHOÁ HỌC | [Xem lại lịch học] |

> **Mốc `60m` của trạng thái B KHÔNG phải con số của riêng web** (đóng nợ R-09, 2026-09-09).
> Nó là cùng một mốc worker dùng để mở link buổi học (`SPEC-worker-release-session §2.1`), nên cả
> hai bên đọc **một** hằng số: `SESSION_RELEASE_LEAD_MINUTES` ở `@hnca/shared`. `apps/web` phơi lại
> dưới tên `STARTING_WINDOW_MINUTES` (`lib/jit-engine.ts`) — bí danh, không phải bản sao.
> Trước đó web chép cứng `60` còn worker đọc env `RELEASE_LEAD_MINUTES`; prod đổi env thì web đã
> build vẫn hiện mốc cũ ⇒ card báo "BẮT ĐẦU SAU 45 PHÚT" kèm nút TẮT, **không test nào đỏ**. Khả
> năng chỉnh lúc chạy đã bị bỏ hẳn: **đổi mốc này phải deploy lại cả web lẫn worker.**

> **Trạng thái D không có trong gợi ý ban đầu và là chỗ dễ quên nhất.** Thiếu D thì lớp học xong,
> card rỗng, Home thành trang trắng. v2 §11.9 có nghĩ tới; đừng bỏ.

**Buổi "phía trước" tính theo `end_time`, không theo `session_date`** — buổi đang diễn ra vẫn là
buổi hiện tại, không được nhảy sang buổi kế.

#### 4.2.2. `is_released = false` — phần bắt buộc, không phải ca hiếm

Đây là **trạng thái mặc định trên prod hôm nay** (9/9 buổi), không phải ngoại lệ. Với A và B:

| | `is_released = true` | `is_released = false` |
|---|---|---|
| Tên bài | `lesson.title` thật | "Buổi N" (R-03 tự rút gọn) |
| Nút chính | `[Vào phòng học]` → `meeting_url` | **nút TẮT + câu giải thích** |
| Mật khẩu | hiện nếu có | không hiện |

**Câu khi nút tắt** (bắt buộc, không được để nút chết im lặng):

> Lớp chưa mở phòng học cho buổi này. Link sẽ hiện ngay khi lớp mở.

**CẤM** render `<a href={meeting_url}>` khi `meeting_url === null`. Đây là ca hỏng âm thầm mà
`SPEC-web-ui §7.2` đi bắt — nút bấm được nhưng không đi đâu tệ hơn nút tắt có lời giải thích.

#### 4.2.3. Bố cục

> Hình và kiểu thẻ (mobile + hai bố cục desktop): `SPEC-giao-dien-phase1.md §5.1`. Mục này giữ luật nội dung
> (buổi nào vào danh sách, một hành động chính); khung dưới chỉ là thứ tự khối.

```
┌──────────────────────────────────────────────────────┐
│  ▪ HNCA                        Nguyễn Hưng  ▾        │
│    Hưng Nghiệp Cùng AI                               │
├──────────────────────────────────────────────────────┤
│  Chào anh/chị Hưng                                   │
│  HNCA Nâng Cao K01                    Đã học 4/9 buổi│
│  ▓▓▓▓▓▓▓▓▓░░░░░░░░░░░                                │
│                                                      │
│  ┌── BẮT ĐẦU SAU 28 PHÚT ──────────────────────────┐ │
│  │                                                 │ │
│  │  Buổi 5 — Prompt nâng cao                       │ │
│  │  20:00 – 22:00                                  │ │
│  │  Thứ Hai, 29/09/2026 · Giờ Việt Nam (GMT+7)     │ │
│  │                                                 │ │
│  │  ┌───────────────────────────────────────────┐  │ │
│  │  │           Vào phòng học                   │  │ │
│  │  └───────────────────────────────────────────┘  │ │
│  │  Mật khẩu: 123456                               │ │
│  └─────────────────────────────────────────────────┘ │
│                                                      │
│  ┌─ [ ô chừa cho Bé Thông — §9 ] ─────────────────┐  │
│  │  Cần hỏi gì thêm?          [Hỏi trên Zalo →]   │  │
│  └────────────────────────────────────────────────┘  │
│                                                      │
│  CÁC BUỔI SẮP TỚI                                    │
│  ● Buổi 6            T2, 06/10 · 20:00   [Chưa mở]   │
│  ● Buổi 7            T2, 13/10 · 20:00   [Chưa mở]   │
│                                     Xem tất cả  →    │
└──────────────────────────────────────────────────────┘
```

- Danh sách dưới card hiện **tối đa 3 buổi kế tiếp**; "Xem tất cả" tới `/lich-hoc`.
- **Buổi đang nằm trong Dynamic Primary Card bị LOẠI khỏi danh sách dưới** — và đây là chỗ hoà giải
  mâu thuẫn v1↔v2: `SPEC-web-ui v1 §5.2` dịch `status='scheduled'` thành huy hiệu **"Sắp diễn ra"**,
  còn v2 §25 cấm hiện "Buổi học tiếp theo" và "Sắp diễn ra" cùng lúc vì **hai cái nói một điều**.
  Chốt: **card giữ eyebrow, danh sách bỏ buổi đó đi** — không đụng bảng dịch §5.2 (nó vẫn đúng cho
  màn "Lịch học" đầy đủ, nơi không có card).
- **Một hành động chính trên màn** (v2 §10.2). Nút trong card là primary duy nhất; "Xem tất cả" là
  link chữ.
- Màu/cỡ/khoảng cách: **`.ai/DESIGN-TOKENS.md`**. Không hex trong component (BB-1).

#### 4.2.4. Ánh xạ field — không field nào tự nghĩ ra

| Trên màn hình | Lấy từ |
|---|---|
| Tên học viên | R-01 `ho_ten` (xưng "anh/chị" — `VOICE-be-thong.md §1`) |
| Tên lớp | R-02 `cohort.title` |
| "Đã học 4/9 buổi" + thanh | R-02 `progress.lessons_completed` / `lessons_total`. Lớp `live`: R-02 đã tính `lessons_completed` theo buổi đã diễn ra theo giờ (không dưới số bài đã ghi nhận hoàn thành); trang lớp tính lại bằng `lib/trang-thai-lop.ts::soBuoiDaHoc` theo đồng hồ của màn. Lớp tự học giữ tiến độ riêng của học viên |
| Chip trạng thái lớp | R-02 `cohort.status` (lớp `live`: `enrollment_open`/`upcoming` mà đã có buổi diễn ra ⇒ `in_progress`, mọi buổi xong ⇒ `completed`, tính ở API bằng `effectiveCohortStatus`; trang lớp tính lại bằng `trangThaiLopTheoGio`). Lớp tự học giữ nguyên cột |
| Eyebrow / trạng thái card | dẫn xuất ở client theo §4.2.1 |
| Thẻ "Buổi đã học gần nhất" (lớp `live`, có buổi đã diễn ra) | buổi không huỷ có `end_time` muộn nhất đã qua (`buoiDaHocGanNhat`); nút "Xem lại ghi hình" → `/lop-cua-toi/{lớp}/buoi/{buổi}#ghi-hinh` (buổi chưa mở: "Xem buổi học" tới trang buổi); "Xem tất cả N buổi đã học" → `/lich-hoc` khi N > 1 |
| Tên buổi | R-03 `lesson.title` (đã bị R-03 rút gọn nếu chưa mở) |
| Giờ | R-03 `session_date` → `end_time`, hiện theo `cohort.timezone` (§5.1) |
| Nút vào lớp | R-03 `meeting_url` — **null thì tắt nút** (§4.2.2) |
| Mật khẩu | R-03 `meeting_passcode` — chỉ hiện khi khác `null` |

**Không hiện `%`.** v2 bỏ phần trăm, chỉ "4/9 buổi" — cụ thể hơn và không phải làm tròn.

#### 4.2.5. "Việc cần làm tiếp theo" (DR D8, Plan B Task 4, 2026-09-11)

Khối MỚI dưới Quick Actions, trong cùng cột với Dynamic Primary Card — tối đa **3 dòng** + link
"Xem tất cả" (luôn hiện, trỏ `/bai-tap`, cùng khuôn "Xem tất cả" của "Các buổi sắp tới"). Nguồn:
**R-05** (`GET /v1/me/assignments`) + **R-03** đã có — **không thêm endpoint mới**.

Hàm thuần `lib/todo.ts::resolveTodoItems(assignments, sessions, now)`, cùng kỷ luật
`jit-engine.ts` (`now` là THAM SỐ, S-4) — nhưng review remediation B-T4-rem (finding "Important")
thu hẹp phạm vi `now`: chỉ còn dùng cho hạng 4 ("recording mới") và hạng 5 ("buổi gần nhất"). Ba
hạng bài tập không so `deadline` với `now` nữa — đọc thẳng `is_overdue` mà R-05 đã tính
(`lib/assignment-status.ts`), SERVER là nguồn sự thật cho "quá hạn", không phải đồng hồ trình
duyệt. Năm hạng, ĐÚNG thứ tự, dừng khi đủ:

| # | Hạng | Điều kiện | Sắp trong hạng |
|---|---|---|---|
| 1 | Quá hạn | `computeAssignmentDisplayStatus` (`lib/assignment-status.ts`, đọc `is_overdue` + `latest_submission.status`) = `overdue` | `deadline` tăng dần, tie-break `assignment_id` |
| 2 | Hạn gần nhất | = `open` **và** có `deadline` | `deadline` tăng dần |
| 3 | Cần nộp lại | = `needs_revision` | `deadline` tăng dần (`null` xếp cuối) |
| 4 | Recording mới | `recording_set_at` trong 7 ngày gần nhất (`now - recording_set_at <= 7 ngày`, so `<=`) | `recording_set_at` giảm dần (mới nhất trước) |
| 5 | Buổi gần nhất | buổi CHƯA bắt đầu gần nhất (`session_date > now`) | `session_date` tăng dần |

> **Hạng 4 "recording mới" (chữ của `PLAN-web-hoc-vien-B-giao-dien.md:113`) ĐÃ ĐÓNG ở Plan C task 6
> (DR §7 D13)** — lỗ hổng hợp đồng ghi ở review remediation B-T4-rem (finding "Blocking") lúc Task 4
> chạy: `CohortSession`/R-03 (`lib/schemas.ts`) lúc đó không mang field nào báo "buổi có recording
> mới". Plan C task 1–2 thêm `cohort_sessions.recording_set_at` (migration `016`) và ghi/trả nó ở
> R-03 thật; Task 6 khai field này ở Zod (`cohortSessionSchema`) — hạng 4 giờ dựng được thẳng từ
> `sessions` đã có, không N+1, không phá chữ ký hàm thuần `(assignments, sessions, now)`.
> `recording_set_at` là mốc STAFF DÁN LINK (D4/D13), KHÔNG phải mốc buổi kết thúc.
>
> Hạng 5 "buổi gần nhất" — GIỮ NGUYÊN (không bị Task 6 thay thế): `DR-web-hoc-vien-v1.md §D8` chốt
> "quá hạn → hạn gần nhất → buổi gần nhất" làm hạng thứ tư TẠM THỜI lúc "recording mới" còn để
> trống; nay "recording mới" chiếm đúng vị trí Behaviour Task 4 gốc định (hạng 4), "buổi gần nhất"
> lùi xuống hạng 5, không bị bỏ.
>
> Bài `submitted` (đang chờ chấm) và `passed` KHÔNG có việc gì để làm tiếp — không thuộc hạng nào.
> Bài `open` KHÔNG có `deadline` không vào hạng 2 (không có "gần" để nói) — vẫn thấy đủ ở `/bai-tap`.

**Loại trùng với Dynamic Primary Card** (v2 §25): hạng 4 loại buổi mà card đang hiện
(`item.sessionId !== jit.session?.id`) — lọc ở TRANG (`page.tsx`), không ở engine (engine không biết
buổi nào card đang nói, cần `resolveJitState`/`MyEnrollment` ngoài chữ ký `(assignments, sessions, now)`).

**R-05 hỏng (500/mạng/…) suy giảm ĐỘC LẬP** (review remediation B-T4-rem, finding "Important"):
Primary Card/"Các buổi sắp tới" (R-02+R-03) vẫn render bình thường; CHỈ khối "Việc cần làm tiếp
theo" hiện một câu lỗi ngắn ("Không tải được "việc cần làm tiếp theo" — thử tải lại trang.") — KHÔNG
được kéo cả Home xuống `ErrorState` toàn trang (`app/lop-cua-toi/[cohortId]/page.tsx::loadAssignmentsDegraded`).
401 vẫn là ngoại lệ THẮNG mọi nhánh (§6.3) — coi như lỗi của cả trang, đưa về đăng nhập như cũ.

Mỗi dòng: nhãn hạng CHỮ (BB-2, không chỉ màu) + tiêu đề (`assignment.title`/`lesson.title`) + giờ,
bấm vào `/lop-cua-toi/{cohortId}/buoi/{sessionId}` (`components/course/TodoList.tsx`). Rỗng: một
câu, không khoảng trắng im lặng.

#### 4.2.6. Lớp tự học (`delivery_mode = 'self_paced'`) — D15, Plan C task 6

`GET /v1/me/enrollments` (R-02) nay trả `cohort.delivery_mode` (`'live' | 'self_paced'`, đọc thẳng
`lop_hoc.cohorts.delivery_mode`, migration `016`). `lib/delivery-mode.ts::isSelfPaced(cohort)` là
NGUỒN DUY NHẤT tra cờ này ở web (cùng kỷ luật `lib/roles.ts` cho vai) — không so chuỗi
`"self_paced"` rải rác ở component.

Ba chỗ đổi giao diện khi `isSelfPaced`, **cả ba GIỮ NGUYÊN cho `live`** (không có nghĩa là bỏ đi,
chỉ là thêm một nhánh):

1. **Home (§4.2)** — `DynamicPrimaryCard` + `QuickActions` + "Các buổi sắp tới" (cột phải)
   **KHÔNG render**: lớp tự học không có buổi "đang/sắp diễn ra" để đếm ngược (mọi buổi cùng
   `session_date` = ngày kích hoạt lớp, D15). Thay bằng `NextLessonCard`
   (`components/course/NextLessonCard.tsx`) — "Bài tiếp theo" = buổi đứng NGAY SAU số bài đã hoàn
   thành (`enrollment.progress.lessons_completed`), sắp theo `lesson.order_index`
   (`lib/delivery-mode.ts::resolveNextLesson`). Hoàn thành hết ⇒ câu báo, không phải khoảng trắng.
   "Việc cần làm tiếp theo" (§4.2.5) GIỮ NGUYÊN cho cả hai chế độ.
2. **Tab điều hướng "Lịch học" (§4.5, `lib/nav.ts`)** — đổi nhãn thành **"Bài học"**
   (`navItemsFor(roles, cohortId, cohortDeliveryMode)`, tham số thứ ba MỚI, mặc định `null` = giữ
   nhãn cũ). `AppShell` nhận `cohortDeliveryMode` tuỳ chọn từ trang cohort-scoped
   (`enrollment.cohort.delivery_mode`); trang không biết cohort (chưa tải xong, hoặc không có
   cohort) bỏ qua prop, nhãn không đổi.
3. **`/lich-hoc` (§4.4)** — tiêu đề đổi "Bài học", DANH SÁCH SẮP THEO `lesson.order_index` (KHÔNG
   theo `session_date` — mọi buổi CHUNG một ngày, sắp theo ngày ra thứ tự không tất định). Mỗi
   dòng ẩn giờ học + nút "Vào phòng học" (`SessionItem`/`SessionList` nhận `hideSchedule`, mặc định
   `false`) — lớp tự học không có lịch/phòng họp cố định, hiện chúng là bịa dữ liệu.

   **Remediation F-INT-REM2 (2026-09-11) — Control đo Chrome 390/700/1280 (mock API) trên `48b6685`,
   hai lỗi CHỈ ở chế độ `hideSchedule`:**
   - **Vùng chạm dòng buổi < 44px** (đo thật 374×29 @390, 608×29 @700, 736×29 @1280 — thiếu khối
     giờ học/hạn nộp bài thì `<Link>` chỉ còn cao bằng một dòng tiêu đề). Sửa: `min-h-11` +
     `items-center` (DESIGN-TOKENS §4, "Mọi vùng chạm ≥ 44×44px") trên `<Link>` của `SessionItem`,
     CHỈ khi `hideSchedule` — lớp `live` đã đủ cao nhờ khối giờ học, không đổi.
   - **Huy hiệu trạng thái sai nghĩa:** buổi tạo bởi `db/create-self-paced-cohort.mjs` giữ NGUYÊN
     `status='scheduled'` mặc định (mọi buổi mở CÙNG lúc, không có buổi "đang/sắp diễn ra" — xem
     mục D15 ở trên), nên huy hiệu sẽ hiện **"Sắp diễn ra"** cho MỌI dòng dù bài đã mở — nói dối.
     **Quyết định (chọn một trong hai, đã chọn):** ẨN HẲN huy hiệu khi `hideSchedule` — KHÔNG thay
     bằng nhãn trung tính kiểu "Đã mở". Lý do: self_paced không có trạng thái BUỔI nào đáng nói
     (không "đang diễn ra" theo giờ, không "đã huỷ" theo lịch); tiến độ BÀI thật (đã nộp/chưa nộp,
     hạn gợi ý) đã hiện ở `NextLessonCard`/dòng "Hạn nộp bài" ngay dưới — thêm một nhãn tĩnh không
     đổi theo tiến độ là trùng lặp, không mang thông tin mới. Cài đặt: `components/course/SessionItem.tsx`.
4. **`/buoi/[sessionId]` (§4.6)** — ẩn dòng ngày + khung giờ, ẩn hẳn khối "Ghi hình buổi học" (dù
   ĐÃ có recording — recording chỉ có ý nghĩa với buổi có lịch cố định). `video` GIỮ NGUYÊN (khác
   `recording`, D15 không ẩn). Dòng hạn nộp bài đổi chữ "Hạn nộp bài" → **"Hạn gợi ý"** — CÙNG con
   số (`assignment_deadline`/`assignment.deadline`, đã là hạn mềm theo nhịp từ Plan C task 3), chỉ
   đổi nhãn để nói đúng bản chất: quá hạn vẫn nộp được, chỉ đánh dấu `is_late` (D15).

**Ngoài tầm task 6:** màn staff theo dõi tiến độ lớp tự học (roster R-17), wizard tạo lớp thường
trực.

---

### 4.3. `/lop-cua-toi`

Nguồn: **R-02** `GET /v1/me/enrollments`.
Tên người dùng ở header: **R-01** `GET /v1/me` (`ho_ten`).

```
┌──────────────────────────────────────────────────────┐
│  HNCA                          Nguyễn Hưng  ▾        │
├──────────────────────────────────────────────────────┤
│                                                      │
│  Lớp của tôi                                         │
│                                                      │
│  ┌────────────────────────────────────────────────┐  │
│  │ HNCA Nâng Cao K01                 [Đang học]   │  │
│  │ Mã lớp: HNCA-K01                               │  │
│  │ Khai giảng: 01/09/2026                         │  │
│  │                                                │  │
│  │ Đã học 4/9 buổi                                │  │
│  │ ▓▓▓▓▓▓▓▓▓░░░░░░░░░░░                           │  │
│  │                                                │  │
│  │                            Xem lịch học  →     │  │
│  └────────────────────────────────────────────────┘  │
│                                                      │
└──────────────────────────────────────────────────────┘
```

**Ánh xạ field — không field nào tự nghĩ ra:**

| Trên màn hình | Lấy từ R-02 |
|---|---|
| Tên lớp | `cohort.title` |
| Mã lớp | `cohort.code` |
| Khai giảng | `cohort.start_date` |
| Huy hiệu trạng thái | `cohort.status` (bảng dịch ở §5.2); nhóm "chờ" thay bằng `enrollment.status` (bảng dịch thứ hai ở §5.2); `suspended` thêm nhãn "Tạm dừng" cạnh nhãn lớp |
| Nhóm của thẻ | `enrollment.status` qua `enrollmentAccess` (`lib/status.ts`), xem bảng "Ba nhóm ghi danh" bên dưới |
| "Đã học 4/9 buổi" | `progress.lessons_completed` / `progress.lessons_total` |
| Thanh tiến độ | cùng hai số trên |
| "Xem lịch học" | tới `/lop-cua-toi/{cohort.id}/lich-hoc` |

**Ba nhóm ghi danh** — phân theo `enrollment.status`, khớp tập trạng thái API cho xem buổi học
(`active | completed | suspended`). Một hàm duy nhất `enrollmentAccess` (`lib/status.ts`) phân nhóm cho
danh sách, trang chủ `/` và các trang trong lớp:

| Nhóm | `enrollment.status` | Thẻ |
|---|---|---|
| Vào được | `active`, `completed`, `suspended` | Như trên (đang học / đã học theo `cohort.status`). `suspended` thêm nhãn "Tạm dừng", vẫn có nút vào lớp |
| Chờ | `pending`, `deferred` | Cuối danh sách đang học. Nhãn ghi danh thay nhãn lớp; KHÔNG nút "Vào lớp"/"Tiếp tục học", thẻ không phải link; một dòng giải thích (`pending`: "Lớp sẽ mở khi trung tâm xác nhận ghi danh."; `deferred`: "Đang bảo lưu. Muốn học tiếp, nhắn Bé Thông trên Zalo hoặc liên hệ trung tâm.") và dưới đó số điện thoại (`tel:`) + email (`mailto:`) của trung tâm, lấy từ `lib/lien-he.ts` |
| Đã rời | `withdrawn`, `refunded`, `transferred`; mọi giá trị lạ | Nhóm gập riêng "Lớp đã rời (N)", đóng sẵn, đứng sau "Xem lớp đã học (N)". Dòng: tên lớp + mã lớp + nhãn ghi danh; không link. Giá trị lạ hiện nguyên chữ, tông cảnh báo, không bao giờ có nút vào lớp |

Ba trạng thái của trang, tính trên nhóm Vào được + Chờ (thẻ Chờ đếm như đang học):
- **A0** — R-02 rỗng: giữ nguyên "Chưa thấy lớp nào".
- **Chỉ có ghi danh đã rời**: tiêu đề "Chưa có lớp đang học", thân "Các lớp trước đây nằm ở mục Lớp đã rời
  bên dưới.", nút "Xem các khóa học đang mở" → `/khoa-hoc`, nhóm "Lớp đã rời" mở sẵn. KHÔNG dùng chữ A0
  (chữ đó nhắc đăng nhập nhầm email, sai với người đã có ghi danh).
- **A1 / B** — như trước; nhóm "Lớp đã rời" luôn thêm sau cùng nếu có.

Trang trong lớp (`/lop-cua-toi/{id}`, `lich-hoc`, `bai-tap`, `bai-tap/{assignmentId}`, `buoi/{sessionId}`):
tìm thấy ghi danh theo `cohort.id` nhưng không thuộc nhóm Vào được ⇒ KHÔNG gọi API lớp (R-03 trả 404 cho
nhóm này); hiện `EmptyState` với tiêu đề = tên lớp, thân "Ghi danh lớp này: {nhãn}.", nút "Về Lớp của tôi"
→ `/lop-cua-toi`. Không còn lỗi chung "Không tìm thấy." kèm Thử lại.

**Không hiển thị** `assignments_total` / `assignments_passed` ở v1 — màn hình bài tập nằm ngoài
phạm vi (§1.2), hiện số bài đã đạt mà không bấm vào đâu được là dẫn người dùng vào ngõ cụt.

**R-02 không phân trang** (`SPEC-web §8b.4` chỉ cho `status?`, không có `limit`/`cursor`).
Không tự thêm nút "Xem thêm". Một học viên có 1-3 lớp; học song song 2 khoá là ca thật đã ghi nhận.

**Sắp xếp:** lớp `in_progress` trước, rồi tới lớp chưa bắt đầu, cuối cùng là lớp đã kết thúc; trong
mỗi nhóm sắp theo `cohort.start_date` giảm dần. Sắp xếp làm **ở client** — danh sách nhỏ, và R-02
không nhận tham số sort.

### 4.4. `/lop-cua-toi/[cohortId]/lich-hoc`

Nguồn: **R-03** `GET /v1/me/cohorts/:id/sessions` — danh sách buổi.
Cộng **R-02** `GET /v1/me/enrollments` — **bắt buộc**, để lấy `cohort.title` (tiêu đề màn hình) và
`cohort.timezone` (§5.1).

**Lớp `live` (`LiveSchedule`):** ba nhóm Tiếp theo / Sắp tới / Đã học theo giờ thật. Nhóm **Đã học mở sẵn** (không gập) và đặt
buổi mới nhất lên đầu; mỗi dòng bấm vào trang buổi, nơi khối ghi hình nằm trên đầu (§4.6). Buổi đã huỷ ở nhóm này mang chip "Đã huỷ".
Cặp nút "Vào học trên web" / "Mở bằng app Zoom" của dòng buổi (`ZoomJoinActions`) xếp dọc dưới `sm`, ngang từ `sm`, cách nhau `gap-2`,
mỗi nút giữ padding ngang của size nút; chữ xuống dòng trong nút chứ không tràn mép.

> **Vì sao phải gọi cả R-02:** R-03 **không** trả về thông tin lớp — shape của nó chỉ có buổi học
> (`SPEC-web.md §8b.4`). Không có `cohort.title`, không có `cohort.timezone`. Truyền hai giá trị này
> từ màn "Lớp của tôi" sang bằng state trong bộ nhớ là **hỏng khi người dùng mở thẳng link hoặc bấm
> F5** — lúc đó không có state, màn hình sẽ mất tiêu đề và **rơi về múi giờ máy**, tức hiện sai giờ
> học mà không báo lỗi. Nên: mỗi lần vào màn này đều gọi R-02, tìm enrollment có `cohort.id` khớp
> `:cohortId`.
>
> Không tìm thấy `cohort.id` khớp trong R-02 ⇒ xử như 404 (§6.3), **không** đoán tiêu đề.

```
┌──────────────────────────────────────────────────────┐
│  ←  HNCA Nâng Cao K01                                │
├──────────────────────────────────────────────────────┤
│  Lịch học                       Giờ Việt Nam (GMT+7) │
│                                                      │
│  ┌────────────────────────────────────────────────┐  │
│  │ Buổi 1 — Nhập môn AI            [Đã học xong]  │  │
│  │ T2, 01/09/2026 · 20:00 – 22:00                 │  │
│  │ Hạn nộp bài: 23:59, 08/09/2026                 │  │
│  └────────────────────────────────────────────────┘  │
│  ┌────────────────────────────────────────────────┐  │
│  │ Buổi 5 — Prompt nâng cao          [Sắp diễn ra]│  │
│  │ T2, 29/09/2026 · 20:00 – 22:00                 │  │
│  │                                                │  │
│  │   ┌──────────────────────────┐                 │  │
│  │   │  Vào phòng học (Zoom)    │                 │  │
│  │   └──────────────────────────┘                 │  │
│  │   Mật khẩu: 123456                             │  │
│  └────────────────────────────────────────────────┘  │
│  ┌────────────────────────────────────────────────┐  │
│  │ Buổi 6                            [Chưa mở]    │  │
│  │ T2, 06/10/2026 · 20:00 – 22:00                 │  │
│  │ Nội dung buổi học sẽ hiện khi lớp mở buổi này. │  │
│  └────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────┘
```

**Buổi chưa release — quy tắc bắt buộc.** `SPEC-web §8b.4 R-03` chốt: buổi có `is_released: false`
**vẫn nằm trong danh sách** (học viên cần thấy lịch của chính mình), nhưng `lesson.title` bị rút
gọn và `meeting_url` / `meeting_passcode` / `meeting_provider` trả `null`.

UI phải:
- **Vẫn hiện** thẻ buổi đó, kèm ngày giờ.
- Hiện huy hiệu `[Chưa mở]` và câu giải thích. **Cấm** ẩn thẻ, **cấm** hiện nút "Vào phòng học" vô
  hiệu hoá — nút xám không giải thích được vì sao.
- **Cấm** suy đoán tiêu đề buổi từ `order_index` để "cho đẹp". Server đã cố tình rút gọn.

**Nút "Vào phòng học"** chỉ hiện khi `meeting_url != null`. Không tự dựng URL từ `meeting_provider`.

> `meeting_id` và `meeting_recording_id` **không** có trong R-03 và không được yêu cầu thêm.

**Ánh xạ field:**

| Trên màn hình | Lấy từ R-03 |
|---|---|
| Tên buổi | `lesson.title` |
| Thứ tự | `lesson.order_index` |
| Ngày giờ bắt đầu | `session_date` |
| Giờ kết thúc | `end_time` (server đã dẫn xuất — **không tự cộng `duration_minutes`**) |
| Huy hiệu | `status` + `is_released` (§5.2) |
| Hạn nộp bài | `assignment_deadline` |
| Nút vào học | `meeting_url`, nhãn theo `meeting_provider` |
| Mật khẩu | `meeting_passcode` |

**Phân trang:** R-03 **có** `limit` + `cursor`. Một lớp thường 9-12 buổi, dưới `limit` mặc định 20
⇒ thực tế gọi một lần, không dựng UI phân trang. **Nhưng** phải xử lý đúng khi `next_cursor != null`:
tự động gọi tiếp và nối vào cho tới khi `next_cursor == null`. Bỏ qua `next_cursor` là **âm thầm
giấu mất buổi học** của người dùng.

**Không đặt trần số trang.** Nếu cần chốt chặn chống vòng lặp vô hạn (ví dụ server trả cursor lặp),
chốt đó phải **hiện màn hình lỗi §6.3**, tuyệt đối **không** được lặng lẽ hiển thị danh sách thiếu —
danh sách thiếu trông y hệt danh sách đủ, không ai phát hiện được.

---

### 4.5. Khung điều hướng — `AppShell` (D9, plan B Task 1, 2026-09-11)

Mọi màn sau đăng nhập (học viên và staff) nay đi qua `components/shell/AppShell.tsx` — thay
`AppHeader` cũ (Task 1 của `PLAN-web-hoc-vien-B-giao-dien.md`, đúng 7 chỗ gọi đếm 2026-09-10).
`AppHeader` không còn tồn tại như một component riêng; topbar của nó nay là một phần của `AppShell`:
từ `md` (768px) trở lên giữ nguyên bố cục đầy đủ (Logo đầy đủ · liên kết staff · chuông · tên đầy đủ ·
Đăng xuất); dưới `md` chuyển sang dạng rút gọn gồm Logo compact (mark + "HNCA", ẩn phụ đề) · chuông ·
nút hamburger mở menu tài khoản (`AccountMenu`, chứa tên người dùng và nút Đăng xuất; liên kết staff ẩn
vì tab dưới đã có mục "Lớp"). Cộng thêm:

- **Chuông thông báo** ở topbar, kèm số chưa đọc — **CHỮ**, không chỉ chấm màu (BB-2). Đọc
  `unread_count` từ R-08 `GET /v1/me/notifications?limit=1` (route đã có từ Plan A, Task 4 —
  `me.controller.ts`). `0` hoặc chưa tải xong ⇒ ẩn số (không hiện "0" thừa); lỗi mạng ⇒ im lặng ẩn
  số, KHÔNG dựng `ErrorState` cho một góc nhỏ của header.
- **Một `<nav>` duy nhất** cho cả tab dưới mobile lẫn sidebar `lg` — CSS đổi hình dạng
  (`fixed` hàng ngang dưới ↔ cột tĩnh bên trái), KHÔNG hai bản DOM riêng (tránh trùng lặp mục, và
  tránh "mục hiện ở bản này mà quên ở bản kia").

**Mục theo vai** (`lib/nav.ts::navItemsFor`, nguồn duy nhất — kiểm TẬP HỢP `roles`, không đọc
`roles[0]`):

| Vai | Mục |
|---|---|
| `student` | Tổng quan · Lịch học · Bài tập · Thông báo |
| Staff (`staffLanding(roles) !== null`) | Lớp · Thông báo |
| Cả hai (vd `student` + `academic_admin`) | **Cộng cả hai nhóm** — Tổng quan · Lịch học · Bài tập · Lớp · Thông báo. Cùng luật liên kết staff cũ ở `AppHeader`: "thêm, không thay thế" |
| Không vai nào | Chỉ còn Thông báo — R-08 mở cho mọi actor có session |

**Khu giảng viên** là pathname `/giang-vien…`. Với `trainer` hoặc `mentor`, nav khu này tách khỏi
nhóm mục học viên: desktop có Tổng quan (`/giang-vien`) · Lớp dạy (`/giang-vien/lop`) · Thông báo ·
Hồ sơ; mobile chỉ có Tổng quan · Lớp dạy. Tài khoản đồng thời có `student` thấy liên kết **Khu học
viên** ở topbar trỏ `/lop-cua-toi`; nhóm mục học viên không xuất hiện trong khu giảng viên.

`href` của ba mục học viên (Tổng quan/Lịch học/Bài tập) phụ thuộc `cohortId` — tự suy từ
`usePathname()` (KHÔNG nhận qua prop, tránh lớp bug "quên truyền" mà `AppHeader.roles` từng mắc:
không lỗi biên dịch, không test đỏ, chỉ một mục biến mất). Chưa chọn lớp (`/lop-cua-toi`, hoặc một
màn không mang `cohortId`) ⇒ cả ba rơi về `/lop-cua-toi` (danh sách) — không mục nào được phép trỏ
vào một trang không tồn tại.

`aria-current="page"` đánh dấu đúng MỘT mục đang đứng, tính bằng `lib/nav.ts::isNavItemActive`
(khoá theo `item.key`, không so `pathname === href` chung một dòng — khi chưa chọn lớp cả ba mục
học viên cùng trỏ `/lop-cua-toi` nên so chung sẽ đánh dấu sai cả ba). Trang chi tiết buổi
(`/lop-cua-toi/[cohortId]/buoi/[sessionId]`, Task 2) tính là một phần của luồng Lịch học.

**Mục ≥ 44×44px** (`min-h-11 min-w-11`, DESIGN-TOKENS §4). **Icon** (`House`/`Calendar`/
`ClipboardList`/`BookOpen`/`Bell`) đi kèm **chữ**, không bao giờ đứng một mình.

**`--z-nav: 35`** (`globals.css` + `DESIGN-TOKENS §1`) cho tab dưới mobile — giữa `--z-dropdown`
(30) và `--z-header` (40), không tranh lớp với topbar dính (khác cạnh màn hình) nhưng vẫn nổi trên
nội dung trang.

**KHÔNG bọc** nhánh loading/error/403 của từng màn — những nhánh đó chưa từng có `AppHeader`, và
Task 1 chỉ thay đúng 7 chỗ gọi đã có, không mở rộng phạm vi.

---

### 4.6. `/lop-cua-toi/[cohortId]/buoi/[sessionId]` — chi tiết buổi (D2/D3, Plan B Task 2, 2026-09-11)

Nguồn: **`GET /v1/me/cohort-sessions/:id`** (chi tiết buổi — DR D2, shape R-03 + `lesson.description`,
`resources[]`, `assignment`, `recording`, `video`) + **R-02** để lấy `cohort.title`/`cohort.timezone`
(route chi tiết KHÔNG trả thông tin lớp, cùng lý do §4.4 phải gọi R-02). `[cohortId]` trong URL chỉ
dùng để tra R-02 và dựng liên kết quay lại — route chi tiết tự suy cohort của buổi qua enrollment
của actor, không nhận `cohortId` làm tham số lọc (`me.controller.ts::getCohortSessionDetail`).

Không tìm thấy enrollment khớp `cohortId` trong R-02 ⇒ xử như không tìm thấy, **không gọi** chi tiết
buổi — cùng kỷ luật §4.2 (server đã lọc theo actor, hỏi thêm chỉ tạo tiếng ồn, và một `sessionId`
đoán trúng id của lớp khác sẽ trả về đúng object nhưng SAI cohort đang xem).

**404 THẬT của chính route chi tiết buổi** (`GET .../cohort-sessions/:id` trả `404 NOT_FOUND` — buổi
không tồn tại, hoặc thuộc lớp actor không còn enrollment `active`, §8b.2 nguyên tắc 2 gộp hai ca này
làm một) là **MỘT KẾT CỤC HỢP LỆ**, không phải lỗi hệ thống — review remediation B-T2 bắt bản đầu để
nó rơi xuống màn lỗi retry chung (không `AppShell`, không lối ra, nút "Thử lại" vô nghĩa vì bấm lại
vẫn 404). Route bắt riêng ca này trong fetcher và gộp vào CÙNG `EmptyState` với ca "cohortId không
khớp enrollment" ở trên — cả hai đều hiện **bên trong `AppShell`**, chỉ khác lối ra: biết được
`cohortId` (ca 404 thật) → nút đưa thẳng về Lịch học của ĐÚNG lớp; không biết lớp nào (ca cohortId
không khớp) → nút về danh sách lớp. Lỗi mạng/5xx thật vẫn đi đường cũ — màn lỗi có `[Thử lại]`, hai
ca này **không được gộp**.

**Vào từ đâu:** dòng buổi ở Home (§4.2.3) và Lịch học (§4.4) — mọi buổi, KỂ CẢ chưa release, đều bấm
được vào đây (§4b.1: hàng bấm được → hover; ở đây MỌI hàng đều bấm được nên hover luôn bật, không
có ca "chỉ hiển thị"). Nút "Vào phòng học" bên trong mỗi dòng vẫn là `<a>` riêng, KHÔNG lồng trong
link chi tiết buổi (lồng `<a>` trong `<a>` là HTML không hợp lệ).

**Chưa release (`is_released: false`):** CHỈ hiện giờ học + hạn nộp bài (nếu có) + câu *"Nội dung
buổi học sẽ hiện khi lớp mở buổi này."* — KHÔNG đọc bất kỳ field nội dung nào (`description`,
`resources`, `video`, `recording` đều đã `null`/`[]` do server gate ngay trong SQL). Đây là nhánh
JSX **tách hẳn** khỏi nhánh đã-release, không dùng chung — counterexample đã đo thật: viết chung
một nhánh rồi hiện `description ?? "Chưa có mô tả"` sẽ làm buổi chưa mở trông như đã mở.

**Đã release:**

| Khối | Nguồn | Quy tắc |
|---|---|---|
| Đề cương | `lesson.description` | `whitespace-pre-wrap` — giữ xuống dòng, KHÔNG markdown (§1.2 ngoài phạm vi) |
| Học liệu | `resources[]` | Mỗi dòng MỘT trong hai: `download_url` ("Tải xuống") hoặc `external_url` ("Mở liên kết") — R-15 đảm bảo có đúng một trong hai |
| Video bài học | `video` | Chỉ hiện khi khác `null`. `provider: "youtube"` **và** `video_id` đúng hình dạng (§ dưới) → nhúng bằng `SessionMediaEmbed`; `"cloudflare_stream"` → *"Video sẽ có ở bản sau."*; sai hình dạng/provider lạ → *"Không phát được video này."* (review remediation B-T2) |
| Ghi hình buổi học | `recording` | Cùng bảng bốn/năm trạng thái (§ dưới). Khối có mốc `#ghi-hinh`. Buổi đã kết thúc (không huỷ): khối nằm ngay dưới thẻ vào lớp, **trước** "Để hoàn thành buổi này", "Nội dung buổi" và "Học liệu"; buổi chưa kết thúc hoặc đã huỷ giữ vị trí sau "Học liệu" |

**Ghi hình — hàm thuần `lib/session-media.ts::resolveRecordingDisplay`:**

| `recording` | Buổi đã kết thúc? (`end_time <= now`) | Hiện gì |
|---|---|---|
| `null` | chưa | không hiện khối "Ghi hình" nào |
| `null` | **rồi** | *"Recording sẽ có sau khi giảng viên cập nhật."* — PHẢI nói ra, **cấm** ẩn cả khối (counterexample plan nêu đích danh: `recording=null` không phải lý do để im lặng) |
| có, `provider: "youtube"`, `video_id` đúng 11 ký tự `[A-Za-z0-9_-]` | — | nhúng bằng `SessionMediaEmbed` |
| có, `provider: "cloudflare_stream"` | — | *"Video sẽ có ở bản sau."* — KHÔNG kiểm hình dạng id (id của nó không phải id YouTube) |
| có, nhưng `video_id` sai hình dạng HOẶC provider lạ | — | *"Không phát được video này."* (review remediation B-T2 — bản đầu dựng `iframe` từ bất kỳ chuỗi nào) |

`now` lấy từ đồng hồ client (`setInterval` 30 giây, cùng nhịp Home §4.2.1) — **không** phải
realtime, chỉ đủ để khối tự đổi khi học viên đang mở trang lúc buổi vừa kết thúc.

**Nhúng video (`components/course/SessionMediaEmbed.tsx`, DR D3 mục 1–4):**
- `iframe` trỏ `youtube-nocookie.com/embed/<video_id>?rel=0&modestbranding=1`, có `title`, **không
  autoplay**, **không** link "Mở trên YouTube" tự vẽ.
- Watermark động phủ trên (`pointer-events:none`) — tên + 4 số cuối SĐT học viên (R-01 `ho_ten`, `sdt`;
  `ho_ten` rỗng ⇒ `email`; không có `sdt` ⇒ chỉ tên), mờ (~18%), đổi vị trí ngẫu nhiên
  mỗi 10 giây; **đứng yên (không ẩn)** khi `prefers-reduced-motion: reduce` (DESIGN-TOKENS §5).
- `video_id` không rời server qua đường nào khác route chi tiết buổi; không lưu vào
  `localStorage`/URL trang (DR D3 mục 4).
- **Giới hạn đã biết, không hứa quá (North Star):** YouTube unlisted KHÔNG chặn tải được — đây là
  RĂN ĐE (biết ai đã xem, đổ lỗi được nếu rò), không phải KHOÁ. Chặn thật là plan E (Cloudflare
  Stream signed URL), chưa làm ở v1.
- **Giới hạn khác đã ghi nhận (review remediation B-T2, KHÔNG tự sửa — quyết định sản phẩm của
  Panda):** trình duyệt cho `iframe` **toàn màn hình** (không có thuộc tính chặn), và watermark là
  MỘT PHẦN TỬ ANH EM phủ đè bằng CSS (`position: absolute`), không phải một phần của chính `iframe`
  — khi người xem bấm nút toàn màn hình gốc của YouTube, trình duyệt đưa `iframe` vào chế độ
  fullscreen **riêng nó**, và lớp watermark (ở ngoài `iframe`) **bị bỏ lại phía sau**, không theo
  vào. Tức là quay màn hình lúc video đang fullscreen sẽ KHÔNG có watermark trong khung hình. Đây
  vẫn đúng bản chất "răn đe, không phải khoá" đã ghi ở trên — chỉ là lỗ hổng cụ thể hơn cần biết
  trước khi ai đó tưởng watermark luôn có mặt. Không tắt fullscreen để vá — đó là đánh đổi trải
  nghiệm xem video đổi lấy một lớp răn đe vốn đã không triệt để; chờ Panda quyết.

**Hình dạng `video_id` — cổng an toàn (review remediation B-T2, blocking):** `provider: "youtube"`
CHỈ phát được khi `video_id` khớp đúng `^[A-Za-z0-9_-]{11}$` (chuẩn 11 ký tự của YouTube). Cổng nằm
trong `lib/session-media.ts` (`resolveVideoDisplay`/`resolveRecordingDisplay`, hàm `chonMediaKhaDung`
dùng chung cho cả hai) — KHÔNG ở tầng Zod: một `video_id` hỏng là lỗi MỘT FIELD, Zod reject sẽ biến
nó thành lỗi shape cho CẢ TRANG (mất luôn đề cương/học liệu vẫn đọc được). Sai hình dạng, hoặc
provider không phải hai giá trị DB cho phép (`youtube`/`cloudflare_stream`), đều ra trạng thái AN
TOÀN *"Không phát được video này."* — KHÔNG dựng `iframe` từ dữ liệu chưa qua cổng.
`cloudflare_stream` KHÔNG bị kiểm hình dạng này (id của nó không phải id YouTube) — luôn là câu
*"Video sẽ có ở bản sau."* bất kể `video_id` là gì.

### 4.6.1. Bài về nhà (DR D5/D6, Plan B Task 3, 2026-09-11)

Khối cuối cùng của trang chi tiết buổi, chỉ dựng khi `is_released === true` **và**
`assignment !== null` (`components/course/AssignmentSection.tsx`) — cùng nhánh JSX với đề cương/học
liệu/media, KHÔNG tách route riêng. Component tự gọi thêm **R-06**
`GET /v1/me/assignments/:id/submissions` (route đó KHÔNG nằm trong `GET .../cohort-sessions/:id`).

| Khối | Nguồn | Quy tắc |
|---|---|---|
| Đề | `assignment.prompt_markdown` | Qua `FormattedText` (§4.6.1a) — có định dạng (D24/D25), KHÔNG còn `whitespace-pre-wrap` chữ thô |
| Hạn nộp + số lượt còn lại | `assignment.deadline`, `assignment.max_attempts` trừ `lichSu.length` | "Không có hạn nộp cố định" khi `deadline === null` |
| Lịch sử nộp bài | R-06 (mọi attempt) | Mỗi dòng: số lần, huy hiệu trạng thái (§5.2), giờ nộp, "Nộp muộn" nếu `is_late`, **chữ đã nộp** (`submission_text`, qua `FormattedText`, `null` thì không dựng khối) — mới, DR D25, xem §4.6.1a — điểm/nhận xét nếu `review !== null` (`feedback_text` giữ chữ thô, KHÔNG qua `FormattedText`) |
| Form nộp | — | Chữ (`SubmissionEditor` — ô soạn thảo kiểu Word, §4.6.1b, DR D26) / link (`input type=url`) / file (`input type=file`) — nộp cần ÍT NHẤT một trong ba |

### 4.6.1a. Bộ hiển thị Markdown an toàn dùng chung — `FormattedText` (DR D24/D25, `.ai/DR-web-hoc-vien-v1.md` §9, 2026-09-12)

`components/ui/formatted-text.tsx` — MỘT component cho toàn bộ chữ có định dạng tập con D24 trên
trang học viên: đề bài (`assignment.prompt_markdown`, mọi chỗ đang in trong §4.6.1) và chữ đã nộp
(`submission_text` trong lịch sử nộp bài, §4.6.1 ở trên). `feedback_text` của giảng viên KHÔNG đi
qua đây — vẫn chữ thô như cũ (ngoài tầm đợt này, D28).

Dựng bằng `react-markdown` + `remark-breaks` (MIT cả hai, D25) — **không** `rehype-raw`, **không**
`dangerouslySetInnerHTML`:
- `allowedElements`: `p`, `br`, `strong`, `em`, `ul`, `ol`, `li`, `a` — đúng tập con D24 (đoạn văn,
  xuống dòng, đậm, nghiêng, danh sách chấm/số, liên kết). Thẻ khác (`h1`–`h6`, `table`, `img`,
  `blockquote`, `code`, `hr`, HTML thô gõ tay trong nguồn Markdown) đều bị loại dù cú pháp nào sinh
  ra; `unwrapDisallowed: true` giữ CHỮ bên trong, chỉ bỏ thẻ bọc.
- `remarkBreaks` — xuống dòng đơn = xuống dòng khi hiển thị (D24), khác Markdown chuẩn (chuẩn gộp
  thành dấu cách).
- `urlTransform` riêng (không dùng `defaultUrlTransform` mặc định — mặc định cho qua cả `irc(s):`,
  `xmpp:`, URL tương đối, RỘNG hơn D25 cho phép): chỉ `http:`/`https:`/`mailto:`, còn lại (kể cả
  `javascript:`) về chuỗi rỗng. Liên kết render `target="_blank"` `rel="noopener noreferrer nofollow"`.

**MỘT file, không nhiều** (review remediation B-T3 — Control ruling: multi-file KHÔNG nằm trong hợp
đồng, Behaviour Task 3 ghi số ít "chữ, link, file"). Ô chọn file không có thuộc tính `multiple`; UI
nói rõ *"Chỉ chọn được một file cho mỗi lần nộp."* ngay dưới ô chọn — tránh người dùng tưởng chọn
được nhiều rồi mất phần chọn thêm mà không hiểu vì sao.

**Trình chọn file — nhãn thay cho input nguyên sinh (review remediation B-int-rem, DESIGN-TOKENS
§4).** Trình chọn file nguyên sinh của trình duyệt đo được 358×19 — không cách nào chỉnh chiều cao
bằng CSS (mỗi trình duyệt tự vẽ nút/khung tên khác nhau). Thay bằng: `<input type="file">` ẩn qua
`sr-only` (KHÔNG `hidden`/`display:none` — vẫn focus được, vẫn trong thứ tự Tab), bọc trong một
`<label>` đóng vai nút phụ ≥44×44 (chữ "Chọn file", icon `Upload`), và một dòng CHỮ riêng ngay dưới
hiện tên file đã chọn ("Chưa chọn file" hoặc tên file — trình duyệt tự vẽ tên trong khung nguyên
sinh, ẩn input đi thì phải tự nói lại). Bấm/Enter/Space trên nhãn mở hộp thoại chọn file (hành vi
gốc của `<label>` bọc `<input type=file>`, không cần JS thêm) — bàn phím vẫn tới được. Vòng focus
hiện trên chính `<label>` khi input bên trong nhận focus (`focus-within`) — đúng giá trị của
`:focus-visible` toàn cục (`globals.css`: 2px, `--ring`, offset 2px), chỉ chuyển chỗ vẽ vì vòng thật
trên input bị `sr-only` cắt khỏi vùng nhìn thấy.

**Nút "Nộp bài" TẮT kèm câu giải thích** khi (đọc theo thứ tự, dừng ở điều kiện khớp đầu tiên):

1. `lichSu.length >= assignment.max_attempts` → *"Đã dùng hết N lượt nộp cho bài này."*
2. có MỘT attempt `status === "submitted"` (đang chờ chấm — CÙNG predicate
   `SubmissionsRepository.findAttemptsSummary` ở server, `needs_revision`/`passed` KHÔNG chặn) →
   *"Còn một lần nộp đang chờ chấm — nộp lại được sau khi có kết quả."*
3. chưa nhập gì (không file, không chữ, không link) → tắt, KHÔNG kèm câu (cùng khuôn
   `SessionRecordingForm` "chưa nhập gì").

**Luồng nộp bài có file** (`lib/submit-flow.ts::submitAssignmentFlow`, hàm THUẦN nhận `fetch` PUT
tiêm qua tham số):

```
có file? → CHẶN SỚM Ở CLIENT (trước bất kỳ lời gọi mạng nào — review remediation B-T3):
              ├─ MIME không nằm trong whitelist → UploadRejectedError("INVALID_MIME_TYPE"), DỪNG
              └─ dung lượng > 25 MiB (26214400 byte) → UploadRejectedError("FILE_SIZE_EXCEEDS_LIMIT"), DỪNG
         → POST .../upload-intents (xin presigned PUT) — mimeType MỘT nguồn duy nhất, dùng lại
           NGUYÊN VẸN cho cả bước này lẫn bước PUT dưới (không đọc `file.type` hai lần ở hai chỗ)
         → PUT thẳng file lên upload_url, `credentials: "omit"`, `Content-Type` = ĐÚNG mimeType vừa
           gửi ở trên
              ├─ KHÔNG ok, HOẶC bản thân lời gọi mạng ném (mất mạng) → CẢ HAI đường đều thành
              │   UploadFailedError, NÉM NGAY, TUYỆT ĐỐI KHÔNG gọi bước dưới — "upload hỏng giữa
              │   chừng không nộp bài nửa vời" (Behaviour Task 3)
              └─ ok → uploadIds = [upload_id]
không file?  → uploadIds = []
             → POST /v1/assignments/:id/submissions { uploadIds, submissionText?, externalUrl? }
             → thành công: XOÁ form (kể cả input file — remount qua `key`, xoá SẠCH giá trị DOM,
               không chỉ state React, để chọn lại được ngay và không còn tên file cũ hiện lại),
               TẢI LẠI R-06 (§5.3 bước 3 — không tự vẽ dòng lịch sử mới)
```

**MIME whitelist + trần dung lượng ở client** (`lib/submit-flow.ts::ALLOWED_UPLOAD_MIME_TYPES`/
`MAX_UPLOAD_SIZE_BYTES`) — MIRROR đúng `UPLOAD_MIME_EXTENSION`/`MAX_UPLOAD_SIZE_BYTES`
(`apps/api/src/modules/storage/storage.types.ts` + `storage.service.ts`): `application/pdf` ·
`application/zip` · `application/json` · `image/png` · `image/jpeg` · `image/webp` · `image/heic` ·
`image/heif` · `application/vnd.openxmlformats-officedocument.wordprocessingml.document` (docx), 25 MiB
(`26214400` byte, biên đóng — bằng đúng trần vẫn qua). Đây là CHẶN SỚM đỡ một lượt mạng, KHÔNG thay
thế server — server vẫn tự kiểm lại và là nguồn thẩm quyền cuối cùng; đổi whitelist ở server mà
quên đổi ở client chỉ khiến client chặn OAN một loại mới (fail-closed, chấp nhận được).
`File.type` rỗng (Chrome/Windows và một số máy Android với `.heic`/`.heif`) thì MIME suy từ đuôi file
(`resolveUploadMime`: jpg/jpeg/png/webp/heic/heif, không phân biệt hoa thường); đuôi lạ ⇒ chặn ở client.
Một MIME duy nhất đó dùng cho cả vé upload-intent, kiểm whitelist và `Content-Type` của PUT lên R2. Ô chọn
file có `accept` = các MIME của whitelist + `.heic`,`.heif`. Ảnh HEIC/HEIF không có bản xem trước: trang chấm
bài hiện file dạng link tải, và AI đọc giúp bỏ qua tệp này (báo "định dạng tệp AI không đọc được").

**Lỗi API** — bảng lời `lib/messages.ts::SUBMIT_ASSIGNMENT_ERROR_MESSAGES` (khoá theo `error.code`):
`MAX_ATTEMPTS_REACHED` · `SUBMISSION_PENDING_REVIEW` · `NOT_ENROLLED` · `ASSIGNMENT_NOT_FOUND` ·
`INVALID_MIME_TYPE` · `FILE_SIZE_EXCEEDS_LIMIT` · `UPLOAD_INTENT_EXPIRED` ·
`UPLOAD_INTENT_UNVERIFIED` · `VALIDATION_FAILED` (mã chung của `ZodValidationPipe`, có thể tới từ
cross-field refine của `submitAssignmentBodySchema`); mã lạ/không đọc được → câu chung.
`INVALID_MIME_TYPE`/`FILE_SIZE_EXCEEDS_LIMIT` dùng CHUNG câu cho cả hai nguồn — client chặn sớm
(`UploadRejectedError`) hoặc server chặn (`ApiError`) — MỘT câu cho MỘT lý do, không có hai câu
khác nhau cho cùng một chuyện. Lỗi CHÍNH BƯỚC PUT (kho lưu trữ, không phải `/v1/*` — dù non-2xx hay
mất mạng) có câu RIÊNG (*"Tải file lên không thành công — chưa nộp bài, thử chọn lại file."*) —
khác câu lỗi nộp bài chung, vì đây là lỗi CHƯA đụng tới `POST .../submissions`.

**Biết trước, không phải lỗi (DR D5):** không route nào chuyển `upload_intents` từ `pending` sang
`verified` — nộp bài có file thật sự sẽ bị `POST .../submissions` từ chối cho tới khi phần đó được
làm (quyết định sản phẩm, ngoài phạm vi Task 3). Luồng web vẫn dựng ĐÚNG hợp đồng và hiện đúng câu
lỗi tiếng Việt khi gặp.

### 4.6.1b. Ô soạn thảo kiểu Word + tự lưu nháp — `SubmissionEditor` (DR D26/D27, `.ai/DR-web-hoc-vien-v1.md` §9, Plan H task H3, 2026-09-12)

`components/course/SubmissionEditor.tsx` thay `<textarea>` chữ thô cũ ở form nộp bài (§4.6.1) —
TipTap v3 giới hạn ĐÚNG tập con D24 (đoạn văn, xuống dòng, đậm, nghiêng, danh sách chấm/số; KHÔNG
tiêu đề/bảng/ảnh/HTML thô/link chèn qua toolbar), xuất/nhập **Markdown** qua `@tiptap/markdown` —
không bao giờ xuất HTML. Schema editor tắt: `blockquote`/`code`/`codeBlock`/`heading`/
`horizontalRule`/`strike`/`underline`/`link`/`trailingNode` (`lib/submission-editor-doc.ts`).

**Thanh công cụ** (nhãn tiếng Việt + `aria-pressed`): Đậm · Nghiêng · Danh sách chấm · Danh sách số.
Phím tắt Ctrl/Cmd+B, Ctrl/Cmd+I (đăng ký sẵn bởi chính extension Bold/Italic). Enter = đoạn văn mới,
Shift+Enter = xuống dòng trong cùng đoạn (mặc định của `paragraph`/`hardBreak`, không cấu hình
thêm). Nút toolbar `onMouseDown` chặn `preventDefault` — bấm nút không được cướp focus khỏi ô soạn
(mất focus giữa chừng làm sai vị trí con trỏ cho lượt gõ tiếp theo).

**Tách gói (D26 "chỉ tải ở trang có form nộp bài"):** `AssignmentSection.tsx` nạp `SubmissionEditor`
qua `next/dynamic(..., { ssr: false })`, khai ở **cấp module** (không phải trong thân component —
gọi `dynamic()` mỗi render sẽ tạo component lazy MỚI mỗi lần, remount editor mỗi phím). Đo được:
`@tiptap`/ProseMirror nằm trong một chunk RIÊNG (~445 KB) không xuất hiện ở `page_client-reference-
manifest.js` của BẤT KỲ route nào — tải thật ONLY khi `SubmissionEditor` mount (buổi đã release +
có assignment), không kéo vào các trang khác.

**Nạp JSON an toàn, không nạp thẳng chuỗi Markdown (`lib/submission-editor-doc.ts::markdownToSafeDoc`):**
`@tiptap/markdown` dịch cú pháp Markdown sang JSON theo bảng token của `marked`, KHÔNG kiểm lại với
schema thật của editor — một dòng "# ghi chú" gõ NHƯ CHỮ THƯỜNG (heading đã tắt khỏi schema) vẫn
được dịch thành node `heading` thật; nạp thẳng JSON đó làm `createNodeFromContent` (`@tiptap/core`)
ném lỗi rồi ÂM THẦM trả về TÀI LIỆU RỖNG — mất trắng cả nháp, không chỉ mất định dạng (đo được lúc
soạn task này). `markdownToSafeDoc` khử cây JSON TRƯỚC khi `setContent`: node lạ có chữ bên trong
→ giữ chữ (bọc `paragraph` nếu cần, cùng tinh thần `unwrapDisallowed` của `FormattedText`, §4.6.1a);
node lạ không có chữ (vd `horizontalRule`) → bỏ hẳn. Tài liệu rỗng sau khi khử vẫn ra MỘT `paragraph`
rỗng (không phải `content: []`, JSON không hợp lệ với schema `Document`).

**Nháp bài nộp lưu server (D27)** — `GET`/`PUT /v1/me/assignments/:id/draft` (H1, cùng gate truy cập
với nộp bài, cùng luật chọn lớp D20):

- Mở trang: `AssignmentSection` gọi `GET .../draft` CÙNG lượt với R-06 (`Promise.all`, một `useAsync`)
  — lỗi gate của route nào cũng làm cả khối rơi vào `ErrorState` chung. Có nháp → nạp và Ô SOẠN **và**
  Ô LINK; `null` → cả hai trống, không gọi `PUT` nào.
- Gõ (ô soạn hoặc ô link) → hẹn giờ 2 giây SAU LẦN GÕ CUỐI mới gọi `PUT` (huỷ hẹn giờ cũ, đặt lại mỗi
  lần đổi — KHÔNG PHẢI một `PUT` mỗi phím). Nút **"Lưu nháp"** gọi `PUT` NGAY, huỷ hẹn giờ đang treo.
- Dòng trạng thái (`role="status"`, cạnh nút "Lưu nháp"): *"Đang lưu…"* / *"Đã lưu nháp lúc HH:MM"* /
  *"Chưa lưu được — thử lại."*. **Lưu lỗi KHÔNG chặn nút "Nộp bài"** (điều kiện tắt nút chỉ đọc hết
  lượt/đang chờ chấm/đang gửi/chưa có nội dung — không đọc trạng thái lưu nháp).
- Nộp bài THÀNH CÔNG ⇒ ô soạn + ô link trống NGAY (server đã xoá nháp trong cùng transaction ghi bài,
  H1 `writeSubmission`) — huỷ hẹn giờ tự lưu còn treo TRƯỚC khi xoá state (tránh một `PUT` bắn trễ với
  nội dung cũ tạo lại nháp "ma"), remount `SubmissionEditor` qua đổi `key` (CÙNG khuôn `fileInputKey`
  — ProseMirror giữ state riêng ngoài React, không có API "clear" nào khác chắc chắn bằng remount).
- Đồng hồ debounce là một SEAM test (`AssignmentSection.tsx::draftAutosaveClock`, export riêng —
  test thay `setTimeout`/`clearTimeout` của đối tượng này, không đụng `globalThis`, cùng khuôn
  `checkinClock` của `SessionCheckin.tsx`).

### 4.6.1c. Một PUT tại một thời điểm · nộp bài không chờ quá 3 giây · 409 · a11y (DR D30, `.ai/DR-web-hoc-vien-v1.md` §10, Plan H "Vòng 2" task H5, 2026-09-12 tối)

Sửa tiếp §4.6.1b sau khi review đo được (đêm 12/09) hai race ở client: nhiều `PUT` nháp có thể chạy
song song (một cái có thể về SAU `POST` nộp bài và tạo lại nháp vừa bị xoá — "nháp ma"), và client
chờ một `PUT` treo KHÔNG GIỚI HẠN có thể làm nộp bài treo theo. Server (H4, DR D29) khoá tuần tự
`PUT`/`writeSubmission` theo `(enrollment_id, assignment_id)` và so `attempts_seen` — phần dưới đây
là nửa CLIENT của cùng chốt đó.

- **Một `PUT` nháp tại một thời điểm** (`AssignmentSection.tsx::saveDraftNow`/`startPut`): đã có một
  `PUT` đang bay thì hẹn giờ debounce hết hạn HOẶC bấm "Lưu nháp" KHÔNG gửi thêm request — chỉ ghi
  đè bản mới nhất (`pendingLatestRef`, không xếp hàng từng phím). `PUT` đang bay xong TỰ bắn tiếp
  ĐÚNG MỘT `PUT` mang bản mới nhất đó, nếu có.
- **`attempts_seen`** — mỗi `PUT` mang thêm trường này (BẮT BUỘC, D29): số lượt trong lịch sử nộp
  (R-06, `assignment-submissions`) trang ĐANG HIỂN THỊ lúc gọi (`lichSu.length`), KHÔNG phải hằng số.
  Nộp thành công ⇒ lịch sử tải lại, lượt kế tiếp tự dùng số mới.
- **Nộp bài không chờ quá 3 giây** (`SUBMIT_WAIT_TIMEOUT_MS`, `guiBai`): bấm "Nộp bài" huỷ hẹn giờ
  tự lưu đang treo, bỏ bản chờ gửi (`pendingLatestRef`), rồi chờ `PUT` đang bay (nếu có) TỐI ĐA 3
  giây; quá hạn thì HUỶ nó bằng `AbortController` (`inFlightAbortRef`) và gửi `POST` nộp bài ngay,
  không đợi thêm — một lượt lưu nháp treo/lỗi không bao giờ làm nộp bài treo hay khoá nút quá hạn.
  Đồng hồ đếm hạn này là một SEAM test RIÊNG (`submitWaitClock`), tách khỏi `draftAutosaveClock` để
  hai mốc thời gian (debounce 2s, trần nộp bài 3s) khoá được ĐỘC LẬP trong test.
- **Nộp thành công ⇒ không còn `PUT` nào nữa cho lượt soạn đó** — huỷ hẹn giờ + bỏ bản chờ gửi lần
  nữa ngay sau khi `POST` xong. Review độc lập (H5 remediation) đo được nguồn phát sinh THẬT của
  "một PUT rỗng đi sau POST": `SubmissionEditor.tsx` khoá ô soạn bằng `editor.setEditable(!disabled)`
  mỗi khi `chanThaoTac` đổi (bấm "Nộp bài" ⇒ `dangGui=true` ⇒ ô soạn bị khoá) — TipTap
  `setEditable(editable, emitUpdate)` PHÁT sự kiện `update` trừ khi gọi với `emitUpdate=false`, nên
  bản trước vô tình bắn `onChangeMarkdown` ⇒ `scheduleAutosave` ĐẶT LẠI một hẹn giờ tự lưu MỚI ngay
  giữa lúc đang nộp bài. Sửa TẬN GỐC: `editor.setEditable(!disabled, false)` — đổi trạng thái khoá
  KHÔNG BAO GIỜ tự nó làm nội dung tài liệu đổi, không có lý do phát `update`. Cộng thêm phòng thủ ở
  `AssignmentSection.tsx`: `scheduleAutosave`/`saveDraftNow`/nhánh coalesce trong `startPut` đều
  kiểm `submittingRef.current` (bật suốt một lượt `guiBai`) và từ chối đặt hẹn giờ/gửi PUT mới nếu
  đang nộp bài.
- **`409 DRAFT_STALE`** (mã lỗi mới, D29, `error-codes.ts` phía server) — `saveDraftNow` dừng hẳn tự
  lưu cho form đó (`draftStaleRef`, không gửi thêm `PUT` nào nữa, kể cả bấm tay) cho tới khi trang
  được tải lại. Hai ca:
  - `PUT` đó GỬI TRƯỚC lúc bấm "Nộp bài" của CHÍNH trang này (đang được `guiBai` chờ khi `409` về)
    ⇒ server đã đúng (một nơi khác vừa nộp trong lúc PUT đang bay) — **im lặng**, `POST` vẫn tiếp
    tục bình thường.
  - Ngược lại (không có lượt nộp nào đang chạy) ⇒ nơi khác đã nộp bài này trong lúc đang gõ dở ở
    đây — hiện **"Bài này vừa được nộp ở nơi khác — tải lại trang để xem."** (`lib/messages.ts::DRAFT_STALE_ELSEWHERE_MESSAGE`).
- **a11y ô soạn** (`SubmissionEditor.tsx`, đo 12/09 tối: cây a11y không thấy `contenteditable` là
  một ô nhập) — thêm `role="textbox"` và `aria-multiline="true"` vào `editorProps.attributes`,
  cạnh `aria-label` đã có.

---

### 4.7. `/lop-cua-toi/[cohortId]/bai-tap` — mọi bài tập của lớp (DR D6, Plan B Task 4, 2026-09-11)

Nguồn: **R-05** `GET /v1/me/assignments?cohort_id=` — KHÔNG truyền `?status=` (trang cần TOÀN BỘ
bài của lớp để tự phân hạng/tự hiện huy hiệu, không phải một trạng thái riêng).

Danh sách phẳng, sắp theo `deadline` tăng dần (`lib/todo.ts::sortAssignmentsByDeadline` — MỘT luật
sắp dùng chung với Home, không phải hai bản có nguy cơ lệch). Mỗi dòng:

| Trên màn hình | Lấy từ |
|---|---|
| Tiêu đề | R-05 `title` |
| Hạn nộp | R-05 `deadline` — "Không có hạn nộp cố định" khi `null` |
| Lượt còn lại | R-05 `attempts_remaining`/`max_attempts` |
| Huy hiệu trạng thái (BB-2) | `assignmentStatusBadge(computeAssignmentDisplayStatus(...))` (`lib/assignment-status.ts` + `lib/status.ts`) — 5 giá trị: Chưa nộp · Đang chờ chấm · Cần nộp lại · Đạt · Quá hạn |

Bấm một dòng ⇒ `/lop-cua-toi/{cohortId}/buoi/{session_id}` (`components/course/MyAssignmentList.tsx`).

**Trạng thái đọc THẲNG `is_overdue` + `latest_submission.status` mà SERVER trả (R-05) — SERVER là
nguồn sự thật, KHÔNG tự so `deadline` với đồng hồ CLIENT** (đổi ở review remediation B-T4-rem,
finding "Important" — bản đầu tự tính lại "quá hạn" từ `deadline` + `now` đọc MỘT LẦN lúc tải
trang, nên qua khỏi deadline mà không tải lại trang thì huy hiệu hiện trạng thái CŨ; is_overdue của
server "đông cứng cho tới lần tải lại kế" giờ là hành vi CHUNG với mọi field khác của trang, đúng
luật `is_released`/`canJoin` đã áp toàn app). `computeAssignmentDisplayStatus` (`lib/assignment-status.ts`)
MIRROR đúng thứ tự ưu tiên của server (`computeAssignmentStatus`, `assignment-status.util.ts`), chỉ
khác ở CHỖ ĐỌC: đọc `is_overdue` thay vì tự so ngày. Trang không còn cần state `now`.

Rỗng: "Lớp chưa có bài tập nào." — không hình, không khoảng trắng im lặng (§6.2).

---

### 4.8. `/thong-bao` — thông báo + đánh dấu đã đọc (DR D7, Plan B Task 5, 2026-09-11; sửa review
remediation B-T5-rem cùng ngày — pagination, hình id, fallback lỗi đọc, đua request chuông)

Nguồn: **R-08** `GET /v1/me/notifications?limit=50` (`lib/api.ts::getMyNotifications`), MỘT TRANG
mỗi lượt gọi, KHÔNG đi hết cursor NGAY LÚC MỞ TRANG qua `fetchAllPages` (khác R-03/R-16/R-39):
thông báo tích luỹ mãi theo thời gian sống tài khoản, tải hết ngay lúc mở trang nghĩa là tải toàn
bộ lịch sử mỗi lần mở. **Khác bản đầu (đã sửa ở B-T5-rem):** hàm nhận `cursor` tuỳ chọn và trả
`nextCursor` — trang có nút **"Xem thêm"** gọi lại với cursor đó, gộp vào danh sách đang hiện
(dedupe theo `id` trước khi gộp — lớp phòng, không phải vì keyset lẽ ra lặp), ẩn nút khi
`nextCursor === null`. Bản đầu chỉ gọi một lần lúc tải và không trả `next_cursor` ra ngoài — lịch
sử quá 50 dòng khi đó KHÔNG BAO GIỜ đọc được, không có gì báo; đó là bug, không phải giới hạn có
chủ đích, và đã đóng. Mở cho **mọi vai** (R-08 không `@Roles`, cùng authz R-01/R-09) — mục "Thông
báo" trên `AppShell` luôn có bất kể tổ hợp vai (`lib/nav.ts`).

Đầu trang: `{unread_count} chưa đọc` (server tính, KHÔNG đếm lại `read_at === null` ở client — hai
nguồn đếm song song là hai cơ hội lệch nhau) + nút **"Đánh dấu tất cả đã đọc"**
(`POST .../read-all`), chỉ hiện khi `unread_count > 0`.

Mỗi dòng: tiêu đề, nội dung, giờ tạo (hiện theo **giờ Việt Nam cố định** — thông báo không gắn với
một `cohort.timezone` nào, khác mọi giờ buổi học/hạn nộp trong app này mà §5.1 cấm fallback; đây là
lựa chọn sản phẩm có chủ đích, không phải bỏ sót luật), và chữ **"Mới"** (BB-2 — chữ, không chỉ
chấm màu) khi `read_at === null`.

**Bấm một dòng** (Behaviour) ⇒ `POST .../notifications/:id/read`, rồi đi tới đích trong `data_json`
**nếu có** (`lib/notification-target.ts::notificationTargetPath`, hàm thuần — `type` → đường dẫn).
Chữ "nếu có" là điều kiện thật, không phải trang trí: BA `type` ở v1 này dựng được đường dẫn —
`session_rescheduled`, `submission_reviewed` (D14, Plan C task 6, đóng gap dưới đây) và
`session_location_changed` (D16, Plan F task 2, xem hộp bên dưới) — cả ba cùng luật id (có đủ
`cohort_id` + `cohort_session_id`) → `/lop-cua-toi/{cohortId}/buoi/{sessionId}` (D2). Ba loại còn
lại đang chạy ở worker (`notification-fanout.handler.ts`) — `type` lạ **và** các `type` đã biết
dưới đây đều trả **không điều hướng** (chỉ đánh dấu đọc):

| `type` (cột `he_thong.notifications.type`) | Vì sao KHÔNG dựng được đường dẫn ở v1 |
|---|---|
| `submission_created` | Dành cho mentor chấm bài — web chưa có màn chấm bài (Ngoài tầm, Goal Plan B) |
| `escalation_answered` / `escalation_assigned` | Web chưa có màn hỗ trợ/phiếu (Ngoài tầm) |

> **`submission_reviewed` — lỗ hổng hợp đồng ĐÃ BIẾT ở Plan B (cùng khuôn "recording mới" ở
> §4.2.5), ĐÃ ĐÓNG ở Plan C task 6.** Payload Plan B chỉ có `{ submission_id }`; `notification-fanout.handler.ts`
> (Plan C task 5) nay ghi thêm `cohort_id`/`cohort_session_id` (tra `submission → enrollment.cohort_id`;
> `assignment.lesson_id → cohort_sessions` cùng cohort) vào `data_json` của `submission.reviewed`.
> Web thêm `case "submission_reviewed"` dùng CHUNG nhánh với `session_rescheduled` (cùng luật id).
> Thông báo CŨ (ghi trước khi worker đổi, chỉ có `submission_id`) vẫn hiện được — chỉ KHÔNG điều
> hướng, đúng nghĩa "đi tới đích nếu có", không phải lỗi.

> **`session_location_changed` (D16, Plan F task 2) — điều hướng ngay từ đầu, không phải gap đóng
> sau.** Staff đổi địa điểm buổi (`PUT /v1/cohort-sessions/:id/location`) phát event
> `session.location_changed`; worker (`notification-fanout.handler.ts`) ghi `data_json` CÙNG hình
> `{cohort_id, cohort_session_id}` như `session.rescheduled` ngay từ lần đầu (không có payload cũ
> thiếu trường như `submission_reviewed`). Web thêm `case "session_location_changed"` dùng CHUNG
> nhánh với `session_rescheduled` (cùng luật id) — "web điều hướng như D14" (DR §7 D16).

**Hình id trong `data_json`** — `data_json` là JSONB, không qua Zod, và đi thẳng vào một đường dẫn
Next.js (`router.push`). `notificationTargetPath` CHỈ nhận id đúng hình id thật của DB: chuỗi khớp
`^[1-9][0-9]*$` hoặc số nguyên dương an toàn (`Number.isSafeInteger`) — số âm, số thập phân, chuỗi
dạng khoa học (`"1e3"`), chuỗi có số 0 đứng đầu, và bất kỳ chuỗi nào khác (`"../x"`, `"7?x"`, …) đều
`null`. Đo bằng bảng ID ở `lib/notification-target.spec.ts` (cô lập `cohort_session_id`, giữ
`cohort_id` hợp lệ, đúng luật "hai nửa điều kiện A AND B cần fixture tách riêng từng nửa" của review
bar chung).

**Lỗi đánh dấu đọc** (mạng/500): KHÔNG lạc quan xoá "Mới" — chữ đó là dữ liệu server đã tải, chỉ
đổi khi tải lại (`reload()`) THÀNH CÔNG. Dòng lỗi hiện câu "Chưa đánh dấu đã đọc được — thử lại."
cạnh dòng đó, `role="alert"`. 401 vẫn thắng mọi nhánh khác (§6.3). **Không phải ngõ cụt** (Control
ruling B-T5-rem): nếu thông báo đó CÓ đích (`notificationTargetPath` khác `null`), một liên kết
tường minh "Đi tới nơi này" hiện cạnh câu lỗi — điều hướng THẬT qua `<Link>`, không gọi lại API
đang lỗi — để một lỗi đánh dấu đọc không khoá luôn đường tới nội dung.

**Chuông trên `AppShell` cập nhật NGAY** sau khi đánh dấu đọc — kể cả khi không điều hướng đi đâu
(vẫn đứng ở `/thong-bao`). Chuông và trang là HAI CÂY khác nhau (`AppShell` BỌC trang, không phải
con của nó), nên `reload()` của trang không tự chạm tới state của chuông — cầu nối là
`lib/notification-bus.ts` (một danh sách listener cục bộ, không thư viện state): trang phát tín
hiệu "có thể đã đổi" sau MỖI lệnh ghi thành công (đọc một / đọc tất cả), `AppShell` nghe và tải lại
`unread_count`. Thiếu cầu nối này là đúng counterexample bảng nghiệm thu: *"Tải lại danh sách nhưng
không tải lại số chuông"*.

**Đua request ở chuông** (sửa B-T5-rem): bấm đọc nhiều thông báo gần nhau bắn nhiều lượt gọi
`/v1/me/notifications?limit=1` chồng lên nhau, mạng KHÔNG đảm bảo trả lời theo đúng thứ tự đã gọi.
`AppShell` đánh số thứ tự lượt gọi (`seq`), một response chỉ được ghi vào state khi nó vẫn là lượt
MỚI NHẤT ĐÃ GỌI tại thời điểm gọi (không phải thời điểm xong) — response trễ của một lượt cũ hơn bị
bỏ qua, không ghi đè số của lượt mới hơn đã xong trước.

Rỗng: "Chưa có thông báo nào." — không hình, không nút "Đánh dấu tất cả" (§4b.5/§6.2).

---

### 4.9. Địa điểm buổi offline/hybrid (DR D16, Plan F Task 4, 2026-09-11)

Ba nơi hiện `location {name, address, map_url}` (R-03/R-40, `CohortSessionLocationDto`) — CÙNG
component `SessionLocationInfo` (`components/course/SessionLocation.tsx`):

1. **Dòng buổi** (`SessionItem`, Lịch học + Home "Các buổi sắp tới") — ngay dưới khối
   tiêu đề/giờ/huy hiệu, ĐỘC LẬP với `hideSchedule` (D15) và `is_released`.
2. **Trang chi tiết buổi** — heading "Địa điểm" riêng, `leadText={null}` (không lặp chữ "Đến lớp"),
   nằm NGOÀI nhánh `!detail.is_released`/`is_released` (khác đề cương/học liệu/video/recording).
3. **Home, Dynamic Primary Card** — thay/kèm nút "Vào lớp"/"Vào phòng học":
   - buổi THUẦN OFFLINE (`location` có, `meeting_url` không) — "Đến lớp: <tên>" + "Mở bản đồ"
     **THAY HẲN** nút vào phòng (không có phần online nào để vào);
   - **hybrid** (cả hai có) — hiện **CẢ HAI**: nút vào phòng VÀ khối địa điểm;
   - trạng thái `next-session` (chưa tới lúc hiện nút vào lớp) — khối địa điểm VẪN hiện: D16
     "hiện ngay khi ghi danh" áp cho MỌI trạng thái JIT, không chỉ lúc sắp/đang diễn ra.

**KHÔNG qua cổng release** — khác `meeting_url`/`recording`/`video`: `location` của R-03/R-40 trả
cho học viên có enrollment `active`/`completed` mà KHÔNG kiểm `is_released` (Plan F Task 1). Người
phải đi lại cần biết địa chỉ TRƯỚC khi buổi mở, không đợi tới giờ (§4.2.2 nguyên tắc gốc của
`meeting_url` KHÔNG áp cho field này).

**An toàn `map_url`**: chỉ render thành `<a href>` khi bắt đầu đúng `https://` — giá trị khác
(`http://`, `javascript:`, chuỗi rỗng, `null`) ẩn nút "Mở bản đồ", giữ tên/địa chỉ. Server đã kiểm
lúc GHI (Task 1, integration `javascript:` ⇒ 400); đây là lớp phòng thủ THỨ HAI ở phía ĐỌC.

`location === null` (buổi thuần online) ⇒ không hiện khối nào ở cả ba nơi — hành vi GỐC giữ nguyên.

### 4.10. `/check-in/[sessionId]` — học viên tự check-in bằng QR (DR D17, Plan F Task 4, 2026-09-11)

Trang mở KHI học viên quét mã QR trên màn hình staff (Plan F Task 5, ngoài phạm vi task này) —
không có lối vào nào khác từ trong app. URL dạng `/check-in/<sessionId>?t=<mã>`.

**Luồng:** đọc `t` từ URL (SAU mount, `window.location.search` — KHÔNG dùng `useSearchParams` để
khỏi cần bọc `<Suspense>` chỉ cho một query string) → gọi
`POST /v1/me/cohort-sessions/:id/check-in {token}` MỘT LẦN lúc tải → hiện kết quả. Nút "Thử lại" gọi
lại, đọc `t` lại từ URL mỗi lần (không giữ trong biến sống lâu hơn một lượt gọi).

**Bốn trạng thái** (`components/checkin/CheckInScreen.tsx`):
- **Thiếu `t`** (vắng mặt hoặc rỗng sau trim) — "Thiếu mã check-in trên đường dẫn — quét lại mã QR
  đang hiện trên màn hình lớp." KHÔNG gọi mạng (không có gì hợp lệ để gửi), KHÔNG có nút "Thử lại"
  (đọc lại URL không sửa được việc thiếu `t`).
- **Thành công** — "Check-in thành công" + trạng thái (`present` → "Có mặt đúng giờ", `late` →
  "Đến muộn", giá trị lạ hiện nguyên văn — W-13) + giờ ghi nhận theo **múi giờ trình duyệt** của
  người vừa bấm (KHÔNG theo `cohort.timezone` — trang này không gọi R-02, và người đang đứng tại
  lớp thì múi giờ máy của họ đúng là múi giờ tại chỗ, khác lý do §5.1 dùng `cohort.timezone` cho
  GIỜ HỌC).
- **Lỗi theo mã** (`lib/messages.ts::checkInErrorMessage`, bảng khoá theo `ApiError.code`) — MỖI mã
  MỘT câu tiếng Việt: `NOT_FOUND` ("không có tên trong lớp"), `SESSION_NO_LOCATION`,
  `CHECKIN_NOT_OPENED`, `CHECKIN_WINDOW_CLOSED`, `INVALID_CHECKIN_CODE`, `VALIDATION_FAILED`; mã lạ
  hoặc không đọc được (mạng/500/shape) → câu chung. Có nút "Thử lại".
- **Chưa đăng nhập (401)** — điều hướng `router.replace(/dang-nhap?next=<URL hiện tại đã encode>)`,
  KHÔNG hiện màn lỗi nào (khác mọi trang khác trong app: những trang đó về thẳng `/dang-nhap` không
  kèm gì). `/dang-nhap` đọc `next` (validate: phải là đường dẫn TƯƠNG ĐỐI bắt đầu đúng MỘT `/`,
  không `//host/...` — chặn open-redirect qua callback OAuth) và dùng làm `callbackURL` của Better
  Auth — đăng nhập xong quay lại ĐÚNG URL `/check-in/...?t=...`, không mất mã.

**Token KHÔNG BAO GIỜ vào `localStorage`** — sống trong state React trong suốt vòng đời trang, đọc
lại từ URL mỗi lần cần (kể cả "Thử lại"). Đo bằng `Storage.prototype.setItem` không bị gọi
(`CheckInScreen.spec.tsx`), không đoán qua việc không thấy nó trong UI.

---

## 5. Quy ước hiển thị

### 5.1. Thời gian và tiền

- API trả **ISO-8601 UTC** (`SPEC-web §8b.1`). Server **không** đổi sang giờ Việt Nam.
- Client hiển thị theo `cohort.timezone`. Field này **chỉ có ở R-02**, không có ở R-03 — xem §4.3
  về việc màn "Lịch học" bắt buộc gọi R-02.
- `cohort.timezone` là **NOT NULL** (`SPEC-web.md:253` — `timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh'`),
  và `SPEC-web.md:1357` chốt *"response luôn kèm `timezone` khi ngữ cảnh là cohort"*. Mặc định là do DDL
  đặt, không phải do client bù. Nên **không dựng fallback ở client**: thiếu field này nghĩa là hợp đồng đã vỡ ⇒
  **hiện màn lỗi §6.3**. Lặng lẽ rơi về `Asia/Ho_Chi_Minh` sẽ hiện sai giờ mà trông y như đúng.
  **Không** dùng timezone của máy người dùng — học viên ngồi ở Nhật vẫn phải thấy đúng giờ lớp học.
- Mỗi màn hình có giờ phải ghi rõ múi giờ đang hiển thị (xem wireframe §4.3).
- Định dạng ngày giờ và câu múi giờ: `SPEC-giao-dien-phase1.md §2.2`.
- v1 không hiển thị tiền. (Khi có: tiền là **string** trong response, `SPEC-web §8b.1` — parse
  thành `number` là làm sai số tiền.)

### 5.2. Bảng dịch trạng thái

Hai bảng dưới **liệt kê đủ** enum trong DDL — không có dòng "còn lại", để không nhãn nào nuốt mất
một giá trị lạ.

`cohort.status` (màn "Lớp của tôi") — enum đủ theo `SPEC-web.md:256`
(`draft, enrollment_open, upcoming, in_progress, completed, archived`):

| Giá trị | Nhãn | Có hiện ở "Lớp của tôi" không |
|---|---|---|
| `draft` | Nháp | Không kỳ vọng gặp — học viên không có enrollment vào lớp nháp |
| `enrollment_open` | Đang mở đăng ký (học viên đã `active` trong lớp thấy "Sắp khai giảng", `lib/status.ts::myCohortBadge`) | Có |
| `upcoming` | Sắp khai giảng | Có |
| `in_progress` | Đang học | Có |
| `completed` | Đã kết thúc | Có |
| `archived` | Đã lưu trữ | Có |

`enrollment.status` (màn "Lớp của tôi" và trang trong lớp) — 8 giá trị theo CHECK của
`db/migrations/003`; nhãn ở `lib/status.ts::enrollmentStatusBadge`, nhóm ở `enrollmentAccess` (§4.3).
`active` và `completed` không có nhãn riêng (màn nói bằng nhãn của lớp):

| Giá trị | Nhãn | Nhóm |
|---|---|---|
| `active` | — | Vào được |
| `completed` | — | Vào được |
| `suspended` | Tạm dừng | Vào được |
| `pending` | Chờ xác nhận | Chờ |
| `deferred` | Bảo lưu | Chờ |
| `withdrawn` | Đã rút | Đã rời |
| `transferred` | Đã chuyển lớp | Đã rời |
| `refunded` | Đã hoàn tiền | Đã rời |

> Giá trị lạ ⇒ nhóm Đã rời, nhãn nguyên văn, tông cảnh báo (cùng luật W-13). Chữ khớp
> `ChungNhanAdminSection.tsx` (viết hoa chữ đầu).

`session.status` + `is_released` (màn "Lịch học") — enum đủ theo `SPEC-web.md:278`
(`scheduled, live, completed, cancelled`). **Đọc theo thứ tự, dừng ở dòng khớp đầu tiên:**

| Điều kiện | Nhãn |
|---|---|
| `is_released == false` | Chưa mở |
| `status == 'cancelled'` | Đã huỷ |
| `status == 'completed'` | Đã học xong |
| `status == 'live'` | Đang diễn ra |
| `status == 'scheduled'` | Sắp diễn ra |

> **Mọi màn đọc giờ thật** (`lib/status.ts::sessionBadgeAt`, học viên lẫn staff): không job nào ghi `status` sang
> `live`/`completed`, nên buổi đã mở có `status == 'scheduled'` và `end_time` đã qua hiện **Đã học xong**; đang
> trong khung `session_date ≤ now < end_time` hiện **Đang diễn ra**. `is_released == false` và `cancelled`
> vẫn đứng trước, không bị đổi. API R-03/R-40 đã trả `status` suy từ giờ cùng công thức
> (`effectiveSessionStatus`, `@hnca/shared`); màn tính lại theo đồng hồ của máy để buổi vừa kết thúc đổi nhãn khi mở lâu.
>
> **"Đã kết thúc" chỉ có một định nghĩa** (`buoiDaKetThuc`, `lib/trang-thai-lop.ts`, dựa trên `sessionHasEnded` của `@hnca/shared`):
> không huỷ VÀ `end_time <= now`. Cột `status` và `actual_ended_at` không thay cho giờ: `actual_ended_at` ghi mỗi lượt Zoom
> `meeting.ended` (vào thử trước giờ, rớt mạng rồi mở lại phòng), nên giữa buổi học viên vẫn thấy **Đang diễn ra** và nút vào phòng.
> Lịch học (nhóm Đã học / Tiếp theo), JIT (buổi hiện tại), thẻ "Buổi đã học gần nhất" cùng số "Xem tất cả N buổi đã học", bộ đếm
> "Đã học x/y" và khối "Ghi hình buổi học" của trang chi tiết buổi đều cùng luật giờ này, nên một buổi không thể vừa "Đang diễn ra" vừa
> "Đã học", và nút "Xem lại ghi hình" luôn dẫn tới trang có khối `#ghi-hinh`. Mở trang chi tiết buổi với `#ghi-hinh` trên URL: khi khối
> ghi hình đã render, trang cuộn tới khối đó đúng một lần (dữ liệu tải phía client nên trình duyệt không tự cuộn được).

> **Không có `rescheduled`.** Buổi dời lịch được ghi bằng cách đổi `session_date` (lệnh
> `POST /v1/cohort-sessions/:id/reschedule`), `status` vẫn là `scheduled`. Đừng dựng nhãn cho một
> trạng thái không tồn tại.
>
> **Giá trị ngoài hai bảng trên** ⇒ hiện **nguyên văn** giá trị đó, không rơi về nhãn mặc định.
> Vì bảng đã liệt kê đủ enum hiện tại, gặp giá trị lạ nghĩa là **server đã thêm trạng thái mới** —
> nuốt nó thành "Sắp diễn ra" là giấu mất thay đổi đó.

`assignment_submissions.status` (lịch sử nộp bài, R-06, Plan B Task 3) — enum đủ theo CHECK
constraint `SUBMISSION_STATUSES` (`apps/api/.../submission.types.ts`: `submitted, needs_revision,
passed`), `lib/status.ts::submissionStatusBadge`:

| Giá trị | Nhãn | Tone |
|---|---|---|
| `submitted` | Đang chờ chấm | primary |
| `needs_revision` | Cần nộp lại | warning |
| `passed` | Đạt | success |

> Giá trị lạ ⇒ hiện nguyên văn (cùng luật W-13 ở trên).

---

## 6. Trạng thái không-vui — phần bắt buộc, không phải phần tô điểm

### 6.1. Bốn trạng thái — mỗi màn hình phải xử lý đủ, kể cả bằng cách nói rõ mình không có trạng thái nào

| Trạng thái | Yêu cầu |
|---|---|
| Đang tải | Khung xám giữ chỗ. **Cấm** hiện danh sách rỗng trong lúc chờ |
| Có dữ liệu | §4 |
| **Rỗng thật** (200, mảng rỗng) | §6.2 |
| **Lỗi** (mạng, 5xx, 401, 404) | §6.3 |

> **Ngoại lệ đã biết — màn "Lịch học" KHÔNG có trạng thái rỗng-200.** Hợp đồng R-03 trả
> **404 `COHORT_NOT_FOUND`** khi trang đầu rỗng, nên "lớp chưa có buổi nào" đi vào nhánh **lỗi**,
> không phải nhánh rỗng (§6.3, W-07c). Chỉ màn "Lớp của tôi" (R-02) mới có rỗng-200 thật (§6.2).
> Đây là hệ quả của thiết kế chống oracle, không phải thiếu sót — đừng "sửa" bằng cách bịa một màn
> rỗng ở client.

**Chốt cứng: "rỗng" và "lỗi" phải là hai giao diện KHÁC NHAU.** Vẽ chung một màn "Không có dữ liệu"
là biến một sự cố API thành một câu nói dối với người dùng — và không ai đi báo lỗi cả. Đây chính
là loại hỏng âm thầm mà repo này đã trả giá nhiều lần.

### 6.2. Rỗng thật — "chưa có lớp nào"

R-02 trả `200` với mảng rỗng ⇒ người này đăng nhập được nhưng **không gắn với enrollment nào**.

Nguyên nhân thực tế phổ biến nhất: **đăng nhập bằng Google khác với email đã đăng ký khoá**
(Account Claim theo email, `SPEC-web §1`). Nên màn hình rỗng phải nói đúng điều đó:

```
┌──────────────────────────────────────────────────────┐
│                                                      │
│   Chưa thấy lớp nào gắn với tài khoản này            │
│                                                      │
│   Bạn đang đăng nhập bằng:                           │
│   hocvien@example.com                                │
│                                                      │
│   Nếu bạn đã đăng ký khoá học bằng một email khác,   │
│   hãy đăng xuất và đăng nhập lại bằng email đó.      │
│                                                      │
│   [ Đăng xuất ]      [ Nhắn cho HNCA qua Zalo ]      │   ← nút Zalo: xem ghi chú
│                                                      │
└──────────────────────────────────────────────────────┘
```

Email lấy từ R-01 `email`. **Hiện email đang đăng nhập là bắt buộc** — không có nó, người dùng
không thể tự chẩn đoán và sẽ nghĩ hệ thống mất lớp của họ.

Nút **Đăng xuất** → `POST /api/auth/sign-out` (§4.1).

> ⛔ **Nút "Nhắn cho HNCA qua Zalo" là BLOCKER, chưa lắp được.** Repo không có URL liên hệ Zalo công
> khai nào (`zalobot.hungnghiepcungai.com` là **webhook endpoint của bot**, không phải link chat cho
> người dùng). Cần Panda cung cấp đúng link. Chưa có ⇒ **bỏ nút đó**, giữ nguyên phần chữ — tuyệt đối
> không tự đoán một URL Zalo.

### 6.3. Lỗi

- **`401`** (session hết hạn / bị thu hồi, gồm ca `is_active=false`) → đưa về `/dang-nhap` kèm câu
  "Phiên đăng nhập đã hết hạn, mời bạn đăng nhập lại." **Không** im lặng đá về trang chủ.
- **`404 COHORT_NOT_FOUND`** ở màn Lịch học → "Không tìm thấy lớp học này trong danh sách lớp của bạn."

  > **Là 404, KHÔNG phải 403 — và đó là thiết kế cố ý, đừng "sửa".**
  > `cohorts.service.ts:895-916` trả cùng một mã cho **cả** "lớp không tồn tại" **lẫn** "lớp của
  > người khác", vì predicate P-STUDENT nằm trong chính query nên hai ca đó cho cùng kết quả rỗng.
  > Phân biệt chúng trong thông báo lỗi là **tự tay dựng oracle** cho phép dò xem lớp nào có thật
  > (`SPEC-web §8b.2` nguyên tắc 2). UI **không** được suy ra hay ám chỉ lớp đó có tồn tại hay không.
  >
  > **Hệ quả cần biết:** 404 này cũng bắn ra khi lớp **có thật, đúng của mình, nhưng chưa có buổi
  > nào** (điều kiện là *trang đầu rỗng*). Ở v1 chấp nhận hiển thị chung một màn 404 — muốn tách
  > riêng thông điệp "lớp chưa xếp lịch" thì phải đổi hợp đồng R-03 ⇒ **báo blocker**, không tự chế
  > ở client bằng cách đoán.
  >
  > 404 khi **đang lật trang** (đã có `cursor`) thì **không** xảy ra — service chỉ ném lỗi khi
  > `cursor === null`. Gặp 404 giữa lúc lật trang là dấu hiệu lỗi thật, hiện màn lỗi hệ thống.
- **`5xx` / mất mạng** → nêu rõ là lỗi hệ thống, kèm nút **Thử lại**:

```
   Không tải được dữ liệu.
   Lỗi từ hệ thống, không phải do bạn.
   [ Thử lại ]
```

- **Cấm** nuốt lỗi bằng `catch {}` rồi trả mảng rỗng. Mọi lỗi phải đi tới được giao diện §6.3.
- Mã lỗi `correlation_id` trong error envelope (`SPEC-web §8b.1`) hiện ở dạng chữ nhỏ để người
  dùng đọc cho support.

---

## 7. Nghiệm thu

Đánh dấu xong **chỉ khi** đo được, không nhận "chạy thử thấy ổn".

### 7.1. Chức năng

| # | Ca | Bằng chứng cần có |
|---|---|---|
| W-01 | Chưa đăng nhập vào `/lop-cua-toi` → bị đưa về `/dang-nhap` | |
| W-02 | Đăng nhập Google bằng email **có** enrollment → thấy đúng số lớp | Đối chiếu với DB |
| W-03 | Đăng nhập Google bằng email **không** có enrollment → thấy màn §6.2, **có hiện email** | |
| W-04 | Lịch học hiện **đủ** số buổi, gồm buổi chưa release | Đối chiếu `COUNT(*)` trong DB |
| W-05 | Buổi `is_released=false` → có thẻ, có ngày giờ, **không** có nút vào phòng học | |
| W-06 | Buổi `is_released=true` → nút vào phòng học mở đúng `meeting_url` | |
| W-07 | Vào `/lop-cua-toi/{id_lớp_người_khác}/lich-hoc` → **404 `COHORT_NOT_FOUND`**, không lộ thông tin lớp | Thông điệp phải **giống hệt** ca lớp không tồn tại (W-07b) |
| W-07b | Vào `/lop-cua-toi/{id_không_tồn_tại}/lich-hoc` → **404**, thông điệp **giống hệt** W-07 | So hai màn hình phải không phân biệt được |
| W-07c | Lớp của mình nhưng **chưa có buổi nào** → 404 (hệ quả đã biết, §6.3) | |
| W-08 | Giờ hiển thị đúng theo `cohort.timezone`, **không** theo giờ máy | Đổi timezone máy sang UTC, giờ hiển thị **không đổi** |

### 7.2. Chống hỏng âm thầm — phần dễ bị bỏ qua nhất

| # | Ca | Cách đo |
|---|---|---|
| W-09 | API 500 → hiện màn **lỗi**, KHÔNG phải màn "chưa có lớp nào" | Chặn request bằng devtools, so hai giao diện phải khác nhau |
| W-10 | API timeout → có nút Thử lại, không treo mãi ở khung tải | |
| W-11 | `next_cursor != null` → tải nốt, không mất buổi | Hạ `limit` xuống 2 để ép ra nhiều trang, đếm lại đủ |
| W-12 | Session bị thu hồi giữa chừng (`is_active=false`) → 401 → về `/dang-nhap` kèm lời giải thích | Tắt `is_active` trong DB rồi thao tác tiếp |
| W-13 | `session.status` mang giá trị lạ → hiện nguyên văn, không nuốt thành "Sắp diễn ra" | Sửa một row trong DB bản sao |

> W-09 và W-13 là hai ca **không** có test tự động nào bắt được nếu chỉ kiểm đường thành công.

### 7.3. Routing một-origin (§3) — đo sau khi lắp

| # | Ca | Cách đo |
|---|---|---|
| W-14 | `/v1/me` vẫn tới api, **không bị strip prefix** | `curl` trả envelope của api, không phải 404 của Next |
| W-15 | `/api/auth/ok` vẫn trả `{"ok":true}` | |
| W-16 | `/health/ready` vẫn trả `{"status":"ok","db":true}` | **Phải đo riêng** — sai ở đây làm monitor Kuma xanh giả |
| W-17 | `/` và mọi path khác tới Next | |
| W-18 | Cookie session vẫn mang tiền tố `__Host-` sau khi đổi routing | Đọc cookie trong devtools |

---

## 8. Những gì file này CỐ Ý chưa chốt

Cần một trong các thứ dưới đây ⇒ **dừng, báo blocker**, không tự quyết:

1. ✅ **Hệ thiết kế / thư viện UI — ĐÃ CHỐT (Panda 07/09).** Next.js + Tailwind + shadcn/ui +
   lucide-react (+ Motion, React Hook Form, Zod). Toàn bộ hợp đồng kỹ thuật — cây thư mục, cây
   component, ánh xạ token sang biến shadcn, luật tách JIT engine khỏi component — nằm ở
   **`.ai/DESIGN-SYSTEM.md`**. File này (spec màn hình) **không** nhắc lại; sửa ở đó, không sửa ở đây.
2. ✅ **`.ai/DESIGN-TOKENS.md` — ĐÃ DỰNG (07/09 tối).** Cái chặn ở v1 đã mở. Mọi màu · font ·
   spacing · radius · motion tra ở đó, **không quyết ở file này**.
   **Nhưng đọc kỹ hai điều kiện Panda nêu 07/09:**
   - **Logo CHƯA CHỐT.** UI không được phụ thuộc hình logo cuối (kích thước, tỷ lệ, số màu). Chỗ
     đặt logo phải co giãn. Placeholder: khối `--brand-navy` + chấm `--accent-cyan`.
   - **Bảng màu là TẠM.** Giá trị hex sẽ đổi. Đó là lý do bất biến **BB-1 (cấm hex hardcode)** là
     luật nghiêm nhất khi code UI — nó biến lần đổi màu sắp tới thành sửa đúng một khối `:root`.
     Wireframe trong file này vẫn cố ý vẽ đen trắng.
   - Riêng `--accent-cyan` có **luật cứng** (`DESIGN-TOKENS.md §2.2`): chỉ dùng trên nền tối; trên
     nền sáng đo được 2.16:1, **cấm làm chữ**.
3. **Magic Link.** Xem §4.1.
4. **Sửa `sdt` trên web.** `PATCH /v1/me` đã có (`SPEC-web §8d`, thêm 07/09) và đang **không có
   consumer nào** — đây là lát cắt kế tiếp hiển nhiên nhất, nhưng nằm ngoài v1.
5. **Đa ngôn ngữ.** v1 chỉ tiếng Việt, không dựng sẵn khung i18n.
6. **Giao diện di động chi tiết.** Wireframe trên vẽ theo màn rộng. Bố cục phải co được, nhưng
   thiết kế riêng cho mobile chưa chốt.

---

## 9. Chừa chỗ cho Bé Thông — ba việc PHẢI làm, bốn việc CẤM làm

Panda chốt 07/09: **Bé Thông vào V2, và v2 này phải chừa sẵn chỗ để cắm vào cho nhanh.**

Vế thứ hai dễ trượt thành "dựng sẵn khung cho Bé Thông" — mà dựng khung cho thứ chưa có yêu cầu là
cách **đắt nhất** để chừa chỗ: khung đoán sai thì V2 vẫn phải đập, mà v2 này đã phải nuôi nó.

**Bối cảnh phải biết trước khi thiết kế chỗ cắm** (đo 07/09): Bé Thông **đã tồn tại** ở
`apps/bot/src/` — `agent.ts` + `llm.ts` + 4 tool (`get_lich_hoc` · `ghi_nhan_nop_bai` ·
`escalate_mentor` · `tra_cuu_kien_thuc` → RAG). Việc còn lại của bản web **không phải xây trợ lý**,
mà là nối phiên web vào agent đó và **đổi actor** từ service-auth Ingress Class C sang session
người dùng. Nên chỗ cắm cần chừa là **chỗ cho DỮ LIỆU và UI**, không phải chỗ cho một bộ não thứ hai.

### 9.1. BA việc phải làm — cả ba vốn là cách viết đúng, chi phí ~0

| # | Việc | Vì sao vừa cần cho v2 này, vừa là chỗ cắm cho V2 |
|---|---|---|
| **1** | **`LearnerContext` là MỘT HÀM THUẦN**, tách khỏi component: `(enrollment, sessions, assignments, now) → { hero, quickActions }` | Hero và Bé Thông dùng cùng luật chọn việc; engine test được không cần render. |
| **2** | **Quick actions là DỮ LIỆU**, không phải JSX: union `{ kind: "link", label, href } | { kind: "ask", label, prompt }` | Link chỉ đi tới route có thật; câu hỏi gửi nguyên prompt cho Bé Thông. |
| **3** | **Một ô có chủ trong layout Home**, đúng vị trí v2 §20/§21 dành cho Bé Thông | Bản này để **nút "Hỏi trên Zalo"** vào đó (§4.2.3). Vừa hữu ích thật hôm nay — Zalo là kênh đang chạy và ở đó có người thật — vừa giữ chỗ, vừa **đo được** người ta có bấm không trước khi đổ công vào chat |

> **Trạng thái thật sau khi dựng (2026-09-07): việc 1 ✅ · việc 2 ✅ · việc 3 ❌ CHƯA DỰNG.**
>
> Ô ở việc 3 cần **link Zalo thật**, nợ treo từ checkpoint 07/09. Chưa có link ⇒ đã **bỏ hẳn ô đó**
> khỏi bản dựng đầu theo đúng luật trên (nút bấm không đi đâu tệ hơn không có nút), và ghi vào
> `KNOWN_ISSUES.md`. Có link thì lắp vào, không phải sửa bố cục.
>
> Ghi rõ ở đây vì bản nháp `DESIGN-SYSTEM.md` từng viết "chỗ cắm đã có sẵn" — đúng với việc 1-2,
> **sai với việc 3**. Review độc lập bắt.

### 9.2. BỐN việc CẤM — kể cả khi nhân danh "chừa chỗ"

| ❌ | Vì sao cấm |
|---|---|
| Intent router / action schema / confirm flow | Chưa có action nào để route. Cái đang có ở `apps/bot/tools/` đã đủ và **không nên nhân bản** sang web |
| Bảng `chat_messages`, cột mới, migration | Chạm schema là **🔴** và hoàn toàn chưa cần |
| Chọn nhà cung cấp LLM, dựng client, đặt biến môi trường key | `apps/bot/src/llm.ts` đã có sẵn tầng này. Dựng bản thứ hai là tạo ra hai chỗ phải sửa |
| Component `<BeThongChat/>` rỗng, hoặc cờ `BE_THONG_ENABLED` | **Code chết không chạy lần nào là code không ai biết nó có chạy được không.** Cờ tắt sẵn còn tệ hơn: nó qua được typecheck và lint, nên tạo cảm giác đã có thứ chưa có |

### 9.3. Nghiệm thu riêng cho §9

| # | Kiểm | Cách đo |
|---|---|---|
| W-19 | Luật chọn trạng thái ở §4.2.1 gọi được **không cần render** | ✅ `lib/jit-engine.spec.ts` gọi thẳng `resolveJitState`, không mount component |
| W-20 | Đổi `now` là trạng thái đổi theo, **không phải đổi mã** | ✅ 7 ca `W-20a..g` chỉ khác tham số `now`, gồm hai ca biên 59/61 phút |
| W-21 | `is_released = false` ⇒ **không có đường vào phòng học** | ⚠️ **MỘT PHẦN.** Test hiện có (`W-21a/b/c`) canh ở tầng ENGINE: `canJoin=false` khi chưa mở, và cả khi đã mở mà `meeting_url=null`. **CHƯA có render-test** khẳng định DOM không sinh thẻ `<a>` — repo chưa chọn runner cho component test (`DESIGN-SYSTEM.md §8` mục 6). Bản nháp ghi mục này là ✅ kèm mô tả "không có thẻ `<a>` nào" — **overclaim**, review độc lập bắt |
| W-22 | Không có hex ngoài `app/globals.css` (BB-1) | ✅ `bash apps/web/scripts/verify-design.sh` check **V-1**. Bản nháp ghi lệnh grep trỏ vào `apps/web/src` — **thư mục đó không tồn tại**, nên lệnh luôn "sạch"; đúng loại check không bao giờ đỏ. Xem `DESIGN-SYSTEM.md §7` |
