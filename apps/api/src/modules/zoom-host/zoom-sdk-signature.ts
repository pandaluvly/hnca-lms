import { createHmac } from "node:crypto";

/** Vai trong phòng: `1` = host (dùng cùng ZAK), `0` = người tham gia. */
export type ZoomSdkRole = 0 | 1;

/** `iat` lùi 30 giây để chữ ký không bị từ chối khi đồng hồ máy khách chạy trước máy chủ. */
export const ZOOM_SDK_SIGNATURE_BACKDATE_SECONDS = 30;

/** Hạn chữ ký tính từ `iat`; Zoom nhận 30 phút đến 48 giờ, ở đây giữ ở mức 2 giờ. */
export const ZOOM_SDK_SIGNATURE_TTL_SECONDS = 2 * 60 * 60;

/** Hạn chữ ký của người học và nhân sự vào phòng bằng trang `/zoom/hoc.html`: chữ ký chỉ cần còn hiệu lực lúc `join`. */
export const ZOOM_SDK_PARTICIPANT_SIGNATURE_TTL_SECONDS = 40 * 60;

export interface ZoomSdkSignatureInput {
  readonly sdkKey: string;
  readonly sdkSecret: string;
  readonly meetingNumber: string;
  readonly role: ZoomSdkRole;
  readonly nowMs: number;
  /** Hạn tính từ `iat`; không truyền ⇒ `ZOOM_SDK_SIGNATURE_TTL_SECONDS`. Zoom nhận từ 30 phút. */
  readonly ttlSeconds?: number;
}

export interface ZoomSdkSignature {
  readonly signature: string;
  readonly expiresAt: Date;
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

/**
 * Chữ ký Meeting SDK: JWT HS256 ký bằng SDK secret. `role` là tham số: `1` cho host (cùng ZAK), `0` cho học viên
 * và nhân sự không phải host. Chữ ký là bí mật ngắn hạn: người gọi chỉ trả cho đúng người xin, không lưu, không log.
 */
export function signMeetingSdkJwt(input: ZoomSdkSignatureInput): ZoomSdkSignature {
  const iat = Math.floor(input.nowMs / 1000) - ZOOM_SDK_SIGNATURE_BACKDATE_SECONDS;
  const exp = iat + (input.ttlSeconds ?? ZOOM_SDK_SIGNATURE_TTL_SECONDS);
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64Url(
    JSON.stringify({
      appKey: input.sdkKey,
      sdkKey: input.sdkKey,
      mn: input.meetingNumber,
      role: input.role,
      iat,
      exp,
      tokenExp: exp,
      video_webrtc_mode: 1,
    }),
  );
  const body = `${header}.${payload}`;
  const digest = createHmac("sha256", input.sdkSecret).update(body, "utf8").digest();
  return { signature: `${body}.${base64Url(digest)}`, expiresAt: new Date(exp * 1000) };
}
