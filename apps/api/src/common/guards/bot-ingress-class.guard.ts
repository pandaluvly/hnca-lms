import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { UsersService } from "../../modules/users/users.service";
import {
  BOT_INGRESS_CLASS_KEY,
  type BotIngressClass,
} from "../decorators/bot-ingress-class.decorator";
import { HncaException } from "../exceptions/hnca.exception";

/**
 * SPEC-api §8.2 bước 3 (Ingress Class Dispatching). Phải chạy SAU
 * BotServiceKeyGuard + TelegramActorHeadersGuard.
 *
 * - Class A/không đánh dấu: cho qua, KHÔNG resolve actor (Bootstrap route
 *   link_token — API-BOT-01 — chưa có telegram_accounts row).
 * - Class B: cho qua, KHÔNG resolve actor (lease FSM / join-authorize chạy
 *   trên Telegram Update ID thô — BOT-ACTOR-01/02/03/04, §19.3).
 * - Class C: BẮT BUỘC resolve `he_thong.telegram_accounts`; found -> gán
 *   `req.actor`; not found -> xem CONTRA-PENDING dưới đây.
 */
@Injectable()
export class BotIngressClassGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly usersService: UsersService,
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
      // hình route, không phải lỗi của client.
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message:
          "BotIngressClassGuard(Class C) chạy trước TelegramActorHeadersGuard.",
      });
    }

    const resolution = await this.usersService.resolveBotActorByTelegramUserId(
      BigInt(headers.telegramUserId),
    );

    if (resolution.status === "not_linked") {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Bot actor chưa được liên kết (telegram_accounts).",
      });
    }

    if (resolution.status === "deactivated") {
      // Mã RIÊNG, không gộp vào `UNAUTHORIZED` (Panda chốt 07/09/2026): bot map câu trả lời cho
      // học viên THEO MÃ, và câu của `UNAUTHORIZED` là *"Bạn chưa liên kết tài khoản Telegram —
      // gõ /start…"*. Gộp là đẩy một người vừa bị dừng tài khoản vào vòng lặp /start vô nghĩa.
      throw new HncaException({
        code: "ACCOUNT_DEACTIVATED",
        message: "Tài khoản đã bị vô hiệu hoá.",
      });
    }

    const actor = resolution.actor;

    req.actor = actor;
    return true;
  }
}
