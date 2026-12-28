/**
 * Phụ đề `<track>` và khung chữ chạy theo video (T9b) trên `SessionRecordingSection`: dòng sáng theo `timeupdate`, bấm dòng
 * tua video, 404/403 ẩn hết, đổi phần đổi track, tự cuộn tạm dừng 5 giây sau khi người xem cuộn.
 *
 * Chỉ assert số/chuỗi — không `assert.equal(<DOM node>, null)` (một lần so DOM node thất bại làm sập máy).
 */

import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiError } from "@/lib/api";
import { GHI_HINH_CHUA_XEM_DUOC } from "@/lib/messages";
import type { SessionRecording } from "@/lib/schemas";
import { SessionRecordingSection } from "./SessionRecording.js";
import { TAM_DUNG_TU_CUON_MS } from "./SessionTranscript.js";

const TITLE = "Ghi hình — Buổi 3";

const VTT = [
  "WEBVTT",
  "",
  "00:00:00.000 --> 00:00:04.000",
  "<v Cô Hạnh>Chào cả lớp.",
  "",
  "00:00:05.000 --> 00:00:09.000",
  "<v Minh>Em nghe rõ ạ.",
  "",
  "00:00:12.000 --> 00:00:15.000",
  "<v Cô Hạnh>Mình bắt đầu bài hôm nay.",
  "",
  "00:01:10.000 --> 00:01:14.000",
  "<v Lan>Cho em hỏi về useEffect.",
  "",
  "00:01:20.000 --> 00:01:25.000",
  "Không có tên người nói.",
  "",
  "00:02:00.000 --> 00:02:04.000",
  "<v Cô Hạnh>Hết giờ.",
  "",
].join("\n");

const VTT_PHAN_2 = "WEBVTT\n\n00:00:03.000 --> 00:00:06.000\n<v Cô Hạnh>Phần hai bắt đầu.\n";

function recording(...urls: string[]): SessionRecording {
  return { status: "ready", parts: urls.map((url, i) => ({ part: i + 1, url, expires_at: "2099-01-01T00:00:00.000Z" })) };
}

type FetchTranscript = (sessionId: number, part: number) => Promise<string>;

/** Spec này đo khung chữ và `<track>` trên `<video>` gốc; Plyr không chạy trong jsdom nên coi như không nạp được. */
const khongNapPlyr = async (): Promise<never> => {
  throw new Error("spec T9b không nạp Plyr");
};

function mount(fetchTranscript: FetchTranscript, parts: readonly string[] = ["https://r2.test/p1"]) {
  render(
    <SessionRecordingSection
      sessionId={77}
      legacyDisplay={{ kind: "awaiting_recording" }}
      renderLegacy={() => <p>LEGACY</p>}
      title={TITLE}
      watermarkText="hocvien@example.test"
      fetchRecording={async () => recording(...parts)}
      fetchTranscript={fetchTranscript}
      loadPlyr={khongNapPlyr}
    />,
  );
}

function video(): HTMLVideoElement {
  return screen.getByTitle(TITLE) as HTMLVideoElement;
}

/** jsdom không nạp media nên `currentTime` không tự đổi, `play` không có: gắn bản thật để đo việc đọc/ghi. */
function giaLapTrinhPhat(el: HTMLVideoElement): { ghi: number[]; soLanPhat: () => number; datThoiDiem: (giay: number) => void } {
  const ghi: number[] = [];
  let hienTai = 0;
  let soLanPhat = 0;
  Object.defineProperty(el, "currentTime", {
    configurable: true,
    get: () => hienTai,
    set: (v: number) => {
      hienTai = v;
      ghi.push(v);
    },
  });
  Object.defineProperty(el, "play", {
    configurable: true,
    value: () => {
      soLanPhat += 1;
      return Promise.resolve();
    },
  });
  return {
    ghi,
    soLanPhat: () => soLanPhat,
    datThoiDiem: (giay) => {
      hienTai = giay;
    },
  };
}

function cacDong(): HTMLElement[] {
  return screen.queryAllByRole("button", { name: /\d\d:\d\d/ });
}

