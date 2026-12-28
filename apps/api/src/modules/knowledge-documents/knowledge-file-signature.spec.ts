import {
  findZipCentralDirectory,
  formatFromFileName,
  isDocxEntryList,
  matchesKnowledgeFormat,
  zipEntryNames,
} from "./knowledge-file-signature";

const enc = (s: string) => new TextEncoder().encode(s);

describe("matchesKnowledgeFormat — kiểm nội dung thật theo định dạng khai (H6)", () => {
  test("PDF/DOCX/TXT/MD đúng chữ ký được nhận", () => {
    expect(matchesKnowledgeFormat(enc("%PDF-1.4\n"), "pdf")).toBe(true);
    expect(matchesKnowledgeFormat(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14]), "docx")).toBe(true);
    expect(matchesKnowledgeFormat(enc("Xin chào Bé Thông"), "txt")).toBe(true);
    expect(matchesKnowledgeFormat(enc("# Tiêu đề\n- ý"), "md")).toBe(true);
  });

  test("chữ bắt đầu giống chữ ký ảnh ngắn vẫn là chữ", () => {
    expect(matchesKnowledgeFormat(enc("BMW và GIF là hai từ viết tắt"), "md")).toBe(true);
  });

  test("ký tự UTF-8 bị cắt ở cuối prefix vẫn là chữ", () => {
    const bytes = enc("Học viên ơ");
    expect(matchesKnowledgeFormat(bytes.subarray(0, bytes.length - 1), "txt")).toBe(true);
  });

  test("ảnh đổi đuôi thành .txt/.md bị từ chối, kể cả ảnh có header toàn ASCII (GIF)", () => {
    expect(matchesKnowledgeFormat(enc("GIF89a....abc"), "txt")).toBe(false);
    expect(matchesKnowledgeFormat(new Uint8Array([0x42, 0x4d, 0x36, 0x00, 0x00, 0x00]), "md")).toBe(false);
    expect(matchesKnowledgeFormat(enc("RIFF1234WEBPVP8 "), "txt")).toBe(false);
    expect(matchesKnowledgeFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]), "txt")).toBe(false);
  });

  test("chữ ký không khớp định dạng khai bị từ chối", () => {
    expect(matchesKnowledgeFormat(enc("hello"), "pdf")).toBe(false);
    expect(matchesKnowledgeFormat(enc("%PDF-1.4"), "docx")).toBe(false);
    expect(matchesKnowledgeFormat(new Uint8Array([0x61, 0x00, 0x62]), "txt")).toBe(false);
    expect(matchesKnowledgeFormat(new Uint8Array([0xc3, 0x28, 0x41, 0x42, 0x43]), "txt")).toBe(false);
    expect(matchesKnowledgeFormat(new Uint8Array(), "txt")).toBe(false);
  });
});

describe("formatFromFileName", () => {
  test.each([
    ["Sổ tay.PDF", "pdf"], ["a.docx", "docx"], ["b.txt", "txt"], ["c.md", "md"], ["d.markdown", "md"],
    ["anh.png", null], ["anh.jpg", null], ["cu.doc", null], ["khong-duoi", null], ["x.pdf.exe", null],
  ])("%s ⇒ %s", (name, expected) => {
    expect(formatFromFileName(name)).toBe(expected);
  });
});

describe("TXT/MD không nhận markup", () => {
  test.each([
    ['<svg xmlns="x"></svg>'], ['\uFEFF  <?xml version="1.0"?><a/>'], ["<HTML><body/>"], ["\n<!doctype html><html>"],
  ])("%s ⇒ từ chối", (text) => {
    expect(matchesKnowledgeFormat(enc(text), "txt")).toBe(false);
    expect(matchesKnowledgeFormat(enc(text), "md")).toBe(false);
  });

  test("markdown có nhắc tới thẻ html giữa bài vẫn là chữ", () => {
    expect(matchesKnowledgeFormat(enc("# Ghi chú\nDùng thẻ <html> ở đầu trang."), "md")).toBe(true);
  });
});

describe("TXT/MD: markup sau comment/khai báo ở đầu", () => {
  test.each([
    ["<!--x--><svg>"], ["\n  <!-- a --><!-- b --><html>"], ["<?xml?><svg>"], ["<!DOCTYPE x><script>"],
    ["\uFEFF<!-- a -->\n<?pi x?>\n<div>"], ["<!-- chưa đóng"], ["<a href=x>"], ["<!-- a > b --><svg>"],
  ])("%j ⇒ từ chối", (text) => {
    expect(matchesKnowledgeFormat(enc(text), "md", { complete: true })).toBe(false);
  });

  test.each([["<!-- ghi chú -->\n# Tiêu đề"], ["< 3 là nhỏ hơn"], ["<3 cảm ơn"]])("%j ⇒ nhận", (text) => {
    expect(matchesKnowledgeFormat(enc(text), "md", { complete: true })).toBe(true);
  });
});

