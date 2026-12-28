# SPEC — UI màn hình staff trên `apps/web`, **lát A: mở buổi bằng tay**

> Ngày: 2026-09-09. Trạng thái: **chờ Panda duyệt** (đã chốt 5 quyết định ở §2, chưa duyệt bản spec).
> Tiền nhiệm: `.ai/CHECKPOINT-2026-09-09-ban-giao-man-staff.md` §3 — chặn cứng "chưa có spec màn staff".

## 0. File này mở cái chặn nào, và không mở cái nào

`SPEC-web-ui.md §1.2` liệt kê **"Màn hình cho trainer / mentor / admin"** là NGOÀI phạm vi v2, lý do
ghi là *"Toàn bộ read-model staff chưa có"*. Lý do đó **nay đã hết đúng một phần**: R-16, R-39 và
lệnh mở buổi đã chạy trên `main` (`staff.controller.ts`, `cohort-sessions.controller.ts:84`).

Nhưng **hết lý do hoãn ≠ đã có spec**. `SPEC-web-staff.md §6` nói thẳng: *"Màn hình staff trên
`apps/web` — spec này chỉ đặc tả **API**. UI là lát cắt sau, theo `SPEC-web-ui`."* File này là lát
cắt sau đó, và **chỉ lát A**.

| Spec | Vai trò | Quan hệ với file này |
|---|---|---|
| `SPEC-web.md §8b` | Hợp đồng backend: danh mục R-xx, command matrix, cột cấm | **Nguồn sự thật**. File này KHÔNG định nghĩa endpoint nào |
| `SPEC-web-staff.md` | Đặc tả API staff (R-16…R-22, R-39, lệnh mở buổi) | Đã hiện thực hoá 4/6 mục |
| `SPEC-web-ui.md` | Spec màn hình **học viên** (v2) | File này **kế thừa** §2 (quyết định kỹ thuật), §6 (trạng thái không-vui), `DESIGN-TOKENS.md` — không chép lại, không sửa |

**Cần thêm bất kỳ endpoint nào ngoài bảng §3 ⇒ dừng, báo blocker.** Không tự thêm route, không tự
chọn shape response — cùng luật với `SPEC-web-ui.md`.

---

## 1. Phạm vi

### 1.0. Màn Bài cần chấm

`/giang-vien/bai-can-cham` tải R-16 rồi R-18 mặc định `status=submitted` cho từng lớp được gán,
gộp theo `submitted_at` tăng dần và dẫn mỗi dòng tới `/giang-vien/bai-nop/[submissionId]`. Mỗi dòng
hiện học viên, bài, lớp, thời điểm nộp và badge **Nộp muộn** khi `is_late`. Một lớp lỗi không che
bài của lớp khác; màn nêu rõ lớp không tải được. Khi không còn bài, màn hiện **"Không có bài nào cần chấm."**

`/giang-vien/bai-nop/[submissionId]` hiển thị đề, nội dung bài nộp bằng văn bản giữ xuống dòng,
file ký sẵn và lịch sử attempt. Chỉ URL ngoài `https:` thành liên kết mới với `rel="noopener noreferrer"`.
Form chỉ hiện khi R-19 trả `can_review`; gửi body `.strict()` `{ status, feedbackText, score? }`, chặn
điểm ngoài `0..max_score` hoặc quá hai chữ số thập phân và nhận xét rỗng/quá 5000 ký tự. Lỗi 409 nói
**"Bài này vừa được chấm."** rồi tải lại; lỗi lưu khác giữ nội dung đang nhập và nói **"Chưa lưu được, thử lại."**

### 1.1. Trong phạm vi — lát A, và chỉ lát A

**Một câu định nghĩa lát A:** biến lệnh `curl` mở buổi lúc 20:00 đêm khai giảng thành **một cái nút
trên web**, và cho giảng viên chỗ tự xem lịch buổi lớp mình dạy.

```
Đăng nhập Google
      │
      ├─ có role trainer/mentor ──▶ /giang-vien (Home) ──▶ /giang-vien/lop ──▶ /giang-vien/[cohortId]   (chỉ đọc)
      │
      └─ có role AA/SA ──────────▶ /quan-tri  ──▶ /quan-tri/[cohortId]      (có nút [Mở buổi])
```

Bốn route, **hai hình dạng màn hình**: danh sách lớp, và lịch buổi của một lớp. Khác nhau đúng một
thứ: nhánh `/quan-tri` có nút mở buổi.

**Lát A là frontend thuần.** Không đổi một dòng nào trong `apps/api`, không đổi migration, không
đổi **hành vi** của hợp đồng đã freeze. Đây là tính chất bắt buộc của lát A, không phải sự trùng
hợp — xem §2 Q3.

Hai đính chính về phạm vi, để câu "frontend thuần" không bị đọc quá rộng:

1. **Có sửa file frontend đang chạy prod** — `app/page.tsx` (một nhánh `catch`, §4.1b), `AppHeader`
   (thêm prop tuỳ chọn) và ba màn học viên (mỗi màn một dòng truyền prop), cộng `lib/api.ts` +
   `lib/schemas.ts`. "Frontend thuần" nghĩa là **không đụng backend**, không có nghĩa là chỉ thêm
   file mới. Nghiệm thu S-16 canh đúng chuyện này: màn học viên **không được đổi hành vi**.
2. **Có sửa một dòng tài liệu trong `SPEC-web.md`** — bảng §8b.4 dòng 1559 ghi thiếu `limit`/`cursor`
   của R-16 so với code đã ship (§3.1). Đây là **sửa tài liệu cho khớp hành vi đang chạy**, KHÔNG
   phải đổi hợp đồng. Ghi ra vì luật là đổi spec thì phải sửa hết mọi bản sao, không sửa lén.

> **Về `ROADMAP.md`:** nguồn duy nhất là `.ai/ROADMAP.md`; cập nhật của lát A ghi vào đó (mục `## apps/web + mở buổi học`).

### 1.2. NGOÀI phạm vi — liệt kê tường minh để không ai tự nới

| Không làm ở lát A | Vì sao |
|---|---|
| Roster học viên (R-17) | Chưa code. → **lát B** |
| Summary lớp (R-22) | Chưa code. → **lát B** |
| Wizard khai sinh khoá/lớp (7 lệnh) | → **lát C** (Panda chốt §2 Q1) |
| Màn ghi danh học viên | → **lát C** (Panda chốt §2 Q4). Hiện ghi danh tay qua Zalo |
| Gán giảng viên (`POST /v1/cohorts/:id/trainers`) | Endpoint đã có, nhưng màn gán làm ở **lát C** — và nó là thứ đánh thức nợ N-3 (§8) |
| Chấm bài, điểm danh, mẫu phản hồi (R-18…R-21) | Chưa có bảng (`SPEC-web-staff.md §6`) |
| Đổi lịch buổi (`reschedule`) | Endpoint có sẵn nhưng **tăng `calendar_sequence`** ⇒ bắn lịch cho người đang học; cần spec riêng |
| **Huỷ mở buổi** ("đóng lại buổi đã mở") | **Không có endpoint nào làm việc này.** Xem §5.4 — đây là lý do nút mở buổi phải có bước xác nhận |
| Search / export / realtime | `SPEC-web §8b.7` **CẤM** tự thiết kế |
| Thông báo/nhắc học viên vào học, gửi link qua Zalo/Telegram | Panda nêu 2026-09-09 là hướng tương lai. **Không thuộc lát nào ở đây** — là việc của worker + notification, cần spec riêng. Ghi vào `ROADMAP.md` |

### 1.3. Ba thứ `SPEC-web §8b.7` CẤM — đã đối chiếu

| Thứ bị cấm | Lát A có chạm không |
|---|---|
| Search / full-text | **Không.** Prod hiện 1 lớp; danh sách staff phân trang keyset, không có ô tìm kiếm |
| Export CSV/Excel | **Không.** |
| Realtime (SSE/WebSocket) | **Không.** Sau khi mở buổi thì **tải lại danh sách** (§5.3), không mở kết nối dài |

Không màn hình nào chạm ⇒ không có blocker từ §8b.7.

---

## 2. Quyết định — Panda chốt 2026-09-09

Năm câu, hỏi trước khi viết một dòng code nào (đúng luật `No spec → no code`).

**Q1 — Cắt lát thế nào? → LÁT A TRƯỚC.**
Màn mở buổi trước, vì nó chỉ dùng endpoint đã có, không phụ thuộc R-17/R-22 chưa code, và là thứ
duy nhất gỡ được rủi ro thật đêm 14/09. Lát B (roster + summary) và lát C (wizard + ghi danh) làm sau.

**Q2 — Giảng viên và admin chung màn hay tách? → TÁCH HAI.**
`/giang-vien` và `/quan-tri`. Chung một màn rẻ hơn nhưng phải ẩn/hiện nút theo vai ngay trong màn —
thêm một chỗ để lộ nút sai. Tách hai thì "màn nào có nút" là câu trả lời tĩnh, đọc URL là biết.

**Q3 — Nút "Mở buổi" cho ai bấm? → CHỈ ADMIN (`academic_admin` / `super_admin`).**

Panda nguyên văn: *"admin, kết hợp cron tự động được không em, tại đằng nào sau này cũng phải cron
nhắc các học viên vào học và gửi link học cho học viên... Sau này nếu cần thì nới cho giảng viên,
nhưng anh nghĩ không cần vì đây không phải việc của giảng viên, đây là việc của admin."*

⇒ **Giữ nguyên hợp đồng đã freeze** (`SPEC-web.md` dòng 1077, `@Roles("academic_admin","super_admin")`).
Không đổi auth, không đổi command matrix. Ba hệ quả cần ghi rõ:

