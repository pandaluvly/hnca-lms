/**
 * Thông báo "vừa gán lớp" chuyển từ màn chọn lớp về danh sách: lưu ở `sessionStorage` (một lần đọc rồi xoá), không đưa
 * chữ lên URL — URL do người khác gửi được thì banner cũng giả được.
 */

const KHOA = "hnca:gan-lop-thong-bao";

export interface GanLopThongBao {
  readonly ten: string;
  readonly maLop: string;
  /** `true` khi lệnh mở lại ghi danh cũ thay vì tạo mới. */
  readonly moLai: boolean;
}

export function datThongBaoGanLop(thongBao: GanLopThongBao): void {
  try {
    window.sessionStorage.setItem(KHOA, JSON.stringify(thongBao));
  } catch {
    // Trình duyệt chặn storage ⇒ mất banner, việc gán lớp đã thành công và danh sách vẫn đúng.
  }
}

/** Đọc và xoá; `null` khi không có hoặc dữ liệu hỏng. */
export function layThongBaoGanLop(): GanLopThongBao | null {
  try {
    const raw = window.sessionStorage.getItem(KHOA);
    if (raw === null) return null;
    window.sessionStorage.removeItem(KHOA);
    const v: unknown = JSON.parse(raw);
    if (typeof v !== "object" || v === null) return null;
    const { ten, maLop, moLai } = v as Record<string, unknown>;
    return typeof ten === "string" && typeof maLop === "string" && typeof moLai === "boolean" ? { ten, maLop, moLai } : null;
  } catch {
    return null;
  }
}

export function loiThongBaoGanLop(thongBao: GanLopThongBao): string {
  return thongBao.moLai ? `Đã mở lại ghi danh của ${thongBao.ten} ở ${thongBao.maLop}.` : `Đã gán ${thongBao.ten} vào ${thongBao.maLop}.`;
}
