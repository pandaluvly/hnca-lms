# db/migrations — quyền cho bảng mới

Mọi bảng mới trong 4 schema nghiệp vụ (`he_thong`, `lop_hoc`, `dang_ky`, `ho_tro`) phải tự
`GRANT` tường minh `SELECT, INSERT, UPDATE` cho `hnca_api_user` NGAY trong migration tạo bảng
(bọc `DO $$ ... IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') ... $$`, cùng
khuôn migration 017/018) — KHÔNG dựa vào default privileges để bảng tự có quyền.

Cần `DELETE` trên bảng mới thì phải nêu lý do (code ghi xoá thật ở đâu) và thêm đúng tên bảng
vào `DELETE_ALLOWLIST` trong `tests/invariants/lib/db-delete-allowlists.mjs` (module dùng chung
bởi `db-least-privilege.test.mjs`, canh QUYỀN, và `code-delete-allowlist.test.mjs`, canh CODE) —
thiếu bước này thì L3 tự đỏ ngay, đúng chủ đích. `TRUNCATE` không được cấp cho `hnca_api_user`
trong bất kỳ trường hợp nào.

Role tạo tay ngoài migration (không qua `db/run-migrations.mjs`) — mọi câu `GRANT`/`REVOKE`
trong migration phải bọc guard `IF EXISTS` ở trên để chạy được trên môi trường chưa có role.

## Hai giới hạn thật của luật trên — đọc trước khi tin nó chặn được mọi thứ

1. **"GRANT tường minh trong migration" không phải cổng CI có thể tự đỏ nếu quên.** Cả job `api`
   lẫn job `rao-cung` (`.github/workflows/ci.yml`) chạy `db/grants/hnca_api_user.ci-baseline.sql`
   ngay sau `db/run-migrations.mjs`, và file đó `GRANT SELECT, INSERT, UPDATE ON ALL TABLES` —
   một GRANT bao trùm CHE MẤT việc một migration quên tự khai GRANT cho bảng nó vừa tạo. Đây là
   quy ước để đọc migration cho rõ ràng và để bảng luôn có quyền đúng NGAY CẢ KHI chạy tay từng
   file migration lẻ (không qua CI), chứ không phải một cổng có thể bắt việc quên.
2. **L3 (`db-least-privilege.test.mjs`) đọc quyền của DB nó ĐANG kết nối — luôn là DB test của
   CI, KHÔNG BAO GIỜ là production.** Một `GRANT DELETE`/`GRANT TRUNCATE` cấp TAY trên production
   (ngoài đường migration/CI, ví dụ chạy `psql` trực tiếp trong lúc khắc phục sự cố) hoàn toàn vô
   hình với rào này. Nguồn sự thật cho quyền THẬT trên production là chính production, không có
   gì trong repo tự động đối chiếu hai bên (khác `scripts/check-db-grants.mjs`, vốn có chế độ
   `--against-db` cho `hnca_worker_user` — `hnca_api_user` chưa có tương đương).

## Migration 024 — chạy lại sau mỗi lần cấp quyền rộng

`024_zalo_t3b.sql` REVOKE quyền đọc của `hnca_worker_user` trên bốn đối tượng Zalo và chỉ cho
`hnca_api_user` SELECT/INSERT trên `he_thong.zalo_link_phone_attempts`. Bảng đó không có UPDATE/DELETE
cho ai ngoài owner. Cả hai job CI `api` và `rao-cung` tạo `hnca_worker_user`, cấp USAGE trên bốn
schema và `GRANT ALL` trên mọi bảng/sequence, rồi cấp baseline cho `hnca_api_user`; sau đó chạy lại
010, 014 và 024 theo thứ tự. Test `db-zalo-024` đòi worker có USAGE trên schema `he_thong`, nên job
nào chạy test đó phải tạo role này như trên.

## Migration 025 — chạy lại sau migration 024