1. **Cron vẫn là đường chính.** `session_release` mở buổi trước giờ học `SESSION_RELEASE_LEAD_MINUTES
   = 60` phút (`packages/shared/src/session-timing.ts:17`). Nút bấm tay là **đường dự phòng** cho ba
   ca: `release_policy='manual_open'`, cron hỏng, buổi lọt cửa sổ grace 24h. Đêm 14/09 buổi sẽ tự mở
   lúc 19:00 mà không ai phải bấm.
2. **Giảng viên vào `/giang-vien` vẫn thấy đủ mọi thứ để đi dạy** — kể cả `meeting_url` của buổi
   **chưa mở**. R-39 cố ý KHÔNG áp `INV-RAG-001` (`SPEC-web.md` dòng ~1580: *"Chép `INV-RAG-001`
   sang đây 'cho an toàn' sẽ làm màn staff vô dụng"*). Giảng viên không bị thiếu thông tin, chỉ là
   không bấm nút.
3. **Không nới quyền cho trainer ở lát nào trong file này.** Nới quyền là đổi auth (🔴) và route
   `POST /v1/cohort-sessions/:id/release` địa chỉ theo **session id**, không có `CohortResourceGuard`
   ⇒ nới mà không thêm phép kiểm `session → cohort → trainer_assignments` thì giảng viên lớp A mở
   được buổi lớp B. Panda đã chốt là không cần. Nếu sau này đổi ý ⇒ **spec riêng**, không sửa lén.

**Q4 — Màn ghi danh học viên? → CÓ, nhưng ở lát C** cùng wizard khai sinh.

**Q5 (hệ quả của Q2) — Vào màn staff bằng đường nào? → §4.1.**

---

## 3. Bề mặt mạng — đúng bằng bảng này

| Dùng ở | Endpoint | Actor được phép | Freeze ở |
|---|---|---|---|
| Cả hai màn danh sách **và cả hai màn chi tiết** (§5.2) | `GET /v1/staff/cohorts` (R-16) | M,T,AA,SA | `SPEC-web.md §8b.4` dòng 1559 |
| Cả hai màn lịch buổi | `GET /v1/staff/cohorts/:id/sessions` (R-39) | M,T,AA,SA | `SPEC-web.md §8b.4` dòng 1566 |
| **Chỉ** `/quan-tri/[cohortId]` | `POST /v1/cohort-sessions/:id/release` | **AA,SA** | `SPEC-web.md` dòng 1077 |
| Điều hướng theo vai | `GET /v1/me` (R-01) — field `roles` | mọi role | `SPEC-web.md §8b.4` dòng 1421 |
| Đăng xuất | `POST /api/auth/sign-out` | — | Better Auth mount |

`/v1/me` đã trả `roles: string[]` (`me.controller.ts:123`) và `apps/web/lib/schemas.ts` đã khai
field đó — **không cần endpoint mới** để biết vai người đang đăng nhập.

### 3.1. Shape response — chép từ code đang chạy, không đoán

**R-16** (`StaffCohortResponseDto`, `cohorts.types.ts:142`) — envelope list, có `next_cursor`:
```jsonc
{ "id": "12", "code": "K01", "title": "...", "status": "active",
  "start_date": "...", "end_date": null, "timezone": "Asia/Ho_Chi_Minh",
  "capacity": 30, "enrolled_count": 1,
  "my_role": "admin" | "trainer" | "mentor" }
```
> ⚠️ `id` là **chuỗi** ở R-16 (bigint serialize) nhưng **số** ở R-39. Khai đúng từng cái trong Zod,
> đừng "thống nhất cho đẹp" — khai sai kiểu thì Zod ném ở biên và màn hình thành màn lỗi (§6).

> ⚠️ **R-16 CÓ phân trang keyset, dù bảng §8b.4 dòng 1559 chỉ ghi `status?`.** Đo trên code
> 2026-09-09: `dto/staff-cohorts.query.ts` nhận `status?` **`limit?`, `cursor?`** (`.strict()`), và
> `staff.controller.ts` trả `next_cursor` với `DEFAULT_LIMIT = 20`, `MAX_LIMIT = 100`.
>
> ⇒ Chỗ sai là **bảng §8b.4 đang cũ so với code đã chạy**, không phải spec này tự thêm tham số.
> Đã sửa dòng 1559 của `SPEC-web.md` cho khớp thực tế (đổi tài liệu theo hành vi đã ship, KHÔNG đổi
> hành vi). **Hệ quả bắt buộc cho UI:** phải đi hết cursor. Admin có >20 lớp mà chỉ đọc trang đầu
> thì danh sách **thiếu lớp mà không có gì báo** — đúng loại hỏng âm thầm repo này đi bắt.

**R-39** (`StaffCohortSessionResponseDto`, `cohorts.types.ts:168`):
```jsonc
{ "id": 501, "session_date": "...", "duration_minutes": 120, "end_time": "...",
  "status": "scheduled", "is_released": false,
  "lesson": { "id": 3, "order_index": 3, "title": "..." },
  "assignment_deadline": null,
  "meeting_provider": "zoom", "meeting_url": "https://...", "meeting_passcode": "...",
  "meeting_recording_id": null,
  "location": { "name": "Văn phòng HNCA Q1", "address": "12 Nguyễn Huệ", "map_url": "https://..." } }
```
> ⚠️ **`meeting_provider`, `meeting_url`, `meeting_passcode` đều là `string | null`**
> (`cohorts.types.ts:180-182`); `assignment_deadline` cũng `null` được. Khai `.nullable()` trong Zod,
> và §5.2 phải vẽ ca `meeting_url === null` — **không** render nút "Mở phòng Zoom" trỏ vào `null`.
> Đây đúng lỗi mà `SPEC-web-ui.md` phần điều kiện tiên quyết đã cảnh báo: *"nút [Vào phòng học] trỏ
> vào `null` — hỏng âm thầm, trang không đỏ, health vẫn xanh."*
>
> ⚠️ **`location` MỚI (remediation F-INT-REM2, 2026-09-11)** — `{name, address, map_url} | null`,
> cùng hình `location` của R-03/R-40. `null` khi buổi thuần online. §12.1 dưới đây dùng field này để
> prefill `SessionLocationForm` — trước bản remediation này field không tồn tại, ô nhập luôn rỗng.

> ⚠️ **R-39 KHÔNG trả metadata của lớp** — không có `code`, `title`, `timezone`. Nó chỉ trả buổi.
> Màn chi tiết muốn hiện tên lớp và đổi giờ theo timezone của lớp thì **phải lấy từ R-16** (§5.2).

**Lệnh mở buổi** (`ReleasedCohortSessionResponseDto`, `cohorts.types.ts:195`) — envelope detail:
```jsonc
{ "id": "501", "cohortId": "12", "sessionDate": "...", "assignmentDeadline": null,
  "calendarSequence": 1, "status": "scheduled",
  "releasedAt": "2026-09-14T12:00:00.000Z", "updatedAt": "..." }
```
> ⚠️ Response này dùng **camelCase**, khác mọi read-model (snake_case). Đó là shape đang chạy —
> spec chép theo thực tế, **không** sửa API cho đồng bộ trong lát A (sẽ là đổi hợp đồng).

**Lỗi** — Canonical Error Format (`SPEC-web §8b.1` dòng 1324):
```jsonc
{ "success": false, "error": { "code": "...", "message": "...", "details": null, "correlation_id": "..." } }
```

---

## 4. Điều hướng và phân vai

### 4.1. Vào màn staff bằng đường nào

> ⚠️ **Cập nhật D9 (plan B Task 1, 2026-09-11): `AppHeader` không còn tồn tại.** Toàn bộ nội dung của
> nó (Logo · liên kết staff · tên · Đăng xuất) đã gộp vào `components/shell/AppShell.tsx`, cộng thêm
> chuông thông báo và một nav rail (tab dưới mobile / sidebar `lg`). Mục (c) dưới đây mô tả ĐÚNG
> hành vi liên kết staff — chỉ đổi TÊN component, không đổi luật. Chi tiết khung điều hướng đầy đủ
> (mục theo vai, `aria-current`, icon, `--z-nav`) nằm ở **`SPEC-web-ui.md §4.5`** — không chép lại ở
> đây để tránh hai bản lệch nhau. Bảng "5 chỗ gọi" bên dưới là ảnh chụp lát A (trước D9); số chỗ gọi
> HIỆN TẠI là **7** (thêm `StaffCohortsScreen`, `StaffSessionsScreen` — đếm 2026-09-10 trong
> `PLAN-web-hoc-vien-B-giao-dien.md` Task 1), cùng dời sang `AppShell`.

> ⚠️ **Bản nháp đầu của mục này SAI, ghi lại để không ai dựng lại.** Nó viết *"KHÔNG đụng vào logic
> của `/`; thay vào đó `AppHeader` mọc thêm một liên kết"*. Đo trên code thì **liên kết đó không bao
> giờ hiện cho admin**: `app/page.tsx` gọi `getMe()` **rồi** `getMyEnrollments()`, mà R-02 là
> `@Roles("student")` ⇒ admin không có role `student` ăn **403 ngay ở `/`**, rơi vào `ForbiddenState`
> — không header, không lối nào tới `/quan-tri`. Cùng ca thật đã ghi trong `lib/api.ts`
> (super_admin mở web, `/v1/me` 200 nhưng `/v1/me/enrollments` 403).
>
> Nói cách khác: **thiếu mục này thì lát A giao xong vẫn không ai vào được màn**, trừ khi gõ tay URL.

**Ba đường vào, phải làm đủ cả ba:**

**(a) URL trực tiếp — `/giang-vien` và `/quan-tri` tự đứng được.**
Mỗi màn staff **tự gọi `/v1/me`**, không phụ thuộc màn học viên. Vào thẳng bằng bookmark phải chạy.
Đây là đường tối thiểu bắt buộc; (b) và (c) là để không phải nhớ URL.

**(b) `/` rẽ nhánh cho người không phải học viên.** Sửa `app/page.tsx`: khi `getMe()` **thành công**
mà `getMyEnrollments()` ném **403**, thay vì hiện `ForbiddenState` thì đọc `roles` đã có trong tay:

| `roles` chứa | `/` đi tới |
|---|---|
| `academic_admin` hoặc `super_admin` | `/quan-tri` |
| `trainer` hoặc `mentor` (và không có role admin) | `/giang-vien` |
| không role staff nào | giữ nguyên `ForbiddenState` như hiện tại |

> Đây là **ngoại lệ có chủ đích** với câu "lát A không đụng màn học viên": đúng một nhánh `catch`,
> chỉ chạy ở ca **hôm nay đang là ngõ cụt**. Học viên bình thường không đi qua nhánh này (họ không
> 403). Đổi lại, nó gỡ luôn một lỗi có sẵn — admin đăng nhập vào hệ thống và thấy màn đỏ.

**(c) `AppHeader` mọc thêm liên kết** cho người có **cả** role staff **lẫn** role `student`:

| `roles` chứa | Liên kết trên header | Trỏ tới |
|---|---|---|
| `academic_admin` hoặc `super_admin` | **Quản trị** | `/quan-tri` |
| `trainer` hoặc `mentor` (và không có role admin) | **Lớp tôi dạy** | `/giang-vien` |
| cả hai nhóm | **Quản trị** — một liên kết, admin là tập trên | `/quan-tri` |
| không role nào ở trên | không hiện gì | — |

`AppHeader` hiện chỉ nhận `hoTen: string | null`. Thêm **prop `roles?: string[]` mặc định `[]`** ⇒
không chỗ gọi nào vỡ. Ba màn học viên **đã có sẵn `me` đầy đủ** từ `getMe()` nên truyền thêm
`roles={me.roles}` **không đổi logic**.

⚠️ **Có ĐÚNG 5 chỗ gọi `<AppHeader>` ở 3 file, không phải 3.** Đếm nhầm là bỏ sót — và hai chỗ hay
bị sót nhất lại nằm đúng chỗ staff dễ rơi vào. Phải sửa đủ cả 5:

| File | Dòng | Nhánh |
|---|---|---|
| `app/lop-cua-toi/page.tsx` | 52 | bình thường |
| `app/lop-cua-toi/[cohortId]/page.tsx` | **92** | **nhánh `enrollment === null`** — "Không tìm thấy lớp này" |
| `app/lop-cua-toi/[cohortId]/page.tsx` | 117 | bình thường |
| `app/lop-cua-toi/[cohortId]/lich-hoc/page.tsx` | **48** | **nhánh rỗng / không tìm thấy** |
| `app/lop-cua-toi/[cohortId]/lich-hoc/page.tsx` | 58 | bình thường |

> **Vì sao hai dòng in đậm là chỗ nguy hiểm nhất:** một tài khoản staff **có** role `student` nhưng
> **không** có enrollment ở lớp đang mở sẽ rơi thẳng vào đúng hai nhánh đó. Sót prop ở đấy nghĩa là
> liên kết staff biến mất **đúng lúc người ta cần nó nhất** — họ đang ở màn cụt và không có đường ra.
> Nghiệm thu S-26 canh riêng ca này.

> ⚠️ `impact({target:"AppHeader"})` báo **HIGH** (5 chỗ gọi, 3 màn đang chạy prod). Prop tuỳ chọn có
> giá trị mặc định nên không chỗ nào vỡ lúc biên dịch — **nhưng đúng vì thế mà sót một chỗ sẽ không
> ai báo**: không lỗi TypeScript, không test đỏ, chỉ là thiếu một liên kết. Đếm đủ 5 rồi mới báo xong.

> Người vừa có role staff vừa có role `student` vẫn dùng màn học viên như cũ; liên kết staff là
> **thêm**, không thay thế. (Câu "role `student` của user 1 — giữ hay bỏ" vẫn treo ở checkpoint
> sáng 09/09 §3.2; lát A **không** phụ thuộc câu đó — đó chính là lý do phải làm đủ cả (b) và (c),
> vì chưa biết tài khoản admin thật sẽ có hay không có role `student`.)

### 4.2. Ẩn nút theo vai KHÔNG phải là bảo mật — nói một lần cho rõ

Backend đã chặn: `@Roles("mentor","trainer","academic_admin","super_admin")` trên `StaffController`,
`@Roles("academic_admin","super_admin")` trên lệnh release, cộng `CohortResourceGuard` với
`audience: "staff"` để trainer chỉ thấy lớp mình được phân công.

Việc ẩn/hiện ở UI chỉ để **không đưa người dùng tới ngõ cụt**. Hai luật đi kèm:

1. **Gõ thẳng URL `/quan-tri` bằng tài khoản giảng viên phải ra màn 403 tử tế** (§6.2), không phải
   trang trắng, không phải nút bấm rồi mới báo lỗi.
2. **Cấm** dùng `roles` từ client làm điều kiện duy nhất cho bất cứ thứ gì có hệ quả. Nút mở buổi
   ẩn theo role, nhưng nếu ai đó gọi được API thì backend mới là chỗ nói không.

---

## 5. Bốn màn hình

Dùng lại thành phần đang có của `apps/web` (`components/ui/*`, `components/course/SessionItem.tsx`,
`components/ui/states.tsx`) và `DESIGN-TOKENS.md`. **Không dựng hệ thống thiết kế thứ hai cho staff.**

### 5.1. `/giang-vien/lop` và `/quan-tri` — danh sách lớp

Cùng một thành phần, khác nhau tiêu đề và đường dẫn con.

```
┌────────────────────────────────────────────────────────────┐
│  Lớp tôi dạy                     (hoặc: Quản trị — Lớp)    │
├────────────────────────────────────────────────────────────┤
│  ┌──────────────────────────────────────────────────────┐  │
│  │  K01 · Hưng Nghiệp Cùng AI — Khoá 1        [Đang học]│  │
│  │  Bắt đầu 14/09/2026 · 1/30 học viên                  │  │
│  └──────────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────┘
```

- Nguồn: R-16. Admin thấy **mọi** lớp; trainer/mentor chỉ thấy lớp có `trainer_assignments`.
- `/giang-vien` là Home giảng viên; danh sách lớp của giảng viên ở `/giang-vien/lop`. Link vào
  một lớp vẫn là `/giang-vien/<cohortId>` và link quay về từ màn buổi là `/giang-vien/lop`.
- `my_role` **không hiện** ở `/giang-vien/lop` (Panda duyệt mẫu 24/10, `SPEC-giao-dien-phase1.md §6.2`); bố cục thẻ lớp theo §6.2 đó.
- `status` hiện bằng `Badge`, dùng lại bảng ánh xạ ở `lib/status.ts` nếu vocabulary trùng; khác thì
  bổ sung ở đó, **không** viết bảng thứ hai.
- **Phân trang keyset:** R-16 có `next_cursor`. Đi hết cursor như `getCohortSessions` đang làm
  (`lib/api.ts`), kèm **chốt chặn cursor lặp** — không đặt trần số trang (`SPEC-web-ui §4.4`).
- **Thứ tự hiện:** API trả theo id; web sắp lại theo nhóm trạng thái `in_progress` → `upcoming` →
  `enrollment_open` → `draft` → trạng thái lạ → `completed`, giữ thứ tự id trong nhóm. Lớp `archived` gom
  dưới tiêu đề "Đã lưu trữ" (`lib/staff-cohort-order.ts`).

### 5.2. `/giang-vien/[cohortId]` — lịch buổi, chỉ đọc

```
┌────────────────────────────────────────────────────────────┐
│  ‹ Lớp tôi dạy                                             │
│  K01 · Hưng Nghiệp Cùng AI — Khoá 1                        │
├────────────────────────────────────────────────────────────┤
│  Buổi 1 · Bài 1: Nhập môn                        ● Đã mở   │
│  14/09/2026 20:00 – 22:00                                  │
│  [ Mở phòng Zoom ↗ ]   Mật khẩu: 123456                    │
├────────────────────────────────────────────────────────────┤
│  Buổi 2 · Bài 2: ...                            ○ Chưa mở  │
│  16/09/2026 20:00 – 22:00                                  │
│  [ Mở phòng Zoom ↗ ]   Mật khẩu: 123456                    │
│  Tự mở lúc 19:00 ngày 16/09                                │
└────────────────────────────────────────────────────────────┘
```

**Nguồn dữ liệu — BA lời gọi, không phải hai:**

| Cần gì | Lấy ở |
|---|---|
| `roles` — cổng vai của nhánh URL (mục 0 dưới) | **R-01** `/v1/me` |
| Danh sách buổi | **R-39** `/v1/staff/cohorts/:id/sessions`, đi hết cursor |
| `code`, `title`, `status`, **`timezone`** của lớp | **R-16** — R-39 **không** trả metadata lớp (§3.1) |

> ⚠️ **Trước khi có mục 0, mục này ghi "HAI lời gọi".** Cổng vai đọc `/v1/me` là lời gọi thứ ba,
> nên câu cũ nói ngược mục 0 ngay trong cùng một mục. Ghi lại vết sửa để không ai khôi phục con số
> cũ: `/quan-tri/[cohortId]` gọi **ba**. `/giang-vien/[cohortId]` cũng gọi `/v1/me` (tên người dùng
> cho `AppHeader`, §4.1a) nhưng **không** có cổng vai — nhánh đó mở cho mọi vai staff mà R-16/R-39
> cho qua.

Màn chi tiết gọi **cả ba** (song song), rồi tìm lớp có `id` khớp trong kết quả R-16. Ràng buộc:

- **Deep-link / F5 phải chạy.** Người mở thẳng `/quan-tri/12` không đi qua màn danh sách, nên
  **không được** trông vào state truyền từ màn trước. Mỗi lần vào là gọi lại cả ba.
- R-16 có phân trang ⇒ **đi hết cursor rồi mới kết luận "không thấy lớp"**. Dừng ở trang đầu rồi
  báo không thấy là báo sai cho admin có >20 lớp.

**Cổng vai (mục 0) quyết định trước; sau đó R-16 × R-39 ⇒ bốn tổ hợp kết quả. Thứ tự ưu tiên phải
TƯỜNG MINH, không để người code đoán:**

| R-16 (có thấy lớp `:id` không) | R-39 | Màn hiện |
|---|---|---|
| thấy | 200, có buổi | Màn bình thường (§5.2 / §5.3) |
| thấy | 200, rỗng | **Rỗng §6.1** — "Lớp này chưa có buổi học nào", vẫn hiện tiêu đề lớp lấy từ R-16 |
| **không thấy** | 403 | **403 §6.2** — nhất quán: không được phân công lớp này |
| **không thấy** | 200, rỗng | **Rỗng §6.1**, tiêu đề lùi về `Lớp #<id>` (§dưới) |

**Luật ưu tiên, theo đúng thứ tự:**

0. **Cổng vai của CHÍNH NHÁNH URL — chạy TRƯỚC bảng trên.** `/quan-tri/*` chỉ mở cho `roles` chứa
   `academic_admin` hoặc `super_admin` (đọc từ `/v1/me`). Không có ⇒ **403 §6.2**, dừng, không cần
   đọc R-16/R-39.

   > ⚠️ **Thiếu bước 0 thì bảng trên cho ra màn SAI, không phải màn thiếu.** Ca cụ thể: giảng viên
   > **đã được gán lớp X** mở `/quan-tri/X`. R-16 trả 200 (họ thấy lớp đó thật) **và** R-39 trả 200
   > (guard cho qua vì họ có phân công) ⇒ theo bảng là "màn bình thường" ⇒ **màn quản trị kèm nút
   > [Mở buổi ngay] hiện ra cho giảng viên**, trái §4.2 và trái S-03.
   >
   > Không phải lỗ bảo mật — backend vẫn trả 403 cho `POST /v1/cohort-sessions/:id/release`
   > (§2 Q3). Nhưng nó là **ngõ cụt tệ hơn cả không có nút**: người ta thấy nút, bấm, rồi ăn lỗi.
   > Hai phép kiểm trả lời hai câu khác nhau — R-16/R-39 nói *"có được xem lớp này không"*, bước 0
   > nói *"có được đứng ở màn quản trị không"*. Đừng dùng cái này thay cái kia.
   >
   > Bước 0 **không mâu thuẫn** với §4.2 ("ẩn theo vai không phải bảo mật"): nó vẫn chỉ là UI, backend
   > vẫn là chỗ nói không. Nó tồn tại để **không dẫn người dùng vào ngõ cụt**, đúng nhiệm vụ §4.2
   > giao cho tầng UI.

1. **Bất kỳ lời gọi nào trả `401`** → về `/dang-nhap` (§6.3). Thắng mọi nhánh khác.
2. **R-39 trả `403`** → màn 403 §6.2, **bất kể** R-16 nói gì. R-39 là cái mang phép kiểm phạm vi
   thật (`CohortResourceGuard`, `audience:"staff"`); R-16 chỉ là nguồn metadata. Lấy R-16 làm căn cứ
   quyền là **tự dựng phép kiểm quyền thứ hai ở client** — đúng thứ §4.2 cấm.
3. **R-16 không thấy lớp nhưng R-39 trả 200** → **KHÔNG** hiện 403, **KHÔNG** chặn màn. Ca này có
   thật với admin: R-39 bypass admin không kiểm lớp tồn tại (§6.1), nên admin mở id lạ sẽ rơi vào
   đây. Hiện màn theo dữ liệu R-39, tiêu đề lùi về `Lớp #<id>`, dòng phụ *"Không đọc được thông tin
   lớp."*. **Cấm** vẽ tiêu đề rỗng rồi vẫn hiện danh sách buổi bên dưới như không có chuyện gì.
4. **R-16 lỗi mạng/5xx còn R-39 thành công** (hoặc ngược lại) → màn lỗi §6.3 có `[Thử lại]`. Không
   hiển thị một nửa màn rồi im lặng về nửa còn lại.
5. **`/v1/me` lỗi mạng/5xx (mọi mã KHÁC 401)** → **màn lỗi §6.3 có `[Thử lại]`**, và **KHÔNG** render
   màn quản trị. Không suy ra 403, không suy ra "có quyền".

   > ⚠️ **Phải ghi tường minh vì `roles` mặc định `[]` (§4.1c) làm nhánh này hỏng âm thầm theo HAI
   > chiều ngược nhau, tuỳ người code viết thế nào.** Coi `[]` là "không có vai" ⇒ cổng vai mục 0
   > cho ra **403** — báo *sai lý do*: người dùng là admin thật, chỉ là mạng hỏng, và họ sẽ đi khiếu
   > nại nhầm chuyện. Đúng thứ mục "Vì sao không cho R-16 quyết định quyền" ở dưới đã cấm. Chiều kia
   > — nuốt lỗi rồi vẫn render màn — còn tệ hơn: hiện nút mở buổi cho người chưa xác minh được vai.
   >
   > ⇒ Chọn **màn lỗi**, không chọn fail-closed-thành-403: nó nói đúng chuyện đang xảy ra và có lối
   > đi tiếp (`[Thử lại]`), trong khi vẫn **không** render nút. `401` vẫn thuộc mục 1 (về
   > `/dang-nhap`) và thắng mục này. Nghiệm thu **S-30**.
   >
   > **Chỉ áp cho nhánh `/quan-tri/*`.** Khối luật ưu tiên này dùng chung cho cả hai nhánh (§5.3
   > "giống 5.2"), nên phải nói rõ: `/giang-vien/*` **không có cổng vai**, `/v1/me` ở đó chỉ cấp tên
   > cho `AppHeader` ⇒ `/v1/me` lỗi thì **vẫn render màn bình thường**, chỉ thiếu tên trên header và
   > thiếu liên kết staff. Không dựng màn lỗi cho một cái tên.

> **Vì sao không cho R-16 quyết định quyền:** nếu client kết luận 403 chỉ vì lớp không có trong R-16,
> thì một lỗi phân trang của chính client (dừng ở trang đầu) sẽ hiện ra thành **"bạn không có
> quyền"** — báo sai lý do, và người dùng đi khiếu nại nhầm chuyện. Quyền do server nói.
- **Giờ hiển thị theo `timezone` của lớp**, không theo timezone máy người xem. Admin ngồi múi giờ
  khác mà đọc "20:00" theo giờ máy mình là mở buổi nhầm giờ. Prod hiện `Asia/Ho_Chi_Minh`, nhưng
  **cấm hardcode** — trường `timezone` có trong R-16 đúng để dùng.

- **Buổi chưa mở vẫn hiện đủ tên bài, link Zoom, mật khẩu.** Đây là điểm khác sống còn so với màn
  học viên (§2 Q3 hệ quả 2). Ai định "cho an toàn" mà giấu đi thì đọc lại `SPEC-web.md` dòng ~1580.
- Dòng **"Tự mở lúc HH:mm ngày DD/MM"** tính ở client = `session_date − 60 phút`, dùng hằng số
  `SESSION_RELEASE_LEAD_MINUTES` từ `@hnca/shared` (`apps/web` đã phụ thuộc package này).
  **CẤM hardcode số 60** — hai app deploy độc lập vẫn lệch được nếu mỗi bên giữ một bản sao.
  Dòng này **chỉ hiện khi `is_released === false`**; buổi đã mở thì nó vô nghĩa.
- **`meeting_url === null` ⇒ KHÔNG render nút "Mở phòng Zoom".** Thay bằng dòng chữ *"Chưa có link
  phòng học"*. Render nút trỏ vào `null` là đúng lỗi `SPEC-web-ui.md` đã cảnh báo — trang không đỏ,
  health vẫn xanh, người bấm mới biết. Tương tự `meeting_passcode === null` thì bỏ dòng mật khẩu,
  không hiện chữ "null".
- ⚠️ Dòng "Tự mở lúc..." là **thông tin, không phải lời hứa**. Nó nói chính sách mặc định, không chứng minh cron
  còn sống — cron đã chết câm 100% số nhịp từ 07/09 đến 08/09 mà ba lớp canh đều xanh. Không viết
  "sẽ tự mở" như một cam kết; viết đúng như bảng giờ.
- **Không có nút [Mở buổi]** ở nhánh này.

### 5.3. `/quan-tri/[cohortId]` — lịch buổi, có nút mở buổi

Giống 5.2, thêm đúng một thứ ở **buổi có `is_released === false`**:

```
├────────────────────────────────────────────────────────────┤
│  Buổi 2 · Bài 2: ...                            ○ Chưa mở  │
│  16/09/2026 20:00 – 22:00                                  │
│  [ Mở phòng Zoom ↗ ]   Mật khẩu: 123456                    │
│  Tự mở lúc 19:00 ngày 16/09        [ Mở buổi ngay ]        │
└────────────────────────────────────────────────────────────┘
```

**Luồng bấm — bắt buộc đủ ba bước:**

1. **Xác nhận.** Bấm `[Mở buổi ngay]` → hộp xác nhận nêu **đích danh buổi nào**:
   > *"Mở Buổi 2 — Bài 2: ... của lớp K01 ngay bây giờ? Học viên sẽ thấy link phòng học ngay khi
   > bạn xác nhận. **Không có cách hoàn tác trên web.**"* → `[Huỷ]` `[Mở buổi]`

   Bước này bắt buộc vì **không tồn tại endpoint đóng lại buổi đã mở** (§1.2). Một cú bấm nhầm là
   cửa một chiều — và trên màn admin, mọi lớp đều nằm cạnh nhau.
2. **Đang gửi.** Nút vào trạng thái chờ, **khoá lại**. Cấm để bấm lần hai — không phải vì backend
   sợ (CAS đã idempotent, `SPEC-web-staff.md §5`), mà vì hai lời gọi song song làm người bấm không
   đọc được kết quả nào là thật.
3. **Xong.** Không tự sửa trạng thái ở client — **tải lại danh sách buổi** (`reload()` của
   `useAsync`) và để server nói buổi đã mở. Client tự lật `is_released = true` là dựng một sự thật
   thứ hai; lệch thì không có gì báo.

### 5.4. Kết quả của lệnh — ba nhánh, KHÁC NHAU

| Kết quả | Nghĩa | Màn hình phải làm gì |
|---|---|---|
| `200` | Chính request này mở buổi | Thông báo thành công + tải lại danh sách |
| `409 SESSION_ALREADY_RELEASED` | Buổi **đã mở rồi** — cron vừa mở, hoặc admin khác vừa bấm | **KHÔNG phải màn lỗi đỏ.** Thông báo trung tính: *"Buổi này đã được mở (có thể do lịch tự động vừa chạy)."* + tải lại danh sách. Kết cục người dùng muốn đã đạt |
| `404 SESSION_NOT_FOUND` | Buổi không tồn tại | Lỗi thật → §6.3 |
| `403` | Tài khoản không có quyền | §6.2 — không có nút **Thử lại** |

> **Vì sao 409 không được vẽ như lỗi:** đây là ca **thường gặp nhất** vào đúng đêm quan trọng —
> admin bấm lúc 19:00:30 trong khi cron vừa mở lúc 19:00:00. Vẽ nó thành màn đỏ sẽ khiến người
> đang căng thẳng tin là buổi chưa mở và đi làm thêm thứ khác. Trạng thái thật của hệ thống lúc đó
> là **đúng ý muốn**.

---

## 6. Trạng thái không-vui

Kế thừa `SPEC-web-ui §6` — bốn trạng thái, **rỗng và lỗi phải là hai giao diện khác nhau**. Dưới
đây chỉ ghi phần **riêng của màn staff**.

### 6.1. Rỗng thật (200, mảng rỗng)

**R-16 rỗng ở `/giang-vien`** — người có role `trainer`/`mentor` nhưng chưa được gán lớp nào:
```
   Bạn chưa được phân công lớp nào
   Khi quản trị viên gán bạn vào một lớp, lớp đó sẽ hiện ở đây.
```
> ⚠️ **Đây là trạng thái mặc định hôm nay, không phải ca hiếm.** `lop_hoc.trainer_assignments` trên
> prod đang có **0 dòng** (`SPEC-web-staff.md §2.1`) và màn gán giảng viên nằm ở lát C. Nghĩa là
> `/giang-vien` sẽ rỗng cho tới khi có người chạy `POST /v1/cohorts/:id/trainers` bằng tay.
> **Phải nghiệm thu màn rỗng này trước** (§7 S-04) — nó là thứ giảng viên thật thấy đầu tiên.

**R-16 rỗng ở `/quan-tri`** — admin thấy rỗng nghĩa là **hệ thống chưa có lớp nào**:
```
   Chưa có lớp nào trong hệ thống
   Lớp được tạo qua API; màn khai sinh lớp trên web chưa làm.
```

**R-39 rỗng** — lớp chưa có buổi nào:
```
   Lớp này chưa có buổi học nào
```
> **Đo trên code 2026-09-09** (`cohorts.service.ts:105-132`): R-39 **trả `200` với mảng rỗng**, KHÔNG
> ném 404. Đây là **khác R-03** — R-03 trả `404 COHORT_NOT_FOUND` khi trang đầu rỗng
> (`SPEC-web-ui §6.3`). Đã đo vì suy từ R-03 sang là đoán, và đoán sai thì vẽ nhầm màn.
>
> ⚠️ **Hệ quả chỉ lộ ra khi đọc `CohortResourceGuard`, phải biết trước khi vẽ:** với **admin**, guard
> trả `true` ngay ở nhánh admin-bypass mà **không** kiểm lớp có tồn tại
> (`cohort-resource.guard.ts:49-52`). Nên admin mở `/quan-tri/999999` (id không có thật) sẽ nhận
> **200 mảng rỗng**, tức **cùng một màn** với "lớp có thật nhưng chưa xếp buổi". Admin không phân
> biệt được hai ca đó.
>
> Với lát A: **chấp nhận**, vì đây là màn của admin — không có rủi ro rò rỉ oracle như phía học viên
> (`SPEC-web §8b.2` nguyên tắc 2 nhắm vào học viên dò lớp người khác). Nhưng **cấm** viết câu chữ
> khẳng định lớp có tồn tại. Câu ở trên đã chọn đúng: nói về *buổi*, không nói về *lớp*.
> Muốn tách hai ca ⇒ đổi hợp đồng R-39 ⇒ **báo blocker**, không tự chế ở client.

### 6.2. 403 — có phiên, sai vai

Ca thật: giảng viên gõ thẳng `/quan-tri`, hoặc admin bị hạ quyền giữa phiên.

```
   Tài khoản này không có quyền mở màn quản trị.
   [ Về trang của tôi ]      [ Đăng xuất ]
```
**Không có nút "Thử lại"** — cùng tài khoản bấm lại vẫn 403. `lib/use-async.ts` đã tách sẵn cờ
`forbidden` đúng vì lý do này (ca thật 2026-09-08: `super_admin` mở web, `/v1/me` 200 nhưng
`/v1/me/enrollments` 403, màn hình cụt không lối ra).

⚠️ **`lib/api.ts` đang hardcode thông điệp 403** là *"Tài khoản này không có quyền xem nội dung học
viên."* — sai với màn staff. Phải sửa: tầng `api.ts` trả `ApiError` **không kèm câu chữ của màn
hình**; câu chữ do màn hình quyết. Đây là sửa 1 chỗ, thuộc phạm vi lát A.

### 6.3. Lỗi hệ thống

Theo đúng `SPEC-web-ui §6.3`: 401 → về `/dang-nhap` kèm câu "Phiên đăng nhập đã hết hạn";
5xx/mất mạng → "Lỗi từ hệ thống, không phải do bạn." + `[Thử lại]`; hiện `correlation_id` cỡ chữ nhỏ.

**Cấm** `catch {}` rồi trả mảng rỗng.

---

## 7. Nghiệm thu — phải PHÂN BIỆT ĐƯỢC

Đánh dấu xong **chỉ khi đo được**. Không nhận "chạy thử thấy ổn", không nhận "test xanh".

| # | Ca | Bằng chứng cần có |
|---|---|---|
| S-01 | Tài khoản `trainer` mở `/giang-vien/[id]` → thấy **đủ** số buổi, gồm buổi chưa mở | Đối chiếu `COUNT(*)` trong DB |
| S-02 | Buổi `is_released=false` trên màn staff → **vẫn** hiện tên bài + `meeting_url` | So với cùng buổi trên màn học viên: học viên **không** thấy |
| S-03 | Tài khoản `trainer` gõ `/quan-tri` → màn 403 §6.2, **không** có nút Thử lại | |
| S-04 | Tài khoản `trainer` **chưa được gán lớp** → màn rỗng §6.1, không phải màn lỗi | Là trạng thái prod hôm nay |
| S-05 | Admin bấm `[Mở buổi ngay]` → buổi mở, danh sách tải lại, `is_released=true` | Đối chiếu `released_at` trong DB **trước và sau** |
| S-06 | Bấm mở một buổi **đã mở** → thông báo trung tính §5.4, **không** màn đỏ | Chụp màn: phải phân biệt được với S-08 |
| S-07 | Hộp xác nhận nêu **đúng tên buổi và tên lớp** đang bấm | Mở 2 lớp cạnh nhau, kiểm không lẫn |
| S-08 | 5xx khi bấm → màn lỗi §6.3 có `[Thử lại]`, **khác hẳn** S-06 | |
| S-09 | Đang gửi → nút khoá, bấm lần hai không gửi request thứ hai | Đếm request ở Network tab |
| S-10 | Lớp nhiều hơn `limit` buổi → hiện **đủ**, không mất buổi ở trang sau | Tạo lớp test > 20 buổi |
| S-11 | Server trả `next_cursor` lặp lại → dừng và báo lỗi, **không** lặp vô hạn | Mock cursor A→B→A |
| S-12 | Dòng "Tự mở lúc..." khớp `session_date − SESSION_RELEASE_LEAD_MINUTES` | Đổi hằng số trong `@hnca/shared` ⇒ dòng chữ phải đổi theo |
| S-13 | Admin mở `/quan-tri/999999` (id không có thật) → màn rỗng §6.1, **không** màn lỗi, không câu nào khẳng định lớp tồn tại | Đo được vì R-39 trả 200 rỗng cho admin (§6.1) |
| S-14 | Admin **không có** role `student` đăng nhập → `/` đưa thẳng tới `/quan-tri`, **không** dừng ở màn 403 | Đây là ngõ cụt hôm nay (§4.1). Đo bằng đúng tài khoản không có enrollment |
| S-15 | `trainer` không có role `student` đăng nhập → `/` đưa tới `/giang-vien` | |
| S-16 | Tài khoản chỉ có role `student` → `/` **giữ nguyên** hành vi cũ, không đổi một bước nào | Chống hồi quy màn học viên đang chạy prod |
| S-17a | `academic_admin` **+** `student` → luồng học viên như cũ, header hiện **"Quản trị"** → `/quan-tri` | |
| S-17b | `trainer` (hoặc `mentor`) **+** `student` → luồng học viên như cũ, header hiện **"Lớp tôi dạy"** → `/giang-vien` | |
| S-17c | `trainer` **+** `academic_admin` (+ `student`) → header hiện **đúng một** liên kết, là **"Quản trị"** | Đo precedence: admin thắng, không hiện hai liên kết |
| S-17d | `super_admin` **+** `trainer` **+ `student`** → như S-17c, và **không phụ thuộc thứ tự phần tử** trong mảng `roles` | Đo bằng **component test** cho `AppHeader`, truyền thẳng prop `roles` với **cả hai** thứ tự (`["super_admin","trainer"]` và `["trainer","super_admin"]`) ⇒ cùng một kết quả. Vai `student` **không** cần trong prop: `AppHeader` chỉ đọc `roles` để chọn liên kết staff, nên component test bỏ qua được. `student` chỉ cần khi đo ca này **đầu-cuối** qua màn học viên thật (đó là S-17a/S-17b) — ghi ra vì bản trước đòi `student` ngay ở ô này, vênh với chính phép đo được chỉ định |
| S-18 | Mở thẳng `/quan-tri/[id]` bằng URL (không qua màn danh sách), rồi F5 → tiêu đề lớp + giờ vẫn đúng | Deep-link không được dựa vào state màn trước |
| S-19 | Giờ buổi hiển thị theo `timezone` **của lớp**, không theo giờ máy | Đổi timezone máy ⇒ giờ hiện **không** đổi |
| S-20 | Buổi có `meeting_url = null` → **không** có nút "Mở phòng Zoom", có dòng "Chưa có link phòng học" | Đặt `NULL` trong DB test |
| S-21 | Admin có **>20 lớp** → danh sách hiện **đủ**, không mất lớp ở trang sau | `DEFAULT_LIMIT=20`; tạo 25 lớp test |
| S-22 | Bấm mở buổi mà nhận **403** → màn §6.2, **không** nút Thử lại | Hạ quyền tài khoản giữa phiên |
| S-23 | Bấm mở buổi mà nhận **404 SESSION_NOT_FOUND** → màn lỗi §6.3, **khác hẳn** S-06 (409) | Chụp cả ba màn 409/404/5xx, phải phân biệt được |
| S-24 | `trainer` không được gán lớp X gõ thẳng `/giang-vien/X` → 403 §6.2, không lộ tên lớp | `CohortResourceGuard` chặn ở backend |
| S-25 | **Deep-link tới lớp nằm ở TRANG THỨ HAI của R-16** (admin >20 lớp, mở thẳng `/quan-tri/<id lớp thứ 25>`) → tiêu đề + timezone **vẫn đúng** | Ca duy nhất chứng minh màn chi tiết thật sự đi hết cursor. S-18 (deep-link) và S-21 (>20 lớp) **tách riêng thì cả hai đều xanh** dù code dừng ở trang đầu — phải **gộp** mới bắt được |
| S-26 | Tài khoản staff **có** role `student` mở lớp mình **không** có enrollment → rơi vào nhánh rỗng/"không tìm thấy lớp", **liên kết staff trên header vẫn còn** | Canh đúng 2 chỗ `AppHeader` hay bị sót (§4.1c dòng 92 và 48) |
| S-27 | R-39 trả **403** trong khi R-16 **có** thấy lớp → hiện màn 403, không hiện màn bình thường | Luật ưu tiên §5.2 mục 2 |
| S-29 | **`trainer` ĐÃ ĐƯỢC GÁN lớp X** mở `/quan-tri/X` → **403 §6.2**, **không** thấy nút [Mở buổi ngay] | Ca hiểm nhất: R-16 **và** R-39 đều trả 200, chỉ cổng vai §5.2 mục 0 chặn được. S-03 (trainer mở `/quan-tri` gốc) **vẫn xanh** dù thiếu cổng này — phải đo riêng ca deep-link vào lớp mình có quyền xem |
| S-28 | R-16 **không** thấy lớp nhưng R-39 trả 200 (ca admin, id lạ) → hiện màn theo R-39, tiêu đề lùi `Lớp #<id>`, **không** hiện 403 | Luật ưu tiên §5.2 mục 3 |
| S-30 | `/v1/me` trả **5xx** (hoặc mất mạng) khi mở `/quan-tri/[id]` → **màn lỗi §6.3 có `[Thử lại]`**, **không** phải màn 403, và **không** render nút [Mở buổi ngay] | Luật ưu tiên §5.2 mục 5. Phải chụp cả hai: màn này và màn S-03 (403 thật) — **phân biệt được** thì mới tính. Mock `/v1/me` trả 500 trong khi R-16/R-39 vẫn 200 |

### 7.1. Mutation bắt buộc — test xanh không chứng minh gì

Mỗi mục phải có **mutation THẬT** (đổi hành vi, không phải viết lại tương đương) làm nó đỏ, và phải
ghi **test NÀO** đỏ. Kèm **đối chứng**: không mutate ⇒ tất cả xanh.

| Bất biến | Mutation phải làm đỏ |
|---|---|
| Nút mở buổi **không** render ở nhánh `/giang-vien` | render nút ở cả hai nhánh |
| Nút chỉ render khi `is_released === false` | bỏ điều kiện |
| Sau khi mở thì **tải lại từ server** | thay bằng sửa state cục bộ `is_released = true` |
| 409 đi nhánh trung tính, **không** nhánh lỗi đỏ | gộp 409 vào nhánh `server` |
| Nút bị khoá trong lúc gửi | bỏ cờ khoá |
| Đi hết cursor, không dừng ở trang đầu | `return` sau trang đầu |
| Dòng "Tự mở lúc" đọc hằng số từ `@hnca/shared` | hardcode `60` |
| `/` rẽ admin sang `/quan-tri` thay vì màn 403 | bỏ nhánh rẽ, để rơi vào `ForbiddenState` |
| Giờ render theo `timezone` của lớp | thay bằng timezone máy |
| `meeting_url === null` không render nút | bỏ điều kiện null |
| 404 lệnh release đi nhánh lỗi, tách khỏi 409 | gộp 404 vào nhánh 409 |
| Truyền `roles` đủ **5** chỗ gọi `AppHeader` | bỏ prop ở **từng chỗ một**, đủ cả 5 — mỗi chỗ phải làm đỏ ĐÚNG MỘT test khác nhau. Đo 2026-09-10: Home rỗng ⇒ S-26a · Home bình thường ⇒ test nhánh bình thường màn Home · Lịch học rỗng ⇒ S-26b · Lịch học bình thường ⇒ test nhánh bình thường màn Lịch học · màn danh sách ⇒ test màn danh sách |
| Màn chi tiết đi hết cursor R-16 | `return` sau trang đầu — **S-25 phải đỏ, S-18 và S-21 vẫn xanh** |
| R-39 403 thắng R-16 khi quyết định màn | cho R-16 quyết định trước |
| Cổng vai §5.2 mục 0 chạy **trước** bảng R-16/R-39 | bỏ cổng vai ở CẢ HAI màn — **S-03 và S-29 cùng đỏ**. Bỏ riêng màn danh sách ⇒ **chỉ S-03 đỏ**; bỏ riêng màn chi tiết ⇒ **chỉ S-29 đỏ** — đó mới là bằng chứng hai test canh hai màn khác nhau |
| Precedence admin > trainer ở header | đọc phần tử đầu mảng `roles` thay vì kiểm tập hợp — S-17d phải đỏ |
| `/v1/me` lỗi (khác 401) ⇒ màn lỗi, KHÔNG phải 403 | coi lỗi `/v1/me` như `roles = []` rồi cho rơi vào cổng vai mục 0 — **S-30 phải đỏ, S-03 và S-29 vẫn xanh** |
| `/v1/me` lỗi ⇒ **không** render màn quản trị | nuốt lỗi `/v1/me`, dùng `roles = []` nhưng vẫn render màn theo R-16/R-39 — S-30 phải đỏ |
| 5xx lệnh release đi nhánh **có `[Thử lại]`**, tách khỏi 404 | gộp 5xx vào nhánh 404 (bỏ `[Thử lại]`) — S-08 phải đỏ |
| `[Thử lại]` **gửi lại thật**, không chỉ xoá dòng chữ đỏ | đổi `onClick` thành `setKetQua(null)` — S-08 phải đỏ (vế đếm request) |
| Nhãn lớp trong hộp xác nhận do **màn hình** truyền xuống, một nguồn | dựng lại nhãn trong nút bằng `Lớp #${session.id}` — **S-07 và S-07 vế lùi cùng đỏ** |
| **401 ở lệnh ghi** cũng thắng mọi nhánh: về `/dang-nhap`, không rơi vào nhánh 5xx | bỏ nhánh `unauthorized` trong `catch` của lệnh release — **ca 401 và test `[Thử lại]` CHỈ ở nhánh 5xx cùng đỏ** |

⚠️ Cảnh báo từ chính phiên trước (`CHECKPOINT-2026-09-09` §4.2): **mutation test chứng minh test
khớp với ý định, không chứng minh ý định đúng.** Nó không thay được review độc lập.

---

## 8. Nợ đã biết chạm tới lát này

| Nợ | Lát A có đánh thức không |
|---|---|
| **N-3** — `toPublicTrainerAssignmentRole` **ném lỗi** với vai `assistant`; DDL cho `lead_trainer\|mentor\|assistant` nhưng hợp đồng public chỉ `trainer\|mentor\|admin` (`cohorts.types.ts:49`) | **KHÔNG.** Lát A không có màn gán giảng viên ⇒ không tạo được dòng `assistant`. **Nhưng nó thức dậy ở lát C** — nếu wizard cho chọn vai `assistant` thì R-16 trả **500** và màn danh sách lớp của chính giảng viên vỡ. Quyết vai nào cho chọn **trước khi** vẽ màn lát C |
| **N-1** — người chỉ có role `mentor` vẫn gán được làm `trainer` | Không. Lát C |
| **N-2** — cổng kiểm role khi gán là check-then-write | Không. Lát C |
| 2 tên audit action tự đặt (`web.cohort_session.release`, `web.cohort.assign_trainer`) | Lát A **dùng** `web.cohort_session.release`. Muốn đổi tên thì đổi bây giờ là rẻ nhất (checkpoint sáng 09/09 §3.4) |

N-1/N-2/N-3 đều là **đổi hợp đồng đã freeze** ⇒ qua Panda, không tự sửa.

---

## 9. Ràng buộc kỹ thuật khi code

Kế thừa nguyên `SPEC-web-ui §2`: one-origin (đường dẫn **tương đối**, cấm `NEXT_PUBLIC_API_BASE_URL`),
fetch ở **client** không trong SSR, không tự dựng tầng cache/session.

Thêm cho lát A:

1. **`lib/api.ts` chưa có đường gửi `POST` có body/đọc mã lỗi.** Phải thêm một helper mutation
   **đọc được `error.code`** từ error envelope — nhánh `!res.ok` hiện ném trước khi đọc body, nên
   không phân biệt được 409 với 404. Không sửa chỗ này thì §5.4 không thực hiện được.
2. **Zod ở biên, không `as`.** Mọi response mới (R-16, R-39, release) khai schema trong
   `lib/schemas.ts` theo đúng §3.1. Field API không hứa thì **không khai**.
3. **Thông điệp 403 rời khỏi `api.ts`** (§6.2).
4. **`SESSION_RELEASE_LEAD_MINUTES` import từ `@hnca/shared`**, không chép số.
5. **Không thêm thư viện state/query.** `useAsync` đủ.
6. **`knip` sạch** — không export thứ không ai dùng (`SPEC-web-ui §9.2`).
7. **Cổng trước khi báo xong:** `pnpm --filter @hnca/web lint typecheck test build` xanh, rồi
   `git add` **kể cả file mới** (untracked không lọt vào diff), rồi
   `mcp__fleet__review_diff(model="sol", scope="staged")`. Gom **một cụm, review một lần**.
8. **Impact analysis trước khi sửa hàm/class có sẵn** (`AppHeader`, `lib/api.ts`, `lib/schemas.ts`).
   `risk: UNKNOWN` không phải "an toàn".
9. **Commit theo đường dẫn tường minh, KHÔNG `git add -A`** — checkout này từng có phiên Claude khác
   chạy song song.

---

## 10. Lát B và lát C — ghi để không quên, KHÔNG làm ở đây

**Lát B — roster + summary.** Cần code R-17 và R-22 (đã freeze hợp đồng ở `SPEC-web §8b.4` dòng
~1585 và ~1620, **không thiết kế lại**). Hai ràng buộc sẵn: R-17 phải **≤ 4 query bất kể số học
viên** (hai CTE `GROUP BY enrollment_id` rồi join; nghiệm thu `READ-N1-01` với 300 học viên), và
**CẤM nhét `sessions[]` vào R-22**.

**Lát C — wizard khai sinh + ghi danh.** 7 lệnh: `POST /v1/courses` → `/:id/lessons` → `/:id/publish`
→ `/:id/clone` → `POST /v1/cohorts` → `/:id/sessions` → `/:id/open-enrollment`, cộng
`POST /v1/cohorts/:id/trainers` và màn ghi danh (Panda chốt Q4). **Đọc §8 trước khi vẽ** — đây là
lát đánh thức N-1/N-2/N-3.

**Ngoài ba lát:** cron nhắc học viên vào học + gửi link (Panda nêu 09/09). Việc của worker +
notification, spec riêng, ghi `ROADMAP.md`.

---

## 11. Ô dán recording cho buổi đã kết thúc (DR-web-hoc-vien-v1 D4, PLAN-web-hoc-vien-B-giao-dien Task 2, 2026-09-11)

> ⚠️ "Task 2" ở tiêu đề này là task của `PLAN-web-hoc-vien-B-giao-dien.md` — **KHÔNG phải** "lát B"
> của §10 phía trên (roster/summary, tài liệu cũ hơn, tên trùng ngẫu nhiên). Đừng đọc lẫn hai cách
> đánh số.

Hiện trên **CẢ HAI** màn `/giang-vien/[cohortId]` và `/quan-tri/[cohortId]` — khác nút [Mở buổi
ngay] (chỉ `/quan-tri`), D4 cho phép cả `academic_admin`/`super_admin` (mọi lớp) lẫn
`trainer`/`mentor` **được gán vào cohort đó** (`trainer_assignments`) dán recording. `StaffSessionsScreen`
dựng ô này không điều kiện theo `basePath`, chỉ điều kiện theo "buổi đã kết thúc chưa".

```
├────────────────────────────────────────────────────────────┤
│  Buổi 1 · Bài 1: Nhập môn                        ● Đã mở   │
│  14/09/2026 20:00 – 22:00                                  │
│  [ Mở phòng Zoom ↗ ]   Mật khẩu: 123456                    │
│  ┌─────────────────────────────────────────────────────┐  │
│  │ ▶ Link YouTube (dùng khi không có bản ghi Zoom)     │  │
│  │  [https://youtu.be/...                    ] [ Lưu ] │  │
│  └─────────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────┘
```

**Điều kiện hiện ô:** `now >= end_time` — tính ở client bằng đồng hồ `setInterval` 30 giây (cùng
nhịp Home, `SPEC-web-ui §4.2.1`), **không** phụ thuộc `is_released` (một buổi lý thuyết có thể kết
thúc mà chưa release nếu cron chết, và staff vẫn cần dán được recording khi việc đó xảy ra).

**Nguồn:** `StaffCohortSessionResponseDto.meeting_recording_id` (R-39, đã có sẵn từ Plan A — web
chỉ mới khai Zod ở Task 2) quyết định nhãn: có giá trị → *"Đã có link YouTube — dán link khác để
thay"*; `null` → *"Link YouTube (dùng khi không có bản ghi Zoom)"*. Học viên chỉ thấy link này khi buổi không có
bản ghi Zoom (R2), nên nhãn nói rõ. Ô link còn trống thì nút "Lưu" dùng `aria-disabled` + câu "Dán link YouTube để
lưu.". **Ghi đè được** (dán nhầm thì dán lại, DR D4).

**Lệnh:** `POST /v1/cohort-sessions/:id/recording` body `{ url }`. Sau `200` — **cùng luật §5.3 bước
3** — KHÔNG tự vẽ trạng thái mới từ response, gọi `reload()` để R-39 nói lại đúng
`meeting_recording_id`. Ô input được xoá về rỗng sau khi lưu thành công.

**Ba mã lỗi, BA câu khác nhau — không được gộp:**

| Mã | Nghĩa | Câu |
|---|---|---|
| `409 SESSION_NOT_ENDED` | Gate hiển thị lẽ ra đã chặn, nhưng đồng hồ máy khách và `end_time` server lệch vài giây quanh đúng mốc | *"Buổi này chưa kết thúc — chưa dán được recording."* — KHÔNG phải lỗi hệ thống |
| `400 UNSUPPORTED_RECORDING_URL` | Link không phải link YouTube hợp lệ (DR D3/A-1) | *"Link này không phải link YouTube hợp lệ."* |
| `403` | Trainer/mentor chưa được gán vào cohort này, hoặc thiếu vai | *"Tài khoản này không có quyền dán recording cho buổi này."* — không có nút Thử lại (§6.2) |

`401` vẫn thắng mọi nhánh trên (§5.4 mục 1), về `/dang-nhap`. 5xx/mất mạng → câu lỗi hệ thống chung,
form giữ nguyên giá trị đã gõ để thử lại (không xoá input khi lỗi).

**Component:** `components/staff/SessionRecordingForm.tsx`. KHÔNG dùng khuôn "hoist kết quả lên màn
hình" của `ReleaseSessionButton` (bài học S-06) — lý do ngược hẳn: gate hiển thị ở đây chỉ tăng theo
thời gian, không bao giờ quay lại "ẩn" sau khi dán thành công, nên state cục bộ (câu thông báo) sống
sót qua `reload()` tự nhiên, không bị gỡ khỏi cây.

## 12. Địa điểm buổi + màn QR check-in (DR-web-hoc-vien-v1 §7 D16/D17, PLAN-web-hoc-vien-F-offline
Task 5, 2026-09-11)

