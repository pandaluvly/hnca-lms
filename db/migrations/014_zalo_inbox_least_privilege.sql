-- =============================================================================
-- HNCA — Migration 014: zalo inbox — least privilege + chốt thông báo N9
-- =============================================================================
-- Nguồn sự thật : .ai/DEBT-zalo-bot.md §N9 · `08. SPEC-security.md` §6.6
--                 Panda chốt 2026-09-05 (AskUserQuestion): "tạo role riêng cho zalo-bot
--                 + siết hnca_api_user"; giữ dữ liệu VÔ THỜI HẠN, không cron dọn.
--
-- Vì sao        : `he_thong.zalo_inbox_events` chứa PII học viên **thật trên production**
--                 từ 2026-09-03 (tên hiển thị, ID Zalo, nội dung tin nhắn, raw_payload) —
--                 tier **Restricted PII** theo §6.1. Trạng thái quyền ĐO THẬT trên PROD
--                 2026-09-05 trước khi viết file này (không suy đoán):
--                   hnca_api_user     : DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
--                   hnca_worker_user  : SELECT
--                   postgres (owner)  : toàn quyền
--                 và `pg_roles` chỉ có ĐÚNG 2 role `hnca_*` ⇒ **`apps/zalo-bot` đang nối bằng
--                 superuser `postgres`** để ghi bảng PII này. Đó là lỗ hổng lớn nhất ở đây,
--                 không nằm trong 3 gạch đầu dòng gốc của nợ N9.
--
-- Phần 1 — BẢNG CHỐT `he_thong.zalo_privacy_notices` (mới).
--   Ghi lại chat nào ĐÃ được gửi thông báo "tin nhắn của bạn được lưu". Vì sao cần bảng
--   riêng thay vì suy ra từ inbox (review độc lập 2026-09-05 bắt): "chat này đã có tin"
--   KHÔNG phải "chat này đã được báo". Suy ra từ inbox thì Zalo API chết đúng lúc gửi tin
--   đầu ⇒ row inbox vẫn ghi ⇒ mọi tin sau bị coi là "không phải tin đầu" ⇒ học viên KHÔNG
--   BAO GIỜ được báo, không có đường retry. Bảng này KHÔNG chứa PII nội dung — chỉ chat_id
--   (đã có sẵn trong inbox) + mốc thời gian.
--
-- Phần 2 — QUYỀN TỐI THIỂU (chỉ GRANT/REVOKE, không đụng dữ liệu, không xoá row nào):
--   * `hnca_zalobot_user` (**mới, tạo tay**):
--       - inbox   : `INSERT` + `SELECT (id, chat_id, message_id)` **theo cột** — `id` cho
--                   `RETURNING id`, hai cột còn lại vì `ON CONFLICT (chat_id, message_id)` đòi
--                   quyền SELECT trên conflict target (ĐO THẬT bằng role thử trên DB test:
--                   thiếu là "permission denied" ⇒ bot 500 mọi tin). Cột nội dung vẫn không
--                   đọc được. Heartbeat `select 1` không cần quyền bảng nào.
--       - chốt N9 : `SELECT`, `DELETE`, `INSERT (chat_id)`, `UPDATE (claimed_at, claim_token,
--                   sent_at)` — theo cột. `INSERT`/`UPDATE` cả bảng cho phép role tự đổi
--                   `chat_id` của chốt người khác (review vòng 6 bắt).
--       - KHÔNG `DELETE`/`TRUNCATE` trên inbox: chính sách là giữ vô thời hạn, không cron
--         dọn ⇒ không tiến trình nào cần quyền xoá tin học viên. Đổi chính sách thì cấp
--         riêng cho tiến trình dọn lúc đó, không cấp sẵn "phòng khi".
--   * `hnca_api_user` và `hnca_worker_user`: **REVOKE ALL** trên cả hai bảng. Grep toàn repo
--     xác nhận `apps/api` và `apps/worker` không có một tham chiếu nào tới `zalo_inbox_events`;
--     chúng đang giữ quyền (api: đủ 7, kể cả TRUNCATE) chỉ vì `GRANT ALL PRIVILEGES ... IN
--     SCHEMA he_thong`. Bản đầu định chừa `SELECT` cho api "vì màn hình quản trị thấy trước
--     được" — review bắt đúng: cấp quyền cho việc chưa tồn tại là trái least-privilege. Ngày
--     nào api thật sự đọc inbox thì cấp `SELECT` lúc đó, thành một quyết định có ghi.
--
-- ⚠️ CI CẤP LẠI QUYỀN RỘNG — đã kiểm, không phải suy đoán: `.github/workflows/ci.yml` chạy
--    `GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA he_thong ... TO hnca_api_user,
--    hnca_worker_user` SAU migration (mô phỏng lỗi cấp quyền quá tay), rồi chỉ re-apply
--    migration 010. Vì vậy CI có thêm bước re-apply **014** — thiếu bước đó thì trong CI hai
--    role kia lại có đủ quyền trên bảng PII và câu "không role nào có DELETE/TRUNCATE" sai.
--    Cùng bẫy đã trả giá ở 010: **chạy lại migration này ngay sau bất kỳ lần GRANT ALL nào.**
--
-- Vì sao KHÔNG CREATE ROLE trong migration (giống 010): `db/run-migrations.mjs` dùng driver
--    `pg`, không phải `psql` ⇒ không đặt được mật khẩu an toàn; hardcode plaintext là nằm
--    trong git history vĩnh viễn. Role tạo tay theo runbook; migration chỉ GRANT/REVOKE, có
--    guard `IF EXISTS` để chạy được ở môi trường chưa có role mà không lỗi.
--
-- ⚠️ CHƯA ĐỦ nếu chỉ chạy file này: quyền chỉ có tác dụng thật khi `apps/zalo-bot` ĐỔI
--    `DATABASE_URL` sang `hnca_zalobot_user` (Coolify) và redeploy. Trước bước đó bot vẫn
--    chạy bằng `postgres` và mọi REVOKE ở đây không chạm được nó.
--
-- Idempotent    : CREATE TABLE IF NOT EXISTS + GRANT/REVOKE có guard role. Chạy lại an toàn.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS he_thong.zalo_privacy_notices (
  chat_id      TEXT PRIMARY KEY,
  claim_token  UUID NOT NULL DEFAULT gen_random_uuid(),
  claimed_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at      TIMESTAMPTZ
);

