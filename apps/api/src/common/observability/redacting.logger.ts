import { ConsoleLogger } from "@nestjs/common";
import { redactSensitiveFields } from "@hnca/shared";

/**
 * Logger toàn cục có redact — `08. SPEC-security.md` §6.3/§6.7, thêm 2026-09-06.
 *
 * **Vì sao tồn tại (đo thật, không suy đoán):** §6.7 bản đầu khẳng định payload
 * `enrollment.created` "không rò ra log vì `REDACT_KEYS` đã có `email`/`sdt`".
 * Review độc lập vòng 17 bác đúng: `REDACT_KEYS` có hai khoá đó thật, nhưng
 * `redactSensitiveFields()` khi ấy **chỉ được gọi ở ĐÚNG MỘT chỗ** —
 * `audit-logs.service.ts` khi serialize response R-38. **Không logger nào dùng
 * nó.** Tức điều kiện thứ ba trong ba điều kiện biện minh cho việc mang PII vào
 * payload là SAI. Panda chốt 06/09: wire thật rồi mới đóng.
 *
 * **Trạng thái đo được TẠI THỜI ĐIỂM viết file này, ghi ra để không nói quá:**
 * `apps/api` hiện **chưa có** call site nào log thẳng payload outbox — module
 * `events/` không có một lời gọi logger nào, và `HncaExceptionFilter` chỉ log
 * `logId`/`code`/`status`, không log payload hay message. Nên đây **không phải
 * vá một lỗ đang chảy**, mà là **đóng cửa trước**: ngày ai đó thêm
 * `logger.log(payload)` để debug, PII đã bị che sẵn thay vì rò rồi mới biết.
 *
 * **Phạm vi thật, đừng đọc quá:** redact theo KHOÁ nên chỉ ăn khi giá trị nằm
 * trong một object. Chuỗi đã nội suy sẵn (`` `email=${x}` ``) thì lớp này KHÔNG
 * cứu được — cách duy nhất là đừng nội suy PII vào chuỗi log. Lớp bổ sung cho
 * Sentry `beforeSend` (`sentry.ts`), không thay thế: cái kia lọc đường
 * GlitchTip, cái này lọc đường stdout.
 */
export class RedactingLogger extends ConsoleLogger {
  private static redactParams(params: unknown[]): unknown[] {
    return params.map((param) => {
      // `Error` giữ NGUYÊN: stack trace là toàn bộ giá trị chẩn đoán, và
      // `redactDeep` sẽ biến nó thành object thường, mất stack. Cùng lập luận
      // đã ghi ở `hnca-exception.filter.ts` khi quyết định gửi stack lên
      // GlitchTip. PII trong `message` của Error là chuỗi — xem "Phạm vi thật".
      if (param instanceof Error) return param;
      // Chuỗi/số/boolean/null: redact theo khoá không áp dụng được, trả nguyên.
      if (param === null || typeof param !== "object") return param;
      return redactSensitiveFields(param);
    });
  }

  log(message: unknown, ...optionalParams: unknown[]): void {
    super.log(
      ...(RedactingLogger.redactParams([message, ...optionalParams]) as [
        unknown,
      ]),
    );
  }

  warn(message: unknown, ...optionalParams: unknown[]): void {
    super.warn(
      ...(RedactingLogger.redactParams([message, ...optionalParams]) as [
        unknown,
      ]),
    );
  }

  error(message: unknown, ...optionalParams: unknown[]): void {
    super.error(
      ...(RedactingLogger.redactParams([message, ...optionalParams]) as [
        unknown,
      ]),
    );
  }

  debug(message: unknown, ...optionalParams: unknown[]): void {
    super.debug(
      ...(RedactingLogger.redactParams([message, ...optionalParams]) as [
        unknown,
      ]),
    );
  }

  verbose(message: unknown, ...optionalParams: unknown[]): void {
    super.verbose(
      ...(RedactingLogger.redactParams([message, ...optionalParams]) as [
        unknown,
      ]),
    );
  }
}