`025_assistant_turns.sql` tạo `he_thong.assistant_turns` (lịch sử hội thoại của học viên) và hàm
`he_thong.xoa_lich_su_tro_ly_qua_han()`. `hnca_api_user` chỉ có SELECT/INSERT/DELETE (không UPDATE —
dòng `GRANT SELECT, INSERT, UPDATE ON ALL TABLES` của baseline cấp thừa UPDATE, migration REVOKE lại).
`hnca_worker_user` không có quyền nào trên bảng, chỉ `EXECUTE` hàm quét; `hnca_zalobot_user` không có gì. Không role nào có quyền trên sequence identity `assistant_turns_id_seq` (INSERT identity không cần), migration REVOKE nó cả sau `GRANT ALL ON ALL SEQUENCES` của CI.
Cả hai job CI `api` và `rao-cung` chạy lại 025 sau 024 để REVOKE có việc thật để làm.

## Migration 026 — chạy lại sau mọi over-grant CI

`026_zalo_staff_groups.sql` tạo bảng nhóm nội bộ và view `v_zalo_seen_groups`, đồng thời mở rộng
`assistant_turns` với luồng `noi_bo`. API chỉ SELECT view và không có quyền trên
`zalo_inbox_events`; worker và zalo-bot không có quyền trên bảng/view nhóm nội bộ. Cả hai job CI
phải chạy lại 026 sau baseline và sau mọi grant rộng để các REVOKE vẫn được kiểm thật.

## Migration 035 — chạy lại sau 025/026/028

`035_assistant_turns_giang_vien.sql` thêm luồng `giang_vien` (`kenh = 'web_staff'`) cho `assistant_turns`.
025, 026 và 028 dựng lại CHECK của bảng này và hàm `xoa_lich_su_tro_ly_qua_han` theo bản trước 035 ⇒ chạy
lại bất kỳ file nào trong ba file đó thì phải chạy lại 035 sau cùng, nếu không mọi lượt hỏi Bé Thông của
giảng viên trên web vi phạm `assistant_turns_kenh_check` và trả 500. Cả ba chỗ chạy lại quyền trong CI
kết thúc bằng 035.

## Migration 027 — chạy lại sau mọi over-grant CI

`027_assistant_agy_daily.sql` tạo bộ đếm ngày cho số câu Bé Thông gửi qua agy. API chỉ có
SELECT/INSERT/UPDATE để tăng nguyên tử, không có DELETE; worker và zalo-bot không có quyền. Cả
hai job CI chạy lại 027 sau baseline và sau grant rộng để ma trận quyền này được kiểm thật.

## Migration 029 — tệp đính kèm của Bé Thông

`029_assistant_turn_attachments.sql` thêm ba cột metadata R2 vào lượt `hoc_vien`, giữ text 1–8000
trừ trường hợp tệp hợp lệ với text rỗng, và cấp worker hai hàm `SECURITY DEFINER`: liệt kê key quá
90 ngày và chỉ null metadata của key R2 đã xoá thành công.

## Migration 041 — hộp nhận đơn website

`041_website_order_inbox.sql` tạo `dang_ky.website_order_inbox`: mỗi đơn đã thanh toán website đối
tác gửi sang là một dòng, `ma_don_hang` duy nhất, `payload` giữ nguyên mọi trường. `trang_thai` ∈
`received|processed|needs_review`; `ly_do_review` có khi và chỉ khi `needs_review`. API có
SELECT/INSERT/UPDATE, không DELETE — trùng đúng bộ quyền baseline cấp, nên CI không cần chạy lại 041
sau baseline. Test L3: `tests/invariants/db-website-order-inbox-041.test.mjs`.

## Migration 045 — đơn website cần xử lý

`045_website_order_inbox_review.sql` thêm vào `dang_ky.website_order_inbox` cột sinh `ma_lop` (từ
`payload`), `staff_notified_at`, `staff_alert_attempted_at`, `resolved_at`, `resolved_by`, `ghi_chu_xu_ly` và trạng thái
`resolved` (`resolved` ⇔ có người xử lý, thời điểm và ghi chú có chữ ≤ 1000 ký tự; `ly_do_review` giữ
cho cả `needs_review` lẫn `resolved`). `hnca_api_user` không đổi. `hnca_zalobot_user` được USAGE
schema `dang_ky`, SELECT theo cột (`id, ma_don_hang, ma_lop, trang_thai, ly_do_review,
staff_notified_at, staff_alert_attempted_at`), UPDATE chỉ `staff_notified_at` và
`staff_alert_attempted_at`, và SELECT `zalo_chat_id, removed_at` trên
`he_thong.zalo_staff_groups` — không đọc `payload`. Chạy lại 026 (`REVOKE ALL` bảng nhóm nội bộ khỏi
zalo-bot) sẽ thu cả quyền theo cột của 045 ⇒ chạy lại 045 sau 026. CI không tạo
`hnca_zalobot_user`; test L3 `tests/invariants/db-website-order-inbox-review-045.test.mjs` tự tạo role
tạm để kiểm quyền.

