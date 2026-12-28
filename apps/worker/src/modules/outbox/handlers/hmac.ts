// HMAC ký request gửi n8n — cross-core §3.3 n8n Webhook Ingress Contract.
// Chuỗi ký chuẩn verbatim: `timestamp + "." + rawBody`, timestamp GIÂY.

import { createHmac } from "node:crypto";

export function signN8nRequest(timestampSec: string, rawBodyUtf8: string, secret: string): string {
  const signingString = `${timestampSec}.${rawBodyUtf8}`;
  return "sha256=" + createHmac("sha256", secret).update(signingString).digest("hex");
}
