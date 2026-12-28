import type pg from "pg";
import { BOT_INTRODUCTION } from "./copy.js";
import { escapeHtml } from "./zalo.client.js";

/**
 * Nợ N9 — học viên phải được BÁO là tin nhắn của họ được lưu.
 *
 * Vì sao gửi trong bot chứ không chỉ để trên web: web (`apps/web`) chưa tồn tại,
 * mà PII học viên ĐÃ nằm trên PROD từ 2026-09-03. Chờ web xong mới báo nghĩa là
 * cả giai đoạn giữa không ai được báo.
 *
 * Chính sách giữ dữ liệu: Panda chốt 2026-09-05 — GIỮ VÔ THỜI HẠN, không cron dọn
 * (xem `08. SPEC-security.md §6.6`). Nên câu chữ ở đây KHÔNG hứa mốc xoá nào cả —
 * hứa "giữ 90 ngày" trong khi không có cron xoá là over-promise (RULES North Star).
 */
/**
 * Xưng hô: **"anh/chị <tên>"** (Panda chốt 2026-09-05, xem `.ai/VOICE-be-thong.md`).
 *
 * Vì sao "anh/chị" chứ không chọn một trong hai: payload Zalo chỉ có `display_name`, KHÔNG có
 * giới tính. Đoán từ tên là đoán sai với một tỉ lệ học viên có thật — gọi nhầm ngay câu đầu
 * tiên thì mọi câu sau đều hỏng. "anh/chị" đúng với mọi người và vẫn lễ phép.
 *
 * `escapeHtml` là BẮT BUỘC, không phải cho đẹp: `ZaloClient.sendMessage` mặc định
 * `parse_mode: "html"`, mà `display_name` là chuỗi do người dùng tự đặt — tên chứa `<`, `>`, `&`
 * sẽ làm vỡ tin nhắn hoặc chèn được thẻ. Cùng lý do `formatEchoMessage` phải escape.
 *
 * Không có tên (payload thiếu `display_name`) thì chào trống "Chào anh/chị" — vẫn tự nhiên,
 * không in ra chữ "undefined" hay "học viên".
 */
export function buildPrivacyNotice(displayName?: string): string {
  const ten = displayName?.trim() ? ` ${escapeHtml(displayName.trim())}` : "";
  return (
    `Chào anh/chị${ten} 👋 ${BOT_INTRODUCTION}.\n` +
    "Em xin báo trước một việc: nội dung anh/chị nhắn cho em được LƯU LẠI trên hệ " +
    "thống của lớp để lo việc học vụ (điểm danh, bài tập, hỗ trợ). " +
    "Chỉ đội ngũ giảng viên HNCA đọc được — các học viên khác KHÔNG đọc được ạ. " +
    "Anh/chị vui lòng đừng gửi thông tin nhạy cảm (số tài khoản, mật khẩu, giấy tờ tuỳ thân) " +
    "qua đây nhé. Muốn xoá dữ liệu của anh/chị, anh/chị hãy nhắn cho đội ngũ giảng viên HNCA."
  );
}