function dongDangSang(): string[] {
  return cacDong()
    .filter((b) => b.getAttribute("aria-current") === "true")
    .map((b) => b.textContent ?? "");
}

async function mountCoChu(parts?: readonly string[]) {
  mount(async (_id, part) => (part === 2 ? VTT_PHAN_2 : VTT), parts);
  await waitFor(() => assert.equal(cacDong().length > 0, true));
}

test("có transcript: <track kind=subtitles srclang=vi label=Tiếng Việt default> trỏ đúng đường dẫn của phần đang phát, video không crossorigin", async () => {
  await mountCoChu();
  const tracks = document.querySelectorAll("track");
  assert.equal(tracks.length, 1);
  const t = tracks[0] as HTMLTrackElement;
  assert.equal(t.getAttribute("kind"), "subtitles");
  assert.equal(t.getAttribute("srclang"), "vi");
  assert.equal(t.getAttribute("label"), "Tiếng Việt");
  assert.equal(t.hasAttribute("default"), true);
  assert.equal(t.getAttribute("src"), "/v1/me/cohort-sessions/77/transcript?part=1");
  assert.equal(t.parentElement?.tagName, "VIDEO");
  assert.equal(video().hasAttribute("crossorigin"), false);
});

test("khung chữ: mỗi cue một dòng có mốc mm:ss, tên người nói và chữ; cue không tên chỉ có chữ", async () => {
  await mountCoChu();
  const dong = cacDong();
  assert.equal(dong.length, 6);
  assert.equal(dong[0]?.textContent, "00:00Cô Hạnh: Chào cả lớp.");
  assert.equal(dong[3]?.textContent, "01:10Lan: Cho em hỏi về useEffect.");
  assert.equal(dong[4]?.textContent, "01:20Không có tên người nói.");
  assert.equal(dong[0]?.tagName, "BUTTON");
  assert.equal(dongDangSang().length, 0, "chưa phát thì chưa dòng nào sáng");
});

test("timeupdate tới giữa cue 2 ⇒ đúng một dòng sáng, là cue 2", async () => {
  await mountCoChu();
  const tp = giaLapTrinhPhat(video());
  tp.datThoiDiem(7);
  fireEvent.timeUpdate(video());
  assert.deepEqual(dongDangSang(), ["00:05Minh: Em nghe rõ ạ."]);
});

test("giữa hai cue (giây 10, cue 2 đã hết, cue 3 chưa tới) ⇒ giữ sáng dòng trước", async () => {
  await mountCoChu();
  const tp = giaLapTrinhPhat(video());
  tp.datThoiDiem(7);
  fireEvent.timeUpdate(video());
  tp.datThoiDiem(10);
  fireEvent.timeUpdate(video());
  assert.deepEqual(dongDangSang(), ["00:05Minh: Em nghe rõ ạ."]);
  tp.datThoiDiem(12.5);
  fireEvent.timeUpdate(video());
  assert.deepEqual(dongDangSang(), ["00:12Cô Hạnh: Mình bắt đầu bài hôm nay."]);
});

test("bấm dòng 3 ⇒ currentTime đúng start cue 3 (12 giây) và video được phát", async () => {
  await mountCoChu();
  const tp = giaLapTrinhPhat(video());
  fireEvent.click(cacDong()[2] as HTMLElement);
  assert.deepEqual(tp.ghi, [12]);
  assert.equal(tp.soLanPhat(), 1);
});

test("trình duyệt từ chối play() ⇒ vẫn tua, không ném lỗi", async () => {
  await mountCoChu();
  const tp = giaLapTrinhPhat(video());
  Object.defineProperty(video(), "play", { configurable: true, value: () => Promise.reject(new Error("NotAllowedError")) });
  fireEvent.click(cacDong()[3] as HTMLElement);
  await act(async () => {});
  assert.deepEqual(tp.ghi, [70]);
});

