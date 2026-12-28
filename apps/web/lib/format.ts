/**
 * Định dạng thời gian theo múi giờ CỦA LỚP, không phải của máy người dùng.
 *
 * `SPEC-web-ui §5.1`: học viên ở múi khác (đi công tác) mà thấy giờ máy sẽ tới
 * lớp sai giờ. `cohort.timezone` là nguồn sự thật, và màn hình phải NÓI RÕ đang
 * hiện theo múi nào.
 */

const WEEKDAY = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];

function parts(iso: string, timeZone: string): Record<string, string> {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const out: Record<string, string> = {};
  for (const p of fmt.formatToParts(new Date(iso))) out[p.type] = p.value;
  return out;
}

/** "26/11/2026" — ngày của một mốc thời gian (ISO) theo `timeZone`; không phụ thuộc múi giờ máy. */
export function formatDate(iso: string, timeZone: string): string {
  const p = parts(iso, timeZone);
  return `${p.day}/${p.month}/${p.year}`;
}

/** Hai thời điểm có cùng ngày lịch theo `timeZone` của lớp không (không phụ thuộc múi giờ máy). */
export function cungNgayTheoMuiGio(aIso: string, bIso: string, timeZone: string): boolean {
  const ngay = (iso: string): string => {
    const p = parts(iso, timeZone);
    return `${p.year}-${p.month}-${p.day}`;
  };
  return ngay(aIso) === ngay(bIso);
}

/** "20:00" */
export function formatTime(iso: string, timeZone: string): string {
  const p = parts(iso, timeZone);
  return `${p.hour}:${p.minute}`;
}

/** "20:00 – 22:00" — en dash, có khoảng trắng hai bên cho dễ đọc. */
export function formatTimeRange(startIso: string, endIso: string, timeZone: string): string {
  return `${formatTime(startIso, timeZone)} – ${formatTime(endIso, timeZone)}`;
}

/** "Thứ Hai, 14/09/2026" */
export function formatFullDate(iso: string, timeZone: string): string {
  const p = parts(iso, timeZone);
  const idx = new Date(
    new Date(iso).toLocaleString("en-US", { timeZone }),
  ).getDay();
  return `${WEEKDAY[idx] ?? ""}, ${p.day}/${p.month}/${p.year}`;
}

/** "01/09/2026" — ngày thuần (cột `date`, không giờ nên không phụ thuộc múi giờ); chuỗi không đúng dạng giữ nguyên. */
export function formatDateOnly(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match === null ? value : `${match[3]}/${match[2]}/${match[1]}`;
}

/** "T2, 14/09" — dạng ngắn cho danh sách. */
export function formatShortDate(iso: string, timeZone: string): string {
  const p = parts(iso, timeZone);
  const idx = new Date(new Date(iso).toLocaleString("en-US", { timeZone })).getDay();
  const short = idx === 0 ? "CN" : `T${idx + 1}`;
  return `${short}, ${p.day}/${p.month}`;
}

/** Thứ viết tắt của tiếng Việt theo `weekday: "short"` của Intl (en-GB): T2…T7, CN. */
const THU_VIET_TAT: Readonly<Record<string, string>> = {
  mon: "T2",
  tue: "T3",
  wed: "T4",
  thu: "T5",
  fri: "T6",
  sat: "T7",
  sun: "CN",
};

/**
 * Mẫu ngày giờ của MỘT BUỔI HỌC (`SPEC-giao-dien-phase1 §2.2`): "T7, 24/10 · 19:30 – 22:30".
 *
 * Thêm năm sau dd/MM ("T7, 24/10/2027 · …") khi năm của buổi KHÁC năm của `now`, cả hai tính theo `timeZone`
 * của lớp — buổi lúc 00:30 giờ Việt Nam ngày 01/01 vẫn là ngày 01/01 dù UTC còn 31/12.
 * `now` do nơi gọi truyền vào để hàm không tự đọc đồng hồ. Không chứa múi giờ: nơi gọi tự ghi múi giờ
 * (`timezoneLabel`).
 */
export function formatSessionWhen(startIso: string, endIso: string, timeZone: string, now: Date): string {
  return `${formatSessionDay(startIso, timeZone, now)} · ${formatTimeRange(startIso, endIso, timeZone)}`;
}

/** Phần ngày của `formatSessionWhen`: "T6, 30/10", thêm năm khi khác năm của `now` (theo múi giờ lớp). */
export function formatSessionDay(startIso: string, timeZone: string, now: Date): string {
  const p = parts(startIso, timeZone);
  const thu = THU_VIET_TAT[(p.weekday ?? "").slice(0, 3).toLowerCase()] ?? "";
  const khacNam = p.year !== parts(now.toISOString(), timeZone).year;
  const ngay = khacNam ? `${p.day}/${p.month}/${p.year}` : `${p.day}/${p.month}`;
  return `${thu}, ${ngay}`;
}

/**
 * "28 phút" / "1 giờ 5 phút".
 *
 * Đếm theo PHÚT, không theo giây (DESIGN-TOKENS §6): số nhảy từng giây là
 * chuyển động liên tục không tắt được, vi phạm `prefers-reduced-motion`.
 */
