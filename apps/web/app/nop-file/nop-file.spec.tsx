/**
 * `/nop-file?t=` — trang tải file bài làm cho link của tool MCP `create_submission_upload_link`.
 *
 * Canh: token đi trong BODY của hai route `/v1/me/upload-links/*`, không trên URL; chưa đăng nhập ⇒
 * sang `/dang-nhap?next=` mang nguyên URL; link hỏng ⇒ không có ô chọn file; file sai loại bị chặn
 * trước khi gọi mạng; chỉ báo "đã tải lên" khi PUT lên kho lưu trữ thành công; trang không nộp bài.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import NopFilePage from "./page.js";

const TOKEN = "A".repeat(43);
const UPLOAD_URL = "https://r2.example.test/put/btvn/1/2/3/u.pdf?sig=1";
const INFO = {
  success: true,
  data: {
    assignment: { id: "7", title: "Bài tập tuần 1" },
    cohort: { id: "3", code: "K01", title: "Hưng nghiệp cùng AI K01" },
    expires_at: "2099-01-01T00:30:00.000Z",
  },
};

type Call = { url: string; method: string; body: unknown };

function stubFetch(routes: Record<string, () => Response>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const raw = init?.body;
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: typeof raw === "string" ? JSON.parse(raw) : raw,
    });
    const route = routes[url];
    if (!route) throw new Error(`fetch không mong đợi: ${url}`);
    return route();
  }) as typeof fetch;
  return calls;
}

const json = (status: number, body: unknown) => () =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const pdf = () => new File(["%PDF-1.4"], "bai.pdf", { type: "application/pdf" });

test("thiếu `t`: báo lỗi, không gọi mạng, không có ô chọn file", async () => {
  window.history.pushState(null, "", "/nop-file");
  const calls = stubFetch({});
  renderWithRouter(<NopFilePage />);
  await screen.findByText(/Link tải file thiếu mã/);
  const the = screen.getByRole("alert");
  assert.match(the.textContent ?? "", /^Link thiếu mã/, "tiêu đề thẻ lỗi nói đúng loại lỗi");
  assert.doesNotMatch(the.textContent ?? "", /Không tải được dữ liệu/);
  assert.deepEqual(calls, []);
  assert.ok(screen.queryByLabelText(/Chọn file bài làm/) === null, "link hỏng thì không có ô chọn file");
  cleanup();
});

test("chưa đăng nhập: sang /dang-nhap?next= mang nguyên URL", async () => {
  window.history.pushState(null, "", `/nop-file?t=${TOKEN}`);
  const calls = stubFetch({ "/v1/me/upload-links/inspect": json(401, { error: { code: "UNAUTHORIZED" } }) });
  const router = renderWithRouter(<NopFilePage />);
  await waitFor(() => assert.equal(router.replaced.length, 1));
  assert.equal(router.replaced[0], `/dang-nhap?next=${encodeURIComponent(`/nop-file?t=${TOKEN}`)}`);
  assert.deepEqual(calls[0], { url: "/v1/me/upload-links/inspect", method: "POST", body: { token: TOKEN } });
  cleanup();
});

test("link hết hạn / đã dùng / của người khác: báo cần link mới, không có ô chọn file", async () => {
  window.history.pushState(null, "", `/nop-file?t=${TOKEN}`);
  stubFetch({ "/v1/me/upload-links/inspect": json(400, { error: { code: "INVALID_OR_EXPIRED_TOKEN" } }) });
  renderWithRouter(<NopFilePage />);
  await screen.findByText(/Link tải file không còn dùng được/);
  const the = screen.getByRole("alert");
  assert.match(the.textContent ?? "", /^Link không còn dùng được/, "tiêu đề thẻ lỗi nói đúng loại lỗi");
  assert.doesNotMatch(the.textContent ?? "", /Không tải được dữ liệu/);
  assert.ok(screen.queryByLabelText(/Chọn file bài làm/) === null, "link hỏng thì không có ô chọn file");
  cleanup();
});

test("tải lên thành công: xin vé bằng token trong body, PUT đúng file, báo bài CHƯA nộp", async () => {
  window.history.pushState(null, "", `/nop-file?t=${TOKEN}`);
  const calls = stubFetch({
    "/v1/me/upload-links/inspect": json(200, INFO),
    "/v1/me/upload-links/upload-intents": json(201, {
      success: true,
      data: { upload_id: "11111111-1111-4111-8111-111111111111", upload_url: UPLOAD_URL, expires_at: "2099-01-01T00:15:00.000Z" },
    }),
    [UPLOAD_URL]: () => new Response(null, { status: 200 }),
  });
  renderWithRouter(<NopFilePage />);
  await screen.findByText("Bài tập tuần 1");
  const file = pdf();
  await userEvent.upload(screen.getByLabelText(/Chọn file bài làm/), file);
  await userEvent.click(screen.getByRole("button", { name: "Tải lên" }));
  await screen.findByText(/Đã tải lên bai\.pdf/);
  assert.match(screen.getByRole("status").textContent ?? "", /CHƯA được nộp/);

  assert.deepEqual(
    calls.map((c) => [c.method, c.url]),
    [
      ["POST", "/v1/me/upload-links/inspect"],
      ["POST", "/v1/me/upload-links/upload-intents"],
      ["PUT", UPLOAD_URL],
    ],
  );
  assert.deepEqual(calls[1]!.body, {
    token: TOKEN,
    file_name: "bai.pdf",
    mime_type: "application/pdf",
    size_bytes: file.size,
  });
  assert.equal(calls[2]!.body, file);
  assert.ok(!calls.some((c) => c.url.includes("/submissions")), "trang không tự nộp bài");
  cleanup();
});

test("ảnh HEIC có File.type rỗng: xin vé với image/heic suy từ đuôi, vẫn PUT đúng file", async () => {
  window.history.pushState(null, "", `/nop-file?t=${TOKEN}`);
  const calls = stubFetch({
    "/v1/me/upload-links/inspect": json(200, INFO),
    "/v1/me/upload-links/upload-intents": json(201, {
      success: true,
      data: { upload_id: "11111111-1111-4111-8111-111111111111", upload_url: UPLOAD_URL, expires_at: "2099-01-01T00:15:00.000Z" },
    }),
    [UPLOAD_URL]: () => new Response(null, { status: 200 }),
  });
  renderWithRouter(<NopFilePage />);
  await screen.findByText("Bài tập tuần 1");
  const input = screen.getByLabelText(/Chọn file bài làm/) as HTMLInputElement;
  assert.ok(input.accept.split(",").includes(".heic"));
  const heic = new File(["heic"], "IMG_0001.HEIC", { type: "" });
  await userEvent.upload(input, heic);
  await userEvent.click(screen.getByRole("button", { name: "Tải lên" }));
  await screen.findByText(/Đã tải lên IMG_0001\.HEIC/);
  assert.deepEqual(calls[1]!.body, { token: TOKEN, file_name: "IMG_0001.HEIC", mime_type: "image/heic", size_bytes: heic.size });
  assert.equal(calls[2]!.body, heic);
  cleanup();
});

test("file sai loại: chặn trước khi gọi mạng", async () => {
  window.history.pushState(null, "", `/nop-file?t=${TOKEN}`);
  const calls = stubFetch({ "/v1/me/upload-links/inspect": json(200, INFO) });
  renderWithRouter(<NopFilePage />);
  await screen.findByText("Bài tập tuần 1");
  const input = screen.getByLabelText(/Chọn file bài làm/);
  await userEvent.upload(input, new File(["MZ"], "virus.exe", { type: "application/x-msdownload" }), { applyAccept: false });
  await userEvent.click(screen.getByRole("button", { name: "Tải lên" }));
  await screen.findByText(/Định dạng file này chưa được hỗ trợ/);
  assert.deepEqual(calls.map((c) => c.url), ["/v1/me/upload-links/inspect"]);
  cleanup();
});

test("máy chủ từ chối (hết lượt nộp): hiện lý do, vẫn chọn lại được file", async () => {
  window.history.pushState(null, "", `/nop-file?t=${TOKEN}`);
  stubFetch({
    "/v1/me/upload-links/inspect": json(200, INFO),
    "/v1/me/upload-links/upload-intents": json(409, { error: { code: "MAX_ATTEMPTS_REACHED" } }),
  });
  renderWithRouter(<NopFilePage />);
  await screen.findByText("Bài tập tuần 1");
  await userEvent.upload(screen.getByLabelText(/Chọn file bài làm/), pdf());
  await userEvent.click(screen.getByRole("button", { name: "Tải lên" }));
  await screen.findByText(/Đã dùng hết số lần nộp/);
  assert.ok(screen.getByLabelText(/Chọn file bài làm/));
  cleanup();
});

test("PUT lên kho lưu trữ hỏng: không báo thành công, thử lại PUT đúng URL cũ", async () => {
  window.history.pushState(null, "", `/nop-file?t=${TOKEN}`);
  let putStatus = 500;
  const calls = stubFetch({
    "/v1/me/upload-links/inspect": json(200, INFO),
    "/v1/me/upload-links/upload-intents": json(201, {
      success: true,
      data: { upload_id: "11111111-1111-4111-8111-111111111111", upload_url: UPLOAD_URL, expires_at: "2099-01-01T00:15:00.000Z" },
    }),
    [UPLOAD_URL]: () => new Response(null, { status: putStatus }),
  });
  renderWithRouter(<NopFilePage />);
  await screen.findByText("Bài tập tuần 1");
  await userEvent.upload(screen.getByLabelText(/Chọn file bài làm/), pdf());
  await userEvent.click(screen.getByRole("button", { name: "Tải lên" }));
  await screen.findByText(/Tải file lên kho lưu trữ không thành công/);
  assert.ok(screen.queryByText(/Đã tải lên/) === null, "PUT hỏng thì không được báo đã tải lên");

  putStatus = 200;
  await userEvent.click(screen.getByRole("button", { name: /Thử lại/ }));
  await screen.findByText(/Đã tải lên bai\.pdf/);
  assert.deepEqual(
    calls.filter((c) => c.url === "/v1/me/upload-links/upload-intents").length,
    1,
    "thử lại chỉ PUT lại, không đổi link lần nữa",
  );
  assert.equal(calls.filter((c) => c.url === UPLOAD_URL).length, 2);
  cleanup();
});
