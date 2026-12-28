# SPEC — Read-model staff (R-16…R-22) và màn hình cho giảng viên / admin

> Soạn 2026-09-08. Nguồn danh mục: `SPEC-web.md §8b.5` (R-16…R-22) — **spec này KHÔNG đặt
> route mới**, chỉ hiện thực hoá mục đã có trong danh mục và nói rõ mục nào **chưa làm được**.
> Ràng buộc UI: `SPEC-web-ui.md`. Bối cảnh nghiệp vụ: `ROADMAP.md` "Phương án C".
>
> **Trạng thái: ĐÃ CHỐT PHẠM VI 2026-09-08. Đang thực hiện lượt 1 qua Dely —
> hợp đồng thi công ở `.ai/DR-staff-readmodel-luot-1.md` + `.ai/PLAN-staff-readmodel-luot-1.md`.**
>
> ⚠️ File này có **ba chỗ bản đầu viết sai**, đã đính chính tại chỗ: dùng lại code worker (§5),
> module đặt route (§4.2), và tên route lệnh (§5). Sai vì soạn trước khi khảo sát code.

---

## 1. Vì sao có spec này

Hai đường độc lập cùng dẫn tới đây:

**(a) Sự cố thật 2026-09-08.** Panda đăng nhập `app.hungnghiepcungai.com` bằng tài khoản
`super_admin`, nhận **403**. `/v1/me` trả 200 (phiên hợp lệ) nhưng `/v1/me/enrollments` gắn
`@Roles("student")`. Panda chốt: *"trang đó cũng phục vụ cho giảng viên và admin mà"*.

⚠️ **Gỡ `@Roles("student")` KHÔNG giải quyết được.** `/v1/me/*` nghĩa là *"của TÔI với tư cách
học viên"* — nó đọc `lop_hoc.enrollments WHERE user_id = :actor`. Giảng viên/admin không có dòng
nào ở đó, nên bỏ guard chỉ đổi **403 thành danh sách rỗng**. Staff cần một read-model KHÁC, đọc
qua `trainer_assignments` (giảng viên) hoặc toàn bộ (admin). Đó là R-16…R-22.

**(b) `ROADMAP.md` — Phương án C bị chặn.** Cron `session_release` chỉ tự động hoá
`release_policy = 'scheduled'`. Ba ca còn lại cần người quyết: `manual_open`, buổi lọt cửa sổ
grace 24h, và dời lịch/mở sớm. ROADMAP ghi *"Chặn bởi: read-model staff hiện 0/34"*.

**Liên quan tới 14/09:** nếu cron hỏng đêm khai giảng, hiện **không có màn nào** để người mở buổi
bằng tay — chỉ còn cách chạy SQL trên prod lúc 20:00. Đó là lý do phần lệnh ở §5 đáng cân nhắc,
không phải phần trang trí.

---

## 2. Đo điều kiện tiên quyết — làm TRƯỚC khi chọn phạm vi

Danh mục có 7 mục staff. Nhưng danh mục là **ý định**, không phải khả năng. Đo prod
2026-09-08 (`information_schema` + đếm dòng thật):

| Mục | Route | Bảng cần | Có bảng? | Làm được? |
|---|---|---|---|---|
| **R-16** | `GET /v1/staff/cohorts` | `trainer_assignments`, `cohorts` | ✅ | ✅ **CÓ** |
| **R-17** | `GET /v1/staff/cohorts/:id/roster` | `enrollments`, `nguoi_dung` | ✅ | ✅ **CÓ** |
| **R-22** | `GET /v1/staff/cohorts/:id/summary` | như trên | ✅ | ✅ **CÓ** — logic đã tồn tại ở biên bot, xem §4.3 |
| R-18 | `GET /v1/staff/cohorts/:id/submissions` | `assignment_submissions`, `enrollments` | ✅ | ✅ **CÓ** |
| R-19 | `GET /v1/staff/submissions/:id` | `assignment_submissions`, `submission_reviews` | ✅ | ✅ **CÓ** |
| R-20 | `GET /v1/staff/cohorts/:id/attendance` | `attendance` | ❌ **KHÔNG CÓ BẢNG** | ❌ |
| R-21 | `GET /v1/staff/feedback-templates` | `feedback_templates` | ❌ **KHÔNG CÓ BẢNG** | ❌ |

