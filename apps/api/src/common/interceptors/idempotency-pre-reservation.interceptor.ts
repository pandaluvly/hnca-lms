import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request, Response } from "express";
import { Observable, of } from "rxjs";
import { IDEMPOTENT_COMMAND_KEY } from "../decorators/idempotent-command.decorator";
import { HncaException } from "../exceptions/hnca.exception";
import { IdempotencyRepository } from "../idempotency/idempotency.repository";
import type { IdempotencyServiceName } from "../idempotency/idempotency.types";
// StorageService — DUY NHẤT phụ thuộc "modules/*" của interceptor `common/`
// này (ngoại lệ có chủ đích, xem docstring `handlePresignedReplayRefresh`).
import { StorageService } from "../../modules/storage/storage.service";
import {
  computeIdempotencyRequestHash,
  resolveActorScope,
} from "../utils/hash.util";

export const IDEMPOTENCY_KEY_HEADER = "idempotency-key";

/**
 * Phase 1 Pre-Reservation Interceptor (§9.2). CHỈ chạy trên route đánh dấu
 * `@IdempotentCommand(...)` — Protocol CAS / Webhook / Read-only bỏ qua
 * hoàn toàn (IDEMP-03/IDEMP-04, §19.2), vì interceptor này áp dụng GLOBAL
 * (đăng ký ở AppModule) nhưng tự kiểm tra metadata trước khi làm gì.
 *
 * Interceptor CHỈ làm Phase 1. Phase 2 (verify + complete) chạy bên trong
 * transaction nghiệp vụ của Application Service — xem IdempotencyRepository
 * .verifyAndComplete(), KHÔNG nằm ở đây.
 */
@Injectable()
export class IdempotencyPreReservationInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly idempotencyRepository: IdempotencyRepository,
    private readonly storageService: StorageService,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    const serviceName = this.reflector.getAllAndOverride<
      IdempotencyServiceName | undefined
    >(IDEMPOTENT_COMMAND_KEY, [context.getHandler(), context.getClass()]);

    if (!serviceName) {
      return next.handle();
    }

    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();

    const idempotencyKey = req.header(IDEMPOTENCY_KEY_HEADER);
    if (!idempotencyKey) {
      throw new HncaException({
        code: "BAD_REQUEST",
        message: `Missing required ${IDEMPOTENCY_KEY_HEADER} header for idempotent command.`,
      });
    }

    const canonicalRoute = this.extractCanonicalRoute(req);
    const actorScope = this.resolveActorScopeForRequest(
      serviceName,
      req,
      idempotencyKey,
    );

    const requestHash = computeIdempotencyRequestHash({
      method: req.method,
      canonicalRoute,
      pathParams: (req.params ?? {}) as Record<string, string>,
      queryParams: req.query as Record<string, string | string[] | undefined>,
      actorScope,
      body: req.body,
    });

    const result = await this.idempotencyRepository.reserve({
      serviceName,
      route: canonicalRoute,
      idempotencyKey,
      requestHash,
    });

    switch (result.kind) {
      case "reserved":
        req.idempotencyLock = {
          serviceName,
          route: canonicalRoute,
          idempotencyKey,
          requestHash,
          lockToken: result.lockToken,
          lockGeneration: result.lockGeneration,
        };
        return next.handle();

      case "replay": {
        // SPEC-bot.md §AUTH-07 "Presigned URL Replay Freshness" — ngoại lệ
        // DUY NHẤT với IDEMP-01 "replay nguyên bản": nếu response cached
        // TRÔNG GIỐNG response API-BOT-09 (duck type) và chữ ký R2 bên
        // trong đã hết hạn, ký lại URL mới cho ĐÚNG `upload_id` thay vì trả
        // link chết — xem docstring `StorageService
        // .refreshPresignedReplayIfStale` (bug thật review_diff B14 round
        // 3). MỌI route Idempotent Command khác (10+ route còn lại) đi qua
        // `refreshed === null` ngay lập tức (duck-type check fail) — hành
        // vi replay nguyên văn KHÔNG đổi cho các route đó.
        const refreshed = await this.storageService.refreshPresignedReplayIfStale(
          result.responseBody,
        );
        res.status(result.responseStatus);
        return of(refreshed ?? result.responseBody);
      }

      case "hash_mismatch":
        throw new HncaException({
          code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD",
          message: "Idempotency-Key reused with a different request payload.",
        });

      case "concurrent":
        throw new HncaException({
          code: "CONCURRENT_REQUEST_IN_PROGRESS",
          message: "A request with this Idempotency-Key is already processing.",
        });
    }
  }

  private extractCanonicalRoute(req: Request): string {
    // req.route.path là route TEMPLATE ("/orders/:id"), không phải path đã
    // resolve param — đúng yêu cầu "CanonicalRoute" của §9.1. baseUrl cộng
    // thêm phần global prefix ("/v1") + mount path của module (nếu có).
    const routePath = (req.route as { path?: string } | undefined)?.path ?? req.path;
    return `${req.baseUrl}${routePath}`.toLowerCase();
  }

  private resolveActorScopeForRequest(
    serviceName: IdempotencyServiceName,
    req: Request,
    idempotencyKey: string,
  ): string {
    if (serviceName === "bot") {
      const headers = req.botActorHeaders;
      if (!headers) {
        // Route @IdempotentCommand("bot") phải đứng SAU TelegramActorHeadersGuard.
        throw new HncaException({
          code: "INTERNAL_SERVER_ERROR",
          message:
            "IdempotencyPreReservationInterceptor(bot) chạy trước TelegramActorHeadersGuard.",
        });
      }
      return resolveActorScope({
        channel: "bot",
        telegramUserId: headers.telegramUserId,
        telegramChatId: headers.telegramChatId,
        messageThreadId: headers.messageThreadId,
      });
    }

    // serviceName === "web"
    if (req.user) {
      return resolveActorScope({
        channel: "web",
        internalUserId: req.user.userId,
      });
    }

    // Khách vãng lai (vd POST /v1/orders chưa đăng nhập) — §9.1b bảng ActorScope.
    return resolveActorScope({
      channel: "web_anonymous",
      clientIdempotencyKey: idempotencyKey,
    });
  }
}
