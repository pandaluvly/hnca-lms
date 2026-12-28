import { noiDungChoKho } from "./thu-vien-kho";

describe("noiDungChoKho — văn bản bài viết đưa vào kho Bé Thông (H14)", () => {
  it("tiêu đề, phụ đề, nội dung theo đúng thứ tự", () => {
    expect(noiDungChoKho("Cách viết đề bài", "Ba bước ngắn", "Nội dung bài.")).toBe("# Cách viết đề bài\n\nBa bước ngắn\n\nNội dung bài.");
  });

  it("không có phụ đề (null hoặc rỗng) thì không có dòng trống thừa", () => {
    expect(noiDungChoKho("Cách viết đề bài", null, "Nội dung bài.")).toBe("# Cách viết đề bài\n\nNội dung bài.");
    expect(noiDungChoKho("Cách viết đề bài", "  ", "Nội dung bài.")).toBe("# Cách viết đề bài\n\nNội dung bài.");
  });

  it("ảnh anh:<id> chỉ còn chú thích chữ, không còn URL; ảnh không chú thích biến mất", () => {
    const ra = noiDungChoKho("Bài có ảnh", null, "Trước.\n\n![Sơ đồ ba bước](anh:12)\n\n![](anh:13)\n\nSau.");
    expect(ra).toBe("# Bài có ảnh\n\nTrước.\n\nSơ đồ ba bước\n\n\n\nSau.");
    expect(ra).not.toContain("anh:");
  });

  it("ảnh có tiêu đề trong ngoặc và ảnh kiểu tham chiếu cũng được bỏ URL", () => {
    const ra = noiDungChoKho("Bài có ảnh", null, '![Một](anh:1 "tiêu đề")\n\n![Hai][h]\n\n[h]: anh:2\n');
    expect(ra).not.toContain("anh:");
    expect(ra).toContain("Một");
    expect(ra).toContain("Hai");
  });

  it("ảnh kiểu tham chiếu trỏ https không bị đụng khi bài có ảnh anh: khác", () => {
    const md = "![Hai][h]\n\n![Ngoài][n]\n\n[h]: anh:2\n[n]: https://example.com/n.png\n";
    const ra = noiDungChoKho("Bài trộn ảnh", null, md);
    expect(ra).toContain("![Ngoài][n]");
    expect(ra).toContain("[n]: https://example.com/n.png");
    expect(ra).not.toContain("anh:");
    expect(ra).not.toContain("![Hai]");
  });

  describe("mọi dạng ảnh anh:<id> mà bộ kiểm H8 chấp nhận đều mất URL, còn chú thích", () => {
    const dang: Array<[string, string]> = [
      ["ngoặc nhọn", "![Một](<anh:12>)"],
      ["tiêu đề trong ngoặc tròn", "![Một](anh:12 (tiêu đề))"],
      ["tiêu đề nháy đơn", "![Một](anh:12 'tiêu đề')"],
      ["tiêu đề nháy kép", '![Một](anh:12 "tiêu đề")'],
      ["tiêu đề nháy kép chứa ngoặc tròn", '![Một](anh:12 "tiêu (đề) dài")'],
      ["khoảng trắng quanh đích và tiêu đề", '![Một](   anh:12   "tiêu đề"   )'],
      ["ngoặc nhọn kèm tiêu đề", '![Một](<anh:12> "tiêu đề")'],
      ["xuống dòng giữa đích và tiêu đề", '![Một](anh:12\n"tiêu đề")'],
      ["định nghĩa ngoặc nhọn", "![Một][h]\n\n[h]: <anh:12>"],
      ["định nghĩa tiêu đề ngoặc tròn", "![Một][h]\n\n[h]: anh:12 (tiêu đề)"],
      ["định nghĩa tiêu đề nháy đơn", "![Một][h]\n\n[h]: anh:12 'tiêu đề'"],
      ["định nghĩa tiêu đề nháy kép", '![Một][h]\n\n[h]: anh:12 "tiêu đề"'],
      ["tham chiếu rút gọn", "![Một][]\n\n[Một]: anh:12 \"tiêu đề\""],
      ["ảnh nằm trong liên kết", "[![Một](anh:12 'tiêu đề')](https://example.com/trang)"],
    ];
    it.each(dang)("%s", (_ten, md) => {
      const ra = noiDungChoKho("Bài có ảnh", null, `Trước.\n\n${md}\n\nSau.`);
      expect(ra).not.toContain("anh:");
      expect(ra).not.toContain("![");
      expect(ra).toContain("Một");
      expect(ra).toContain("Trước.");
      expect(ra).toContain("Sau.");
      expect(ra).not.toContain("tiêu đề");
    });

    it("ảnh trong liên kết giữ liên kết, bỏ ảnh", () => {
      expect(noiDungChoKho("Bài", null, "[![Một](anh:12)](https://example.com/trang)")).toBe("# Bài\n\n[Một](https://example.com/trang)");
    });

    it("chuỗi trông như ảnh nằm trong khối code là chữ, không phải ảnh ⇒ giữ nguyên", () => {
      const md = "Ví dụ: `![x](anh:1)`\n\n```\n![y](anh:2)\n```";
      expect(noiDungChoKho("Bài", null, md)).toBe(`# Bài\n\n${md}`);
    });
  });

  it("liên kết và ảnh https giữ nguyên", () => {
    const md = "Xem [tài liệu](https://example.com/a) và ![logo](https://example.com/l.png).";
    expect(noiDungChoKho("Bài có liên kết", null, md)).toBe(`# Bài có liên kết\n\n${md}`);
  });
});
