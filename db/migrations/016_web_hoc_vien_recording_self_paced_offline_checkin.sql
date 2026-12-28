-- =============================================================================
-- HNCA — Migration 016: recording_set_at · khoá có sẵn (tự học) · địa điểm theo
--        buổi (offline/hybrid) · check-in QR xoay vòng
-- =============================================================================
-- Nguồn sự thật : `DR-web-hoc-vien-v1.md` §7 D13, D15, D16, D17 (Panda DUYỆT 11/09/2026,
--                 chat 11/09, trả lời mục 3 của `CHECKPOINT-2026-09-11-sang-web-hoc-vien.md`).
-- Owner service : hnca-api (mọi cột mới; worker chỉ ĐỌC qua notification-fanout, không ghi).
-- Phụ thuộc     : 001-015 (đặc biệt 003 — `cohorts`/`cohort_sessions`/`attendance_records`).
--
-- D18: viết `016` MỘT LẦN cho CẢ plan C (D11/D13/D15 — task 1) và plan F (D16/D17) — để
-- PROD chỉ áp một migration thay vì hai. Task 1 (plan C) chỉ DÙNG cột D13 (`recording_set_at`)
-- và D15 (`delivery_mode`/`self_paced_pace_days`); D16/D17 là schema-only ở đây, ứng dụng đọc/ghi
-- chúng nằm ở plan F.
--
-- Idempotent    : `ADD COLUMN IF NOT EXISTS` cho mọi cột mới; mọi CHECK/constraint bọc DO block
--                 tra `pg_constraint` trước khi thêm (style `015`). Riêng CHECK trên
--                 `attendance_records.source` đã tồn tại từ migration 003 dưới dạng constraint
--                 ẨN DANH (Postgres tự sinh tên, VD `attendance_records_source_check` — đo thật
--                 trên PROD 11/09/2026: definition `CHECK ((source = ANY (ARRAY['manual',
--                 'zoom_webhook','csv_import'])))`, nhưng KHÔNG được giả định TÊN của nó khớp
--                 giữa các môi trường). Xử lý: LOOP mọi CHECK trên bảng có tên `chk_attendance_source` hoặc
--                 định nghĩa nhắc cột `source` (`pg_get_constraintdef`, không chỉ `conkey`), DROP constraint
--                 nào không khớp CẢ TÊN lẫn ĐỊNH NGHĨA đúng — định nghĩa đúng đo bằng probe thật trên
--                 Postgres đang chạy, không gõ tay literal — rồi ADD lại NẾU chưa có; không RETURN sớm nên
--                 hội tụ ở mọi tổ hợp trạng thái.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. D13 — `cohort_sessions.recording_set_at`. Lệnh staff dán link recording (D4, plan C
--    task 2) ghi cột này CÙNG câu UPDATE với `meeting_recording_id` (dán lại thì cập nhật lại).
--    R-03/R-40 dùng nó làm cổng "recording mới" (D8, cửa sổ 7 ngày, `apps/web/lib/todo.ts`) —
--    KHÔNG phải mốc buổi kết thúc (`is_ended` đã có, tính từ `session_date + duration_minutes`).
-- -----------------------------------------------------------------------------
ALTER TABLE lop_hoc.cohort_sessions ADD COLUMN IF NOT EXISTS recording_set_at TIMESTAMPTZ;

COMMENT ON COLUMN lop_hoc.cohort_sessions.recording_set_at IS
  'D13: mốc staff dán/ghi lại meeting_recording_id (cùng UPDATE, dán lại thì cập nhật lại). '
  'Web dùng làm cửa sổ "recording mới" (7 ngày) — không phải mốc buổi kết thúc.';

-- -----------------------------------------------------------------------------
-- 2. D15 — khoá có sẵn (tự học): `cohorts.delivery_mode` + `self_paced_pace_days`.
--    Mọi lớp hiện có -> DEFAULT 'live' -> không đổi hành vi lớp live nào.
--    `self_paced_pace_days IS NULL` = KHÔNG hạn (Panda 11/09: "set = 0 vẫn được" nghĩa là
--    không hạn — lưu NULL, KHÔNG lưu 0, để không chỗ nào lỡ cộng 0 ngày ra hạn giả = ngày kích
--    hoạt). Chỉ lớp `self_paced` được có nhịp.
-- -----------------------------------------------------------------------------
ALTER TABLE lop_hoc.cohorts ADD COLUMN IF NOT EXISTS delivery_mode TEXT NOT NULL DEFAULT 'live';
ALTER TABLE lop_hoc.cohorts ADD COLUMN IF NOT EXISTS self_paced_pace_days INT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'lop_hoc.cohorts'::regclass AND conname = 'chk_cohort_delivery_mode'
  ) THEN
    ALTER TABLE lop_hoc.cohorts
      ADD CONSTRAINT chk_cohort_delivery_mode CHECK (delivery_mode IN ('live', 'self_paced'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'lop_hoc.cohorts'::regclass AND conname = 'chk_cohort_pace_days_positive'
  ) THEN
    ALTER TABLE lop_hoc.cohorts
      ADD CONSTRAINT chk_cohort_pace_days_positive
      CHECK (self_paced_pace_days IS NULL OR self_paced_pace_days > 0);
  END IF;

  -- Chỉ lớp self_paced được có nhịp (D15): lớp live có self_paced_pace_days khác NULL là dữ
  -- liệu hỏng — CHECK liên cột chặn ngay ở DB, không để tầng application tự nhớ kiểm.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'lop_hoc.cohorts'::regclass AND conname = 'chk_cohort_pace_only_self_paced'
  ) THEN
    ALTER TABLE lop_hoc.cohorts
      ADD CONSTRAINT chk_cohort_pace_only_self_paced
      CHECK (delivery_mode = 'self_paced' OR self_paced_pace_days IS NULL);
  END IF;
