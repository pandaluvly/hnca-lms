import type pg from "pg";
import type { CronLivenessSource } from "./cron-liveness.js";
import { ZALO_OUTBOUND_ALERT_THRESHOLD, type OutboundSendResult, type ZaloOutboundKind } from "./outbound.js";

/**
 * Nhắn riêng người duyệt về việc cắt đầu/cuối video buổi học (`.ai/DR-cat-dau-cuoi-video-buoi-hoc.md` §5.2).
 *
 * Người nhận: user có vai `academic_admin` hoặc `super_admin` VÀ có `zalo_links` còn hiệu lực (chat = `zalo_user_id`).
 * Mỗi nhịp, với từng cặp (buổi, người nhận):
 *  - `cho_duyet`, chưa có tin `xin_duyet` ⇒ `xin_duyet` (đợt 0).
 *  - `cho_duyet`, tin xin duyệt/nhắc lại mới nhất tới chat này đã quá 24 giờ ⇒ `nhac_lai`, đợt = đợt lớn nhất + 1.
 *    Mốc thời gian của tin là lúc gửi được, lúc gửi hỏng, hoặc lúc giành (tin treo) — tin hỏng cũng được nhắc lại sau 24 giờ.
 *  - `da_mo` tự động, mở trong 7 ngày gần nhất, chưa có tin `da_tu_mo` ⇒ `da_tu_mo`.
 *  - `loi_cat`, chưa có tin `loi_cat` cho lượt duyệt hiện tại (đợt theo `duyet_luc`, xem `DOT_LOI_CAT`) ⇒ `loi_cat`.
 * Giành bằng `INSERT … ON CONFLICT DO NOTHING RETURNING` (khoá `uq_zalo_video_cat_tin`), gửi `notification`, đánh `sent`/`failed`.
 *
 * Tin chỉ mang câu tại mốc (chép từ lời thoại, cắt ~120 ký tự) — không mang lời thoại nào khác. Log chỉ là mã cố định.
 */

export const VIDEO_CAT_ALERT_INTERVAL_MS = 60_000;
const VN = "Asia/Ho_Chi_Minh";
const ADMIN_ROLES_SQL = "('academic_admin', 'super_admin')";
const CAU_TOI_DA = 120;

export type SendVideoCatAlert = (chatId: string, text: string, kind: ZaloOutboundKind) => Promise<OutboundSendResult>;

export type LoaiTinVideoCat = "xin_duyet" | "nhac_lai" | "da_tu_mo" | "loi_cat";
type LyDoGuiHong = "send_failed" | "cap" | "cap_reserved_for_group";

// ---- Chữ tin nhắn (thuần) -----------------------------------------------------------------------------

/** Câu nói ứng với mã lý do. Bản sao của `LY_DO_KHONG_RO_CHU` trong `packages/shared/src/video-cat.ts`: zalo-bot không phụ thuộc `@hnca/shared`. */
export const LY_DO_KHONG_RO_CHU: Readonly<Record<string, string>> = {
  nhieu_doan_ghi: "buổi có nhiều đoạn ghi",
  khong_thay_moc_dau: "chưa tìm thấy câu mở lớp",
  khong_thay_moc_cuoi: "chưa tìm thấy câu chào cuối buổi",
  ai_khong_chac_dau: "chưa chắc mốc bắt đầu",
  ai_khong_chac_cuoi: "chưa chắc mốc kết thúc",
  cat_dau_qua_dai: "phần bỏ ở đầu dài hơn 15 phút",
  cat_cuoi_qua_dai: "phần bỏ ở cuối dài hơn 15 phút",
  moc_sai_thu_tu: "mốc kết thúc đứng trước mốc bắt đầu",
  con_lai_qua_ngan: "phần giữ lại ngắn hơn 30 phút",
  khong_co_loi_thoai: "Zoom không có lời thoại của buổi này",
  ai_loi: "không tìm được mốc tự động",
  che_do_luon_hoi: "đang bật chế độ luôn hỏi",
};

/** Giây ⇒ `HH:MM:SS` (làm tròn xuống). Bản sao của `giayRaGioPhutGiay` trong `packages/shared/src/video-cat.ts`. */
export function giayRaGioPhutGiay(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, "0")).join(":");
}

const THU = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"] as const;

