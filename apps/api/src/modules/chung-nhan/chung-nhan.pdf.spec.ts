import type PdfParse from "pdf-parse";
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import {
  chuKyFor,
  chungNhanUrl,
  renderChungNhanPdf,
  signerSlotCenters,
  type ChungNhanPdfNguoiKy,
  type ChungNhanPdfSnapshot,
  type ChungNhanTaiSan,
} from "./chung-nhan.pdf";
import { taiSanMau } from "./chung-nhan-tai-san";

const AN: ChungNhanPdfNguoiKy = { nguoi_dung_id: "1", ho_ten: "Phạm Đức An", chuc_danh: "Giảng viên" };
const BINH: ChungNhanPdfNguoiKy = { nguoi_dung_id: "3", ho_ten: "Đỗ Văn Bình", chuc_danh: "Giảng viên" };
const CHAU: ChungNhanPdfNguoiKy = { nguoi_dung_id: "4", ho_ten: "Hồ Minh Châu", chuc_danh: "Giảng viên" };
const DUONG: ChungNhanPdfNguoiKy = { nguoi_dung_id: "5", ho_ten: "Vũ Thùy Dương", chuc_danh: "Giảng viên" };

/** PNG 1 × 1 trong suốt: đủ để pdf-lib nhúng và đếm lần vẽ ảnh. */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
/** Nền mẫu của repo và chữ ký cho bốn người ký trên. */
const TAI_SAN: ChungNhanTaiSan = {
  nen: taiSanMau().nen,
  chuKy: new Map([AN, BINH, CHAU, DUONG].map((signer) => [signer.nguoi_dung_id!, { ho_ten: signer.ho_ten, png: PNG_1X1 }])),
};

const BASE: ChungNhanPdfSnapshot = {
  ho_ten: "Nguyễn Thị Hằng",
  ten_khoa: "Khoá cơ bản — Ứng dụng AI trong công việc",
  ten_lop: "CB-K02",
  so_buoi: 3,
  ngay_bat_dau: "16/10/2026",
  ngay_ket_thuc: "23/10/2026",
  ngay_cap: "24/10/2026",
  ma: "7K2M-9QXA-4TBD",
  nguoi_ky: [
    { ho_ten: "Trần Văn Minh", chuc_danh: "Giảng viên" },
    { ho_ten: "Lê Thị Ánh Tuyết", chuc_danh: "Giảng viên" },
  ],
};
/**
 * pdf.js cache font theo tên subset, nên bản parse thứ hai trong cùng module registry có thể đọc
 * nhầm bản đã cache. Mỗi lần đọc nạp `pdf-parse` mới để mỗi PDF được giải mã độc lập.
 */
function pdfParse(data: Buffer): ReturnType<typeof PdfParse> {
  let parse: typeof PdfParse | undefined;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    parse = require("pdf-parse/lib/pdf-parse.js") as typeof PdfParse;
  });
  return parse!(data);
}

/** Luồng nội dung trang đầu, đã giải nén. */
async function contentOf(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const contents = doc.getPage(0).node.lookup(PDFName.of("Contents"));
  const streams = contents instanceof PDFRawStream ? [contents] : (contents as unknown as { asArray(): unknown[] }).asArray().map((ref) => doc.context.lookup(ref as never));
  return streams.map((stream) => Buffer.from(decodePDFRawStream(stream as PDFRawStream).decode()).toString("latin1")).join("\n");
}

/** Các cỡ chữ (`Tf`) khai trong luồng nội dung. */
const fontSizes = async (bytes: Uint8Array) => [...(await contentOf(bytes)).matchAll(/\/\S+ ([0-9.]+) Tf/g)].map((match) => Number(match[1]));
/** Số lần vẽ ảnh (`Do`): nền + từng chữ ký. */
const imageDraws = async (bytes: Uint8Array) => [...(await contentOf(bytes)).matchAll(/\/\S+ Do/g)].length;

const OPTIONS = { webBaseUrl: "https://app.hungnghiepcungai.com", taiSan: TAI_SAN };

/** Mỗi lần dựng (~0,5 s: nạp đủ sáu font, nền ảnh) cộng đọc ngược bằng pdf.js; máy CI bận thì vượt 5 s mặc định. */
jest.setTimeout(30_000);