export function formatMinutes(total: number): string {
  if (total < 60) return `${total} phút`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m === 0 ? `${h} giờ` : `${h} giờ ${m} phút`;
}

/** "08:13, T3, 16/12/2026" — mốc đầy đủ của một việc đã xảy ra, theo `timeZone` của lớp. */
export function formatMocDayDu(iso: string, timeZone: string): string {
  const p = parts(iso, timeZone);
  const thu = THU_VIET_TAT[(p.weekday ?? "").slice(0, 3).toLowerCase()] ?? "";
  return `${p.hour}:${p.minute}, ${thu}, ${p.day}/${p.month}/${p.year}`;
}

/** "2 giờ 49 phút 30 giây" / "8 phút 05 giây" / "45 giây" — độ dài một đoạn video, làm tròn xuống tới giây. */
export function formatThoiLuongGiay(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const gio = Math.floor(s / 3600);
  const phut = Math.floor((s % 3600) / 60);
  if (gio === 0 && phut === 0) return `${s} giây`;
  const giay = `${String(s % 60).padStart(2, "0")} giây`;
  return gio === 0 ? `${phut} phút ${giay}` : `${gio} giờ ${phut} phút ${giay}`;
}

/**
 * Dung lượng file theo `ui-patterns-chung` §1: số, một khoảng cách, đơn vị; dấu phẩy thập phân; bậc 1024.
 * "84 MB", "2,4 MB", "512 KB", "38 B". Từ 10 trở lên làm tròn nguyên, dưới 10 giữ một số lẻ (bỏ ",0").
 */
export function formatDungLuong(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  const donVi = ["B", "KB", "MB", "GB", "TB"] as const;
  let giaTri = bytes;
  let bac = 0;
  while (giaTri >= 1024 && bac < donVi.length - 1) {
    giaTri /= 1024;
    bac += 1;
  }
  const lam = bac === 0 ? Math.round(giaTri) : giaTri >= 10 ? Math.round(giaTri) : Math.round(giaTri * 10) / 10;
  // Làm tròn có thể đẩy 1023,6 KB lên 1024: sang bậc kế để không hiện "1024 KB".
  if (lam >= 1024 && bac < donVi.length - 1) return `1 ${donVi[bac + 1]}`;
  return `${String(lam).replace(".", ",")} ${donVi[bac]}`;
}

/**
 * Điểm chấm hiện gọn: "9.00" → "9", "8.50" → "8.5", "8.25" giữ nguyên. API trả `NUMERIC(4,2)` dạng
 * chuỗi; xử lý trên chuỗi để không qua số thực. Chuỗi không phải số thập phân thì trả nguyên văn.
 */
export function formatScore(score: string): string {
  const m = /^(\d+)(?:\.(\d*))?$/.exec(score);
  if (m === null) return score;
  const le = (m[2] ?? "").replace(/0+$/, "");
  return le === "" ? m[1]! : `${m[1]}.${le}`;
}

/** Múi giờ Việt Nam, cho màn không có `cohort.timezone` đi kèm (giảng viên/quản trị chấm bài, xem hạn). */
export const GIO_VIET_NAM = "Asia/Ho_Chi_Minh";

/** Nhãn múi giờ hiện dưới màn hình — §5.1 bắt buộc nói rõ. */
export function timezoneLabel(timeZone: string): string {
  return timeZone === GIO_VIET_NAM ? "Giờ Việt Nam (GMT+7)" : timeZone;
}

/**
 * Hậu tố tên nhà cung cấp cho nút vào học — `SPEC-web-ui §4.4` bảng ánh xạ:
 * "Nút vào học | `meeting_url`, nhãn theo `meeting_provider`".
 *
 * Vì sao nhãn phải nói tên nhà cung cấp: học viên biết mình sắp bị chuyển sang
 * app nào TRƯỚC khi bấm — khác nhau giữa "app đã cài, bấm là vào" và "phải tải
 * app mới", nhất là lúc còn 5 phút tới giờ học.
 *
 * Trả về HẬU TỐ chứ không phải cả nhãn, vì hai chỗ dùng có động từ khác nhau
 * ("Vào phòng học" ở danh sách, "Vào lớp ngay" khi đang diễn ra). Ghép cả nhãn
 * ở đây sẽ đẻ ra "Vào phòng học · Vào phòng học (Zoom)".
 *
 * `meeting_provider` là TEXT tự do trong DB (`cohort_sessions.meeting_provider`,
 * không có CHECK constraint), nên giá trị lạ hiện NGUYÊN VĂN — cùng kỷ luật với
 * bảng dịch trạng thái ở `lib/status.ts`: không nuốt thành nhãn quen.
 */
export function providerSuffix(provider: string | null): string {
  if (provider === null || provider.trim() === "") return "";
  const known: Record<string, string> = {
    zoom: "Zoom",
    meet: "Google Meet",
    google_meet: "Google Meet",
    teams: "Microsoft Teams",
  };
  return ` (${known[provider.toLowerCase()] ?? provider})`;
}
