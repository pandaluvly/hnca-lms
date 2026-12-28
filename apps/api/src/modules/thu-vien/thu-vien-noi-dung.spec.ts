import { kiemTraNoiDungMd, taoSlug, TOI_DA_LOI_NOI_DUNG, type NguCanhAnh } from "./thu-vien-noi-dung";

const NGU_CANH: NguCanhAnh = { baiId: 7n, anhIds: new Set(["11", "12"]), r2PublicBaseUrl: "https://anh.example.test" };
const kiem = (md: string, ctx: NguCanhAnh = NGU_CANH) => kiemTraNoiDungMd(md, ctx);

describe("kiemTraNoiDungMd — H8", () => {
  it("văn bản bình thường, bảng, danh sách, code, ảnh của chính bài ⇒ hợp lệ", () => {
    const md = [
      "# Tiêu đề",
      "",
      "Đoạn **đậm** và [liên kết](https://example.com), [thư](mailto:a@b.co), [neo](#muc), [tương đối](/tai-lieu/x).",
      "",
      "| A | B |",
      "|---|---|",
      "| 1 | 2 |",
      "",
      "- một",
      "- hai",
      "",
      "![Sơ đồ](anh:11)",
      "",
      "![Ảnh R2](https://anh.example.test/thu-vien/anh/7/abc.png)",
    ].join("\n");
    expect(kiem(md)).toEqual([]);
  });

  it("thẻ HTML thô nguy hiểm (script, iframe, style) ⇒ html_tho đúng dòng", () => {
    expect(kiem("Dòng một\n\n<script>alert(1)</script>\n")).toEqual([{ dong: 3, loai: "html_tho" }]);
    expect(kiem("a\n\n<IFRAME src=x></IFRAME>")).toEqual([{ dong: 3, loai: "html_tho" }]);
    expect(kiem("a\n\nvăn bản <style>p{}</style> xen")).toEqual([{ dong: 3, loai: "html_tho" }]);
    expect(kiem("a\n\n< script>x</ script>")).toEqual([]);
  });

  it("trình xử lý sự kiện on*= trong HTML thô ⇒ html_tho", () => {
    expect(kiem("a\n\n<img src=x onerror=alert(1)>")).toEqual([{ dong: 3, loai: "html_tho" }]);
    expect(kiem('a\n\n<div class="x" onclick="y()">z</div>')).toEqual([{ dong: 3, loai: "html_tho" }]);
  });

  it("dòng báo lỗi là dòng của thẻ, kể cả khi thẻ nằm sâu trong khối HTML nhiều dòng", () => {
    const md = ["<div>", "  <p>ok</p>", "  <script>x</script>", "</div>"].join("\n");
    expect(kiem(md)).toEqual([{ dong: 3, loai: "html_tho" }]);
  });

  it("thẻ HTML vô hại và chữ nhắc tới <script> trong code không bị tính", () => {
    expect(kiem("a\n\n<br>\n\n<details><summary>x</summary>y</details>")).toEqual([]);
    expect(kiem("Dùng `<script>` để nhúng.\n\n```html\n<script>alert(1)</script>\n<img onerror=x>\n```\n")).toEqual([]);
    expect(kiem("Từ `online=true` không phải sự kiện; online = 1")).toEqual([]);
  });

  it("liên kết javascript:/data:/vbscript: ⇒ lien_ket_nguy_hiem, kể cả viết hoa, xen ký tự điều khiển hay thực thể", () => {
    expect(kiem("[x](javascript:alert(1))")).toEqual([{ dong: 1, loai: "lien_ket_nguy_hiem" }]);
    expect(kiem("ok\n\n[x](JaVaScRiPt:alert(1))")).toEqual([{ dong: 3, loai: "lien_ket_nguy_hiem" }]);
    expect(kiem("[x](<java\tscript:alert(1)>)")).toEqual([{ dong: 1, loai: "lien_ket_nguy_hiem" }]);
    expect(kiem("[x](&#x6A;avascript:alert(1))")).toEqual([{ dong: 1, loai: "lien_ket_nguy_hiem" }]);
    expect(kiem("[x](data:text/html;base64,AAAA)")).toEqual([{ dong: 1, loai: "lien_ket_nguy_hiem" }]);
    expect(kiem("[x](vbscript:msgbox(1))")).toEqual([{ dong: 1, loai: "lien_ket_nguy_hiem" }]);
  });

  it("liên kết kiểu tham chiếu: định nghĩa nguy hiểm bị bắt ở dòng định nghĩa", () => {
    expect(kiem("[x][a]\n\n[a]: javascript:alert(1)")).toEqual([{ dong: 3, loai: "lien_ket_nguy_hiem" }]);
  });

  it("ảnh data:/javascript: ⇒ anh_nguy_hiem; ảnh ngoài hoặc của bài khác ⇒ anh_khong_hop_le", () => {
    expect(kiem("![x](data:image/png;base64,AAAA)")).toEqual([{ dong: 1, loai: "anh_nguy_hiem" }]);
    expect(kiem("![x](javascript:alert(1))")).toEqual([{ dong: 1, loai: "anh_nguy_hiem" }]);
    expect(kiem("![x](anh:99)")).toEqual([{ dong: 1, loai: "anh_khong_hop_le" }]);
    expect(kiem("![x](anh:abc)")).toEqual([{ dong: 1, loai: "anh_khong_hop_le" }]);
    expect(kiem("![x](https://evil.test/a.png)")).toEqual([{ dong: 1, loai: "anh_khong_hop_le" }]);
    expect(kiem("![x](http://anh.example.test/thu-vien/anh/7/a.png)")).toEqual([{ dong: 1, loai: "anh_khong_hop_le" }]);
    expect(kiem("![x](https://anh.example.test/thu-vien/anh/8/a.png)")).toEqual([{ dong: 1, loai: "anh_khong_hop_le" }]);
    expect(kiem("![x](https://anh.example.test/thu-vien/anh/7/../8/a.png)")).toEqual([{ dong: 1, loai: "anh_khong_hop_le" }]);
    expect(kiem("![x](https://anh.example.test/thu-vien/anh/7/x/y.png)")).toEqual([{ dong: 1, loai: "anh_khong_hop_le" }]);
    expect(kiem("![x](https://anh.example.test.evil.test/thu-vien/anh/7/a.png)")).toEqual([{ dong: 1, loai: "anh_khong_hop_le" }]);
  });

  it("ảnh kiểu tham chiếu được kiểm theo định nghĩa", () => {
    expect(kiem("![x][a]\n\n[a]: anh:11")).toEqual([]);
    expect(kiem("![x][a]\n\n[a]: https://evil.test/a.png")).toEqual([{ dong: 1, loai: "anh_khong_hop_le" }]);
  });

  it("chưa cấu hình miền R2 công khai ⇒ chỉ nhận anh:<id> của bài", () => {
    const ctx = { ...NGU_CANH, r2PublicBaseUrl: null };
    expect(kiem("![x](https://anh.example.test/thu-vien/anh/7/a.png)", ctx)).toEqual([{ dong: 1, loai: "anh_khong_hop_le" }]);
    expect(kiem("![x](anh:12)", ctx)).toEqual([]);
  });

  it("lỗi trả theo thứ tự dòng và cắt ở trần", () => {
    const md = Array.from({ length: TOI_DA_LOI_NOI_DUNG + 20 }, () => "[x](javascript:a)").join("\n\n");
    const loi = kiem(md);
    expect(loi).toHaveLength(TOI_DA_LOI_NOI_DUNG);
    expect(loi.map((l) => l.dong)).toEqual([...loi.map((l) => l.dong)].sort((a, b) => a - b));
    const hon = kiem("![x](anh:99)\n\n<script>x</script>\n\n[y](javascript:a)");
    expect(hon.map((l) => l.dong)).toEqual([1, 3, 5]);
  });
});

describe("taoSlug", () => {
  it.each([
    ["Làm việc với AI hằng ngày", "lam-viec-voi-ai-hang-ngay"],
    ["Đặt đề bài trước khi giao AI!", "dat-de-bai-truoc-khi-giao-ai"],
    ["  A/B  test --- 2026  ", "a-b-test-2026"],
    ["Đừng ĐỂ mất dữ liệu", "dung-de-mat-du-lieu"],
    ["???", "bai-viet"],
  ])("%s ⇒ %s", (vao, ra) => {
    expect(taoSlug(vao)).toBe(ra);
  });

  it("luôn khớp CHECK slug của DB và không quá 120 ký tự", () => {
    const slug = taoSlug(`${"a".repeat(80)} ${"b".repeat(80)} đ`);
    expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(slug.length).toBeLessThanOrEqual(120);
  });
});