async function textOf(snapshot: ChungNhanPdfSnapshot): Promise<string> {
  const bytes = await renderChungNhanPdf(snapshot, OPTIONS);
  const parsed = await pdfParse(Buffer.from(bytes));
  return parsed.text.normalize("NFC");
}

describe("renderChungNhanPdf", () => {
  it("là PDF một trang và đọc ngược ra đủ trường đã điền, giữ dấu tiếng Việt", async () => {
    const bytes = await renderChungNhanPdf(BASE, OPTIONS);
    expect(Buffer.from(bytes.slice(0, 5)).toString("latin1")).toBe("%PDF-");
    const parsed = await pdfParse(Buffer.from(bytes));
    expect(parsed.numpages).toBe(1);
    const text = parsed.text.normalize("NFC");
    for (const expected of [
      "GIẤY CHỨNG NHẬN",
      "HOÀN THÀNH KHOÁ HỌC",
      "Hưng Nghiệp Cùng AI trân trọng xác nhận",
      "Nguyễn Thị Hằng",
      "đã tham dự đầy đủ các buổi học và hoàn thành bài tập của khoá học",
      "Khoá cơ bản — Ứng dụng AI trong công việc",
      "Lớp CB-K02 · 3 buổi · Từ 16/10/2026 đến 23/10/2026",
      "Quét mã để tra cứu",
      "app.hungnghiepcungai.com/chung-nhan/",
      "Mã 7K2M-9QXA-4TBD · Cấp ngày 24/10/2026",
      "Trần Văn Minh",
      "Lê Thị Ánh Tuyết",
    ]) {
      expect(text).toContain(expected);
    }
    expect(text.match(/Giảng viên/g)).toHaveLength(2);
  });

  it("đọc ngược được các chữ ghép dễ hỏng khi nhúng font (Đ, Ũ, Ỳ, Ặ, Ử) ở tên học viên", async () => {
    const text = await textOf({ ...BASE, ho_ten: "Đặng Vũ Quỳnh Ửng Võ" });
    expect(text).toContain("Đặng Vũ Quỳnh Ửng Võ");
  });

  it("không chứa chữ Otanic và không có chỗ trống chưa điền", async () => {
    const text = await textOf(BASE);
    expect(text.toLowerCase()).not.toContain("otanic");
    expect(text).not.toMatch(/[{}]/);
  });

  it.each([
    [1, [AN]],
    [2, [AN, BINH]],
    [3, [DUONG, AN, CHAU]],
    [4, [DUONG, AN, BINH, CHAU]],
  ])("%i người ký: đủ tên, chức danh và một ảnh chữ ký mỗi người", async (count, signers) => {
    const snapshot = { ...BASE, nguoi_ky: signers };
    const bytes = await renderChungNhanPdf(snapshot, OPTIONS);
    const text = (await pdfParse(Buffer.from(bytes))).text.normalize("NFC");
    for (const signer of signers) expect(text).toContain(signer.ho_ten);
    expect(text.match(/Giảng viên/g)).toHaveLength(count);
    expect(await imageDraws(bytes)).toBe(1 + count);
  });

  it("người ký không có ảnh (hay id/họ tên không khớp tài sản) vẫn có tên + dòng ký, chỉ vẽ nền", async () => {
    const signers = [
      { nguoi_dung_id: "99", ho_ten: "Trần Văn Minh", chuc_danh: "Giảng viên" },
      { nguoi_dung_id: "1", ho_ten: "Người Khác", chuc_danh: "Giảng viên" },
      { ho_ten: "Lê Thị Ánh Tuyết", chuc_danh: "Giảng viên" },
    ];
    const bytes = await renderChungNhanPdf({ ...BASE, nguoi_ky: signers }, OPTIONS);
    const text = (await pdfParse(Buffer.from(bytes))).text.normalize("NFC");
    for (const signer of signers) expect(text).toContain(signer.ho_ten);
    expect(await imageDraws(bytes)).toBe(1);
  });

  it("hai người ký cùng id mà khác họ tên: chỉ người khớp tài sản có ảnh", async () => {
    const bytes = await renderChungNhanPdf({ ...BASE, nguoi_ky: [AN, { ...AN, ho_ten: "Người Khác" }] }, OPTIONS);
    expect(await imageDraws(bytes)).toBe(2);
  });

  it("quá 4 người ký thì báo lỗi, không bỏ bớt người ký im lặng", async () => {
    await expect(renderChungNhanPdf({ ...BASE, nguoi_ky: [DUONG, AN, BINH, CHAU, AN] }, OPTIONS)).rejects.toThrow("1–4 người ký");
  });

  it("tên rất dài giảm cỡ chữ và vẫn nằm trên một dòng", async () => {
    const longName = "Nguyễn Thị Phương Thảo Quỳnh Như Hoàng Lê Trần Đặng Bùi Phạm Vũ Võ Ngô Dương Đinh";
    const bytes = await renderChungNhanPdf({ ...BASE, ho_ten: longName }, OPTIONS);
    const text = (await pdfParse(Buffer.from(bytes))).text.normalize("NFC");
    expect(text).toContain(longName);
    const base = new Set(await fontSizes(await renderChungNhanPdf(BASE, OPTIONS)));
    const long = new Set(await fontSizes(bytes));
    const dropped = [...base].filter((size) => !long.has(size));
    const added = [...long].filter((size) => !base.has(size));
    expect(dropped).toHaveLength(1);
    expect(added).toHaveLength(1);
    expect(added[0]).toBeLessThan(dropped[0]!);
  });

  it("dòng tra cứu lấy host + path của HNCA_WEB_BASE_URL, bỏ scheme", async () => {
    const bytes = await renderChungNhanPdf(BASE, { webBaseUrl: "https://example.test/lms/", taiSan: TAI_SAN });
    const text = (await pdfParse(Buffer.from(bytes))).text.normalize("NFC");
    expect(text).toContain("example.test/lms/chung-nhan/");
    expect(text).not.toContain("https://");
  });
});