## Migration 050 — zalo-bot đọc `received_at` của hộp tin đến

`050_zalo_inbox_received_at_zalobot.sql` cấp thêm cho `hnca_zalobot_user` SELECT cột `received_at` trên
`he_thong.zalo_inbox_events`, để monitor "Zalo im lặng" (`apps/zalo-bot/src/inbound-silence.ts`) đọc được
thời điểm tin cuối. Cột nội dung vẫn không đọc được. Chạy lại 014 (`REVOKE ALL` bảng này khỏi zalo-bot)
sẽ thu quyền của 050 ⇒ chạy lại 050 sau 014. Phải chạy 050 trên PROD TRƯỚC khi deploy zalo-bot có
`KUMA_ZALO_INBOUND_PUSH_URL`; thiếu quyền thì mỗi nhịp log `inbound_kuma_push_failed` và Kuma đỏ.

## Migration 051 — cờ hỏi Bé Thông theo lớp + chặn hạn nộp trước giờ buổi

`051_cohort_hoi_be_thong_va_chk_han_nop.sql` thêm `lop_hoc.cohorts.cho_phep_hoi_be_thong BOOLEAN NOT NULL
DEFAULT TRUE` (lớp có sẵn giữ hành vi cũ) và CHECK `chk_cohort_sessions_deadline_after_start`
(`assignment_deadline IS NULL OR assignment_deadline >= session_date`). CHECK thêm `NOT VALID`, chỉ
`VALIDATE` khi không còn dòng vi phạm; còn dòng vi phạm thì giữ `NOT VALID` (vẫn chặn mọi ghi mới) và
migration không tự sửa dữ liệu. `hnca_zalobot_user` được `USAGE` schema `lop_hoc` và `SELECT (id,
cho_phep_hoi_be_thong)` trên `lop_hoc.cohorts`. Test L3: `tests/invariants/db-cohort-hoi-be-thong-051.test.mjs`.
Chạy 051 trên PROD TRƯỚC khi deploy api/worker có schema-guard cột này.

## Migration 052 — chốt "đã báo Bé Thông tạm dừng hỏi đáp"

`052_be_thong_tat_hoi_da_bao.sql` tạo `he_thong.be_thong_tat_hoi_da_bao (kenh, khoa, bao_luc)`, khoá
chính `(kenh, khoa)`; `kenh` chỉ nhận `zalo_1_1` (khoá `user_id`) hoặc `zalo_nhom` (khoá `zalo_chat_id`).
API giành chỗ báo bằng một câu `INSERT ... ON CONFLICT DO UPDATE ... WHERE <mốc> RETURNING` (1-1: 24 giờ
cuộn; nhóm: ngày lịch giờ VN). Không lưu nội dung tin nhắn. `hnca_api_user` được `SELECT, INSERT, UPDATE`;
worker và zalo-bot không có quyền. Test L3: `tests/invariants/db-be-thong-tat-hoi-052.test.mjs`. Chạy 052
trên PROD TRƯỚC khi deploy api; thiếu bảng thì API log `assistant_disabled_claim_failed` và im lặng thay
vì báo.

## Migration 054 — nhắc lịch Zalo trước giờ học

`054_session_reminders.sql` tạo `he_thong.zalo_session_reminders`, khoá duy nhất theo
`(session_id, session_date_at_send, zalo_chat_id)` để mỗi nhóm hoặc chat riêng chỉ được claim một lần
cho đúng giờ buổi học. Dòng được claim trước khi gọi Zalo, sau đó chuyển `sent` hoặc `failed`; lỗi không
tự retry. Migration cũng thêm `session_reminder` vào CHECK `zalo_outbound_messages.loai` và cấp đúng
quyền đọc dữ liệu lịch/lớp/liên kết cùng INSERT/UPDATE reminder cho `hnca_zalobot_user`. Chạy 054 trên
PROD trước khi deploy `apps/zalo-bot`; thiếu bảng hoặc quyền làm nhịp nhắc lịch báo lỗi và không gửi.

