import assert from "node:assert/strict";
import test from "node:test";
import { thuVienBaiResponseSchema } from "./schemas.js";
import { chuCaiTen, hrefAnToan, maBiaHopLe, mauBia, mucLucTuMarkdown, ngayDang, nhomHopLe, nhomLabel, soPhutDoc, tachLoiKe, urlAnhCuaBai, NHOM_LOC } from "./tai-lieu.js";

test("nhóm: lọc chỉ nhận slug trong danh sách đóng; nhóm video có nhãn nhưng không thành chip", () => {
  assert.equal(nhomHopLe("giao-viec"), "giao-viec");
  assert.equal(nhomHopLe("khong-co"), null);
  assert.equal(nhomHopLe(undefined), null);
  assert.equal(nhomHopLe("buoi-mentor"), null);
  assert.equal(nhomLabel("buoi-mentor"), "Buổi mentor");
  assert.equal(nhomLabel(null), null);
  assert.equal(NHOM_LOC.some((n) => n.slug === "buoi-mentor"), false);
  assert.equal(NHOM_LOC.length, 10);
});

test("ngày đăng dd/MM/yyyy theo giờ Việt Nam: 17:30 UTC ngày 25 đã là 26/11 ở Việt Nam", () => {
  assert.equal(ngayDang("2026-11-25T17:30:00.000Z"), "26/11/2026");
  assert.equal(ngayDang("2026-11-26T16:59:59.000Z"), "26/11/2026");
});

test("chữ cái ảnh đại diện: từ đầu + từ cuối, hoa, giữ dấu", () => {
  assert.equal(chuCaiTen("Lê Hoàng Nam"), "LN");
  assert.equal(chuCaiTen("Hưng Nghiệp Cùng AI"), "HA");
  assert.equal(chuCaiTen("Đặng An"), "ĐA");
  assert.equal(chuCaiTen("Khoa"), "K");
  assert.equal(chuCaiTen("   "), "");
});

test("số phút đọc: tối thiểu 1, không đếm khối code", () => {
  assert.equal(soPhutDoc("ngắn"), 1);
  assert.equal(soPhutDoc(`${"từ ".repeat(1000)}`), 5);
  assert.equal(soPhutDoc(`\`\`\`\n${"code ".repeat(5000)}\n\`\`\`\nchữ`), 1);
});

test("mục lục: chỉ tiêu đề ##, bỏ dòng trong khối code, id không dấu, tiêu đề trùng chữ được hậu tố -2", () => {
  const md = ["# Tên bài", "## Chuyện gì **hay** xảy ra", "```", "## trong code", "```", "### Mục con", "## Chuyện gì hay xảy ra", "##   ", "## Đường [dẫn](http://x)"].join("\n");
  assert.deepEqual(mucLucTuMarkdown(md), [
    { id: "chuyen-gi-hay-xay-ra", tieu_de: "Chuyện gì hay xảy ra" },
    { id: "chuyen-gi-hay-xay-ra-2", tieu_de: "Chuyện gì hay xảy ra" },
    { id: "duong-dan", tieu_de: "Đường dẫn" },
  ]);
});

test("ảnh: chỉ anh:<id> có trong mảng anh của bài ra URL; id lạ, địa chỉ ngoài, giao thức lạ ⇒ null", () => {
  const anh = [{ id: "7", url: "https://r2.example/a.png" }];
  assert.equal(urlAnhCuaBai("anh:7", anh), "https://r2.example/a.png");
  assert.equal(urlAnhCuaBai("anh:8", anh), null);
  assert.equal(urlAnhCuaBai("anh:07", anh), null);
  assert.equal(urlAnhCuaBai("https://evil.example/x.png", anh), null);
  assert.equal(urlAnhCuaBai("javascript:alert(1)", anh), null);
  assert.equal(urlAnhCuaBai("anh:7 ", anh), null);
});

test("liên kết: chỉ http, https, mailto", () => {
  assert.equal(hrefAnToan("https://a.vn/x"), "https://a.vn/x");
  assert.equal(hrefAnToan("mailto:a@b.vn"), "mailto:a@b.vn");
  assert.equal(hrefAnToan("javascript:alert(1)"), "");
  assert.equal(hrefAnToan("JAVASCRIPT:alert(1)"), "");
  assert.equal(hrefAnToan("data:text/html,x"), "");
  assert.equal(hrefAnToan("/tuong-doi"), "");
});

