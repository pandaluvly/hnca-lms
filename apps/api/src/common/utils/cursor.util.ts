import { HncaException } from "../exceptions/hnca.exception";

/**
 * Cursor codec dùng chung cho MỌI endpoint cursor pagination của `§8b`
 * (`SPEC-web.md` §8b.1, `04. SPEC-api-v2.5.md` §14b.3 mục 2) — vị trí và chữ
 * ký (`encode({k?, id}) -> base64url`) đã freeze, KHÔNG tự đặt lại.
 *
 * R-38 (`.ai/PLAN-audit-trail-phase3c.md` §2.5) là consumer đầu tiên, nhưng
 * file này đặt ở `common/utils/` (không phải `modules/audit/`) để mọi route
 * `§8b` sau này tái dùng, không tự chế lại logic riêng.
 *
 * Payload là `{id: number}` (hoặc `{k, id}` khi sort theo cột khác — chưa
 * route nào cần `k`, không thêm cho tới khi có nhu cầu thật) — đúng ví dụ
 * nguyên văn `SPEC-web.md:1072` (`eyJpZCI6MTIzfQ` decode ra `{"id":123}`, một
 * SỐ, không phải chuỗi). `Number(bigint)` mất độ chính xác khi
 * `id > Number.MAX_SAFE_INTEGER` (2^53) — chấp nhận vì tốc độ ghi audit hiện
 * tại sẽ mất hàng trăm năm mới chạm ngưỡng này; bám đúng hợp đồng đã freeze
 * thay vì tự đổi format.
 */
export interface CursorPayload {
  id: bigint;
  /**
   * Khoá sắp xếp phụ — chỉ có khi endpoint sort theo cột KHÁC `id` (dạng `{k, id}` đã có sẵn
   * trong hợp đồng `SPEC-web.md:1118`, trước nay chưa route nào cần nên chưa hiện thực).
   *
   * R-03 là consumer đầu tiên: nó sort `(session_date, id)`. Không mang `k` theo thì phải hỏi
   * lại DB "buổi có id này rơi vào mốc thời gian nào" — mà buổi đó có thể **đã bị dời lịch
   * hoặc xoá** giữa hai trang, lúc ấy so sánh trả NULL và các buổi kế tiếp **biến mất im lặng**
   * (review độc lập bắt 2026-09-05).
   */
  k?: string;
}

interface RawCursorPayload {
  id: number;
  k?: string;
}

export function encodeCursor(payload: CursorPayload): string {
  const raw: RawCursorPayload =
    payload.k === undefined
      ? { id: Number(payload.id) }
      : { k: payload.k, id: Number(payload.id) };
  return Buffer.from(JSON.stringify(raw), "utf8").toString("base64url");
}

/**
 * Decode + validate shape thật. Lỗi bất kỳ bước nào (base64 sai, JSON
 * invalid, thiếu key `id`, `id` không phải số nguyên dương tới
 * `Number.MAX_SAFE_INTEGER`) ném `VALIDATION_FAILED` (`READ-PAGE-03`) — KHÔNG
 * để lộ lỗi parse thô hay lỗi id vượt miền `bigint` của DB ra ngoài dưới dạng 500.
 */
export function decodeCursor(cursor: string): CursorPayload {
  try {
    const json = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(json);

    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("id" in parsed) ||
      typeof (parsed as { id: unknown }).id !== "number" ||
      !Number.isSafeInteger((parsed as { id: number }).id) ||
      (parsed as { id: number }).id <= 0
    ) {
      throw new Error("cursor payload thiếu key id hợp lệ");
    }

    const rawK = (parsed as { k?: unknown }).k;
    if (rawK !== undefined && typeof rawK !== "string") {
      throw new Error("cursor payload có key k không hợp lệ");
    }

    return rawK === undefined
      ? { id: BigInt((parsed as { id: number }).id) }
      : { id: BigInt((parsed as { id: number }).id), k: rawK };
  } catch {
    throw new HncaException({
      code: "VALIDATION_FAILED",
      message: "Invalid cursor.",
    });
  }
}
