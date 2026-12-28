/**
 * `SessionRecordingSection` (T8): bản R2 thắng link dán tay; không có R2 thì hành vi cũ; xin URL mới khi `<video>` báo
 * lỗi và tua về giây đang xem; ngừng sau `MAX_LIEN_TIEP_LOI_PHAT` lần liên tiếp.
 *
 * Chỉ assert số/chuỗi — không `assert.equal(<DOM node>, null)` (một lần so DOM node thất bại làm sập máy).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiError } from "@/lib/api";
import { GHI_HINH_CHUA_XEM_DUOC, GHI_HINH_DANG_CHUAN_BI, GHI_HINH_DANG_TAI, GHI_HINH_LOI_PHAT } from "@/lib/messages";
import type { SessionRecording } from "@/lib/schemas";
import type { SessionMediaDisplay } from "@/lib/session-media";
import { MAX_LIEN_TIEP_LOI_PHAT, PHAT_TIEN_TOI_THIEU_GIAY, SessionRecordingSection } from "./SessionRecording.js";

const LEGACY_EMBED: SessionMediaDisplay = { kind: "embed", media: { provider: "youtube", video_id: "abc12345678" } };
const LEGACY_AWAITING: SessionMediaDisplay = { kind: "awaiting_recording" };

const legacyTrace: string[] = [];
function renderLegacy(display: SessionMediaDisplay) {
  legacyTrace.push(display.kind);
  return <p>LEGACY:{display.kind}</p>;
}

function recording(urls: readonly string[], status: SessionRecording["status"] = "ready"): SessionRecording {
  return { status, parts: urls.map((url, i) => ({ part: i + 1, url, expires_at: "2099-01-01T00:00:00.000Z" })) };
}

function mount(legacy: SessionMediaDisplay, fetchRecording: (id: number) => Promise<SessionRecording>) {
  legacyTrace.length = 0;
  render(
    <SessionRecordingSection
      sessionId={77}
      legacyDisplay={legacy}
      renderLegacy={renderLegacy}
      title="Ghi hình — Buổi 3"
      watermarkText="hocvien@example.test"
      fetchRecording={fetchRecording}
      fetchTranscript={async () => {
        throw new Error("spec T8 không đi qua mạng");
      }}
      loadPlyr={async () => {
        throw new Error("spec T8 không nạp Plyr: đo hành vi của <video> gốc");
      }}
    />,
  );
}

function video(): HTMLVideoElement {
  return screen.getByTitle("Ghi hình — Buổi 3") as HTMLVideoElement;
}

/** jsdom không nạp media nên `currentTime` không tự đổi: gắn giá trị thật để đo việc đọc/ghi. */
function giaLapThoiDiem(el: HTMLVideoElement, giay: number): { ghi: number[] } {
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
  return { ghi };
}

test("bản R2 ready thắng link dán tay: có <video controls playsinline preload=metadata>, không crossorigin, không iframe", async () => {
  mount(LEGACY_EMBED, async () => recording(["https://r2.test/a"]));
  await waitFor(() => assert.equal(screen.queryAllByTitle("Ghi hình — Buổi 3").length, 1));
  const v = video();
  assert.equal(v.tagName, "VIDEO");
  assert.equal(v.getAttribute("src"), "https://r2.test/a");
  assert.equal(v.hasAttribute("controls"), true);
  assert.equal(v.hasAttribute("playsinline"), true);
  assert.equal(v.getAttribute("preload"), "metadata");
  assert.equal(v.hasAttribute("crossorigin"), false);
  assert.equal(legacyTrace.length, 0);
  assert.equal(document.querySelectorAll("iframe").length, 0);
  assert.equal(screen.queryAllByText("hocvien@example.test").length, 1);
  cleanup();
});

test("trong lúc hỏi máy chủ chỉ hiện chữ đang tải, chưa dựng link dán tay", async () => {
  let xong: (r: SessionRecording) => void = () => {};
  mount(LEGACY_EMBED, () => new Promise<SessionRecording>((ok) => (xong = ok)));
  assert.equal(screen.queryAllByText(GHI_HINH_DANG_TAI).length, 1);
  assert.equal(legacyTrace.length, 0);
  await act(async () => xong(recording(["https://r2.test/a"])));
  assert.equal(screen.queryAllByText(GHI_HINH_DANG_TAI).length, 0);
  cleanup();
});

