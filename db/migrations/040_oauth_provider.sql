-- =============================================================================
-- HNCA — Migration 040: bảng của plugin `@better-auth/oauth-provider` trong schema `auth`
-- =============================================================================
-- Nguồn quyết định : .ai/DR-programs-va-mcp.md D2 · .ai/PLAN-programs-va-mcp.md Task 2
--
-- Hình dạng DDL: sinh bằng `getMigrations(auth.options).compileMigrations()` của
--   `better-auth@1.7.2` với `@better-auth/oauth-provider@1.7.2` và đúng `createAuth()` của
--   `apps/api/src/modules/auth/auth.config.ts`, chạy trên một Postgres chỉ có migration 013.
--   Ở đây thêm schema qualifier `auth.` và `IF NOT EXISTS`; tên bảng/cột, kiểu, NOT NULL, FK và
--   ON DELETE giữ nguyên văn bản sinh ra. `tests/invariants/db-oauth-040.test.mjs` chạy lại
--   `getMigrations` trên DB đã migrate và đòi kết quả rỗng, rồi chạy plugin thật trên DB đó.
--   Đổi cấu hình plugin ⇒ sinh lại và so, không sửa tay theo trí nhớ.
--
-- Access token là OPAQUE (`disableJwtPlugin: true`) nên KHÔNG có bảng `jwks`.
--
-- Tên giữ camelCase trong ngoặc kép — Better Auth sinh câu lệnh bám đúng các định danh này.
--
-- Idempotent : db/run-migrations.mjs replay TẤT CẢ file .sql mỗi lần chạy, không có ledger.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS auth."oauthClient" (
  "id"                               TEXT NOT NULL PRIMARY KEY,
  "clientId"                         TEXT NOT NULL UNIQUE,
  "clientSecret"                     TEXT,
  "clientDiscoveryId"                TEXT,
  "disabled"                         BOOLEAN,
  "skipConsent"                      BOOLEAN,
  "enableEndSession"                 BOOLEAN,
  "subjectType"                      TEXT,
  "scopes"                           JSONB,
  "clientCredentialsScopes"          JSONB,
  "userId"                           TEXT REFERENCES auth."user"("id") ON DELETE CASCADE,
  "createdAt"                        TIMESTAMPTZ,
  "updatedAt"                        TIMESTAMPTZ,
  "name"                             TEXT,
  "uri"                              TEXT,
  "icon"                             TEXT,
  "contacts"                         JSONB,
  "tos"                              TEXT,
  "policy"                           TEXT,
  "softwareId"                       TEXT,
  "softwareVersion"                  TEXT,
  "softwareStatement"                TEXT,
  "redirectUris"                     JSONB NOT NULL,
  "postLogoutRedirectUris"           JSONB,
  "backchannelLogoutUri"             TEXT,
  "backchannelLogoutSessionRequired" BOOLEAN,
  "tokenEndpointAuthMethod"          TEXT,
  "applicationType"                  TEXT,
  "jwks"                             TEXT,
  "jwksUri"                          TEXT,
  "grantTypes"                       JSONB,
  "responseTypes"                    JSONB,
  "requirePKCE"                      BOOLEAN,
  "dpopBoundAccessTokens"            BOOLEAN,
  "referenceId"                      TEXT,
  "metadata"                         JSONB
);

CREATE TABLE IF NOT EXISTS auth."oauthResource" (
  "id"                            TEXT NOT NULL PRIMARY KEY,
  "identifier"                    TEXT NOT NULL UNIQUE,
  "name"                          TEXT NOT NULL,
  "accessTokenTtl"                INTEGER,
  "refreshTokenTtl"               INTEGER,
  "signingAlgorithm"              TEXT,
  "signingKeyId"                  TEXT,
  "allowedScopes"                 JSONB,
  "customClaims"                  JSONB,
  "dpopBoundAccessTokensRequired" BOOLEAN,
  "disabled"                      BOOLEAN,
  "createdAt"                     TIMESTAMPTZ,
  "updatedAt"                     TIMESTAMPTZ,
  "policyVersion"                 INTEGER,
  "metadata"                      JSONB
);

