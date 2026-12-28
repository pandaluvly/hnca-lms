/**
 * Hàm thuần chọn "hiện gì" cho `video` và `recording` của trang chi tiết buổi
 * (`SPEC-web-ui.md` màn chi tiết buổi, DR-web-hoc-vien-v1 D2/D3, Plan B Task 2).
 *
 * TÁCH KHỎI COMPONENT — cùng luật `lib/jit-engine.ts` (`DESIGN-SYSTEM.md §5.1`): logic chọn nhánh
 * không nằm rải trong JSX, để canh được bằng test bảng không cần dựng DOM.
 *
 * Hai nguồn — `video` (lớp có sẵn video, D3) và `recording` (buổi trực tiếp, chỉ có SAU khi buổi
 * kết thúc) — có luật khác nhau nên có hai hàm khác nhau, không gộp một hàm nhận cờ phân biệt: gộp
 * lại sẽ đẻ ra tham số "loại nào" chỉ để rẽ nhánh ngay trong thân hàm, rối hơn tách.
 */

/** Hình dạng dùng chung `{provider, video_id}` — khớp `CohortSessionMedia` (`lib/schemas.ts`). */
export interface SessionMedia {
  readonly provider: string;
  readonly video_id: string;
}

export type SessionMediaDisplay =
  /** Có media phát được NGAY bằng component nhúng chung (`SessionMediaEmbed`). */
  | { readonly kind: "embed"; readonly media: SessionMedia }
  /** `provider === "cloudflare_stream"` — DR D3: v1 CHƯA phát được, chỉ nói ra, không giả vờ. */
  | { readonly kind: "cloudflare_stream_pending" }
  /**
   * `provider === "youtube"` nhưng `video_id` KHÔNG khớp hình dạng id thật của YouTube, hoặc
   * provider lạ không phải hai giá trị DB cho phép (`youtube`/`cloudflare_stream`, CHECK constraint
   * `lessons.video_provider` — recording server LUÔN gán cứng `"youtube"`, `cohorts.service.ts`).
   *
   * Review độc lập B-T2 bắt: bản đầu build `iframe src` từ BẤT KỲ chuỗi nào gắn nhãn `"youtube"` —
   * không hex-injection/XSS (đã qua `encodeURIComponent`), nhưng SAI VỀ SẢN PHẨM: một `video_id`
   * hỏng (lỗi nhập liệu, dữ liệu cũ, response bị mangle) render ra một trình phát trắng/lỗi mà
   * không nói được lý do. `SessionMediaEmbed` KHÔNG BAO GIỜ được gọi với `video_id` chưa qua cổng
   * này (§ dưới) — cổng nằm Ở ĐÂY, không ở component, để component không phải tự nghi ngờ dữ liệu
   * nó nhận.
   */
  | { readonly kind: "unplayable" }
  /** Buổi đã kết thúc mà chưa có recording — PHẢI nói ra (§ Task 2 Behaviour), không im lặng. */
  | { readonly kind: "awaiting_recording" }
  /** Không có gì để hiện, và cũng chưa tới lúc phải nói gì (buổi chưa kết thúc, chưa có recording). */
  | { readonly kind: "none" };

/**
 * Hình dạng id thật của YouTube: ĐÚNG 11 ký tự, bảng chữ `[A-Za-z0-9_-]` — chuẩn base64-url rút
 * gọn của YouTube, không đổi qua các năm (video id 11 ký tự là bất biến công khai của nền tảng).
 *
 * KHÔNG kiểm ở tầng Zod (`lib/schemas.ts`): một id hỏng là lỗi Ở MỘT FIELD, không phải lỗi hình
 * dạng response — Zod reject sẽ biến nó thành lỗi `shape` cho CẢ TRANG (mất luôn đề cương, học
 * liệu — những thứ vẫn đọc được), trong khi Behaviour đòi "trạng thái an toàn", tức phần còn lại
 * của trang vẫn phải dùng được. Nên cổng nằm ở ĐÂY — hàm thuần, phía sau lớp Zod.
 */
const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

function laVideoIdYoutubeHopLe(videoId: string): boolean {
  return YOUTUBE_VIDEO_ID_PATTERN.test(videoId);
}

/**
 * MỘT cổng duy nhất cho cả `video` lẫn `recording` — quyết định một `SessionMedia` có phát được
 * bằng `SessionMediaEmbed` không. `cloudflare_stream` có luật RIÊNG (không phải id YouTube, D3 nói
 * rõ "v1 chưa phát được" bất kể `video_id` là gì) nên xét TRƯỚC và tách hẳn khỏi nhánh youtube.
 */
