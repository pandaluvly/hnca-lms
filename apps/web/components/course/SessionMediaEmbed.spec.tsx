/**
 * `SessionMediaEmbed` (Direction Task 2): iframe `youtube-nocookie.com`, có `title`, KHÔNG
 * autoplay, KHÔNG link "mở trên YouTube" tự vẽ; watermark phủ trên, `pointer-events:none`.
 */

import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { act, cleanup, render, screen } from "@testing-library/react";
import { SessionVideoEmbed, toLessonVideoProgress, VIDEO_PROGRESS_INTERVAL_MS } from "./SessionMediaEmbed.js";

test("nhúng youtube-nocookie.com/embed/<id>, có title, KHÔNG autoplay", () => {
  render(
    <SessionVideoEmbed
      media={{ provider: "youtube", video_id: "abc12345678" }}
      title="Buổi 5 — Prompt nâng cao"
      watermarkText="hocvien@example.test"
      cohortId={17}
    />,
  );
  const iframe = screen.getByTitle("Buổi 5 — Prompt nâng cao") as HTMLIFrameElement;
  assert.equal(iframe.tagName, "IFRAME");
  assert.match(iframe.src, /^https:\/\/www\.youtube-nocookie\.com\/embed\/abc12345678\?/);
  assert.doesNotMatch(iframe.src, /autoplay/);
  assert.match(iframe.src, /enablejsapi=1/);
  cleanup();
});

test("player telemetry được kẹp về DTO progress hữu hạn và heartbeat không dày hơn 15 giây", () => {
  assert.equal(VIDEO_PROGRESS_INTERVAL_MS, 15_000);
  assert.deepEqual(toLessonVideoProgress(95.9, 100), { video_position_sec: 95, video_percent: 95 });
  assert.deepEqual(toLessonVideoProgress(200, 100), { video_position_sec: 200, video_percent: 100 });
  assert.equal(toLessonVideoProgress(-1, 100), null);
  assert.equal(toLessonVideoProgress(1, 0), null);
  assert.equal(toLessonVideoProgress(Number.NaN, 100), null);
});

test("component vẫn escape đúng bất kỳ chuỗi nào nó nhận (LỚP PHÒNG THỨ HAI — cổng THẬT nằm ở lib/session-media.ts)", () => {
  // ⚠️ Review độc lập B-T2 (blocking): bản đầu của test này khẳng định một `video_id` KHÔNG hợp lệ
  // (`"a b&c"`, không phải 11 ký tự `[A-Za-z0-9_-]`) VẪN được component dựng thành iframe — đọc như
  // vậy thì test đang "khoá" đúng hành vi sai (component nhúng bất kỳ chuỗi nào, không hỏi gì).
  //
  // `SessionVideoEmbed` CỐ TÌNH là component "ngu" — không tự thẩm định `video_id` có hợp lệ không;
  // cổng đó nằm ở `lib/session-media.ts::resolveVideoDisplay`/`resolveRecordingDisplay`
  // (`chonMediaKhaDung`), và mọi chỗ gọi thật trong app (`SessionDetailPage`) CHỈ render component
  // này khi cổng đó đã trả về `kind: "embed"` — tức `video_id` LUÔN đúng hình dạng khi tới đây.
  //
  // Test này còn lại chỉ để canh MỘT thứ khác: nếu component có nhận một chuỗi bất thường (lỗi lập
  // trình ở nơi gọi trong tương lai), nó vẫn phải `encodeURIComponent` trước khi ghép vào `src` —
  // không chèn thẳng chuỗi thô vào URL. Đây là lớp phòng thứ hai, không phải hợp đồng chính.
  render(
    <SessionVideoEmbed
      media={{ provider: "youtube", video_id: "a b&c" }}
      title="Buổi 1"
      watermarkText="x@test"
      cohortId={17}
    />,
  );
  const iframe = screen.getByTitle("Buổi 1") as HTMLIFrameElement;
  assert.match(iframe.src, /embed\/a%20b%26c\?/);
  cleanup();
});