Hai component MỚI, render TRỰC TIẾP trong `StaffSessionItem` (không qua prop như `action`/
`recordingBox` — cả hai không cần dữ liệu gì từ `StaffSessionsScreen`, chỉ cần `session`), hiện trên
CẢ HAI màn `/giang-vien/[cohortId]` và `/quan-tri/[cohortId]`, cùng luật quyền D4: AA/SA mọi lớp;
trainer/mentor CHỈ lớp mình được gán (`trainer_assignments`).

### 12.1. `SessionLocationForm.tsx` — sửa/xoá địa điểm (D16)

```
├────────────────────────────────────────────────────────────┤
│  ┌─────────────────────────────────────────────────────┐  │
│  │ 📍 Địa điểm buổi (offline/hybrid)                     │  │
│  │  [ Tên nơi học...                                  ]  │  │
│  │  [ Địa chỉ                                         ]  │  │
│  │  [ https://maps.google.com/... (tuỳ chọn)          ]  │  │
│  │  [ Lưu địa điểm ]   [ 🗑 Xoá địa điểm ]               │  │
│  └─────────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────┘
```

**Lệnh:** `PUT /v1/cohort-sessions/:id/location` body `{name, address, map_url}` — set (cả `name`/
`address` non-empty, `map_url` tuỳ chọn) hoặc clear (cả ba `null`). Zod ở client CHỈ khoá nút "Lưu
địa điểm" khi `name`/`address` rỗng — không tự đoán hình dạng khác, server vẫn là nguồn kiểm cuối
cùng (`normalizeSessionLocationInput`).

