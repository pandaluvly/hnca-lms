import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ZoomApiError } from "./errors.js";
import { ZoomClient } from "./zoom-client.js";

interface Call {
  readonly url: URL;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

type Responder = (call: Call, index: number) => Response | Promise<Response>;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function tokenResponse(token: string, expiresIn = 3600): Response {
  return json(200, { access_token: token, token_type: "bearer", expires_in: expiresIn });
}

function harness(responder: Responder, clock: { now: number } = { now: 1_000_000 }) {
  const calls: Call[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call: Call = {
      url: new URL(String(input)),
      method: init?.method ?? "GET",
      headers,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return responder(call, calls.length - 1);
  };
  const client = new ZoomClient({
    accountId: "acc-1",
    clientId: "cid",
    clientSecret: "secret",
    fetchFn,
    now: () => clock.now,
  });
  const tokenCalls = () => calls.filter((c) => c.url.hostname === "zoom.us");
  const apiCalls = () => calls.filter((c) => c.url.hostname === "api.zoom.us");
  return { client, calls, tokenCalls, apiCalls, clock };
}

const MEETING_BODY = {
  id: 81234567890,
  uuid: "uuid-1",
  topic: "Buổi 1",
  start_time: "2026-10-20T01:00:00Z",
  duration: 90,
  join_url: "https://zoom.us/j/81234567890",
  password: "p4ss",
  start_url: "https://zoom.us/s/81234567890?zak=SECRET",
};

describe("ZoomClient — token", () => {
  it("lấy token bằng Basic client_id:client_secret với grant account_credentials", async () => {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok-1") : json(200, MEETING_BODY)));
    await h.client.getMeeting("81234567890");
    const [tokenCall] = h.tokenCalls();
    assert.equal(tokenCall!.method, "POST");
    assert.equal(tokenCall!.url.pathname, "/oauth/token");
    assert.equal(tokenCall!.url.searchParams.get("grant_type"), "account_credentials");
    assert.equal(tokenCall!.url.searchParams.get("account_id"), "acc-1");
    assert.equal(tokenCall!.headers.Authorization, `Basic ${Buffer.from("cid:secret").toString("base64")}`);
    assert.equal(h.apiCalls()[0]!.headers.Authorization, "Bearer tok-1");
  });

  it("nhiều lời gọi đồng thời lúc chưa có token chỉ lấy token MỘT lần", async () => {
    const h = harness(async (call) => {
      if (call.url.hostname === "zoom.us") {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return tokenResponse("tok-1");
      }
      return json(200, MEETING_BODY);
    });
    await Promise.all([1, 2, 3, 4, 5].map(() => h.client.getMeeting("81234567890")));
    assert.equal(h.tokenCalls().length, 1);
    assert.equal(h.apiCalls().length, 5);
  });

  it("dùng lại token trong cache; hết hạn trừ 5 phút thì lấy lại", async () => {
    let issued = 0;
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse(`tok-${++issued}`, 3600) : json(200, MEETING_BODY)));
    await h.client.getMeeting("1");
    h.clock.now += 3600_000 - 5 * 60_000 - 1;
    await h.client.getMeeting("1");
    assert.equal(h.tokenCalls().length, 1);
    h.clock.now += 2;
    await h.client.getMeeting("1");
    assert.equal(h.tokenCalls().length, 2);
    assert.equal(h.apiCalls()[2]!.headers.Authorization, "Bearer tok-2");
  });

  it("nhiều lời gọi hết hạn cùng lúc vẫn chỉ lấy lại token một lần", async () => {
    let issued = 0;
    const h = harness(async (call) => {
      if (call.url.hostname === "zoom.us") {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return tokenResponse(`tok-${++issued}`, 3600);
      }
      return json(200, MEETING_BODY);
    });
    await h.client.getMeeting("1");
    h.clock.now += 3600_000;
    await Promise.all([1, 2, 3].map(() => h.client.getMeeting("1")));
    assert.equal(h.tokenCalls().length, 2);
  });

  it("401 từ API: bỏ cache, lấy token mới đúng một lần rồi thử lại đúng một lần", async () => {
    let issued = 0;
    const h = harness((call) => {
      if (call.url.hostname === "zoom.us") return tokenResponse(`tok-${++issued}`);
      return call.headers.Authorization === "Bearer tok-1" ? json(401, { code: 124, message: "Invalid access token." }) : json(200, MEETING_BODY);
    });
    const meeting = await h.client.getMeeting("81234567890");
    assert.equal(meeting.id, "81234567890");
    assert.equal(h.tokenCalls().length, 2);
    assert.equal(h.apiCalls().length, 2);
  });

  it("401 hai lần liên tiếp: ném lỗi terminal, không lặp vô hạn", async () => {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(401, { code: 124, message: "x" })));
    await assert.rejects(h.client.getMeeting("1"), (error: unknown) => {
      assert.ok(error instanceof ZoomApiError);
      assert.equal(error.kind, "terminal");
      assert.equal(error.status, 401);
      return true;
    });
    assert.equal(h.apiCalls().length, 2);
    assert.equal(h.tokenCalls().length, 2);
  });

  it("nhiều lời gọi cùng nhận 401 chỉ làm một lần lấy token mới", async () => {
    let issued = 0;
    const h = harness(async (call) => {
      if (call.url.hostname === "zoom.us") {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return tokenResponse(`tok-${++issued}`);
      }
      return call.headers.Authorization === "Bearer tok-1" ? json(401, { code: 124 }) : json(200, MEETING_BODY);
    });
    await h.client.getMeeting("1");
    await Promise.all([1, 2, 3].map(() => h.client.getMeeting("1")));
    assert.equal(h.tokenCalls().length, 2);
  });

  it("endpoint token từ chối thông tin đăng nhập: lỗi terminal", async () => {
    const h = harness(() => json(400, { reason: "Invalid client_id or client_secret", error: "invalid_client" }));
    await assert.rejects(h.client.getMeeting("1"), (error: unknown) => {
      assert.ok(error instanceof ZoomApiError);
      assert.equal(error.kind, "terminal");
      assert.equal(error.status, 400);
      assert.doesNotMatch(error.message, /Invalid client/);
      return true;
    });
  });
});

