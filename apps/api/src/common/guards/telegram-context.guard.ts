import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { BotGatewayIngressService } from "../../modules/bot-gateway/bot-gateway-ingress.service";
import { ALLOWED_CONTEXTS_KEY } from "../decorators/allowed-contexts.decorator";
import { BOT_INGRESS_CLASS_KEY, type BotIngressClass } from "../decorators/bot-ingress-class.decorator";
import { HncaException } from "../exceptions/hnca.exception";
import type { TelegramContextType } from "../types/request-context.types";

/**
 * SPEC-api §8.2 Class C bước cuối ("Đối chiếu he_thong.telegram_contexts để
 * validate Chat & Thread") + §8.4 Context-Policy Safety Rule. Đăng ký ở
 * `@UseGuards(...)` CÙNG danh sách với `BotIngressClassGuard` (chạy sau,
 * cùng lý do thứ tự: cần `req.botActorHeaders` đã parse) — chỉ có tác dụng
 * trên route đánh dấu `@BotIngressClassMeta("C")`, route Class A/B
 * `return true` ngay (cùng pattern `BotIngressClassGuard`).
 *
 * Route Class C KHÔNG khai `@AllowedContexts(...)` -> fail-closed
 * `CONTEXT_FORBIDDEN` (CONTRA-15: "24/24 exact context policy" chưa freeze
 * hết — route nào SPEC chưa cho evidence rõ ràng thì từ chối, không tự suy
 * diễn mở rộng, §8.4).
 */
@Injectable()
export class TelegramContextGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly botGatewayIngress: BotGatewayIngressService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const ingressClass = this.reflector.getAllAndOverride<
      BotIngressClass | undefined
    >(BOT_INGRESS_CLASS_KEY, [context.getHandler(), context.getClass()]);

    if (ingressClass !== "C") return true;

    const req = context.switchToHttp().getRequest<Request>();
    const headers = req.botActorHeaders;
    if (!headers) {
      // Route quên gắn TelegramActorHeadersGuard trước guard này — lỗi cấu
      // hình route, không phải lỗi của client (cùng pattern BotIngressClassGuard).
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "TelegramContextGuard chạy trước TelegramActorHeadersGuard.",
      });
    }

    const allowedContexts = this.reflector.getAllAndOverride<
      TelegramContextType[] | undefined
    >(ALLOWED_CONTEXTS_KEY, [context.getHandler(), context.getClass()]);

    if (!allowedContexts || allowedContexts.length === 0) {
      throw new HncaException({
        code: "CONTEXT_FORBIDDEN",
        message:
          "Route Class C chưa khai @AllowedContexts (CONTRA-15) — fail-closed.",
      });
    }

    const resolved = await this.botGatewayIngress.resolveTelegramContext(
      BigInt(headers.telegramChatId),
      BigInt(headers.messageThreadId),
    );

    if (!resolved || !allowedContexts.includes(resolved.contextType)) {
      throw new HncaException({
        code: "CONTEXT_FORBIDDEN",
        message: "Telegram context không được phép cho route này.",
      });
    }

    req.telegramContext = resolved;
    return true;
  }
}