**Prefill từ `session.location` (remediation F-INT-REM2, 2026-09-11) — SỬA lại đoạn dưới đây, đã
lỗi thời.** Bản đầu ghi "R-39 KHÔNG mang field `location`" — **không còn đúng**: R-39 nay trả field
này (§3.1 ở trên), nên ba ô nhập PREFILL đúng giá trị đã lưu lúc mount, thay vì luôn rỗng. "Xoá địa
điểm" chỉ **bật** khi buổi hiện có location đã lưu (không suy từ nội dung ô nhập — đang gõ dở một
địa điểm MỚI cho buổi vốn chưa có gì không được coi là "có gì để xoá").

**⚠️ VẪN KHÔNG có `reload`, KHÁC MỌI form staff khác trên trang này** — quyết định này GIỮ NGUYÊN dù
lý do ban đầu (R-39 thiếu field) đã hết. Lý do MỚI: `StaffSessionsScreen` tải lại R-39 định kỳ, và
nếu form đồng bộ lại state cục bộ theo MỌI lần prop đổi thì một lượt tải nền sẽ ghi đè chữ đang gõ
dở (cùng bài học S-06 mà `ReleaseSessionButton` từng trả giá). State cục bộ CHỈ đọc `session.location`
ở **lần mount đầu**; sau lưu/xoá thành công thì state cục bộ tự cập nhật ngay (không chờ tải lại) —
đây vẫn là **nguồn hiển thị duy nhất** của địa điểm trên màn staff sau lần mount, không có sự thật
thứ hai nào để đối chiếu hay lệch đi. "Xoá địa điểm" xoá sạch cả ba ô về rỗng sau khi server xác nhận.

