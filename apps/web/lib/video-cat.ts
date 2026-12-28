/**
 * Phần thuần của thẻ "Video cho học viên": đọc ô mốc `giờ:phút:giây`, kiểm mốc theo cùng luật với API (`chuanHoaMoc`),
 * khung học viên đang xem, và câu chữ cho lỗi.
 */

import { ApiError } from "./api";
import type { VideoCat } from "./schemas";

/** Phần giữ lại ngắn hơn chừng này giây thì API không nhận. */
const GIU_LAI_TOI_THIEU_GIAY = 60;

const LOI_DINH_DANG = "Nhập mốc theo giờ:phút:giây, ví dụ 00:12:40";
const LOI_VUOT_DO_DAI = "Mốc vượt quá độ dài video";
export const LOI_THU_TU = "Mốc kết thúc phải sau mốc bắt đầu";
export const LOI_QUA_NGAN = "Phần giữ lại ngắn hơn 1 phút";

/** "00:12:40" ⇒ 760. Dạng khác ⇒ `null`. */
export function docMoc(chu: string): number | null {
  const m = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(chu.trim());
  return m === null ? null : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

export interface KetQuaKiemMoc {
  loiDau: string | null;
  loiCuoi: string | null;
  /** Thân gửi API; `null` = không cắt đầu đó. Chỉ dùng khi cả hai lỗi là `null`. */
  dauGiay: number | null;
  cuoiGiay: number | null;
  /** Độ dài phần giữ lại; `null` khi không tính được (nhiều đoạn ghi, chưa biết độ dài, ô sai). */
  giuLaiGiay: number | null;
}

/**
 * Kiểm hai ô mốc. Ô cuối để trống chỉ hợp lệ khi chưa biết độ dài phần cuối (không cắt cuối). Mốc đầu `00:00:00` và mốc
 * cuối bằng độ dài video (tính tròn giây) gửi `null`.
 */
export function kiemMoc(
  video: Pick<VideoCat, "so_doan_ghi" | "thoi_luong_dau_giay" | "thoi_luong_cuoi_giay">,
  chuDau: string,
  chuCuoi: string,
): KetQuaKiemMoc {
  const doDaiDau = video.thoi_luong_dau_giay === null ? null : Math.floor(video.thoi_luong_dau_giay);
  const doDaiCuoi = video.thoi_luong_cuoi_giay === null ? null : Math.floor(video.thoi_luong_cuoi_giay);
  const dau = docMoc(chuDau);
  const cuoi = docMoc(chuCuoi);
  const khongCatCuoiDoTrong = chuCuoi.trim() === "" && doDaiCuoi === null;
  const kq: KetQuaKiemMoc = { loiDau: null, loiCuoi: null, dauGiay: null, cuoiGiay: null, giuLaiGiay: null };

  if (dau === null) kq.loiDau = LOI_DINH_DANG;
  else if (doDaiDau !== null && dau > doDaiDau) kq.loiDau = LOI_VUOT_DO_DAI;
  if (cuoi === null && !khongCatCuoiDoTrong) kq.loiCuoi = LOI_DINH_DANG;
  else if (cuoi !== null && doDaiCuoi !== null && cuoi > doDaiCuoi) kq.loiCuoi = LOI_VUOT_DO_DAI;
  if (kq.loiDau !== null || kq.loiCuoi !== null) return kq;

  kq.dauGiay = dau === 0 ? null : dau;
  kq.cuoiGiay = cuoi === null || (doDaiCuoi !== null && cuoi >= doDaiCuoi) ? null : cuoi;
  if (kq.cuoiGiay === 0) {
    kq.loiCuoi = LOI_THU_TU;
    return kq;
  }

  if (video.so_doan_ghi === 1) {
    const doDai = doDaiDau ?? doDaiCuoi;
    const den = kq.cuoiGiay ?? doDai;
    if (den === null) return kq;
    const giuLai = den - (kq.dauGiay ?? 0);
    const loi = giuLai <= 0 ? LOI_THU_TU : giuLai < GIU_LAI_TOI_THIEU_GIAY ? LOI_QUA_NGAN : null;
    if (loi === null) kq.giuLaiGiay = giuLai;
    else if (kq.cuoiGiay !== null) kq.loiCuoi = loi;
    else kq.loiDau = loi;
    return kq;
  }

  // Nhiều đoạn ghi: mốc đầu nằm trên đoạn đầu, mốc cuối trên đoạn cuối, mỗi đoạn tự còn đủ dài.
  if (kq.dauGiay !== null && doDaiDau !== null && doDaiDau - kq.dauGiay < GIU_LAI_TOI_THIEU_GIAY) kq.loiDau = LOI_QUA_NGAN;
  if (kq.cuoiGiay !== null && kq.cuoiGiay < GIU_LAI_TOI_THIEU_GIAY) kq.loiCuoi = LOI_QUA_NGAN;
  return kq;
}

/**
 * Khung học viên đang xem khi video đã mở; `null` = bản gốc. Chỉ tính bản cắt mà mốc duyệt đang đòi (đầu > 0, cuối khác
 * `null`), cùng luật với API phát cho học viên: `khung_da_cat` còn giữ cả bản cắt của lần duyệt trước.
 */
export function khungDangXem(video: VideoCat): { tu: number; den: number | null } | null {
  const catDau = video.duyet.dau_giay !== null && video.duyet.dau_giay > 0;
  const catCuoi = video.duyet.cuoi_giay !== null;
  const soDoan = video.so_doan_ghi ?? Math.max(1, ...video.khung_da_cat.map((k) => k.part));
  const khungDau = video.khung_da_cat.find((k) => k.part === 1);
  const khungCuoi = video.khung_da_cat.find((k) => k.part === soDoan);
  const dungDau = soDoan === 1 ? catDau || catCuoi : catDau;
  const dungCuoi = soDoan === 1 ? catDau || catCuoi : catCuoi;
  const dau = dungDau ? khungDau : undefined;
  const cuoi = dungCuoi ? khungCuoi : undefined;
  if (dau === undefined && cuoi === undefined) return null;
  return { tu: dau?.tu_giay ?? 0, den: cuoi?.den_giay ?? video.thoi_luong_cuoi_giay };
}

/** SRT của API ⇒ WebVTT cho `<track>`: thêm đầu file, mốc giờ dùng dấu chấm trước phần nghìn giây. */
export function srtRaVtt(srt: string): string {
  return `WEBVTT\n\n${srt.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2")}`;
}

/** Chữ cho `last_error_code` của một lần cắt lỗi (mã do worker `zoom_video_cat` ghi). */
export function chuLoiCat(ma: string | null): string {
  if (ma === null) return "lỗi không xác định";
  if (ma === "disk_low") return "máy chủ không đủ chỗ trống để cắt";
  if (ma === "r2_goc_missing" || ma === "no_parts" || ma === "part_file_missing") return "không tìm thấy bản ghi gốc";
  if (ma === "r2_upload_missing" || ma.startsWith("r2:")) return "kho lưu video báo lỗi";
  if (ma === "timeout" || ma.endsWith("_timeout")) return "cắt quá lâu nên đã dừng";
  if (ma.startsWith("ffmpeg_") || ma.startsWith("ffprobe_")) return "công cụ cắt video báo lỗi";
  return "lỗi không xác định";
}

const LOI_THEO_LY_DO: Readonly<Record<string, string>> = {
  dau_qua_thoi_luong: "Mốc bắt đầu vượt quá độ dài video.",
  cuoi_qua_thoi_luong: "Mốc kết thúc vượt quá độ dài video.",
  cuoi_bang_khong: `${LOI_THU_TU}.`,
  moc_sai_thu_tu: `${LOI_THU_TU}.`,
  con_lai_qua_ngan: `${LOI_QUA_NGAN}.`,
  chua_biet_thoi_luong: "Chưa biết độ dài video nên chưa cắt đầu được.",
};

/** Câu cho Alert đầu thẻ khi API từ chối lệnh duyệt. */
export function chuLoiDuyet(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "INVALID_STATE_TRANSITION") return "Video của buổi này vừa đổi trạng thái nên chưa duyệt được. Tải lại trang để xem.";
    if (err.code === "VALIDATION_FAILED") {
      const lyDo = (err.details as { ly_do?: unknown } | null)?.ly_do;
      if (typeof lyDo === "string" && LOI_THEO_LY_DO[lyDo] !== undefined) return LOI_THEO_LY_DO[lyDo];
    }
  }
  return "Chưa lưu được. Thử lại.";
}
