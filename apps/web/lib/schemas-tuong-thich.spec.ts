import assert from "node:assert/strict";
import test from "node:test";
import { thuVienTongQuanResponseSchema } from "./schemas";

const docTongQuan = (data: unknown) => thuVienTongQuanResponseSchema.parse({ success: true, data }).data;

// Web và API deploy riêng: web phải đọc được response tổng quan chưa có các trường theo dõi.
test("tổng quan Tài liệu thiếu trường theo dõi ⇒ mặc định 0 / false, không ném lỗi", () => {
  const ra = docTongQuan({
    nhom: [{ nhom: "Chia sẻ", so_bai: 2 }],
    tac_gia_noi_bat: [{ id: "7", ho_ten: "Lê Hoàng Nam", avatar_url: null, so_bai: 3 }],
  });
  assert.equal(ra.so_dang_theo_doi, 0);
  assert.equal(ra.tac_gia_noi_bat[0]?.so_nguoi_theo_doi, 0);
  assert.equal(ra.tac_gia_noi_bat[0]?.dang_theo_doi, false);
});

test("tổng quan Tài liệu đủ trường ⇒ giữ nguyên giá trị API", () => {
  const ra = docTongQuan({
    nhom: [],
    tac_gia_noi_bat: [{ id: "7", ho_ten: "Lê Hoàng Nam", avatar_url: null, so_bai: 3, so_nguoi_theo_doi: 86, dang_theo_doi: true }],
    so_dang_theo_doi: 2,
  });
  assert.equal(ra.so_dang_theo_doi, 2);
  assert.equal(ra.tac_gia_noi_bat[0]?.so_nguoi_theo_doi, 86);
  assert.equal(ra.tac_gia_noi_bat[0]?.dang_theo_doi, true);
});
