/** Nhãn, tab, thứ tự và dòng phụ của "Bài của tôi" (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H11–H13). */
import assert from "node:assert/strict";
import test from "node:test";
import { demTheoTab, dongPhuBai, lyDoCanSua, nhanThongBaoThuVien, nhanTrangThaiBai, sapXepBaiCuaToi, tabHopLe, thuocTab } from "./bai-cua-toi.js";
import type { BaiCuaToiItem } from "./tai-lieu-viet.js";

function bai(tuyChon: Partial<BaiCuaToiItem> = {}): BaiCuaToiItem {
  return {
    id: "1", slug: "bai-1", tieu_de: "Bài 1", phu_de: null, nhom: "chia-se", trang_thai: "nhap", co_ban_sua: false,
    ly_do_tu_choi: null, ly_do_go: null, la_bai_doi: false, dang_luc: null, sua_luc: "2026-12-09T12:42:00.000Z", ...tuyChon,
  };
}

test("nhãn: tu_choi là \"Cần sửa\" (không bao giờ \"Bị từ chối\"), đủ sáu nhãn cố định", () => {
  assert.equal(nhanTrangThaiBai({ trang_thai: "tu_choi", co_ban_sua: false }).label, "Cần sửa");
  assert.deepEqual(
    [
      nhanTrangThaiBai({ trang_thai: "nhap", co_ban_sua: false }).label,
      nhanTrangThaiBai({ trang_thai: "cho_duyet", co_ban_sua: false }).label,
      nhanTrangThaiBai({ trang_thai: "da_dang", co_ban_sua: false }).label,
      nhanTrangThaiBai({ trang_thai: "da_dang", co_ban_sua: true }).label,
      nhanTrangThaiBai({ trang_thai: "tu_choi", co_ban_sua: false }).label,
      nhanTrangThaiBai({ trang_thai: "go", co_ban_sua: false }).label,
    ],
    ["Nháp", "Chờ duyệt", "Đã đăng", "Đã đăng · bản sửa chờ duyệt", "Cần sửa", "Đã gỡ"],
  );
});

test("tab: giá trị lạ và `go` ⇒ Tất cả; bài `go` chỉ nằm ở Tất cả và không được đếm vào các tab khác", () => {
  assert.equal(tabHopLe("tu_choi"), "tu_choi");
  assert.equal(tabHopLe("go"), "tat-ca");
  assert.equal(tabHopLe("linh-tinh"), "tat-ca");
  assert.equal(tabHopLe(null), "tat-ca");
  const ds = [bai({ trang_thai: "nhap" }), bai({ trang_thai: "nhap" }), bai({ trang_thai: "tu_choi" }), bai({ trang_thai: "go" }), bai({ trang_thai: "da_dang" })];
  assert.deepEqual(demTheoTab(ds), { "tat-ca": 5, nhap: 2, cho_duyet: 0, da_dang: 1, tu_choi: 1 });
  assert.equal(ds.filter((b) => thuocTab(b, "tat-ca")).length, 5);
  assert.equal(ds.filter((b) => thuocTab(b, "tu_choi")).length, 1);
  assert.equal(thuocTab(bai({ trang_thai: "go" }), "da_dang"), false);
});

test("thứ tự: Cần sửa, Nháp, Chờ duyệt, Đã đăng có bản sửa, Đã đăng, Đã gỡ; trong nhóm mới sửa trước", () => {
  const ds = [
    bai({ id: "go", trang_thai: "go" }),
    bai({ id: "dd", trang_thai: "da_dang" }),
    bai({ id: "dd-sua", trang_thai: "da_dang", co_ban_sua: true }),
    bai({ id: "cd", trang_thai: "cho_duyet" }),
    bai({ id: "nhap-cu", trang_thai: "nhap", sua_luc: "2026-12-01T00:00:00.000Z" }),
    bai({ id: "nhap-moi", trang_thai: "nhap", sua_luc: "2026-12-08T00:00:00.000Z" }),
    bai({ id: "cs", trang_thai: "tu_choi" }),
  ];
  assert.deepEqual(sapXepBaiCuaToi(ds).map((b) => b.id), ["cs", "nhap-moi", "nhap-cu", "cd", "dd-sua", "dd", "go"]);
});

test("dòng phụ theo trạng thái, giờ ngày theo giờ Việt Nam", () => {
  const sua = "2026-12-09T12:42:00.000Z"; // 19:42 ngày 09/12 ở Việt Nam
  assert.equal(dongPhuBai(bai({ trang_thai: "tu_choi", sua_luc: sua })), "Bị từ chối lúc 19:42, 09/12/2026");
  assert.equal(dongPhuBai(bai({ trang_thai: "nhap", sua_luc: sua })), "Sửa lúc 19:42, 09/12/2026");
  assert.equal(dongPhuBai(bai({ trang_thai: "cho_duyet", sua_luc: sua })), "Gửi lúc 19:42, 09/12/2026");
  assert.equal(dongPhuBai(bai({ trang_thai: "da_dang", dang_luc: "2026-11-27T17:30:00.000Z" })), "Đăng 28/11/2026");
  assert.equal(dongPhuBai(bai({ trang_thai: "da_dang", co_ban_sua: true })), "Bản đang hiện vẫn là bản cũ tới khi được duyệt");
  assert.equal(dongPhuBai(bai({ trang_thai: "go", dang_luc: "2026-11-27T17:30:00.000Z" })), "Đăng 28/11/2026, nay không còn hiện");
});

test("lý do: bài Cần sửa hiện \"Lý do cần sửa\"; bài đã đăng bị từ chối bản sửa hiện khối riêng; trạng thái khác không có", () => {
  assert.deepEqual(lyDoCanSua(bai({ trang_thai: "tu_choi", ly_do_tu_choi: "Dòng 12 có số điện thoại." })), { tieuDe: "Lý do cần sửa", noiDung: "Dòng 12 có số điện thoại." });
  assert.equal(lyDoCanSua(bai({ trang_thai: "tu_choi", ly_do_tu_choi: null })), null);
  assert.equal(lyDoCanSua(bai({ trang_thai: "da_dang", ly_do_tu_choi: "Ảnh chưa rõ." }))?.tieuDe, "Bản sửa gần nhất chưa được duyệt");
  assert.equal(lyDoCanSua(bai({ trang_thai: "da_dang", co_ban_sua: true, ly_do_tu_choi: "Cũ." })), null);
  assert.equal(lyDoCanSua(bai({ trang_thai: "nhap", ly_do_tu_choi: "x" })), null);
});

test("chip loại thông báo Tài liệu: danh sách đóng năm nhãn + tông (DESIGN-TOKENS §3.2); loại khác không có chip", () => {
  assert.deepEqual(nhanThongBaoThuVien("thu_vien_bai_can_sua"), { label: "Cần sửa", tone: "warning" });
  assert.deepEqual(nhanThongBaoThuVien("thu_vien_binh_luan"), { label: "Bình luận", tone: "primary" });
  assert.deepEqual(nhanThongBaoThuVien("thu_vien_bai_moi"), { label: "Bài mới", tone: "primary" });
  assert.deepEqual(nhanThongBaoThuVien("thu_vien_bai_duyet"), { label: "Đã đăng", tone: "success" });
  assert.deepEqual(nhanThongBaoThuVien("thu_vien_bai_go"), { label: "Đã gỡ", tone: "neutral" });
  assert.equal(nhanThongBaoThuVien("session_rescheduled"), null);
  assert.equal(nhanThongBaoThuVien("thu_vien_la"), null);
});