⇒ **3/7 làm được.** Bốn mục còn lại chặn bởi schema chưa có, không phải bởi công sức — đưa vào
phạm vi là hứa thứ không dựng nổi.

### 2.1. ⚠️ Cái bẫy lớn nhất của spec này — `trainer_assignments` ĐANG RỖNG

```
select count(*) from lop_hoc.trainer_assignments;  ->  0
```

`P-STAFF` (`SPEC-web.md §8b.2`) là:

```sql
EXISTS (SELECT 1 FROM lop_hoc.trainer_assignments ta
         WHERE ta.trainer_id = :actor AND ta.cohort_id = :cohort)
```

⇒ Dựng xong R-16 hôm nay thì **mọi giảng viên/mentor vẫn thấy danh sách RỖNG**. Chỉ
`academic_admin`/`super_admin` thấy được, vì `P-ADMIN` bỏ qua `P-STAFF` (§7).

**Và không có đường nào tạo phân công.** Rà toàn bộ `apps/api/src` + `apps/worker/src`: mọi tham
chiếu `trainer_assignments` đều là **ĐỌC** (escalations kiểm predicate). Không route `POST`, không
lệnh CLI, không migration seed. Muốn có dòng phải `INSERT` tay vào prod.

**Hệ quả cho phạm vi:** một màn "lớp tôi dạy" giao cho giảng viên hôm nay sẽ **rỗng và trông như
hỏng**. Hai lối ra, phải chọn ở §7-Q1:
- lùi màn giảng viên, chỉ làm màn **admin** trước (admin có dữ liệu thật ngay);
- hoặc kèm luôn một lệnh gán giảng viên vào phạm vi.

### 2.2. Dữ liệu prod hiện có — để không thiết kế cho lớp tưởng tượng

| Đo | Giá trị |
|---|---|
| `cohorts` | **1** — `ZZ-SMOKE-K01` *"[NHÁP] HNCA Nâng Cao K01"*, `status=enrollment_open` |
| `cohort_sessions` của lớp đó | 9 |
| Buổi `release_policy='manual_open'` | **0** |
| Buổi đã mở (`released_at IS NOT NULL`) | **0** |
| `enrollments` | 2 (đều là tài khoản của Panda) |
| `trainer_assignments` | **0** |

⇒ Ca "buổi `manual_open`" và "buổi lọt grace" của Phương án C **chưa tồn tại trong dữ liệu**. Ca
duy nhất có thật hôm nay là **"cron hỏng, cần mở tay"**.

---

## 3. Quyết định phạm vi (đề xuất)

**Lát cắt S-0 — chỉ đủ để một người có quyền NHÌN THẤY lớp và buổi, và mở được buổi khi cron
hỏng.** Không dựng bảng điều khiển đầy đủ.

| Trong phạm vi | Ngoài phạm vi |
|---|---|
| R-16 `GET /v1/staff/cohorts` | R-18, R-19 (chấm bài) — chưa có bảng |
| Danh sách buổi của lớp cho staff (§4.2) | R-20 (điểm danh) — chưa có bảng |
| R-17 roster | R-21 (mẫu phản hồi) — chưa có bảng |
| R-22 summary — dùng lại logic biên bot | Sửa/xoá lớp, đổi giáo trình |
| `POST /v1/admin/cohorts/:id/trainers` (Q1) | |
| Lệnh mở buổi bằng tay (§5) — Panda chốt CÓ | Search, export, realtime (`§8b.7` CẤM) |

---

## 4. Đặc tả từng route

