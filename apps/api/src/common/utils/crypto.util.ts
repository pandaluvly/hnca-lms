import { createHash } from "node:crypto";

/** SHA-256 hex digest — dùng cho canonical request hash (§9.1b) và token hashing. */
export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}