describe("ZoomClient — meeting", () => {
  it("createMeeting gửi đúng thiết lập và trả bản đọc lại không có start_url", async () => {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(201, MEETING_BODY)));
    const meeting = await h.client.createMeeting("host@x/1", {
      topic: "Buổi 1",
      startTime: new Date("2026-10-20T01:00:00.000Z"),
      durationMinutes: 90,
    });
    const call = h.apiCalls()[0]!;
    assert.equal(call.method, "POST");
    assert.equal(call.url.pathname, "/v2/users/host%40x%2F1/meetings");
    assert.deepEqual(call.body, {
      topic: "Buổi 1",
      type: 2,
      start_time: "2026-10-20T01:00:00Z",
      duration: 90,
      timezone: "Asia/Ho_Chi_Minh",
      settings: {
        approval_type: 0,
        registration_type: 1,
        waiting_room: true,
        join_before_host: false,
        auto_recording: "cloud",
        registrants_email_notification: false,
        registrants_confirmation_email: false,
        meeting_authentication: false,
        allow_multiple_devices: false,
      },
    });
    assert.equal(meeting.id, "81234567890");
    assert.equal(meeting.uuid, "uuid-1");
    assert.equal(meeting.joinUrl, "https://zoom.us/j/81234567890");
    assert.equal(meeting.password, "p4ss");
    assert.ok(!JSON.stringify(meeting).includes("SECRET"), "start_url (zak) không được lọt ra khỏi client");
  });

  it("updateMeeting PATCH chỉ các trường được truyền", async () => {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : new Response(null, { status: 204 })));
    await h.client.updateMeeting("81234567890", { startTime: new Date("2026-10-21T02:30:00.000Z"), durationMinutes: 120 });
    const call = h.apiCalls()[0]!;
    assert.equal(call.method, "PATCH");
    assert.equal(call.url.pathname, "/v2/meetings/81234567890");
    assert.deepEqual(call.body, { timezone: "Asia/Ho_Chi_Minh", start_time: "2026-10-21T02:30:00Z", duration: 120 });
  });

  it("deleteMeeting: 204 → true, 404 → false (coi như đã xoá), lỗi khác vẫn ném", async () => {
    const status = { value: 204 };
    const h = harness((call) =>
      call.url.hostname === "zoom.us"
        ? tokenResponse("tok")
        : status.value === 204
          ? new Response(null, { status: 204 })
          : json(status.value, { code: 3001, message: "Meeting does not exist" }),
    );
    assert.equal(await h.client.deleteMeeting("1"), true);
    status.value = 404;
    assert.equal(await h.client.deleteMeeting("1"), false);
    status.value = 400;
    await assert.rejects(h.client.deleteMeeting("1"), (error: unknown) => error instanceof ZoomApiError && error.kind === "terminal");
  });
});

