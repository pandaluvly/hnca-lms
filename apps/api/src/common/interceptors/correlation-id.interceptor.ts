import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from "@nestjs/common";
import type { Request } from "express";
import { Observable, tap } from "rxjs";
import type { RequestWithCorrelationId } from "../middleware/correlation-id.middleware";

/**
 * Structured request/response logging theo correlation_id.
 *
 * Zero-Sensitive Logging (SPEC-api §11.4): log CHỈ method/path/status/latency
 * + correlation_id — KHÔNG log body, headers, query params (có thể chứa
 * credentials, presigned URL, nội dung BTVN, payment identifiers).
 */
@Injectable()
export class CorrelationIdInterceptor implements NestInterceptor {
  private readonly logger = new Logger("HTTP");

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<RequestWithCorrelationId>();
    const method = req.method;
    const path = (req as Request).originalUrl ?? req.url;
    const correlationId = req.correlationId;
    const startedAt = Date.now();

    return next.handle().pipe(
      tap({
        next: () => {
          const res = context.switchToHttp().getResponse<{ statusCode: number }>();
          this.logger.log(
            `${method} ${path} ${res.statusCode} ${Date.now() - startedAt}ms cid=${correlationId}`,
          );
        },
        error: (err: unknown) => {
          const status =
            err && typeof err === "object" && "status" in err
              ? (err as { status?: number }).status
              : 500;
          this.logger.warn(
            `${method} ${path} ${status ?? 500} ${Date.now() - startedAt}ms cid=${correlationId}`,
          );
        },
      }),
    );
  }
}
