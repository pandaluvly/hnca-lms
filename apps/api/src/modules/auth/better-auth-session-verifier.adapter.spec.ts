import { BetterAuthSessionVerifierAdapter } from "./better-auth-session-verifier.adapter";
import type { HncaAuth } from "./auth.config";

/**
 * Hợp đồng MỘT nguồn sự thật cho tên cookie session (DR-auth-one-origin §2.4):
 * adapter phải HỎI Better Auth, và khi hỏi không ra thì fail-closed — KHÔNG
 * được lặng lẽ rơi về `better-auth.session_token`. Fallback ngầm chính là
 * nguồn sự thật thứ hai trá hình.
 */
describe("BetterAuthSessionVerifierAdapter — tên cookie session", () => {
  function makeAdapter(context: unknown, getSession = jest.fn()) {
    const auth = {
      $context: Promise.resolve(context),
      api: { getSession },
    } as unknown as HncaAuth;
    return { adapter: new BetterAuthSessionVerifierAdapter(auth), getSession };
  }

  it("gửi ĐÚNG tên cookie mà Better Auth khai báo", async () => {
    const getSession = jest.fn().mockResolvedValue(null);
    const { adapter } = makeAdapter(
      { authCookies: { sessionToken: { name: "__Host-better-auth.session_token" } } },
      getSession,
    );

    await adapter.verifySession("tok-abc");

    const headers = getSession.mock.calls[0][0].headers as Headers;
    expect(headers.get("cookie")).toBe("__Host-better-auth.session_token=tok-abc");
  });

  it("fail-closed: ném lỗi khi authCookies.sessionToken vắng mặt (không fallback tên trần)", async () => {
    const getSession = jest.fn().mockResolvedValue(null);
    const { adapter } = makeAdapter({ authCookies: {} }, getSession);

    await expect(adapter.verifySession("tok-abc")).rejects.toThrow(
      /Không thể xác định tên session cookie/,
    );
    expect(getSession).not.toHaveBeenCalled();
  });

  it("fail-closed: ném lỗi khi $context hoàn toàn không có authCookies", async () => {
    const getSession = jest.fn().mockResolvedValue(null);
    const { adapter } = makeAdapter({}, getSession);

    await expect(adapter.verifySession("tok-abc")).rejects.toThrow(
      /Không thể xác định tên session cookie/,
    );
    expect(getSession).not.toHaveBeenCalled();
  });
});
