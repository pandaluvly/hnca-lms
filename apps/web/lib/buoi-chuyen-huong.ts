/**
 * Đích của link ngắn `/buoi/<mã buổi>` (thư và tin Zalo nhắc lịch cũ). Trang buổi học thật nằm dưới
 * `/lop-cua-toi/<lớp>/buoi/<mã buổi>`, nên link ngắn phải tìm ra lớp của người đang đăng nhập rồi chuyển tới đó.
 */

import { ApiError, getCohortSessionDetail } from "./api";
import type { CohortSessionDetail } from "./schemas";

/** Số nguyên dương tối đa 15 chữ số: còn an toàn khi đổi sang `number` cho `getCohortSessionDetail`. */
const MA_BUOI = /^[1-9][0-9]{0,14}$/;

type DichBuoi =
  /** Học viên có quyền xem buổi: đích là trang buổi trong lớp mà ghi danh của họ đi theo. */
  | { readonly kind: "chuyen-toi"; readonly href: string }
  /** Buổi không tồn tại, hoặc tài khoản không có ghi danh học viên nào cho buổi này. */
  | { readonly kind: "khong-thay" };

export function maBuoiHopLe(raw: string): boolean {
  return MA_BUOI.test(raw);
}

/**
 * Tra lớp của buổi bằng `GET /v1/me/cohort-sessions/:id` (server tự suy lớp qua ghi danh của người gọi, kể cả lớp gốc
 * của người học bù). 404 và 403 là kết cục hợp lệ ("không thấy"); 401 và mọi lỗi khác ném tiếp cho chỗ gọi xử lý.
 */
export async function timDichBuoi(
  sessionId: string,
  tai: (id: number) => Promise<Pick<CohortSessionDetail, "cohort">> = getCohortSessionDetail,
): Promise<DichBuoi> {
  if (!maBuoiHopLe(sessionId)) return { kind: "khong-thay" };
  try {
    const detail = await tai(Number(sessionId));
    return { kind: "chuyen-toi", href: `/lop-cua-toi/${detail.cohort.id}/buoi/${sessionId}` };
  } catch (err) {
    if (err instanceof ApiError && (err.kind === "not_found" || err.kind === "forbidden")) return { kind: "khong-thay" };
    throw err;
  }
}
