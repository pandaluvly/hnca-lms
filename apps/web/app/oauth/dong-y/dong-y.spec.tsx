/**
 * `/oauth/dong-y` — trang đồng ý OAuth cho client MCP.
 *
 * Canh: (1) mount chỉ đọc tên client, KHÔNG gửi đồng ý; (2) bấm "Đồng ý" gửi ĐÚNG query đã ký
 * nguyên văn; (3) trang hiện máy chủ nhận mã lấy từ `redirect_uri`, không lấy từ tên client tự
 * khai; (4) thiếu chữ ký ⇒ báo lỗi, không có nút.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../../test/kit.js";
import OAuthConsentPage from "./page.js";

const SIGNED_QUERY =
  "response_type=code&client_id=abc&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback" +
  "&scope=openid+offline_access&state=s&exp=1&sig=xyz";

type Call = { url: string; method: string; body: unknown };

function stubFetch(): { calls: Call[] } {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    const body = url.includes("/oauth2/public-client")
      ? { client_id: "abc", client_name: "Claude" }
      : { redirect: true, url: "https://claude.ai/api/mcp/auth_callback?code=c" };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls };
}

test("mount: hiện tên client và máy chủ nhận mã, chưa gửi đồng ý", async () => {
  window.history.pushState(null, "", `/oauth/dong-y?${SIGNED_QUERY}`);
  const { calls } = stubFetch();
  renderWithRouter(<OAuthConsentPage />);
  await screen.findByText("Claude");
  assert.ok(screen.getByText("claude.ai"));
  assert.deepEqual(
    calls.map((call) => call.method),
    ["GET"],
    "lúc mount chỉ được đọc tên client",
  );
  cleanup();
});

test("redirect_uri scheme riêng (không có host): hiện scheme làm nơi nhận mã, không để trống", async () => {
  const query = SIGNED_QUERY.replace(
    "redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback",
    "redirect_uri=com.evil.app%3A%2Fcb",
  );
  window.history.pushState(null, "", `/oauth/dong-y?${query}`);
  stubFetch();
  renderWithRouter(<OAuthConsentPage />);
  await screen.findByText("Claude");
  assert.ok(screen.getByText("com.evil.app"));
  cleanup();
});

test("bấm Đồng ý: POST consent với nguyên query đã ký", async () => {
  window.history.pushState(null, "", `/oauth/dong-y?${SIGNED_QUERY}`);
  const { calls } = stubFetch();
  renderWithRouter(<OAuthConsentPage />);
  await userEvent.click(await screen.findByRole("button", { name: "Đồng ý" }));
  await waitFor(() => assert.ok(calls.some((call) => call.method === "POST")));
  const post = calls.find((call) => call.method === "POST")!;
  assert.equal(post.url, "/api/auth/oauth2/consent");
  assert.deepEqual(post.body, { accept: true, oauth_query: SIGNED_QUERY });
  cleanup();
});

test("bấm Từ chối: POST consent với accept=false", async () => {
  window.history.pushState(null, "", `/oauth/dong-y?${SIGNED_QUERY}`);
  const { calls } = stubFetch();
  renderWithRouter(<OAuthConsentPage />);
  await userEvent.click(await screen.findByRole("button", { name: "Từ chối" }));
  await waitFor(() => assert.ok(calls.some((call) => call.method === "POST")));
  assert.deepEqual(calls.find((call) => call.method === "POST")!.body, { accept: false, oauth_query: SIGNED_QUERY });
  cleanup();
});

test("thiếu chữ ký: báo lỗi, không có nút, không gọi mạng", async () => {
  window.history.pushState(null, "", "/oauth/dong-y?client_id=abc&redirect_uri=https%3A%2F%2Fevil.test%2Fcb");
  const { calls } = stubFetch();
  renderWithRouter(<OAuthConsentPage />);
  await screen.findByText(/Yêu cầu kết nối không hợp lệ/);
  const the = screen.getByRole("alert");
  assert.match(the.textContent ?? "", /^Yêu cầu không hợp lệ/, "tiêu đề thẻ lỗi nói đúng loại lỗi");
  assert.doesNotMatch(the.textContent ?? "", /Không tải được dữ liệu/);
  assert.ok(screen.queryByRole("button", { name: "Đồng ý" }) === null, "thiếu chữ ký thì không được có nút đồng ý");
  assert.deepEqual(calls, []);
  cleanup();
});