COMMENT ON TABLE he_thong.zalo_privacy_notices IS
  'Chốt "đã gửi thông báo lưu dữ liệu" cho từng cuộc trò chuyện Zalo (nợ N9, '
  '08. SPEC-security §6.6). HAI trạng thái: sent_at IS NULL = đang giữ chỗ, chưa xác nhận; '
  'sent_at có giá trị = đã gửi xong. Giành chỗ nguyên tử TRƯỚC khi gửi; gửi hỏng thì xoá chốt '
  'chưa xác nhận; chốt treo quá 10 phút (tiến trình chết giữa chừng) được giành lại. '
  'Không chứa nội dung tin nhắn.';

COMMENT ON COLUMN he_thong.zalo_privacy_notices.claim_token IS
  'Token sở hữu chốt, đổi mới mỗi lần giành. Chỉ tiến trình cầm đúng token mới được xác nhận '
  'hoặc trả chỗ — chặn tiến trình cũ (đã treo) đụng vào chốt tiến trình khác vừa giành lại. '
  'Dùng UUID chứ không dùng claimed_at: timestamptz có micro-giây, Date của JS chỉ tới mili '
  'nên so khớp qua driver luôn trượt.';

COMMENT ON COLUMN he_thong.zalo_privacy_notices.claimed_at IS
  'Lần giành chỗ gần nhất. Dùng để phát hiện chốt treo (tiến trình chết sau khi giành).';

COMMENT ON COLUMN he_thong.zalo_privacy_notices.sent_at IS
  'NULL = chưa xác nhận gửi được. Có giá trị = Zalo đã nhận, không gửi lại nữa.';