## Migration 055 — cảm ơn sau khoá, khảo sát cuối khoá, đồng ý nhận tin

`055_cam_on_khao_sat.sql` thêm `dong_y_nhan_tin` vào enrollment (backfill chỉ JSON boolean `true` từ đơn website),
seed form khảo sát `khao-sat-cuoi-khoa-co-ban`/`v1`, cho phép `student_choice` và `rating_5_per_session`, tạo
`khao_sat_lien_he` tách câu liên hệ/trích dẫn khỏi câu trả lời khảo sát, và tạo hàng claim một-lần theo lớp/chat cho
Zalo thank-you. Migration thêm outbound kind `thank_you`; chỉ cấp thêm quyền trên bảng mới cho API/Zalo bot.
Test L3: `tests/invariants/db-cam-on-khao-sat-055.test.mjs`. Chưa chạy PROD trước khi Panda duyệt copy chờ của seed.

## Migration 057 — chứng nhận hoàn thành

`057_chung_nhan.sql` tạo `lop_hoc.chung_nhan`: một dòng cho mỗi ghi danh (`enrollment_id` UNIQUE là chốt
cấp một lần), mã tra cứu `XXXX-XXXX-XXXX` (Crockford base32) duy nhất, bản chụp họ tên/khoá/lớp/ngày/người ký
tại lúc cấp và bytes PDF đã gửi. Thu hồi là trạng thái cuối, CHECK buộc ba cột thu hồi cùng NULL hoặc cùng có
giá trị. `hnca_api_user` SELECT/INSERT/UPDATE, không DELETE/TRUNCATE; `hnca_worker_user` chỉ SELECT, theo 11 cột dựng thư
(cùng danh sách ở `db/grants/hnca_worker_user.sql`).
Test L3: `tests/invariants/db-chung-nhan-057.test.mjs`. Chưa chạy PROD trước khi Panda duyệt.

## Migration 059 — bài tập bắt buộc theo buổi

`059_bai_tap_bat_buoc.sql` thêm `lop_hoc.cohort_sessions.bai_tap_bat_buoc BOOLEAN NOT NULL DEFAULT true`. Chỉ thêm
cột, không đổi quyền: `hnca_api_user` ghi cột này bằng quyền UPDATE sẵn có trên bảng. Quy tắc cấp chứng nhận đọc cột
này (buổi bắt buộc, chưa huỷ, có bài tập ⇒ phải có bài nộp). Test L3: `tests/invariants/db-bai-tap-bat-buoc-059.test.mjs`.
Chạy 059 trên PROD trước khi deploy api.

## Migration 063 — học bù một buổi vắng ở lớp sau

`063_hoc_bu.sql` tạo `lop_hoc.hoc_bu`: một dòng cho mỗi lần xếp học bù của một buổi vắng (`enrollment_id` gốc,
`buoi_goc_id`, `buoi_bu_id` ở lớp khác cùng khoá). Dòng đã huỷ (`da_huy`) giữ làm lịch sử; unique từng phần chỉ cho
phép một dòng `da_xep` cho mỗi `(enrollment_id, buoi_goc_id)`. Cùng khoá / khác lớp / còn ở tương lai do API kiểm
trong transaction khoá ghi danh. `hnca_api_user` SELECT/INSERT/UPDATE, không DELETE/TRUNCATE; `hnca_worker_user` chỉ
SELECT; `hnca_zalobot_user` chỉ SELECT ba cột `enrollment_id, buoi_bu_id, trang_thai` (cộng cột `id` của ghi danh để nối).
Job `api` và `worker` của CI chạy lại 063 sau GRANT rộng. Test L3: `tests/invariants/db-hoc-bu-063.test.mjs`.
Chưa chạy PROD trước khi Panda duyệt.

## Migration 070 — câu 100 khảo sát cuối khoá nói về khoá Nâng cao