test("404 TRANSCRIPT_NOT_READY ⇒ 0 dòng khung, 0 phần tử track, video vẫn phát", async () => {
  let da = 0;
  mount(async () => {
    da += 1;
    throw new ApiError(404, "not_found", "Chưa có transcript.", "TRANSCRIPT_NOT_READY");
  });
  await waitFor(() => assert.equal(screen.queryAllByTitle(TITLE).length, 1));
  await waitFor(() => assert.equal(da, 1));
  await act(async () => {});
  assert.equal(cacDong().length, 0);
  assert.equal(screen.queryAllByRole("region").length, 0);
  assert.equal(document.querySelectorAll("track").length, 0);
  assert.equal(video().getAttribute("src"), "https://r2.test/p1");
});

test("403 ⇒ 0 dòng khung, 0 phần tử track, không câu báo lỗi", async () => {
  let da = 0;
  mount(async () => {
    da += 1;
    throw new ApiError(403, "forbidden", "Không có quyền.");
  });
  await waitFor(() => assert.equal(da, 1));
  await act(async () => {});
  assert.equal(cacDong().length, 0);
  assert.equal(document.querySelectorAll("track").length, 0);
  assert.equal(screen.queryAllByRole("alert").length, 0);
});

test("bản ghi bị 403 (không có video) ⇒ không track, không khung chữ và không hỏi transcript", async () => {
  let hoiTranscript = 0;
  render(
    <SessionRecordingSection
      sessionId={77}
      legacyDisplay={{ kind: "awaiting_recording" }}
      renderLegacy={() => <p>LEGACY</p>}
      title={TITLE}
      watermarkText="hocvien@example.test"
      fetchRecording={async () => {
        throw new ApiError(403, "forbidden", "Bạn không có quyền xem bản ghi buổi học này.");
      }}
      fetchTranscript={async () => {
        hoiTranscript += 1;
        return VTT;
      }}
    />,
  );
  await waitFor(() => assert.equal(screen.queryAllByText(GHI_HINH_CHUA_XEM_DUOC).length, 1));
  assert.equal(document.querySelectorAll("video").length, 0);
  assert.equal(document.querySelectorAll("track").length, 0);
  assert.equal(cacDong().length, 0);
  assert.equal(hoiTranscript, 0);
});

test("lỗi mạng hoặc VTT hỏng (proxy trả HTML) ⇒ cũng ẩn", async () => {
  mount(async () => {
    throw new ApiError(0, "network", "đứt mạng");
  });
  await waitFor(() => assert.equal(screen.queryAllByTitle(TITLE).length, 1));
  await act(async () => {});
  assert.equal(document.querySelectorAll("track").length, 0);
  cleanup();

  mount(async () => "<html>502 Bad Gateway</html>");
  await waitFor(() => assert.equal(screen.queryAllByTitle(TITLE).length, 1));
  await act(async () => {});
  assert.equal(cacDong().length, 0);
  assert.equal(document.querySelectorAll("track").length, 0);
});

test("đổi sang Phần 2 ⇒ xin transcript phần 2, track.src chứa part=2, khung đổi sang chữ phần 2 và hết dòng sáng cũ", async () => {
  const hoi: number[] = [];
  mount(
    async (_id, part) => {
      hoi.push(part);
      return part === 2 ? VTT_PHAN_2 : VTT;
    },
    ["https://r2.test/p1", "https://r2.test/p2"],
  );
  await waitFor(() => assert.equal(cacDong().length, 6));
  assert.equal(document.querySelector("track")?.getAttribute("src"), "/v1/me/cohort-sessions/77/transcript?part=1");
  const tp = giaLapTrinhPhat(video());
  tp.datThoiDiem(2);
  fireEvent.timeUpdate(video());
  assert.deepEqual(dongDangSang(), ["00:00Cô Hạnh: Chào cả lớp."]);

  fireEvent.click(screen.getByRole("tab", { name: "Phần 2" }));
  await waitFor(() => assert.equal(cacDong().length, 1));
  assert.equal(document.querySelector("track")?.getAttribute("src"), "/v1/me/cohort-sessions/77/transcript?part=2");
  assert.equal(cacDong()[0]?.textContent, "00:03Cô Hạnh: Phần hai bắt đầu.");
  assert.equal(dongDangSang().length, 0, "dòng sáng của phần 1 (chỉ số 0) không được sang phần 2 (cũng có cue chỉ số 0)");
  assert.deepEqual(hoi, [1, 2]);
});

