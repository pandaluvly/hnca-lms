/**
 * Lớp Plyr quanh `<video>` bản ghi. Plyr không chạy được trong jsdom nên spec tiêm lớp giả bắt constructor + options và
 * bọc `<video>` vào `div.plyr` như Plyr thật; những gì đo ở đây là cấu hình truyền vào, chạm đúp, và chỗ đứng của chữ chìm.
 * Phát media thật, PiP, toàn màn hình không đo được trong jsdom.
 *
 * Chỉ assert số/chuỗi — không `assert.equal(<DOM node>, null)` (một lần so DOM node thất bại làm sập máy).
 */

import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type Plyr from "plyr";
import type { SessionRecording } from "@/lib/schemas";
import { BUOC_TUA_GIAY, NGUONG_CHAM_DUP_MS, type PlyrConstructor, type PlyrInstance } from "./PlyrPlayer.js";
import { SessionRecordingSection } from "./SessionRecording.js";

const TITLE = "Ghi hình — Buổi 3";
const CHU_CHIM = "Nguyễn An · 5678";

interface LanDung {
  readonly video: HTMLVideoElement;
  readonly options: Plyr.Options;
  readonly container: HTMLElement;
  daHuy: boolean;
}

function lopPlyrGia(): { Ctor: PlyrConstructor; cacLan: LanDung[] } {
  const cacLan: LanDung[] = [];
  class PlyrGia implements PlyrInstance {
    readonly elements: { readonly container: HTMLElement };
    private readonly lan: LanDung;
    constructor(video: HTMLVideoElement, options: Plyr.Options) {
      const container = document.createElement("div");
      container.className = "plyr";
      video.parentNode?.insertBefore(container, video);
      container.appendChild(video);
      this.elements = { container };
      this.lan = { video, options, container, daHuy: false };
      cacLan.push(this.lan);
    }
    destroy(): void {
      this.lan.daHuy = true;
    }
  }
  return { Ctor: PlyrGia as unknown as PlyrConstructor, cacLan };
}

function recording(...urls: string[]): SessionRecording {
  return { status: "ready", parts: urls.map((url, i) => ({ part: i + 1, url, expires_at: "2099-01-01T00:00:00.000Z" })) };
}

const KHONG_CO_CHU = async (): Promise<string> => {
  throw new Error("spec Plyr không đi qua mạng");
};

async function mount(
  Ctor: PlyrConstructor,
  urls: readonly string[] = ["https://r2.test/p1"],
  fetchTranscript: () => Promise<string> = KHONG_CO_CHU,
) {
  render(
    <SessionRecordingSection
      sessionId={77}
      legacyDisplay={{ kind: "awaiting_recording" }}
      renderLegacy={() => <p>LEGACY</p>}
      title={TITLE}
      watermarkText={CHU_CHIM}
      fetchRecording={async () => recording(...urls)}
      fetchTranscript={fetchTranscript}
      loadPlyr={async () => Ctor}
    />,
  );
  await waitFor(() => assert.equal(screen.queryAllByTitle(TITLE).length, 1));
}

function video(): HTMLVideoElement {
  return screen.getByTitle(TITLE) as HTMLVideoElement;
}

/** Phần tử bọc ngoài trình phát: nơi nhận chạm và nơi đo nửa trái/nửa phải. */
function khungPhat(): HTMLElement {
  const khung = video().closest(".aspect-video");
  assert.ok(khung instanceof HTMLElement);
  return khung;
}

function datKichThuoc(khung: HTMLElement, rong: number): void {
  khung.getBoundingClientRect = () => ({ left: 0, top: 0, right: rong, bottom: 225, width: rong, height: 225, x: 0, y: 0, toJSON: () => ({}) });
}

function giaLapThoiDiem(el: HTMLVideoElement, giay: number, thoiLuong = Number.NaN): { ghi: number[]; hienTai: () => number } {
  const ghi: number[] = [];
  let hienTai = giay;
  Object.defineProperty(el, "currentTime", {
    configurable: true,
    get: () => hienTai,
    set: (v: number) => {
      hienTai = v;
      ghi.push(v);
    },
  });
  Object.defineProperty(el, "duration", { configurable: true, get: () => thoiLuong });
  return { ghi, hienTai: () => hienTai };
}

async function dungPlyr(Ctor: PlyrConstructor, cacLan: LanDung[], urls?: readonly string[]): Promise<LanDung> {
  await mount(Ctor, urls);
  await waitFor(() => assert.equal(cacLan.length, 1));
  return cacLan[0] as LanDung;
}