describe("ZoomClient — phân loại lỗi", () => {
  async function failWith(response: Response | (() => Promise<Response>)): Promise<ZoomApiError> {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : typeof response === "function" ? response() : response));
    try {
      await h.client.getMeeting("1");
    } catch (error) {
      assert.ok(error instanceof ZoomApiError);
      return error;
    }
    throw new Error("phải ném lỗi");
  }

  it("429 → rate_limited kèm retryAfterSeconds từ header Retry-After", async () => {
    const error = await failWith(json(429, { code: 429, message: "Too many" }, { "Retry-After": "37" }));
    assert.equal(error.kind, "rate_limited");
    assert.equal(error.retryAfterSeconds, 37);
    assert.equal(error.zoomCode, 429);
  });

  it("429 không có Retry-After → retryAfterSeconds rỗng", async () => {
    const error = await failWith(json(429, {}));
    assert.equal(error.kind, "rate_limited");
    assert.equal(error.retryAfterSeconds, undefined);
  });

  it("5xx và 408 → transient", async () => {
    assert.equal((await failWith(json(503, {}))).kind, "transient");
    assert.equal((await failWith(json(500, { code: 1 }))).kind, "transient");
    assert.equal((await failWith(json(408, {}))).kind, "transient");
  });

  it("đứt mạng và hết giờ chờ → transient", async () => {
    const network = await failWith(async () => {
      throw new TypeError("fetch failed");
    });
    assert.equal(network.kind, "transient");
    assert.equal(network.reason, "network");
    const timeout = await failWith(async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    assert.equal(timeout.kind, "transient");
    assert.equal(timeout.reason, "timeout");
  });

  it("400/404 → terminal kèm mã Zoom, không đưa chữ tự do của Zoom vào message", async () => {
    const freeText = "Họ tên học viên Nguyễn Văn A không hợp lệ";
    const error = await failWith(json(404, { code: 3001, message: freeText }));
    assert.equal(error.kind, "terminal");
    assert.equal(error.status, 404);
    assert.equal(error.zoomCode, 3001);
    assert.ok(!error.message.includes("Nguyễn"));
    assert.ok(!JSON.stringify(error, Object.getOwnPropertyNames(error)).includes("Nguyễn"));
    assert.equal(error.toErrorCode(), "terminal:zoom_3001");
    assert.match(error.toErrorCode(), /^[A-Za-z0-9_.:-]{1,64}$/);
  });

  it("body 2xx không phải JSON → transient bad_response", async () => {
    const error = await failWith(new Response("<html>", { status: 200 }));
    assert.equal(error.kind, "transient");
    assert.equal(error.reason, "bad_response");
  });

  it("mã lỗi không có mã Zoom dùng http status hoặc reason", async () => {
    assert.equal((await failWith(json(503, {}))).toErrorCode(), "transient:http_503");
    const network = await failWith(async () => {
      throw new TypeError("fetch failed");
    });
    assert.equal(network.toErrorCode(), "transient:network");
  });
});

