-- =============================================================================
-- HNCA — Migration 019: Liên kết tài khoản Zalo với học viên
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS he_thong.zalo_links (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  zalo_user_id TEXT NOT NULL,
  linked_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  linked_via   TEXT NOT NULL,
  unlinked_at  TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_zalo_links_active_zalo_user_id
  ON he_thong.zalo_links (zalo_user_id)
  WHERE unlinked_at IS NULL;

CREATE TABLE IF NOT EXISTS he_thong.zalo_link_requests (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  zalo_user_id TEXT NOT NULL,
  sdt_khai     TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at  TIMESTAMPTZ,
  resolved_by  BIGINT REFERENCES he_thong.nguoi_dung(id),
  CONSTRAINT chk_zalo_link_requests_status
    CHECK (status IN ('pending', 'approved', 'rejected'))
);

CREATE INDEX IF NOT EXISTS idx_zalo_link_requests_zalo_user_id
  ON he_thong.zalo_link_requests (zalo_user_id);

COMMENT ON TABLE he_thong.zalo_links IS
  'Liên kết hiện tại hoặc đã gỡ mềm giữa một tài khoản Zalo và một học viên.';

COMMENT ON COLUMN he_thong.zalo_links.unlinked_at IS
  'Thời điểm gỡ mềm; liên kết có giá trị này không còn giữ zalo_user_id độc quyền.';

COMMENT ON TABLE he_thong.zalo_link_requests IS
  'Yêu cầu liên kết Zalo cần được quyết định hoặc xử lý bởi staff.';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON he_thong.zalo_links, he_thong.zalo_link_requests TO hnca_api_user';
  ELSE
    RAISE NOTICE 'Migration 019: role hnca_api_user chưa tồn tại — bỏ qua GRANT trên bảng liên kết Zalo.';
  END IF;
END $$;

COMMIT;