`070_khao_sat_khoa_nang_cao.sql` chỉ UPDATE câu `order_index = 100` của `khao-sat-cuoi-khoa-co-ban` v1: nhãn giới
thiệu khoá Nâng cao (khai giảng 19/11/2026, đăng ký trước 23:59 03/11/2026 được giữ mã giảm 20% học phí) và thêm lựa
chọn "Có, tôi muốn đăng ký khoá Nâng cao và giữ mã giảm 20% học phí" đứng đầu. Ba lựa chọn cũ giữ nguyên chữ. API đếm
lựa chọn mới vào danh sách liên hệ (`CONTACT_REQUESTED`). Không đổi schema, không đổi quyền. Chạy 070 trên PROD trước
khi deploy api. Test L3: `tests/invariants/db-khao-sat-nang-cao-070.test.mjs`.

## Migration 071 — khảo sát cuối khoá gọn theo nội dung đã dạy

`071_khao_sat_gon_theo_noi_dung_day.sql` sửa `khao-sat-cuoi-khoa-co-ban` v1: lời mở đầu không còn `{tên khoá}`/`{mã lớp}`;
xoá câu 21 (chấm từng buổi) và 90 (hình thức học) — dừng bằng lỗi nếu hai câu đã có câu trả lời; câu 30 liệt kê kết quả
theo nội dung buổi 1–2; câu 60 bỏ mốc 72 giờ; câu 120 nhắc "phần cảm nhận và bài học ở trên" và bỏ đoạn Note (web đã
hiện ghi chú riêng). Không đổi schema, không đổi quyền. Chạy 071 trên PROD trước khi deploy api (api mới không còn thay `{tên khoá}`/`{mã lớp}`). Test L3: `tests/invariants/db-khao-sat-gon-071.test.mjs`.

## Migration 072 — mục Tài liệu (bài viết, ảnh, thích, bình luận, theo dõi tác giả, sách)

`072_thu_vien.sql` tạo một lần đủ bảng của `.ai/DR-thu-vien-tai-lieu.md` §3/§3b: `lop_hoc.bai_viet` (trạng thái
`nhap`/`cho_duyet`/`da_dang`/`tu_choi`/`go`, nhóm là danh sách đóng gồm `buoi-mentor`, lý do bắt buộc theo trạng thái,
`cho_be_thong` chỉ khi `da_dang`, bản sửa dở `ban_sua_*`), `bai_viet_anh`, `bai_viet_thich`, `binh_luan` (khoá đôi
`(cha_id, bai_viet_id)` ⇒ trả lời phải cùng bài), `theo_doi_tac_gia` (không tự theo dõi mình), `thu_vien_sach`; cột mới
`he_thong.nguoi_dung.gioi_thieu_ngan` và `lop_hoc.knowledge_documents.bai_viet_id` (FK, UNIQUE). `hnca_api_user` SELECT/INSERT/UPDATE
trên sáu bảng + sequence, DELETE chỉ trên `bai_viet_thich` và `theo_doi_tac_gia` (bỏ thích, bỏ theo dõi là xoá dòng; khai ở
`DELETE_ALLOWLIST`); bài, bình luận, ảnh, sách xoá mềm. `hnca_worker_user`, `hnca_zalobot_user`, `hnca_ingestion_user` REVOKE ALL.
Quyền cột của `hnca_api_user` trên `nguoi_dung` thêm `gioi_thieu_ngan` ở `tests/invariants/lib/pii-column-grants.mjs`.
Test L3: `tests/invariants/db-thu-vien-072.test.mjs`. Chạy 072 trên PROD trước khi deploy api; cần Panda duyệt.

## Migration 073 — video trong mục Tài liệu (`bai_viet.loai = 'video'`)

`073_thu_vien_video.sql` thêm `lop_hoc.bai_viet.loai` (`bai` mặc định | `video`), bảng `lop_hoc.bai_viet_video` (1–1 với bài video: `nguon`
`zoom`|`tai_len`, `meeting_uuid` UNIQUE, `xu_ly`, `loi_ma`, `da_bao_ghi_hinh`, `dang_boi`, slide) và, trên ba bảng Zoom của buổi học
(`zoom_recording_files`, `zoom_transcript_jobs`, `session_video_chapters`): `cohort_session_id` bỏ NOT NULL, thêm `bai_viet_id` FK,
CHECK `num_nonnulls(cohort_session_id, bai_viet_id) = 1`, unique partial phía video (`WHERE bai_viet_id IS NOT NULL`). Unique cũ theo
buổi học giữ nguyên.

