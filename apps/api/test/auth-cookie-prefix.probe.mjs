import { randomBytes } from "node:crypto";
import { createAuth } from "../src/modules/auth/auth.config.ts";
import { createBetterAuthPool } from "../src/modules/auth/auth.pool.ts";

/**
 * Probe kiểm tra quy ước đặt tên và cờ thuộc tính của cookie Better Auth (Task 1).
 *
 * Yêu cầu:
 * 1. Cookie session mang tên chính xác `__Host-better-auth.session_token`,
 *    không có thuộc tính domain, secure: true, path: "/".
 * 2. Mọi cookie Better Auth phát hành (bao gồm cả cookie `state` sinh động)
 *    phải có tiền tố `__Host-` hoặc `__Secure-`.
 * 3. Mọi cookie (kể cả cookie sinh động) phải có cờ `secure: true`.
 * 4. Mọi cookie mang tiền tố `__Host-` phải tuân thủ đầy đủ hợp đồng RFC 6265bis:
 *    secure: true, không có thuộc tính domain (domain === undefined), path: "/".
 *
 * Probe thoát với mã lỗi khác 0 khi có bất kỳ assertion nào thất bại.
 */

async function main() {
  // `createAuth` NHẬN pool (đổi 2026-09-07 để pool có chủ và đóng được lúc tắt máy). Probe này
  // từng truyền `databaseUrl` và VẪN XANH sau khi chữ ký đổi — vì nó chỉ đọc tên/cờ cookie, chưa
  // chạm database, nên `pool: undefined` không lộ ra ở đâu cả. Review độc lập bắt đúng ca "xanh
  // giả" đó. Dùng pool THẬT (không kết nối, chỉ khởi tạo) để probe đi qua cùng đường với
  // production.
  const pool = createBetterAuthPool(
    "postgres://fake-user:fake-pass@127.0.0.1:5432/fake_db",
  );
  const testInput = {
    pool,
    secret: randomBytes(32).toString("hex"),
    baseUrl: "https://app.hungnghiepcungai.com",
    googleClientId: "test-google-client-id",
    googleClientSecret: "test-google-client-secret",
  };

  const auth = createAuth(testInput);
  const ctx = await auth.$context;

  try {
    const sessionToken = ctx.authCookies?.sessionToken;
    if (!sessionToken) {
      console.error("[PROBE FAIL] authCookies.sessionToken is missing");
      process.exit(1);
    }

    // --- Requirement 1: Session cookie verification ---
    // Kiểm tra tên chính xác và thuộc tính RFC 6265bis (__Host- cấm domain, đòi path=/)
    const expectedSessionTokenName = "__Host-better-auth.session_token";
    if (sessionToken.name !== expectedSessionTokenName) {
      console.error(
        `[PROBE FAIL: REQ 1] session cookie name must be exactly '${expectedSessionTokenName}', got '${sessionToken.name}'`
      );
      process.exit(1);
    }

    if (sessionToken.attributes?.domain !== undefined) {
      console.error(
        `[PROBE FAIL: REQ 1] session cookie must NOT have domain attribute, got '${sessionToken.attributes.domain}'`
      );
      process.exit(1);
    }

    if (sessionToken.attributes?.path !== "/") {
      console.error(
        `[PROBE FAIL: REQ 1] session cookie must have path: '/', got '${sessionToken.attributes?.path}'`
      );
      process.exit(1);
    }

    // --- Thu thập toàn bộ cookie (tĩnh từ authCookies và sinh động từ createAuthCookie) ---
    const allCookies = [
      ...Object.entries(ctx.authCookies).map(([key, c]) => ({
        source: `authCookies.${key}`,
        name: c.name,
        attributes: c.attributes,
      })),
      (() => {
        const stateCookie = ctx.createAuthCookie("state");
        return {
          source: 'createAuthCookie("state")',
          name: stateCookie.name,
          attributes: stateCookie.attributes,
        };
      })(),
      (() => {
        const oauthStateCookie = ctx.createAuthCookie("oauth_state");
        return {
          source: 'createAuthCookie("oauth_state")',
          name: oauthStateCookie.name,
          attributes: oauthStateCookie.attributes,
        };
      })(),
    ];

    // --- Requirement 2: Cookie prefix verification ---
    // Mọi cookie Better Auth phát hành phải mang tiền tố __Host- hoặc __Secure-
    const bareCookies = allCookies.filter(
      (c) => !c.name.startsWith("__Host-") && !c.name.startsWith("__Secure-")
    );
    if (bareCookies.length > 0) {
      const details = bareCookies
        .map((c) => `${c.source} ('${c.name}')`)
        .join(", ");
      console.error(
        `[PROBE FAIL: REQ 2] cookies without __Host- or __Secure- prefix: ${details}`
      );
      process.exit(1);
    }

    // --- Requirement 3: Cookie secure flag verification ---
    // Mọi cookie (kể cả cookie sinh động) phải có secure: true
    const insecureCookies = allCookies.filter(
      (c) => c.attributes?.secure !== true
    );
    if (insecureCookies.length > 0) {
      const details = insecureCookies
        .map((c) => `${c.source} ('${c.name}', secure: ${c.attributes?.secure})`)
        .join(", ");
      console.error(
        `[PROBE FAIL: REQ 3] cookies without secure: true: ${details}`
      );
      process.exit(1);
    }

    // --- Requirement 4: Full RFC 6265bis __Host- contract verification for all __Host- cookies ---
    // Mọi cookie mang tiền tố __Host- phải tuân thủ nghiêm ngặt hợp đồng trình duyệt:
    // 1. secure: true (cờ Secure)
    // 2. domain === undefined (cấm thuộc tính Domain)
    // 3. path === "/" (đòi thuộc tính Path=/)
    const hostCookies = allCookies.filter((c) => c.name.startsWith("__Host-"));

    const hostDomainViolations = hostCookies.filter(
      (c) => c.attributes?.domain !== undefined
    );
    if (hostDomainViolations.length > 0) {
      const details = hostDomainViolations
        .map((c) => `${c.source} ('${c.name}', domain: '${c.attributes?.domain}')`)
        .join(", ");
      console.error(
        `[PROBE FAIL: REQ 4] __Host- cookie broke domain rule (must NOT have domain attribute): ${details}`
      );
      process.exit(1);
    }

    const hostPathViolations = hostCookies.filter(
      (c) => c.attributes?.path !== "/"
    );
    if (hostPathViolations.length > 0) {
      const details = hostPathViolations
        .map((c) => `${c.source} ('${c.name}', path: '${c.attributes?.path}')`)
        .join(", ");
      console.error(
        `[PROBE FAIL: REQ 4] __Host- cookie broke path rule (must have path: '/'): ${details}`
      );
      process.exit(1);
    }

    const hostSecureViolations = hostCookies.filter(
      (c) => c.attributes?.secure !== true
    );
    if (hostSecureViolations.length > 0) {
      const details = hostSecureViolations
        .map((c) => `${c.source} ('${c.name}', secure: ${c.attributes?.secure})`)
        .join(", ");
      console.error(
        `[PROBE FAIL: REQ 4] __Host- cookie broke secure rule (must have secure: true): ${details}`
      );
      process.exit(1);
    }

    console.log("[PROBE OK] All cookie requirements verified successfully:");
    console.log(
      `  - Req 1: Session token is '${sessionToken.name}' with path='/' and no domain`
    );
    console.log(
      `  - Req 2: All ${allCookies.length} cookies have __Host- or __Secure- prefix:`
    );
    for (const c of allCookies) {
      console.log(`      * ${c.source}: ${c.name}`);
    }
    console.log(
      `  - Req 3: All ${allCookies.length} cookies have secure: true`
    );
    console.log(
      `  - Req 4: All ${hostCookies.length} __Host- cookies satisfy RFC 6265bis contract (no domain, path='/', secure=true)`
    );
  } finally {
    if (ctx.options?.database && typeof ctx.options.database.end === "function") {
      await ctx.options.database.end();
    }
  }
}

main().catch((err) => {
  console.error("[PROBE ERROR]", err);
  process.exit(1);
});