/** Ngày giờ VN của buổi dạng `T2, 15/12/2026`. */
export function ngayBuoi(sessionDate: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: VN, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(sessionDate);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const year = Number(get("year"));
  const month = Number(get("month"));
  const day = Number(get("day"));
  const thu = THU[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]!;
  return `${thu}, ${get("day")}/${get("month")}/${get("year")}`;
}

/** Câu tại mốc đưa vào tin: một dòng, bỏ ký tự điều khiển, cắt còn ~120 ký tự kèm "…". */
export function cauTaiMoc(cau: string): string {
  const motDong = cau.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim();
  const kyTu = Array.from(motDong);
  return kyTu.length <= CAU_TOI_DA ? motDong : `${kyTu.slice(0, CAU_TOI_DA - 1).join("").trimEnd()}…`;
}

export interface VideoCatTinInput {
  loai: LoaiTinVideoCat;
  soBuoi: number;
  maLop: string;
  sessionDate: Date;
  cohortId: string;
  sessionId: string;
  webBaseUrl: string;
  deXuatDauGiay: number | null;
  deXuatCuoiGiay: number | null;
  cauDau: string | null;
  cauCuoi: string | null;
  lyDo: readonly string[];
  duyetDauGiay: number | null;
  duyetCuoiGiay: number | null;
  attempts: number;
}

export function linkVideoCat(webBaseUrl: string, cohortId: string, sessionId: string): string {
  return `${webBaseUrl.replace(/\/+$/, "")}/quan-tri/${cohortId}/buoi/${sessionId}#video`;
}

export function buildVideoCatText(input: VideoCatTinInput): string {
  const tieuDe = `Video Buổi ${input.soBuoi} · ${input.maLop} (${ngayBuoi(input.sessionDate)})`;
  const link = linkVideoCat(input.webBaseUrl, input.cohortId, input.sessionId);

  if (input.loai === "da_tu_mo") {
    const dau = input.duyetDauGiay === null || input.duyetDauGiay <= 0 ? "không cắt" : giayRaGioPhutGiay(input.duyetDauGiay);
    const cuoi = input.duyetCuoiGiay === null ? "không cắt" : giayRaGioPhutGiay(input.duyetCuoiGiay);
    return `${tieuDe} đã tự cắt và mở cho học viên. Đầu: ${dau}, cuối: ${cuoi}. Sai mốc thì mở link để sửa: ${link}`;
  }
  if (input.loai === "loi_cat") {
    return `${tieuDe} cắt lỗi ${input.attempts} lần nên vẫn đang giữ, học viên chưa xem được. Mở link để thử lại: ${link}`;
  }

  const dongMoc = (giay: number | null, cau: string | null, nhan: string, khongThay: string): string => {
    if (giay === null) return `${khongThay}.`;
    const moc = `${nhan} ở ${giayRaGioPhutGiay(giay)}`;
    const chu = cau === null ? "" : cauTaiMoc(cau);
    return chu === "" ? `${moc}.` : `${moc}, câu tại mốc: "${chu}"`;
  };
  const lyDo = input.lyDo.filter((ma) => Object.prototype.hasOwnProperty.call(LY_DO_KHONG_RO_CHU, ma)).map((ma) => LY_DO_KHONG_RO_CHU[ma]);
  const duHaiMoc = input.deXuatDauGiay !== null && input.deXuatCuoiGiay !== null;
  return [
    `${input.loai === "nhac_lai" ? "Nhắc lại: " : ""}${tieuDe} đang chờ anh duyệt trước khi mở cho học viên.`,
    dongMoc(input.deXuatDauGiay, input.cauDau, "Cắt đầu", "Chưa tìm thấy câu mở lớp"),
    dongMoc(input.deXuatCuoiGiay, input.cauCuoi, "Cắt cuối", "Chưa tìm thấy câu chào cuối buổi"),
    ...(lyDo.length > 0 ? [`Lý do cần duyệt: ${lyDo.join(", ")}.`] : []),
    ...(duHaiMoc ? ['Trả lời "ok" để cắt đúng hai mốc này và mở cho học viên.'] : []),
    `Xem, nghe thử hoặc chỉnh mốc: ${link}`,
  ].join("\n");
}

// ---- SQL ----------------------------------------------------------------------------------------------

const RECIPIENT_COUNT_SQL = `
  SELECT count(DISTINCT links.zalo_user_id)::int AS count
  FROM he_thong.zalo_links links
  WHERE links.unlinked_at IS NULL
    AND EXISTS (
      SELECT 1 FROM he_thong.user_roles roles
      WHERE roles.user_id = links.user_id AND roles.role IN ${ADMIN_ROLES_SQL}
    )
`;