**Hệ quả cho SQL:** dòng video có `cohort_session_id IS NULL` nên `f.cohort_session_id = j.cohort_session_id` ra NULL và
`UNIQUE (cohort_session_id, …)` không chặn trùng. Câu chỉ dành cho buổi học phải tự loại dòng video; câu dùng cho cả hai phải so bằng
`IS NOT DISTINCT FROM` trên cả hai cột (hoặc theo `meeting_uuid`); `ON CONFLICT` của dòng video nêu đúng cột + `WHERE bai_viet_id IS NOT NULL`.

Quyền: `hnca_api_user` SELECT/INSERT/UPDATE `bai_viet_video` (không DELETE); `hnca_worker_user` SELECT + UPDATE (`xu_ly`, `loi_ma`);
`hnca_zalobot_user`, `hnca_ingestion_user` REVOKE ALL. Khai cùng nội dung ở `db/grants/hnca_worker_user.sql`. CI áp lại 073 sau 072 ở các
job `rao-cung`, `api`, `worker`. Test L3: `tests/invariants/db-thu-vien-073.test.mjs`. Chạy 073 trên PROD sau merge, ngoài giờ học (Panda duyệt 03/12);
đổi NOT NULL trên ba bảng Zoom đang chạy nên cần deploy api + worker cùng lượt.

## Migration 075 — kho kiến thức: bài nguồn repo (`nguon = 'repo'`)

`075_knowledge_documents_nguon_repo.sql` thêm bốn cột vào `lop_hoc.knowledge_documents`: `nguon` (`upload` mặc định | `repo`),
`repo_path`, `content_sha256`, `noi_dung`; `uploaded_by` và `storage_key` cho phép NULL. CHECK `chk_kd_nguon`: dòng `upload` phải có
`uploaded_by` + `storage_key` và không có ba cột repo; dòng `repo` phải `scope='global'`, `mime_type='text/markdown'`, có `repo_path`,
`content_sha256` (64 ký tự hex), `noi_dung`, và không có `uploaded_by`/`storage_key`. UNIQUE từng phần `(repo_path, content_sha256)` trên
dòng repo còn sống. Hai hàm `SECURITY DEFINER` (`search_path` ghim): `lop_hoc.kho_repo_them` (tự tính sha256 và số byte, từ chối
`repo_path` sai mẫu `^[A-Z][0-9]+[A-Z]?-.*\.md$`) và `lop_hoc.kho_repo_xoa_mem` (xoá mềm CHỈ dòng `nguon='repo'`). `REVOKE ALL ... FROM
PUBLIC`; chỉ `hnca_ingestion_user` được EXECUTE (guard `IF EXISTS`); `hnca_ingestion_user` vẫn không có INSERT/DELETE/UPDATE(deleted_at)
trên bảng. Idempotent: 031 và 072 chỉ REVOKE quyền bảng, không đụng EXECUTE hàm, nên chạy lại hai file đó không làm mất quyền của 075;
CI áp lại 075 ngay sau 072 ở các job `rao-cung`, `api`, `worker`. Test L3: `tests/invariants/db-knowledge-documents-075.test.mjs`.
Chạy 075 trên PROD trước khi deploy máy nạp và api mới; cần Panda duyệt.

## Migration 076 — viết bài, duyệt, đồng bộ sang kho Bé Thông, đồng bộ bài đội từ repo

