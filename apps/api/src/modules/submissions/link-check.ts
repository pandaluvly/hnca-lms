import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import type { IncomingMessage } from "node:http";
import { BlockList, isIP } from "node:net";
import { Logger } from "@nestjs/common";

/**
 * Kiểm link bài nộp trước khi nhận (`.ai/DC-nop-bai-qua-zalo.md` §2 C1–C4).
 *
 * - Chỉ `https`, host thuộc `LINK_NOP_BAI_HOST_CHO_PHEP`.
 * - GET không cookie, trần 5 s cho cả chuỗi, đọc tối đa 64 KB body rồi bỏ.
 * - Tự theo redirect (tối đa 3 bước). Mỗi bước kiểm lại host và MỌI địa chỉ DNS trả về; kết nối
 *   tới đúng địa chỉ đã kiểm (không phân giải lần hai) để DNS rebinding không đổi được đích.
 * - Không log URL hay body; log chỉ enum kết quả.
 */

/** Host được nhận làm link bài nộp. Thêm host mới: sửa đúng chỗ này. */
export const LINK_NOP_BAI_HOST_CHO_PHEP: readonly string[] = [
  "drive.google.com",
  "docs.google.com",
  "canva.com",
  "www.canva.com",
  "youtube.com",
  "www.youtube.com",
  "youtu.be",
];

export type LinkCheckResult = "ok" | "private" | "blocked" | "timeout" | "not_allowed";

export const LINK_CHECK_TIMEOUT_MS = 5_000;
export const LINK_CHECK_MAX_BODY_BYTES = 64 * 1024;
export const LINK_CHECK_MAX_REDIRECTS = 3;

/** Trang đăng nhập mà link riêng tư chuyển tới — coi là `private`, không phải host lạ. */
const LOGIN_HOSTS = new Set(["accounts.google.com"]);
const CANVA_HOSTS = new Set(["canva.com", "www.canva.com"]);

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export interface LinkRequestTarget {
  /** Địa chỉ đã qua kiểm tra — transport PHẢI kết nối tới đúng địa chỉ này. */
  address: ResolvedAddress;
  url: URL;
  signal: AbortSignal;
}

export interface LinkResponse {
  status: number;
  location: string | null;
  /** Đọc tối đa `maxBytes` rồi đóng kết nối; trả số byte đã đọc. */
  drain(maxBytes: number): Promise<number>;
}

export interface LinkCheckDeps {
  resolve?: (hostname: string) => Promise<ResolvedAddress[]>;
  transport?: (target: LinkRequestTarget) => Promise<LinkResponse>;
  timeoutMs?: number;
}

const logger = new Logger("LinkCheck");

const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT, gồm Tailscale
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, gồm metadata 169.254.169.254
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  BLOCKED.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7], // ULA, gồm Tailscale fd7a:115c:a1e0::/48 và metadata fd00:ec2::254
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  BLOCKED.addSubnet(net, prefix, "ipv6");
}

/** IPv4 nhúng trong IPv6 (mapped `::ffff:a.b.c.d`, NAT64 `64:ff9b::/96`, compat `::a.b.c.d`). */
function embeddedIpv4(address: string): string | null {
  const lower = address.toLowerCase();
  const dotted = /^(?:::ffff:|64:ff9b::|::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (dotted) return dotted[1]!;
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const hi = parseInt(hex[1]!, 16);
    const lo = parseInt(hex[2]!, 16);
    return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  }
  return null;
}

/** `true` nếu địa chỉ thuộc dải nội bộ/loopback/link-local/CGNAT/multicast/tài liệu, hoặc không phải IP. */
export function laDiaChiCam(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return BLOCKED.check(address, "ipv4");
  if (family === 6) {
    const v4 = embeddedIpv4(address);
    if (v4 !== null) return laDiaChiCam(v4);
    if (address.toLowerCase().startsWith("64:ff9b:")) return true;
    return BLOCKED.check(address, "ipv6");
  }
  return true;
}

function hostDuocPhep(url: URL): boolean {
  return url.protocol === "https:" && url.port === "" && url.username === "" && url.password === ""
    && LINK_NOP_BAI_HOST_CHO_PHEP.includes(url.hostname.toLowerCase());
}

function laTrangDangNhap(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  if (LOGIN_HOSTS.has(host)) return true;
  return CANVA_HOSTS.has(host) && /^\/(?:[a-z]{2}(?:_[a-z]{2})?\/)?login(?:\/|$)/i.test(url.pathname);
}

async function defaultResolve(hostname: string): Promise<ResolvedAddress[]> {
  const rows = await dnsLookup(hostname, { all: true, verbatim: true });
  return rows.map((row) => ({ address: row.address, family: row.family === 6 ? 6 : 4 }));
}