CREATE TABLE IF NOT EXISTS auth."oauthClientResource" (
  "id"         TEXT NOT NULL PRIMARY KEY,
  "clientId"   TEXT NOT NULL REFERENCES auth."oauthClient"("clientId") ON DELETE CASCADE,
  "resourceId" TEXT NOT NULL REFERENCES auth."oauthResource"("identifier") ON DELETE CASCADE,
  "metadata"   JSONB,
  "createdAt"  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS auth."oauthRefreshToken" (
  "id"                      TEXT NOT NULL PRIMARY KEY,
  "token"                   TEXT NOT NULL UNIQUE,
  "clientId"                TEXT NOT NULL REFERENCES auth."oauthClient"("clientId") ON DELETE CASCADE,
  "sessionId"               TEXT REFERENCES auth."session"("id") ON DELETE SET NULL,
  "userId"                  TEXT NOT NULL REFERENCES auth."user"("id") ON DELETE CASCADE,
  "referenceId"             TEXT,
  "authorizationCodeId"     TEXT,
  "resources"               JSONB,
  "requestedUserInfoClaims" JSONB,
  "expiresAt"               TIMESTAMPTZ NOT NULL,
  "createdAt"               TIMESTAMPTZ NOT NULL,
  "revoked"                 TIMESTAMPTZ,
  "rotatedAt"               TIMESTAMPTZ,
  "rotationReplayResponse"  TEXT,
  "rotationReplayExpiresAt" TIMESTAMPTZ,
  "authTime"                TIMESTAMPTZ,
  "confirmation"            JSONB,
  "scopes"                  JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS auth."oauthAccessToken" (
  "id"                      TEXT NOT NULL PRIMARY KEY,
  "token"                   TEXT NOT NULL UNIQUE,
  "clientId"                TEXT NOT NULL REFERENCES auth."oauthClient"("clientId") ON DELETE CASCADE,
  "sessionId"               TEXT REFERENCES auth."session"("id") ON DELETE SET NULL,
  "userId"                  TEXT REFERENCES auth."user"("id") ON DELETE CASCADE,
  "referenceId"             TEXT,
  "authorizationCodeId"     TEXT,
  "resources"               JSONB,
  "requestedUserInfoClaims" JSONB,
  "refreshId"               TEXT REFERENCES auth."oauthRefreshToken"("id") ON DELETE CASCADE,
  "expiresAt"               TIMESTAMPTZ NOT NULL,
  "createdAt"               TIMESTAMPTZ NOT NULL,
  "revoked"                 TIMESTAMPTZ,
  "confirmation"            JSONB,
  "scopes"                  JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS auth."oauthConsent" (
  "id"                      TEXT NOT NULL PRIMARY KEY,
  "clientId"                TEXT NOT NULL REFERENCES auth."oauthClient"("clientId") ON DELETE CASCADE,
  "userId"                  TEXT REFERENCES auth."user"("id") ON DELETE CASCADE,
  "referenceId"             TEXT,
  "resources"               JSONB,
  "requestedUserInfoClaims" JSONB,
  "scopes"                  JSONB NOT NULL,
  "createdAt"               TIMESTAMPTZ NOT NULL,
  "updatedAt"               TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS auth."oauthClientAssertion" (
  "id"        TEXT NOT NULL PRIMARY KEY,
  "expiresAt" TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS "oauthClient_userId_idx"                    ON auth."oauthClient"("userId");
CREATE INDEX IF NOT EXISTS "oauthClientResource_clientId_idx"          ON auth."oauthClientResource"("clientId");
CREATE INDEX IF NOT EXISTS "oauthClientResource_resourceId_idx"        ON auth."oauthClientResource"("resourceId");
CREATE INDEX IF NOT EXISTS "oauthRefreshToken_clientId_idx"            ON auth."oauthRefreshToken"("clientId");
CREATE INDEX IF NOT EXISTS "oauthRefreshToken_sessionId_idx"           ON auth."oauthRefreshToken"("sessionId");
CREATE INDEX IF NOT EXISTS "oauthRefreshToken_userId_idx"              ON auth."oauthRefreshToken"("userId");
CREATE INDEX IF NOT EXISTS "oauthRefreshToken_authorizationCodeId_idx" ON auth."oauthRefreshToken"("authorizationCodeId");
CREATE INDEX IF NOT EXISTS "oauthAccessToken_clientId_idx"             ON auth."oauthAccessToken"("clientId");
CREATE INDEX IF NOT EXISTS "oauthAccessToken_sessionId_idx"            ON auth."oauthAccessToken"("sessionId");
CREATE INDEX IF NOT EXISTS "oauthAccessToken_userId_idx"               ON auth."oauthAccessToken"("userId");
CREATE INDEX IF NOT EXISTS "oauthAccessToken_authorizationCodeId_idx"  ON auth."oauthAccessToken"("authorizationCodeId");
CREATE INDEX IF NOT EXISTS "oauthAccessToken_refreshId_idx"            ON auth."oauthAccessToken"("refreshId");
CREATE INDEX IF NOT EXISTS "oauthConsent_clientId_idx"                 ON auth."oauthConsent"("clientId");
CREATE INDEX IF NOT EXISTS "oauthConsent_userId_idx"                   ON auth."oauthConsent"("userId");
-- Plugin dựa vào duy nhất một dòng cho mỗi cặp (client, tài nguyên) khi kiểm client đã được nối
-- với tài nguyên chưa (`enforcePerClientResources`).
CREATE UNIQUE INDEX IF NOT EXISTS "oauthClientResource_clientId_resourceId_uidx"
  ON auth."oauthClientResource"("clientId", "resourceId");

-- Quyền cho role runtime của hnca-api: Better Auth đọc/ghi/xoá cả 7 bảng (tạo client khi DCR,
-- cấp/thu hồi token, dọn mã xác nhận). Cùng khuôn có điều kiện của migration 013.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON
      auth."oauthClient", auth."oauthResource", auth."oauthClientResource",
      auth."oauthRefreshToken", auth."oauthAccessToken", auth."oauthConsent",
      auth."oauthClientAssertion"
      TO hnca_api_user';
  ELSE
    RAISE NOTICE 'Migration 040: role hnca_api_user chưa tồn tại — bỏ qua GRANT trên bảng OAuth của schema auth. PHẢI chạy lại migration này SAU khi tạo role, nếu không Better Auth sẽ permission denied trên production.';
  END IF;
END
$$;

COMMIT;
