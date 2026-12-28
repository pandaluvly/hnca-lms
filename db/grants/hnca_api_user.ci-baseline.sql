-- NGUỒN SỰ THẬT DUY NHẤT cho quyền `hnca_api_user` (DB test VÀ production) — job `api` VÀ `rao-cung` trong
-- `.github/workflows/ci.yml` đều `psql -f` đúng file này, không hai bản chép tay lệch nhau.
--
-- Kết quả cuối khớp production: SELECT/INSERT/UPDATE trên 4 schema nghiệp vụ (không TRUNCATE/
-- TRIGGER/REFERENCES), DELETE chỉ trên `lop_hoc.assignment_submission_drafts` và
-- `lop_hoc.session_staff`. `tests/invariants/db-least-privilege.test.mjs` canh đúng
-- bộ quyền này trên chính DB đã chạy file này.
--
-- Dòng GRANT ALL cuối file over-grant TẠM 4 bảng mà migration 010/014/024/026 phải REVOKE — không có
-- bước đó thì REVOKE của 010/014 không có gì thật để làm, và test least-privilege của chúng
-- (vd `SEC-AUDIT-04b`) xanh dù migration bị đục rỗng. BẮT BUỘC chạy migration 010, 014, 024, 025, 026, 027, 028 rồi 031
-- (đúng thứ tự) NGAY SAU file này — file này không tự re-apply chúng. `assistant_turns` nhận UPDATE từ
-- dòng GRANT trên bảng; migration 025 REVOKE nó, chỉ để lại SELECT/INSERT/DELETE. Migration 027
-- giữ `assistant_agy_daily` ở đúng SELECT/INSERT/UPDATE và không DELETE. Migration 028 siết lại
-- `assistant_turns` sau backfill để API vẫn chỉ SELECT/INSERT/DELETE. Migration 029 siết bảng
-- outbox tệp Bé Thông: API chỉ SELECT cột `tep_key`, INSERT và DELETE; baseline phải tái lập
-- đúng bộ quyền đó sau GRANT-wide ở dưới để DB CI khớp production.
--
-- Điều kiện chạy: role `hnca_api_user` đã tồn tại (LOGIN, tạo tay ngoài migration) VÀ
-- `db/run-migrations.mjs` đã chạy xong (cần schema/bảng có sẵn, gồm schema `auth` của migration 013).
--
-- File này cũng là bản khai quyền của `hnca_api_user` trên production: production có đúng các
-- quyền dưới đây (schema `auth`, sequence, default privileges) — đối chiếu bằng
-- `pg_class.relacl`/`pg_default_acl`. Áp lên production theo cùng trình tự CI: file này bằng role
-- `postgres`, rồi chạy lại các migration siết quyền liệt kê ở trên.

GRANT USAGE ON SCHEMA he_thong, lop_hoc, dang_ky, ho_tro TO hnca_api_user;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA he_thong, lop_hoc, dang_ky, ho_tro TO hnca_api_user;
GRANT SELECT, INSERT, UPDATE ON lop_hoc.programs TO hnca_api_user;
GRANT SELECT, INSERT, DELETE ON lop_hoc.cohort_curriculum_access TO hnca_api_user;
REVOKE UPDATE ON lop_hoc.cohort_curriculum_access FROM hnca_api_user;
GRANT SELECT, INSERT, UPDATE ON lop_hoc.submission_upload_links TO hnca_api_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON lop_hoc.session_staff TO hnca_api_user;
GRANT DELETE ON lop_hoc.trainer_assignments TO hnca_api_user;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA he_thong, lop_hoc, dang_ky, ho_tro
  GRANT SELECT, INSERT, UPDATE ON TABLES TO hnca_api_user;

-- Better Auth: CRUD trên 4 bảng lõi của schema `auth` (migration 013) và 7 bảng của plugin OAuth
-- provider (migration 040) — cùng bộ quyền hai migration đó cấp.
GRANT USAGE ON SCHEMA auth TO hnca_api_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth.account, auth.session, auth."user", auth.verification
  TO hnca_api_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth."oauthClient", auth."oauthResource",
  auth."oauthClientResource", auth."oauthRefreshToken", auth."oauthAccessToken", auth."oauthConsent",
  auth."oauthClientAssertion"
  TO hnca_api_user;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA auth
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO hnca_api_user;

-- Sequence: SELECT/UPDATE/USAGE trên mọi sequence của 4 schema nghiệp vụ, trừ hai ngoại lệ ngay dưới.
GRANT SELECT, UPDATE, USAGE ON ALL SEQUENCES IN SCHEMA he_thong, lop_hoc, dang_ky, ho_tro TO hnca_api_user;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA he_thong, lop_hoc, dang_ky, ho_tro
  GRANT SELECT, UPDATE, USAGE ON SEQUENCES TO hnca_api_user;
-- `audit_logs` chỉ ghi thêm: không được chỉnh bộ đếm id (migration 010 cũng REVOKE dòng này).
REVOKE UPDATE ON SEQUENCE he_thong.audit_logs_id_seq FROM hnca_api_user;
-- `assistant_turns` dùng identity, API INSERT không cần quyền trên sequence (migration 025/028).
REVOKE ALL ON SEQUENCE he_thong.assistant_turns_id_seq FROM hnca_api_user;

-- `zalo_display_names` là view chỉ đọc (migration 023): giữ SELECT, gỡ phần INSERT/UPDATE mà
-- dòng GRANT trên tất cả bảng vừa cấp cho nó.
REVOKE INSERT, UPDATE ON he_thong.zalo_display_names FROM hnca_api_user;

-- Over-grant tạm, migration 010/014 REVOKE lại ngay sau — xem đầu file. `zalo_link_phone_attempts`
-- chỉ được SELECT/INSERT: migration 024 REVOKE phần UPDATE mà dòng GRANT trên vừa cấp.
GRANT ALL ON he_thong.audit_logs, he_thong.zalo_inbox_events, he_thong.zalo_privacy_notices,
  he_thong.zalo_link_phone_attempts TO hnca_api_user;

REVOKE ALL ON he_thong.tep_tro_ly_cho_xoa FROM hnca_api_user;
GRANT SELECT (tep_key), INSERT, DELETE ON he_thong.tep_tro_ly_cho_xoa TO hnca_api_user;