test("phần 2 chưa có chữ (404) trong khi phần 1 có ⇒ phần 2 không track, không khung", async () => {
  mount(
    async (_id, part) => {
      if (part === 2) throw new ApiError(404, "not_found", "Chưa có.");
      return VTT;
    },
    ["https://r2.test/p1", "https://r2.test/p2"],
  );
  await waitFor(() => assert.equal(cacDong().length, 6));
  fireEvent.click(screen.getByRole("tab", { name: "Phần 2" }));
  await waitFor(() => assert.equal(cacDong().length, 0));
  assert.equal(document.querySelectorAll("track").length, 0);
});

/** jsdom không có layout: gắn kích thước giả để đo công thức "đưa dòng vào giữa khung". */
function giaLapBoCuc(): HTMLElement {
  const khung = screen.getByRole("region");
  Object.defineProperty(khung, "clientHeight", { configurable: true, value: 200 });
  cacDong().forEach((btn, i) => {
    const li = btn.parentElement as HTMLElement;
    Object.defineProperty(li, "offsetTop", { configurable: true, value: i * 40 });
    Object.defineProperty(li, "offsetHeight", { configurable: true, value: 40 });
  });
  return khung;
}

test("tự cuộn đưa dòng đang phát vào giữa khung; người xem cuộn thì dừng đúng 5 giây rồi tự cuộn lại (đồng hồ giả)", async () => {
  await mountCoChu();
  const khung = giaLapBoCuc();
  const tp = giaLapTrinhPhat(video());
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    tp.datThoiDiem(72); // cue 4: offsetTop 120 + 20 - 100 = 40
    fireEvent.timeUpdate(video());
    assert.equal(khung.scrollTop, 40);

    fireEvent.wheel(khung);
    tp.datThoiDiem(82); // cue 5: sẽ là 160 + 20 - 100 = 80
    fireEvent.timeUpdate(video());
    assert.equal(dongDangSang().length, 1);
    assert.equal(khung.scrollTop, 40, "đang tạm dừng thì không được kéo khung");

    mock.timers.tick(TAM_DUNG_TU_CUON_MS - 1);
    assert.equal(khung.scrollTop, 40, "chưa đủ 5 giây");
    mock.timers.tick(1);
    assert.equal(khung.scrollTop, 80, "đủ 5 giây ⇒ quay lại dòng đang phát");

    tp.datThoiDiem(125); // cue 6: 200 + 20 - 100 = 120
    fireEvent.timeUpdate(video());
    assert.equal(khung.scrollTop, 120, "hết tạm dừng thì lại tự cuộn theo video");
  } finally {
    mock.timers.reset();
  }
});

test("người xem cuộn lần nữa trong lúc tạm dừng ⇒ 5 giây tính lại từ lần cuộn cuối", async () => {
  await mountCoChu();
  const khung = giaLapBoCuc();
  const tp = giaLapTrinhPhat(video());
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    tp.datThoiDiem(72);
    fireEvent.timeUpdate(video());
    fireEvent.touchMove(khung);
    mock.timers.tick(3000);
    fireEvent.touchMove(khung);
    tp.datThoiDiem(125);
    fireEvent.timeUpdate(video());
    mock.timers.tick(3000);
    assert.equal(khung.scrollTop, 40, "mới 3 giây từ lần cuộn cuối");
    mock.timers.tick(2000);
    assert.equal(khung.scrollTop, 120);
  } finally {
    mock.timers.reset();
  }
});

test("bấm một dòng không bị tính là người xem tự cuộn: khung vẫn theo video sau đó", async () => {
  await mountCoChu();
  const khung = giaLapBoCuc();
  const tp = giaLapTrinhPhat(video());
  fireEvent.click(cacDong()[3] as HTMLElement);
  tp.datThoiDiem(72);
  fireEvent.timeUpdate(video());
  assert.equal(khung.scrollTop, 40);
});