test("không có bản R2 (200 none) ⇒ giữ nguyên hành vi cũ", async () => {
  mount(LEGACY_EMBED, async () => recording([], "none"));
  await waitFor(() => assert.deepEqual(legacyTrace, ["embed"]));
  assert.equal(screen.queryAllByText("LEGACY:embed").length, 1);
  assert.equal(screen.queryAllByTitle("Ghi hình — Buổi 3").length, 0);
  cleanup();
});

test("404 (chưa có bản R2) ⇒ giữ nguyên hành vi cũ: link giảng viên dán tay vẫn hiện, câu chờ vẫn hiện", async () => {
  mount(LEGACY_EMBED, async () => {
    throw new ApiError(404, "not_found", "Không tìm thấy", "NOT_FOUND");
  });
  await waitFor(() => assert.deepEqual(legacyTrace, ["embed"]));
  assert.equal(screen.queryAllByText("LEGACY:embed").length, 1);
  assert.equal(screen.queryAllByText(GHI_HINH_CHUA_XEM_DUOC).length + screen.queryAllByText(GHI_HINH_LOI_PHAT).length, 0);
  cleanup();

  mount(LEGACY_AWAITING, async () => {
    throw new ApiError(404, "not_found", "Không tìm thấy", "NOT_FOUND");
  });
  await waitFor(() => assert.equal(screen.queryAllByText("LEGACY:awaiting_recording").length, 1));
  cleanup();
});

test("403 ⇒ không link cũ, không video; chỉ một câu trung tính, không lộ mã lỗi hay chi tiết", async () => {
  mount(LEGACY_EMBED, async () => {
    throw new ApiError(403, "forbidden", "Bạn không có quyền xem bản ghi buổi học này.", "FORBIDDEN", { reason: "chi-tiet-noi-bo" });
  });
  await waitFor(() => assert.equal(screen.queryAllByText(GHI_HINH_CHUA_XEM_DUOC).length, 1));
  assert.deepEqual(legacyTrace, [], "người API đã từ chối không được thấy link dán tay");
  assert.equal(screen.queryAllByText("LEGACY:embed").length, 0);
  assert.equal(screen.queryAllByTitle("Ghi hình — Buổi 3").length, 0);
  const text = document.body.textContent ?? "";
  assert.equal(/403|FORBIDDEN|chi-tiet-noi-bo/.test(text), false, "chữ hiện ra không chứa mã lỗi hay chi tiết");
  cleanup();
});

test("lỗi mạng hoặc 5xx ⇒ không biết quyền nên không bung link cũ: báo lỗi để tải lại", async () => {
  for (const loi of [new ApiError(0, "network", "mạng đứt"), new ApiError(502, "server", "bad gateway", "UPSTREAM"), new Error("lạ")]) {
    mount(LEGACY_EMBED, async () => {
      throw loi;
    });
    await waitFor(() => assert.equal(screen.queryAllByText(GHI_HINH_LOI_PHAT).length, 1));
    assert.deepEqual(legacyTrace, []);
    assert.equal(screen.queryAllByText("LEGACY:embed").length, 0);
    assert.equal(screen.queryAllByTitle("Ghi hình — Buổi 3").length, 0);
    cleanup();
  }
});


test("đang chép (processing) và chưa có link dán tay: hiện câu 'đang được chuẩn bị'", async () => {
  mount(LEGACY_AWAITING, async () => recording([], "processing"));
  await waitFor(() => assert.equal(screen.queryAllByText(GHI_HINH_DANG_CHUAN_BI).length, 1));
  assert.equal(legacyTrace.length, 0);
  cleanup();
});

test("nhiều phần: thẻ Phần 1/Phần 2; bấm Phần 2 đổi src và đặt lại bộ đếm lỗi", async () => {
  mount(LEGACY_AWAITING, async () => recording(["https://r2.test/p1", "https://r2.test/p2"]));
  await waitFor(() => assert.equal(screen.queryAllByRole("tab", { name: /Phần/ }).length, 2));
  assert.equal(video().getAttribute("src"), "https://r2.test/p1");
  fireEvent.click(screen.getByRole("tab", { name: "Phần 2" }));
  assert.equal(video().getAttribute("src"), "https://r2.test/p2");
  assert.equal(screen.getByRole("tab", { name: "Phần 2" }).getAttribute("aria-selected"), "true");
  assert.equal(screen.getByRole("tab", { name: "Phần 1" }).getAttribute("aria-selected"), "false");
  assert.equal(screen.getByRole("tabpanel").getAttribute("aria-labelledby"), screen.getByRole("tab", { name: "Phần 2" }).id);
  cleanup();
});

