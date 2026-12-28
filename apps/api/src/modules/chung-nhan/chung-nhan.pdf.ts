import { readFileSync } from "node:fs";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import {
  PDFDocument,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setCharacterSpacing,
  type Color,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import QRCode from "qrcode";

export interface ChungNhanNguoiKy {
  ho_ten: string;
  chuc_danh: string;
}

/** Người ký khi dựng PDF: thêm `nguoi_dung_id` để tra ảnh chữ ký (không lưu vào snapshot `nguoi_ky`). */
export interface ChungNhanPdfNguoiKy extends ChungNhanNguoiKy {
  nguoi_dung_id?: string;
}

export interface ChungNhanPdfSnapshot {
  ho_ten: string;
  ten_khoa: string;
  ten_lop: string;
  so_buoi: number;
  /** `dd/mm/yyyy`. */
  ngay_bat_dau: string;
  ngay_ket_thuc: string;
  ngay_cap: string;
  ma: string;
  nguoi_ky: ChungNhanPdfNguoiKy[];
}

/** Chữ ký của một người ký: chỉ dùng khi họ tên khớp người ký trong snapshot (cùng `nguoi_dung_id`). */
export interface ChungNhanChuKy {
  ho_ten: string;
  /** PNG nền trong suốt, đã thu về cỡ ô ký. */
  png: Uint8Array;
}

/** Ảnh riêng của người cấp chứng nhận: nền (JPEG) và chữ ký theo `he_thong.nguoi_dung.id`. Nguồn: `chung-nhan-tai-san.ts`. */
export interface ChungNhanTaiSan {
  nen: Uint8Array;
  chuKy: ReadonlyMap<string, ChungNhanChuKy>;
}

export interface ChungNhanPdfOptions {
  /** `HNCA_WEB_BASE_URL`; QR mã hoá URL đầy đủ, dòng tra cứu dùng host + path không có scheme. */
  webBaseUrl: string;
  taiSan: ChungNhanTaiSan;
}

const ASSET_DIR = join(__dirname, "..", "..", "..", "assets");
const FONT_DIR = join(ASSET_DIR, "fonts");

const A4_LANDSCAPE: [number, number] = [841.89, 595.28];
/** Một đơn vị thiết kế = bề ngang trang / 1400 (`.ai/QUY-CHUAN-CHUNG-NHAN.md` §4). */
const U = A4_LANDSCAPE[0] / 1400;
const PX400 = 4677 / 1400;

const NAVY = rgb(27 / 255, 38 / 255, 66 / 255);
const GOLD = rgb(168 / 255, 132 / 255, 58 / 255);
const BODY = rgb(78 / 255, 84 / 255, 98 / 255);
const MUTED = rgb(110 / 255, 114 / 255, 124 / 255);
const LOGO_DARK = rgb(122 / 255, 88 / 255, 30 / 255);
const LOGO_LIGHT = rgb(255 / 255, 236 / 255, 180 / 255);

/** Khung trên của moi-1 thấp: tiêu đề dời 34, phần dưới dời 34/3. */
const TITLE_SHIFT = 34;
const SHIFT = TITLE_SHIFT / 3;
/** Bề ngang tối đa của tên học viên, tên khoá, dòng lớp (căn giữa, nằm trong khung, né hoa văn góc). */
const MAX_LINE_WIDTH = 980;

/** Dòng ký và bốn ô ký (đơn vị thiết kế), chừa giữa cho dấu vàng. */
const SIGN_LINE_Y = (1080 * 2) / PX400;
const SLOT_WIDTH = (289 * 2) / PX400;
const SLOT_CENTERS = [342, 689, 1361, 1708].map((left) => ((left + 289 / 2) * 2) / PX400);
/** Một người ký đứng giữa nửa trái/phải của hàng ký (giữa hai ô cùng phía). */
const HALF_CENTER_LEFT = (SLOT_CENTERS[0] + SLOT_CENTERS[1]) / 2;
const HALF_CENTER_RIGHT = (SLOT_CENTERS[2] + SLOT_CENTERS[3]) / 2;

/** Dấu vàng trên nền (đo trên `moi1-lai.png` 4677 × 3307). */
const SEAL = { cx: 2340 / PX400, cy: 2552 / PX400, d: 416 / PX400 };
/** Khối tra cứu: QR 104 đơn vị gồm lề trắng 4 ô, mép phải và mép trên đo từ bản tham chiếu đã duyệt. */
const QR = { right: 1183.6, top: 699.25, size: 104 };

interface Fonts {
  playfair: PDFFont;
  pinyon: PDFFont;
  light: PDFFont;
  regular: PDFFont;
  medium: PDFFont;
  semibold: PDFFont;
}

type FontKitFont = ReturnType<typeof fontkit.create>;

let assetCache: { fonts: Record<keyof Fonts, Buffer>; pinyon: FontKitFont } | undefined;
function loadAssets() {
  if (!assetCache) {
    const font = (name: string) => readFileSync(join(FONT_DIR, name));
    const fonts = {
      playfair: font("PlayfairDisplay-SemiBold.ttf"),
      pinyon: font("PinyonScript-Regular.ttf"),
      light: font("BeVietnamPro-Light.ttf"),
      regular: font("BeVietnamPro-Regular.ttf"),
      medium: font("BeVietnamPro-Medium.ttf"),
      semibold: font("BeVietnamPro-SemiBold.ttf"),
    };
    assetCache = {
      fonts,
      pinyon: fontkit.create(fonts.pinyon),
    };
  }
  return assetCache;
}

const nfc = (text: string) => text.normalize("NFC");

/** Toạ độ y của PDF (gốc ở đáy) cho một vị trí tính từ mép trên, đơn vị thiết kế. */
const pdfY = (page: PDFPage, top: number) => page.getHeight() - top * U;

/** Đường chân chữ khi `top` là mép trên dòng chữ (đường ascender của font). */
const baselineFromTop = (font: PDFFont, top: number, size: number) => top + font.heightAtSize(size, { descender: false }) / U;

/** Giảm cỡ chữ từ `max` tới khi vừa `maxWidth` (pt); không xuống dưới `min`. */
function fitSize(font: PDFFont, text: string, max: number, min: number, maxWidth: number): number {
  let size = max;
  while (size > min && font.widthOfTextAtSize(text, size) > maxWidth) size = Math.max(min, size - 0.25);
  return size;
}

/** Chữ căn giữa tại `cx` (đơn vị thiết kế), `baseline` tính từ mép trên trang. */
function drawCenteredAt(page: PDFPage, font: PDFFont, text: string, cx: number, baseline: number, size: number, color: Color) {
  page.drawText(text, { x: cx * U - font.widthOfTextAtSize(text, size) / 2, y: pdfY(page, baseline), size, font, color });
}

/** Chữ căn giữa có giãn chữ `tracking` (tỉ lệ cỡ chữ); trả về bề ngang (pt). */
function drawTracked(page: PDFPage, font: PDFFont, text: string, baseline: number, size: number, color: Color, tracking: number): number {
  const gap = size * tracking;
  const total = font.widthOfTextAtSize(text, size) + gap * ([...text].length - 1);
  page.pushOperators(pushGraphicsState(), setCharacterSpacing(gap));
  page.drawText(text, { x: page.getWidth() / 2 - total / 2, y: pdfY(page, baseline), size, font, color });
  page.pushOperators(popGraphicsState());
  return total;
}

/** Cỡ chữ Pinyon sao cho chữ hoa "N" cao `capHeight` đơn vị. */
function scriptSize(pinyon: FontKitFont, capHeight: number): number {
  const box = pinyon.glyphForCodePoint(0x4e).bbox;
  return (capHeight * U * pinyon.unitsPerEm) / (box.maxY - box.minY);
}

/** Độ sâu thật của nét dưới đường chân chữ (đơn vị thiết kế): chân g, y, ng, dấu nặng. */
function inkDepth(fk: FontKitFont, text: string, size: number): number {
  const minY = Math.min(0, ...fk.layout(text).glyphs.map((glyph) => glyph.bbox.minY));
  return (-minY * size) / fk.unitsPerEm / U;
}

function hLine(page: PDFPage, x0: number, x1: number, y: number, thickness: number, color: Color) {
  page.drawLine({ start: { x: x0 * U, y: pdfY(page, y) }, end: { x: x1 * U, y: pdfY(page, y) }, thickness: thickness * U, color });
}

function roundedRectPath(x: number, y: number, w: number, h: number, r: number): string {
  return `M ${x + r} ${y} H ${x + w - r} A ${r} ${r} 0 0 1 ${x + w} ${y + r} V ${y + h - r} A ${r} ${r} 0 0 1 ${x + w - r} ${y + h} H ${x + r} A ${r} ${r} 0 0 1 ${x} ${y + h - r} V ${y + r} A ${r} ${r} 0 0 1 ${x + r} ${y} Z`;
}

/** Logo hnca (ba cột + hình thoi, theo `apps/web/public/brand/icon-mau.svg`) khắc chìm trên dấu vàng. */
function drawEngravedLogo(page: PDFPage) {
  const size = SEAL.d * 0.42;
  const k = size / 94;
  const ox = SEAL.cx - 47 * k;
  const oy = SEAL.cy - 45 * k + SEAL.d * 0.01;
  const shapes = [
    roundedRectPath(2, 58, 18, 30, 5),
    roundedRectPath(28, 40, 18, 48, 5),
    roundedRectPath(54, 22, 18, 66, 5),
    "M 82 2 L 92 12 L 82 22 L 72 12 Z",
  ].join(" ");
  const highlight = Math.round(2 * PX400) / PX400; // viền sáng lệch xuống-phải như bản tham chiếu
  for (const [dx, color, opacity] of [
    [highlight, LOGO_LIGHT, 150 / 255],
    [0, LOGO_DARK, 225 / 255],
  ] as const) {
    page.drawSvgPath(shapes, { x: (ox + dx) * U, y: pdfY(page, oy + dx), scale: k * U, color, opacity, borderWidth: 0 });
  }
}

function drawQr(page: PDFPage, url: string, left: number, top: number, size: number) {
  const qr = QRCode.create(url, { errorCorrectionLevel: "M" });
  const n = qr.modules.size;
  const border = 4;
  const cell = size / (n + border * 2);
  let path = "";
  for (let row = 0; row < n; row += 1) {
    let col = 0;
    while (col < n) {
      if (!qr.modules.get(row, col)) {
        col += 1;
        continue;
      }
      const start = col;
      while (col < n && qr.modules.get(row, col)) col += 1;
      path += `M ${start + border} ${row + border} H ${col + border} V ${row + border + 1} H ${start + border} Z `;
    }
  }
  page.drawSvgPath(path, { x: left * U, y: pdfY(page, top), scale: cell * U, color: NAVY, borderWidth: 0 });
}

function webParts(webBaseUrl: string): { origin: string; hostAndPath: string } {
  try {
    const url = new URL(webBaseUrl);
    const path = url.pathname.replace(/\/+$/, "");
    return { origin: `${url.origin}${path}`, hostAndPath: `${url.host}${path}` };
  } catch {
    const hostAndPath = webBaseUrl.replace(/^https?:\/\//, "").replace(/\/+$/, "");
    return { origin: `https://${hostAndPath}`, hostAndPath };
  }
}

/** Tâm ô ký (đơn vị thiết kế) cho 1–4 người: 4 ⇒ đủ bốn ô; 3 ⇒ hai ô trái + một người giữa nửa phải; 2 ⇒ giữa mỗi nửa; 1 ⇒ giữa nửa trái. */
export function signerSlotCenters(count: number): number[] {
  switch (count) {
    case 0:
      return [];
    case 1:
      return [HALF_CENTER_LEFT];
    case 2:
      return [HALF_CENTER_LEFT, HALF_CENTER_RIGHT];
    case 3:
      return [SLOT_CENTERS[0], SLOT_CENTERS[1], HALF_CENTER_RIGHT];
    case 4:
      return SLOT_CENTERS;
    default:
      throw new Error(`Chứng nhận chỉ có chỗ cho 1–4 người ký, lớp có ${count}.`);
  }
}

/**
 * Chữ ký của người ký, hoặc `undefined` khi không có ảnh hay họ tên không khớp. Phải khớp cả id lẫn họ tên: DB khác
 * prod (dev, test) có thể mang cùng id cho người khác, và chữ ký đặt nhầm người tệ hơn ô ký không có ảnh.
 */
export function chuKyFor(signer: ChungNhanPdfNguoiKy, chuKy: ChungNhanTaiSan["chuKy"]): ChungNhanChuKy | undefined {
  if (signer.nguoi_dung_id === undefined) return undefined;
  const entry = chuKy.get(signer.nguoi_dung_id);
  return entry && nfc(entry.ho_ten).trim() === nfc(signer.ho_ten).trim() ? entry : undefined;
}

function drawSigners(
  page: PDFPage,
  fonts: Fonts,
  signers: ChungNhanPdfNguoiKy[],
  chuKy: ChungNhanTaiSan["chuKy"],
  images: Map<string, PDFImage>,
) {
  const centers = signerSlotCenters(signers.length);
  signers.forEach((signer, index) => {
    const mid = centers[index];
    const image = chuKyFor(signer, chuKy) ? images.get(signer.nguoi_dung_id!) : undefined;
    if (image) {
      const scale = Math.min((SLOT_WIDTH * 0.95 * U) / image.width, (95 * U) / image.height);
      const w = image.width * scale;
      const h = image.height * scale;
      page.drawImage(image, { x: mid * U - w / 2, y: pdfY(page, SIGN_LINE_Y + 8), width: w, height: h });
    }
    hLine(page, mid - SLOT_WIDTH / 2, mid + SLOT_WIDTH / 2, SIGN_LINE_Y, 1.1, NAVY);
    const name = nfc(signer.ho_ten);
    const nameSize = fitSize(fonts.semibold, name, 15 * U, 9 * U, (SLOT_WIDTH + 30) * U);
    drawCenteredAt(page, fonts.semibold, name, mid, baselineFromTop(fonts.semibold, SIGN_LINE_Y + 10, nameSize), nameSize, NAVY);
    const role = nfc(signer.chuc_danh);
    drawCenteredAt(page, fonts.light, role, mid, baselineFromTop(fonts.light, SIGN_LINE_Y + 33, 13 * U), 13 * U, MUTED);
  });
}

/** URL tra cứu mà QR mã hoá: `HNCA_WEB_BASE_URL` (giữ scheme) + `/chung-nhan/{mã}`. */
export function chungNhanUrl(webBaseUrl: string, ma: string): string {
  return `${webParts(webBaseUrl).origin}/chung-nhan/${ma}`;
}

function drawLookup(page: PDFPage, fonts: Fonts, snapshot: ChungNhanPdfSnapshot, webBaseUrl: string) {
  const { hostAndPath } = webParts(webBaseUrl);
  const qrLeft = QR.right - QR.size;
  drawQr(page, chungNhanUrl(webBaseUrl, snapshot.ma), qrLeft, QR.top, QR.size);
  const right = (qrLeft - 2) * U;
  const lines: [string, PDFFont, number, Color][] = [
    ["Quét mã để tra cứu", fonts.semibold, 12 * U, NAVY],
    [`${hostAndPath}/chung-nhan/`, fonts.regular, 11 * U, MUTED],
    [`Mã ${snapshot.ma} · Cấp ngày ${snapshot.ngay_cap}`, fonts.regular, 11 * U, MUTED],
  ];
  let top = QR.top + QR.size / 2 - 30;
  for (const [text, font, size, color] of lines) {
    page.drawText(text, { x: right - font.widthOfTextAtSize(text, size), y: pdfY(page, baselineFromTop(font, top, size)), size, font, color });
    top += 20;
  }
}

/**
 * Dựng PDF chứng nhận A4 ngang theo mẫu moi-1 (`.ai/QUY-CHUAN-CHUNG-NHAN.md`): nền là ảnh, chữ ký là ảnh; chữ, logo,
 * QR vẽ vector. Font nhúng đầy đủ, không subset: bộ đọc PDF cũ (pdf.js 1.10, dùng làm bằng chứng trong test) không
 * giải nghĩa nổi một số glyph ghép như Đ, Ũ trong bản subset. Cùng đầu vào cho cùng nội dung; không có thời gian
 * hay số ngẫu nhiên trong trang.
 */
export async function renderChungNhanPdf(snapshot: ChungNhanPdfSnapshot, options: ChungNhanPdfOptions): Promise<Uint8Array> {
  signerSlotCenters(snapshot.nguoi_ky.length);
  const assets = loadAssets();
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const embed = (bytes: Buffer) => doc.embedFont(bytes, { subset: false });
  const fonts: Fonts = {
    playfair: await embed(assets.fonts.playfair),
    pinyon: await embed(assets.fonts.pinyon),
    light: await embed(assets.fonts.light),
    regular: await embed(assets.fonts.regular),
    medium: await embed(assets.fonts.medium),
    semibold: await embed(assets.fonts.semibold),
  };
  doc.setTitle("Chứng nhận hoàn thành khoá học");
  doc.setCreationDate(new Date(0));
  doc.setModificationDate(new Date(0));

  const page = doc.addPage(A4_LANDSCAPE);
  const { width, height } = page.getSize();
  page.drawImage(await doc.embedJpg(options.taiSan.nen), { x: 0, y: 0, width, height });
  drawEngravedLogo(page);
  const cx = 700;

  // Đầu trang.
  const titleSize = 54 * U;
  drawTracked(page, fonts.playfair, "GIẤY CHỨNG NHẬN", baselineFromTop(fonts.playfair, 118 + TITLE_SHIFT, titleSize), titleSize, NAVY, 0.06);
  const subSize = 15 * U;
  const subTop = 198 + TITLE_SHIFT;
  const subWidth = drawTracked(page, fonts.medium, "HOÀN THÀNH KHOÁ HỌC", baselineFromTop(fonts.medium, subTop, subSize), subSize, GOLD, 0.38) / U;
  const subRuleY = subTop + 15 * 0.62;
  for (const side of [-1, 1]) {
    const x0 = cx + side * (subWidth / 2 + 18);
    hLine(page, Math.min(x0, x0 + side * 70), Math.max(x0, x0 + side * 70), subRuleY, 1.2, GOLD);
  }

  // Lời xác nhận và tên học viên: Pinyon căn theo đường chân chữ.
  const intro = "Hưng Nghiệp Cùng AI trân trọng xác nhận";
  drawCenteredAt(page, fonts.pinyon, intro, cx, 282 + SHIFT, scriptSize(assets.pinyon, 16), BODY);
  const hoTen = nfc(snapshot.ho_ten).trim();
  const nameBaseline = 366 + SHIFT;
  const nameMax = scriptSize(assets.pinyon, 50);
  const nameSize = fitSize(fonts.pinyon, hoTen, nameMax, nameMax * 0.4, MAX_LINE_WIDTH * U);
  drawCenteredAt(page, fonts.pinyon, hoTen, cx, nameBaseline, nameSize, GOLD);

  // Gạch dưới tên theo đáy thật của nét + 10; phần dưới chỉ dời khi gạch xuống quá 8.
  const rule = Math.max(398 + SHIFT, nameBaseline + inkDepth(assets.pinyon, hoTen, nameSize) + 10);
  hLine(page, cx - 160, cx + 160, rule, 1.2, GOLD);
  page.drawCircle({ x: cx * U, y: pdfY(page, rule), size: 4 * U, color: GOLD });
  const below = SHIFT + Math.max(0, rule - (398 + SHIFT) - 8);

  const bodySize = 18 * U;
  const body = "đã tham dự đầy đủ các buổi học và hoàn thành bài tập của khoá học";
  drawCenteredAt(page, fonts.light, body, cx, baselineFromTop(fonts.light, 422 + below, bodySize), bodySize, BODY);
  const khoa = nfc(snapshot.ten_khoa).trim();
  const khoaSize = fitSize(fonts.playfair, khoa, 35 * U, 16 * U, MAX_LINE_WIDTH * U);
  drawCenteredAt(page, fonts.playfair, khoa, cx, baselineFromTop(fonts.playfair, 460 + below, khoaSize), khoaSize, NAVY);
  const lop = `Lớp ${nfc(snapshot.ten_lop)} · ${snapshot.so_buoi} buổi · Từ ${snapshot.ngay_bat_dau} đến ${snapshot.ngay_ket_thuc}`;
  const lopSize = fitSize(fonts.regular, lop, 16 * U, 10 * U, MAX_LINE_WIDTH * U);
  drawCenteredAt(page, fonts.regular, lop, cx, baselineFromTop(fonts.regular, 520 + below, lopSize), lopSize, MUTED);

  /** Ảnh chữ ký đã nhúng, theo `nguoi_dung_id`; chỉ có người mà id lẫn họ tên khớp tài sản. */
  const images = new Map<string, PDFImage>();
  for (const signer of snapshot.nguoi_ky) {
    const entry = chuKyFor(signer, options.taiSan.chuKy);
    if (entry && signer.nguoi_dung_id !== undefined && !images.has(signer.nguoi_dung_id)) {
      images.set(signer.nguoi_dung_id, await doc.embedPng(entry.png));
    }
  }
  drawSigners(page, fonts, snapshot.nguoi_ky, options.taiSan.chuKy, images);
  drawLookup(page, fonts, snapshot, options.webBaseUrl);

  return doc.save({ useObjectStreams: false });
}
