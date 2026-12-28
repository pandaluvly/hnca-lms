// `pdf-parse` không có type định nghĩa chi tiết cho tham số `pagerender` —
// khai báo tối thiểu tại đây thay vì `any` trần, đủ để narrow an toàn.
//
// ⚠️ Import từ `pdf-parse/lib/pdf-parse.js` (implementation thật), KHÔNG
// import từ package root `pdf-parse`. `index.js` ở root của gói này có 1
// debug harness top-level (`let isDebugMode = !module.parent; if
// (isDebugMode) { đọc ./test/data/05-versions-space.pdf ... }`) — vấn đề
// đã biết rộng rãi của pdf-parse@1.x: khi module được `import` qua ESM
// interop (như ở đây, `"type":"module"`), `module.parent` có thể là
// `undefined` ngay cả khi KHÔNG chạy trực tiếp, khiến debug harness tự
// chạy lúc import và crash với ENOENT (file test đó không có trong gói đã
// publish lên npm) — giết toàn bộ nhánh slide/PDF trước khi kịp gọi hàm
// nào. Import thẳng `lib/pdf-parse.js` bỏ qua hoàn toàn debug harness đó.
// (Bắt bởi `panda-review` Claude Opus qua Fleet, B18 vòng 1 — CHƯA verify
// được thật trong sandbox vì không cài `pnpm install`, Panda cần xác nhận
// lại khi dry-run thật.)
// `@ts-ignore` (KHÔNG `@ts-expect-error`) có chủ đích: nếu `@types/pdf-parse`
// Dùng `@ts-expect-error` chứ KHÔNG `@ts-ignore` (đổi 2026-09-07 khi bật lint
// cho `apps/ingestion`). Bản trước chọn `@ts-ignore` vì sợ: nếu một ngày
// `@types/pdf-parse` CÓ khai subpath này thì `@ts-expect-error` thành lỗi
// "Unused directive" và chặn build. Nỗi lo đó có thật nhưng đọc ngược dấu —
// lúc đó build đỏ chính là TÍN HIỆU ĐÚNG: dòng ignore đã thừa, việc cần làm
// là XOÁ nó, không phải giữ một `@ts-ignore` im lặng che mãi. `@ts-ignore`
// không bao giờ tự báo mình đã hết tác dụng.
// Đo 2026-09-07: `tsc --noEmit` của `apps/ingestion` sạch với directive này.
// Type thủ công bên dưới (`PdfParseFn`) bù lại phần type-safety, không dùng
// `any` trần cho phần code còn lại.
// @ts-expect-error — subpath `pdf-parse/lib/pdf-parse.js` không có type declaration riêng trong `@types/pdf-parse`.
import pdfParseImpl from "pdf-parse/lib/pdf-parse.js";
import type { PageText } from "./text-chunker.js";

type PdfParseFn = (buffer: Buffer, options?: Record<string, unknown>) => Promise<{ text: string }>;
const pdfParse = pdfParseImpl as PdfParseFn;

interface PdfTextItem {
  str?: string;
}

interface PdfTextContent {
  items: PdfTextItem[];
}

interface PdfPageProxy {
  getTextContent(): Promise<PdfTextContent>;
}

/**
 * Trích text THEO TRANG từ buffer PDF — `docs/spec/07. SPEC-rag.md` §4 mục 1: "1
 * chunk ≈ 1 trang". `pdf-parse` mặc định chỉ trả `data.text` GỘP toàn bộ
 * (không tách trang) — dùng hook `pagerender` (chạy tuần tự theo đúng thứ tự
 * trang, side-effect đẩy vào mảng closure `pages`) để giữ lại text riêng
 * từng trang trước khi `pdf-parse` nối chúng lại.
 *
 * ⚠️ Cần Panda verify thật với ít nhất 1 file PDF mẫu thật của khóa học
 * (slide có mix text + hình ảnh) trước khi tin ingest hàng loạt — text
 * extraction PDF vốn dễ lệch với slide dùng font nhúng lạ hoặc text-as-image
 * (trường hợp đó `getTextContent()` trả rỗng, cần OCR — NGOÀI PHẠM VI bản
 * này, xem README "Giới hạn đã biết").
 */
export async function extractPdfPages(buffer: Buffer): Promise<PageText[]> {
  const pages: PageText[] = [];
  let pageCounter = 0;

  async function pagerender(pageData: PdfPageProxy): Promise<string> {
    pageCounter += 1;
    const textContent = await pageData.getTextContent();
    const text = textContent.items
      .map((item) => item.str ?? "")
      .join(" ")
      .trim();
    pages.push({ pageNumber: pageCounter, text });
    return text;
  }

  // `pagerender` bên trên giữ nguyên type an toàn `PdfPageProxy` — chỉ
  // `PdfParseFn` (khai tay ở đầu file) mới thấy nó qua `Record<string,
  // unknown>`, không lan `any` ra phần code còn lại.
  await pdfParse(buffer, { pagerender });

  return pages;
}