/** Điều kiện trạng thái để một loại tin còn được gửi; dùng cả lúc chọn lẫn lúc giành. */
const CON_HIEU_LUC = (v: string, loai: string) => `(
  (${loai} IN ('xin_duyet', 'nhac_lai') AND ${v}.trang_thai = 'cho_duyet')
  OR (${loai} = 'da_tu_mo' AND ${v}.trang_thai = 'da_mo' AND ${v}.tu_dong AND ${v}.mo_luc > now() - interval '7 days')
  OR (${loai} = 'loi_cat' AND ${v}.trang_thai = 'loi_cat')
)`;

/**
 * Đợt của tin `loi_cat` = một lượt duyệt: giây epoch của `duyet_luc` (mỗi lần duyệt API đặt `duyet_luc = now()`);
 * lượt tự mở có `duyet_luc` NULL ⇒ 0. Duyệt lại rồi cắt lỗi lần nữa ⇒ đợt mới, báo lại; cùng lượt ⇒ một tin.
 */
const DOT_LOI_CAT = (v: string) => `COALESCE(extract(epoch FROM date_trunc('second', ${v}.duyet_luc))::int, 0)`;

const DUE_SQL = `
  WITH nguoi_nhan AS (
    SELECT DISTINCT links.user_id, links.zalo_user_id
    FROM he_thong.zalo_links links
    WHERE links.unlinked_at IS NULL
      AND EXISTS (
        SELECT 1 FROM he_thong.user_roles roles
        WHERE roles.user_id = links.user_id AND roles.role IN ${ADMIN_ROLES_SQL}
      )
  ), buoi AS (
    SELECT v.*
    FROM lop_hoc.zoom_video_cat v
    WHERE v.trang_thai IN ('cho_duyet', 'loi_cat')
       OR (v.trang_thai = 'da_mo' AND v.tu_dong AND v.mo_luc > now() - interval '7 days')
  )
  SELECT
    buoi.cohort_session_id::text AS session_id,
    nguoi_nhan.user_id::text AS user_id,
    nguoi_nhan.zalo_user_id AS chat_id,
    due.loai,
    due.dot,
    sessions.cohort_id::text AS cohort_id,
    sessions.session_date,
    cohorts.code AS cohort_code,
    lessons.order_index AS so_buoi,
    buoi.de_xuat_dau_giay::float8 AS de_xuat_dau_giay,
    buoi.de_xuat_cuoi_giay::float8 AS de_xuat_cuoi_giay,
    buoi.cau_dau,
    buoi.cau_cuoi,
    buoi.ly_do_khong_ro,
    buoi.duyet_dau_giay::float8 AS duyet_dau_giay,
    buoi.duyet_cuoi_giay::float8 AS duyet_cuoi_giay,
    buoi.attempts
  FROM buoi
  JOIN lop_hoc.cohort_sessions sessions ON sessions.id = buoi.cohort_session_id
  JOIN lop_hoc.cohorts cohorts ON cohorts.id = sessions.cohort_id
  JOIN lop_hoc.lessons lessons ON lessons.id = sessions.lesson_id
  CROSS JOIN nguoi_nhan
  CROSS JOIN LATERAL (
    SELECT 'xin_duyet'::text AS loai, 0 AS dot
    WHERE buoi.trang_thai = 'cho_duyet'
      AND NOT EXISTS (
        SELECT 1 FROM he_thong.zalo_video_cat_tin tin
        WHERE tin.cohort_session_id = buoi.cohort_session_id AND tin.zalo_chat_id = nguoi_nhan.zalo_user_id
          AND tin.loai = 'xin_duyet'
      )
    UNION ALL
    SELECT 'nhac_lai'::text, max(tin.dot) + 1
    FROM he_thong.zalo_video_cat_tin tin
    WHERE buoi.trang_thai = 'cho_duyet'
      AND tin.cohort_session_id = buoi.cohort_session_id AND tin.zalo_chat_id = nguoi_nhan.zalo_user_id
      AND tin.loai IN ('xin_duyet', 'nhac_lai')
    HAVING count(*) > 0
      AND max(coalesce(tin.sent_at, tin.failed_at, tin.created_at)) <= now() - interval '24 hours'
    UNION ALL
    SELECT 'da_tu_mo'::text, 0
    WHERE buoi.trang_thai = 'da_mo'
      AND NOT EXISTS (
        SELECT 1 FROM he_thong.zalo_video_cat_tin tin
        WHERE tin.cohort_session_id = buoi.cohort_session_id AND tin.zalo_chat_id = nguoi_nhan.zalo_user_id
          AND tin.loai = 'da_tu_mo'
      )
    UNION ALL
    SELECT 'loi_cat'::text, ${DOT_LOI_CAT("buoi")}
    WHERE buoi.trang_thai = 'loi_cat'
      AND NOT EXISTS (
        SELECT 1 FROM he_thong.zalo_video_cat_tin tin
        WHERE tin.cohort_session_id = buoi.cohort_session_id AND tin.zalo_chat_id = nguoi_nhan.zalo_user_id
          AND tin.loai = 'loi_cat' AND tin.dot = ${DOT_LOI_CAT("buoi")}
      )
  ) due
  ORDER BY buoi.cohort_session_id, nguoi_nhan.zalo_user_id, due.loai
`;