**Bốn mã lỗi, BỐN câu khác nhau:**

| Mã | Câu |
|---|---|
| `400 INVALID_LOCATION_MAP_URL` | *"Link bản đồ phải bắt đầu bằng https://."* |
| `400 VALIDATION_FAILED` | *"Cần điền cả tên và địa chỉ — hoặc để trống cả ba ô để xoá địa điểm."* |
| `403` (thiếu phân công/vai) | *"Tài khoản này không có quyền sửa địa điểm buổi này."* — không nút Thử lại (§6.2) |
| `401` | Thắng mọi nhánh trên (§5.4 mục 1), về `/dang-nhap` |

### 12.2. `SessionCheckin.tsx` — nút "Mở check-in" + màn QR toàn màn hình (D17)

Bấm "Mở check-in" ⇒ overlay **toàn màn hình** (`position: fixed inset-0`, token `--z-modal: 50` —
nổi TRÊN cả `--z-header`/`--z-nav` của `AppShell`, vì nó THAY THẾ khung màn hình chứ không chỉ chèn
thêm nội dung).

```
┌──────────────────────────────────────────────────────────┐
│ Check-in buổi học                                    [✕] │
│                                                            │
│      ┌────────────┐          Đã check-in: 3               │
│      │  ▓▓  ▓  ▓▓  │          ─────────────                │
│      │  ▓  ▓▓  ▓   │          Nguyễn Văn A                 │
│      │  ▓▓  ▓  ▓▓  │          Trần Thị B                   │
│      └────────────┘          Lê Văn C                      │
│   ● Mã tự làm mới mỗi ~25 giây                             │
└──────────────────────────────────────────────────────────┘
```

