import { CanActivate, ExecutionContext, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import type { EnvConfig } from "../../common/config/env.schema";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { timingSafeStringEqual } from "../../common/utils/timing-safe.util";

const BEARER_PREFIX = "Bearer ";

/**
 * Xác thực dịch vụ `apps/stt` gọi `POST /v1/stt/jobs/*` bằng `Authorization: Bearer <STT_SERVICE_TOKEN>`,
 * kiểm trước mọi pipe và handler: request bị từ chối không ghi gì.
 *
 * - Token chưa đặt hoặc rỗng ⇒ 503 (tính năng tắt). `ConfigService.get` trả chuỗi `process.env` thô khi giá trị
 *   đã validate là `undefined`, nên giá trị rỗng được kiểm lại ở đây.
 * - Thiếu header, sai dạng `Bearer`, hoặc token khác (so timing-safe, mọi độ dài) ⇒ 401 `INVALID_SERVICE_KEY`.
 *
 * Log chỉ có enum lý do (`disabled`, `rejected`), không bao giờ có giá trị header hay token.
 */
@Injectable()
export class SttServiceTokenGuard implements CanActivate {
  private readonly logger = new Logger(SttServiceTokenGuard.name);

  constructor(private readonly configService: ConfigService<EnvConfig, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.configService.get("STT_SERVICE_TOKEN", { infer: true });
    if (typeof expected !== "string" || expected.trim() === "") {
      this.logger.warn("disabled");
      throw new HncaException({ code: "SERVICE_UNAVAILABLE", message: "STT service intake is disabled." });
    }

    const header = context.switchToHttp().getRequest<Request>().header("authorization");
    if (typeof header !== "string" || !header.startsWith(BEARER_PREFIX)) return this.reject();
    if (!timingSafeStringEqual(header.slice(BEARER_PREFIX.length), expected)) return this.reject();
    return true;
  }

  private reject(): never {
    this.logger.warn("rejected");
    throw new HncaException({ code: "INVALID_SERVICE_KEY", message: "Invalid STT service token." });
  }
}
