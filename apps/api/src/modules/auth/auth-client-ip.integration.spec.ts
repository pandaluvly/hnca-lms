import { getIP } from "better-auth/api";
import { Pool } from "pg";
import { createAuth } from "./auth.config";

/**
 * IP Better Auth ghi vào phiên và dùng cho rate limit, tính từ cấu hình thật của `createAuth`:
 * chỉ đọc `CF-Connecting-IP` (`.ai/DC-ip-that-sau-cloudflare.md` §8).
 */
const databaseUrl = process.env.DATABASE_URL;
const runWhenDatabase = databaseUrl ? describe : describe.skip;

runWhenDatabase("Better Auth — IP người dùng sau Cloudflare", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const auth = createAuth({
    pool,
    secret: "auth-client-ip-spec-secret-0123456789abcdef",
    baseUrl: "https://app.example.test",
    googleClientId: "spec-client",
    googleClientSecret: "spec-secret",
  });
  const ipOf = (headers: Record<string, string>) => getIP(new Headers(headers), auth.options);

  afterAll(async () => pool.end());

  it("lấy IPv4 người dùng từ CF-Connecting-IP", () => {
    expect(ipOf({ "cf-connecting-ip": "198.51.100.67", "x-forwarded-for": "198.51.100.67, 172.70.208.12" })).toBe("198.51.100.67");
  });

  it("lấy IPv6 người dùng từ CF-Connecting-IP (Better Auth gom về dải /64)", () => {
    expect(ipOf({ "cf-connecting-ip": "2001:ee0:54a2:ebf0:899f:ff27:5ed3:8e60" })).toBe("2001:0ee0:54a2:ebf0:0000:0000:0000:0000");
  });

  it("XFF bịa đi kèm CF-Connecting-IP thật ⇒ lấy CF-Connecting-IP", () => {
    expect(ipOf({ "cf-connecting-ip": "198.51.100.67", "x-forwarded-for": "1.2.3.4, 198.51.100.67, 172.70.208.12" })).toBe("198.51.100.67");
  });

  it("không có CF-Connecting-IP ⇒ không tin X-Forwarded-For hay True-Client-IP (test env trả localhost)", () => {
    expect(ipOf({ "x-forwarded-for": "1.2.3.4", "true-client-ip": "1.2.3.4" })).toBe("127.0.0.1");
  });
});