describe("ZoomClient — registrant", () => {
  const people = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ email: `hv${i}@example.invalid`, firstName: `Học viên ${i}`, lastName: `Tên ${i}` }));

  it("addRegistrants gửi auto_approve, không gửi email xác nhận, và trả registrant_id + join_url theo email", async () => {
    const h = harness((call) =>
      call.url.hostname === "zoom.us"
        ? tokenResponse("tok")
        : json(201, {
            registrants: [
              { email: "hv0@example.invalid", registrant_id: "reg-0", join_url: "https://zoom.us/w/1?tk=a", participant_pin_code: 1 },
              { email: "hv1@example.invalid", registrant_id: "reg-1", join_url: "https://zoom.us/w/1?tk=b" },
            ],
          }),
    );
    const result = await h.client.addRegistrants("81234567890", people(2));
    const call = h.apiCalls()[0]!;
    assert.equal(call.method, "POST");
    assert.equal(call.url.pathname, "/v2/meetings/81234567890/batch_registrants");
    assert.deepEqual(call.body, {
      auto_approve: true,
      registrants_confirmation_email: false,
      registrants: [
        { email: "hv0@example.invalid", first_name: "Học viên 0", last_name: "Tên 0" },
        { email: "hv1@example.invalid", first_name: "Học viên 1", last_name: "Tên 1" },
      ],
    });
    assert.deepEqual(result, [
      { email: "hv0@example.invalid", registrantId: "reg-0", joinUrl: "https://zoom.us/w/1?tk=a" },
      { email: "hv1@example.invalid", registrantId: "reg-1", joinUrl: "https://zoom.us/w/1?tk=b" },
    ]);
  });

  it("addRegistrants bỏ phần tử thiếu trường hoặc rỗng, không ném", async () => {
    const h = harness((call) =>
      call.url.hostname === "zoom.us"
        ? tokenResponse("tok")
        : json(201, {
            registrants: [
              { email: "a@example.invalid", registrant_id: "reg-a", join_url: "https://zoom.us/w/1?tk=a" },
              { email: "b@example.invalid", join_url: "https://zoom.us/w/1?tk=b" },
              { email: "c@example.invalid", registrant_id: "", join_url: "https://zoom.us/w/1?tk=c" },
              { email: "d@example.invalid", registrant_id: "reg-d" },
              null,
              "x",
            ],
          }),
    );
    const result = await h.client.addRegistrants("1", people(3));
    assert.deepEqual(result.map((r) => r.registrantId), ["reg-a"]);
  });

  it("addRegistrants: phản hồi không có mảng registrants → transient bad_response", async () => {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(201, {})));
    await assert.rejects(h.client.addRegistrants("1", people(1)), (error: unknown) => {
      assert.ok(error instanceof ZoomApiError);
      assert.equal(error.kind, "transient");
      assert.equal(error.reason, "bad_response");
      return true;
    });
  });

  it("addRegistrants: đúng 30 thì gọi; 31 hoặc 0 thì ném RangeError TRƯỚC khi gọi mạng", async () => {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(201, { registrants: [] })));
    await h.client.addRegistrants("1", people(30));
    assert.equal(h.apiCalls().length, 1);
    await assert.rejects(h.client.addRegistrants("1", people(31)), RangeError);
    await assert.rejects(h.client.addRegistrants("1", people(0)), RangeError);
    assert.equal(h.apiCalls().length, 1, "lô sai cỡ không được tới Zoom");
    assert.equal(h.tokenCalls().length, 1);
  });

  it("addRegistrants: 400 mã 3038 → terminal kèm mã Zoom; 429 → rate_limited kèm Retry-After", async () => {
    const status = { value: 400 };
    const h = harness((call) =>
      call.url.hostname === "zoom.us"
        ? tokenResponse("tok")
        : status.value === 400
          ? json(400, { code: 3038, message: "Meeting is over" })
          : json(429, {}, { "Retry-After": "12" }),
    );
    await assert.rejects(h.client.addRegistrants("1", people(1)), (error: unknown) => {
      assert.ok(error instanceof ZoomApiError);
      assert.equal(error.kind, "terminal");
      assert.equal(error.zoomCode, 3038);
      return true;
    });
    status.value = 429;
    await assert.rejects(h.client.addRegistrants("1", people(1)), (error: unknown) => {
      assert.ok(error instanceof ZoomApiError);
      assert.equal(error.kind, "rate_limited");
      assert.equal(error.retryAfterSeconds, 12);
      return true;
    });
  });

  it("updateRegistrantStatus PUT đúng action và danh sách id+email; 204 không có body vẫn thành công", async () => {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : new Response(null, { status: 204 })));
    await h.client.updateRegistrantStatus("81234567890", "cancel", [{ id: "reg-0", email: "hv0@example.invalid" }]);
    await h.client.updateRegistrantStatus("81234567890", "approve", [{ id: "reg-0", email: "hv0@example.invalid" }]);
    const [cancel, approve] = h.apiCalls();
    assert.equal(cancel!.method, "PUT");
    assert.equal(cancel!.url.pathname, "/v2/meetings/81234567890/registrants/status");
    assert.deepEqual(cancel!.body, { action: "cancel", registrants: [{ id: "reg-0", email: "hv0@example.invalid" }] });
    assert.equal((approve!.body as { action: string }).action, "approve");
  });

  it("updateRegistrantStatus: 31 người hoặc lô rỗng → RangeError trước khi gọi mạng", async () => {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : new Response(null, { status: 204 })));
    const refs = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, email: `e${i}@example.invalid` }));
    await assert.rejects(h.client.updateRegistrantStatus("1", "cancel", refs(31)), RangeError);
    await assert.rejects(h.client.updateRegistrantStatus("1", "cancel", []), RangeError);
    assert.equal(h.apiCalls().length, 0);
  });
});

describe("ZoomClient — ZAK", () => {
  const ZAK = "zak-secret-value-0123456789";

  it("getZak GET /users/{id}/token?type=zak và trả chuỗi token", async () => {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(200, { token: ZAK })));
    assert.equal(await h.client.getZak("host@example.invalid"), ZAK);
    const [call] = h.apiCalls();
    assert.equal(call!.method, "GET");
    assert.equal(call!.url.pathname, "/v2/users/host%40example.invalid/token");
    assert.equal(call!.url.searchParams.get("type"), "zak");
    assert.equal(call!.headers.Authorization, "Bearer tok");
  });

  it("mỗi lời gọi lấy ZAK mới, không cache", async () => {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(200, { token: `zak-${call.url.search}` })));
    await h.client.getZak("u");
    await h.client.getZak("u");
    assert.equal(h.apiCalls().length, 2);
  });

  it("401 lấy lại token S2S một lần rồi gọi lại", async () => {
    let apiHits = 0;
    const h = harness((call) => {
      if (call.url.hostname === "zoom.us") return tokenResponse(`tok-${h.tokenCalls().length}`);
      apiHits += 1;
      return apiHits === 1 ? json(401, { code: 124 }) : json(200, { token: ZAK });
    });
    assert.equal(await h.client.getZak("u"), ZAK);
    assert.equal(h.tokenCalls().length, 2);
  });

  it("thiếu scope (403) → terminal; ZAK và chữ tự do của Zoom không lọt vào lỗi", async () => {
    const h = harness((call) =>
      call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(403, { code: 4711, message: `Invalid access token, does not contain scopes ${ZAK}` }),
    );
    await assert.rejects(h.client.getZak("u"), (error: unknown) => {
      assert.ok(error instanceof ZoomApiError);
      assert.equal(error.kind, "terminal");
      assert.equal(error.status, 403);
      assert.ok(!JSON.stringify(error, Object.getOwnPropertyNames(error)).includes(ZAK));
      return true;
    });
  });

  it("5xx → transient", async () => {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(503, {})));
    await assert.rejects(h.client.getZak("u"), (error: unknown) => error instanceof ZoomApiError && error.kind === "transient");
  });

  it("body 200 thiếu token → transient bad_response", async () => {
    for (const body of [{}, { token: "" }, { token: 5 }]) {
      const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(200, body)));
      await assert.rejects(
        h.client.getZak("u"),
        (error: unknown) => error instanceof ZoomApiError && error.kind === "transient" && error.reason === "bad_response",
      );
    }
  });
});

