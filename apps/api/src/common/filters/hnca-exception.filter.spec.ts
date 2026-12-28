import * as fs from "node:fs";
import * as path from "node:path";
import * as nest from "@nestjs/common";
import {
  HttpException,
  Logger,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { ArgumentsHost } from "@nestjs/common";
import {
  HNCA_ERROR_CODES,
  HTTP_STATUS_BY_ERROR_CODE,
} from "../exceptions/error-codes";
import type { HncaErrorCode } from "../exceptions/error-codes";
import { HncaException } from "../exceptions/hnca.exception";

/** Hình dạng body lỗi chuẩn (SPEC-api §11.1) — dùng để ép kiểu mock call. */
interface CanonicalBody {
  success: false;
  error: { code: string; message: string; details: unknown; correlation_id: string };
}
import * as sentry from "../observability/sentry";
import { HncaExceptionFilter } from "./hnca-exception.filter";

function makeHost(
  correlationId = "cid-test-1",
): { host: ArgumentsHost; json: jest.Mock; status: jest.Mock } {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const req = { correlationId };
  const res = { status };
  const host = {
    switchToHttp: () => ({
      getResponse: () => res,
      getRequest: () => req,
    }),
  } as unknown as ArgumentsHost;
  return { host, json, status };
}

/**
 * `CHAOS-R2-01` (`docs/spec/10. SPEC-testing.md §9`) — lớp UNIT gần nhất với ý đồ
 * gốc "R2 timeout khi presign/upload → lỗi user-facing rõ ràng, không leak
 * stacktrace/credential". **Đọc kỹ trước khi hiểu nhầm phạm vi**: `R2Client`
 * (`r2.client.ts`) CHỈ gọi `getSignedUrl()` (`@aws-sdk/s3-request-presigner`)
 * — đây là phép toán KÝ CỤC BỘ (HMAC), KHÔNG có bất kỳ lệnh `.send()`/
 * `HeadObjectCommand`/network call nào tới R2 thật trong toàn bộ
 * `apps/api/src` (đã grep xác nhận, xem `KNOWN_ISSUES.md`). Nghĩa là kịch
 * bản "R2 timeout" như khai báo gốc ở §9 **không thể xảy ra** trong
 * `hnca-api` — presign không bao giờ chờ mạng nên không bao giờ timeout.
 *
 * Test ở đây verify lớp bảo vệ THẬT SỰ tồn tại: nếu `R2Client` (hoặc BẤT KỲ
 * dependency nào khác) ném lỗi cục bộ bất kỳ (vd config sai khiến SDK ký
 * lỗi) không phải `HncaException`/`HttpException`, `HncaExceptionFilter`
 * (bắt TẤT CẢ exception qua `@Catch()`) PHẢI trả response generic an toàn —
 * KHÔNG BAO GIỜ echo `exception.message`/stack trace (có thể chứa chi tiết
 * cấu hình nội bộ) ra body JSON.
 *
 * **Phạm vi của khối test này: CHỈ verify RESPONSE, không verify LOG** —
 * xem khối `describe` "log redaction" bên dưới cho phần verify log.
 *
 * **Cập nhật 2026-08-25**: vi phạm §11.4 (log nguyên `exception.stack` cho
 * mọi lỗi ≥500) đã được SỬA — xem `KNOWN_ISSUES.md` mục "`HncaExceptionFilter`
 * log server-side full `exception.stack` vi phạm §11.4" cho lịch sử đầy đủ
 * (5 vòng review độc lập FAIL liên tiếp). Bản sửa CUỐI: log KHÔNG dùng bất
 * kỳ giá trị nào bắt nguồn từ request/exception mà KHÔNG qua revalidate
 * (không `message`, không `exception.name`, không `correlationId`) — chỉ
 * log `logId` do CHÍNH SERVER tự sinh (`randomUUID()`) tại thời điểm log +
 * `code`/`status` đã được khớp lại với tập đóng thật ngay trước khi log
 * (`safeCodeForLog()`/`safeStatusForLog()`, không tin `resolve()` mù
 * quáng). Test cho hành vi log mới nằm ở khối `describe` riêng bên dưới.
 */
describe("HncaExceptionFilter (CHAOS-R2-01, lớp UNIT — xem docstring cho giới hạn phạm vi thật)", () => {
  it("PayloadTooLargeException của multipart giữ 413 và trả mã attachment canonical", () => {
    const filter = new HncaExceptionFilter();
    const { host, json, status } = makeHost();

    filter.catch(new PayloadTooLargeException(), host);

    expect(status).toHaveBeenCalledWith(413);
    expect(json.mock.calls[0]?.[0]).toMatchObject({
      success: false,
      error: { code: "ASSISTANT_ATTACHMENT_TOO_LARGE" },
    });
  });

  it("lỗi cục bộ bất kỳ (giả lập R2Client/AWS SDK throw) -> response 500 generic, KHÔNG echo message/stack gốc", () => {
    const filter = new HncaExceptionFilter();
    const { host, json, status } = makeHost();

    const rawError = new Error(
      "InvalidAccessKeyId: The AWS Access Key Id you provided does not exist in our records (r2-secret-abc123)",
    );

    filter.catch(rawError, host);

    expect(status).toHaveBeenCalledWith(500);
    const body = json.mock.calls[0][0];
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("INTERNAL_SERVER_ERROR");
    // Khẳng định TRỰC TIẾP: message trả về KHÔNG chứa bất kỳ phần nào của
    // message lỗi gốc (không leak "r2-secret-abc123"/"InvalidAccessKeyId").
    expect(body.error.message).not.toContain("r2-secret-abc123");
    expect(body.error.message).not.toContain("InvalidAccessKeyId");
    expect(body.error.message).not.toBe(rawError.message);
    expect(body.error.details).toBeNull();
    // Response JSON không có field nào chứa "stack" — xác nhận stack trace
    // không lọt vào body (chỉ lọt vào log server-side, ngoài phạm vi test này).
    expect(JSON.stringify(body)).not.toContain("stack");
  });

  it("HncaException thật (vd throw từ business logic) -> vẫn dùng đúng code/message/status đã khai báo, không bị generic hoá nhầm", () => {
    const filter = new HncaExceptionFilter();
    const { host, json, status } = makeHost();

    const businessError = new HncaException({
      code: "NOT_ENROLLED",
      message: "No active enrollment found for this cohort.",
    });

    filter.catch(businessError, host);

    expect(status).toHaveBeenCalledWith(businessError.getStatus());
    const body = json.mock.calls[0][0];
    expect(body.error.code).toBe("NOT_ENROLLED");
    expect(body.error.message).toBe("No active enrollment found for this cohort.");
  });
});

/**
 * Test cho fix §11.4 CUỐI (2026-08-25, `KNOWN_ISSUES.md`), sau 5 vòng
 * review độc lập FAIL liên tiếp — mỗi vòng thu hẹp thêm 1 đường leak:
 *   1. (job `d6a7be83d69f`) cắt ngắn `exception.message` 200 ký tự — FAIL:
 *      cắt ngắn không đảm bảo secret nằm ở phần bị loại.
 *   2. (job `8b37b210e53b`) bỏ message, còn log thẳng `exception.name`
 *      (mutable) + `correlationId` (chưa validate) — FAIL: nội dung không
 *      do server kiểm soát.
 *   3. (job `1399526aad95`) thêm `sanitizeForLog()` (cắt ngắn + bỏ
 *      newline) — FAIL: cắt ngắn vẫn giữ nguyên phần còn lại, secret ngắn
 *      vẫn lọt; `correlationId` còn bị log thẳng ở nơi khác (interceptor,
 *      3 service).
 *   4. (job `f275483b3aec`/`2ff5089f0182`) validate `correlationId` tại
 *      nguồn (`correlation-id.middleware.ts`) — FAIL: MỘT chuỗi hợp lệ
 *      theo charset vẫn có thể trùng hợp giống 1 secret thật — không có
 *      validate/charset nào chứng minh được KHÔNG PHẢI secret.
 *   5. (job `e8a237e3f5d6`) bỏ `correlationId`/`exception.name`, log
 *      `code`/`status` trực tiếp — FAIL: `HncaException.code` chỉ
 *      `readonly` ở TypeScript (không phải runtime), `getStatus()` về lý
 *      thuyết có thể bị override — `resolve()` log thẳng không revalidate.
 *
 * → Bản CUỐI: log KHÔNG dùng bất kỳ giá trị nào bắt nguồn từ request/
 * exception mà KHÔNG qua revalidate — `logId` tự sinh (`randomUUID()`,
 * không liên quan gì tới input) + `code`/`status` được `safeCodeForLog()`/
 * `safeStatusForLog()` khớp lại với tập đóng THẬT (`HNCA_ERROR_CODES`,
 * range HTTP hợp lệ) ngay trước khi log, không tin `resolve()` mù quáng.
 * Test dưới đây verify TRỰC TIẾP đối số truyền vào
 * `Logger.prototype.error`/`warn` — không suy diễn từ response — và verify
 * response `correlation_id` KHÔNG đổi (chỉ đổi những gì SERVER LOG, không
 * đổi hợp đồng response §11.1).
 */
describe("HncaExceptionFilter — log redaction (§11.4 fix, 2026-08-25)", () => {
  const LOG_LINE_PATTERN =
    /^logId=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} code=\S+ status=\d+$/i;

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("lỗi ≥500 với message/name/correlationId đều giả lập chứa secret -> log CHỈ có logId tự sinh + code/status, không chứa BẤT KỲ nội dung nào từ request/exception", () => {
    const filter = new HncaExceptionFilter();
    const maliciousCorrelationId = `secret-cid-r2-999${"z".repeat(200)}`;
    const { host } = makeHost(maliciousCorrelationId);
    const errorSpy = jest
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);

    const rawError = new Error(
      "InvalidAccessKeyId: The AWS Access Key Id you provided does not exist in our records (r2-secret-abc123)",
    );
    rawError.name = "token-abc-999"; // mô phỏng đúng review lần 4: name ngắn, giống secret.

    filter.catch(rawError, host);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const loggedMessage = String(errorSpy.mock.calls[0]?.[0]);
    // Đúng format cố định: logId (UUID tự sinh) + code + status — KHÔNG
    // còn field nào khác để nội dung ngoài lọt vào.
    expect(loggedMessage).toMatch(LOG_LINE_PATTERN);
    expect(loggedMessage).not.toContain("r2-secret-abc123");
    expect(loggedMessage).not.toContain("InvalidAccessKeyId");
    expect(loggedMessage).not.toContain("token-abc-999");
    expect(loggedMessage).not.toContain(maliciousCorrelationId);
    expect(loggedMessage).not.toContain("secret-cid-r2-999");
    expect(loggedMessage).not.toContain("\n");
  });

  it("mỗi lần catch() -> logId khác nhau (tự sinh mới mỗi lần, không tái dùng correlationId cũ)", () => {
    const filter = new HncaExceptionFilter();
    const errorSpy = jest
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);

    filter.catch(new Error("first"), makeHost("same-cid").host);
    filter.catch(new Error("second"), makeHost("same-cid").host);

    const [firstLog, secondLog] = errorSpy.mock.calls.map((call) => String(call[0]));
    expect(firstLog).not.toBe(secondLog);
  });

  it("response error.correlation_id KHÔNG đổi (vẫn là correlationId của request) dù server log dùng logId khác", () => {
    const filter = new HncaExceptionFilter();
    const requestCorrelationId = "cid-unchanged-test";
    const { host, json } = makeHost(requestCorrelationId);
    jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

    filter.catch(new Error("boom"), host);

    const body = json.mock.calls[0][0];
    expect(body.error.correlation_id).toBe(requestCorrelationId);
  });

  it("lỗi không phải instance Error (vd throw string chứa secret giả) -> vẫn log đúng format cố định, không throw", () => {
    const filter = new HncaExceptionFilter();
    const { host } = makeHost();
    const errorSpy = jest
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);

    const rawThrown = "raw string thrown, có thể chứa token-abc-999, không phải Error";
    expect(() => filter.catch(rawThrown, host)).not.toThrow();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const loggedMessage = String(errorSpy.mock.calls[0]?.[0]);
    expect(loggedMessage).toMatch(LOG_LINE_PATTERN);
    expect(loggedMessage).not.toContain(rawThrown);
    expect(loggedMessage).not.toContain("token-abc-999");
  });

  it("HncaException.code bị mutate runtime (readonly chỉ ở TypeScript, không phải runtime) thành giá trị lạ -> log 'UNKNOWN_CODE', không log nguyên văn giá trị lạ", () => {
    const filter = new HncaExceptionFilter();
    const { host } = makeHost();
    const errorSpy = jest
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);

    const exc = new HncaException({ code: "NOT_ENROLLED", message: "x" });
    // Mô phỏng đúng review lần 5: `code` chỉ readonly ở TypeScript, ép kiểu
    // để mutate được ở runtime — không có gì ngăn cản thật sự.
    (exc as unknown as { code: string }).code = "secret-code-abc-999";
    jest.spyOn(exc, "getStatus").mockReturnValue(500);

    filter.catch(exc, host);

    const loggedMessage = String(errorSpy.mock.calls[0]?.[0]);
    expect(loggedMessage).toContain("code=UNKNOWN_CODE");
    expect(loggedMessage).not.toContain("secret-code-abc-999");
  });

  it("getStatus() bị override trả số ngoài range HTTP hợp lệ -> log status=0, không log nguyên văn giá trị lạ", () => {
    const filter = new HncaExceptionFilter();
    const { host } = makeHost();
    const errorSpy = jest
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);

    const exc = new HncaException({ code: "NOT_ENROLLED", message: "x" });
    // Mô phỏng đúng review lần 5: getStatus() (kế thừa từ HttpException) về
    // lý thuyết có thể bị override để trả giá trị tự do.
    jest.spyOn(exc, "getStatus").mockReturnValue(99999);

    filter.catch(exc, host);

    const loggedMessage = String(errorSpy.mock.calls[0]?.[0]);
    expect(loggedMessage).toContain("status=0");
    expect(loggedMessage).not.toContain("99999");
  });

  it("lỗi <500 (vd HncaException 4xx) -> KHÔNG gọi logger.error, chỉ logger.warn với cùng format logId/code/status", () => {
    const filter = new HncaExceptionFilter();
    const maliciousCorrelationId = `secret-cid-4xx${"w".repeat(200)}`;
    const { host } = makeHost(maliciousCorrelationId);
    const errorSpy = jest
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);
    const warnSpy = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);

    filter.catch(
      new HncaException({ code: "NOT_ENROLLED", message: "no enrollment" }),
      host,
    );

    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const loggedMessage = String(warnSpy.mock.calls[0]?.[0]);
    expect(loggedMessage).toMatch(LOG_LINE_PATTERN);
    expect(loggedMessage).not.toContain(maliciousCorrelationId);
    expect(loggedMessage).not.toContain("secret-cid-4xx");
  });
});

