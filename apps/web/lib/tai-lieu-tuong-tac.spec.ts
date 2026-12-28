import assert from "node:assert/strict";
import test from "node:test";
import {
  goBinhLuan,
  ngayGioDay,
  soCoDauCham,
  thayBinhLuan,
  themBinhLuan,
  thoiGianTuongDoi,
  timBinhLuan,
  type BinhLuan,
  type BinhLuanGoc,
} from "./tai-lieu-tuong-tac.js";

const NOW = new Date("2026-12-14T10:00:00.000Z");
const truoc = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

test("giờ tương đối: dưới 1 phút 'Vừa xong'; phút; giờ; ngày; từ 7 ngày là ngày dd/MM/yyyy theo giờ Việt Nam", () => {
  assert.equal(thoiGianTuongDoi(truoc(30_000), NOW), "Vừa xong");
  assert.equal(thoiGianTuongDoi(truoc(25 * 60_000), NOW), "25 phút trước");
  assert.equal(thoiGianTuongDoi(truoc(2 * 3_600_000 + 5 * 60_000), NOW), "2 giờ trước");
  assert.equal(thoiGianTuongDoi(truoc(3 * 86_400_000), NOW), "3 ngày trước");
  assert.equal(thoiGianTuongDoi("2026-12-06T17:30:00.000Z", NOW), "07/12/2026", "17:30 UTC là 00:30 ngày hôm sau ở Việt Nam");
  assert.equal(thoiGianTuongDoi(new Date(NOW.getTime() + 5 * 60_000).toISOString(), NOW), "Vừa xong", "mốc ở tương lai (lệch đồng hồ) không ra số âm");
  assert.equal(thoiGianTuongDoi("không phải ngày", NOW), "Vừa xong");
});

test("ngày giờ đủ khi rê: giờ · thứ, dd/MM/yyyy theo giờ Việt Nam", () => {
  assert.equal(ngayGioDay("2026-12-14T14:40:00.000Z"), "21:40 · T2, 14/12/2026");
});

test("số có dấu chấm ngàn kiểu Việt", () => {
  assert.equal(soCoDauCham(5120), "5.120");
  assert.equal(soCoDauCham(31), "31");
});

function b(id: string, tuyChon: Partial<BinhLuan> = {}): BinhLuan {
  return {
    id, cha_id: null, nguoi_viet: { id: `u${id}`, ho_ten: `Người ${id}`, avatar_url: null, la_tac_gia_bai: false }, noi_dung: `n${id}`,
    tao_luc: "2026-12-14T09:00:00.000Z", da_sua: false, da_xoa: false, cua_toi: true, xoa_duoc: true, ...tuyChon,
  };
}
const g = (id: string, traLoi: BinhLuan[] = [], tuyChon: Partial<BinhLuan> = {}): BinhLuanGoc => ({ ...b(id, tuyChon), tra_loi: traLoi });

test("thêm: gốc mới vào cuối; trả lời vào cuối luồng của gốc (cha_id); gốc lạ ⇒ giữ nguyên", () => {
  const ds = [g("1"), g("2")];
  assert.deepEqual(themBinhLuan(ds, b("3")).map((x) => x.id), ["1", "2", "3"]);
  const sau = themBinhLuan(ds, b("4", { cha_id: "1" }));
  assert.deepEqual(sau[0]!.tra_loi.map((x) => x.id), ["4"]);
  assert.equal(sau[1]!.tra_loi.length, 0);
  assert.deepEqual(themBinhLuan(ds, b("5", { cha_id: "99" })), ds);
  assert.equal(themBinhLuan(sau, b("4", { cha_id: "1" }))[0]!.tra_loi.length, 1, "gửi trùng id không nhân đôi");
});

test("thay: sửa gốc giữ luồng trả lời; sửa trả lời chỉ đổi đúng dòng đó", () => {
  const ds = [g("1", [b("2", { cha_id: "1" })])];
  const a = thayBinhLuan(ds, b("1", { noi_dung: "mới", da_sua: true }));
  assert.equal(a[0]!.noi_dung, "mới");
  assert.equal(a[0]!.tra_loi.length, 1);
  const c = thayBinhLuan(ds, b("2", { cha_id: "1", noi_dung: "trả lời mới" }));
  assert.equal(c[0]!.tra_loi[0]!.noi_dung, "trả lời mới");
  assert.equal(c[0]!.noi_dung, "n1");
});

test("gỡ: trả lời biến mất; gốc còn trả lời thành chỗ giữ; gốc không còn trả lời biến mất; gốc-chỗ-giữ mất trả lời cuối cũng biến mất", () => {
  const coTraLoi = [g("1", [b("2", { cha_id: "1" })]), g("3")];
  assert.deepEqual(goBinhLuan(coTraLoi, "3").map((x) => x.id), ["1"]);
  const choGiu = goBinhLuan(coTraLoi, "1");
  assert.equal(choGiu[0]!.da_xoa, true);
  assert.equal(choGiu[0]!.nguoi_viet, null);
  assert.equal(choGiu[0]!.noi_dung, null);
  assert.equal(choGiu[0]!.xoa_duoc, false);
  assert.equal(choGiu[0]!.tra_loi.length, 1);
  assert.equal(goBinhLuan(choGiu, "2").length, 1, "chỉ còn gốc '3'");
  assert.equal(goBinhLuan(choGiu, "2")[0]!.id, "3");
  assert.deepEqual(goBinhLuan(coTraLoi, "2")[0]!.tra_loi, []);
});

test("tìm: trả về bình luận và có trả lời bên dưới không", () => {
  const ds = [g("1", [b("2", { cha_id: "1" })]), g("3")];
  assert.equal(timBinhLuan(ds, "1")?.coTraLoi, true);
  assert.equal(timBinhLuan(ds, "2")?.coTraLoi, false);
  assert.equal(timBinhLuan(ds, "3")?.coTraLoi, false);
  assert.equal(timBinhLuan(ds, "99"), null);
});
