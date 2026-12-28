import type { Request } from "express";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { buildWebAuditContext } from "./audit-context.util";

const USER: ResolvedWebUser = {
  userId: "42",
  authUserId: "auth-42",
  email: "admin@hnca.test",
  roles: ["academic_admin"],
};

const TRAEFIK = "10.0.1.5";
const CF_EDGE = "172.70.208.12";
const CF_EDGE_V6 = "2a06:98c0:3600::103";
const CLIENT = "198.51.100.67";
const FAKE = "1.2.3.4";

/** Request với socket thật (`remoteAddress`); không mock `req.ip`/`req.ips` vì resolver không đọc chúng. */
function makeReq(
  over: { socket?: string; xff?: string; cf?: string; ua?: string | null } = {},
): Request {
  const headers: Record<string, string> = {};
  if (over.ua !== null) headers["user-agent"] = over.ua ?? "Mozilla/5.0 (jest)";
  if (over.xff !== undefined) headers["x-forwarded-for"] = over.xff;
  if (over.cf !== undefined) headers["cf-connecting-ip"] = over.cf;
  return {
    socket: { remoteAddress: over.socket ?? TRAEFIK },
    ip: "should-not-be-read",
    ips: ["should-not-be-read"],
    headers,
  } as unknown as Request;
}

const ipOf = (over: Parameters<typeof makeReq>[0]) => buildWebAuditContext(USER, makeReq(over)).ipAddress;

describe("buildWebAuditContext (SEC-AUDIT-01, DC-ip-that-sau-cloudflare §8)", () => {
  it("actorId lấy từ ResolvedWebUser.userId (BigInt), user_agent lấy từ header", () => {
    const ctx = buildWebAuditContext(USER, makeReq());
    expect(ctx.actorId).toBe(42n);
    expect(ctx.userAgent).toBe("Mozilla/5.0 (jest)");
  });

  it("qua Cloudflare: lấy CF-Connecting-IP", () => {
    expect(ipOf({ xff: `${CLIENT}, ${CF_EDGE}`, cf: CLIENT })).toBe(CLIENT);
  });

  it("qua Cloudflare với XFF bịa: lấy CF-Connecting-IP, không lấy phần tử nào của XFF", () => {
    expect(ipOf({ xff: `${FAKE}, ${CLIENT}, ${CF_EDGE}`, cf: CLIENT })).toBe(CLIENT);
  });

  it("qua Worker: CF-Connecting-IP là IP Worker do Cloudflare ghi đè, XFF bịa bị bỏ qua", () => {
    expect(ipOf({ xff: `${FAKE}, ${CF_EDGE_V6}`, cf: CF_EDGE_V6 })).toBe(CF_EDGE_V6);
  });

  it("hop Cloudflare nhưng thiếu CF-Connecting-IP ⇒ null, không tin XFF bịa", () => {
    expect(ipOf({ xff: `${FAKE}, ${CF_EDGE}` })).toBeNull();
  });

  it("hop Cloudflare nhưng CF-Connecting-IP không phải IP ⇒ null", () => {
    expect(ipOf({ xff: `${CLIENT}, ${CF_EDGE}`, cf: "not-an-ip" })).toBeNull();
  });

  it("hop phải nhất không phải Cloudflare ⇒ lấy hop Traefik ghi, bỏ qua CF-Connecting-IP bịa", () => {
    expect(ipOf({ xff: `${FAKE}, 203.0.113.9`, cf: FAKE })).toBe("203.0.113.9");
  });

  it("request nội bộ không qua Traefik/Cloudflare (không XFF) ⇒ socket, kể cả có CF-Connecting-IP bịa", () => {
    expect(ipOf({ socket: "172.18.0.7", cf: FAKE })).toBe("172.18.0.7");
  });

  it("socket ::ffff:IPv4 được chuẩn hoá", () => {
    expect(ipOf({ socket: "::ffff:127.0.0.1" })).toBe("127.0.0.1");
    expect(ipOf({ socket: "::ffff:10.0.1.5", xff: `${CLIENT}, ${CF_EDGE}`, cf: CLIENT })).toBe(CLIENT);
  });

  it("socket công khai (không qua Traefik) ⇒ socket, không đọc header nào", () => {
    expect(ipOf({ socket: "203.0.113.50", xff: `${FAKE}, ${CF_EDGE}`, cf: FAKE })).toBe("203.0.113.50");
  });

  it("hop phải nhất của XFF không phải IP ⇒ null", () => {
    expect(ipOf({ xff: "garbage" })).toBeNull();
  });

  it("thiếu header user-agent -> null, KHÔNG phải undefined/chuỗi rỗng", () => {
    expect(buildWebAuditContext(USER, makeReq({ ua: null })).userAgent).toBeNull();
  });
});