Mọi route dưới đây **kế thừa nguyên** ràng buộc chung, không được nới:

- Envelope: `{success:true, data}` cho route đơn, `{success:true, next_cursor, data:[]}` cho danh
  sách — **luôn có `next_cursor`, kể cả route không phân trang** (`SPEC-web §8b`).
- Phân trang bằng **cursor**, không offset.
- Cấm trả các cột ở `SPEC-web §8b.3` (`storage_key`, `secret_ref`, `raw_body`,
  `request_headers_json`, `token_hash`, …).
- `@Roles("mentor","trainer","academic_admin","super_admin")` + `RbacGuard`.
- Actor là admin ⇒ bỏ qua `P-STAFF`; actor là trainer/mentor ⇒ **bắt buộc** `P-STAFF`.

> ⚠️ Bài học từ escalations (`escalations.service.ts` §12.3): nhánh admin-bypass phải là **một
> nhánh tường minh**, không phải "quên kiểm". Review độc lập 2026-08-21 đã bắt đúng chỗ này một
> lần — đừng lặp lại.

### 4.1. R-16 `GET /v1/staff/cohorts`

Query: `status?`. Trả danh sách lớp mà actor **được phép thấy**.

| Trường | Ghi chú |
|---|---|
| `id`, `code`, `title`, `status`, `start_date`, `end_date`, `timezone` | |
| `capacity`, `enrolled_count` | chỉ staff — `SPEC-web §8b.5` bảng "hai mức chi tiết" |
| `my_role` | `trainer` \| `mentor` \| `admin` — actor đứng ở vai nào với lớp này |

`my_role` là **của spec này**, không có trong danh mục: cần vì một người có thể vừa là admin vừa
được phân công dạy; UI phải biết để không hiện nhầm quyền. Nếu reviewer thấy thừa thì bỏ, đừng
đoán ý.

**Không** trả `revenue_summary` dù §8b.5 cho phép — lát cắt này không có màn nào dùng tới, và
tiền là dữ liệu đáng để chậm một nhịp.

### 4.2. Danh sách buổi của lớp cho staff

⚠️ **KHÔNG dùng lại R-03 `/v1/me/cohorts/:id/sessions`.** R-03 áp `INV-RAG-001`: buổi chưa
`released_at` thì **giấu** `meeting_url` và tên bài. Với staff thì giấu là sai — nhìn thấy buổi
chưa mở CHÍNH LÀ việc họ cần làm.

Nhưng **cũng không được** đơn giản trả tất cả: `SPEC-worker-release-session §2.4` ghi rõ lý do
cron không tự mở buổi quá hạn là *"mở hàng loạt buổi quá khứ là lộ tên bài của toàn bộ giáo trình
còn lại"*. Ràng buộc đó nhắm vào **học viên**, không nhắm vào staff phụ trách lớp — nên staff
được xem đầy đủ. **Phải viết rõ điều này trong code**, vì người đọc sau rất dễ chép nhầm
`INV-RAG-001` sang đây "cho an toàn" rồi làm màn staff vô dụng.

Controller nằm trong **`CohortsModule`**, không dựng module staff riêng — `SPEC-api §14b.1` đã
ánh xạ nhóm C về `CohortsModule`, và module đó cũng là physical writer của các bảng liên quan
(`DR-staff-readmodel-luot-1.md` D1).

Route: **`GET /v1/staff/cohorts/:id/sessions` = R-39**, đã thêm vào danh mục gốc
`SPEC-web.md §8b.5` sau khi Panda chốt (§7-Q3). R-30 `/v1/admin/cohorts/:id/sessions` **giữ
nguyên** chỉ cho `AA,SA`.

### 4.3. R-22 `GET /v1/staff/cohorts/:id/summary`

**Logic đã tồn tại**: `apps/api/src/modules/bot-gateway/bot-gateway.controller.ts:900`
`GET /v1/bot/staff/cohorts/:cohort_id/summary`, `@Roles("trainer","mentor","academic_admin")`.