`076_thu_vien_viet_bai.sql` thêm `bai_viet.repo_path` (UNIQUE, CHECK khớp mẫu tên bài; có giá trị = bài đội do repo quản). CHECK
`chk_kd_nguon` của `knowledge_documents` thêm nhánh `nguon='bai_viet'` (`scope='global'`, `text/markdown`, `bai_viet_id`, `noi_dung`,
`content_sha256` hex 64, không `storage_key`/`repo_path`); hai nhánh có sha thêm `content_sha256 IS NOT NULL` (NULL làm CHECK qua).
UNIQUE `bai_viet_id` thành UNIQUE từng phần trên dòng chưa xoá mềm. Dọn `bai_viet_id` của dòng upload đã xoá mềm; điền `repo_path`
cho 63 bài đội theo slug (DB có bài đội mà khớp khác 63 ⇒ RAISE, DB trống thì bỏ qua). Năm hàm `lop_hoc.thu_vien_repo_*`
(`SECURITY DEFINER`, `search_path` ghim): ba hàm luật tên tệp (`_la_bai`, `_slug`, `_nhom` — MỘT nguồn cho hàm đồng bộ và script
`db/thu-vien-nhap-bai-doi.mjs`), `_dong_bo` (tạo/cập nhật bài đội, ghi audit khi đổi) và `_go_vang` (gỡ bài đội có tệp biến mất, từ
chối danh sách rỗng). Chỉ `hnca_ingestion_user` được EXECUTE `_dong_bo` và `_go_vang`; không role nào khác, không có quyền bảng
trên `bai_viet*`. **Áp lại 075 làm CHECK nguồn quay về hai giá trị ⇒ luôn áp lại 076 NGAY SAU 075** (ci.yml ở `rao-cung`, `api`, `worker`
và `db/prodlike/setup.sh` làm đúng thứ tự). Test L3: `tests/invariants/db-thu-vien-076.test.mjs`.
Chạy 076 trên PROD trước khi deploy api và máy nạp mới; cần Panda duyệt.

## Migration 077 — thêm bài tập vào giáo trình đã xuất bản

`077_them_bai_tap_giao_trinh_da_xuat_ban.sql` thay thân hàm `lop_hoc.reject_published_curriculum_write()` (trigger của 039 giữ
nguyên): INSERT `lop_hoc.assignments` vào bài học của version `published` được cho qua, vì bài tập về nhà thường soạn sau buổi học.
`lesson_id` UNIQUE giữ quan hệ 1-1 nên bài học đã có bài tập thì không thêm được bài thứ hai. Vẫn chặn: UPDATE `assignments` khi
version cũ hoặc mới là `published`/`archived`; INSERT `assignments` vào version `archived`; mọi ghi `lessons`, `lesson_resources`
trên version `published`/`archived`. API `POST /v1/lessons/:id/assignment` và tool MCP `add_assignment` nhận version `draft` hoặc
`published`. Idempotent (CREATE OR REPLACE); chạy sau 039 theo thứ tự tên nên runner chạy lại mọi file vẫn ra bản 077.
Test L3: `tests/invariants/db-bai-tap-giao-trinh-da-xuat-ban-077.test.mjs`. Chạy 077 trên PROD trước khi deploy api; cần Panda duyệt.

## Migration 079 — Bé Thông báo nhóm nội bộ khi nộp bài, gửi khảo sát

`079_be_thong_bao_nop_bai.sql` thêm `he_thong.zalo_staff_alerts` (sự kiện phải báo: `bai_nop` / `khao_sat` /
`khao_sat_gom`, trạng thái `pending` / `failed` / `sent`) và `he_thong.zalo_staff_alert_moc` (một dòng, `bat_tu` = lúc áp
lần đầu; chạy lại giữ nguyên). Không đổi bảng cũ. `hnca_zalobot_user` được SELECT theo cột đúng những gì
`apps/zalo-bot/src/submission-alert.ts` đọc và SELECT/INSERT/UPDATE trên hai bảng mới; không quyền nào trên
`form_responses` / `form_answers` (INV-016, test L3 `tests/invariants/db-zalobot-khong-doc-cau-tra-loi.test.mjs`).
Chạy lại 026, 054 hoặc 067 (chúng `REVOKE ALL` vài bảng của bot) thì chạy lại 045 và 079 sau đó.
Chạy 079 trên PROD trước khi deploy zalo-bot mới; cần Panda duyệt. Mốc `bat_tu` tính từ lúc chạy, nên bài nộp trong
khoảng giữa lúc chạy 079 và lúc bot mới lên vẫn được báo.