test("một phần: không vẽ thẻ chọn phần", async () => {
  mount(LEGACY_AWAITING, async () => recording(["https://r2.test/p1"]));
  await waitFor(() => assert.equal(screen.queryAllByTitle("Ghi hình — Buổi 3").length, 1));
  assert.equal(screen.queryAllByRole("tab", { name: /Phần/ }).length, 0);
  assert.equal(screen.queryAllByRole("tabpanel").length, 0, "một phần: không có tabpanel đứng một mình");
  cleanup();
});

test("error ⇒ xin URL mới, thay src, tua về giây đang xem sau khi nạp xong metadata", async () => {
  const goi: number[] = [];
  const luot = [recording(["https://r2.test/cu"]), recording(["https://r2.test/moi"])];
  mount(LEGACY_AWAITING, async (id) => {
    goi.push(id);
    return luot[Math.min(goi.length - 1, luot.length - 1)] as SessionRecording;
  });
  await waitFor(() => assert.equal(screen.queryAllByTitle("Ghi hình — Buổi 3").length, 1));
  const { ghi } = giaLapThoiDiem(video(), 123.5);

  await act(async () => {
    fireEvent.error(video());
  });
  await waitFor(() => assert.equal(video().getAttribute("src"), "https://r2.test/moi"));
  assert.deepEqual(goi, [77, 77]);
  assert.equal(ghi.length, 0, "chưa nạp xong metadata thì chưa được tua");

  fireEvent.loadedMetadata(video());
  assert.deepEqual(ghi, [123.5]);
  cleanup();
});

test(`lỗi liên tiếp quá ${MAX_LIEN_TIEP_LOI_PHAT} lần: ngừng xin URL và báo lỗi tiếng Việt`, async () => {
  let dem = 0;
  mount(LEGACY_AWAITING, async () => {
    dem += 1;
    return recording([`https://r2.test/v${dem}`]);
  });
  await waitFor(() => assert.equal(screen.queryAllByTitle("Ghi hình — Buổi 3").length, 1));
  for (let i = 1; i <= MAX_LIEN_TIEP_LOI_PHAT; i += 1) {
    await act(async () => {
      fireEvent.error(video());
    });
    await waitFor(() => assert.equal(video().getAttribute("src"), `https://r2.test/v${i + 1}`));
  }
  assert.equal(dem, 1 + MAX_LIEN_TIEP_LOI_PHAT);
  await act(async () => {
    fireEvent.error(video());
  });
  await waitFor(() => assert.equal(screen.queryAllByText(GHI_HINH_LOI_PHAT).length, 1));
  assert.equal(dem, 1 + MAX_LIEN_TIEP_LOI_PHAT, "lần thứ tư không được gọi máy chủ thêm");
  assert.equal(screen.queryAllByTitle("Ghi hình — Buổi 3").length, 0);
  cleanup();
});

test("phát qua mốc lỗi (timeupdate) thì bộ đếm lỗi về 0: lỗi cách quãng không bị cộng dồn", async () => {
  let dem = 0;
  mount(LEGACY_AWAITING, async () => {
    dem += 1;
    return recording([`https://r2.test/v${dem}`]);
  });
  await waitFor(() => assert.equal(screen.queryAllByTitle("Ghi hình — Buổi 3").length, 1));
  giaLapThoiDiem(video(), 10);
  for (let i = 1; i <= MAX_LIEN_TIEP_LOI_PHAT + 2; i += 1) {
    await act(async () => {
      fireEvent.error(video());
    });
    await waitFor(() => assert.equal(video().getAttribute("src"), `https://r2.test/v${i + 1}`));
    fireEvent.loadedMetadata(video());
    // Phát thật sự tiến triển: qua mốc lúc lỗi ít nhất PHAT_TIEN_TOI_THIEU_GIAY giây.
    video().currentTime = 10 + i * (PHAT_TIEN_TOI_THIEU_GIAY + 1);
    fireEvent.timeUpdate(video());
  }
  assert.equal(screen.queryAllByText(GHI_HINH_LOI_PHAT).length, 0);
  assert.equal(dem, 1 + MAX_LIEN_TIEP_LOI_PHAT + 2);
  cleanup();
});

