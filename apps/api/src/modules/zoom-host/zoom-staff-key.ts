import { createHmac } from "node:crypto";

/** Tiền tố để người đọc log Zoom nhận ra đây là mã của LMS; cộng 30 ký tự băm là 32, dưới trần 36 ký tự của `customerKey`. */
const STAFF_KEY_PREFIX = "hn";
const STAFF_KEY_HASH_LENGTH = 30;

/**
 * Mã nhận diện của một nhân sự (trợ giảng, kỹ thuật viên) trong MỘT buổi, gắn vào phòng qua `customerKey` của SDK.
 *
 * Server sinh bằng HMAC-SHA256 trên `ZOOM_SDK_SECRET`, nên không đoán được và không giống mã của buổi hay người khác.
 * Trang dạy của giảng viên chính nhận danh sách mã này từ API rồi so với `customerKey` của người trong phòng để
 * nâng đồng chủ trì. Mã có hiện ra trong danh sách người tham gia của phòng (SDK trả cho mọi client), nên không phải
 * bí mật tuyệt đối: trang dạy chỉ nâng khi ĐÚNG MỘT người mang mã, hai người mang cùng mã thì không nâng ai.
 */
export function staffCustomerKey(sdkSecret: string, sessionId: bigint, userId: bigint): string {
  const digest = createHmac("sha256", sdkSecret).update(`cohost:v1:${sessionId}:${userId}`, "utf8").digest("base64url");
  return `${STAFF_KEY_PREFIX}${digest.slice(0, STAFF_KEY_HASH_LENGTH)}`;
}