Nhưng nó nằm trên **biên bot** — xác thực bằng bot ingress, không phải cookie phiên web. Việc ở
đây là **phơi cùng logic ra biên web**, dùng lại service, KHÔNG chép code. Chép sang là tạo hai
nguồn sự thật cho cùng một con số, và lần sửa sau sẽ lệch một bên.

### 4.4. Bài nộp và tiến độ lớp

`GET /v1/staff/cohorts/:id/submissions` trả `{ success, next_cursor, data }`, trong đó mỗi dòng là
`{ id, status, attempt_no, is_late, submitted_at, assignment: { id, title }, session: { id,
session_date } | null, student: { user_id, ho_ten } }`. Chỉ attempt mới nhất theo trạng thái
`submitted`, `needs_revision` hoặc `passed` được trả; phân trang cursor theo thời điểm nộp.

`GET /v1/staff/submissions/:id` trả `{ success, data }`, với `data` là `{ id, status, attempt_no,
is_late, submitted_at, submission_text, external_url, files, review, assignment, cohort, session,
student, history, can_review }`. `files` chỉ chứa URL đã ký, không chứa `storage_key`; mỗi phần tử
`history` giữ hình bài nộp/review nhưng không lồng lại `assignment`, `cohort`, `student` hay
`history`. Hình các object lồng:

- `files[]`: `{ file_name, size_bytes, download_url, expires_at }` (mảng rỗng khi không có file).
- `review`: `{ status, score: string | null, feedback_text, reviewed_at, reviewer_ho_ten } | null`
  (`null` khi chưa chấm).
- `assignment`: `{ id, title, prompt_markdown, max_score, passing_score, max_attempts }`; hai điểm là
  chuỗi thập phân.
- `cohort`: `{ id, code, title }`; `session`: `{ id, session_date } | null`; `student`:
  `{ user_id, ho_ten }`.
- `history[]`: `{ id, attempt_no, status, submission_text: string | null, external_url: string |
  null, files, is_late, submitted_at, review }`, `files` và `review` cùng hình như trên.

`submission_text` và `external_url` ở cấp gốc có thể là `null`. Mọi id là chuỗi; mọi thời điểm là
chuỗi ISO. Trainer/mentor ngoài lớp nhận cùng `403 NOT_ASSIGNED` như id không tồn tại, còn admin
được đọc nhưng không chấm qua read-model này.

`GET /v1/staff/cohorts/:id/progress` trả `{ success, data }`, với `data = { pending_review_count,
students_missing_count, assignments, students }`. Mỗi phần tử `assignments` là `{ assignment_id,
title, session_id, session_date, deadline, is_overdue, counts, missing }`; `deadline` có thể là
`null` và `is_overdue` là `false` cho lớp tự học vì hạn ở lớp đó thuộc từng enrollment, không phải
một giá trị cấp bài. `counts` là `{ submitted, needs_revision, passed, not_submitted }`
(số nguyên, tính trên attempt mới nhất); `missing[]` là `{ user_id, ho_ten }` của học viên `active`
chưa có attempt nào. Mỗi phần tử `students` là `{ user_id, ho_ten, enrollment_status,
attended_count, passed_count, missing_overdue_count }` và chỉ gồm enrollment `active`.

R-18 và progress dùng `CohortResourceGuard`: trainer/mentor phải được phân công đúng lớp;
`academic_admin` và `super_admin` được bypass đọc. R-19 không dùng guard này vì route nhận
`submission_id`, không phải `cohort_id`; service kiểm quyền trên cohort suy ra từ bài nộp.

---

## 5. Lệnh mở buổi bằng tay — cần Panda duyệt (§7-Q2)

Không phải read-model, nhưng **read-only không giải quyết được rủi ro 14/09**: nhìn thấy buổi chưa
mở mà không bấm được gì thì vẫn phải chạy SQL trên prod lúc 20:00.

