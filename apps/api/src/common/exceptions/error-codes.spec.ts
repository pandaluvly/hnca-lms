import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  HNCA_ERROR_CODES,
  HTTP_STATUS_BY_ERROR_CODE,
} from "./error-codes";
import { HncaException } from "./hnca.exception";

const SPEC_WEB_PATH = resolve(__dirname, "../../../../..", "docs/spec/SPEC-web.md");

/**
 * Test CƠ CHẾ, không phải test liệt kê — 2026-09-06.
 *
 * Vì sao tồn tại: `HTTP_STATUS_BY_ERROR_CODE` khai báo là
 * `Partial<Record<HncaErrorCode, number>>`, nên một mã nằm trong
 * `HNCA_ERROR_CODES` mà THIẾU dòng trong bảng status **không hề lỗi
 * typecheck** — nó lặng lẽ rơi vào fallback `?? 500` của `HncaException`.
 * Route trả 500 cho một lỗi nghiệp vụ hợp lệ, log sạch, test cũ vẫn xanh.
 *
 * Bệnh này đã cắn BA lần trước khi có file này: `FORM_CLOSED` (B11),
 * `INVALID_DECISION_NONCE` (B12), rồi loạt 6 mã đóng ngày 2026-09-06
 * (`UNPUBLISHED_CURRICULUM` + 5 mã khác, review độc lập bắt). Cả ba lần đều
 * được vá LẺ từng mã — và vá lẻ chính là cách nó tái sinh. Đây là cái chốt.
 *
 * Test này KHÔNG liệt kê tên mã nào: thêm mã mới vào `HNCA_ERROR_CODES` mà
 * quên status thì nó đỏ ngay, không cần ai nhớ cập nhật test.
 */
describe("Error Vocabulary — cơ chế status mapping (SPEC-api §11.2)", () => {
  it("MỌI mã trong HNCA_ERROR_CODES đều có status, không mã nào rơi fallback 500", () => {
    const missing = HNCA_ERROR_CODES.filter(
      (code) => HTTP_STATUS_BY_ERROR_CODE[code] === undefined,
    );
    expect(missing).toEqual([]);
  });

  it("mọi status là mã HTTP lỗi hợp lệ (4xx/5xx)", () => {
    // Bắt lỗi gõ nhầm kiểu `40` hay `200`: một mã lỗi map sang 2xx thì client
    // đọc là thành công, còn tệ hơn 500.
    const invalid = HNCA_ERROR_CODES.map((code) => ({
      code,
      status: HTTP_STATUS_BY_ERROR_CODE[code],
    })).filter(
      ({ status }) =>
        status === undefined || status < 400 || status > 599,
    );
    expect(invalid).toEqual([]);
  });

  /**
   * Phép đo phân biệt được: `getStatus()` của exception thật phải khớp bảng,
   * chứ không phải chỉ "bảng có dòng đó". Nếu ai đó đổi fallback hoặc đổi cách
   * `HncaException` đọc bảng, test trên vẫn xanh còn test này đỏ.
   */
  it("HncaException dựng từ mỗi mã trả đúng status của bảng, không phải 500 mặc định", () => {
    const mismatched = HNCA_ERROR_CODES.map((code) => {
      const exception = new HncaException({ code, message: "probe" });
      return {
        code,
        actual: exception.getStatus(),
        expected: HTTP_STATUS_BY_ERROR_CODE[code],
      };
    }).filter(({ actual, expected }) => actual !== expected);
    expect(mismatched).toEqual([]);
  });

  it("SDT_TAKEN là 409 và được SPEC công bố ở cả hai đường ghi sdt", () => {
    expect(HTTP_STATUS_BY_ERROR_CODE.SDT_TAKEN).toBe(409);

    const spec = readFileSync(SPEC_WEB_PATH, "utf8");
    const commandMatrix = spec.slice(
      spec.indexOf("## 8. Danh Mục Hợp Đồng Lệnh API Cốt Lõi"),
      spec.indexOf("## 8a."),
    );
    const enrollmentLine = commandMatrix
      .split("\n")
      .find((line) => line.startsWith("| `POST /v1/enrollments` |"));
    const patchMeLine = commandMatrix
      .split("\n")
      .find((line) => line.startsWith("| `PATCH /v1/me` |"));
    const section8d = spec.slice(
      spec.indexOf("### 8d."),
      spec.indexOf("## 8b."),
    );

    expect(enrollmentLine).toContain("409 SDT_TAKEN");
    expect(patchMeLine).toContain("409 SDT_TAKEN");
    expect(section8d).toContain("409 SDT_TAKEN");
  });
});
