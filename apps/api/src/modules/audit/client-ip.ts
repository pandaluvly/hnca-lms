import { BlockList, isIP } from "node:net";
import type { Request } from "express";
import { CLOUDFLARE_IP_RANGES } from "../auth/cloudflare-ip-ranges";

/**
 * IP người dùng cho audit, theo `.ai/DC-ip-that-sau-cloudflare.md` §8.
 *
 * Đường vào PROD: người dùng → edge Cloudflare → Traefik (mạng Docker) → hnca-api. Tường lửa VPS chỉ
 * cho dải Cloudflare chạm 80/443, nên request từ ngoài luôn đi qua edge. `X-Forwarded-For` và
 * `True-Client-IP` giả được qua edge; `CF-Connecting-IP` thì không (§0). Vì vậy:
 *
 *  - socket nội bộ + hop phải nhất của XFF là edge Cloudflare ⇒ `CF-Connecting-IP` (không hợp lệ ⇒ `null`);
 *  - socket nội bộ + hop phải nhất không phải Cloudflare ⇒ hop đó (Traefik ghi địa chỉ nó thấy);
 *  - socket nội bộ, không có XFF ⇒ socket;
 *  - socket công khai (không qua Traefik) ⇒ socket.
 *
 * Không đọc `req.ip`/`req.ips`, nên không phụ thuộc `trust proxy`.
 */
const CLOUDFLARE = buildList(CLOUDFLARE_IP_RANGES);
const INTERNAL = buildList(["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "::1/128", "fc00::/7"]);

function buildList(ranges: readonly string[]): BlockList {
  const list = new BlockList();
  for (const range of ranges) {
    const [network, prefix] = range.split("/");
    list.addSubnet(network, Number(prefix), isIP(network) === 6 ? "ipv6" : "ipv4");
  }
  return list;
}

/** Bỏ tiền tố `::ffff:` của địa chỉ IPv4 ánh xạ; trả `null` nếu không phải IP. */
function normalize(value: string | undefined | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const unmapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(trimmed)?.[1] ?? trimmed;
  return isIP(unmapped) ? unmapped : null;
}

function inList(list: BlockList, ip: string): boolean {
  return list.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[value.length - 1] : value;
}

export function resolveClientIp(req: Request): string | null {
  const socket = normalize(req.socket?.remoteAddress);
  if (socket === null) return null;
  if (!inList(INTERNAL, socket)) return socket;

  const forwarded = header(req, "x-forwarded-for");
  if (forwarded === undefined) return socket;
  const hops = forwarded.split(",").map((hop) => hop.trim()).filter(Boolean);
  const nearest = normalize(hops[hops.length - 1]);
  if (nearest === null) return null;

  if (inList(CLOUDFLARE, nearest)) return normalize(header(req, "cf-connecting-ip"));
  return nearest;
}
