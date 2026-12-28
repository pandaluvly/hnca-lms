import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { HncaException } from "../../../common/exceptions/hnca.exception";
import { CORRELATION_ID_HEADER } from "../../../common/middleware/correlation-id.middleware";
import { IDEMPOTENCY_KEY_HEADER } from "../../../common/interceptors/idempotency-pre-reservation.interceptor";

/** RFC 4122 UUIDv4 — version nibble cố định '4', variant nibble trong [8-9a-b]. */
const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * `SPEC-cross-core-bot.md` §3.1 (dòng 253-255) đóng băng NGUYÊN VĂN Header
 * Envelope "Bot ➔ Core": `Idempotency-Key: <UUID_v4>` (bắt buộc cho MỌI
 * route — cả 7 route B12 đều POST), `X-Correlation-ID: <UUID_v4>`.
 *
 * Bug thật phát hiện qua review_diff B12 lượt 6/7: cả 2 header trước đó chỉ
 * được kiểm tra CÓ MẶT (`Idempotency-Key`, ở `BotGatewayController
 * .requireIdempotencyKeyHeader` — nay đã XOÁ, gộp vào guard này) hoặc KHÔNG
 * kiểm tra gì (`X-Correlation-ID` — `CorrelationIdMiddleware` dùng chung
 * toàn API tin tưởng nguyên giá trị client gửi, không validate format) —
 * không đảm bảo tính "opaque" mà §11.4 Zero-Sensitive Logging/§6.5 yêu cầu,
 * mở kênh client nhồi chuỗi tuỳ ý (kể cả nội dung nhạy cảm nguỵ trang thành
 * "ID") vào `idempotency_records.idempotency_key` và
 * `bot_interactions.correlation_id`.
 *
 * Đặt Ở GUARD (không phải Controller method body/DTO) vì `@IdempotentCommand`
 * gắn `IdempotencyPreReservationInterceptor` chạy TRƯỚC route handler —
 * pipeline NestJS: Middleware -> Guard -> Interceptor(pre) -> Pipe -> Handler
 * -> Interceptor(post). Guard là điểm DUY NHẤT chặn được TRƯỚC khi
 * Interceptor dùng `Idempotency-Key` để reserve `idempotency_records`
 * (API-BOT-06..08) — validate ở Controller/DTO body sẽ chạy QUÁ TRỄ cho 3
 * route này.
 *
 * File nằm TRONG `BotGatewayModule` (không sửa `CorrelationIdMiddleware`/
 * `IdempotencyPreReservationInterceptor` dùng chung cho Web) — Header
 * Envelope §3.1 CHỈ áp dụng nhóm API "Bot ➔ Core", không áp cho Web. Chỉ
 * chấp nhận `UUID_v4` (KHÔNG cho phép dạng `<client>_<trace_id>` mà §6.5 mô
 * tả cho quy tắc chung Web/Bot) — literal envelope §3.1 dành riêng cho
 * nhóm Bot chỉ ghi đúng MỘT dạng `<UUID_v4>`, không có phương án thay thế.
 */
@Injectable()
export class BotHeaderFormatGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();

    const idempotencyKey = req.header(IDEMPOTENCY_KEY_HEADER);
    if (!idempotencyKey) {
      throw new HncaException({
        code: "BAD_REQUEST",
        message: `Missing required ${IDEMPOTENCY_KEY_HEADER} header.`,
      });
    }
    if (!UUID_V4_PATTERN.test(idempotencyKey)) {
      throw new HncaException({
        code: "BAD_REQUEST",
        message: `${IDEMPOTENCY_KEY_HEADER} header must be a UUIDv4 (SPEC-cross-core-bot.md §3.1).`,
      });
    }

    // `req.header(...)` đọc GIÁ TRỊ CLIENT GỬI THẬT (khác `req.correlationId`
    // — do `CorrelationIdMiddleware` gán, LUÔN có giá trị vì tự sinh UUID
    // khi client không gửi). Chỉ validate khi client THẬT SỰ có gửi header —
    // giá trị server tự sinh (`randomUUID()`) luôn khớp UUIDv4 nên không cần
    // kiểm lại.
    const rawCorrelationId = req.header(CORRELATION_ID_HEADER);
    if (rawCorrelationId && !UUID_V4_PATTERN.test(rawCorrelationId)) {
      throw new HncaException({
        code: "BAD_REQUEST",
        message: `${CORRELATION_ID_HEADER} header must be a UUIDv4 (SPEC-cross-core-bot.md §3.1).`,
      });
    }

    return true;
  }
}