/** Giành lượt gửi: chỉ khi buổi còn đúng trạng thái của loại tin; trùng khoá ⇒ không trả dòng nào. */
const CLAIM_SQL = `
  INSERT INTO he_thong.zalo_video_cat_tin (cohort_session_id, loai, dot, zalo_chat_id, user_id)
  SELECT $1::bigint, $2::text, $3::int, $4::text, $5::bigint
  WHERE EXISTS (
    SELECT 1 FROM lop_hoc.zoom_video_cat v
    WHERE v.cohort_session_id = $1::bigint AND ${CON_HIEU_LUC("v", "$2::text")}
  )
  ON CONFLICT ON CONSTRAINT uq_zalo_video_cat_tin DO NOTHING
  RETURNING id::text AS id
`;

const MARK_SENT_SQL = `
  UPDATE he_thong.zalo_video_cat_tin SET trang_thai = 'sent', sent_at = now() WHERE id = $1 AND trang_thai = 'pending'
`;
const MARK_FAILED_SQL = `
  UPDATE he_thong.zalo_video_cat_tin SET trang_thai = 'failed', failure_reason = $2, failed_at = now()
  WHERE id = $1 AND trang_thai = 'pending'
`;
const MONTH_COUNT_SQL = `
  SELECT count(*)::int AS count FROM he_thong.zalo_outbound_messages
  WHERE thang = to_char(now() AT TIME ZONE '${VN}', 'YYYY-MM')
`;

interface DueRow {
  session_id: string;
  user_id: string;
  chat_id: string;
  loai: LoaiTinVideoCat;
  dot: number;
  cohort_id: string;
  session_date: Date;
  cohort_code: string;
  so_buoi: number;
  de_xuat_dau_giay: number | null;
  de_xuat_cuoi_giay: number | null;
  cau_dau: string | null;
  cau_cuoi: string | null;
  ly_do_khong_ro: string[] | null;
  duyet_dau_giay: number | null;
  duyet_cuoi_giay: number | null;
  attempts: number;
}

// ---- Vòng nhắn ----------------------------------------------------------------------------------------

export interface VideoCatAlertTickResult {
  /** `false` khi không có người duyệt nào nhận được tin (không ai có vai quản trị kèm liên kết Zalo). */
  coNguoiNhan: boolean;
  claimed: number;
  sent: number;
  failed: number;
}

/** Tên lỗi hoặc mã SQLSTATE; không bao giờ là message. */
function errorCode(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : error.name;
  }
  return "unknown";
}