/**
 * GlitchTip (RULES §V9, thêm 2026-08-31). Hai điều PHẢI giữ, và bộ test này
 * canh đúng hai điều đó:
 *   1. CHỈ 5xx được bắn đi — 4xx là client gửi sai, đẩy lên error tracker chỉ
 *      tạo nhiễu tới mức người ta ngừng đọc cảnh báo thật.
 *   2. `extra` chỉ mang giá trị SERVER tự sinh / đã revalidate (`logId`,
 *      `code`, `status`) — KHÔNG mang gì bắt nguồn từ request. Đây là cùng
 *      ranh giới §11.4 mà filter đã trả giá 6 vòng review để dựng; GlitchTip
 *      là đích đến ngoài process nên chịu đúng ranh giới đó.
 */
jest.mock("../observability/sentry", () => ({
  captureException: jest.fn(),
  initSentry: jest.fn(),
}));
const sentryMock = jest.mocked(sentry);

describe("HncaExceptionFilter — GlitchTip (§V9)", () => {
  beforeEach(() => {
    sentryMock.captureException.mockClear();
    jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("lỗi 5xx -> bắn lên GlitchTip, kèm ĐÚNG exception gốc (stack trace là toàn bộ giá trị của error tracker)", () => {
    const filter = new HncaExceptionFilter();
    const { host } = makeHost();
    const boom = new Error("R2 signing failed");

    filter.catch(boom, host);

    expect(sentryMock.captureException).toHaveBeenCalledTimes(1);
    expect(sentryMock.captureException.mock.calls[0][0]).toBe(boom);
  });

  it("lỗi 4xx -> KHÔNG bắn lên GlitchTip (client gửi sai không phải sự cố server)", () => {
    const filter = new HncaExceptionFilter();
    const { host } = makeHost();

    filter.catch(new HncaException({ code: "NOT_ENROLLED", message: "chưa ghi danh" }), host);

    expect(sentryMock.captureException).not.toHaveBeenCalled();
  });

  it("context gửi kèm CHỈ gồm logId/code/status — không có gì bắt nguồn từ request (§11.4)", () => {
    const filter = new HncaExceptionFilter();
    const { host } = makeHost("cid-nhay-cam-tu-client");

    filter.catch(new Error("boom"), host);

    const context = sentryMock.captureException.mock.calls[0][1] as Record<string, string | number>;
    expect(Object.keys(context).sort()).toEqual(["code", "logId", "status"]);
    expect(context.code).toBe("INTERNAL_SERVER_ERROR");
    expect(context.status).toBe(500);
    expect(JSON.stringify(context)).not.toContain("cid-nhay-cam-tu-client");
  });
});

/**
 * Chốt cho `fallbackCodeForStatus()` — 2026-09-06.
 *
 * Vì sao tồn tại: `fallbackCodeForStatus()` là một `switch` có `default`.
 * Thiếu một nhánh KHÔNG lỗi typecheck, không đỏ test nào, và hậu quả là
 * response tự mâu thuẫn — HTTP status nói một đằng, `error.code` nói một nẻo.
 * Đo thật 2026-09-06 (diễn tập §V9 nhánh a-runtime): cắt DB lúc app đang chạy
 * thì `GET /health/ready` trả 503 kèm body `code: "INTERNAL_SERVER_ERROR"`.
 *
 * BẢN ĐẦU CỦA KHỐI NÀY SAI, ghi lại để không ai viết lại kiểu đó: nó quét
 * 400–599 rồi `.filter(code !== "INTERNAL_SERVER_ERROR")` — tức LỌC BỎ đúng
 * cái cần bắt. Một `case` bị thiếu rơi vào `default` và trả
 * `INTERNAL_SERVER_ERROR`, nên bị chính bộ lọc đó loại khỏi phép kiểm; test
 * "cơ chế" ấy mù hoàn toàn với lỗi nó tự nhận là canh. Thứ duy nhất bắt được
 * regression 503 khi đó là test liệt kê tường minh bên dưới. Review độc lập
 * (codex/sol) chỉ ra; mutation test của tôi ĐỎ nhờ test liệt kê chứ không nhờ
 * test "cơ chế", mà tôi đã đọc nhầm thành bằng chứng cho nó.
 *
 * CHỐT THẬT nằm ở test đầu tiên dưới đây: nó QUÉT SOURCE để tìm mọi
 * `new XxxException(` của `@nestjs/common` đang được ném trong `apps/api/src`,
 * suy ra status của từng loại, rồi đòi status đó phải có nhánh thật. Ai thêm
 * một `ConflictException` mới mà quên đăng ký thì nó đỏ NGAY, không cần ai
 * nhớ cập nhật danh sách.
 */
describe("HncaExceptionFilter — bất biến code↔status cho HttpException của Nest", () => {
  const SRC_ROOT = path.resolve(__dirname, "../..");

  /** Mọi file nguồn (không tính spec) dưới apps/api/src. */
  function sourceFiles(dir: string, acc: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) sourceFiles(full, acc);
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".spec.ts"))
        acc.push(full);
    }
    return acc;
  }

  /**
   * Tên các lớp exception của `@nestjs/common` thật sự được ném trong source.
   * Suy từ CODE, không phải từ danh sách chép tay — đó là điểm khác biệt giữa
   * chốt này và bản đầu.
   */
  function nestExceptionsThrownInSource(): string[] {
    const found = new Set<string>();
    for (const file of sourceFiles(SRC_ROOT)) {
      const text = fs.readFileSync(file, "utf8");
      for (const m of text.matchAll(/new\s+([A-Z][A-Za-z]*Exception)\s*\(/g)) {
        const name = m[1];
        // `HncaException` tự mang `code`, không đi qua fallback.
        // `HttpException` trần nhận status ĐỘNG nên không suy tĩnh được —
        // GIỚI HẠN đã biết của phép quét này, ghi ra thay vì giấu.
        if (name === "HncaException" || name === "HttpException") continue;
        if (typeof (nest as Record<string, unknown>)[name] === "function")
          found.add(name);
      }
    }
    return [...found];
  }

  /** Chạy filter với một exception, trả về body đã render. */
  function bodyFor(exception: unknown): CanonicalBody {
    const filter = new HncaExceptionFilter();
    const { host, json } = makeHost();
    jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    filter.catch(exception, host);
    return json.mock.calls[0][0] as CanonicalBody;
  }

  afterEach(() => jest.restoreAllMocks());

  it("MỌI HttpException của Nest đang được ném trong source đều có nhánh thật, không rơi default", () => {
    const thrown = nestExceptionsThrownInSource();
    // Tự bảo vệ: phép quét mà tìm ra 0 lớp nghĩa là regex/đường dẫn đã hỏng,
    // và khi đó test sẽ "xanh" vì không kiểm gì cả — đúng loại xanh giả.
    expect(thrown.length).toBeGreaterThan(0);

    const noiNguoc = thrown
      .map((name) => {
        const Ctor = (nest as unknown as Record<string, new () => nest.HttpException>)[name];
        const ex = new Ctor();
        return { name, status: ex.getStatus(), code: bodyFor(ex).error.code };
      })
      .filter(
        ({ status, code }) =>
          HTTP_STATUS_BY_ERROR_CODE[code as HncaErrorCode] !== status,
      );

    expect(noiNguoc).toEqual([]);
  });

  it("mã trả về LUÔN thuộc HNCA_ERROR_CODES — không bao giờ là chuỗi lạ", () => {
    const la = Array.from({ length: 200 }, (_, i) => 400 + i)
      .map((status) => ({
        status,
        code: bodyFor(new HttpException("bất kỳ", status)).error.code,
      }))
      .filter(
        ({ code }) => !(HNCA_ERROR_CODES as readonly string[]).includes(code),
      );
    expect(la).toEqual([]);
  });

  it("503 -> SERVICE_UNAVAILABLE, KHÔNG phải INTERNAL_SERVER_ERROR (ca đo thật §V9)", () => {
    const { host, json, status } = makeHost();
    jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    new HncaExceptionFilter().catch(
      new ServiceUnavailableException("db unreachable"),
      host,
    );
    expect(status).toHaveBeenCalledWith(503);
    expect((json.mock.calls[0][0] as CanonicalBody).error.code).toBe(
      "SERVICE_UNAVAILABLE",
    );
  });
});
