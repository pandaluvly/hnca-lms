import { createHmac } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import { timingSafeStringEqual } from "../../common/utils/timing-safe.util";

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * DC-zalo-T1b §"Quyết định thiết kế" mục 4 — token hủy KHÔNG có phiên đăng nhập.
 * `base64url(link_id . exp) . base64url(HMAC-SHA256(secret, phần đầu))`, hạn 7 ngày.
 *
 * Dùng MỘT LẦN không cần cột `used_at` mới: `verify()` chỉ xác nhận chữ ký + hạn — caller
 * (`ZaloLinkService.unlinkByToken`) phải tự CAS `UPDATE ... WHERE id=$1 AND
 * unlinked_at IS NULL` để biến "đã gỡ rồi" thành cùng một thất bại với "chữ ký sai"/"hết hạn".
 * Ghép lại sau đó tạo `id` MỚI (migration 019 `id BIGINT GENERATED ALWAYS AS IDENTITY`) ⇒ token
 * cũ trỏ `link_id` cũ không bao giờ gỡ được liên kết mới.
 */
@Injectable()
export class ZaloUnlinkTokenService {
  constructor(private readonly configService: ConfigService<EnvConfig, true>) {}

  private secret(): string {
    return this.configService.get("ZALO_UNLINK_TOKEN_SECRET", { infer: true });
  }

  private computeSignature(payloadB64: string): string {
    return createHmac("sha256", this.secret()).update(payloadB64).digest("base64url");
  }

  sign(linkId: bigint, now: Date = new Date()): string {
    const exp = now.getTime() + TOKEN_TTL_MS;
    const payloadB64 = Buffer.from(`${linkId.toString()}.${exp}`, "utf8").toString("base64url");
    return `${payloadB64}.${this.computeSignature(payloadB64)}`;
  }

  /**
   * Trả `null` cho MỌI lý do thất bại (định dạng lạ / chữ ký sai / hết hạn) — caller phải trả
   * cùng một `INVALID_OR_EXPIRED_TOKEN`, không phân biệt lý do (không thành máy dò).
   */
  verify(token: string, now: Date = new Date()): { linkId: bigint } | null {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const [payloadB64, providedSig] = parts;
    if (!payloadB64 || !providedSig) return null;

    if (!timingSafeStringEqual(this.computeSignature(payloadB64), providedSig)) return null;

    let payload: string;
    try {
      payload = Buffer.from(payloadB64, "base64url").toString("utf8");
    } catch {
      return null;
    }
    const match = /^(\d+)\.(\d+)$/.exec(payload);
    if (!match) return null;
    const [, linkIdRaw, expRaw] = match;
    const exp = Number(expRaw);
    if (!Number.isFinite(exp) || exp < now.getTime()) return null;

    try {
      return { linkId: BigInt(linkIdRaw!) };
    } catch {
      return null;
    }
  }
}