/** Bọc `IncomingMessage` thành `LinkResponse` — dùng chung cho mọi transport HTTP(S). */
export function wrapResponse(res: IncomingMessage): LinkResponse {
  const location = res.headers.location;
  return {
    status: res.statusCode ?? 0,
    location: typeof location === "string" ? location : null,
    drain: (maxBytes) =>
      new Promise((resolve) => {
        let read = 0;
        const done = (): void => {
          res.removeAllListeners("data");
          res.destroy();
          resolve(read);
        };
        res.on("data", (chunk: Buffer) => {
          read += chunk.length;
          if (read >= maxBytes) done();
        });
        res.once("end", done);
        res.once("error", done);
        res.once("close", done);
      }),
  };
}

/**
 * Transport HTTPS mặc định: kết nối tới `target.address` qua `lookup` cố định (không hỏi DNS lần
 * hai), SNI + kiểm chứng chỉ theo hostname của URL, không gửi cookie hay thông tin xác thực.
 * `ca`/`port`: chỉ dùng trong test (tin chứng chỉ tự ký, server cục bộ); mặc định CA hệ thống, cổng 443.
 */
export function createHttpsTransport(options: { ca?: string | Buffer; port?: number } = {}) {
  return (target: LinkRequestTarget): Promise<LinkResponse> =>
    new Promise((resolve, reject) => {
      const { address, url, signal } = target;
      const req = httpsRequest(
        {
          protocol: "https:",
          hostname: url.hostname,
          servername: url.hostname,
          port: options.port ?? 443,
          path: `${url.pathname}${url.search}`,
          method: "GET",
          headers: { host: url.hostname, "user-agent": "HNCA-link-check/1.0", accept: "text/html,*/*" },
          agent: false,
          signal,
          ca: options.ca,
          lookup: (_hostname, opts, callback) => {
            if ((opts as { all?: boolean }).all) {
              (callback as unknown as (err: null, addresses: Array<{ address: string; family: number }>) => void)(
                null,
                [{ address: address.address, family: address.family }],
              );
            } else {
              callback(null, address.address, address.family);
            }
          },
        },
        (res) => resolve(wrapResponse(res)),
      );
      req.once("error", reject);
      req.end();
    });
}

export type LinkTransport = NonNullable<LinkCheckDeps["transport"]>;

async function checkOnce(
  url: URL,
  deps: Required<Pick<LinkCheckDeps, "resolve" | "transport">>,
  signal: AbortSignal,
  redirectsLeft: number,
): Promise<LinkCheckResult> {
  if (!hostDuocPhep(url)) return "not_allowed";

  let addresses: ResolvedAddress[];
  try {
    addresses = await deps.resolve(url.hostname);
  } catch {
    if (signal.aborted) return "timeout";
    return "blocked";
  }
  if (addresses.length === 0 || addresses.some((a) => laDiaChiCam(a.address))) return "not_allowed";

  const response = await deps.transport({ address: addresses[0]!, url, signal });
  const { status } = response;

  if (status >= 300 && status < 400 && status !== 304) {
    await response.drain(0);
    if (response.location === null) return "blocked";
    let next: URL;
    try {
      next = new URL(response.location, url);
    } catch {
      return "blocked";
    }
    if (laTrangDangNhap(next)) return "private";
    if (redirectsLeft <= 0) return "blocked";
    return checkOnce(next, deps, signal, redirectsLeft - 1);
  }

  await response.drain(LINK_CHECK_MAX_BODY_BYTES);
  if (status >= 200 && status < 300) return laTrangDangNhap(url) ? "private" : "ok";
  if (status === 401 || status === 403) return "private";
  return "blocked";
}

/** Kiểm một link học viên gửi. Không ném lỗi; mọi lỗi mạng quy về enum. */
export async function kiemTraLinkNopBai(rawUrl: string, deps: LinkCheckDeps = {}): Promise<LinkCheckResult> {
  const result = await kiemTraKhongLog(rawUrl, deps);
  logger.log(`link-check: ${result}`);
  return result;
}

async function kiemTraKhongLog(rawUrl: string, deps: LinkCheckDeps): Promise<LinkCheckResult> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return "not_allowed";
  }
  if (!hostDuocPhep(url)) return "not_allowed";

  const controller = new AbortController();
  const timeoutMs = deps.timeoutMs ?? LINK_CHECK_TIMEOUT_MS;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const timeout = new Promise<LinkCheckResult>((resolve) => {
    controller.signal.addEventListener("abort", () => resolve("timeout"), { once: true });
  });
  try {
    return await Promise.race([
      checkOnce(
        url,
        { resolve: deps.resolve ?? defaultResolve, transport: deps.transport ?? createHttpsTransport() },
        controller.signal,
        LINK_CHECK_MAX_REDIRECTS,
      ),
      timeout,
    ]);
  } catch {
    return timedOut ? "timeout" : "blocked";
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
