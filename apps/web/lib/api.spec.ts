/**
 * Biên lỗi của `lib/api.ts` — CHỈ kiểm phần phân loại mã trạng thái.
 *
 * VÌ SAO CÓ FILE NÀY: ca 403 đã xảy ra thật trên prod 2026-09-08 (tài khoản
 * `super_admin` mở web: `/v1/me` 200 nhưng `/v1/me/enrollments` trả 403 vì
 * `@Roles("student")`). Lúc đó 403 rơi vào nhánh `server` chung nên màn hình
 * hiện "API trả 403." kèm nút **Thử lại** bấm mãi không được.
 *
 * Và ca đó giờ KHÔNG tái hiện được bằng tay nữa — tài khoản đã được cấp role
 * `student`. Một lỗi chỉ tái hiện được một lần thì phải khoá lại bằng test,
 * không phải bằng trí nhớ.
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  ASSISTANT_MESSAGE_TIMEOUT_MS,
  ApiError,
  getMe,
  getMyEnrollments,
  getSessionTranscript,
  isAbortError,
  reportLessonVideoProgress,
  sendAssistantMessage,
  signOut,
  updateMyProfile,
} from "./api.js";

/** Thay `fetch` toàn cục bằng một bản trả đúng status cần thử. */
function stubFetch(status: number, body: unknown = {}) {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

async function kindOf(status: number): Promise<string> {
  const restore = stubFetch(status);
  try {
    await getMe();
    return "(khong nem loi)";
  } catch (err) {
    return err instanceof ApiError ? err.kind : `(khong phai ApiError: ${String(err)})`;
  } finally {
    restore();
  }
}

test("403 -> kind 'forbidden', KHÔNG phải 'server'", async () => {
  const kind = await kindOf(403);
  assert.equal(kind, "forbidden");
  // Khẳng định phủ định là phần có sức phân biệt: nếu ai gỡ nhánh 403 đi thì
  // nó rơi lại vào `server` và test này đỏ. Thiếu dòng dưới, một bản chỉ đổi
  // *chuỗi thông điệp* vẫn xanh.
  assert.notEqual(kind, "server");
});

test("401 -> 'unauthorized' · 404 -> 'not_found' — không bị nhánh 403 nuốt", async () => {
  assert.equal(await kindOf(401), "unauthorized");
  assert.equal(await kindOf(404), "not_found");
});

test("500 vẫn là 'server' — nhánh 403 không được nới rộng ra mọi lỗi", async () => {
  assert.equal(await kindOf(500), "server");
});

test("403 mang thông điệp nói LÝ DO, không phải mã số trần", async () => {
  const restore = stubFetch(403);
  try {
    await getMe();
    assert.fail("phải ném lỗi");
  } catch (err) {
    assert.ok(err instanceof ApiError);
    // Bản cũ ném đúng chuỗi `API trả 403.` — thứ đã hiện ra màn hình cho Panda.
    assert.doesNotMatch(err.message, /API trả 403/);
    assert.match(err.message, /quyền/);
  } finally {
    restore();
  }
});

test("lỗi ghi (requestJson) mang `error.message` của API ở `apiMessage`, `message` vẫn là câu của web; không có thì `null`", async () => {
  const restore = stubFetch(429, { success: false, error: { code: "THU_VIEN_QUA_SO_LAN_GUI", message: "Hôm nay đã gửi đủ 5 bài.", details: null } });
  try {
    await updateMyProfile(null, null);
    assert.fail("phải ném lỗi");
  } catch (err) {
    assert.ok(err instanceof ApiError);
    assert.equal(err.apiMessage, "Hôm nay đã gửi đủ 5 bài.");
    assert.equal(err.message, "API trả 429.");
    assert.equal(err.code, "THU_VIEN_QUA_SO_LAN_GUI");
  } finally {
    restore();
  }
  for (const body of [{}, { error: { code: "X", message: "  " } }, { error: { code: "X", message: 7 } }]) {
    const khac = stubFetch(500, body);
    try {
      await updateMyProfile(null, null);
      assert.fail("phải ném lỗi");
    } catch (err) {
      assert.ok(err instanceof ApiError);
      assert.equal(err.apiMessage, null, `body ${JSON.stringify(body)}`);
    } finally {
      khac();
    }
  }
});

// --- getMyEnrollments: `cohort.delivery_mode` PHẢI là z.enum, không z.string() ---
//
// Review remediation C-T6-rem (finding 2). `delivery_mode` GATE cả một nhánh giao diện
// (`lib/delivery-mode.ts::isSelfPaced`) — giá trị lạ mà `z.string()` chấp nhận sẽ ÂM THẦM rơi về
// nhánh "live" (sai UI: giờ học/phòng họp/recording giả cho một lớp có thể đã đổi mô hình).
// `z.enum(["live", "self_paced"])` biến ca đó thành lỗi "shape" HIỆN RA MÀN HÌNH (`ErrorState`),
// đúng con đường có sẵn của `request()` (`lib/api.ts`), không phải một nhánh mới.

function stubEnrollments(deliveryMode: string) {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        success: true,
        next_cursor: null,
        data: [
          {
            id: 1,
            status: "active",
            enrolled_at: "2026-09-01T00:00:00.000Z",
            activated_at: null,
            cohort: {
              id: 12,
              code: "K01",
              title: "K01",
              status: "active",
              delivery_mode: deliveryMode,
              start_date: "2026-09-01",
              timezone: "Asia/Ho_Chi_Minh",
              course: { id: 1, slug: "s", title: "t" },
            },
            progress: { lessons_total: 1, lessons_completed: 0, assignments_total: 0, assignments_passed: 0 },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

test("getMyEnrollments: delivery_mode giá trị LẠ -> ApiError kind 'shape' (KHÔNG âm thầm coi là 'live')", async () => {
  const restore = stubEnrollments("mot_gia_tri_moi_chua_biet");
  try {
    await getMyEnrollments();
    assert.fail("phải ném ApiError('shape'), không được trả dữ liệu");
  } catch (err) {
    assert.ok(err instanceof ApiError, `phải là ApiError, nhận: ${String(err)}`);
    assert.equal((err as ApiError).kind, "shape");
  } finally {
    restore();
  }
});

test("getMyEnrollments: delivery_mode = 'live' -> đọc được bình thường, không ném lỗi", async () => {
  const restore = stubEnrollments("live");
  try {
    const rows = await getMyEnrollments();
    assert.equal(rows[0]?.cohort.delivery_mode, "live");
  } finally {
    restore();
  }
});

test("getMyEnrollments: delivery_mode = 'self_paced' -> đọc được bình thường, không ném lỗi", async () => {
  const restore = stubEnrollments("self_paced");
  try {
    const rows = await getMyEnrollments();
    assert.equal(rows[0]?.cohort.delivery_mode, "self_paced");
  } finally {
    restore();
  }
});

// --- signOut: LỐI THOÁT của màn 403, nên phải canh chặt hơn cả nhánh 403 ---
//
// Review độc lập 2026-09-08 bắt đúng chỗ này: bản đầu `signOut()` chỉ
// `await fetch(...)` rồi thôi, nên nó **resolve kể cả khi máy chủ trả 4xx/5xx**.
// Chỗ gọi liền `router.replace("/dang-nhap")` ⇒ đưa người dùng tới trang đăng
// nhập trong khi PHIÊN VẪN CÒN — trang đó thấy có phiên lại đá về, thành vòng
// lặp im lặng. Ba test dưới khoá đúng ba nhánh: thành công, non-2xx, mạng hỏng.

test("signOut: 200 -> resolve (điều hướng được phép xảy ra)", async () => {
  const restore = stubFetch(200);
  try {
    await signOut();
  } finally {
    restore();
  }
});

test("signOut: 500 -> NÉM, không được lặng lẽ coi như đã đăng xuất", async () => {
  const restore = stubFetch(500);
  try {
    await signOut();
    assert.fail("phải ném lỗi — resolve ở đây nghĩa là điều hướng khi phiên còn sống");
  } catch (err) {
    assert.ok(err instanceof ApiError);
    assert.equal(err.status, 500);
  } finally {
    restore();
  }
});

test("signOut: mạng hỏng -> NÉM ApiError('network'), không rơi ra ngoài dạng lỗi lạ", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (() => Promise.reject(new Error("mạng đứt"))) as unknown as typeof fetch;
  try {
    await signOut();
    assert.fail("phải ném lỗi");
  } catch (err) {
    assert.ok(err instanceof ApiError);
    assert.equal(err.kind, "network");
  } finally {
    globalThis.fetch = original;
  }
});

test("P2-10: sendAssistantMessage gửi đúng body { message } tới relative URL", async () => {
  const original = globalThis.fetch;
  let requestedUrl = "";
  let requestedInit: RequestInit | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestedUrl = String(input);
    requestedInit = init;
    return new Response(JSON.stringify({ success: true, data: { reply: "Đã nhận", proposed_action: null } }), {
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const response = await sendAssistantMessage("Tôi cần giúp");
    assert.equal(response.reply, "Đã nhận");
    assert.equal(requestedUrl, "/v1/me/assistant/messages");
    assert.equal(requestedUrl.startsWith("http"), false, "API phải là relative URL để giữ cookie same-origin");
    assert.equal(requestedInit?.body instanceof FormData, false, "không có tệp thì phải giữ JSON cũ");
    assert.deepEqual(JSON.parse(String(requestedInit?.body)), { message: "Tôi cần giúp" });
    assert.equal(new Headers(requestedInit?.headers).get("Content-Type"), "application/json");
    assert.ok(requestedInit?.signal instanceof AbortSignal, "assistant request must have its own timeout signal");
    assert.ok(ASSISTANT_MESSAGE_TIMEOUT_MS > 55_000);
    assert.equal(ASSISTANT_MESSAGE_TIMEOUT_MS, 60_000);
  } finally {
    globalThis.fetch = original;
  }
});

test("sendAssistantMessage: có tệp thì gửi multipart, không tự đặt Content-Type", async () => {
  const original = globalThis.fetch;
  let requestedInit: RequestInit | undefined;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    requestedInit = init;
    return new Response(JSON.stringify({ success: true, data: { reply: "Đã nhận", proposed_action: null } }), {
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const file = new File(["ảnh"], "de-bai.png", { type: "image/png" });
    await sendAssistantMessage("Đọc giúp em", { file });
    assert.ok(requestedInit?.body instanceof FormData, "có file phải là multipart FormData");
    const form = requestedInit?.body as FormData;
    assert.equal(form.get("message"), "Đọc giúp em");
    assert.equal(form.get("file"), file);
    assert.equal(new Headers(requestedInit?.headers).has("Content-Type"), false, "browser phải tự gắn boundary multipart");
  } finally {
    globalThis.fetch = original;
  }
});

test("sendAssistantMessage: caller signal đã bị huỷ ⇒ request nhận signal bị huỷ ngay", async () => {
  const original = globalThis.fetch;
  const caller = new AbortController();
  caller.abort();
  let signalAbortedAtFetch: boolean | undefined;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    signalAbortedAtFetch = (init?.signal as AbortSignal | undefined)?.aborted;
    throw new DOMException("caller already cancelled", "AbortError");
  }) as typeof fetch;
  try {
    await assert.rejects(sendAssistantMessage("Tôi cần giúp", { signal: caller.signal }), (err: unknown) => isAbortError(err));
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(signalAbortedAtFetch, true);
});

test("reportLessonVideoProgress gửi body strict snake_case tới route cohort tường minh", async () => {
  const original = globalThis.fetch;
  let requestedUrl = "";
  let requestedInit: RequestInit | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestedUrl = String(input);
    requestedInit = init;
    return new Response(
      JSON.stringify({
        success: true,
        data: { status: "in_progress", video_percent: 42, completed_at: null },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    const progress = await reportLessonVideoProgress(77, 123, { video_position_sec: 84, video_percent: 42 });
    assert.equal(progress.status, "in_progress");
    assert.equal(requestedUrl, "/v1/me/cohorts/77/lessons/123/progress");
    assert.equal(requestedUrl.startsWith("http"), false);
    assert.deepEqual(JSON.parse(String(requestedInit?.body)), { video_position_sec: 84, video_percent: 42 });
    assert.equal(new Headers(requestedInit?.headers).get("Content-Type"), "application/json");
  } finally {
    globalThis.fetch = original;
  }
});

// --- getSessionTranscript: adapter thật của <track> + khung chữ (T9b) ---
//
// Mọi spec component tiêm `fetchTranscript`, nên adapter trả chuỗi rỗng hay xử sai mã HTTP vẫn xanh ở đó trong khi
// production mất track lẫn khung chữ. Các test dưới đi qua `fetch` toàn cục như `request()` và `signOut()`.

const VTT_MAU = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<v Cô Hạnh>Chào cả lớp.\n";

/** Thay `fetch` toàn cục, ghi lại lời gọi; trả `Response` do `tao` dựng. */
function stubTranscriptFetch(tao: () => Response) {
  const original = globalThis.fetch;
  const lanGoi: { url: string; init: RequestInit | undefined }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    lanGoi.push({ url: String(input), init });
    return tao();
  }) as typeof fetch;
  return {
    lanGoi,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

async function loiCuaTranscript(tao: () => Response): Promise<ApiError> {
  const stub = stubTranscriptFetch(tao);
  try {
    await getSessionTranscript(77, 1);
  } catch (err) {
    assert.ok(err instanceof ApiError, `phải là ApiError, nhận: ${String(err)}`);
    return err;
  } finally {
    stub.restore();
  }
  assert.fail("phải ném lỗi");
}

test("getSessionTranscript: 200 trả đúng nguyên văn VTT, gọi đúng URL tương đối kèm part, cùng origin", async () => {
  const stub = stubTranscriptFetch(
    () => new Response(VTT_MAU, { status: 200, headers: { "Content-Type": "text/vtt; charset=utf-8" } }),
  );
  try {
    const vtt = await getSessionTranscript(77, 2);
    assert.equal(vtt, VTT_MAU);
    assert.equal(stub.lanGoi.length, 1);
    assert.equal(stub.lanGoi[0]?.url, "/v1/me/cohort-sessions/77/transcript?part=2");
    assert.equal(stub.lanGoi[0]?.url.startsWith("http"), false, "relative URL để trình duyệt tự gửi cookie same-origin");
    const init = stub.lanGoi[0]?.init;
    assert.equal(init?.credentials, undefined, "không ép credentials: same-origin đã tự gửi cookie như request()");
    assert.equal(new Headers(init?.headers).get("Accept"), "text/vtt");
    assert.equal(init?.cache, "no-store");
  } finally {
    stub.restore();
  }
});

test("getSessionTranscript: part khác nhau ⇒ URL khác nhau (part=1 và part=3)", async () => {
  const stub = stubTranscriptFetch(() => new Response(VTT_MAU, { status: 200 }));
  try {
    await getSessionTranscript(5, 1);
    await getSessionTranscript(5, 3);
    assert.deepEqual(
      stub.lanGoi.map((l) => l.url),
      ["/v1/me/cohort-sessions/5/transcript?part=1", "/v1/me/cohort-sessions/5/transcript?part=3"],
    );
  } finally {
    stub.restore();
  }
});

test("getSessionTranscript: 404 TRANSCRIPT_NOT_READY ⇒ ApiError not_found (component hiểu là 'chưa có chữ')", async () => {
  const err = await loiCuaTranscript(
    () =>
      new Response(JSON.stringify({ success: false, error: { code: "TRANSCRIPT_NOT_READY", message: "Chưa có chữ." } }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      }),
  );
  assert.equal(err.status, 404);
  assert.equal(err.kind, "not_found");
});

test("getSessionTranscript: 403 ⇒ forbidden · 401 ⇒ unauthorized · 5xx ⇒ server, mỗi mã đúng một nhánh", async () => {
  assert.equal((await loiCuaTranscript(() => new Response("{}", { status: 403 }))).kind, "forbidden");
  assert.equal((await loiCuaTranscript(() => new Response("{}", { status: 401 }))).kind, "unauthorized");
  const e500 = await loiCuaTranscript(() => new Response("lỗi", { status: 500 }));
  assert.equal(e500.kind, "server");
  assert.equal(e500.status, 500);
  assert.equal((await loiCuaTranscript(() => new Response("lỗi", { status: 502 }))).kind, "server");
});

test("getSessionTranscript: mạng hỏng ⇒ ApiError network, không rơi ra dạng lỗi lạ", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (() => Promise.reject(new Error("mạng đứt"))) as unknown as typeof fetch;
  try {
    await getSessionTranscript(77, 1);
    assert.fail("phải ném lỗi");
  } catch (err) {
    assert.ok(err instanceof ApiError);
    assert.equal(err.kind, "network");
  } finally {
    globalThis.fetch = original;
  }
});
