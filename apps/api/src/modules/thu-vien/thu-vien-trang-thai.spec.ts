import {
  HANH_DONG_BAI,
  TRANG_THAI_BAI,
  chuyenTrangThai,
  type CachGhi,
  type HanhDongBai,
  type TrangThaiBai,
  type VaiViet,
} from "./thu-vien-trang-thai";

type Dong = [vai: VaiViet, trangThai: TrangThaiBai, hanhDong: HanhDongBai, coBanSua: boolean, moi: TrangThaiBai, cach: CachGhi];

/** Mọi tổ hợp được phép. Tổ hợp không có trong bảng này PHẢI bị từ chối (xem test cuối). */
const DUOC_PHEP: Dong[] = [
  // sửa
  ["hoc_vien", "nhap", "sua", false, "nhap", "ghi_thang"],
  ["hoc_vien", "tu_choi", "sua", false, "tu_choi", "ghi_thang"],
  ["hoc_vien", "da_dang", "sua", false, "da_dang", "ghi_ban_sua"],
  ["hoc_vien", "da_dang", "sua", true, "da_dang", "ghi_ban_sua"],
  ["staff", "nhap", "sua", false, "nhap", "ghi_thang"],
  ["staff", "tu_choi", "sua", false, "tu_choi", "ghi_thang"],
  ["staff", "da_dang", "sua", false, "da_dang", "ghi_thang"],
  ["staff", "da_dang", "sua", true, "da_dang", "ghi_thang"],
  // gửi
  ["hoc_vien", "nhap", "gui", false, "cho_duyet", "gui_duyet"],
  ["hoc_vien", "tu_choi", "gui", false, "cho_duyet", "gui_duyet"],
  ["staff", "nhap", "gui", false, "da_dang", "dang_thang"],
  ["staff", "tu_choi", "gui", false, "da_dang", "dang_thang"],
  // xoá nháp
  ["hoc_vien", "nhap", "xoa", false, "nhap", "xoa_mem"],
  ["staff", "nhap", "xoa", false, "nhap", "xoa_mem"],
  // duyệt
  ["staff", "cho_duyet", "duyet", false, "da_dang", "duyet"],
  ["staff", "da_dang", "duyet", true, "da_dang", "ap_ban_sua"],
  // từ chối
  ["staff", "cho_duyet", "tu_choi", false, "tu_choi", "tu_choi"],
  ["staff", "da_dang", "tu_choi", true, "da_dang", "bo_ban_sua"],
  // gỡ
  ["staff", "da_dang", "go", false, "go", "go"],
  ["staff", "da_dang", "go", true, "go", "go"],
];

const khoa = (vai: VaiViet, trangThai: TrangThaiBai, hanhDong: HanhDongBai, coBanSua: boolean) => `${vai}|${trangThai}|${hanhDong}|${coBanSua}`;
const BANG = new Map(DUOC_PHEP.map((d) => [khoa(d[0], d[1], d[2], d[3]), d]));

describe("chuyenTrangThai — bảng trạng thái (H7)", () => {
  it.each(DUOC_PHEP)("%s · %s · %s (bản sửa: %s) ⇒ %s bằng %s", (vai, trangThai, hanhDong, coBanSua, moi, cach) => {
    expect(chuyenTrangThai(vai, trangThai, hanhDong, coBanSua)).toEqual({ ok: true, trangThaiMoi: moi, cach });
  });

  it("mọi tổ hợp KHÔNG có trong bảng đều bị từ chối, và lỗi đúng loại (vai ⇒ VAI_KHONG_DU, còn lại ⇒ TRANG_THAI_KHONG_HOP_LE)", () => {
    let soBiTuChoi = 0;
    for (const vai of ["hoc_vien", "staff"] as const) {
      for (const trangThai of TRANG_THAI_BAI) {
        for (const hanhDong of HANH_DONG_BAI) {
          for (const coBanSua of [false, true]) {
            if (BANG.has(khoa(vai, trangThai, hanhDong, coBanSua))) continue;
            const ketQua = chuyenTrangThai(vai, trangThai, hanhDong, coBanSua);
            const chiStaff = hanhDong === "duyet" || hanhDong === "tu_choi" || hanhDong === "go";
            expect(ketQua).toEqual({ ok: false, loi: vai === "hoc_vien" && chiStaff ? "VAI_KHONG_DU" : "TRANG_THAI_KHONG_HOP_LE" });
            soBiTuChoi += 1;
          }
        }
      }
    }
    expect(soBiTuChoi).toBe(2 * 5 * 6 * 2 - DUOC_PHEP.length);
  });

  it("học viên không bao giờ đăng thẳng, duyệt, từ chối hay gỡ", () => {
    for (const trangThai of TRANG_THAI_BAI) {
      for (const coBanSua of [false, true]) {
        expect(chuyenTrangThai("hoc_vien", trangThai, "gui", coBanSua)).not.toMatchObject({ ok: true, trangThaiMoi: "da_dang" });
        for (const hanhDong of ["duyet", "tu_choi", "go"] as const) {
          expect(chuyenTrangThai("hoc_vien", trangThai, hanhDong, coBanSua)).toEqual({ ok: false, loi: "VAI_KHONG_DU" });
        }
      }
    }
  });

  it("bài đã đăng của học viên: sửa không bao giờ đổi trạng thái đang hiện", () => {
    for (const coBanSua of [false, true]) {
      const ketQua = chuyenTrangThai("hoc_vien", "da_dang", "sua", coBanSua);
      expect(ketQua).toMatchObject({ ok: true, trangThaiMoi: "da_dang", cach: "ghi_ban_sua" });
    }
  });
});
