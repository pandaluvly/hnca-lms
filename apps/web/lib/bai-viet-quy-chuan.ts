/**
 * Kiểm bài viết theo quy chuẩn ngay trên máy (`.ai/QUY-CHUAN-BAI-VIET.md` §1, §2; DC `.ai/DC-thu-vien-pr5c-web-viet-bai.md` H8).
 * Hàm thuần, không gọi API: cột "Kiểm theo quy chuẩn" của trình soạn gọi mỗi khi người viết ngừng gõ, và nút Gửi/Đăng gọi lại
 * một lần trước khi gửi. Chỉ kiểm định dạng và an toàn; không đụng giọng văn.
 */

/** Trần số chữ một mục (quy chuẩn 1.6). */
const TRAN_CHU_MOT_MUC = 500;
/** Bài từ chừng này chữ trở lên phải có ít nhất hai mục H2 (quy chuẩn 1.5). */
const NGUONG_CHU_CAN_MUC = 300;
/** Số mục H2 tối thiểu của bài đủ dài. */
const SO_MUC_H2_TOI_THIEU = 2;
/** Số cột tối đa của bảng (quy chuẩn 1.9). */
const TRAN_COT_BANG = 6;
/** Số chữ tối thiểu của một tên mục (quy chuẩn 1.4). */
const TEN_MUC_TOI_THIEU_CHU = 3;
export const TIEU_DE_TOI_THIEU = 5;
export const TIEU_DE_TOI_DA = 150;

/**
 * `ok` đạt; `nhac` nhắc, không chặn gửi (người viết bấm "Vẫn gửi" được); `chan` chặn gửi tới khi sửa.
 */
type MucDoKiem = "ok" | "nhac" | "chan";

export interface DongKiem {
  readonly id: string;
  readonly mucDo: MucDoKiem;
  readonly chu: string;
}

const DONG_RAO = /^\s*(```|~~~)/;
const DONG_TIEU_DE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const ANH_MD = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

/** Số chữ của một đoạn markdown: bỏ cú pháp ảnh, giữ chữ của link, bỏ ký hiệu định dạng. */
function demChu(markdown: string): number {
  const chu = markdown
    .replace(ANH_MD, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`|~-]/g, " ");
  return chu.split(/\s+/).filter((t) => t !== "").length;
}

interface Muc {
  readonly ten: string;
  readonly cap: 2 | 3 | 0;
  readonly chu: number;
}

interface PhanTich {
  readonly muc: readonly Muc[];
  readonly soH2: number;
  readonly tongChu: number;
  readonly anhThieu: number;
  readonly soAnh: number;
  readonly bangQuaRong: readonly number[];
}

function tenMucSach(ten: string): string {
  return ten.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`~]/g, "").trim();
}

function phanTich(markdown: string): PhanTich {
  const muc: { ten: string; cap: 2 | 3 | 0; dong: string[] }[] = [{ ten: "Phần mở đầu", cap: 0, dong: [] }];
  const bangQuaRong: number[] = [];
  let trongRao = false;
  let soH2 = 0;
  const dong = markdown.split(/\r?\n/);
  for (let i = 0; i < dong.length; i += 1) {
    const d = dong[i]!;
    if (DONG_RAO.test(d)) {
      trongRao = !trongRao;
      muc[muc.length - 1]!.dong.push(d);
      continue;
    }
    if (trongRao) {
      muc[muc.length - 1]!.dong.push(d);
      continue;
    }
    const m = DONG_TIEU_DE.exec(d);
    if (m !== null && m[1]!.length <= 3) {
      // Trong editor H1 đã hạ về H2; markdown ngoài vào có `#` thì coi như mục.
      const cap = m[1]!.length === 3 ? 3 : 2;
      if (cap === 2) soH2 += 1;
      muc.push({ ten: tenMucSach(m[2]!), cap, dong: [] });
      continue;
    }
    if (/^\s*\|/.test(d) && /^[ \t|:]*-[ \t|:-]*$/.test(dong[i + 1] ?? "") && (dong[i + 1] ?? "").includes("|")) {
      const cot = d.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).length;
      if (cot > TRAN_COT_BANG) bangQuaRong.push(cot);
    }
    muc[muc.length - 1]!.dong.push(d);
  }
  const ketQua: Muc[] = muc
    .map((m) => ({ ten: m.ten, cap: m.cap, chu: demChu(m.dong.join("\n")) }))
    .filter((m) => m.cap !== 0 || m.chu > 0);
  const anh = [...markdown.matchAll(ANH_MD)];
  return {
    muc: ketQua,
    soH2,
    tongChu: ketQua.reduce((tong, m) => tong + m.chu, 0),
    soAnh: anh.length,
    anhThieu: anh.filter((a) => (a[1] ?? "").trim() === "").length,
    bangQuaRong,
  };
}