**Luồng đúng thứ tự:**
1. `POST .../check-in/open` — sinh `checkin_secret` NẾU CHƯA CÓ, ghi lại `checkin_opened_at`. Gọi
   lại an toàn mỗi lần bấm nút, kể cả buổi đã mở từ tab khác — KHÔNG làm mã đang chiếu ở tab đó đổi.
2. `GET .../check-in/code` + `GET .../check-in/attendees` — **SONG SONG**, lặp lại mỗi **~25 giây**
   (ngắn hơn cửa sổ 30 giây của mã, để màn hình không bao giờ đứng mã hết hạn giữa hai lượt tải).
   Mã dựng thành URL `<origin>/check-in/<sessionId>?t=<code>` — ĐÚNG URL trang học viên
   (`CheckInScreen.tsx`) đọc — rồi vẽ QR bằng `qrcode` (§2.2 `DESIGN-SYSTEM.md`).
3. Vẽ `{count, names}` **ngay cạnh QR** — D17: mã xoay 30s không chặn được gửi ảnh trực tiếp cho bạn
   trong cùng cửa sổ, nên staff cần so số người trên màn với số người trong phòng.

**Remediation `c39b542` (review độc lập CHANGES_REQUESTED trên `aeb9676..c39b542`) — ba loại lỗi
TRONG LÚC ĐANG POLL (khác lỗi lúc `open` ban đầu), ba hành vi khác nhau. Bản trước NUỐT MỌI lỗi
polling một khi đã có QR đang chiếu, kể cả 401/403 — sai:**