END $$;

COMMENT ON COLUMN lop_hoc.cohorts.delivery_mode IS
  'D15: live (có lịch buổi cố định, mặc định — mọi lớp cũ) | self_paced (lớp thường trực, '
  'tự học, mở hết bài ngay khi kích hoạt).';
COMMENT ON COLUMN lop_hoc.cohorts.self_paced_pace_days IS
  'D15: nhịp giao bài (ngày) cho lớp self_paced, tính hạn riêng từng học viên = '
  'enrollments.activated_at + order_index * pace_days. NULL = không hạn (không lưu 0). '
  'NOT NULL ⇒ delivery_mode phải là self_paced (chk_cohort_pace_only_self_paced).';

-- -----------------------------------------------------------------------------
-- 3. D16 (plan F) — địa điểm theo buổi, cho lớp offline/hybrid. Schema-only ở đây; R-03/R-40
--    đọc và lệnh staff ghi nằm ở plan F. Có `location_name` = tại chỗ; có `meeting_url` = online;
--    có cả hai = hybrid (đọc ở `cohort_sessions`, không thêm loại lớp mới).
-- -----------------------------------------------------------------------------
ALTER TABLE lop_hoc.cohort_sessions ADD COLUMN IF NOT EXISTS location_name TEXT;
ALTER TABLE lop_hoc.cohort_sessions ADD COLUMN IF NOT EXISTS location_address TEXT;
ALTER TABLE lop_hoc.cohort_sessions ADD COLUMN IF NOT EXISTS location_map_url TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'lop_hoc.cohort_sessions'::regclass
      AND conname = 'chk_session_location_map_url_https'
  ) THEN
    ALTER TABLE lop_hoc.cohort_sessions
      ADD CONSTRAINT chk_session_location_map_url_https
      CHECK (location_map_url IS NULL OR location_map_url LIKE 'https://%');
  END IF;
END $$;

COMMENT ON COLUMN lop_hoc.cohort_sessions.location_name IS
  'D16: tên nơi học (VD "Văn phòng HNCA Q1"). Có giá trị = buổi có phần tại chỗ.';
COMMENT ON COLUMN lop_hoc.cohort_sessions.location_map_url IS
  'D16: link bản đồ (Google Maps...). CHECK bắt đầu https:// — chống dán link không phải URL.';

-- -----------------------------------------------------------------------------
-- 4. D17 (plan F) — check-in QR xoay vòng. `checkin_secret` sinh khi staff mở màn check-in,
--    không bao giờ rời server (dùng để tính HMAC mã QR phía server). Schema-only ở đây; luồng
--    mở check-in/tính mã/nhận check-in nằm ở plan F.
-- -----------------------------------------------------------------------------
ALTER TABLE lop_hoc.cohort_sessions ADD COLUMN IF NOT EXISTS checkin_secret TEXT;
ALTER TABLE lop_hoc.cohort_sessions ADD COLUMN IF NOT EXISTS checkin_opened_at TIMESTAMPTZ;

COMMENT ON COLUMN lop_hoc.cohort_sessions.checkin_secret IS
  'D17: khoá HMAC sinh ngẫu nhiên khi staff mở check-in cho buổi này. KHÔNG bao giờ rời server '
  '(server tự tính mã QR hiện tại từ cột này, không trả cột này ra API).';