/** Số ảnh chưa có chú thích trong markdown (chú thích là phần `alt` của `![alt](anh:<id>)`). */
export function soAnhThieuChuThich(markdown: string): number {
  return phanTich(markdown).anhThieu;
}

// --- Quét thông tin nhạy cảm (quy chuẩn §2) -----------------------------------------------------

const SDT_VN = /(?<![\d+])(?:\+84|0)[\s.-]?[1-9](?:[\s.-]?\d){8}(?!\d)/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const IP = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g;
const KHOA_CO_TIEN_TO = /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}|\b(?:ghp|gho|ghs|xox[abprs]|AKIA|AIza)[A-Za-z0-9_-]{16,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
const CHUOI_DAI = /(?<![A-Za-z0-9_-])[A-Za-z0-9_+/=-]{32,}(?![A-Za-z0-9_+/=-])/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINK_GIOI_THIEU = /https?:\/\/[^\s)>\]]*[?&](?:aff|aff_id|affid|affiliate|ref|ref_id|refcode|referral|utm_source)=[^\s&)>\]]+/gi;
const URL_BAT_KY = /https?:\/\/[^\s)>\]]+/g;

export interface KetQuaQuet {
  readonly soDienThoai: number;
  readonly email: number;
  readonly khoa: number;
  readonly diaChiIp: number;
  readonly lienKetGioiThieu: number;
}

/** Đếm chỗ nghi lộ thông tin; không sửa chữ. Ảnh và tên ảnh `anh:<id>` không bị quét. */
export function quetThongTinNhayCam(markdown: string): KetQuaQuet {
  const sachAnh = markdown.replace(ANH_MD, " $1 ");
  const gioiThieu = sachAnh.match(LINK_GIOI_THIEU)?.length ?? 0;
  const khongUrl = sachAnh.replace(URL_BAT_KY, " ");
  const khoaTienTo = khongUrl.match(KHOA_CO_TIEN_TO)?.length ?? 0;
  const conLai = khongUrl.replace(KHOA_CO_TIEN_TO, " ");
  const khoaDai = (conLai.match(CHUOI_DAI) ?? []).filter((s) => /\d/.test(s) && /[A-Za-z]/.test(s) && !UUID.test(s)).length;
  return {
    soDienThoai: sachAnh.match(SDT_VN)?.length ?? 0,
    email: sachAnh.match(EMAIL)?.length ?? 0,
    khoa: khoaTienTo + khoaDai,
    diaChiIp: khongUrl.match(IP)?.length ?? 0,
    lienKetGioiThieu: gioiThieu,
  };
}

// --- Hàm chính ----------------------------------------------------------------------------------

function soNhieu(n: number, mot: string): string {
  return `${n} ${mot}`;
}

/**
 * Các dòng của khối "Kiểm theo quy chuẩn", theo thứ tự hiện. Mỗi dòng có `mucDo` để vẽ icon và chữ (không chỉ màu).
 * `chan` chỉ có ở hai việc quy chuẩn bắt buộc mà trình soạn chặn được: tên bài dưới 5 ký tự và ảnh chưa có chú thích.
 */
