import { ANH_DUOI_MIME, ANH_ID_PATTERN, ANH_MIME_DUOI, ANH_PUT_TTL_GIAY, anhKhoa, khopChuKyAnh, laMimeAnhHopLe } from "./thu-vien-anh";

const bytes = (...b: number[]) => Uint8Array.from(b);
const text = (s: string) => new TextEncoder().encode(s);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0);
const JPG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10);
const GIF = text("GIF89a\x01\x00\x01\x00");
const WEBP = Uint8Array.from([...text("RIFF"), 1, 2, 3, 4, ...text("WEBPVP8 ")]);
const SVG = text('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>');

describe("khopChuKyAnh (H10)", () => {
  it.each([
    ["image/png", PNG],
    ["image/jpeg", JPG],
    ["image/gif", GIF],
    ["image/webp", WEBP],
    ["image/svg+xml", SVG],
  ] as const)("%s: đúng chữ ký thì qua", (mime, dau) => {
    expect(khopChuKyAnh(dau, mime)).toBe(true);
  });

  it("mỗi loại không nhận chữ ký của loại khác", () => {
    const mau = { "image/png": PNG, "image/jpeg": JPG, "image/gif": GIF, "image/webp": WEBP, "image/svg+xml": SVG } as const;
    for (const [mime, dau] of Object.entries(mau)) {
      for (const [mimeKhac] of Object.entries(mau)) {
        if (mime === mimeKhac) continue;
        expect(khopChuKyAnh(dau, mimeKhac as keyof typeof mau)).toBe(false);
      }
    }
  });

  it("tệp rỗng, quá ngắn, WEBP thiếu nhãn ở byte 8, SVG thiếu thẻ svg ⇒ sai", () => {
    for (const mime of Object.keys(ANH_MIME_DUOI) as Array<keyof typeof ANH_MIME_DUOI>) {
      expect(khopChuKyAnh(new Uint8Array(), mime)).toBe(false);
    }
    expect(khopChuKyAnh(bytes(0x89, 0x50, 0x4e, 0x47), "image/png")).toBe(false);
    expect(khopChuKyAnh(Uint8Array.from([...text("RIFF"), 1, 2, 3, 4, ...text("WAVE")]), "image/webp")).toBe(false);
    expect(khopChuKyAnh(text("<?xml version='1.0'?><html></html>"), "image/svg+xml")).toBe(false);
    expect(khopChuKyAnh(text("<html><svg></svg></html>"), "image/svg+xml")).toBe(false);
  });

  it("SVG có BOM, khoảng trắng đầu và khai báo xml vẫn nhận", () => {
    expect(khopChuKyAnh(text('﻿  \n<?xml version="1.0"?><svg></svg>'), "image/svg+xml")).toBe(true);
  });
});

describe("khoá R2 và anh_id", () => {
  it("khoá tạm và khoá cuối cùng đuôi, khác tiền tố", () => {
    expect(anhKhoa(12n, "abc.png")).toBe("thu-vien/anh/12/abc.png");
    expect(ANH_PUT_TTL_GIAY).toBe(300);
  });

  it("anh_id chỉ nhận <uuid>.<đuôi> hợp lệ; đuôi khớp loại", () => {
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    for (const duoi of Object.keys(ANH_DUOI_MIME)) expect(ANH_ID_PATTERN.test(`${uuid}.${duoi}`)).toBe(true);
    for (const xau of [uuid, `${uuid}.exe`, `../${uuid}.png`, `${uuid}.png/x`, `${uuid.toUpperCase()}.png`, ".png"]) {
      expect(ANH_ID_PATTERN.test(xau)).toBe(false);
    }
  });

  it("chỉ năm loại mime được nhận", () => {
    for (const mime of Object.keys(ANH_MIME_DUOI)) expect(laMimeAnhHopLe(mime)).toBe(true);
    for (const mime of ["image/bmp", "image/tiff", "text/html", "application/pdf", "", "toString", "__proto__"]) {
      expect(laMimeAnhHopLe(mime)).toBe(false);
    }
  });
});