-- -----------------------------------------------------------------------------
-- 5. D17 — `attendance_records.source` thêm `self_checkin`. CONVERGE từ BẤT KỲ trạng thái nào
--    (remediation — review độc lập codex sol trên `6d348e6`, finding Blocking): bản trước dùng
--    `RETURN` SỚM ngay khi `chk_attendance_source` đã tồn tại — nếu constraint CŨ (auto-named)
--    và constraint MỚI cùng tồn tại (migration chạy dở dang, hoặc ai đó tự thêm tay), `RETURN`
--    bỏ qua luôn việc drop cái CŨ, để lại HAI CHECK cùng lúc. Postgres áp dụng CẢ HAI CHECK cùng
--    lúc (AND) — CHECK cũ (không có `self_checkin`) vẫn chặn insert `source='self_checkin'` dù
--    CHECK mới đã có mặt, migration coi như "đã chạy" nhưng hành vi vẫn sai. Cách khác cũng có
--    thể lỗi: tra CHECK cũ chỉ bằng `conkey` (không đọc định nghĩa) — nếu có HƠN MỘT CHECK
--    đơn-cột trên `source` cùng lúc, `SELECT ... INTO` ném lỗi "more than one row".
--
--    Sửa: LOOP qua MỌI CHECK constraint trên bảng có định nghĩa nhắc tới cột `source`
--    (`pg_get_constraintdef`, không phải chỉ `conkey`), drop MỌI constraint KHÔNG đúng — tên
--    khác `chk_attendance_source`, HOẶC tên đúng nhưng ĐỊNH NGHĨA sai (không giả định "tên đúng
--    thì định nghĩa cũng đúng" — một constraint tên `chk_attendance_source` bị chỉnh tay/migration
--    dở dang vẫn phải bị thay) — rồi add lại constraint đúng NẾU chưa có. Định nghĩa "đúng" KHÔNG
--    gõ tay literal (dễ lệch giữa các phiên bản/cách Postgres in lại chuỗi) — tính bằng cách tạo
--    THẬT một constraint tương đương trên bảng tạm rồi đọc lại `pg_get_constraintdef` của CHÍNH
--    Postgres instance đang chạy migration, so khớp với đúng chuỗi đó.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  rec          RECORD;
  expected_def TEXT;
BEGIN
  -- Tính định nghĩa "đúng" bằng chính Postgres đang chạy (không gõ tay chuỗi literal).
  CREATE TEMP TABLE _chk_attendance_source_probe (source TEXT);
  ALTER TABLE _chk_attendance_source_probe
    ADD CONSTRAINT _probe_chk CHECK (source IN ('manual', 'zoom_webhook', 'csv_import', 'self_checkin'));
  SELECT pg_get_constraintdef(oid) INTO expected_def
  FROM pg_constraint
  WHERE conrelid = '_chk_attendance_source_probe'::regclass AND conname = '_probe_chk';
  DROP TABLE _chk_attendance_source_probe;

  -- Drop MỌI CHECK constraint hiện có trên attendance_records mà HOẶC định nghĩa nhắc tới
  -- `source`, HOẶC tên trùng `chk_attendance_source` — TRỪ constraint đã đúng CẢ TÊN lẫn ĐỊNH
  -- NGHĨA. Vế `conname = 'chk_attendance_source'` là bắt buộc, không phải thừa: một constraint
  -- MANG ĐÚNG TÊN nhưng ĐỊNH NGHĨA hoàn toàn không nhắc tới `source` (VD `CHECK (status IS NOT
  -- NULL)`, dữ liệu hỏng/migration dở dang) lọt khỏi vế `ILIKE '%source%'` — thiếu vế tên thì
  -- constraint đó SỐNG SÓT qua loop, rồi khối `IF NOT EXISTS (... conname =
  -- 'chk_attendance_source')` bên dưới thấy "đã có constraint tên đó" nên KHÔNG thêm lại
  -- constraint đúng — kẹt vĩnh viễn ở trạng thái sai (remediation vòng 2, review độc lập codex
  -- sol trên `6d348e6..71d15a7`, tái phát đúng lỗi "tên đúng nhưng không hội tụ" ở MỘT nhánh khác
  -- của cùng vấn đề). Vòng lặp này giờ chịu được BẤT KỲ tổ hợp trạng thái nào: chỉ constraint cũ,
  -- chỉ constraint mới, cả hai cùng lúc, một CHECK lạ không liên quan trên cùng cột, HOẶC một
  -- constraint đúng tên nhưng định nghĩa không dính dáng gì tới `source` — mọi thứ không khớp
  -- (tên VÀ định nghĩa) đều bị drop.
  FOR rec IN
    SELECT conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint
    WHERE conrelid = 'lop_hoc.attendance_records'::regclass
      AND contype = 'c'
      AND (conname = 'chk_attendance_source' OR pg_get_constraintdef(oid) ILIKE '%source%')
  LOOP
    IF rec.conname <> 'chk_attendance_source' OR rec.def <> expected_def THEN
      EXECUTE format('ALTER TABLE lop_hoc.attendance_records DROP CONSTRAINT %I', rec.conname);
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'lop_hoc.attendance_records'::regclass AND conname = 'chk_attendance_source'
  ) THEN
    ALTER TABLE lop_hoc.attendance_records
      ADD CONSTRAINT chk_attendance_source
      CHECK (source IN ('manual', 'zoom_webhook', 'csv_import', 'self_checkin'));
  END IF;
END $$;

COMMIT;