## Migration 080 — file riêng của bản ghi Zoom (tiếng riêng từng người, timeline, chat, tóm tắt)

`080_zoom_recording_rieng.sql` tạo `lop_hoc.zoom_recording_rieng` (`loai`: `tieng_rieng` / `timeline` / `chat` / `summary` /
`summary_buoc_tiep`; `ten_hien_thi` tên Zoom của người nói; `nhan_su_user_id` chỉ khi khớp đúng một nhân sự của buổi;
UNIQUE `(meeting_uuid, zoom_file_id)`). Bảng riêng để tiếng riêng không bao giờ nằm cạnh MP4/M4A mà học viên nghe: hai CHECK
hai chiều theo quy ước khoá R2 `.../rieng/...` (`chk_zoom_recording_rieng_r2_key_trong_rieng` ở bảng mới và
`chk_zoom_recording_files_khong_rieng` ở `zoom_recording_files`). Không đổi cột nào của bảng cũ. `hnca_api_user` chỉ SELECT;
`hnca_worker_user` SELECT, INSERT và UPDATE theo cột (không DELETE); bot Zalo và ingestion không có quyền. Idempotent; áp lại
sau 062/063 (chúng thu quyền worker) rồi 080 để quyền về đúng (ci.yml ở `rao-cung`, `api`, `worker`). Test L3:
`tests/invariants/db-zoom-080.test.mjs`. Script nhập file đã chép tay từ `rieng/manifest.json`:
`node db/zoom-rieng-nhap-manifest.mjs --manifest <đường dẫn>` (mặc định chạy thử, `--yes` mới ghi, một giao dịch, chạy lại
không nhân dòng; không đọc R2). Chạy 080 trên PROD trước khi deploy api và worker mới; cần Panda duyệt.

## Migration 083 — tự lưu chat và tóm tắt AI của mọi bản ghi Zoom

`083_zoom_quet_file_rieng.sql` (`.ai/DC-zoom-tu-luu-chat-tom-tat.md`). `lop_hoc.zoom_recording_rieng` nhận `bai_viet_id` (file
riêng của bài video Tài liệu), `cohort_session_id` thành NULL được, CHECK `num_nonnulls(cohort_session_id, bai_viet_id) = 1`
(cả hai NULL hoặc cả hai có đều bị từ chối). Khoá R2 của dòng bài video: `zoom-recordings/thu-vien/<băm>/rieng/<loại>/…`.
Bảng mới `lop_hoc.zoom_recording_quet` giữ nhịp quét lại danh sách file Zoom, một dòng mỗi `meeting_uuid`: job
`zoom_recording_copy` tự mở dòng cho lượt họp có trong `zoom_recording_files`, quét theo mốc có trần và chỉ xếp hàng file riêng.
`hnca_worker_user` SELECT, INSERT và UPDATE theo cột nhịp quét (không DELETE); API, bot Zalo, ingestion không có quyền.
Idempotent; áp lại sau GRANT rộng của CI (ci.yml ở `rao-cung`, `api`, `worker`). Test L3: `tests/invariants/db-zoom-083.test.mjs`.
Chạy 083 trên PROD trước khi deploy worker mới; cần Panda duyệt.

## Migration 084 — nới `auth.account.issuer`, unique theo `(providerId, accountId)`

`084_auth_account_issuer.sql`. Better Auth từ 1.7.3 không ghi `issuer` và tìm tài khoản theo `(providerId, accountId)`; cột còn
`NOT NULL` thì mọi request auth lỗi `SCHEMA_MISMATCH`. Migration cho `issuer` nhận NULL (giữ cột và giá trị cũ), thay unique
`(issuer, accountId)` của 013 bằng `(providerId, accountId)`. Không đổi quyền. Idempotent, chạy lại cùng 013 vẫn đúng trạng thái.
Bảng có cặp `(providerId, accountId)` trùng thì migration dừng, không đổi gì. Test L3: `tests/invariants/db-auth-account-084.test.mjs`.
Chạy 084 trên PROD trước khi deploy api mới; cần Panda duyệt. Lùi api về Better Auth 1.7.2 thì điền `issuer` cho dòng NULL trước
(câu UPDATE ở đầu file migration).
