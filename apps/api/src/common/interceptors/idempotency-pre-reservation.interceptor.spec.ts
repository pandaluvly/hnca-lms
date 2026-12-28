import type { CallHandler, ExecutionContext } from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import type { Request, Response } from "express";
import { firstValueFrom, of } from "rxjs";
import type { IdempotencyRepository } from "../idempotency/idempotency.repository";
import type { StorageService } from "../../modules/storage/storage.service";
import { computeIdempotencyRequestHash, resolveActorScope } from "../utils/hash.util";
import { IdempotencyPreReservationInterceptor } from "./idempotency-pre-reservation.interceptor";

function makeContext(req: Partial<Request>) {
  const res = { status: jest.fn().mockReturnThis() } as unknown as Response;
  const ctx = {
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => res,
    }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
  return { ctx, res };
}

function makeHandler() {
  return { handle: () => of("handler-result") } as CallHandler;
}

/** B14 round 3 (SPEC-bot §AUTH-07) — default no-op, đa số route/test không phải shape API-BOT-09. */
function makeStorageService(
  overrides: Partial<Record<keyof StorageService, jest.Mock>> = {},
): StorageService {
  return {
    refreshPresignedReplayIfStale: jest.fn().mockResolvedValue(null),
    ...overrides,
  } as unknown as StorageService;
}

/**
 * Gate: SPEC-api §19.2 IDEMP-03, IDEMP-04, IDEMP-WEB-01. B14 round 3 thêm
 * SPEC-bot §AUTH-07 (Presigned URL Replay Freshness).
 */