const RECORDINGS_BODY = {
  download_access_token: "DL-TOKEN-SECRET",
  recording_files: [
    {
      id: "file-mp4",
      file_type: "MP4",
      file_size: 41_943_040,
      recording_type: "shared_screen_with_speaker_view",
      recording_start: "2026-10-20T01:02:03Z",
      download_url: "https://us06web.zoom.us/rec/download/abc",
    },
    { id: "file-m4a", file_type: "m4a", file_size: 1000, recording_type: "audio_only", download_url: "https://us06web.zoom.us/rec/download/def" },
    { file_type: "MP4" },
    { id: "no-type" },
    "rác",
  ],
};

describe("ZoomClient — danh sách bản ghi", () => {
  const recordingCalls = (h: ReturnType<typeof harness>) => h.apiCalls().filter((c) => c.url.pathname.includes("/recordings"));

  it("gọi đúng đường dẫn với include_fields=download_access_token và ttl, trả file đã chuẩn hoá", async () => {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(200, RECORDINGS_BODY)));
    const result = await h.client.listRecordingFiles("abcDEF123==");
    const [call] = recordingCalls(h);
    assert.equal(call!.method, "GET");
    assert.equal(call!.url.pathname, "/v2/meetings/abcDEF123%3D%3D/recordings");
    assert.equal(call!.url.searchParams.get("include_fields"), "download_access_token");
    assert.equal(call!.url.searchParams.get("ttl"), "21600");
    assert.equal(result.downloadAccessToken, "DL-TOKEN-SECRET");
    assert.deepEqual(
      result.files.map((f) => [f.id, f.fileType, f.fileSize, f.recordingType]),
      [
        ["file-mp4", "MP4", 41_943_040, "shared_screen_with_speaker_view"],
        ["file-m4a", "M4A", 1000, "audio_only"],
      ],
    );
    assert.equal(result.files[0]!.recordingStart, "2026-10-20T01:02:03Z");
    assert.equal(result.files[1]!.recordingStart, undefined);
  });

  it("đọc participant_audio_files, recording_end và file_extension; bỏ phần tử hỏng, thiếu mảng thì trả mảng rỗng", async () => {
    const body = {
      download_access_token: "T",
      recording_files: [
        { id: "f-chat", file_type: "CHAT", file_extension: ".TXT", recording_end: "2026-10-20T02:30:00Z", download_url: "https://us06web.zoom.us/rec/download/c" },
      ],
      participant_audio_files: [
        {
          id: "pa-1",
          file_name: "Nguyễn Văn A",
          file_size: 2048,
          file_extension: "M4A",
          recording_start: "2026-10-20T01:00:00Z",
          recording_end: "2026-10-20T02:30:00Z",
          download_url: "https://us06web.zoom.us/rec/download/pa1",
        },
        { id: "pa-2" },
        { file_name: "thiếu id" },
        "rác",
      ],
    };
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(200, body)));
    const result = await h.client.listRecordingFiles("u");
    assert.equal(result.files[0]!.fileExtension, "txt");
    assert.equal(result.files[0]!.recordingEnd, "2026-10-20T02:30:00Z");
    assert.deepEqual(
      result.participantAudioFiles.map((f) => [f.id, f.fileName, f.fileSize, f.fileExtension, f.recordingEnd, f.downloadUrl === undefined]),
      [
        ["pa-1", "Nguyễn Văn A", 2048, "m4a", "2026-10-20T02:30:00Z", false],
        ["pa-2", undefined, undefined, undefined, undefined, true],
      ],
    );
    const none = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(200, RECORDINGS_BODY)));
    assert.deepEqual((await none.client.listRecordingFiles("u")).participantAudioFiles, []);
  });

  it("uuid bắt đầu bằng / hoặc chứa // được mã hoá URL HAI lần; uuid thường chỉ một lần", async () => {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(200, RECORDINGS_BODY)));
    await h.client.listRecordingFiles("/abc+def==");
    await h.client.listRecordingFiles("ab//cd");
    await h.client.listRecordingFiles("ab/cd");
    const rawPaths = recordingCalls(h).map((c) => c.url.href.split("?")[0]!.replace("https://api.zoom.us/v2/meetings/", ""));
    assert.deepEqual(rawPaths, ["%252Fabc%252Bdef%253D%253D/recordings", "ab%252F%252Fcd/recordings", "ab%2Fcd/recordings"]);
  });

  it("thiếu download_access_token hoặc recording_files → transient bad_response", async () => {
    for (const body of [{}, { download_access_token: "", recording_files: [] }, { download_access_token: "t" }, { recording_files: [] }]) {
      const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(200, body)));
      await assert.rejects(
        h.client.listRecordingFiles("u"),
        (error: unknown) => error instanceof ZoomApiError && error.kind === "transient" && error.reason === "bad_response",
      );
    }
  });

  it("404 (bản ghi đã xoá) → terminal mang status 404; 429 → rate_limited", async () => {
    const gone = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(404, { code: 3301, message: "x" })));
    await assert.rejects(gone.client.listRecordingFiles("u"), (error: unknown) => error instanceof ZoomApiError && error.kind === "terminal" && error.status === 404);
    const limited = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(429, {}, { "Retry-After": "5" })));
    await assert.rejects(limited.client.listRecordingFiles("u"), (error: unknown) => error instanceof ZoomApiError && error.kind === "rate_limited");
  });
});