| Lỗi | Hành vi ĐÚNG |
|---|---|
| `401` | LUÔN thắng, kể cả đang có QR đang chiếu — phiên đã hết hạn, tiếp tục hiện QR/danh sách là hiện dữ liệu của một phiên không còn xác thực được. Điều hướng `/dang-nhap` NGAY |
| `403`/`404` | LUÔN thắng, kể cả đang có QR đang chiếu — quyền vừa bị thu hồi, hoặc buổi vừa biến mất. GỠ QR, hiện đúng lý do (xem bảng câu bên dưới) — tiếp tục hiện QR/danh sách của một buổi/quyền không còn là hỏng âm thầm loại tệ nhất (staff tưởng vẫn mở được, thật ra không) |
| Khác (mạng đứt, 5xx, shape lạ) | CHỈ nuốt (giữ QR cũ) khi ĐÃ có QR đang chiếu; bật cờ hiện dòng phụ *"Mạng chập chờn — đang thử lại…"*, KHÔNG dựng lại cả màn. Lượt ĐẦU TIÊN (chưa từng có QR) hỏng vì lý do này vẫn ra `ErrorState` — không có gì để giữ |

**Mã hết hạn phải tự ẩn, không phụ thuộc lượt tải kế tiếp (remediation `c39b542`):** `expires_at`
(từ `GET .../check-in/code`) trước bản remediation được LƯU nhưng KHÔNG BAO GIỜ ĐỌC — QR có thể
đứng nguyên trên màn QUÁ HẠN DÙNG vô thời hạn nếu mọi lượt `~25 giây` sau đó đều lỗi (mạng chập chờn
kéo dài hơn 30 giây — cửa sổ hạn dùng của một mã). Một đồng hồ RIÊNG (`EXPIRY_CHECK_MS`, mỗi giây,
KHÔNG gọi mạng) so `expires_at` với giờ thật; hạn đã qua mà chưa có mã mới về ⇒ ẨN QR, hiện *"Mã đã
hết hạn — đang lấy mã mới…"* (danh sách người đã check-in vẫn hiện — hết hạn chỉ ẩn QR, không ẩn cả
màn). Mã mới về (lượt tải kế tiếp thành công) ⇒ QR hiện lại ngay, không kẹt ở trạng thái hết hạn.

