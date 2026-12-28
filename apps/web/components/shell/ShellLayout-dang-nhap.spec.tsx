/**
 * Người chưa đăng nhập mở một trang trong shell (vd link từ thông báo/Zalo) ⇒ sang `/dang-nhap`
 * KÈM `next` là đúng trang đó, để đăng nhập xong quay lại (QA 2026-10-03).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, waitFor } from "@testing-library/react";
import { renderInShell } from "../../test/kit.js";

function stub401() {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ success: false, error: { code: "UNAUTHORIZED", message: "x" } }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
}

test("chưa đăng nhập mở /lop-cua-toi/9 ⇒ /dang-nhap?next=/lop-cua-toi/9", async () => {
  stub401();
  window.history.replaceState(null, "", "/lop-cua-toi/9");
  try {
    let calls!: ReturnType<typeof renderInShell>;
    await act(async () => {
      calls = renderInShell(<p>trang</p>, "/lop-cua-toi/9");
    });
    await waitFor(() => assert.equal(calls.replaced.length, 1));
    assert.equal(calls.replaced[0], `/dang-nhap?next=${encodeURIComponent("/lop-cua-toi/9")}`);
  } finally {
    cleanup();
  }
});

test("chưa đăng nhập: next giữ cả query của trang", async () => {
  stub401();
  window.history.replaceState(null, "", "/thong-bao?loc=chua-doc");
  try {
    let calls!: ReturnType<typeof renderInShell>;
    await act(async () => {
      calls = renderInShell(<p>trang</p>, "/thong-bao", "?loc=chua-doc");
    });
    await waitFor(() => assert.equal(calls.replaced.length, 1));
    assert.equal(calls.replaced[0], `/dang-nhap?next=${encodeURIComponent("/thong-bao?loc=chua-doc")}`);
  } finally {
    cleanup();
  }
});

test("chưa đăng nhập ở / ⇒ /dang-nhap không kèm next", async () => {
  stub401();
  window.history.replaceState(null, "", "/");
  try {
    let calls!: ReturnType<typeof renderInShell>;
    await act(async () => {
      calls = renderInShell(<p>trang</p>, "/");
    });
    await waitFor(() => assert.equal(calls.replaced.length, 1));
    assert.equal(calls.replaced[0], "/dang-nhap");
  } finally {
    cleanup();
  }
});
