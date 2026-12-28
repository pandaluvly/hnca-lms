/**
 * Luật chuyển trạng thái bài viết (`.ai/DC-thu-vien-pr2-viet-duyet.md` H7, `.ai/DR-thu-vien-tai-lieu.md` §4).
 * Hàm thuần: service chỉ gọi hàm này để biết một hành động có được phép không và ghi theo cách nào; không có luật trạng thái
 * nào khác ở service hay SQL.
 */

export const TRANG_THAI_BAI = ["nhap", "cho_duyet", "da_dang", "tu_choi", "go"] as const;
export type TrangThaiBai = (typeof TRANG_THAI_BAI)[number];

/** `staff` = giảng viên, mentor, admin: đăng thẳng, duyệt, gỡ. `hoc_vien` = người từng học: chờ duyệt. */
export type VaiViet = "hoc_vien" | "staff";

export const HANH_DONG_BAI = ["sua", "gui", "xoa", "duyet", "tu_choi", "go"] as const;
export type HanhDongBai = (typeof HANH_DONG_BAI)[number];

/**
 * Cách ghi:
 * - `ghi_thang`    sửa trực tiếp vào bản đang có (nháp, bài cần sửa, bài đã đăng của staff).
 * - `ghi_ban_sua`  bài đã đăng của học viên: ghi vào `ban_sua_*`, bản đang hiện giữ nguyên tới khi duyệt.
 * - `gui_duyet`    học viên gửi: sang `cho_duyet`.
 * - `dang_thang`   staff gửi: sang `da_dang`.
 * - `xoa_mem`      xoá nháp (đặt `xoa_luc`).
 * - `duyet`        `cho_duyet` sang `da_dang`.
 * - `ap_ban_sua`   duyệt bản sửa của bài đã đăng: áp `ban_sua_*` vào bản hiện, xoá `ban_sua_*`.
 * - `tu_choi`      `cho_duyet` sang `tu_choi` kèm lý do.
 * - `bo_ban_sua`   từ chối bản sửa của bài đã đăng: xoá `ban_sua_*`, giữ bản đang hiện, lưu lý do.
 * - `go`           `da_dang` sang `go` kèm lý do.
 */
export type CachGhi =
  | "ghi_thang"
  | "ghi_ban_sua"
  | "gui_duyet"
  | "dang_thang"
  | "xoa_mem"
  | "duyet"
  | "ap_ban_sua"
  | "tu_choi"
  | "bo_ban_sua"
  | "go";

export type ChuyenKetQua =
  | { ok: true; trangThaiMoi: TrangThaiBai; cach: CachGhi }
  | { ok: false; loi: "VAI_KHONG_DU" | "TRANG_THAI_KHONG_HOP_LE" };

const CHI_STAFF: readonly HanhDongBai[] = ["duyet", "tu_choi", "go"];

const ok = (trangThaiMoi: TrangThaiBai, cach: CachGhi): ChuyenKetQua => ({ ok: true, trangThaiMoi, cach });
const sai: ChuyenKetQua = { ok: false, loi: "TRANG_THAI_KHONG_HOP_LE" };

/**
 * @param coBanSua bài đã đăng đang có bản sửa chờ duyệt (`ban_sua_md IS NOT NULL`).
 */
export function chuyenTrangThai(
  vai: VaiViet,
  trangThai: TrangThaiBai,
  hanhDong: HanhDongBai,
  coBanSua = false,
): ChuyenKetQua {
  if (CHI_STAFF.includes(hanhDong) && vai !== "staff") return { ok: false, loi: "VAI_KHONG_DU" };
  // Bản sửa chờ duyệt chỉ tồn tại ở bài đã đăng; cờ này ở trạng thái khác là dữ liệu sai, không hành động nào được chạy trên nó.
  if (coBanSua && trangThai !== "da_dang") return sai;

  switch (hanhDong) {
    case "sua":
      if (trangThai === "nhap" || trangThai === "tu_choi") return ok(trangThai, "ghi_thang");
      if (trangThai === "da_dang") return vai === "staff" ? ok("da_dang", "ghi_thang") : ok("da_dang", "ghi_ban_sua");
      return sai;
    case "gui":
      if (trangThai === "nhap" || trangThai === "tu_choi") {
        return vai === "staff" ? ok("da_dang", "dang_thang") : ok("cho_duyet", "gui_duyet");
      }
      return sai;
    case "xoa":
      return trangThai === "nhap" ? ok("nhap", "xoa_mem") : sai;
    case "duyet":
      if (trangThai === "cho_duyet") return ok("da_dang", "duyet");
      if (trangThai === "da_dang" && coBanSua) return ok("da_dang", "ap_ban_sua");
      return sai;
    case "tu_choi":
      if (trangThai === "cho_duyet") return ok("tu_choi", "tu_choi");
      if (trangThai === "da_dang" && coBanSua) return ok("da_dang", "bo_ban_sua");
      return sai;
    case "go":
      return trangThai === "da_dang" ? ok("go", "go") : sai;
  }
}