test("Plyr dựng đúng một lần trên chính <video> của bản ghi, với options đã chốt", async () => {
  const { Ctor, cacLan } = lopPlyrGia();
  const lan = await dungPlyr(Ctor, cacLan);
  assert.equal(lan.video, video());
  const o = lan.options;
  assert.equal(o.seekTime, BUOC_TUA_GIAY);
  assert.equal(BUOC_TUA_GIAY, 30);
  assert.deepEqual(o.speed?.options, [0.75, 1, 1.25, 1.5, 2]);
  assert.equal(o.captions?.active, true);
  assert.equal(o.captions?.language, "vi");
  assert.equal(o.captions?.update, true, "track gắn sau khi trình phát dựng phải được nhận");
  assert.equal(o.keyboard?.focused, true);
  assert.equal(o.keyboard?.global, false);
  assert.equal(o.fullscreen?.iosNative, true);
  assert.deepEqual(o.settings, ["speed"]);
  const dieuKhien = o.controls as string[];
  for (const can of ["play", "rewind", "fast-forward", "progress", "current-time", "mute", "captions", "settings", "pip", "fullscreen"]) {
    assert.ok(dieuKhien.includes(can), `thiếu điều khiển ${can}`);
  }
  assert.equal((o.i18n as Record<string, string>).rewind, "Lùi {seektime} giây");
  cleanup();
});

test("chạm đúp không bật toàn màn hình của Plyr, nhưng nút toàn màn hình vẫn chạy", async () => {
  const { Ctor, cacLan } = lopPlyrGia();
  const lan = await dungPlyr(Ctor, cacLan);
  const nghe = lan.options.listeners?.fullscreen;
  assert.equal(typeof nghe, "function");
  assert.equal((nghe as unknown as (e: Event) => unknown)(new Event("dblclick")), false, "dblclick phải bị chặn");
  assert.notEqual((nghe as unknown as (e: Event) => unknown)(new Event("click")), false, "click nút toàn màn hình không được chặn");
  cleanup();
});

test("chạm đúp nửa trái lùi 30 s, nửa phải tới 30 s, không vượt biên", async () => {
  const { Ctor, cacLan } = lopPlyrGia();
  await dungPlyr(Ctor, cacLan);
  const khung = khungPhat();
  datKichThuoc(khung, 400);
  const { ghi, hienTai } = giaLapThoiDiem(video(), 100, 1000);
  mock.timers.enable({ apis: ["Date"], now: 1_000 });
  try {
    fireEvent.pointerUp(khung, { clientX: 50 });
    mock.timers.tick(NGUONG_CHAM_DUP_MS - 100);
    fireEvent.pointerUp(khung, { clientX: 50 });
    assert.equal(hienTai(), 70, "nửa trái lùi 30 s");

    mock.timers.tick(NGUONG_CHAM_DUP_MS * 2);
    fireEvent.pointerUp(khung, { clientX: 350 });
    mock.timers.tick(NGUONG_CHAM_DUP_MS - 100);
    fireEvent.pointerUp(khung, { clientX: 350 });
    assert.equal(hienTai(), 100, "nửa phải tới 30 s");

    mock.timers.tick(NGUONG_CHAM_DUP_MS * 2);
    giaLapThoiDiem(video(), 10, 1000);
    fireEvent.pointerUp(khung, { clientX: 50 });
    mock.timers.tick(10);
    fireEvent.pointerUp(khung, { clientX: 50 });
    assert.equal(video().currentTime, 0, "lùi không xuống dưới 0");

    mock.timers.tick(NGUONG_CHAM_DUP_MS * 2);
    giaLapThoiDiem(video(), 990, 1000);
    fireEvent.pointerUp(khung, { clientX: 350 });
    mock.timers.tick(10);
    fireEvent.pointerUp(khung, { clientX: 350 });
    assert.equal(video().currentTime, 1000, "tới không vượt thời lượng");
    assert.equal(ghi.length, 2);
  } finally {
    mock.timers.reset();
    cleanup();
  }
});