test("KHÔNG có liên kết 'mở trên YouTube' tự vẽ trong component", () => {
  render(
    <SessionVideoEmbed
      media={{ provider: "youtube", video_id: "abc12345678" }}
      title="Buổi 5"
      watermarkText="x@test"
      cohortId={17}
    />,
  );
  assert.equal(screen.queryAllByRole("link").length, 0);
  cleanup();
});

test("watermark hiện đúng chữ, và không chặn thao tác (pointer-events-none)", () => {
  render(
    <SessionVideoEmbed
      media={{ provider: "youtube", video_id: "abc12345678" }}
      title="Buổi 5"
      watermarkText="hocvien@example.test"
      cohortId={17}
    />,
  );
  const watermark = screen.getByText("hocvien@example.test");
  assert.equal(watermark.getAttribute("aria-hidden"), "true");
  assert.match(watermark.className, /pointer-events-none/);
  cleanup();
});

test("player flush khi pause/play/ended/unmount và không gửi dày hơn 15 giây", async () => {
  type StateHandler = (event: { data: number }) => void;
  let onStateChange: StateHandler | undefined;
  let position = 0;
  const originalYt = window.YT;
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; body: unknown }> = [];

  class FakeYoutubePlayer {
    private destroyed = false;

    constructor(_iframe: HTMLIFrameElement, options: { events: { onStateChange: StateHandler } }) {
      onStateChange = options.events.onStateChange;
    }

    getCurrentTime() {
      if (this.destroyed) throw new Error("getCurrentTime after destroy");
      return position;
    }

    getDuration() {
      if (this.destroyed) throw new Error("getDuration after destroy");
      return 100;
    }

    destroy() {
      this.destroyed = true;
    }
  }

  window.YT = { Player: FakeYoutubePlayer as never };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(
      JSON.stringify({ success: true, data: { status: "in_progress", video_percent: 0, completed_at: null } }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 0 });

  try {
    const mounted = render(
      <SessionVideoEmbed
        media={{ provider: "youtube", video_id: "abc12345678" }}
        title="Buổi 5"
        watermarkText="hocvien@example.test"
        cohortId={17}
        lessonId={81}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    assert.ok(onStateChange, "YouTube player phải đăng ký state handler");

    position = 10;
    await act(async () => onStateChange?.({ data: 1 }));
    assert.equal(requests.length, 1, "bắt đầu phát gửi heartbeat đầu tiên");
    assert.equal(requests[0]?.url, "/v1/me/cohorts/17/lessons/81/progress");

    position = 20;
    await act(async () => onStateChange?.({ data: 2 }));
    position = 30;
    await act(async () => onStateChange?.({ data: 1 }));
    await act(async () => mock.timers.tick(VIDEO_PROGRESS_INTERVAL_MS - 1));
    assert.equal(requests.length, 1, "pause không được vượt throttle");
    await act(async () => mock.timers.tick(1));
    assert.equal(requests.length, 2, "pause phải flush telemetry mới");
    assert.deepEqual(
      requests.at(-1)?.body,
      { video_position_sec: 30, video_percent: 30 },
      "flush trễ phải đọc vị trí mới nhất sau khi play lại, không giữ snapshot lúc pause",
    );

    position = 40;
    await act(async () => onStateChange?.({ data: 0 }));
    position = 45;
    await act(async () => mock.timers.tick(VIDEO_PROGRESS_INTERVAL_MS));
    assert.equal(requests.length, 3, "ended phải flush telemetry mới");
    assert.deepEqual(requests.at(-1)?.body, { video_position_sec: 45, video_percent: 45 });

    position = 50;
    await act(async () => onStateChange?.({ data: 2 }));
    position = 60;
    mounted.unmount();
    await act(async () => mock.timers.tick(VIDEO_PROGRESS_INTERVAL_MS));
    assert.equal(requests.length, 4, "unmount phải flush telemetry cuối đồng bộ trước destroy");
    assert.deepEqual(requests.at(-1)?.body, { video_position_sec: 60, video_percent: 60 });
  } finally {
    mock.timers.reset();
    globalThis.fetch = originalFetch;
    window.YT = originalYt;
    cleanup();
  }
});
