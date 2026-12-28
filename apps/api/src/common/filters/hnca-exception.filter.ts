import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import type { Response } from "express";
import { randomUUID } from "node:crypto";
import { HNCA_ERROR_CODES } from "../exceptions/error-codes";
import { HncaException } from "../exceptions/hnca.exception";
import { captureException } from "../observability/sentry";
import type { RequestWithCorrelationId } from "../middleware/correlation-id.middleware";

interface CanonicalErrorBody {
  success: false;
  error: {
    code: string;
    message: string;
    details: unknown;
    correlation_id: string;
  };
}

/**
 * Canonical error format — SPEC-api §11.1, nguyên văn:
 * { success: false, error: { code, message, details, correlation_id } }
 *
 * Bắt TẤT CẢ exception (kể cả không phải HttpException) để không bao giờ
 * để lộ NestJS default error shape hoặc stack trace ra response.
 */
@Catch()
export class HncaExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HncaExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<RequestWithCorrelationId>();
    const correlationId = req?.correlationId ?? randomUUID();

    const { status, code, message, details } = this.resolve(exception);

    // Zero-Sensitive Logging (§11.4): "Correlation logs chỉ dùng opaque
    // IDs". `code`/`status` CHỈ an toàn để log SAU KHI đã revalidate lại
    // ngay dưới đây (`safeCodeForLog()`/`safeStatusForLog()`) — KHÔNG tin
    // mù quáng giá trị `resolve()` trả về (xem mục 5 lịch sử bên dưới).
    //
    // Lịch sử đầy đủ (KNOWN_ISSUES.md — "HncaExceptionFilter log server-side
    // full exception.stack") — 5 vòng review độc lập FAIL liên tiếp trước
    // khi tới bản CUỐI này, mỗi vòng thu hẹp thêm 1 đường leak:
    //   1. (job d6a7be83d69f) log `exception.message` cắt ngắn 200 ký tự
    //      — FAIL: cắt ngắn không đảm bảo secret nằm ở phần bị loại.
    //   2. (job 8b37b210e53b) bỏ message, còn log thẳng `exception.name`
    //      (mutable) + `correlationId` (từ header client, chưa validate)
    //      — FAIL: cả hai là nội dung không do server kiểm soát.
    //   3. (job 1399526aad95) thêm `sanitizeForLog()` (cắt ngắn + bỏ
    //      newline) cho cả hai — FAIL: cắt ngắn vẫn giữ NGUYÊN VẸN phần
    //      còn lại, secret ngắn (vừa trong giới hạn ký tự) vẫn lọt log;
    //      đồng thời lộ ra `correlationId` còn bị log thẳng (chưa validate)
    //      ở `correlation-id.interceptor.ts` + 3 service khác.
    //   4. (job f275483b3aec/2ff5089f0182) validate `correlationId` tại
    //      NGUỒN (`correlation-id.middleware.ts`, charset+độ dài cố định)
    //      — FAIL: dù đã validate, MỘT chuỗi hợp lệ theo charset (vd
    //      "token-abc-999") vẫn có thể TRÙNG HỢP giống 1 secret thật —
    //      không có charset/độ dài nào chứng minh được KHÔNG PHẢI secret.
    //   5. (job e8a237e3f5d6) log `code`/`status` trực tiếp — FAIL: dù cả
    //      hai đến từ tập giá trị lẽ ra đóng, `HncaException.code` chỉ
    //      `readonly` ở TypeScript (không phải runtime-immutable) và
    //      `getStatus()` (kế thừa từ `HttpException`) về lý thuyết có thể
    //      bị override để trả giá trị tự do — `resolve()` log thẳng không
    //      revalidate. → Validate CẢ HAI ngay trước khi log: `code` phải
    //      khớp 1 trong `HNCA_ERROR_CODES` (đóng, `error-codes.ts` §11.2),
    //      không khớp thì log `"UNKNOWN_CODE"`; `status` phải là số
    //      nguyên HTTP hợp lệ (100-599), không hợp lệ thì log `0`.
    //   → Kết luận: MỌI nội dung có nguồn gốc bên ngoài server (dù đã
    //     validate/sanitize) đều mang rủi ro dư không thể chứng minh bằng
    //     0. Bản CUỐI: log KHÔNG dùng bất kỳ giá trị nào bắt nguồn từ
    //     request/exception nữa — thay `correlationId`/`exception.name`
    //     bằng `logId` do CHÍNH SERVER tự sinh tại thời điểm log (không
    //     liên quan gì tới bất kỳ input nào), và `code`/`status` được
    //     REVALIDATE lại tại đây (không tin `resolve()` trả đúng tập đóng
    //     — kiểm tra lại ngay trước khi log, không phụ thuộc `readonly`
    //     TypeScript hay hành vi `getStatus()`). Đánh đổi CHẤP NHẬN: mất
    //     khả năng đối chiếu trực tiếp dòng log này với `correlation_id`
    //     client nhận được (response `correlation_id` GIỮ NGUYÊN — không
    //     đổi hành vi trả về, chỉ đổi những gì SERVER LOG) — cần cơ chế
    //     map riêng nếu sau này muốn truy vết, chưa xây (ngoài scope).
    const logId = randomUUID();
    const safeCode = this.safeCodeForLog(code);
    const safeStatus = this.safeStatusForLog(status);
    if (status >= 500) {
      this.logger.error(`logId=${logId} code=${safeCode} status=${safeStatus}`);
      // GlitchTip (RULES §V9) — CHỈ 5xx, tức lỗi của server, thứ duy nhất
      // đáng đánh thức người. 4xx là client gửi sai; đẩy chúng lên error
      // tracker chỉ tạo nhiễu và làm người ta ngừng đọc cảnh báo thật.
      //
      // Vì sao GỬI CẢ `exception` (message + stack) lên GlitchTip trong khi
      // dòng log ngay trên KHÔNG được phép chứa gì bắt nguồn từ request:
      // stack trace CHÍNH LÀ toàn bộ giá trị của một error tracker — bỏ nó
      // đi thì còn lại đúng thứ log đã có. Hai đích đến khác nhau nên chịu
      // đánh giá khác nhau: GlitchTip là dịch vụ tự host riêng của Panda,
      // truy cập sau Cloudflare Access, không phải log stream dùng chung.
      // `sendDefaultPii: false` chặn SDK tự đính kèm header/body/IP, và
      // `beforeSend` (sentry.ts) scrub thêm message/stack/breadcrumb.
      //
      // ⚠️ ĐÂY LÀ NỚI §11.4 — quyết định 🔴, KHÔNG tự duyệt bằng comment.
      // Bản ghi duyệt nằm NGOÀI code: `.ai/KNOWN_ISSUES.md`, mục
      // "🔓 MỞ LẠI CÓ KIỂM SOÁT 2026-08-31 — nới §11.4 cho GlitchTip".
      // Panda chốt 2026-08-31. Đọc mục đó trước khi đổi bất cứ gì ở đây —
      // nó ghi cả phạm vi nới (chỉ đích đến GlitchTip; dòng `logger.error`
      // ngay trên KHÔNG đổi) lẫn rủi ro dư CHƯA bằng 0 (pattern redact là
      // best-effort; secret hình dạng lạ trong `Error.message` vẫn lọt).
      // Chỉ có hiệu lực khi `SENTRY_DSN` được dựng thật.
      // `extra` bên dưới chỉ mang giá trị SERVER tự sinh / đã revalidate,
      // giữ nguyên ranh giới §11.4 cho phần metadata.
      captureException(exception, { logId, code: safeCode, status: safeStatus });
    } else {
      this.logger.warn(`logId=${logId} code=${safeCode} status=${safeStatus}`);
    }

    const body: CanonicalErrorBody = {
      success: false,
      error: {
        code,
        message,
        details: details ?? null,
        correlation_id: correlationId,
      },
    };

    res.status(status).json(body);
  }

  private resolve(exception: unknown): {
    status: number;
    code: string;
    message: string;
    details: unknown;
  } {
    if (exception instanceof HncaException) {
      return {
        status: exception.getStatus(),
        code: exception.code,
        message: exception.message,
        details: exception.details,
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      return {
        status,
        code: this.fallbackCodeForStatus(status),
        // Không echo response body thô của HttpException mặc định (có thể
        // chứa cấu trúc validation nội bộ của Nest) — chỉ lấy message.
        message: exception.message,
        details: null,
      };
    }

    // Unknown error: không leak message gốc ra client.
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      code: "INTERNAL_SERVER_ERROR",
      message: "Đã có lỗi xảy ra. Vui lòng thử lại sau.",
      details: null,
    };
  }

  /**
   * §11.4 fix vòng 6 (xem comment trong `catch()`, mục 5) — `code` tính
   * toán trong `resolve()` KHÔNG được tin cậy mù quáng tại điểm log, dù về
   * lý thuyết nó đến từ `HncaException.code` (`readonly` chỉ ở compile-time)
   * hoặc `fallbackCodeForStatus()` (literal cố định). Revalidate lại đây —
   * khớp `HNCA_ERROR_CODES` (tập đóng thật, `error-codes.ts` §11.2) mới
   * cho log nguyên văn, không khớp thì thay bằng placeholder cố định.
   */
  private safeCodeForLog(code: string): string {
    return (HNCA_ERROR_CODES as readonly string[]).includes(code)
      ? code
      : "UNKNOWN_CODE";
  }

  /**
   * Cùng lý do với `safeCodeForLog()` — `status` phải là số nguyên HTTP
   * hợp lệ (100-599) mới cho log nguyên văn.
   */
  private safeStatusForLog(status: number): number {
    return Number.isInteger(status) && status >= 100 && status <= 599
      ? status
      : 0;
  }

  /**
   * Mã `code` cho `HttpException` của Nest (KHÔNG phải `HncaException`, loại đó
   * tự mang `code` của nó).
   *
   * BẤT BIẾN phải giữ: mã trả về ở đây phải là mã mà
   * `HTTP_STATUS_BY_ERROR_CODE` ánh xạ NGƯỢC lại đúng `status` đầu vào. Nếu
   * không, response tự mâu thuẫn — HTTP nói một đằng, `error.code` nói một nẻo,
   * và client nào phân nhánh theo `code` sẽ xử lý sai. `hnca-exception.filter.spec.ts`
   * khoá bất biến này bằng test cơ chế (quét mọi status 400–599, không liệt kê tên mã).
   *
   * Nhánh 503 thêm 2026-09-06: đo thật khi diễn tập §V9 (a-runtime) thấy
   * `/health/ready` trả status 503 mà body ghi `INTERNAL_SERVER_ERROR`. Toàn
   * `apps/api` hiện chỉ ném ĐÚNG MỘT `HttpException` của Nest —
   * `ServiceUnavailableException` ở `health.controller.ts` — nên `switch` này
   * chỉ có một người dùng thật, và đó chính là ca nó bỏ sót.
   *
   * GIỚI HẠN, khai thẳng: `default` vẫn nuốt mọi status chưa có nhánh. Ai thêm
   * một `HttpException` Nest kiểu mới (vd `ConflictException` → 409) mà quên
   * thêm nhánh ở đây thì response lại tự mâu thuẫn y như cũ — test cơ chế bắt
   * được điều đó (nó quét cả dải), nhưng chỉ khi người viết cũng đăng ký mã
   * tương ứng vào `HNCA_ERROR_CODES`. Đây là chốt, không phải tường kín.
   */
  private fallbackCodeForStatus(status: number): string {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return "BAD_REQUEST";
      case HttpStatus.UNAUTHORIZED:
        return "UNAUTHORIZED";
      case HttpStatus.FORBIDDEN:
        return "FORBIDDEN";
      case HttpStatus.NOT_FOUND:
        return "NOT_FOUND";
      case HttpStatus.UNPROCESSABLE_ENTITY:
        return "UNPROCESSABLE_ENTITY";
      case HttpStatus.PAYLOAD_TOO_LARGE:
        return "ASSISTANT_ATTACHMENT_TOO_LARGE";
      case HttpStatus.SERVICE_UNAVAILABLE:
        return "SERVICE_UNAVAILABLE";
      default:
        return "INTERNAL_SERVER_ERROR";
    }
  }
}