**Ba mã lỗi, phía MỞ check-in (lượt gọi ĐẦU TIÊN, chưa từng có QR):**

| Mã | Câu |
|---|---|
| `403`/`404` (thiếu phân công/vai, hoặc buổi không còn) | *"Tài khoản này không có quyền mở check-in cho buổi này."* / *"Không tìm thấy buổi học này — có thể đã bị xoá."* — không nút Thử lại |
| `409 CHECKIN_NOT_OPENED` (lệch nhịp — gọi `code`/`attendees` trước khi `open` ghi xong) | *"Chưa mở được check-in cho buổi này — bấm Mở check-in lại."* — CÓ nút Thử lại, KHÁC hẳn câu học viên thấy ("chờ giảng viên bấm mở") vì chính người đọc câu này là người bấm mở |
| Khác (mạng/5xx/shape) | Câu lỗi hệ thống chung, CÓ nút Thử lại |

`401` vẫn thắng mọi nhánh trên. Đóng màn (nút `✕`) dừng CẢ HAI đồng hồ ngay (`clearInterval` ở
cleanup của cả hai `useEffect` — polling lẫn canh hạn dùng) — không tiếp tục gọi mạng cho một màn
không ai nhìn.

**`prefers-reduced-motion`:** chấm nhấp nháy cạnh chữ "Mã tự làm mới…" dùng animation `hn-pulse` —
khối `prefers-reduced-motion` toàn cục ở `globals.css` đã ép mọi `animation-duration` về gần tức
thời (BB-4), cùng cách `Skeleton` không cần điều kiện JS riêng. Việc LÀM MỚI MÃ THẬT (nội dung QR,
số/tên) không bị ảnh hưởng — đó là cập nhật dữ liệu chức năng, không phải chuyển động trang trí.
