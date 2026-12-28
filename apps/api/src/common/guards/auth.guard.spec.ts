import type { ExecutionContext } from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import type { Request } from "express";
import type { AuthService } from "../../modules/auth/auth.service";
import type { ResolvedWebUser } from "../types/request-context.types";
import { AuthGuard, type BetterAuthInstanceLike } from "./auth.guard";

/** Tên cookie "trần" của Better Auth khi baseURL là `http://` — chỉ dùng ở test. */
const BETTER_AUTH_SESSION_COOKIE = "better-auth.session_token";

const ACTOR: ResolvedWebUser = {
  userId: "1",
  authUserId: "auth_1",
  email: "panda@example.com",
  roles: ["super_admin"],
};

function makeContext(
  headers: Record<string, string>,
): {
  ctx: ExecutionContext;
  req: Request;
} {
  const req = {
    header: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => undefined,
    getClass: () => undefined,
  } as unknown as ExecutionContext;
  return { ctx, req };
}

function makeGuard(
  auth: BetterAuthInstanceLike,
  resolve: jest.Mock,
  isPublic = false,
) {
  const reflector = {
    getAllAndOverride: jest.fn().mockReturnValue(isPublic),
  } as unknown as Reflector;
  const authService = { resolveSessionActor: resolve } as unknown as AuthService;
  return new AuthGuard(reflector, authService, auth);
}

function makeFakeAuth(sessionTokenName?: string): BetterAuthInstanceLike {
  return {
    $context: Promise.resolve({
      authCookies: sessionTokenName
        ? {
            sessionToken: {
              name: sessionTokenName,
            },
          }
        : {},
    }),
  };
}

describe("AuthGuard — lấy session token từ Better Auth ($context)", () => {
  /**
   * DR .ai/DR-auth-one-origin.md §2:
   * Guard hỏi trực tiếp Better Auth tên cookie ($context.authCookies.sessionToken.name).
   * Chấp nhận đúng tên cookie do Better Auth khai báo, kể cả khi tên đó là một giá trị bất kỳ.
   */
  it("nhận đúng tên cookie do Better Auth ($context) khai báo (tên bất kỳ)", async () => {
    const arbitraryCookieName = "__Host-zzz.made_up";
    const auth = makeFakeAuth(arbitraryCookieName);
    const resolve = jest.fn().mockResolvedValue(ACTOR);
    const guard = makeGuard(auth, resolve);
    const { ctx, req } = makeContext({
      cookie: `${arbitraryCookieName}=tok-arbitrary`,
    });

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(resolve).toHaveBeenCalledWith("tok-arbitrary");
    expect(req.user).toEqual(ACTOR);
  });

  /**
   * Cookie mang tiền tố cũ __Secure- phải bị từ chối với 401 UNAUTHORIZED
   * vì kiến trúc one-origin chốt __Host- (DR §2 mục 2).
   */
  it("từ chối cookie mang tên cũ __Secure-better-auth.session_token -> 401", async () => {
    const auth = makeFakeAuth("__Host-better-auth.session_token");
    const resolve = jest.fn().mockResolvedValue(ACTOR);
    const guard = makeGuard(auth, resolve);
    const { ctx } = makeContext({
      cookie: "__Secure-better-auth.session_token=tok-cu-bi-tu-choi",
    });

    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(resolve).not.toHaveBeenCalled();
  });

  /**
   * Cookie tên trần (better-auth.session_token) bị từ chối trên one-origin.
   */
  it("từ chối cookie mang tên trần better-auth.session_token -> 401", async () => {
    const auth = makeFakeAuth("__Host-better-auth.session_token");
    const resolve = jest.fn().mockResolvedValue(ACTOR);
    const guard = makeGuard(auth, resolve);
    const { ctx } = makeContext({
      cookie: `${BETTER_AUTH_SESSION_COOKIE}=tok-tran`,
    });

    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(resolve).not.toHaveBeenCalled();
  });

  /**
   * Fail-closed: khi authCookies.sessionToken vắng mặt trong $context,
   * guard phải ném lỗi trực tiếp thay vì fallback ngầm về tên mặc định.
   */
  it("fail-closed: ném lỗi khi authCookies.sessionToken vắng mặt trong $context", async () => {
    const auth: BetterAuthInstanceLike = {
      $context: Promise.resolve({
        authCookies: {},
      }),
    };
    const resolve = jest.fn().mockResolvedValue(ACTOR);
    const guard = makeGuard(auth, resolve);
    const { ctx } = makeContext({
      cookie: `${BETTER_AUTH_SESSION_COOKIE}=tok-fallback`,
    });

    await expect(guard.canActivate(ctx)).rejects.toThrow(
      /Không thể xác định tên session cookie/,
    );
    expect(resolve).not.toHaveBeenCalled();
  });

  /**
   * Fail-closed: ném lỗi khi $context hoàn toàn không có authCookies.
   */
  it("fail-closed: ném lỗi khi $context hoàn toàn không có authCookies", async () => {
    const auth: BetterAuthInstanceLike = {
      $context: Promise.resolve({}),
    };
    const resolve = jest.fn().mockResolvedValue(ACTOR);
    const guard = makeGuard(auth, resolve);
    const { ctx } = makeContext({
      cookie: "__Host-better-auth.session_token=tok-test",
    });

    await expect(guard.canActivate(ctx)).rejects.toThrow(
      /Không thể xác định tên session cookie/,
    );
    expect(resolve).not.toHaveBeenCalled();
  });

  /**
   * Nhánh `Authorization: Bearer` đã bị XOÁ (review độc lập vòng 7): nó là
   * đường vòng qua chính hạn chế tên cookie — token bị loại ở dạng cookie tên
   * trần vẫn lọt qua header. Spec cũng không cho phép: `08. SPEC-security.md`
   * §3 chốt biên Web là session cookie, §9 ghi Bearer JWT là Out of Scope.
   *
   * Test này là gate: ai thêm lại nhánh Bearer sẽ làm nó đỏ.
   */
  it("Bearer token KHÔNG được chấp nhận -> 401, dù token hợp lệ", async () => {
    const auth = makeFakeAuth("__Host-better-auth.session_token");
    const resolve = jest.fn().mockResolvedValue(ACTOR);
    const guard = makeGuard(auth, resolve);
    const { ctx } = makeContext({
      authorization: "Bearer token-hop-le-nhung-sai-kenh",
    });

    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("không có cookie -> 401", async () => {
    const auth = makeFakeAuth("__Host-better-auth.session_token");
    const guard = makeGuard(auth, jest.fn());
    const { ctx } = makeContext({});

    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("session hết hạn (resolve trả null) -> 401", async () => {
    const auth = makeFakeAuth("__Host-better-auth.session_token");
    const guard = makeGuard(auth, jest.fn().mockResolvedValue(null));
    const { ctx } = makeContext({
      cookie: "__Host-better-auth.session_token=het-han",
    });

    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("route @Public() -> bỏ qua xác thực session, cho phép truy cập", async () => {
    const auth = makeFakeAuth("__Host-better-auth.session_token");
    const resolve = jest.fn();
    const guard = makeGuard(auth, resolve, true);
    const { ctx } = makeContext({});

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(resolve).not.toHaveBeenCalled();
  });
});