/** Một nhịp. Ném lỗi khi câu chọn lỗi; lỗi của từng tin được giữ lại, đánh `failed` và đi tiếp. */
export async function runVideoCatAlertTick(options: {
  pool: pg.Pool;
  send: SendVideoCatAlert;
  webBaseUrl: string;
}): Promise<VideoCatAlertTickResult> {
  const result: VideoCatAlertTickResult = { coNguoiNhan: true, claimed: 0, sent: 0, failed: 0 };
  const recipients = await options.pool.query<{ count: number }>(RECIPIENT_COUNT_SQL);
  if (Number(recipients.rows[0]?.count ?? 0) === 0) {
    result.coNguoiNhan = false;
    return result;
  }

  const due = await options.pool.query<DueRow>(DUE_SQL);
  for (const row of due.rows) {
    let claimedId: string | undefined;
    try {
      const claim = await options.pool.query<{ id: string }>(CLAIM_SQL, [row.session_id, row.loai, row.dot, row.chat_id, row.user_id]);
      claimedId = claim.rows[0]?.id;
      if (!claimedId) continue;
      result.claimed += 1;

      const count = await options.pool.query<{ count: number }>(MONTH_COUNT_SQL);
      if (Number(count.rows[0]?.count ?? 0) >= ZALO_OUTBOUND_ALERT_THRESHOLD) {
        await options.pool.query(MARK_FAILED_SQL, [claimedId, "cap_reserved_for_group" satisfies LyDoGuiHong]);
        result.failed += 1;
        continue;
      }

      const text = buildVideoCatText({
        loai: row.loai,
        soBuoi: Number(row.so_buoi),
        maLop: row.cohort_code,
        sessionDate: new Date(row.session_date),
        cohortId: row.cohort_id,
        sessionId: row.session_id,
        webBaseUrl: options.webBaseUrl,
        deXuatDauGiay: row.de_xuat_dau_giay,
        deXuatCuoiGiay: row.de_xuat_cuoi_giay,
        cauDau: row.cau_dau,
        cauCuoi: row.cau_cuoi,
        lyDo: row.ly_do_khong_ro ?? [],
        duyetDauGiay: row.duyet_dau_giay,
        duyetCuoiGiay: row.duyet_cuoi_giay,
        attempts: Number(row.attempts),
      });
      const sent = await options.send(row.chat_id, text, "notification");
      if (sent.ok) {
        await options.pool.query(MARK_SENT_SQL, [claimedId]);
        result.sent += 1;
      } else {
        const reason: LyDoGuiHong = sent.reason === "cap" ? "cap" : "send_failed";
        await options.pool.query(MARK_FAILED_SQL, [claimedId, reason]);
        result.failed += 1;
        console.warn(`[zalo-bot] video_cat_alert_send_failed ${reason}`);
      }
    } catch (error) {
      console.warn(`[zalo-bot] video_cat_alert_target_failed ${errorCode(error)}`);
      if (claimedId) {
        result.failed += 1;
        await options.pool.query(MARK_FAILED_SQL, [claimedId, "send_failed" satisfies LyDoGuiHong]).catch(() => undefined);
      }
    }
  }
  return result;
}

export type StopVideoCatAlert = (() => Promise<void>) & CronLivenessSource;

/** Chạy ngay khi start rồi lặp mỗi `intervalMs`; không để các nhịp chồng lên nhau. */
export function startVideoCatAlertLoop(options: {
  pool: pg.Pool;
  send: SendVideoCatAlert;
  webBaseUrl: string;
  intervalMs?: number;
}): StopVideoCatAlert {
  const intervalMs = options.intervalMs !== undefined && Number.isFinite(options.intervalMs) && options.intervalMs > 0
    ? options.intervalMs
    : VIDEO_CAT_ALERT_INTERVAL_MS;
  let inFlight = false;
  let current: Promise<void> = Promise.resolve();
  let lastTickAt = Date.now();
  let consecutiveFailures = 0;
  // Cảnh báo "không có người nhận" một lần cho mỗi lượt chuyển từ có sang không.
  let daCanhBaoKhongNguoiNhan = false;
  const tick = async (): Promise<void> => {
    inFlight = true;
    try {
      const result = await runVideoCatAlertTick(options);
      consecutiveFailures = 0;
      if (!result.coNguoiNhan && !daCanhBaoKhongNguoiNhan) {
        console.warn("[zalo-bot] video_cat_alert_no_recipient");
        daCanhBaoKhongNguoiNhan = true;
      } else if (result.coNguoiNhan) {
        daCanhBaoKhongNguoiNhan = false;
      }
    } catch (error) {
      consecutiveFailures += 1;
      console.warn(`[zalo-bot] video_cat_alert_tick_failed ${errorCode(error)}`);
    } finally {
      lastTickAt = Date.now();
      inFlight = false;
    }
  };
  const run = (): void => {
    if (!inFlight) current = tick();
  };
  const handle = setInterval(run, intervalMs);
  handle.unref?.();
  run();
  const stop = async () => {
    clearInterval(handle);
    await current;
  };
  return Object.defineProperties(stop, {
    name: { value: "zalo_video_cat_alert" },
    intervalMs: { value: intervalMs },
    lastTickAt: { value: () => lastTickAt },
    consecutiveFailures: { value: () => consecutiveFailures },
  }) as StopVideoCatAlert;
}
