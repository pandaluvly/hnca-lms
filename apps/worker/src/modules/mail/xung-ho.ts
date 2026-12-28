export type DanhXung = "anh" | "chi" | null | undefined;

/** "anh" / "chị" theo danh xưng học viên chọn trong hồ sơ; chưa chọn ⇒ "anh/chị". */
export function xungHo(danhXung: DanhXung): string {
  return danhXung === "anh" ? "anh" : danhXung === "chi" ? "chị" : "anh/chị";
}

/** Thay mọi "anh/chị" và "Anh/chị" trong câu mẫu bằng danh xưng của người nhận, giữ chữ hoa đầu câu. */
export function apDungXungHo(text: string, danhXung: DanhXung): string {
  const xung = xungHo(danhXung);
  if (xung === "anh/chị") return text;
  const vietHoa = `${xung.charAt(0).toUpperCase()}${xung.slice(1)}`;
  return text.replaceAll("Anh/chị", vietHoa).replaceAll("anh/chị", xung);
}