test(`metadata tải được nhưng phát vẫn lỗi lặp lại: sau ${MAX_LIEN_TIEP_LOI_PHAT} lần xin URL thì báo lỗi tiếng Việt, không xin nữa`, async () => {
  let dem = 0;
  mount(LEGACY_AWAITING, async () => {
    dem += 1;
    return recording([`https://r2.test/v${dem}`]);
  });
  await waitFor(() => assert.equal(screen.queryAllByTitle("Ghi hình — Buổi 3").length, 1));
  const { ghi } = giaLapThoiDiem(video(), 42);
  for (let i = 1; i <= MAX_LIEN_TIEP_LOI_PHAT; i += 1) {
    await act(async () => {
      fireEvent.error(video());
    });
    await waitFor(() => assert.equal(video().getAttribute("src"), `https://r2.test/v${i + 1}`));
    // Metadata nạp được và tua về giây cũ được, nhưng phát không đi tiếp: timeupdate chỉ báo đúng mốc cũ, chưa qua nổi.
    fireEvent.loadedMetadata(video());
    fireEvent.timeUpdate(video());
  }
  assert.equal(dem, 1 + MAX_LIEN_TIEP_LOI_PHAT);
  assert.equal(ghi.length, MAX_LIEN_TIEP_LOI_PHAT, "mỗi lần nạp lại đều tua về giây đang xem");
  await act(async () => {
    fireEvent.error(video());
  });
  await waitFor(() => assert.equal(screen.queryAllByText(GHI_HINH_LOI_PHAT).length, 1));
  assert.equal(dem, 1 + MAX_LIEN_TIEP_LOI_PHAT, "lần thứ tư không được gọi máy chủ thêm");
  assert.equal(screen.queryAllByTitle("Ghi hình — Buổi 3").length, 0);
  cleanup();
});

test("xin URL mới lỗi (403/mạng) ⇒ báo lỗi ngay, không kẹt", async () => {
  let dem = 0;
  mount(LEGACY_AWAITING, async () => {
    dem += 1;
    if (dem > 1) throw new Error("403");
    return recording(["https://r2.test/a"]);
  });
  await waitFor(() => assert.equal(screen.queryAllByTitle("Ghi hình — Buổi 3").length, 1));
  await act(async () => {
    fireEvent.error(video());
  });
  await waitFor(() => assert.equal(screen.queryAllByText(GHI_HINH_LOI_PHAT).length, 1));
  cleanup();
});

test("chương (T12): hiện ở phần 1, bấm thì tua tới giây của chương; chương đang phát được đánh dấu; phần 2 không có chương", async () => {
  mount(LEGACY_AWAITING, async () => ({
    ...recording(["https://r2.test/a", "https://r2.test/b"]),
    chapters: [
      { start_sec: 1440, title: "Vào bài" },
      { start_sec: 2400, title: "Thực hành" },
    ],
  }));
  await waitFor(() => assert.equal(screen.queryAllByTitle("Ghi hình — Buổi 3").length, 1));
  const nhom = screen.getByRole("group", { name: "Chương của ghi hình" });
  const nut = Array.from(nhom.querySelectorAll("button")).map((b) => b.textContent);
  assert.deepEqual(nut, ["24:00Vào bài", "40:00Thực hành"]);

  const v = video();
  const { ghi } = giaLapThoiDiem(v, 0);
  Object.defineProperty(v, "play", { configurable: true, value: () => Promise.resolve() });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Vào bài/ }));
  });
  assert.deepEqual(ghi, [1440]);
  await act(async () => {
    fireEvent.timeUpdate(v);
  });
  assert.equal(screen.getByRole("button", { name: /Vào bài/ }).getAttribute("aria-current"), "true");
  assert.equal(screen.getByRole("button", { name: /Thực hành/ }).getAttribute("aria-current"), null);

  await act(async () => {
    fireEvent.click(screen.getByRole("tab", { name: "Phần 2" }));
  });
  assert.equal(screen.queryAllByRole("group", { name: "Chương của ghi hình" }).length, 0);
  cleanup();
});

test("API cũ chưa trả `chapters` ⇒ trình phát vẫn chạy, không có khối chương", async () => {
  mount(LEGACY_AWAITING, async () => recording(["https://r2.test/a"]));
  await waitFor(() => assert.equal(screen.queryAllByTitle("Ghi hình — Buổi 3").length, 1));
  assert.equal(screen.queryAllByRole("group", { name: "Chương của ghi hình" }).length, 0);
  cleanup();
});