test("lời kể: đoạn mở \"<Tên> kể:\" + đoạn đóng \"Hết phần … kể.\" thành một khối có tên người kể", () => {
  const md = ["Mở bài.", "Anh Khang kể:", "Hồi đó mình bàn giao bằng miệng.", "Sau mới viết ra file.", "Hết phần anh Khang kể.", "Kết bài."].join("\n\n");
  assert.deepEqual(tachLoiKe(md), [
    { loai: "md", md: "Mở bài." },
    { loai: "ke", nguoi: "Anh Khang", md: "Hồi đó mình bàn giao bằng miệng.\n\nSau mới viết ra file." },
    { loai: "md", md: "Kết bài." },
  ]);
});

test("lời kể: chữ kể nằm cùng dòng với nội dung, và đoạn nào trong khối cũng mở đầu bằng cùng tên thì bỏ phần lặp", () => {
  const md = ["Anh Khang kể: Đoạn một.", "Anh Khang kể: Đoạn hai.", "Hết phần anh Khang kể."].join("\n\n");
  assert.deepEqual(tachLoiKe(md), [{ loai: "ke", nguoi: "Anh Khang", md: "Đoạn một.\n\nĐoạn hai." }]);
});

test("lời kể: chỉ có đoạn mở mà không có đoạn đóng phía sau ⇒ giữ nguyên là markdown thường", () => {
  const md = "Anh Khang kể:\n\nMột đoạn.\n\nVẫn chưa hết.";
  assert.deepEqual(tachLoiKe(md), [{ loai: "md", md }]);
});

test("lời kể: đoạn đóng đứng một mình, hoặc đoạn có dấu câu trước chữ kể: (câu văn, không phải tên) ⇒ không thành khối", () => {
  const dongMot = "Hết phần anh Khang kể.\n\nKết.";
  assert.deepEqual(tachLoiKe(dongMot), [{ loai: "md", md: dongMot }]);
  const cauVan = "Hôm qua tôi nghe anh ấy, rồi anh ấy kể:\n\nX.\n\nHết phần anh Khang kể.";
  assert.deepEqual(tachLoiKe(cauVan), [{ loai: "md", md: cauVan }]);
});

test("lời kể: đoạn mở nằm trong khối code rào ``` không tính, dòng trống trong khối code không cắt khối", () => {
  const code = "```\nAnh Khang kể:\n\nHết phần anh Khang kể.\n```";
  assert.deepEqual(tachLoiKe(code), [{ loai: "md", md: code }]);
});

test("lời kể: bài không có khối nào ⇒ đúng một đoạn markdown nguyên văn (dòng trống ngăn đoạn giữ nguyên)", () => {
  assert.deepEqual(tachLoiKe("A.\n\nB."), [{ loai: "md", md: "A.\n\nB." }]);
  assert.deepEqual(tachLoiKe(""), []);
});

test("mauBia: sáu nhóm có màu riêng, nhóm còn lại, bài không nhóm và nhóm lạ dùng màu 8; không bao giờ ra màu 1", () => {
  assert.deepEqual(
    ["lam-viec-voi-ai", "noi-dung-thuong-hieu", "tai-lieu-tro-ly", "ky-thuat", "giao-viec", "van-hanh"].map((n) => mauBia(n)),
    [5, 3, 6, 7, 4, 2],
  );
  for (const nhom of ["khach-hang", "nen-tang", "tra-cuu", "chia-se", "buoi-mentor", "nhom-la", null]) assert.equal(mauBia(nhom), 8, String(nhom));
  for (const n of NHOM_LOC) assert.notEqual(mauBia(n.slug), 1);
});

test("maBiaHopLe: cắt khoảng trắng; null, undefined, rỗng ⇒ null (không tự tính mã)", () => {
  assert.equal(maBiaHopLe("A3"), "A3");
  assert.equal(maBiaHopLe("  F10 "), "F10");
  for (const v of [null, undefined, "", "   "]) assert.equal(maBiaHopLe(v), null);
});

test("trang đọc: câu gợi ý hỏi Bé Thông giữ nguyên chữ; API chưa trả trường vẫn đọc được bài", () => {
  const bai = {
    slug: "a", tieu_de: "A", phu_de: null, nhom: null, ghim: false, anh_bia_url: null,
    tac_gia: { id: "1", ho_ten: "Đội", avatar_url: null, da_theo_doi: false }, dang_luc: "2026-12-01T00:00:00.000Z", so_thich: 0, so_binh_luan: 0,
    id: "11", noi_dung_md: "x", da_thich: false, anh: [],
  };
  const doc = (them: object) => thuVienBaiResponseSchema.parse({ success: true, data: { ...bai, ...them } }).data.goi_y_hoi_be_thong;
  assert.equal(doc({ goi_y_hoi_be_thong: "Câu của bài" }), "Câu của bài");
  assert.equal(doc({ goi_y_hoi_be_thong: null }), null);
  assert.equal(doc({}), undefined);
});
