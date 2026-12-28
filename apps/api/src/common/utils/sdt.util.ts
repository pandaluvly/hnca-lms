/**
 * Đổi SĐT viết theo tiền tố quốc tế `00` (`0084` + 9 chữ số, bỏ qua ký tự không phải số) sang
 * dạng nội địa `0` + 9 chữ số. Mọi dạng khác trả nguyên văn.
 *
 * Cột sinh `nguoi_dung.sdt_chuan` (migration 020) chỉ quy đổi dạng `84…`; dạng `0084…` phải được
 * đổi ở tầng ứng dụng TRƯỚC khi ghi `sdt` hoặc so khớp, để cùng một số không thành hai giá trị
 * `sdt_chuan` khác nhau và lọt qua `uq_nguoi_dung_sdt_chuan_present`.
 */
export function doiTienTo0084(raw: string): string {
  const digits = raw.replace(/[^0-9]/g, "");
  return /^0084[0-9]{9}$/.test(digits) ? `0${digits.slice(4)}` : raw;
}