function chonMediaKhaDung(media: SessionMedia): Extract<SessionMediaDisplay, { kind: "embed" | "cloudflare_stream_pending" | "unplayable" }> {
  if (media.provider === "cloudflare_stream") return { kind: "cloudflare_stream_pending" };
  if (media.provider === "youtube" && laVideoIdYoutubeHopLe(media.video_id)) {
    return { kind: "embed", media };
  }
  // Provider lạ (không phải hai giá trị DB cho phép), HOẶC `provider: "youtube"` với `video_id`
  // sai hình dạng — cả hai đều rơi vào cùng một trạng thái AN TOÀN, không cố đoán nghĩa.
  return { kind: "unplayable" };
}

/**
 * `video` (D3: "lớp có sẵn video") — có ngay khi buổi RELEASE, không phụ thuộc giờ kết thúc.
 *
 * Gọi hàm này chỉ khi buổi đã release — buổi chưa release thì server đã trả `video: null` (gate ở
 * SQL, `cohorts.service.ts::toSessionDetailDto`) và trang không render khối media nào (nhánh "chưa
 * release" tách riêng ở page, không đi qua hàm này).
 */
export function resolveVideoDisplay(video: SessionMedia | null): SessionMediaDisplay {
  if (video === null) return { kind: "none" };
  return chonMediaKhaDung(video);
}

/**
 * `recording` (D3: buổi trực tiếp) — chỉ có SAU khi buổi kết thúc (`end_time <= now`).
 *
 * Bốn tổ hợp thật (khớp bảng nghiệm thu T2 — "bốn trạng thái", cộng nhánh "chưa release" ở page):
 *  - có recording, `video_id` YouTube hợp lệ → `embed`
 *  - có recording, provider Cloudflare Stream → `cloudflare_stream_pending`
 *  - KHÔNG có recording, buổi ĐÃ kết thúc → `awaiting_recording` — **phải nói ra**, không ẩn khối
 *  - KHÔNG có recording, buổi CHƯA kết thúc → `none` — chưa tới lúc, im lặng là đúng
 *
 * (Cộng `unplayable` — recording CÓ giá trị nhưng `video_id` hỏng hình dạng, xem `chonMediaKhaDung`.)
 *
 * Counterexample plan nêu đích danh: "Ẩn cả khối khi `recording=null`" — hàm này KHÔNG cho phép
 * `null` tự sập về `none` vô điều kiện; phải xét `now` trước.
 */
export function resolveRecordingDisplay(args: {
  readonly recording: SessionMedia | null;
  readonly endTimeIso: string;
  readonly now: Date;
}): SessionMediaDisplay {
  const { recording, endTimeIso, now } = args;
  if (recording !== null) return chonMediaKhaDung(recording);
  const daKetThuc = new Date(endTimeIso).getTime() <= now.getTime();
  return daKetThuc ? { kind: "awaiting_recording" } : { kind: "none" };
}

/** Một phần của bản ghi đã chép sang R2, phát được bằng `<video>`. */
export interface RecordingPartSource {
  readonly part: number;
  readonly url: string;
}

/** Điều khối "Ghi hình buổi học" phải hiện, sau khi cân nhắc bản R2 với link giảng viên dán tay. */
export type RecordingSource =
  /** Bản R2 thắng link dán tay: có ít nhất một phần phát được. */
  | { readonly kind: "r2"; readonly parts: readonly RecordingPartSource[] }
  /** Đang chép, và không có link dán tay nào thay thế được. */
  | { readonly kind: "r2_processing" }
  /** Không có bản R2 (hoặc chưa hỏi được): giữ NGUYÊN hành vi của `resolveRecordingDisplay`. */
  | { readonly kind: "legacy"; readonly display: SessionMediaDisplay };

/**
 * Chọn nguồn cho khối ghi hình. `r2 === null` là chưa hỏi được máy chủ (lỗi mạng, bị từ chối) — rơi về hành vi cũ
 * chứ không chặn trang. Bản R2 `ready` LUÔN thắng `meeting_recording_id`; `processing` chỉ thay câu "sẽ có sau khi
 * giảng viên cập nhật" (khi đã có link dán tay phát được thì link đó vẫn là thứ xem được ngay).
 */
export function resolveRecordingSource(args: {
  readonly r2: { readonly status: "ready" | "processing" | "none"; readonly parts: readonly RecordingPartSource[] } | null;
  readonly legacy: SessionMediaDisplay;
}): RecordingSource {
  const { r2, legacy } = args;
  if (r2 !== null && r2.status === "ready" && r2.parts.length > 0) {
    return { kind: "r2", parts: [...r2.parts].sort((a, b) => a.part - b.part) };
  }
  if (r2 !== null && r2.status === "processing" && legacy.kind === "awaiting_recording") return { kind: "r2_processing" };
  return { kind: "legacy", display: legacy };
}