describe("IdempotencyPreReservationInterceptor", () => {
  it("IDEMP-03/04: route KHÔNG có @IdempotentCommand -> bỏ qua hoàn toàn, không gọi repository", async () => {
    const reflector = { getAllAndOverride: () => undefined } as unknown as Reflector;
    const reserve = jest.fn();
    const repo = { reserve } as unknown as IdempotencyRepository;
    const interceptor = new IdempotencyPreReservationInterceptor(
      reflector,
      repo,
      makeStorageService(),
    );

    const { ctx } = makeContext({});
    const result = await interceptor.intercept(ctx, makeHandler());

    await expect(firstValueFrom(result)).resolves.toBe("handler-result");
    expect(reserve).not.toHaveBeenCalled();
  });

  it("thiếu Idempotency-Key header -> throw BAD_REQUEST", async () => {
    const reflector = { getAllAndOverride: () => "bot" } as unknown as Reflector;
    const repo = { reserve: jest.fn() } as unknown as IdempotencyRepository;
    const interceptor = new IdempotencyPreReservationInterceptor(
      reflector,
      repo,
      makeStorageService(),
    );

    const { ctx } = makeContext({
      header: (() => undefined) as Request["header"],
    });

    await expect(interceptor.intercept(ctx, makeHandler())).rejects.toThrow();
  });

  it("IDEMP-WEB-01: web đã đăng nhập -> ActorScope = web:{userId}", async () => {
    const reflector = { getAllAndOverride: () => "web" } as unknown as Reflector;
    const reserve = jest.fn().mockResolvedValue({
      kind: "reserved",
      lockToken: "t1",
      lockGeneration: 1n,
    });
    const repo = { reserve } as unknown as IdempotencyRepository;
    const interceptor = new IdempotencyPreReservationInterceptor(
      reflector,
      repo,
      makeStorageService(),
    );

    const req: Partial<Request> = {
      header: ((name: string) =>
        name.toLowerCase() === "idempotency-key" ? "idem-1" : undefined) as Request["header"],
      method: "POST",
      baseUrl: "/v1",
      path: "/orders",
      route: { path: "/orders" } as never,
      params: {},
      query: {},
      body: { amount: 100 },
      user: { userId: "42", authUserId: "auth_1", email: "a@b.com", roles: [] },
    };
    const { ctx } = makeContext(req);

    await interceptor.intercept(ctx, makeHandler());

    const expectedHash = computeIdempotencyRequestHash({
      method: "POST",
      canonicalRoute: "/v1/orders",
      pathParams: {},
      queryParams: {},
      actorScope: resolveActorScope({ channel: "web", internalUserId: "42" }),
      body: { amount: 100 },
    });

    expect(reserve).toHaveBeenCalledWith({
      serviceName: "web",
      route: "/v1/orders",
      idempotencyKey: "idem-1",
      requestHash: expectedHash,
    });
  });

  it("IDEMP-WEB-01: web khách vãng lai -> ActorScope = anon:{sha256(key)}", async () => {
    const reflector = { getAllAndOverride: () => "web" } as unknown as Reflector;
    const reserve = jest.fn().mockResolvedValue({
      kind: "reserved",
      lockToken: "t1",
      lockGeneration: 1n,
    });
    const repo = { reserve } as unknown as IdempotencyRepository;
    const interceptor = new IdempotencyPreReservationInterceptor(
      reflector,
      repo,
      makeStorageService(),
    );

    const req: Partial<Request> = {
      header: ((name: string) =>
        name.toLowerCase() === "idempotency-key" ? "guest-key" : undefined) as Request["header"],
      method: "POST",
      baseUrl: "/v1",
      path: "/orders",
      route: { path: "/orders" } as never,
      params: {},
      query: {},
      body: { amount: 100 },
      user: undefined,
    };
    const { ctx } = makeContext(req);

    await interceptor.intercept(ctx, makeHandler());

    const expectedHash = computeIdempotencyRequestHash({
      method: "POST",
      canonicalRoute: "/v1/orders",
      pathParams: {},
      queryParams: {},
      actorScope: resolveActorScope({
        channel: "web_anonymous",
        clientIdempotencyKey: "guest-key",
      }),
      body: { amount: 100 },
    });

    expect(reserve).toHaveBeenCalledWith({
      serviceName: "web",
      route: "/v1/orders",
      idempotencyKey: "guest-key",
      requestHash: expectedHash,
    });
  });

  it("IDEMP-01: kind=replay, body không phải shape API-BOT-09 -> set res.status gốc và trả nguyên bản body, không gọi handler", async () => {
    const reflector = { getAllAndOverride: () => "bot" } as unknown as Reflector;
    const reserve = jest.fn().mockResolvedValue({
      kind: "replay",
      responseStatus: 201,
      responseBody: { orderId: 42 },
    });
    const repo = { reserve } as unknown as IdempotencyRepository;
    const storageService = makeStorageService();
    const interceptor = new IdempotencyPreReservationInterceptor(
      reflector,
      repo,
      storageService,
    );

    const req: Partial<Request> = {
      header: ((name: string) =>
        name.toLowerCase() === "idempotency-key"
          ? "idem-1"
          : name.toLowerCase() === "x-bot-actor-telegram-chat-id"
            ? "-100"
            : undefined) as Request["header"],
      method: "POST",
      baseUrl: "/v1/bot",
      path: "/escalations",
      route: { path: "/escalations" } as never,
      params: {},
      query: {},
      body: {},
      botActorHeaders: {
        telegramUserId: "1",
        telegramChatId: "-100",
        messageThreadId: "0",
        telegramUpdateId: "5",
      },
    };
    const handler = { handle: jest.fn(() => of("should-not-be-called")) };
    const { ctx, res } = makeContext(req);

    const observable = await interceptor.intercept(ctx, handler);
    const value = await firstValueFrom(observable);

    expect(value).toEqual({ orderId: 42 });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(handler.handle).not.toHaveBeenCalled();
    expect(storageService.refreshPresignedReplayIfStale).toHaveBeenCalledWith({
      orderId: 42,
    });
  });

  it("AUTH-07: kind=replay, body LÀ shape API-BOT-09 và StorageService refresh được -> trả body ĐÃ REFRESH (KHÔNG phải cached gốc)", async () => {
    const reflector = { getAllAndOverride: () => "bot" } as unknown as Reflector;
    const cachedBody = {
      upload_id: "u-1",
      upload_url: "https://r2.example.com/stale",
      expires_at: "2026-08-21T00:00:00.000Z",
      max_size_bytes: 26214400,
    };
    const refreshedBody = {
      upload_id: "u-1",
      upload_url: "https://r2.example.com/fresh",
      expires_at: "2026-08-21T10:15:00.000Z",
      max_size_bytes: 26214400,
    };
    const reserve = jest.fn().mockResolvedValue({
      kind: "replay",
      responseStatus: 201,
      responseBody: cachedBody,
    });
    const repo = { reserve } as unknown as IdempotencyRepository;
    const storageService = makeStorageService({
      refreshPresignedReplayIfStale: jest.fn().mockResolvedValue(refreshedBody),
    });
    const interceptor = new IdempotencyPreReservationInterceptor(
      reflector,
      repo,
      storageService,
    );

    const req: Partial<Request> = {
      header: ((name: string) =>
        name.toLowerCase() === "idempotency-key" ? "idem-1" : undefined) as Request["header"],
      method: "POST",
      baseUrl: "/v1/bot",
      path: "/assignments/presigned-upload",
      route: { path: "/assignments/presigned-upload" } as never,
      params: {},
      query: {},
      body: {},
      botActorHeaders: {
        telegramUserId: "1",
        telegramChatId: "-100",
        messageThreadId: "0",
        telegramUpdateId: "5",
      },
    };
    const handler = { handle: jest.fn(() => of("should-not-be-called")) };
    const { ctx, res } = makeContext(req);

    const observable = await interceptor.intercept(ctx, handler);
    const value = await firstValueFrom(observable);

    expect(value).toEqual(refreshedBody);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(handler.handle).not.toHaveBeenCalled();
    expect(storageService.refreshPresignedReplayIfStale).toHaveBeenCalledWith(
      cachedBody,
    );
  });

  it("AUTH-07: kind=replay, body là shape API-BOT-09 nhưng StorageService trả null (chưa hết hạn / intent đã chết) -> fallback trả cached body gốc", async () => {
    const reflector = { getAllAndOverride: () => "bot" } as unknown as Reflector;
    const cachedBody = {
      upload_id: "u-1",
      upload_url: "https://r2.example.com/still-fresh",
      expires_at: "2026-08-21T10:15:00.000Z",
      max_size_bytes: 26214400,
    };
    const reserve = jest.fn().mockResolvedValue({
      kind: "replay",
      responseStatus: 201,
      responseBody: cachedBody,
    });
    const repo = { reserve } as unknown as IdempotencyRepository;
    const storageService = makeStorageService(); // default: refreshPresignedReplayIfStale -> null
    const interceptor = new IdempotencyPreReservationInterceptor(
      reflector,
      repo,
      storageService,
    );

    const req: Partial<Request> = {
      header: ((name: string) =>
        name.toLowerCase() === "idempotency-key" ? "idem-1" : undefined) as Request["header"],
      method: "POST",
      baseUrl: "/v1/bot",
      path: "/assignments/presigned-upload",
      route: { path: "/assignments/presigned-upload" } as never,
      params: {},
      query: {},
      body: {},
      botActorHeaders: {
        telegramUserId: "1",
        telegramChatId: "-100",
        messageThreadId: "0",
        telegramUpdateId: "5",
      },
    };
    const { ctx, res } = makeContext(req);

    const observable = await interceptor.intercept(ctx, makeHandler());
    const value = await firstValueFrom(observable);

    expect(value).toEqual(cachedBody);
    expect(res.status).toHaveBeenCalledWith(201);
  });
});
