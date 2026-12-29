import { toFieldErrors, websiteOrderBodySchema } from "./website-order.dto";

const VALID = {
  ma_don_hang: "HD-1",
  ma_lop: "L1",
  trang_thai: "da_thanh_toan",
  gia_niem_yet: 3_500_000,
  so_tien_da_thanh_toan: 3_500_000,
  phuong_thuc_thanh_toan: "chuyen_khoan",
  thoi_diem_thanh_toan: "2026-10-02T14:30:00+07:00",
  ho_ten: "Học Viên Mẫu",
  email: "hoc.vien.mau@gmail.com",
  sdt: "0900000000",
  dong_y_xu_ly_du_lieu: true,
};

/** Mã lỗi là hợp đồng với site đối tác: đổi bản Zod không được làm đổi chuỗi trả ra. */
describe("toFieldErrors", () => {
  test("body hợp lệ được nhận", () => {
    expect(websiteOrderBodySchema.safeParse(VALID).success).toBe(true);
  });

  test.each([
    ["literal chuỗi sai", { trang_thai: "cho_thanh_toan" }, [{ field: "trang_thai", code: "invalid_literal" }]],
    ["literal boolean sai", { dong_y_xu_ly_du_lieu: false }, [{ field: "dong_y_xu_ly_du_lieu", code: "invalid_literal" }]],
    ["thiếu literal", { trang_thai: undefined }, [{ field: "trang_thai", code: "invalid_literal" }]],
    ["ngày giờ thiếu múi giờ", { thoi_diem_thanh_toan: "2026-10-02T14:30:00" }, [{ field: "thoi_diem_thanh_toan", code: "invalid_string" }]],
    ["email sai dạng", { email: "khong-phai-email" }, [{ field: "email", code: "invalid_string" }, { field: "email", code: "not_gmail" }]],
    ["email không phải Gmail", { email: "a@example.com" }, [{ field: "email", code: "not_gmail" }]],
    ["thiếu trường", { ma_lop: undefined }, [{ field: "ma_lop", code: "invalid_type" }]],
    ["chuỗi rỗng", { ma_lop: "" }, [{ field: "ma_lop", code: "too_small" }]],
    ["tiền lẻ", { gia_niem_yet: 1.5, so_tien_da_thanh_toan: 1.5 }, [{ field: "gia_niem_yet", code: "invalid_type" }, { field: "so_tien_da_thanh_toan", code: "invalid_type" }]],
    ["lệch tổng tiền", { giam_gia: 1 }, [{ field: "so_tien_da_thanh_toan", code: "amount_mismatch" }]],
  ])("%s", (_label, override, expected) => {
    const parsed = websiteOrderBodySchema.safeParse({ ...VALID, ...override });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(toFieldErrors(parsed.error)).toEqual(expected);
  });
});