describe("chungNhanUrl", () => {
  it("giữ scheme và path của HNCA_WEB_BASE_URL, bỏ gạch chéo cuối", () => {
    expect(chungNhanUrl("https://app.hungnghiepcungai.com", "7K2M-9QXA-4TBD")).toBe("https://app.hungnghiepcungai.com/chung-nhan/7K2M-9QXA-4TBD");
    expect(chungNhanUrl("https://example.test/lms/", "7K2M-9QXA-4TBD")).toBe("https://example.test/lms/chung-nhan/7K2M-9QXA-4TBD");
  });
});

describe("chuKyFor", () => {
  it("chỉ trả chữ ký khi cả nguoi_dung.id lẫn họ tên khớp tài sản", () => {
    expect(chuKyFor(AN, TAI_SAN.chuKy)?.ho_ten).toBe(AN.ho_ten);
    expect(chuKyFor({ ...AN, ho_ten: AN.ho_ten.normalize("NFD") }, TAI_SAN.chuKy)?.ho_ten).toBe(AN.ho_ten);
    expect(chuKyFor({ ...AN, ho_ten: "Người Khác" }, TAI_SAN.chuKy)).toBeUndefined();
    expect(chuKyFor({ ...AN, nguoi_dung_id: "3" }, TAI_SAN.chuKy)).toBeUndefined();
    expect(chuKyFor({ ho_ten: AN.ho_ten, chuc_danh: "Giảng viên" }, TAI_SAN.chuKy)).toBeUndefined();
  });

  it("tài sản mẫu không có chữ ký nào: PDF chỉ vẽ nền", async () => {
    const bytes = await renderChungNhanPdf({ ...BASE, nguoi_ky: [AN, BINH] }, { ...OPTIONS, taiSan: taiSanMau() });
    expect(await imageDraws(bytes)).toBe(1);
  });
});

describe("signerSlotCenters", () => {
  it("1–4 người ký đối xứng quanh dấu vàng ở giữa (x = 700) khi số người chẵn", () => {
    for (const count of [2, 4]) {
      const centers = signerSlotCenters(count);
      expect(centers).toHaveLength(count);
      centers.forEach((x, i) => expect(x + centers[count - 1 - i]!).toBeCloseTo(1400, 0));
    }
    expect(signerSlotCenters(1)).toHaveLength(1);
    expect(signerSlotCenters(3)).toHaveLength(3);
    for (const count of [1, 2, 3, 4]) for (const x of signerSlotCenters(count)) expect(Math.abs(x - 700)).toBeGreaterThan(150);
  });
});