describe("ZoomClient — danh sách bản ghi của user", () => {
  const page1 = {
    next_page_token: "NEXT",
    meetings: [
      {
        uuid: "uuid-1==",
        id: 81234567890,
        topic: "Mentor 27/11",
        start_time: "2026-11-27T01:00:00Z",
        duration: 95,
        recording_files: [
          { id: "f-mp4", file_type: "mp4", file_size: 1000, download_url: "https://zoom.us/rec/download/x" },
          { id: "f-m4a", file_type: "M4A" },
          { file_type: "MP4" },
          "rác",
        ],
      },
      { topic: "thiếu uuid", start_time: "2026-11-27T01:00:00Z" },
      "rác",
    ],
  };
  const page2 = { meetings: [{ uuid: "uuid-2", start_time: "2026-11-28T01:00:00Z" }] };

  it("gọi đúng đường dẫn + khoảng ngày, đọc hết các trang, chuẩn hoá và không trả link tải", async () => {
    const h = harness((call) => {
      if (call.url.hostname === "zoom.us") return tokenResponse("tok");
      return json(200, call.url.searchParams.get("next_page_token") === "NEXT" ? page2 : page1);
    });
    const result = await h.client.listUserRecordings("host@x.vn", "2026-11-03", "2026-12-03");
    const apiCalls = h.calls.filter((c) => c.url.hostname === "api.zoom.us");
    assert.equal(apiCalls.length, 2);
    assert.equal(apiCalls[0]!.method, "GET");
    assert.equal(apiCalls[0]!.url.pathname, "/v2/users/host%40x.vn/recordings");
    assert.equal(apiCalls[0]!.url.searchParams.get("from"), "2026-11-03");
    assert.equal(apiCalls[0]!.url.searchParams.get("to"), "2026-12-03");
    assert.equal(apiCalls[1]!.url.searchParams.get("next_page_token"), "NEXT");
    assert.deepEqual(result, [
      {
        uuid: "uuid-1==",
        meetingId: "81234567890",
        topic: "Mentor 27/11",
        startTime: "2026-11-27T01:00:00Z",
        durationMinutes: 95,
        files: [
          { id: "f-mp4", fileType: "MP4", fileSize: 1000 },
          { id: "f-m4a", fileType: "M4A", fileSize: undefined },
        ],
      },
      { uuid: "uuid-2", meetingId: undefined, topic: "", startTime: "2026-11-28T01:00:00Z", durationMinutes: undefined, files: [] },
    ]);
    assert.ok(!JSON.stringify(result).includes("download"));
  });

  it("thiếu mảng meetings → transient bad_response; 429 → rate_limited", async () => {
    const bad = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(200, {})));
    await assert.rejects(
      bad.client.listUserRecordings("u", "2026-11-03", "2026-12-03"),
      (error: unknown) => error instanceof ZoomApiError && error.kind === "transient" && error.reason === "bad_response",
    );
    const limited = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(429, {}, { "Retry-After": "5" })));
    await assert.rejects(
      limited.client.listUserRecordings("u", "2026-11-03", "2026-12-03"),
      (error: unknown) => error instanceof ZoomApiError && error.kind === "rate_limited",
    );
  });
});