test("chạm đơn, hoặc hai chạm cách nhau từ ngưỡng trở lên, không tua", async () => {
  const { Ctor, cacLan } = lopPlyrGia();
  await dungPlyr(Ctor, cacLan);
  const khung = khungPhat();
  datKichThuoc(khung, 400);
  const { ghi } = giaLapThoiDiem(video(), 100, 1000);
  mock.timers.enable({ apis: ["Date"], now: 1_000 });
  try {
    fireEvent.pointerUp(khung, { clientX: 350 });
    assert.equal(ghi.length, 0, "một chạm đơn không tua");

    mock.timers.tick(NGUONG_CHAM_DUP_MS);
    fireEvent.pointerUp(khung, { clientX: 350 });
    assert.equal(ghi.length, 0, "hai chạm cách đúng ngưỡng không phải chạm đúp");

    mock.timers.tick(NGUONG_CHAM_DUP_MS + 1);
    fireEvent.pointerUp(khung, { clientX: 50 });
    assert.equal(ghi.length, 0);
  } finally {
    mock.timers.reset();
    cleanup();
  }
});

test("chạm đúp lên nút/thanh điều khiển của Plyr không tua", async () => {
  const { Ctor, cacLan } = lopPlyrGia();
  const lan = await dungPlyr(Ctor, cacLan);
  const khung = khungPhat();
  datKichThuoc(khung, 400);
  const nut = document.createElement("button");
  const thanh = document.createElement("div");
  thanh.className = "plyr__controls";
  const nutTrongThanh = document.createElement("span");
  thanh.appendChild(nutTrongThanh);
  lan.container.append(nut, thanh);
  const { ghi } = giaLapThoiDiem(video(), 100, 1000);
  mock.timers.enable({ apis: ["Date"], now: 1_000 });
  try {
    for (const dich of [nut, nutTrongThanh]) {
      fireEvent.pointerUp(dich, { clientX: 350 });
      mock.timers.tick(10);
      fireEvent.pointerUp(dich, { clientX: 350 });
      mock.timers.tick(NGUONG_CHAM_DUP_MS * 2);
    }
    assert.equal(ghi.length, 0);
  } finally {
    mock.timers.reset();
    cleanup();
  }
});

test("chữ chìm nằm TRONG div.plyr (còn hiện khi Plyr toàn màn hình), và chỉ có một", async () => {
  const { Ctor, cacLan } = lopPlyrGia();
  const lan = await dungPlyr(Ctor, cacLan);
  await waitFor(() => assert.equal(lan.container.textContent?.includes(CHU_CHIM), true));
  assert.equal(screen.queryAllByText(CHU_CHIM).length, 1);
  cleanup();
});

test("đổi phần: Plyr cũ bị huỷ, dựng lại trên <video> mới mà không vỡ DOM", async () => {
  const { Ctor, cacLan } = lopPlyrGia();
  await mount(Ctor, ["https://r2.test/p1", "https://r2.test/p2"]);
  await waitFor(() => assert.equal(cacLan.length, 1));
  const videoPhan1 = video();
  fireEvent.click(screen.getByRole("tab", { name: "Phần 2" }));
  await waitFor(() => assert.equal(cacLan.length, 2));
  assert.equal(videoPhan1.isConnected, false, "mỗi phần là một <video> mới, không dùng lại phần tử cũ");
  assert.equal(cacLan[0]?.daHuy, true);
  assert.equal(cacLan[1]?.daHuy, false);
  assert.equal(video().getAttribute("src"), "https://r2.test/p2");
  assert.equal(cacLan[1]?.video, video());
  await waitFor(() => assert.equal(cacLan[1]?.container.textContent?.includes(CHU_CHIM), true));
  assert.equal(screen.queryAllByText(CHU_CHIM).length, 1);
  cleanup();
});

test("rời trang: Plyr bị huỷ", async () => {
  const { Ctor, cacLan } = lopPlyrGia();
  await dungPlyr(Ctor, cacLan);
  cleanup();
  await act(async () => undefined);
  assert.equal(cacLan[0]?.daHuy, true);
});

test("nút phụ đề chỉ được vẽ khi phần có <track>: phần bọc mang data-phu-de để CSS ẩn nút chết", async () => {
  const { Ctor } = lopPlyrGia();
  await mount(Ctor);
  const phanBoc = () => video().closest(".hn-plyr");
  assert.equal(phanBoc()?.getAttribute("data-phu-de"), "khong");
  assert.equal(document.querySelectorAll("track").length, 0);
  cleanup();

  await mount(Ctor, ["https://r2.test/p1"], async () => "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nXin chào\n");
  await waitFor(() => assert.equal(phanBoc()?.getAttribute("data-phu-de"), "co"));
  assert.equal(document.querySelectorAll("track").length, 1);
  cleanup();
});
