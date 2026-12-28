import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildVideoCatText, cauTaiMoc, giayRaGioPhutGiay, ngayBuoi, type VideoCatTinInput } from "./video-cat-alert.js";

const EMOJI_HOAC_KY_TU_ICON = /[\p{Extended_Pictographic}←-⇿☀-➿✓✔✗▲▼•]/u;

function input(overrides: Partial<VideoCatTinInput> = {}): VideoCatTinInput {
  return {
    loai: "xin_duyet",
    soBuoi: 5,
    maLop: "NC-K01",
    // 15/12/2026 19:30 giờ VN là thứ Ba.
    sessionDate: new Date("2026-12-15T12:30:00Z"),
    cohortId: "7",
    sessionId: "28",
    webBaseUrl: "https://app.hnca.test/",
    deXuatDauGiay: 760,
    deXuatCuoiGiay: 10930,
    cauDau: "Rồi, mình bắt đầu buổi hôm nay nhé",
    cauCuoi: "Cảm ơn cả lớp, hẹn gặp buổi sau.",
    lyDo: ["che_do_luon_hoi"],
    duyetDauGiay: null,
    duyetCuoiGiay: null,
    attempts: 0,
    ...overrides,
  };
}

describe("chữ tin cắt video", () => {
  it("ngày buổi theo giờ VN, Chủ nhật là CN", () => {
    assert.equal(ngayBuoi(new Date("2026-12-15T12:30:00Z")), "T3, 15/12/2026");
    // 23:30 UTC thứ Bảy = 06:30 Chủ nhật giờ VN.
    assert.equal(ngayBuoi(new Date("2026-12-19T23:30:00Z")), "CN, 20/12/2026");
    assert.equal(giayRaGioPhutGiay(10930.9), "03:02:10");
  });

  it("xin duyệt đủ hai mốc: mời trả lời ok, có lý do, link quản trị", () => {
    const text = buildVideoCatText(input());
    assert.equal(text, [
      "Video Buổi 5 · NC-K01 (T3, 15/12/2026) đang chờ anh duyệt trước khi mở cho học viên.",
      'Cắt đầu ở 00:12:40, câu tại mốc: "Rồi, mình bắt đầu buổi hôm nay nhé"',
      'Cắt cuối ở 03:02:10, câu tại mốc: "Cảm ơn cả lớp, hẹn gặp buổi sau."',
      "Lý do cần duyệt: đang bật chế độ luôn hỏi.",
      'Trả lời "ok" để cắt đúng hai mốc này và mở cho học viên.',
      "Xem, nghe thử hoặc chỉnh mốc: https://app.hnca.test/quan-tri/7/buoi/28#video",
    ].join("\n"));
    assert.equal(EMOJI_HOAC_KY_TU_ICON.test(text), false);
  });

  it("thiếu một mốc: ghi chưa tìm thấy, không mời trả lời ok, bỏ mã lý do lạ", () => {
    const thieuDau = buildVideoCatText(input({ deXuatDauGiay: null, cauDau: null, lyDo: ["khong_thay_moc_dau", "ma_la"] }));
    assert.match(thieuDau, /^Chưa tìm thấy câu mở lớp\.$/m);
    assert.equal(thieuDau.includes('"ok"'), false);
    assert.match(thieuDau, /^Lý do cần duyệt: chưa tìm thấy câu mở lớp\.$/m);
    assert.equal(thieuDau.includes("ma_la"), false);
    const thieuCuoi = buildVideoCatText(input({ deXuatCuoiGiay: null, cauCuoi: null, lyDo: [] }));
    assert.match(thieuCuoi, /^Chưa tìm thấy câu chào cuối buổi\.$/m);
    assert.equal(thieuCuoi.includes('"ok"'), false);
    assert.equal(thieuCuoi.includes("Lý do"), false);
  });

  it("nhắc lại có tiền tố", () => {
    assert.match(buildVideoCatText(input({ loai: "nhac_lai" })), /^Nhắc lại: Video Buổi 5 · NC-K01 \(T3, 15\/12\/2026\) đang chờ/);
  });

  it("câu tại mốc bị cắt ~120 ký tự, một dòng; ngoài câu tại mốc không có lời thoại nào khác", () => {
    const dai = `${"lời thoại ".repeat(30)}\nDÒNG THỨ HAI`;
    const text = buildVideoCatText(input({ cauDau: dai, cauCuoi: null }));
    const cau = /câu tại mốc: "([^"]*)"/.exec(text)?.[1] ?? "";
    assert.ok(Array.from(cau).length <= 120, String(Array.from(cau).length));
    assert.ok(cau.endsWith("…"));
    assert.equal(text.includes("DÒNG THỨ HAI"), false);
    assert.match(text, /^Cắt cuối ở 03:02:10\.$/m);
    assert.equal(cauTaiMoc("  a\u0000b\r\nc  "), "a b c");
  });

  it("đã tự mở và cắt lỗi", () => {
    assert.equal(
      buildVideoCatText(input({ loai: "da_tu_mo", duyetDauGiay: 760, duyetCuoiGiay: null })),
      "Video Buổi 5 · NC-K01 (T3, 15/12/2026) đã tự cắt và mở cho học viên. Đầu: 00:12:40, cuối: không cắt. Sai mốc thì mở link để sửa: https://app.hnca.test/quan-tri/7/buoi/28#video",
    );
    assert.equal(
      buildVideoCatText(input({ loai: "loi_cat", attempts: 3 })),
      "Video Buổi 5 · NC-K01 (T3, 15/12/2026) cắt lỗi 3 lần nên vẫn đang giữ, học viên chưa xem được. Mở link để thử lại: https://app.hnca.test/quan-tri/7/buoi/28#video",
    );
  });
});