COMMENT ON COLUMN he_thong.zalo_privacy_notices.chat_id IS
  'ID cuộc trò chuyện Zalo (TEXT — CẤM ép BIGINT, cùng ràng buộc với zalo_inbox_events).';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    GRANT USAGE ON SCHEMA he_thong TO hnca_zalobot_user;

    -- Bảng dùng GENERATED ALWAYS AS IDENTITY ⇒ INSERT không cần GRANT USAGE trên sequence.
    REVOKE ALL ON he_thong.zalo_inbox_events FROM hnca_zalobot_user;
    -- INSERT de ghi tin den. SELECT theo DUNG 3 COT, khong phai ca bang:
    --   id                      -> cau INSERT co RETURNING id;
    --   chat_id, message_id     -> conflict target cua ON CONFLICT (chat_id, message_id).
    -- DO THAT tren hnca_b2_test 2026-09-05 (role thu n9_probe): chi co SELECT(id) thi cau
    -- INSERT ... ON CONFLICT bao "permission denied for table zalo_inbox_events" — bot se tra
    -- 500 cho MOI tin. Them 2 cot khoa thi chay duoc (review vong 5 bat, kiem bang do chu
    -- khong bang suy luan). Cot noi dung (text, from_display_name, raw_payload...) VAN khong
    -- doc duoc. KHONG cap UPDATE(processed_at): chua co consumer nao ghi cot do.
    GRANT INSERT ON he_thong.zalo_inbox_events TO hnca_zalobot_user;
    GRANT SELECT (id, chat_id, message_id) ON he_thong.zalo_inbox_events TO hnca_zalobot_user;

    REVOKE ALL ON he_thong.zalo_privacy_notices FROM hnca_zalobot_user;
    -- Cung theo COT: chi ghi duoc chat_id khi tao chot; chi sua duoc 3 cot trang thai.
    -- Cap UPDATE ca bang cho phep role tu doi chat_id cua chot nguoi khac (review vong 6 bat).
    GRANT SELECT, DELETE ON he_thong.zalo_privacy_notices TO hnca_zalobot_user;
    GRANT INSERT (chat_id) ON he_thong.zalo_privacy_notices TO hnca_zalobot_user;
    GRANT UPDATE (claimed_at, claim_token, sent_at)
      ON he_thong.zalo_privacy_notices TO hnca_zalobot_user;
  ELSE
    RAISE NOTICE 'Bo qua GRANT: role hnca_zalobot_user chua ton tai o moi truong nay.';
  END IF;

  -- apps/api va apps/worker khong tham chieu hai bang nay (grep xac nhan) => khong giu quyen nao.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    REVOKE ALL ON he_thong.zalo_inbox_events FROM hnca_api_user;
    REVOKE ALL ON he_thong.zalo_privacy_notices FROM hnca_api_user;
  ELSE
    RAISE NOTICE 'Bo qua REVOKE: role hnca_api_user chua ton tai o moi truong nay.';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    REVOKE ALL ON he_thong.zalo_inbox_events FROM hnca_worker_user;
    REVOKE ALL ON he_thong.zalo_privacy_notices FROM hnca_worker_user;
  ELSE
    RAISE NOTICE 'Bo qua REVOKE: role hnca_worker_user chua ton tai o moi truong nay.';
  END IF;
END
$$;

COMMENT ON TABLE he_thong.zalo_inbox_events IS
  'Hàng đợi nhận webhook Zalo Bot. Ghi bền trước khi trả 200 cho Zalo. '
  'Chống trùng bằng khoá kép (chat_id, message_id). Mọi id là TEXT. '
  'PII HỌC VIÊN — tier Restricted PII (08. SPEC-security §6.1/§6.6). '
  'Giữ vô thời hạn theo quyết định 2026-09-05; không có cron dọn. '
  'Quyền: hnca_zalobot_user = INSERT + SELECT(id, chat_id, message_id) '
  '(id cho RETURNING, hai cột khoá cho ON CONFLICT); '
  'hnca_api_user + hnca_worker_user = không quyền nào; owner postgres = toàn quyền.';

COMMIT;