describe("TXT/MD: UTF-8", () => {
  const vi = enc("Học viên ơ"); // "ơ" = C6 A1

  test("đã đọc HẾT tệp: ký tự dở ở cuối ⇒ từ chối", () => {
    expect(matchesKnowledgeFormat(vi.subarray(0, vi.length - 1), "txt", { complete: true })).toBe(false);
    expect(matchesKnowledgeFormat(vi, "txt", { complete: true })).toBe(true);
  });

  test("chưa hết tệp: chỉ bỏ được tiền tố HỢP LỆ của một ký tự", () => {
    expect(matchesKnowledgeFormat(vi.subarray(0, vi.length - 1), "txt")).toBe(true);
    const a = enc("abc");
    const withTail = (...tail: number[]) => new Uint8Array([...a, ...tail]);
    expect(matchesKnowledgeFormat(withTail(0xe1, 0xba), "txt")).toBe(true); // tiền tố 3 byte hợp lệ
    expect(matchesKnowledgeFormat(withTail(0xf0, 0x9f, 0x98), "txt")).toBe(true); // tiền tố 4 byte
    expect(matchesKnowledgeFormat(withTail(0xff), "txt")).toBe(false); // lead byte rác
    expect(matchesKnowledgeFormat(withTail(0xc0), "txt")).toBe(false); // overlong
    expect(matchesKnowledgeFormat(withTail(0xe0, 0x80), "txt")).toBe(false); // byte 2 sai dải
    expect(matchesKnowledgeFormat(withTail(0xed, 0xa0), "txt")).toBe(false); // surrogate
    expect(matchesKnowledgeFormat(withTail(0xf4, 0x90), "txt")).toBe(false); // > U+10FFFF
    expect(matchesKnowledgeFormat(withTail(0xe1, 0x41), "txt")).toBe(false); // byte tiếp sai
    expect(matchesKnowledgeFormat(withTail(0x80), "txt")).toBe(false); // byte tiếp mồ côi
  });
});

