import { randomUUID } from "node:crypto";
import { Injectable, NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

export const CORRELATION_ID_HEADER = "x-correlation-id";

export interface RequestWithCorrelationId extends Request {
  correlationId: string;
}

/**
 * Charset/độ dài cho phép của 1 correlation_id "opaque" (§11.4: "Correlation
 * logs chỉ dùng opaque IDs"). Cho phép chữ/số/`_`/`-`/`.` (đủ cho UUID v4
 * LẪN các định dạng trace-id khác của hệ thống ngoài — không ép cứng UUID
 * để không phá "trace xuyên dịch vụ"), tối đa 128 ký tự. KHÔNG cho phép
 * `\r`/`\n`/khoảng trắng hay ký tự khác — đây chính là điểm bị review độc
 * lập chỉ ra (`mcp__fleet__review_diff`, job `1399526aad95`, 2026-08-25):
 * middleware này TRƯỚC ĐÂY chấp nhận NGUYÊN VẸN bất kỳ chuỗi nào client gửi
 * trong header, khiến mọi nơi log `correlationId` (filter, interceptor, 3+
 * service khác) đều thừa hưởng rủi ro log injection (chèn `\n` giả dòng
 * log khác) + log phình to (header dài tuỳ ý). Validate 1 LẦN ở đây — nơi
 * NHẬN giá trị — thay vì vá từng nơi LOG, để mọi consumer downstream tự
 * động an toàn.
 */
const CORRELATION_ID_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;

/**
 * Gắn correlation_id cho MỌI request, sớm nhất trong pipeline (SPEC-api §7
 * bước 1). Tôn trọng header client gửi lên nếu có VÀ đúng hình dạng "opaque
 * ID" (cho phép trace xuyên dịch vụ), sinh mới nếu không có hoặc sai hình
 * dạng — không reject cả request, chỉ không tin giá trị client gửi. Echo
 * lại ở response header để client debug được.
 */
@Injectable()
export class CorrelationIdMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const incoming = req.header(CORRELATION_ID_HEADER)?.trim();
    const correlationId =
      incoming && CORRELATION_ID_PATTERN.test(incoming)
        ? incoming
        : randomUUID();

    (req as RequestWithCorrelationId).correlationId = correlationId;
    res.setHeader(CORRELATION_ID_HEADER, correlationId);
    next();
  }
}