describe("ZoomClient — tải file bản ghi", () => {
  const DOWNLOAD_URL = "https://us06web.zoom.us/rec/download/abc?x=1";

  function downloadHarness(responder: (url: URL) => Response | Promise<Response>, idleMs = 60_000) {
    const urls: string[] = [];
    const client = new ZoomClient({
      accountId: "a",
      clientId: "c",
      clientSecret: "s",
      fetchFn: async (input) => {
        urls.push(String(input));
        return responder(new URL(String(input)));
      },
      downloadIdleTimeoutMs: idleMs,
      downloadHeaderTimeoutMs: 200,
    });
    return { client, urls };
  }

  async function collect(stream: AsyncIterable<unknown>): Promise<Buffer> {
    const parts: Buffer[] = [];
    for await (const chunk of stream) parts.push(Buffer.from(chunk as Uint8Array));
    return Buffer.concat(parts);
  }

  it("ghép access_token vào query, không gọi token S2S, trả luồng nguyên vẹn kèm Content-Length", async () => {
    const h = downloadHarness(() => new Response(Buffer.from("hello-world"), { status: 200, headers: { "content-length": "11" } }));
    const download = await h.client.openRecordingDownload(DOWNLOAD_URL, "DL TOKEN");
    assert.equal(download.contentLength, 11);
    assert.equal((await collect(download.stream)).toString(), "hello-world");
    assert.equal(h.urls.length, 1);
    const url = new URL(h.urls[0]!);
    assert.equal(url.searchParams.get("access_token"), "DL TOKEN");
    assert.equal(url.searchParams.get("x"), "1");
  });

  it("luồng lớn đi qua từng khối, không đọc cả file một lần", async () => {
    const chunk = Buffer.alloc(1024 * 1024, 7);
    let produced = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (produced >= 8) return controller.close();
        produced += 1;
        controller.enqueue(chunk);
      },
    });
    const h = downloadHarness(() => new Response(body, { status: 200 }));
    const download = await h.client.openRecordingDownload(DOWNLOAD_URL, "t");
    assert.equal(download.contentLength, undefined);
    let total = 0;
    let chunks = 0;
    for await (const part of download.stream) {
      total += (part as Uint8Array).length;
      chunks += 1;
      assert.ok(produced - chunks <= 3, "nguồn không được chạy xa hơn người đọc quá vài khối");
    }
    assert.equal(total, 8 * 1024 * 1024);
    assert.ok(chunks >= 8);
  });

  it("404 và 410 → terminal mang status; token không lọt vào lỗi", async () => {
    for (const status of [404, 410]) {
      const h = downloadHarness(() => new Response("gone", { status }));
      await assert.rejects(h.client.openRecordingDownload(DOWNLOAD_URL, "SECRET-DL"), (error: unknown) => {
        assert.ok(error instanceof ZoomApiError);
        assert.equal(error.kind, "terminal");
        assert.equal(error.status, status);
        assert.ok(!JSON.stringify(error, Object.getOwnPropertyNames(error)).includes("SECRET-DL"));
        return true;
      });
    }
  });

  it("429 → rate_limited kèm Retry-After; 503 → transient", async () => {
    const limited = downloadHarness(() => new Response("", { status: 429, headers: { "retry-after": "9" } }));
    await assert.rejects(
      limited.client.openRecordingDownload(DOWNLOAD_URL, "t"),
      (error: unknown) => error instanceof ZoomApiError && error.kind === "rate_limited" && error.retryAfterSeconds === 9,
    );
    const down = downloadHarness(() => new Response("", { status: 503 }));
    await assert.rejects(down.client.openRecordingDownload(DOWNLOAD_URL, "t"), (error: unknown) => error instanceof ZoomApiError && error.kind === "transient");
  });

  it("URL không phải https trên zoom.us bị từ chối TRƯỚC khi gọi mạng", async () => {
    const h = downloadHarness(() => new Response("x"));
    for (const bad of ["http://zoom.us/rec/x", "https://evil.example/rec/x", "https://zoom.us.evil.example/x", "not a url", "https://notzoom.us/x"]) {
      await assert.rejects(h.client.openRecordingDownload(bad, "t"), (error: unknown) => error instanceof ZoomApiError && error.kind === "terminal");
    }
    assert.equal(h.urls.length, 0);
  });

  it("luồng im quá hạn rỗi → lỗi transient timeout, không treo", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from("một khối rồi im"));
      },
    });
    const h = downloadHarness(() => new Response(body, { status: 200 }), 50);
    const download = await h.client.openRecordingDownload(DOWNLOAD_URL, "t");
    await assert.rejects(collect(download.stream), (error: unknown) => error instanceof ZoomApiError && error.kind === "transient");
  });

  it("đứt mạng khi mở → transient network", async () => {
    const h = downloadHarness(() => {
      throw new TypeError("fetch failed");
    });
    await assert.rejects(
      h.client.openRecordingDownload(DOWNLOAD_URL, "t"),
      (error: unknown) => error instanceof ZoomApiError && error.kind === "transient" && error.reason === "network",
    );
  });
});