**`POST /v1/cohort-sessions/:id/release`** · `@Roles("academic_admin","super_admin")`.
KHÔNG phải `/v1/staff/sessions/...` như bản đầu — `SPEC-web §8` đã có
`POST /v1/cohort-sessions/:id/reschedule`, quy ước lệnh trên một buổi học là
`/v1/cohort-sessions/:id/*` (`DR-staff-readmodel-luot-1.md` D4).

⚠️ **ĐÍNH CHÍNH 2026-09-08 — bản đầu của mục này SAI.** Nó viết *"bắt buộc dùng lại
`releaseDueSessions` của worker"*. **Không thực hiện được:** worker dùng `pg` thô qua
`@hnca/core`, còn `apps/api` dùng **Prisma** và không phụ thuộc package đó.

Đúng là: `apps/api` **viết CAS riêng**, nhưng **giữ nguyên bất biến**. `session-release.repository.ts`
ghi rõ: toàn bộ vị từ nằm trong `WHERE` của chính câu `UPDATE`, vì *"check-then-write KHÔNG khoá
row: hai instance cùng đọc thấy `released_at IS NULL` rồi cùng ghi"*. Viết `SELECT` rồi `UPDATE`
là dựng lại đúng lỗ hổng đó ở chỗ khác — `.ai/` ghi nhận lỗi này lặp **3 lần trong một phiên**.

Hai bản CAS cho cùng một bất biến là **nợ có ý thức**, được canh bằng integration test đồng thời
ở **cả hai** phía (`DR-staff-readmodel-luot-1.md` D3, D7).

Phải ghi audit (ai mở, lúc nào, buổi nào) — đây là hành động của người, khác với cron.

---

## 6. NGOÀI phạm vi — liệt kê tường minh để không ai tự nới

- Chấm bài, điểm danh, mẫu phản hồi (R-18…R-21) — **chưa có bảng**.
- Sửa/xoá lớp, đổi giáo trình, đổi lịch (`rescheduleSessionCas` có sẵn nhưng **tăng
  `calendar_sequence`** ⇒ bắn lịch cho người đang học; cần spec riêng).
- Search / export / realtime — `SPEC-web §8b.7` **CẤM** tự thiết kế.
- Màn hình staff trên `apps/web` — spec này chỉ đặc tả **API**. UI là lát cắt sau, theo
  `SPEC-web-ui`. Lý do tách: API xong thì kiểm được bằng test; UI cần thêm vòng thiết kế.

---

## 7. Quyết định — Panda đã chốt 2026-09-08

**Q1 — Giảng viên hay chỉ admin trước? → CẢ HAI.**
Kèm lệnh gán giảng viên vào phạm vi, để màn giảng viên có dữ liệu thật thay vì rỗng.
⇒ Thêm `POST /v1/cohorts/:id/trainers` (`@Roles("academic_admin","super_admin")`), ghi
`lop_hoc.trainer_assignments (trainer_id, cohort_id, role)`.
- `role` ∈ `trainer` | `mentor` — **phải khớp** giá trị mà `escalations` đang đọc; đừng đặt giá trị mới.
- Bảng có UNIQUE `(trainer_id, cohort_id)` (xem `escalations.repository.ts:181`) ⇒ gán lại phải
  **idempotent**, không được ném lỗi trùng ra mặt người dùng.
- Người được gán phải **thật sự có role** `trainer`/`mentor` trong `he_thong.user_roles`. Gán một
  học viên làm giảng viên qua đường này là leo thang quyền — **kiểm trước khi ghi**.

**Q2 — Có kèm lệnh mở buổi bằng tay không? → CÓ.** Đặc tả ở §5. Đây là thứ duy nhất trong spec
gỡ được rủi ro thật đêm 14/09.

