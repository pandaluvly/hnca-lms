/**
 * Ánh xạ MỘT thông báo (`type` + `data_json`) sang đường dẫn để điều hướng khi bấm (DR D7, Plan B
 * Task 5 Direction: "Ánh xạ `type` → đường dẫn ở MỘT hàm thuần").
 *
 * HÀM THUẦN — không tự gọi mạng, không đọc router, không đọc đồng hồ (cùng kỷ luật S-4
 * `lib/jit-engine.ts`). Trả `null` nghĩa là "không điều hướng, chỉ đánh dấu đã đọc" — ĐÚNG cho HAI
 * trường hợp khác nhau, cả hai đều KHÔNG phải lỗi:
 *
 *  1. `type` LẠ — server thêm một loại thông báo mới, hoặc thông báo dành cho một luồng chưa có màn
 *     ở web này. Direction Task 5 nói thẳng: "type lạ thì chỉ hiện, không điều hướng".
 *  2. `type` ĐÃ BIẾT nhưng `data_json` KHÔNG mang đủ trường để dựng một đường dẫn HỢP LỆ trong app
 *     này. Ca thật, ghi rõ để không ai tưởng là quên đọc đề bài (cùng khuôn "lỗ hổng hợp đồng đã
 *     biết" mà `lib/todo.ts` dùng cho hạng "recording mới"):
 *
 *     `submission_created` (dành cho mentor chấm bài) và `escalation_answered`/`escalation_assigned`
 *     (phiếu hỗ trợ) cùng cảnh: app này CHƯA có màn chấm bài / màn hỗ trợ (Goal Plan B, mục "Ngoài
 *     tầm") — vẫn trả `null`.
 *
 * BA `type` dựng được đường dẫn: `session_rescheduled` — payload có ĐỦ cả `cohort_id` lẫn
 * `cohort_session_id` (`notification-fanout.handler.ts:81-90`), khớp thẳng route đã có ở Task 2
 * (`/lop-cua-toi/{cohortId}/buoi/{sessionId}`, D2); `submission_reviewed` (DR §7 D14, Plan C
 * task 6, đóng lỗ hổng hợp đồng ĐÃ BIẾT nêu ở đoạn trên — worker (Plan C task 5) nay ghi thêm
 * `cohort_id`/`cohort_session_id` cùng `submission_id` gốc trong `data_json`); và
 * `session_location_changed` (DR §7 D16, Plan F task 2 — đổi địa điểm buổi phát event
 * `session.location_changed`, worker (`notification-fanout.handler.ts`) ghi CÙNG hình payload
 * `{cohort_id, cohort_session_id}` như `session_rescheduled`, "web điều hướng như D14"). CÙNG luật
 * id với `session_rescheduled` cho CẢ BA type: thiếu MỘT trong hai id ⇒ `null` — bao gồm thông báo
 * `submission_reviewed` CŨ (ghi trước khi worker đổi, chỉ có `submission_id`), vẫn hiện được nhưng
 * KHÔNG điều hướng, đúng tinh thần "trả `null` khi không đủ trường", không giả vờ có đích.
 */
export function notificationTargetPath(type: string, dataJson: unknown): string | null {
  // Bài cần sửa và bài bị gỡ không còn trang đọc: đích là "Bài của tôi", không phụ thuộc `data_json`.
  if (type === "thu_vien_bai_can_sua" || type === "thu_vien_bai_go") return "/tai-lieu/cua-toi";
  if (typeof dataJson !== "object" || dataJson === null) return null;
  const data = dataJson as Record<string, unknown>;

  switch (type) {
    case "session_rescheduled":
    case "session_location_changed":
    case "submission_reviewed": {
      const cohortId = idLike(data.cohort_id);
      const sessionId = idLike(data.cohort_session_id);
      if (cohortId === null || sessionId === null) return null;
      return `/lop-cua-toi/${encodeURIComponent(cohortId)}/buoi/${encodeURIComponent(sessionId)}`;
    }
    // Mục Tài liệu (`.ai/DC-thu-vien-pr3-tuong-tac.md` N6): bài được đăng và bài mới của tác giả đang theo dõi mở trang đọc; bình luận
    // mở thẳng khối bình luận. Thiếu hoặc sai hình `slug` ⇒ `null`, không dựng đường dẫn.
    case "thu_vien_bai_duyet":
    case "thu_vien_bai_moi": {
      const slug = slugLike(data.slug);
      return slug === null ? null : `/tai-lieu/${slug}`;
    }
    case "thu_vien_binh_luan": {
      const slug = slugLike(data.slug);
      return slug === null ? null : `/tai-lieu/${slug}#binh-luan`;
    }
    default:
      return null;
  }
}

