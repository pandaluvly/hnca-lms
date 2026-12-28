/**
 * `/oauth/dang-nhap` — đăng nhập Google trong luồng OAuth cho client MCP.
 *
 * Canh: bấm nút gửi `oauth_query` = nguyên query đã ký (thiếu nó thì đăng nhập xong plugin không
 * biết chạy tiếp `authorize`); query không có chữ ký ⇒ báo lỗi, không gọi mạng.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../../test/kit.js";
import OAuthLoginPage from "./page.js";

const SIGNED_QUERY = "response_type=code&client_id=abc&scope=openid&exp=1&sig=xyz";

function stubFetch(): { calls: { url: string; body: unknown }[] } {
  const calls: { url: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return { calls };
}

test("bấm đăng nhập: gửi provider google kèm nguyên query đã ký", async () => {
  window.history.pushState(null, "", `/oauth/dang-nhap?${SIGNED_QUERY}`);
  const { calls } = stubFetch();
  renderWithRouter(<OAuthLoginPage />);
  assert.equal(calls.length, 0, "chưa bấm thì chưa gọi mạng");
  await userEvent.click(await screen.findByRole("button", { name: /Đăng nhập bằng Google/ }));
  await waitFor(() => assert.equal(calls.length, 1));
  assert.equal(calls[0]!.url, "/api/auth/sign-in/social");
  assert.deepEqual(calls[0]!.body, { provider: "google", callbackURL: "/", oauth_query: SIGNED_QUERY });
  cleanup();
});

test("query không có chữ ký: báo lỗi, không có nút", async () => {
  window.history.pushState(null, "", "/oauth/dang-nhap?client_id=abc");
  const { calls } = stubFetch();
  renderWithRouter(<OAuthLoginPage />);
  await screen.findByText(/Liên kết uỷ quyền không hợp lệ/);
  const the = screen.getByRole("alert");
  assert.match(the.textContent ?? "", /^Yêu cầu không hợp lệ/, "tiêu đề thẻ lỗi nói đúng loại lỗi");
  assert.doesNotMatch(the.textContent ?? "", /Không tải được dữ liệu/);
  assert.ok(screen.queryByRole("button") === null, "query không có chữ ký thì không có gì để bấm");
  assert.deepEqual(calls, []);
  cleanup();
});
