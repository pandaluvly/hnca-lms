import { HttpException } from "@nestjs/common";
import {
  HNCA_ERROR_CODES,
  HTTP_STATUS_BY_ERROR_CODE,
  type HncaErrorCode,
} from "./error-codes";

interface HncaExceptionPayload {
  code: HncaErrorCode;
  message: string;
  details?: unknown;
}

/**
 * Exception canonical duy nhất cho domain/application errors trong hnca-api.
 * Controller/Service nên throw HncaException thay vì HttpException thô, để
 * HncaExceptionFilter build đúng format §11.1 và để TypeScript ép code phải
 * nằm trong HNCA_ERROR_CODES (không tự sáng tác error code mới).
 */
export class HncaException extends HttpException {
  public readonly code: HncaErrorCode;
  public readonly details: unknown;

  constructor(payload: HncaExceptionPayload) {
    if (!HNCA_ERROR_CODES.includes(payload.code)) {
      // Phòng vệ runtime cho trường hợp gọi từ JS/dynamic — TS đã chặn ở compile-time.
      throw new Error(
        `HncaException: "${payload.code}" không nằm trong Error Vocabulary §11.2. ` +
          `Không tự sáng tác error code — đăng ký vào SPEC-api §1 trước.`,
      );
    }
    const status = HTTP_STATUS_BY_ERROR_CODE[payload.code] ?? 500;
    super(payload.message, status);
    this.code = payload.code;
    this.details = payload.details ?? null;
  }
}