describe("central directory ZIP", () => {
  const le = (n: number, b: number) => Array.from({ length: b }, (_, i) => (n >>> (8 * i)) & 0xff);
  function eocd(entries: number, size: number, offset: number): number[] {
    return [...le(0x06054b50, 4), 0, 0, 0, 0, ...le(entries, 2), ...le(entries, 2), ...le(size, 4), ...le(offset, 4), 0, 0];
  }
  function entry(name: string, extra = 0): number[] {
    const n = [...enc(name)];
    const head = new Array(46).fill(0);
    head.splice(0, 4, 0x50, 0x4b, 0x01, 0x02);
    head.splice(28, 2, ...le(n.length, 2));
    head.splice(30, 2, ...le(extra, 2));
    return [...head, ...n, ...new Array(extra).fill(0)];
  }
  /** Tệp giả: 10 byte dữ liệu + CD + EOCD; trả cả tệp và cỡ. */
  function file(cd: number[], entries: number, sizeField = cd.length, offsetField = 10) {
    const bytes = new Uint8Array([...new Array(10).fill(7), ...cd, ...eocd(entries, sizeField, offsetField)]);
    return { bytes, size: bytes.length };
  }
  const docxCd = [...entry("[Content_Types].xml"), ...entry("word/document.xml")];

  test("DOCX hợp lệ: đọc đúng CD, đủ số mục, có cả hai tên bắt buộc", () => {
    const f = file(docxCd, 2);
    const cd = findZipCentralDirectory(f.bytes, f.size)!;
    expect(cd).toEqual({ offset: 10, size: docxCd.length, entries: 2 });
    const names = zipEntryNames(f.bytes.subarray(cd.offset, cd.offset + cd.size), cd.entries)!;
    expect(isDocxEntryList(names)).toBe(true);
  });

  test("thiếu [Content_Types].xml hoặc word/document.xml ⇒ không phải DOCX", () => {
    expect(isDocxEntryList(["word/document.xml"])).toBe(false);
    expect(isDocxEntryList(["[Content_Types].xml", "xl/workbook.xml"])).toBe(false);
  });

  test("số mục sai (khai nhiều hơn, ít hơn) ⇒ null", () => {
    expect(zipEntryNames(new Uint8Array(docxCd), 3)).toBeNull();
    expect(zipEntryNames(new Uint8Array(docxCd), 1)).toBeNull();
  });

  test("CD hỏng nhưng vẫn chứa chuỗi tên ⇒ null", () => {
    const broken = [...docxCd];
    broken[0] = 0x00; // chữ ký mục đầu sai
    expect(zipEntryNames(new Uint8Array(broken), 2)).toBeNull();
    const junk = [...enc("[Content_Types].xml word/document.xml"), ...new Array(60).fill(0)];
    expect(zipEntryNames(new Uint8Array(junk), 2)).toBeNull();
  });

  test("biên vượt: extraLen vượt vùng CD ⇒ null", () => {
    const e = entry("word/document.xml");
    e.splice(30, 2, ...le(500, 2));
    expect(zipEntryNames(new Uint8Array([...entry("[Content_Types].xml"), ...e]), 2)).toBeNull();
  });

  /** Sửa `len` byte tại `at` của EOCD (tính từ đầu EOCD) trong tệp giả. */
  function patchEocd(at: number, value: number, len: 2 | 4) {
    const f = file(docxCd, 2);
    const eocdStart = f.bytes.length - 22;
    f.bytes.set(le(value, len), eocdStart + at);
    return f;
  }

  test.each([
    ["số đĩa hiện tại ≠ 0", 4],
    ["đĩa chứa CD ≠ 0", 6],
  ])("EOCD nhiều volume (%s) ⇒ null", (_label, at) => {
    const f = patchEocd(at, 1, 2);
    expect(findZipCentralDirectory(f.bytes, f.size)).toBeNull();
  });

  test("EOCD số mục trên đĩa ≠ tổng số mục ⇒ null", () => {
    const f = patchEocd(8, 1, 2);
    expect(findZipCentralDirectory(f.bytes, f.size)).toBeNull();
  });

  /** CD DOCX hợp lệ với mục thứ hai bị sửa tại `at`. */
  function cdWith(at: number, value: number, len: 2 | 4): Uint8Array {
    const second = entry("word/document.xml");
    second.splice(at, len, ...le(value, len));
    return new Uint8Array([...entry("[Content_Types].xml"), ...second]);
  }

  test.each([
    ["compressed size", 20, 4],
    ["uncompressed size", 24, 4],
    ["local header offset", 42, 4],
  ] as const)("sentinel ZIP64 ở %s = 0xffffffff ⇒ null", (_label, at, len) => {
    expect(zipEntryNames(cdWith(at, 0xffffffff, len), 2)).toBeNull();
  });

  test.each([0xffff, 1])("disk start = %s (khác 0) ⇒ null", (disk) => {
    expect(zipEntryNames(cdWith(34, disk, 2), 2)).toBeNull();
  });

  test("extra field id 0x0001 (ZIP64) ⇒ null; extra id khác hợp lệ vẫn nhận", () => {
    const withExtra = (id: number) => {
      const second = entry("word/document.xml", 8);
      const start = 46 + "word/document.xml".length;
      second.splice(start, 8, ...le(id, 2), ...le(4, 2), 0, 0, 0, 0);
      return new Uint8Array([...entry("[Content_Types].xml"), ...second]);
    };
    expect(zipEntryNames(withExtra(0x0001), 2)).toBeNull();
    expect(zipEntryNames(withExtra(0x5455), 2)).toEqual(["[Content_Types].xml", "word/document.xml"]);
  });

  test("EOCD không kết thúc đúng ở cuối tệp (có byte lạ phía sau) ⇒ null", () => {
    const f = file(docxCd, 2);
    const padded = new Uint8Array([...f.bytes, 1, 2, 3, 4, 5]);
    expect(findZipCentralDirectory(padded, padded.length)).toBeNull();
  });

  test("cdOffset+cdSize vượt tệp hoặc đè lên EOCD ⇒ null; ZIP64 ⇒ null; không EOCD ⇒ null", () => {
    const f1 = file(docxCd, 2, docxCd.length, 9999);
    expect(findZipCentralDirectory(f1.bytes, f1.size)).toBeNull();
    const f2 = file(docxCd, 2, docxCd.length + 5);
    expect(findZipCentralDirectory(f2.bytes, f2.size)).toBeNull();
    const f3 = file(docxCd, 0xffff);
    expect(findZipCentralDirectory(f3.bytes, f3.size)).toBeNull();
    const plain = enc("không phải zip, đủ dài hơn hai mươi hai byte");
    expect(findZipCentralDirectory(plain, plain.length)).toBeNull();
  });
});