/**
 * GIỮ CHỖ trước khi gửi — trả `true` nếu LẦN GỌI NÀY giành được quyền gửi.
 *
 * Vì sao có bảng chốt riêng (`he_thong.zalo_privacy_notices`) thay vì suy ra từ
 * "chat này đã có row trong inbox chưa" — review độc lập vòng 1 (2026-09-05) bắt đúng chỗ này:
 * hai câu hỏi KHÁC NHAU. "Đã có tin" không phải "đã báo". Bản đầu suy ra từ inbox nên
 * nếu Zalo API chết đúng lúc gửi tin đầu, row inbox vẫn ghi ⇒ mọi tin sau đều bị coi là
 * "không phải tin đầu" ⇒ học viên **không bao giờ** được báo, và không có đường retry.
 *
 * Chốt có HAI trạng thái, không phải một:
 *  - `sent_at IS NULL`  = đang giữ chỗ, CHƯA xác nhận gửi được;
 *  - `sent_at` có giá trị = đã gửi xong, không ai được gửi lại nữa.
 *
 * `INSERT ... ON CONFLICT DO UPDATE ... WHERE` là thao tác nguyên tử — đúng MỘT lời gọi giành
 * được chỗ kể cả khi hai tin đầu của cùng một chat đến đồng thời (bản đọc-rồi-ghi có khe hở
 * đúng ca này). Mệnh đề `WHERE` cho phép giành lại chốt TREO quá `staleMs`: tiến trình bị
 * SIGKILL ngay sau khi giành chỗ thì chốt còn đó mà tin chưa bao giờ gửi — không có nước này
 * thì học viên mất thông báo vĩnh viễn (review độc lập vòng 3 bắt).
 *
 * Ném lỗi lên trên (tầng gọi nuốt + warn): tin đã ghi bền và đã trả 200 cho Zalo rồi,
 * lỗi ở bước thông báo KHÔNG được biến thành 5xx.
 */
export async function claimPrivacyNotice(
  pool: pg.Pool,
  chatId: string,
  staleMs = 10 * 60_000,
): Promise<string | null> {
  const res = await pool.query(
    `INSERT INTO he_thong.zalo_privacy_notices (chat_id)
     VALUES ($1)
     ON CONFLICT (chat_id) DO UPDATE
       SET claimed_at = now(), claim_token = gen_random_uuid()
       WHERE he_thong.zalo_privacy_notices.sent_at IS NULL
         AND he_thong.zalo_privacy_notices.claimed_at < now() - make_interval(secs => $2::float8)
     RETURNING claim_token`,
    [chatId, staleMs / 1000],
  );
  // Trả về TOKEN SỞ HỮU vừa sinh: mọi thao tác sau đó phải kèm token này. Không có token thì
  // một tiến trình cũ (đã treo, chốt bị tiến trình khác giành lại) vẫn xoá/đóng được chốt của
  // tiến trình mới ⇒ gửi trùng (review độc lập vòng 4 bắt).
  return (res.rowCount ?? 0) > 0 ? (res.rows[0].claim_token as string) : null;
}

/**
 * XÁC NHẬN đã gửi được — đóng chốt vĩnh viễn.
 *
 * Tách khỏi bước giành chỗ vì hai việc khác nhau: giành chỗ chống gửi trùng, xác nhận chống
 * gửi lại sau khi đã tới tay học viên. Không có bước này thì mọi chốt đều "treo" và sau
 * `staleMs` là học viên bị báo lại.
 */
export async function confirmPrivacyNotice(
  pool: pg.Pool,
  chatId: string,
  token: string,
): Promise<void> {
  await pool.query(
    `UPDATE he_thong.zalo_privacy_notices SET sent_at = now()
     WHERE chat_id = $1 AND sent_at IS NULL AND claim_token = $2`,
    [chatId, token],
  );
}

/**
 * TRẢ CHỖ khi gửi hỏng — để tin kế tiếp của chat đó thử lại NGAY, không phải đợi hết `staleMs`.
 *
 * Chỉ xoá chốt CHƯA xác nhận (`sent_at IS NULL`) và ĐÚNG chốt mình giành (`claim_token` khớp): chốt đã đóng thì không được mở lại, chốt của tiến trình khác thì không được đụng.
 *
 * Nuốt lỗi có chủ ý: xoá chốt hỏng thì cùng lắm là học viên được báo muộn (sau `staleMs`) —
 * không đáng ném tiếp lên và làm nhiễu log của đường webhook.
 */
export async function releasePrivacyNotice(
  pool: pg.Pool,
  chatId: string,
  token: string,
): Promise<void> {
  try {
    await pool.query(
      `DELETE FROM he_thong.zalo_privacy_notices
       WHERE chat_id = $1 AND sent_at IS NULL AND claim_token = $2`,
      [chatId, token],
    );
  } catch (err) {
    console.warn("Không trả lại được chốt thông báo N9 (học viên sẽ được báo muộn):", err);
  }
}
