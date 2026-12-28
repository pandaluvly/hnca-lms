import { updateMeBodySchema } from "./update-me.dto";

/**
 * Body của `PATCH /v1/me` — SPEC-web §8 + §8d (v4.13).
 *
 * Điều PHẢI chứng minh được, không phải "parse chạy được":
 *  - `{}` KHÔNG đi lọt (§8d mục 3: "gửi null" và "không gửi gì" không được lẫn nhau — đó chính
 *    là ca im lặng khiến phương án (b) bị loại);
 *  - field lạ bị TỪ CHỐI, không im lặng rơi mất — nhất là `userId`/`email`/`hoTen`, những thứ
 *    mà lọt qua sẽ biến route tự-sửa-hồ-sơ thành route sửa danh tính;
 *  - cận đúng bằng cận của lệnh 7 (`1..20` sau trim), không chặt hơn, không lỏng hơn.
 */
describe("updateMeBodySchema (PATCH /v1/me, §8d)", () => {
  it("nhận chuỗi hợp lệ và TRIM trước khi lưu", () => {
    const parsed = updateMeBodySchema.parse({ sdt: "  0901234567  " });
    expect(parsed).toEqual({ sdt: "0901234567" });
  });

  it("nhận `null` — đó là XOÁ số, một thao tác hợp lệ", () => {
    expect(updateMeBodySchema.parse({ sdt: null })).toEqual({ sdt: null });
  });

  it("body rỗng `{}` bị TỪ CHỐI — không có ca 'gọi thành công mà không ghi gì'", () => {
    expect(updateMeBodySchema.safeParse({}).success).toBe(false);
  });

  it("`undefined` tường minh cũng bị từ chối, không suy biến thành no-op", () => {
    expect(updateMeBodySchema.safeParse({ sdt: undefined }).success).toBe(false);
  });

  it.each([
    ["userId", { sdt: "0901234567", userId: "1" }],
    ["email", { sdt: "0901234567", email: "khac@example.com" }],
    ["hoTen", { sdt: "0901234567", hoTen: "Tên khác" }],
    ["avatarUrl", { sdt: "0901234567", avatarUrl: "https://x/y.png" }],
    ["roles", { sdt: "0901234567", roles: ["super_admin"] }],
  ])("từ chối field lạ `%s` thay vì im lặng bỏ qua (.strict)", (_name, body) => {
    expect(updateMeBodySchema.safeParse(body).success).toBe(false);
  });

  it("chuỗi rỗng và chuỗi toàn khoảng trắng đều rớt — trim rồi mới đo min(1)", () => {
    expect(updateMeBodySchema.safeParse({ sdt: "" }).success).toBe(false);
    expect(updateMeBodySchema.safeParse({ sdt: "   " }).success).toBe(false);
  });

  it("cận trên là 20 SAU trim — 20 ký tự đi lọt, 21 thì không", () => {
    expect(updateMeBodySchema.safeParse({ sdt: "1".repeat(20) }).success).toBe(true);
    // Có khoảng trắng bọc ngoài nhưng lõi đúng 20 ⇒ vẫn hợp lệ, vì trim chạy TRƯỚC khi đo.
    expect(updateMeBodySchema.safeParse({ sdt: `  ${"1".repeat(20)}  ` }).success).toBe(true);
    expect(updateMeBodySchema.safeParse({ sdt: "1".repeat(21) }).success).toBe(false);
  });

  it.each([[123], [true], [{}], [["0901234567"]]])(
    "từ chối kiểu không phải chuỗi: %p",
    (value) => {
      expect(updateMeBodySchema.safeParse({ sdt: value }).success).toBe(false);
    },
  );

  it("`danh_xung` nhận anh | chi | null, hoặc vắng mặt", () => {
    expect(updateMeBodySchema.parse({ sdt: null, danh_xung: "anh" })).toEqual({ sdt: null, danh_xung: "anh" });
    expect(updateMeBodySchema.parse({ sdt: null, danh_xung: "chi" })).toEqual({ sdt: null, danh_xung: "chi" });
    expect(updateMeBodySchema.parse({ sdt: null, danh_xung: null })).toEqual({ sdt: null, danh_xung: null });
    expect(updateMeBodySchema.parse({ sdt: null })).toEqual({ sdt: null });
  });

  it.each(["Anh", "chị", "em", "", "male", 1])("`danh_xung` từ chối %p", (value) => {
    expect(updateMeBodySchema.safeParse({ sdt: null, danh_xung: value }).success).toBe(false);
  });

  it("`danh_xung` một mình không đủ — khoá `sdt` vẫn bắt buộc", () => {
    expect(updateMeBodySchema.safeParse({ danh_xung: "anh" }).success).toBe(false);
  });
});
