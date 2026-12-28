import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { chuyenTrangThai, type ChuyenKetQua, type HanhDongBai, type VaiViet } from "./thu-vien-trang-thai";
import type { BaiVietRow } from "./thu-vien-viet.repository";
import { THU_VIEN_STAFF_ROLES } from "./thu-vien.types";

/** Phần luật dùng chung của các service ghi bài (`ThuVienVietService`, `ThuVienDuyetService`). */

export function vaiCua(user: ResolvedWebUser): VaiViet {
  return user.roles.some((role) => (THU_VIEN_STAFF_ROLES as readonly string[]).includes(role)) ? "staff" : "hoc_vien";
}

/** Bài không tồn tại, đã xoá mềm hoặc không thuộc người hỏi: cùng một câu trả lời, không lộ bài có tồn tại. */
export function khongThay(): HncaException {
  return new HncaException({ code: "NOT_FOUND", message: "Không tìm thấy bài viết." });
}

/** Bài đội (có `repo_path`) do kho tài liệu của đội quản: không sửa, gửi, xoá, duyệt, từ chối, gỡ hay tải ảnh ở đây. */
export function chanBaiDoi(bai: BaiVietRow): void {
  if (bai.repo_path !== null) {
    throw new HncaException({ code: "THU_VIEN_BAI_NGUON_REPO", message: "Bài này do kho tài liệu của đội quản lý, không sửa ở đây." });
  }
}

export function chuyenHoacNem(vai: VaiViet, bai: BaiVietRow, hanhDong: HanhDongBai): Extract<ChuyenKetQua, { ok: true }> {
  const ketQua = chuyenTrangThai(vai, bai.trang_thai, hanhDong, bai.ban_sua_md !== null);
  if (ketQua.ok) return ketQua;
  if (ketQua.loi === "VAI_KHONG_DU") throw new HncaException({ code: "FORBIDDEN", message: "Bạn không có quyền thực hiện thao tác này." });
  throw new HncaException({ code: "INVALID_STATE_TRANSITION", message: "Bài không ở trạng thái cho phép thao tác này." });
}

export function daDoiTrangThai(): HncaException {
  return new HncaException({ code: "INVALID_STATE_TRANSITION", message: "Bài vừa đổi trạng thái; tải lại rồi thử lại." });
}