export function kiemQuyChuan(tieuDe: string, markdown: string): DongKiem[] {
  const ra: DongKiem[] = [];
  const doDai = Array.from(tieuDe.trim()).length;
  if (doDai < TIEU_DE_TOI_THIEU) ra.push({ id: "tieu-de", mucDo: "chan", chu: `Tên bài cần từ ${TIEU_DE_TOI_THIEU} ký tự (đang ${doDai}/${TIEU_DE_TOI_DA})` });
  else if (doDai > TIEU_DE_TOI_DA) ra.push({ id: "tieu-de", mucDo: "chan", chu: `Tên bài tối đa ${TIEU_DE_TOI_DA} ký tự (đang ${doDai}/${TIEU_DE_TOI_DA})` });
  else ra.push({ id: "tieu-de", mucDo: "ok", chu: `Tên bài ${doDai}/${TIEU_DE_TOI_DA} ký tự` });

  const pt = phanTich(markdown);

  const mucDai = pt.muc.filter((m) => m.chu > TRAN_CHU_MOT_MUC);
  if (mucDai.length > 0) {
    ra.push({
      id: "muc-dai",
      mucDo: "nhac",
      chu: `Mục quá ${TRAN_CHU_MOT_MUC} chữ: ${mucDai.map((m) => `${m.ten} (${m.chu} chữ)`).join("; ")}. Nên tách mục con.`,
    });
  } else if (pt.tongChu > 0) {
    ra.push({ id: "muc-dai", mucDo: "ok", chu: `Mỗi mục không quá ${TRAN_CHU_MOT_MUC} chữ` });
  }

  if (pt.soAnh > 0) {
    if (pt.anhThieu > 0) ra.push({ id: "anh", mucDo: "chan", chu: `${soNhieu(pt.anhThieu, "ảnh")} chưa có chú thích. Bé Thông chỉ đọc chú thích, ảnh không chú thích bị bỏ.` });
    else ra.push({ id: "anh", mucDo: "ok", chu: `${soNhieu(pt.soAnh, "ảnh")} đều có chú thích` });
  }

  if (pt.tongChu >= NGUONG_CHU_CAN_MUC) {
    if (pt.soH2 < SO_MUC_H2_TOI_THIEU) ra.push({ id: "so-muc", mucDo: "nhac", chu: `Bài từ ${NGUONG_CHU_CAN_MUC} chữ nên có ít nhất ${SO_MUC_H2_TOI_THIEU} mục H2 (đang ${pt.soH2})` });
    else ra.push({ id: "so-muc", mucDo: "ok", chu: `${soNhieu(pt.soH2, "mục")} H2` });
  }

  const mucNgan = pt.muc.filter((m) => m.cap !== 0 && m.ten.split(/\s+/).filter((t) => t !== "").length < TEN_MUC_TOI_THIEU_CHU);
  if (mucNgan.length > 0) {
    ra.push({ id: "ten-muc", mucDo: "nhac", chu: `Tên mục dưới ${TEN_MUC_TOI_THIEU_CHU} chữ: ${mucNgan.map((m) => (m.ten === "" ? "(trống)" : m.ten)).join("; ")}. Tên mục nên tự đủ nghĩa khi đứng riêng.` });
  }

  if (pt.bangQuaRong.length > 0) {
    ra.push({ id: "bang", mucDo: "nhac", chu: `Bảng quá ${TRAN_COT_BANG} cột (${pt.bangQuaRong.join(", ")} cột). Nên tách bảng.` });
  }

  const nhay = quetThongTinNhayCam(markdown);
  const them = (id: string, so: number, chu: string) => {
    if (so > 0) ra.push({ id, mucDo: "nhac", chu: `${chu} (${so} chỗ). Gỡ trước khi gửi nếu không phải của chính anh/chị.` });
  };
  them("nhay-cam-sdt", nhay.soDienThoai, "Nghi có số điện thoại");
  them("nhay-cam-email", nhay.email, "Nghi có email");
  them("nhay-cam-khoa", nhay.khoa, "Nghi có khoá hoặc token");
  them("nhay-cam-ip", nhay.diaChiIp, "Nghi có địa chỉ IP");
  them("nhay-cam-gioi-thieu", nhay.lienKetGioiThieu, "Nghi có link giới thiệu");

  return ra;
}

/** Các điều chặn gửi (`mucDo: "chan"`). */
export function dieuChanGui(dong: readonly DongKiem[]): DongKiem[] {
  return dong.filter((d) => d.mucDo === "chan");
}

/** Các điều chỉ nhắc: dialog "Gửi khi còn N điều cần xem?" liệt kê, người viết vẫn gửi được. */
export function dieuNhacKhiGui(dong: readonly DongKiem[]): DongKiem[] {
  return dong.filter((d) => d.mucDo === "nhac");
}
