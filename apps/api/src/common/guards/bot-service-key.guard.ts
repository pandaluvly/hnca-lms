import {
  CanActivate,
  ExecutionContext,
  Injectable,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import type { EnvConfig } from "../config/env.schema";
import { HncaException } from "../exceptions/hnca.exception";
import { timingSafeStringEqual } from "../utils/timing-safe.util";

export const BOT_SERVICE_KEY_HEADER = "x-service-key";

/**
 * SPEC-api §8.2 bước 1 / SPEC-cross-core-bot.md §"Header Envelope".
 * Bắt buộc trên MỌI route Bot Gateway (Class A/B/C như nhau) — chạy TRƯỚC
 * TelegramActorHeadersGuard và trước khi biết ingress class.
 *
 * So khớp bằng constant-time compare (timing-safe.util) — secret dùng chung
 * giữa hnca-api và hnca-bot (BOT_SERVICE_SECRET, cross-core §10.3).
 *
 * Dual-secret rotation overlap (`08. SPEC-security.md §5.3`, đóng S-03):
 * trong lúc rotate, `BOT_SERVICE_SECRET_PREVIOUS` (optional) có thể cùng
 * hợp lệ song song với `BOT_SERVICE_SECRET` — cho phép redeploy `hnca-api`
 * với secret mới rồi mới redeploy `hnca-bot`, không cần đồng bộ tức thời
 * cả hai service cùng lúc. Mỗi lần so khớp đều dùng
 * `timingSafeStringEqual` độc lập — không rút gọn logic thành so sánh
 * mảng để tránh làm mất tính constant-time của từng phép so.
 */
@Injectable()
export class BotServiceKeyGuard implements CanActivate {
  constructor(private readonly configService: ConfigService<EnvConfig, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const provided = req.header(BOT_SERVICE_KEY_HEADER);

    if (!provided) {
      throw new HncaException({
        code: "INVALID_SERVICE_KEY",
        message: "Missing X-Service-Key header.",
      });
    }

    const current = this.configService.get("BOT_SERVICE_SECRET", {
      infer: true,
    });

    if (timingSafeStringEqual(provided, current)) {
      return true;
    }

    const previous = this.configService.get("BOT_SERVICE_SECRET_PREVIOUS", {
      infer: true,
    });

    if (previous && timingSafeStringEqual(provided, previous)) {
      return true;
    }

    throw new HncaException({
      code: "INVALID_SERVICE_KEY",
      message: "Invalid X-Service-Key.",
    });
  }
}