/**
 * Slug bài của Tài liệu: chữ thường, số và dấu gạch ngang, không bắt đầu/kết thúc bằng gạch, tối đa 200 ký tự — cùng hình với
 * CHECK `chk_bai_viet_slug`. Gate ở đây vì `data_json` đi thẳng vào đường dẫn điều hướng mà không qua Zod.
 */
const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function slugLike(value: unknown): string | null {
  return typeof value === "string" && value.length <= 200 && SLUG_PATTERN.test(value) ? value : null;
}

/**
 * `data_json` là `JSONB` — id trong đó có thể tới dưới dạng số HOẶC chuỗi tuỳ nơi ghi nó
 * (`notification-fanout.handler.ts` không ép kiểu payload trước khi ghi), và **KHÔNG ĐÁNG TIN**:
 * nó đi thẳng vào một đường dẫn Next.js (`router.push`) mà không qua Zod. Bản đầu chỉ đòi chuỗi
 * KHÔNG RỖNG (review remediation B-T5-rem, finding "Important") — lọt số ÂM, số THẬP PHÂN, chuỗi
 * dạng khoa học (`"1e3"`), và bất kỳ chuỗi nào khác kể cả `"../x"`/`"7?x"` — mọi giá trị ĐỀU dựng ra
 * MỘT đường dẫn trông hợp lệ dù `cohort_session_id`/`cohort_id` thật của DB (BIGINT tự tăng,
 * `GENERATED ALWAYS AS IDENTITY`, luôn dương, luôn nguyên) không bao giờ mang hình đó.
 *
 * Chỉ nhận ĐÚNG hình id thật: chuỗi khớp `^[1-9][0-9]*$` (số nguyên dương, không số 0 đứng đầu, hệ
 * thập phân) hoặc số nguyên dương an toàn (`Number.isSafeInteger` + `> 0`). `encodeURIComponent`
 * (ở `notificationTargetPath`) escape được ký tự đặc biệt trong URL nhưng KHÔNG chặn được `"../x"`
 * thoát khỏi segment đường dẫn dự kiến hay `"7?x"` thêm query string giả — gate phải nằm Ở ĐÂY,
 * trước khi chuỗi chạm `encodeURIComponent`, không phải trông cậy vào việc escape.
 */
const NUMERIC_ID_PATTERN = /^[1-9][0-9]*$/;

function idLike(value: unknown): string | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  }
  if (typeof value === "string" && NUMERIC_ID_PATTERN.test(value)) return value;
  return null;
}

/** Chữ của liên kết tới đích trong một dòng thông báo (frame 571:6712); loại khác dùng "Xem chi tiết". */
export function nhanLienKetThongBao(type: string): string {
  switch (type) {
    case "submission_reviewed":
      return "Xem bài đã chấm";
    case "thu_vien_bai_can_sua":
    case "thu_vien_bai_go":
      return "Mở Bài của tôi";
    case "thu_vien_binh_luan":
      return "Xem bình luận";
    case "thu_vien_bai_moi":
      return "Đọc bài";
    case "thu_vien_bai_duyet":
      return "Xem bài";
    default:
      return "Xem chi tiết";
  }
}
