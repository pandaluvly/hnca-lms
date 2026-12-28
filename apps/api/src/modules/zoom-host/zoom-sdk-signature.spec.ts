import { createHmac } from "node:crypto";
import {
  ZOOM_SDK_SIGNATURE_BACKDATE_SECONDS,
  ZOOM_SDK_SIGNATURE_TTL_SECONDS,
  signMeetingSdkJwt,
} from "./zoom-sdk-signature";

const NOW_MS = Date.UTC(2026, 9, 20, 1, 0, 0);
const base = { sdkKey: "sdk-key-1", sdkSecret: "sdk-secret-1", meetingNumber: "81234567890", nowMs: NOW_MS };

function decode(signature: string): { header: Record<string, unknown>; claims: Record<string, unknown>; mac: string; signed: string } {
  const [header, payload, mac] = signature.split(".");
  return {
    header: JSON.parse(Buffer.from(header!, "base64url").toString()) as Record<string, unknown>,
    claims: JSON.parse(Buffer.from(payload!, "base64url").toString()) as Record<string, unknown>,
    mac: mac!,
    signed: `${header}.${payload}`,
  };
}

describe("signMeetingSdkJwt", () => {
  it("JWT HS256 ký bằng đúng SDK secret", () => {
    const { signature } = signMeetingSdkJwt({ ...base, role: 1 });
    const { header, mac, signed } = decode(signature);
    expect(header).toEqual({ alg: "HS256", typ: "JWT" });
    expect(mac).toBe(createHmac("sha256", "sdk-secret-1").update(signed).digest("base64url"));
    expect(mac).not.toBe(createHmac("sha256", "secret-khac").update(signed).digest("base64url"));
  });

  it("role 1 (host) và role 0 (người tham gia) cùng một hàm, khác mỗi trường role", () => {
    const host = decode(signMeetingSdkJwt({ ...base, role: 1 }).signature).claims;
    const attendee = decode(signMeetingSdkJwt({ ...base, role: 0 }).signature).claims;
    expect(host.role).toBe(1);
    expect(attendee.role).toBe(0);
    expect({ ...host, role: 0 }).toEqual(attendee);
  });

  it("payload mang appKey, sdkKey, mn, iat lùi 30 giây, exp = tokenExp trong 2 giờ, video_webrtc_mode 1", () => {
    const { signature, expiresAt } = signMeetingSdkJwt({ ...base, role: 1 });
    const { claims } = decode(signature);
    const nowSeconds = NOW_MS / 1000;
    expect(claims).toEqual({
      appKey: "sdk-key-1",
      sdkKey: "sdk-key-1",
      mn: "81234567890",
      role: 1,
      iat: nowSeconds - ZOOM_SDK_SIGNATURE_BACKDATE_SECONDS,
      exp: nowSeconds - ZOOM_SDK_SIGNATURE_BACKDATE_SECONDS + ZOOM_SDK_SIGNATURE_TTL_SECONDS,
      tokenExp: nowSeconds - ZOOM_SDK_SIGNATURE_BACKDATE_SECONDS + ZOOM_SDK_SIGNATURE_TTL_SECONDS,
      video_webrtc_mode: 1,
    });
    expect(ZOOM_SDK_SIGNATURE_BACKDATE_SECONDS).toBe(30);
    expect(Number(claims.exp) - nowSeconds).toBeLessThanOrEqual(2 * 3600);
    expect(expiresAt.getTime()).toBe(Number(claims.exp) * 1000);
  });

  it("meeting khác ⇒ chữ ký khác", () => {
    const a = signMeetingSdkJwt({ ...base, role: 1 }).signature;
    const b = signMeetingSdkJwt({ ...base, meetingNumber: "81234567891", role: 1 }).signature;
    expect(a).not.toBe(b);
  });
});