describe("ZoomClient — Report participants", () => {
  const reportCalls = (h: ReturnType<typeof harness>) => h.apiCalls().filter((c) => c.url.pathname.includes("/report/meetings/"));
  const ROW = (over: Record<string, unknown> = {}) => ({
    id: "p-1",
    user_id: "u-1",
    name: "Học viên A",
    registrant_id: "reg-1",
    status: "in_meeting",
    join_time: "2026-10-30T14:00:00Z",
    leave_time: "2026-10-30T15:30:00Z",
    ...over,
  });

  it("gọi đúng đường dẫn với include_fields=registrant_id và page_size=300, trả dòng đã chuẩn hoá", async () => {
    const h = harness((call) =>
      call.url.hostname === "zoom.us"
        ? tokenResponse("tok")
        : json(200, { next_page_token: "", participants: [ROW(), ROW({ id: "", registrant_id: "", status: "in_waiting_room", leave_time: "rác" })] }),
    );
    const rows = await h.client.listMeetingParticipants("abcDEF123==");
    const [call] = reportCalls(h);
    assert.equal(call!.method, "GET");
    assert.equal(call!.url.pathname, "/v2/report/meetings/abcDEF123%3D%3D/participants");
    assert.equal(call!.url.searchParams.get("include_fields"), "registrant_id");
    assert.equal(call!.url.searchParams.get("page_size"), "300");
    assert.equal(call!.url.searchParams.has("next_page_token"), false);
    assert.equal(rows.length, 2);
    assert.deepEqual(
      [rows[0]!.id, rows[0]!.registrantId, rows[0]!.status, rows[0]!.joinTime.toISOString(), rows[0]!.leaveTime?.toISOString()],
      ["p-1", "reg-1", "in_meeting", "2026-10-30T14:00:00.000Z", "2026-10-30T15:30:00.000Z"],
    );
    assert.deepEqual([rows[1]!.id, rows[1]!.registrantId, rows[1]!.status, rows[1]!.leaveTime], [undefined, undefined, "in_waiting_room", undefined]);
  });

  it("đọc hết các trang theo next_page_token", async () => {
    const h = harness((call) => {
      if (call.url.hostname === "zoom.us") return tokenResponse("tok");
      const token = call.url.searchParams.get("next_page_token");
      if (token === null) return json(200, { next_page_token: "PAGE-2", participants: [ROW({ id: "a" })] });
      if (token === "PAGE-2") return json(200, { next_page_token: "PAGE-3", participants: [ROW({ id: "b" })] });
      return json(200, { next_page_token: "", participants: [ROW({ id: "c" })] });
    });
    const rows = await h.client.listMeetingParticipants("u");
    assert.deepEqual(rows.map((r) => r.id), ["a", "b", "c"]);
    assert.equal(reportCalls(h).length, 3);
  });

  it("uuid bắt đầu bằng / hoặc chứa // được mã hoá URL HAI lần", async () => {
    const h = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(200, { participants: [] })));
    await h.client.listMeetingParticipants("/abc+def==");
    await h.client.listMeetingParticipants("ab/cd");
    const rawPaths = reportCalls(h).map((c) => c.url.href.split("?")[0]!.replace("https://api.zoom.us/v2/report/meetings/", ""));
    assert.deepEqual(rawPaths, ["%252Fabc%252Bdef%253D%253D/participants", "ab%2Fcd/participants"]);
  });

  it("dòng không phải object hoặc thiếu/sai join_time bị bỏ; không có dòng nào cũng không phải lỗi", async () => {
    const h = harness((call) =>
      call.url.hostname === "zoom.us"
        ? tokenResponse("tok")
        : json(200, { participants: ["rác", null, ROW({ join_time: undefined }), ROW({ join_time: "không phải giờ" }), ROW({ id: "ok" })] }),
    );
    const rows = await h.client.listMeetingParticipants("u");
    assert.deepEqual(rows.map((r) => r.id), ["ok"]);
    const empty = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(200, { participants: [] })));
    assert.deepEqual(await empty.client.listMeetingParticipants("u"), []);
  });

  it("thiếu mảng participants → transient bad_response; token trang vô tận → bị chặn, không lặp mãi", async () => {
    const broken = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(200, {})));
    await assert.rejects(
      broken.client.listMeetingParticipants("u"),
      (error: unknown) => error instanceof ZoomApiError && error.kind === "transient" && error.reason === "bad_response",
    );
    const endless = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(200, { next_page_token: "again", participants: [] })));
    await assert.rejects(
      endless.client.listMeetingParticipants("u"),
      (error: unknown) => error instanceof ZoomApiError && error.reason === "bad_response",
    );
    assert.equal(reportCalls(endless).length, 100);
  });

  it("404 (không còn báo cáo) → terminal mang status 404; 429 → rate_limited; 403 (thiếu scope) → terminal", async () => {
    const gone = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(404, { code: 3001, message: "x" })));
    await assert.rejects(gone.client.listMeetingParticipants("u"), (e: unknown) => e instanceof ZoomApiError && e.kind === "terminal" && e.status === 404);
    const limited = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(429, {}, { "Retry-After": "7" })));
    await assert.rejects(limited.client.listMeetingParticipants("u"), (e: unknown) => e instanceof ZoomApiError && e.kind === "rate_limited" && e.retryAfterSeconds === 7);
    const scope = harness((call) => (call.url.hostname === "zoom.us" ? tokenResponse("tok") : json(403, { code: 4711, message: "scope" })));
    await assert.rejects(scope.client.listMeetingParticipants("u"), (e: unknown) => e instanceof ZoomApiError && e.kind === "terminal" && e.status === 403);
  });
});
