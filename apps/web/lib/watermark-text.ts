/**
 * Chữ chìm phủ trên mọi khung video của học viên: tên + 4 số cuối SĐT. Một nơi dựng để khung bản ghi R2 và khung
 * YouTube/embed của trang buổi in cùng một chữ.
 */

export interface WatermarkIdentity {
  readonly email: string;
  readonly ho_ten: string | null;
  readonly sdt: string | null;
}

export function buildWatermarkText(me: WatermarkIdentity): string {
  const hoTen = (me.ho_ten ?? "").trim();
  const ten = hoTen === "" ? me.email : hoTen;
  const chuSo = (me.sdt ?? "").replace(/\D/g, "");
  return chuSo.length < 4 ? ten : `${ten} · ${chuSo.slice(-4)}`;
}