**Q3 — Route buổi học cho staff đặt ở đâu? → THÊM MỤC MỚI `R-39`.**
`GET /v1/staff/cohorts/:id/sessions`, actor `M,T,AA,SA`, query `limit`/`cursor`,
authz `P-STAFF` (admin: toàn bộ). **Đã ghi vào danh mục gốc `SPEC-web.md §8b.5`** kèm lý do loại
hai phương án kia. Danh mục nay là **39 mục**, làm được 4 — đã đồng bộ `SPEC-web-ui.md` và
`ROADMAP.md`, không để hai chỗ đếm ngược nhau.

### 7.1. Phạm vi sau khi chốt — 6 việc

| # | Việc | Loại |
|---|---|---|
| 1 | `GET /v1/staff/cohorts` (R-16) | read |
| 2 | `GET /v1/staff/cohorts/:id/sessions` (**R-39**) | read |
| 3 | `GET /v1/staff/cohorts/:id/roster` (R-17) | read |
| 4 | `GET /v1/staff/cohorts/:id/summary` (R-22) — **dùng lại service của biên bot**, không chép | read |
| 5 | `POST /v1/cohorts/:id/trainers` | lệnh |
| 6 | `POST /v1/cohort-sessions/:id/release` (§5) | lệnh |

⚠️ **Sáu việc là NHIỀU cho 6 ngày trước khai giảng.** Nếu phải cắt, thứ tự giữ lại theo giá trị
thật: **6 → 2 → 1 → 5 → 3 → 4**. Lý do: (6) là thứ duy nhất cứu được đêm 14/09; (2) và (1) là
màn tối thiểu để bấm được (6); (5) mở đường cho giảng viên; (3)(4) là tiện ích.

## 8. Nghiệm thu — phải PHÂN BIỆT ĐƯỢC

Bộ test xanh không chứng minh gì. Mỗi mục dưới đây phải có **mutation làm nó đỏ**, và phải ghi
**test NÀO** đỏ:

| Bất biến | Mutation phải làm đỏ |
|---|---|
| Trainer KHÔNG có `trainer_assignments` ở lớp X không thấy lớp X | bỏ điều kiện `P-STAFF` khỏi query |
| Admin thấy **mọi** lớp | bỏ nhánh admin-bypass |
| Staff thấy buổi **chưa mở** (khác học viên) | áp `INV-RAG-001` vào route staff |
| Học viên gọi route staff ⇒ **403** | thêm `"student"` vào `@Roles` |
| Không route nào trả cột trong `§8b.3` | thêm một cột cấm vào `select` |
| Lệnh mở buổi idempotent, hai lời gọi đồng thời chỉ mở một lần | đổi CAS thành check-then-write |
| Gán giảng viên hai lần không ném lỗi trùng | bỏ xử lý UNIQUE `(trainer_id, cohort_id)` |
| KHÔNG gán được người chưa có role `trainer`/`mentor` | bỏ bước kiểm `he_thong.user_roles` |

**Bắt buộc:** mỗi mutation phải là mutation **THẬT** — đổi hành vi, không phải viết lại tương
đương. Phiên 2026-09-08 đã tự bắt một mutation giả (bỏ `finally` mà `catch` không ném lại ⇒ hành
vi y hệt ⇒ test xanh, tưởng là lỗ hổng). Trước khi kết luận "test không bắt được", tự hỏi:
*mutation này có thật sự đổi hành vi không?*

Và **đối chứng**: không mutate ⇒ tất cả xanh. Thiếu đối chứng thì bộ mutation không nói lên gì.

---

## 9. Đọc trước khi code

- `SPEC-web.md §8b` — danh mục R-xx, `P-STAFF`/`P-ADMIN`, cột cấm, ràng buộc §8b.7.
- `apps/api/src/modules/escalations/` — mẫu **đã có** cho `P-STAFF` + admin-bypass. Dùng lại
  cách nghĩ ở đó, đừng phát minh lại.
- `apps/api/src/modules/curriculum/session-release.repository.ts` (worker) — khuôn CAS cho §5.
- `apps/api/src/modules/bot-gateway/bot-gateway.controller.ts:900` — logic summary đã có.
