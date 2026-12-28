# SPEC — Job tự mở buổi học (`session_release`), `apps/worker` (v1, 2026-09-07)

> **Panda chốt 07/09: phương án B rồi C.** B = worker tự bật `released_at` (file này).
> C = màn staff bấm tay, ghi `ROADMAP.md` làm sau khi có read-model staff.
>
> **Deadline thật: 14/09/2026 20:00 (GMT+7) — khai giảng K01.** Không có job này thì buổi 1 mở ra
> học viên không thấy link Zoom.

---

## 1. Vấn đề — đo, không phải đoán

`is_released` là **dẫn xuất tính trong SQL** (`cohorts.repository.ts:585-590`), ba vế **AND**:

```sql
cs.release_policy <> 'locked'
AND cs.released_at IS NOT NULL
AND cs.released_at <= now()
```

Quét toàn repo 07/09:

| Cột | Nơi ĐỌC | Nơi GHI |
|---|---|---|
| `cohort_sessions.released_at` | 6 (`cohorts.repository`, `curriculum.repository` ×3, `submissions.repository`) | **0** |
| `cohort_sessions.status` | nhiều | **0** — `UPDATE` duy nhất là `rescheduleSessionCas`, chỉ ghi `session_date`/`calendar_sequence`/`updated_at` |

Prod (`hnca-prod`, read-only, 07/09): **9 buổi · 9 `assignment_deadline` · `released_at = NULL` cả 9
· `release_policy = 'scheduled'` cả 9 · `meeting_url` ĐÃ CÓ trong DB cả 9.**

Nghĩa là link Zoom nằm sẵn nhưng **bị API che** vì công tắc chưa bật. Job này bật công tắc.

> **Phạm vi cố ý hẹp: job này CHỈ ghi `released_at`.** Không đụng `status` (`live`/`completed`) —
> đó là cột chết thứ hai, cần quyết định riêng và **không chặn 14/09** (xem §7).

---

## 2. Hành vi

### 2.1. Điều kiện mở

Mở một buổi khi **tất cả** đúng:

| # | Điều kiện | Vì sao |
|---|---|---|
| 1 | `released_at IS NULL` | Đã mở rồi thì không đụng nữa — **không bao giờ ghi đè** (§2.3) |
| 2 | `release_policy = 'scheduled'` | `'manual_open'` nghĩa là người quyết định, `'locked'` là cấm. Job **chỉ** tự động hoá đúng chính sách nói "theo lịch" |
| 3 | `session_date - SESSION_RELEASE_LEAD_MINUTES ≤ now()` | Tới giờ mở |
| 4 | `session_date + duration_minutes > now() - RELEASE_GRACE_HOURS` | Chốt chặn quá khứ, xem §2.4 |
| 5 | `lop_hoc.cohorts.status <> 'draft'` của lớp chứa buổi | Lớp nháp chưa tới lúc học (quản trị đưa về nháp qua `POST /v1/cohorts/:id/return-to-draft`) nên không buổi nào của nó tự mở. Vị từ nằm trong `WHERE` của chính câu `UPDATE` (`EXISTS` trên `lop_hoc.cohorts`) |

**`SESSION_RELEASE_LEAD_MINUTES = 60`, hằng số ở `@hnca/shared`** — KHÔNG còn là biến môi trường
(đóng nợ R-09, quyết định Panda 2026-09-09). Đây cũng chính là mốc `STARTING` của Dynamic Primary
Card (`SPEC-web-ui §4.2.1`), và `apps/web` import **đúng hằng số này** thay vì chép lại số 60.

> Trước 2026-09-09 đây là hợp đồng giữ bằng lời giữa hai file, và lời không giữ được gì: worker đọc
> env `RELEASE_LEAD_MINUTES` (đổi được lúc chạy) còn web chép cứng `60` lúc build. Prod set `45` thì
> worker mở buổi ở mốc 45 mà web vẫn hiện "BẮT ĐẦU SAU 45 PHÚT" kèm nút TẮT — **không test nào đỏ**.
> Gốc của nợ là **bất đối xứng** đó, nên cách đóng là xoá luôn chiều cấu hình runtime: một hằng số,
> hai bên import.
>
> ⚠️ **Nói cho đúng phạm vi:** cái bị xoá là lệch **trong cùng một bản mã** — hai bên không còn hai
> literal để rời nhau. Lệch **vẫn xảy ra được** theo đường khác: web và worker là **hai deployable
> độc lập**, nên đổi hằng số rồi chỉ deploy một app là hai container chạy hai giá trị. Rủi ro đã
> đổi dạng, từ "sai lặng lẽ vì ai đó quên sửa file thứ hai" (không quan sát được) thành "sai vì
> deploy thiếu một app" — **phát hiện được bằng cách đối chiếu revision/image tag của hai app, VỚI
> ĐIỀU KIỆN tag truy được về source version.** Hôm nay repo này **chưa** thiết lập bảo đảm đó, nên
> đừng coi nó là sẵn có. **Luật vận hành: đổi mốc mở buổi ⇒ deploy CẢ HAI
> `apps/web` và `apps/worker`, và xác nhận cả hai đã lên trước khi coi là xong.**

### 2.2. Ghi gì

**Một câu lệnh, theo TẬP — không lặp từng `id`.** Mọi vị từ nằm trong `WHERE`:

```sql
UPDATE lop_hoc.cohort_sessions
   SET released_at = now(),
       updated_at  = now()
 WHERE released_at IS NULL                        -- CAS, xem §2.3
   AND release_policy = 'scheduled'               -- allowlist, KHÔNG phải <> 'locked'
   AND session_date <= now() + make_interval(mins => $1::int)
   AND session_date + make_interval(mins => duration_minutes)
       > now() - make_interval(hours => $2::int)  -- chốt chặn quá khứ, §2.4
 RETURNING id, cohort_id, session_date
```

Vì sao theo tập chứ không `SELECT` rồi lặp `UPDATE` từng buổi: một câu lệnh là **một** đơn vị nguyên
tử, không có khoảng hở giữa đọc và ghi để instance khác chen vào (§2.3). `RETURNING` cho luôn danh
sách vừa mở để log — không phải đọc lại.

**`released_at = now()` của DATABASE, không phải `new Date()` của tiến trình.** Cùng lý do
`cohorts.repository.ts:551` đã chốt cho `is_released`: hai đồng hồ lệch nhau là buổi mở sớm/muộn mà
không ai truy được lý do. Job chạy trên container khác DB — giả định đồng hồ khớp là giả định sai.

### 2.3. Idempotent bằng CAS, không bằng "kiểm rồi ghi"

Điều kiện `released_at IS NULL` **phải nằm trong `WHERE` của chính câu `UPDATE`**, không phải một
`SELECT` trước đó rồi mới ghi.

> Bài học đã trả giá ba lần trong repo này (`mot-cau-ghi-khong-co-nghia-la-an-toan`): check-then-write
> **không khoá row**. Hai instance worker cùng tick sẽ cùng thấy `NULL` và cùng ghi.
> `affected === 0` là **kết quả bình thường** (instance khác vừa làm), không phải lỗi — không log ERROR.

Cộng thêm **advisory lock** như 4 cron hiện có (§3), nên chạy nhiều instance vẫn an toàn.

### 2.4. Buổi trong quá khứ — chốt chặn bắt buộc

Nếu job **ngưng chạy vài ngày rồi sống lại**, không có chốt chặn thì nó sẽ mở **hàng loạt buổi đã
qua** cùng lúc: lộ tên bài của toàn bộ giáo trình còn lại. Đó là đúng thứ `INV-RAG-001` sinh ra để
chặn — job không được tự phá.

> **`RELEASE_GRACE_HOURS` mặc định `24`.** Buổi kết thúc quá 24 giờ mà vẫn chưa mở ⇒ **KHÔNG tự mở**,
> ghi log mức `warn` kèm `session_id` và bỏ qua. Người thật quyết định (đó là lúc dùng phương án C).

`findMissedSessions` (nguồn của log `warn` và gauge này) chỉ báo buổi của lớp **chưa lưu trữ và không phải nháp**
(`lop_hoc.cohorts.status <> 'archived'` và `<> 'draft'`) và buổi **không bị huỷ** (`cohort_sessions.status <> 'cancelled'`):
lớp đã lưu trữ, lớp nháp và buổi đã huỷ không có gì để mở, báo chúng chỉ làm nhiễu cảnh báo thật.

### 2.5. Không gửi thông báo

Job này **không** ghi outbox, **không** bắn notification. Chỉ bật cột. Nhắc buổi học đã có đường
riêng (`TelegramSessionReminder`); thêm ở đây là hai nguồn nhắc, sẽ lệch nhau.

---

## 3. Chỗ lắp — theo đúng hình mẫu đã có, không phát minh

`apps/worker` đã có sẵn khuôn cron: `LEASE_RECLAIM_JOBS` (`config/constants.ts:130`) +
`startLeaseReclaimCron` (advisory lock **không chờ**, tick tự bắt lỗi) + `cron-liveness.ts`.
Job này **dùng lại đúng khuôn đó**.

| Thứ | Giá trị |
|---|---|
| Tên job | `session_release` |
| `lockId` | **9005** — bốn cái đang dùng 9001-9004 (`LEASE_RECLAIM_JOBS`) |
| `intervalMs` | **5 phút** (`5 * 60_000`) |
| File | `apps/worker/src/modules/curriculum/session-release.cron.ts` + `.repository.ts` |
| Đăng ký | `main.ts` bước 7, cạnh `startLeaseReclaimCron` |

**Chu kỳ 5 phút vs lead 60 phút:** sai số mở cửa tối đa 5 phút, tức sớm nhất 60 phút và muộn nhất
55 phút trước giờ học. Chấp nhận được, và **không** giảm chu kỳ xuống 1 phút để "chính xác hơn" —
đổi lại là 5× lượt đánh DB cho một việc mỗi tuần xảy ra một lần.

### 3.1. Liveness — bắt buộc, không phải tuỳ chọn

Đăng ký `session_release` vào `createCronLivenessCheck` **cùng lúc** với việc thêm cron. Bỏ qua bước
này là dựng lại đúng "đèn xanh giả" mà `cron-liveness.ts` viết ra để đóng: cron ngưng tick, poller
vẫn chạy, Kuma vẫn xanh, và **không ai biết cho tới khi học viên không vào được lớp**.

Cửa sổ chờ theo luật sẵn có: **3× chu kỳ** = 15 phút (`STALE_FACTOR = 3`, RULES §V9 "rộng hơn chu kỳ
đẩy, tối thiểu gấp đôi").

#### 3.1.1. Tín hiệu THỨ HAI: lỗi liên tiếp — thêm 2026-09-09 sau một sự cố thật

Bản đầu chỉ đo **"cron còn tick hay không"**, với lý do ghi thành văn trong `cron-liveness.ts`:
*"tick lỗi DB nhưng vẫn chạy → cron còn sống, và `checkDb` của heartbeat đã bắt vế DB rồi"*.

**Lý do đó SAI, và đã trả giá.** Ngày 09/09 phát hiện `session_release` ném
`permission denied for table cohort_sessions` ở **100% số nhịp** suốt nhiều ngày —
`hnca_worker_user` thiếu `UPDATE` (xem `KNOWN_ISSUES.md`). `checkDb` chỉ thăm dò kết nối nên nó
**thành công bình thường**; cron vẫn tick đều nên vế "còn tick" cũng xanh. Kết quả: Kuma xanh,
`/readyz` 200, Coolify "Running" — trong khi đúng cái job mở link buổi học không chạy nổi một lần.
Giả định *"vế đó đã có ai khác bắt rồi"* chỉ đúng cho lỗi **kết nối**, sai cho lỗi **phân quyền**
và cho mọi lỗi mà một câu `SELECT` thăm dò không chạm tới.

Nên liveness giờ đỏ vì **hai** lý do, báo riêng vì cách xử lý khác nhau:

| Tín hiệu | Nghĩa | Ngưỡng | Người trực phải làm gì |
|---|---|---|---|
| `stale` | Cron **đứng hình** — không tick nữa | im > `STALE_FACTOR` × chu kỳ | Scheduler chết; restart CÓ THỂ cứu |
| `failing` | Cron còn tick nhưng **nhịp nào cũng ném** | ≥ `FAILURE_STREAK_LIMIT` = 3 nhịp liên tiếp | Công việc bị chặn; **restart vô ích**, phải đọc `err` trong log |

**Vì sao ngưỡng là "N nhịp LIÊN TIẾP" chứ không phải "hễ lỗi là đỏ":** một tick lỗi thoáng qua, và
nhịp lỡ vì advisory lock, đều **không** phải sự cố (§10.1) — báo đỏ ở đó là cảnh báo giả, mà cảnh
báo giả làm người ta ngừng tin cảnh báo thật. Ba lối ra của một tick được xử lý ba kiểu:

| Lối ra | Chuỗi lỗi | Vì sao |
|---|---|---|
| Chạy được việc (qua cửa lock, SQL xong) | **reset 0** | Bằng chứng "khoẻ" thật sự |
| Ném lỗi | **+1** | Đúng thứ đang đếm |
| Lỡ nhịp vì advisory lock | **giữ nguyên** | Không mang thông tin gì về sức khoẻ |

⚠️ Vế thứ ba là chỗ bản đầu làm SAI (reviewer độc lập bắt cùng ngày): nó **reset**. Reset ở đó
**nuốt mất cảnh báo thật khi chạy nhiều replica** — quyền thắng lock luân phiên thì một job hỏng
vĩnh viễn sẽ không replica nào đạt nổi 3 nhịp liên tiếp, Kuma xanh mãi. Hôm nay `hnca-worker` chạy
một instance nên chưa cắn, nhưng đó là may chứ không phải thiết kế đúng.

#### 3.1.1.1. Diễn tập trên prod — ĐÃ LÀM 2026-09-09, đạt cả hai chiều

RULES §V9: *"monitor chưa diễn tập = chưa tồn tại"*. Ca giả được chọn là **dựng lại đúng sự cố
thật** vừa xảy ra — `REVOKE UPDATE ON lop_hoc.cohort_sessions FROM hnca_worker_user` rồi `GRANT`
lại (Panda duyệt 🔴). Tác động nghiệp vụ bằng không: prod đang 0 buổi học nên job không có gì để
mở dù có quyền hay không.

| Mốc | Quan sát |
|---|---|
| 12:36:26 | `REVOKE` — `has_table_privilege(...,'UPDATE')` = `false` |
| 12:39:29 · 12:44:29 · 12:49:29 | ba nhịp `permission denied for table cohort_sessions` |
| **12:50:29** | `[heartbeat] check thất bại, KHÔNG push` — `err: cron(s) lỗi liên tiếp … session_release (3 nhịp liên tiếp ném lỗi ≥ ngưỡng 3)` |
| **12:51** | **Telegram: `[hnca-worker] [🔴 Down] No heartbeat in the time window`** (về qua **2** bot: `LaLapine_HRBot` + `CI HNCA BOT`) |
| ~12:58 | `GRANT` lại — `has_table_privilege` = `true` |
| 12:59:29 | nhịp cron chạy được ⇒ chuỗi reset 0 |
| **13:00:31** | `[heartbeat] hồi phục — push Kuma lại thành công` |
| **13:00** | **Telegram: `[hnca-worker] [✅ Up] OK`** |

Ba điều phép đo này chứng minh mà test đơn KHÔNG chứng minh được:

1. **Ngưỡng đúng bằng 3, không phải 2 hay 4** — đo trên đồng hồ thật, không phải `mock.timers`.
2. **Cả dây thông từ đầu đến cuối**: lỗi SQL → chuỗi → heartbeat → Kuma → Telegram. Trước đây mỗi
   mắt xích đều "có", nhưng chưa ai nối thử.
3. **Chiều hồi phục tự động**, không cần ai bấm gì — quan trọng ngang chiều báo động, vì cảnh báo
   không tự tắt sẽ bị người trực học cách phớt lờ.

Độ trễ đo được: từ nhịp lỗi thứ ba tới tin Telegram là **~90 giây**; từ lúc khỏi tới tin hồi phục
là **~60 giây**. Tổng thời gian phát hiện xấu nhất kể từ lúc job bắt đầu hỏng: **~15 phút** (3 chu
kỳ cron) + ~90s.

⚠️ **Tín hiệu này CỐ Ý không nối vào `/readyz`.** `/readyz` đỏ làm Coolify restart container, mà
restart không chữa được lỗi phân quyền — chỉ tạo restart loop đúng lúc cần đọc log nhất (cùng tinh
thần Forbidden #18). Nó đi qua heartbeat → Kuma → Telegram: **báo cho người**, không kích hoạt máy
tự sửa thứ nó không sửa được.

---

## 4. Cấu hình

| Biến | Mặc định | Ràng buộc |
|---|---|---|
| ~~`RELEASE_LEAD_MINUTES`~~ | — | **ĐÃ BỎ 2026-09-09.** Thành hằng số `SESSION_RELEASE_LEAD_MINUTES` ở `@hnca/shared` — xem §2.1. Còn sót trên Coolify cũng vô hại: schema env là `z.object` không strict nên biến thừa bị bỏ qua, **nhưng nó không còn tác dụng gì** |
| `RELEASE_GRACE_HOURS` | `24` | §2.4 |
| `SESSION_RELEASE_ENABLED` | `true` | Cờ tắt khẩn cấp. Tắt ⇒ cron **không đăng ký**, log rõ một dòng lúc bootstrap — không đăng ký rồi im lặng không làm gì |

Thêm vào Zod schema env của worker (`config/env.ts`). **Thiếu biến ⇒ dùng mặc định**, không exit —
job này có mặc định an toàn, khác các biến kết nối.

---

## 5. Nghiệm thu — bằng chứng phải phân biệt được

> Luật của repo: "local xanh", lời khai của người viết, hay đỏ-do-compiler **đều không tính**
> (`dely-review-evidence-must-discriminate`). Mỗi mục dưới phải hỏng được vì đúng một lý do.

| # | Kiểm | Nằm ở đâu | Trạng thái |
|---|---|---|---|
| R-01 | Buổi `scheduled`, còn 59 phút, `released_at NULL` ⇒ **mở** | integration | ✅ |
| R-02 | Buổi còn **61 phút** ⇒ **không** mở | integration | ✅ |
| R-03 | `release_policy = 'locked'` ⇒ **không** mở | integration | ✅ |
| R-04 | `release_policy = 'manual_open'` ⇒ **không** mở | integration | ✅ |
| R-05 | `released_at` đã có ⇒ không ghi đè, `updated_at` cũng không đổi | integration | ✅ |
| R-05b | Chạy hai lần ⇒ lần hai không mở lại (idempotent) | integration | ✅ |
| R-06 | Kết thúc 25 giờ trước ⇒ không mở, **và bị `findMissedSessions` bắt** | integration | ✅ |
| R-06b | Kết thúc 23 giờ trước ⇒ **vẫn** mở (biên grace phải sai được) | integration | ✅ |
| R-06c | `duration_minutes` **tham gia** phép tính grace | integration | ✅ |
| R-07 | Hai connection song song ⇒ đúng **một** lần ghi | integration | ✅ |
| R-08 | `released_at` = `now()` **của DB**, chứng minh bằng `now()` **đóng băng trong transaction** | integration | ✅ (viết lại sau review vòng 1 — xem §5.3) |
| R-16 | `findMissedSessions` **bỏ qua** `release_policy='locked'` | integration | ✅ |
| R-17 | `findMissedSessions` **bỏ qua** `release_policy='manual_open'` | integration | ✅ |
| R-18 | `findMissedSessions` **bỏ qua** buổi đã mở (`released_at` khác NULL) | integration | ✅ |
| R-21 | `findMissedSessions` **bỏ qua** buổi của lớp `status='archived'` (đối chứng: lớp `in_progress` cùng điều kiện vẫn bị bắt), truy vấn chạy dưới role `hnca_worker_user` | integration | ✅ |
| R-22 | `findMissedSessions` **bỏ qua** buổi `status='cancelled'` (đối chứng: buổi `scheduled` cùng điều kiện vẫn bị bắt) | integration | ✅ |
| R-24 | `releaseDueSessions` **không mở** buổi của lớp `status='draft'` (đối chứng: lớp `enrollment_open` và `in_progress` cùng điều kiện vẫn được mở), chạy dưới role `hnca_worker_user`; R-24b: lớp trở lại `enrollment_open` thì buổi tới hạn được mở ở nhịp sau | integration | ✅ |
| R-25 | `findMissedSessions` **bỏ qua** buổi của lớp `status='draft'` (đối chứng: lớp `in_progress` cùng điều kiện vẫn bị bắt), dưới role `hnca_worker_user` | integration | ✅ |
| R-11 | tick chạy ngay lúc bootstrap | unit | ✅ |
| R-12 | Mất advisory lock ⇒ bỏ nhịp **im lặng**, không ghi | unit | ✅ |
| R-13 | Lỗi DB ⇒ nuốt, log error, cron **vẫn tick** nhịp sau | unit | ✅ |
| R-14 | `lastTickAt` đóng dấu trong `finally` — kể cả nhịp **lỗi** và nhịp **mất lock** | unit | ✅ |
| R-15 | Buổi quá grace ⇒ log `warn` + gauge, không im lặng | unit | ✅ |
| **R-09** | Mốc mở buổi = mốc `STARTING` của UI, đọc **cùng một hằng số** | cấu trúc | ✅ **ĐÓNG 2026-09-09** |
| **R-10** | Cron có trong liveness; ngưng tick ⇒ health đỏ trong ≤15 phút | đo trên prod | 🟡 **NỬA ĐẦU ĐẠT** |
| **R-19** | Cron còn tick nhưng ≥3 nhịp CHẠY ĐƯỢC đều lỗi ⇒ heartbeat KHÔNG push (Kuma đỏ); lỗi lẻ ⇒ xanh; nhịp lỡ vì lock KHÔNG xoá lịch sử lỗi (ca nhiều replica) | unit + mutation + **diễn tập prod** | ✅ **2026-09-09** (§3.1.1, §3.1.1.1) |
| **R-20** | Mọi câu trả lời CÓ THÂN JSON của `/healthz` + `/readyz` — 200, cả **4** nhánh 503, và nhánh 500 của handler — mang `commit` của bản đang chạy (404 không thân, cố ý trừ ra) | unit + docker build thật | ✅ **2026-09-09** |

### 5.1. R-09 đã đóng · R-10 còn nửa sau — nói rõ thay vì đánh dấu xanh

**R-09 — ĐÃ ĐÓNG 2026-09-09.** (Lịch sử: 2026-09-08 chuyển từ "chưa làm được" thành nợ thật, khi
`apps/web` lên prod và số `60` bị chép sang `apps/web/lib/jit-engine.ts` — comment ghi "HỢP ĐỒNG với
worker" mà không cơ chế nào giữ.)

Cách đóng — **đường C, Panda chốt 2026-09-09**: bỏ hẳn khả năng cấu hình lúc chạy. Env
`RELEASE_LEAD_MINUTES` bị xoá khỏi schema worker; mốc thành hằng số `SESSION_RELEASE_LEAD_MINUTES`
trong `@hnca/shared`, `apps/worker/src/main.ts` và `apps/web/lib/jit-engine.ts` cùng import.

Vì sao không phải hai đường kia:

- **Gom hằng số chung mà vẫn giữ env** chỉ khoá được *giá trị mặc định*, không khoá *giá trị đang
  chạy* — prod set `45` thì web đã build với `60` vẫn sai. Không chữa được gốc.
- **Web đọc mốc từ API lúc chạy** đóng dứt điểm nhưng là đổi kiến trúc: thêm endpoint config, thêm
  một lời gọi mạng vào đường render, và ca API chết lại đẻ ra hằng số fallback thứ hai.

**Bằng chứng chính là CẤU TRÚC, không phải test** — và đó là điểm mạnh, không phải chỗ thiếu: trên
đường chạy thật (`apps/worker/src/main.ts` và `apps/web/lib/jit-engine.ts`) chỉ còn **một** nguồn
cho mốc này, `packages/shared/src/session-timing.ts`. Một test so hai hằng số chỉ có nghĩa khi tồn
tại hai hằng số.

Điều này đóng **lệch trong cùng một bản mã**, và chỉ thế thôi — **không** đóng lệch phiên bản
deploy (xem cảnh báo ở §2.1). Đừng đọc mục này thành "hết đường lệch".

> **Nói cho chính xác — repo VẪN còn literal `60` ở chỗ khác, và đó là đúng:** fixture test
> (`session-release.cron.spec.ts`, `session-release.repository.integration.spec.ts`:
> `PARAMS = { leadMinutes: 60, ... }`) tự ghim đầu vào của nó. Test repository kiểm *hành vi khi
> lead là X*, không kiểm *giá trị sản xuất bằng bao nhiêu* — buộc nó import hằng số sản xuất sẽ
> làm test tự đổi theo thứ nó đang canh, đúng loại test không phân biệt được. Chúng KHÔNG phải bản
> sao còn sót; đường chạy thật không đọc chúng.

**Phép đo phân biệt được đã chạy (2026-09-09), không phải suy luận:** đổi hằng số chung `60 → 45`,
rebuild `@hnca/shared` ⇒ đúng **hai** test web đỏ (`W-20b` "còn 59 phút", `W-20d` "đúng mốc 60
phút") và **chỉ** hai test đó; hoàn nguyên ⇒ xanh lại. Đây là bằng chứng `apps/web` thật sự đọc
hằng số chung chứ không phải giữ một bản sao đã inline. Cộng thêm `docker build` thật cho
`apps/web/Dockerfile` + container chạy trả 200 ở `/lop-cua-toi/:id` (route dùng `jit-engine`) —
cần thiết vì CI **không** canh web.

> Đo lúc đóng: `apps/web` **không có job nào trong CI** (`.github/workflows/ci.yml` chỉ có
> `api · bot · ingestion · worker · zalo-bot · notify`). Nên mọi phương án dựa vào "test canh lệch
> đặt ở web" đều là đèn xanh giả — test đó không ai chạy. Đây là lý do kỹ thuật khiến đường C thắng
> chứ không chỉ vì rẻ. **Khoảng trống CI này vẫn còn, là nợ riêng chưa đóng.**

> Cái giá đã chấp nhận: `apps/web` giờ phụ thuộc `@hnca/shared`, nên `apps/web/Dockerfile` phải
> `COPY packages/shared` và `pnpm --filter @hnca/shared build` trước `next build` (Panda duyệt 🔴
> 2026-09-09). Và **đổi mốc mở buổi từ nay phải deploy lại cả hai app.**

**R-10 — NỬA ĐẦU ĐÃ ĐẠT bằng phép đo trên prod, 2026-09-08.**

Nửa đầu — *cron có thật sự tick trên prod, và liveness có thật sự nối vào heartbeat*:

Phép đo phân biệt được, không phải "nhìn thấy xanh". Heartbeat chạy mỗi **60 giây** và **chỉ push
Kuma khi `cronsLiveness()` ok**; khi stale nó log đích danh `cron(s) ngưng tick: <tên job>`
(`heartbeat.ts`). Vậy nếu `session_release` chỉ chạy đúng cú `void tick()` lúc bootstrap rồi
`setInterval` chết, thì tại mốc bootstrap + 15 phút heartbeat **bắt buộc** phải log dòng đó.

| Đo | Kết quả |
|---|---|
| Worker `hnca-worker` | chạy liên tục `23:56:28Z` → `00:14:07Z`, `RestartCount=0` |
| bootstrap 7/8 | `cronCount:5`, `sessionRelease:true` |
| Heartbeat lỗi trong **toàn bộ** 17 phút | **1 dòng duy nhất** lúc `23:58:29Z`, nội dung `push Kuma trả 503` — lỗi phía Kuma, **không phải** `ngưng tick`; hồi phục `23:59:29Z` |
| Từ `23:59:29Z` → `00:14:07Z` (~14 nhịp heartbeat, đã vượt mốc `00:11:28Z`) | **0 dòng lỗi** ⇒ liveness ok liên tục |

⇒ `session_release` **đang tick đều**, và mảng `cronHandles` → `createCronLivenessCheck` →
heartbeat là một dây nối chạy thật, không còn chỉ là "đọc code".

⚠️ Thứ phép đo này **KHÔNG** chứng minh: hai metric `hnca_worker_sessions_released_total` và
`..._release_missed` đều hiện `0` — nhưng `prom-client` tạo Counter là hiện `0` ngay khi module
được nạp, **chưa cần tick lần nào**. Metric có mặt chỉ chứng minh module đã nạp. Đừng trích dẫn
chúng làm bằng chứng cron chạy.

Nửa sau — *cắt tín hiệu thì cảnh báo có kêu không, nối lại có hồi phục không*:

### Diễn tập 2026-09-08 02:39-02:41Z — Panda duyệt trực tiếp, đã chạy trên prod

Cắt bằng cách **dừng hẳn container `hnca-worker`** (phương án A của
`CHECKPOINT-2026-09-08-dien-tap-canh-bao-session-release.md` §3.1).

| Mốc | Giờ (UTC) | Ghi chú |
|---|---|---|
| Nhịp heartbeat cuối cùng | `02:38:42.558` | đẩy đều đúng 60s trước đó |
| `docker stop hnca-worker` | `02:39:36` | |
| **Kuma monitor #14 → DOWN** | `02:40:43.559` | `msg="No heartbeat in the time window"`, `important=1` |
| `docker start` | `02:40:56` | |
| **Kuma → UP** | `02:40:58.176` | `important=1` |

**Từ nhịp cuối tới DOWN = 121 giây**, khớp đúng cửa sổ 120s của monitor #14
(`interval=120`, `maxretries=0` ⇒ Down ngay, không nhịp ân hạn). Hồi phục sau **2 giây** vì
`startHeartbeat` gọi `void tick()` ngay lúc bootstrap thay vì đợi hết chu kỳ đầu.
Cả hai chuyển trạng thái đều `important=1`, và monitor #14 CÓ gắn notification `VPS Alert`
(telegram, `active=1`) qua `monitor_notification`.

### ✅ TIN BÁO CÓ TỚI — diễn tập ĐẠT (sau 3 lần đo)

Lần đo đầu (`02:40`) Panda **không thấy tin**, nên phải đo thêm hai lần nữa mới chốt được. Ghi
lại cả ba, gồm cả giả thuyết SAI, vì quá trình mới là thứ dùng lại được:

| Lần | Cửa sổ Down | Kênh gắn | Tin nhận được |
|---|---|---|---|
| 1 · `02:40:43` → `02:40:58` | **15 giây** | chỉ `VPS Alert` | **không thấy** |
| 2 · `04:01:54` → `04:04:01` | **127 giây** | `VPS Alert` + `ci_hnca_bot` | **đủ 4 tin** |
| 3 · `04:29:02` → `04:29:08` | **6 giây** | cả hai | **đủ 4 tin** |

**Giả thuyết đã bị bác bằng đo, không bằng lý luận.** Sau lần 1, nghi ngờ hàng đầu là *"cửa sổ
Down quá ngắn nên tin bị nuốt"* — nghe hợp lý, và là khác biệt duy nhất còn lại sau khi đã loại
mọi thứ khác. Lần 3 dựng lại cửa sổ **còn ngắn hơn** (6 giây) và **tin vẫn tới đủ** ⇒ giả thuyết
sai. Ca lần 1 **không tái hiện được**; không có bằng chứng nào cho một lỗi cơ chế, nên KHÔNG ghi
thành lỗi.

> Đây đúng loại bẫy `.ai/` đã ghi ở `gia-thuyet-ke-thua-phai-kiem-lai`: một giả thuyết nghe rất
> hợp lý và không bị dữ kiện nào mâu thuẫn, nhưng vẫn sai. Kiểm nó rẻ (một lần tắt/bật ~3 phút)
> nên phải kiểm, đừng chép thẳng vào tài liệu như kết luận.

**Đã loại trừ trong quá trình (đo, không suy luận):** binding có thật · bảng `maintenance` rỗng ·
dump toàn bộ cột hai monitor chỉ khác `id`/`name`/`created_date`/`push_token` · cặp Down/Up là sự
kiện `important` duy nhất trong khoảng đó · Kuma **im lặng ở cả ca đã tới lẫn ca không thấy**, nên
im lặng không phân biệt được gì.

**Phát hiện phụ có giá trị riêng:** log Kuma có **~25 dòng** `Cannot send notification to VPS
Alert` trong 10 ngày (29/08 → 05/09), tất cả đều là `connect ETIMEDOUT 149.154.166.110:443` —
cùng họ với lỗi bắt tay `github.com:443` đã ghi ở `KNOWN_ISSUES`. DNS chỉ trả **đúng một IP** đó
nên không có đường vòng, và **mọi bot Telegram đều đi chung đường** ⇒ thêm bot thứ hai KHÔNG
chống được nguyên nhân này. Muốn dự phòng thật phải khác đường truyền (lớp canh ngoài
`panda-os/tools/vps-heartbeat/`). Panda quyết: **chấp nhận, không xử lý bây giờ.**

**Đã lắp thêm kênh** `HNCA Alert (ci_hnca_bot)`, gắn vào 6 monitor hnca (`#5, #10, #14, #15, #17,
#18`), giữ nguyên `VPS Alert` bên cạnh — hai kênh cùng một sự kiện thì lần sau biết ngay kênh nào
rớt. Đó chính là cách lần 2 và lần 3 chứng minh được.

### ⚠️ Diễn tập này chứng minh CÁI GÌ — và KHÔNG chứng minh cái gì

**Chứng minh:** chuỗi *mất heartbeat → Kuma DOWN → notification*, và *nối lại → UP → notification
hồi phục*, có thật và đúng thời gian. Đây là thứ cứu được ca worker crash/OOM.

**KHÔNG chứng minh cron-liveness.** Dừng cả tiến trình thì heartbeat ngừng push **vì process chết**,
bất kể `createCronLivenessCheck` đúng hay sai — kể cả khi nó soi một mảng rỗng. Nói cách khác phép
đo này **không phân biệt được** bản đúng với bản hỏng ở đúng chỗ R-10 quan tâm: *cron ngưng tick
trong khi worker vẫn sống*.

**Và không có cách nào cắt đúng chỗ đó từ bên ngoài.** `lastTickAt` đóng dấu trong `finally`, nên
tick lỗi DB hay bỏ lỡ nhịp vì advisory lock đều VẪN đóng dấu (chủ ý, `cron-liveness.ts`). Không có
đòn bẩy nào ngoài tiến trình làm cron ngưng tick mà process còn sống.

⇒ **R-10 vẫn 🟡, không xanh.** Còn thiếu một test tự động chạy qua bootstrap thật, xác nhận
`session_release` CÓ nằm trong mảng mà `createCronLivenessCheck` đọc, và heartbeat từ chối push khi
nó stale. Cản trở: `main.ts` là một hàm `main()` liền khối, không tách được để test — muốn đóng
phải tách một hàm dựng `cronHandles` ra khỏi `main()`. Đó là thay đổi code, không phải diễn tập.

### Phát hiện phụ — push thành công vẫn bị client coi là thất bại

`02:40:58.176` Kuma **ĐÃ ghi nhận** nhịp đẩy, nhưng worker log
`[heartbeat] check thất bại ... The operation was aborted due to timeout` lúc `02:41:02`, rồi
`hồi phục` ở nhịp sau. Tức request tới nơi, còn client bỏ cuộc khi chờ phản hồi (~4s).

Cùng họ với `push Kuma trả 503` quan sát được lúc `2026-09-07 23:58:29Z`. Cả hai đều là Kuma
chậm/chập ở lớp trước nó (push đi qua Cloudflare Access — `CF_ACCESS_CLIENT_ID/SECRET`).

**Không nguy hiểm** theo chiều đang thấy: Kuma nhận được nhịp nên không Down giả; chỉ thừa một
dòng `error` + một dòng `hồi phục`. Chiều nguy hiểm là chiều ngược lại (worker tưởng OK mà Kuma
không nhận) — **chưa quan sát thấy**. Ghi lại vì nếu dòng `check thất bại` xuất hiện dày lên thì
đó là tín hiệu Kuma/Cloudflare đang xấu đi, không phải worker hỏng.

### 5.2. Mutation test — đã chạy, và đã xem test NÀO đỏ

Đỏ chung chung không chứng minh gì (`mutation-do-khong-chung-minh-chot-cua-minh`). Ba mutation dưới
đây chạy thật 07/09, mỗi cái giết **đúng** nhóm test canh nó:

| Gỡ chốt | Test đỏ | Kết luận |
|---|---|---|
| `release_policy = 'scheduled'` → `<> 'locked'` (trong `releaseDueSessions`) | **chỉ R-04** | allowlist được canh đúng chỗ |
| Bỏ `AND released_at IS NULL` khỏi `WHERE` của `UPDATE` | **R-05 · R-05b · R-07** | CAS được canh bởi cả idempotency lẫn đua |
| Bỏ `duration_minutes` khỏi phép tính grace | **R-06b · R-06c** | biên grace được canh, không phải tình cờ |
| `SET released_at = now()` → `$3::timestamptz` với `new Date()` của Node | **chỉ R-08** | đồng hồ DB được canh — xem §5.3 |
| `release_policy = 'scheduled'` → `<> 'locked'` (trong `findMissedSessions`) | **chỉ R-17** | cảnh báo không kêu nhầm cho `manual_open` |
| Bỏ `released_at IS NULL` khỏi `findMissedSessions` | **chỉ R-18** | gauge không đếm cả buổi đã mở |
| Bỏ `c.status <> 'archived'` khỏi `findMissedSessions` | **chỉ R-21** | cảnh báo không kêu cho lớp đã lưu trữ |
| Bỏ `s.status <> 'cancelled'` khỏi `findMissedSessions` | **chỉ R-22** | cảnh báo không kêu cho buổi đã huỷ |
| Bỏ `EXISTS (… c.status <> 'draft')` khỏi `releaseDueSessions` | **R-24 · R-24b** | lớp nháp không bị mở buổi |
| Bỏ `c.status <> 'draft'` khỏi `findMissedSessions` | **chỉ R-25** | cảnh báo không kêu cho lớp nháp |

Không mutation nào làm đỏ **toàn bộ** suite — nghĩa là các test đang canh những thứ **khác nhau**,
không phải cùng nhau canh một thứ.

### 5.3. R-08 phải viết lại — bản đầu KHÔNG phân biệt được (review độc lập bắt, vòng 1)

Bản đầu so `released_at` với hai lần `SELECT now()` bao quanh lời gọi. Reviewer chỉ ra: **cách đó
không chứng minh gì.** DB và worker chạy cùng máy nên `new Date()` của Node cũng rơi gọn vào khoảng
đó — mutate sang giờ tiến trình thì test **vẫn xanh**. Đánh dấu ✅ cho nó là **overclaim**, đúng loại
lỗi `mutation-do-khong-chung-minh-chot-cua-minh` cảnh báo.

**Cách phân biệt thật:** `now()` của Postgres là `transaction_timestamp()` — **đóng băng** tại thời
điểm mở transaction, còn `Date.now()` thì chạy tiếp. Đo trực tiếp trên DB test:

```
BEGIN;  now() = 17:30:05.516   clock_timestamp() = 17:30:05.532
        pg_sleep(1.2)
        now() = 17:30:05.516   clock_timestamp() = 17:30:06.735   ← now() đứng yên
```

Nên test mở transaction, **ngủ 1.5 giây ở phía Node**, rồi mới gọi `releaseDueSessions`:

- dùng `now()` của DB ⇒ `released_at` **trùng** mốc mở transaction (sớm hơn hiện tại ~1.5s);
- dùng giờ tiến trình ⇒ `released_at` ≈ giờ hiện tại (muộn hơn ~1.5s).

Hai kết quả cách nhau 1.5 giây — **không thể trùng nhau kể cả khi hai đồng hồ đồng bộ tuyệt đối**.
Đã xác nhận bằng mutation M4 ở §5.2: đổi sang `new Date()` giết **đúng R-08**, không giết test nào khác.

### 5.4. `findMissedSessions` cần test ÂM (cùng review vòng 1)

Bản đầu chỉ có test **dương** (R-06 tìm thấy buổi quá hạn) và một test biên (R-06b). Reviewer chỉ ra
hệ quả: đổi allowlist thành `<> 'locked'`, hoặc bỏ `released_at IS NULL` trong hàm này, **không test
nào chết** — và cái hỏng không phải mất dữ liệu mà là **log `warn` + gauge BÁO GIẢ**. Cảnh báo sai
làm người ta ngừng tin cảnh báo thật, nên nó đắt hơn vẻ ngoài.

R-16/R-17/R-18 đóng lỗ đó, và mutation M5/M6 xác nhận mỗi cái giết đúng một test.

---

## 6. Diễn tập trước 14/09 — chưa diễn tập = chưa tồn tại

Job này chỉ chứng minh được bằng một buổi học thật. **Không** đợi 20:00 ngày 14/09 để biết nó chạy.

1. Trên **bản sao DB** (không phải prod): đặt `session_date` của một buổi lùi về `now() + 30 phút`,
   chạy worker, xác nhận `released_at` được ghi và R-03 bắt đầu trả `meeting_url`.
2. Xác nhận web hiện đúng trạng thái `STARTING` **có nút bật** (`SPEC-web-ui §4.2.2`).
3. Cắt cron (kill tick) ⇒ **phải** nhận cảnh báo trong 15 phút; nối lại ⇒ **phải** nhận tin hồi phục.

**Bước 3 bắt buộc.** RULES §V9: monitor chưa diễn tập thì coi như không có.

---

## 7. Cố ý KHÔNG làm trong spec này

1. **`cohort_sessions.status` (`live`/`completed`).** Cũng là cột không ai ghi, nhưng UI đã suy
   trạng thái từ `session_date + duration_minutes` ở client (`SPEC-web-ui §4.2.1`), nên **không
   chặn 14/09**. Cần spec riêng — và phải trả lời trước: ai là nguồn sự thật cho "buổi đã xong",
   cột `status` hay điểm danh?
2. **Phương án C — màn staff bấm mở tay.** Panda chốt làm sau. Ghi `ROADMAP.md`.
3. **Đóng buổi (`released_at` → `NULL`).** Chưa có yêu cầu. Nếu cần thì đó là hành động của người,
   không phải của cron.
4. **Thông báo khi mở buổi.** §2.5.
