/**
 * `StaffSessionRecording`: trình phát bản ghi R2 cho staff không có lớp chữ chìm; hàng nút tải bật/tắt theo file có
 * sẵn của phần đang xem, ẩn hẳn với người không được tải (403). Chỉ assert số/chuỗi — không so DOM node với `null`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@/lib/api";
import type { RecordingDownloadPart, RecordingRiengFile, SessionRecording } from "@/lib/schemas";
import { renderWithRouter } from "../../test/kit.js";
import { StaffSessionRecording } from "./StaffSessionRecording.js";

const ready: SessionRecording = {
  status: "ready",
  parts: [
    { part: 1, url: "https://r2.example.test/p1.mp4?sig=1", expires_at: "2026-11-02T10:05:00Z" },
    { part: 2, url: "https://r2.example.test/p2.mp4?sig=2", expires_at: "2026-11-02T10:05:00Z" },
  ],
  chapters: [{ start_sec: 1440, title: "Vào bài" }],
};
const downloads: RecordingDownloadPart[] = [
  { part: 1, mp4: true, m4a: true, vtt: false, srt: false },
  { part: 2, mp4: true, m4a: false, vtt: true, srt: true },
];

const TZ = "Asia/Ho_Chi_Minh";
const khongRieng = async (): Promise<RecordingRiengFile[]> => [];

async function mount(props: Omit<Parameters<typeof StaffSessionRecording>[0], "timeZone"> & { timeZone?: string }) {
  await act(async () => {
    renderWithRouter(<StaffSessionRecording timeZone={TZ} fetchRieng={khongRieng} {...props} />);
  });
  return document.body;
}

test("bản R2 sẵn sàng: video không lớp chữ chìm, chương, nút tải trỏ route API của đúng phần", async () => {
  try {
    const container = await mount({ sessionId: 23, fetchRecording: async () => ready, fetchDownloads: async () => downloads });
    await waitFor(() => assert.equal(container.querySelectorAll("video").length, 1));
    assert.equal(container.querySelector("video")?.getAttribute("src"), "https://r2.example.test/p1.mp4?sig=1");
    assert.equal(screen.getAllByRole("tabpanel").length, 1, "hai phần: một tabpanel dùng chung cho các thẻ Phần");
    assert.equal(container.querySelectorAll("[class*=\"watermark\"]").length, 0);
    assert.equal(screen.queryAllByText(/@|hnca\.vn/).length, 0);
    assert.equal(screen.getAllByRole("button", { name: /Vào bài/ }).length, 1);

    await waitFor(() => assert.equal(screen.getAllByRole("link", { name: "Tải video (MP4)" }).length, 1));
    assert.equal(screen.getByRole("link", { name: "Tải video (MP4)" }).getAttribute("href"), "/v1/cohort-sessions/23/recording/download?part=1&kind=mp4");
    assert.equal(screen.getByRole("link", { name: "Âm thanh (M4A)" }).getAttribute("href"), "/v1/cohort-sessions/23/recording/download?part=1&kind=m4a");
    // Phụ đề chưa có ở phần 1: nút tắt, nói lý do, không có link.
    assert.equal(screen.queryAllByRole("link", { name: /Phụ đề/ }).length, 0);
    const vtt = screen.getByRole("button", { name: /Phụ đề VTT · Phụ đề chưa xong/ });
    assert.equal((vtt as HTMLButtonElement).disabled, true);

    // Đổi sang phần 2: video đổi nguồn, chương (tính từ đầu phần 1) ẩn, nút tải theo phần 2.
    await act(async () => {
      await userEvent.click(screen.getByRole("tab", { name: "Phần 2" }));
    });
    assert.equal(container.querySelector("video")?.getAttribute("src"), "https://r2.example.test/p2.mp4?sig=2");
    assert.equal(screen.queryAllByRole("button", { name: /Vào bài/ }).length, 0);
    assert.equal(screen.getByRole("link", { name: "Phụ đề SRT" }).getAttribute("href"), "/v1/cohort-sessions/23/recording/download?part=2&kind=srt");
    assert.equal((screen.getByRole("button", { name: /Âm thanh \(M4A\) · Chưa có âm thanh/ }) as HTMLButtonElement).disabled, true);
  } finally {
    cleanup();
  }
});

test("không được tải (403 ở danh sách file) ⇒ vẫn xem được, không có hàng nút tải", async () => {
  try {
    const container = await mount({
      sessionId: 23,
      fetchRecording: async () => ready,
      fetchDownloads: async () => {
        throw new ApiError(403, "forbidden", "Không có quyền.");
      },
    });
    await waitFor(() => assert.equal(container.querySelectorAll("video").length, 1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(screen.queryAllByRole("link", { name: /Tải|Phụ đề|Âm thanh/ }).length, 0);
    assert.equal(screen.queryAllByRole("button", { name: /Tải video/ }).length, 0);
    assert.equal(screen.queryAllByText(/ghi nhật ký/).length, 0);
  } finally {
    cleanup();
  }
});

test("đang xử lý ⇒ một câu chờ; chưa có bản ghi hoặc không xem được ⇒ không hiện gì", async () => {
  try {
    await mount({ sessionId: 1, fetchRecording: async () => ({ status: "processing", parts: [], chapters: [] }), fetchDownloads: async () => [] });
    await waitFor(() => assert.ok(screen.getByText(/Đang xử lý bản ghi Zoom/)));
  } finally {
    cleanup();
  }
  for (const fetchRecording of [
    async (): Promise<SessionRecording> => ({ status: "none", parts: [], chapters: [] }),
    async (): Promise<SessionRecording> => {
      throw new ApiError(403, "forbidden", "Không có quyền.");
    },
  ]) {
    try {
      const container = await mount({ sessionId: 1, fetchRecording, fetchDownloads: async () => [] });
      await waitFor(() => assert.equal(screen.queryAllByText(/Đang tải bản ghi/).length, 0));
      assert.equal(container.textContent, "");
    } finally {
      cleanup();
    }
  }
});

function tiengRieng(id: string, ten: string | null, laNhanSu: boolean, batDau = "2026-11-01T12:31:00Z", ketThuc = "2026-11-01T15:29:00Z", dungLuong: number | null = 8 * 1024 * 1024): RecordingRiengFile {
  return { id, loai: "tieng_rieng", ten_hien_thi: ten, la_nhan_su: laNhanSu, bat_dau: batDau, ket_thuc: ketThuc, dinh_dang: "m4a", dung_luong: dungLuong };
}
function khac(id: string, loai: string, dinhDang: string): RecordingRiengFile {
  return { id, loai, ten_hien_thi: null, la_nhan_su: false, bat_dau: null, ket_thuc: null, dinh_dang: dinhDang, dung_luong: 100 };
}

const tachKhung: RecordingDownloadPart[] = [
  { part: 1, mp4: true, m4a: true, vtt: true, srt: true, mp4_variants: ["shared_screen", "active_speaker", "gallery_view"] },
  { part: 2, mp4: true, m4a: false, vtt: false, srt: false, mp4_variants: [] },
];
const DOWNLOAD = "/v1/cohort-sessions/23/recording/download?part=1&kind=mp4";
const RIENG = "/v1/cohort-sessions/23/recording/rieng";

test("File khác của buổi: video tách khung đúng nhãn và link recording_type của phần đang xem; loại lạ ⇒ nhãn chung; đổi phần ⇒ nhóm ẩn", async () => {
  try {
    const container = await mount({ sessionId: 23, fetchRecording: async () => ready, fetchDownloads: async () => tachKhung, fetchRieng: async () => [khac("5", "chat", "txt")] });
    await waitFor(() => assert.equal(screen.getAllByRole("link", { name: "Video chỉ màn hình chia sẻ (MP4)" }).length, 1));
    assert.equal(screen.getByRole("link", { name: "Video chỉ màn hình chia sẻ (MP4)" }).getAttribute("href"), `${DOWNLOAD}&recording_type=shared_screen`);
    assert.equal(screen.getByRole("link", { name: "Video chỉ người nói (MP4)" }).getAttribute("href"), `${DOWNLOAD}&recording_type=active_speaker`);
    assert.equal(screen.getByRole("link", { name: "Video khác (MP4)" }).getAttribute("href"), `${DOWNLOAD}&recording_type=gallery_view`);
    assert.equal(screen.getAllByText("Chỉ giảng viên lớp và quản trị").length, 1);
    assert.equal(screen.getAllByText("Video tách khung").length, 1);
    assert.equal(screen.getAllByText(/Mỗi lần bấm tạo link mới, sống 5 phút, và được ghi nhật ký\. Tên file tải về không có tên người\./).length, 1);
    // Bốn nút tải cũ giữ nguyên chữ, không ký tự mũi tên đứng đầu; bản mp4 mặc định không có recording_type.
    assert.equal(screen.getByRole("link", { name: "Tải video (MP4)" }).textContent, "Tải video (MP4)");
    assert.equal(screen.getByRole("link", { name: "Tải video (MP4)" }).getAttribute("href"), DOWNLOAD);
    assert.equal(/[↓⬇]/.test(container.textContent ?? ""), false);

    await act(async () => {
      await userEvent.click(screen.getByRole("tab", { name: "Phần 2" }));
    });
    assert.equal(screen.queryAllByText("Video tách khung").length, 0, "phần 2 không có bản tách khung ⇒ ẩn nhóm");
    assert.equal(screen.queryAllByRole("link", { name: /Video chỉ|Video khác/ }).length, 0);
    assert.equal(screen.getAllByRole("link", { name: "Chat của buổi (TXT)" }).length, 1, "file riêng không phụ thuộc phần");
  } finally {
    cleanup();
  }
});

test("tiếng riêng từng người: 3 dòng đầu (nhân sự trước), chip Người đứng lớp, giờ theo múi giờ lớp + dung lượng, Xem thêm mở hết", async () => {
  try {
    const files = [
      tiengRieng("11", "Học viên 1", false),
      tiengRieng("12", "Học viên 2", false, "2026-11-01T12:30:00Z", "2026-11-01T15:30:00Z", 36 * 1024 * 1024),
      tiengRieng("13", "Giảng viên A", true, "2026-11-01T12:28:00Z", "2026-11-01T15:31:00Z", 84 * 1024 * 1024),
      tiengRieng("14", null, false, "2026-11-01T12:35:00Z", "2026-11-01T15:20:00Z", null),
      tiengRieng("15", "Giảng viên B", true),
    ];
    await mount({ sessionId: 23, fetchRecording: async () => ready, fetchDownloads: async () => downloads, fetchRieng: async () => files });
    await waitFor(() => assert.equal(screen.getAllByText("Tiếng riêng từng người · 5 file").length, 1));
    const dong = () => screen.getAllByRole("listitem").map((li) => li.textContent);
    // Nhân sự lên trước (giữ thứ tự API), rồi tới học viên; chỉ 3 dòng.
    assert.deepEqual(dong(), [
      "Giảng viên ANgười đứng lớp19:28 – 22:31 · 84 MBTải",
      "Giảng viên BNgười đứng lớp19:31 – 22:29 · 8 MBTải",
      "Học viên 119:31 – 22:29 · 8 MBTải",
    ]);
    assert.equal(screen.getAllByText("Người đứng lớp").length, 2);
    assert.equal(screen.getByRole("link", { name: "Tải tiếng riêng của Giảng viên A" }).getAttribute("href"), `${RIENG}/13/download`);

    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Xem thêm 2 người" }));
    });
    assert.equal(dong().length, 5);
    assert.equal(dong()[4], "Chưa rõ tên19:35 – 22:20Tải", "không có dung lượng thì không in thừa dấu nối");
    assert.equal(screen.queryAllByRole("button", { name: /Xem thêm/ }).length, 0);
    assert.equal(screen.getAllByRole("button", { name: "Thu gọn" }).length, 1);
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Thu gọn" }));
    });
    assert.equal(dong().length, 3);
  } finally {
    cleanup();
  }
});

test("tiếng riêng ít hơn 4 file ⇒ không có nút Xem thêm", async () => {
  try {
    await mount({ sessionId: 23, fetchRecording: async () => ready, fetchDownloads: async () => downloads, fetchRieng: async () => [tiengRieng("1", "A", true), tiengRieng("2", "B", false), tiengRieng("3", "C", false)] });
    await waitFor(() => assert.equal(screen.getAllByRole("listitem").length, 3));
    assert.equal(screen.queryAllByRole("button", { name: /Xem thêm|Thu gọn/ }).length, 0);
  } finally {
    cleanup();
  }
});

test("nhóm Khác: timeline, chat, tóm tắt, việc cần làm đúng nhãn và thứ tự; loại lạ ⇒ nhãn chung xếp sau cùng; mỗi file một link riêng", async () => {
  try {
    const files = [khac("24", "summary_buoc_tiep", "json"), khac("21", "xyz", "bin"), khac("22", "chat", "txt"), khac("23", "summary", "json"), khac("20", "timeline", "json")];
    await mount({ sessionId: 23, fetchRecording: async () => ready, fetchDownloads: async () => downloads, fetchRieng: async () => files });
    await waitFor(() => assert.equal(screen.getAllByText("Khác").length, 1));
    const links = screen.getAllByRole("link").filter((a) => (a.getAttribute("href") ?? "").startsWith(RIENG));
    assert.deepEqual(
      links.map((a) => [a.textContent, a.getAttribute("href")]),
      [
        ["Ai nói lúc nào (JSON)", `${RIENG}/20/download`],
        ["Chat của buổi (TXT)", `${RIENG}/22/download`],
        ["Tóm tắt AI (JSON)", `${RIENG}/23/download`],
        ["Việc cần làm tiếp (JSON)", `${RIENG}/24/download`],
        ["File khác (tải về)", `${RIENG}/21/download`],
      ],
    );
    assert.equal(screen.queryAllByText(/Tiếng riêng từng người/).length, 0, "không có tiếng riêng ⇒ ẩn nhóm");
  } finally {
    cleanup();
  }
});

test("không có gì để tải thêm, hoặc API file riêng trả 403 ⇒ không có khối File khác của buổi; hàng nút tải cũ vẫn còn", async () => {
  for (const fetchRieng of [
    async (): Promise<RecordingRiengFile[]> => [],
    async function forbidden(): Promise<RecordingRiengFile[]> {
      throw new ApiError(403, "forbidden", "Không có quyền.");
    },
  ]) {
    try {
      // `tachKhung` có bản MP4 tách khung ở phần 1: 403 của file riêng vẫn phải ẩn cả khối, không chừa nhóm video.
      await mount({ sessionId: 23, fetchRecording: async () => ready, fetchDownloads: async () => (fetchRieng.name === "forbidden" ? tachKhung : downloads), fetchRieng });
      await waitFor(() => assert.equal(screen.getAllByRole("link", { name: "Tải video (MP4)" }).length, 1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(screen.queryAllByText("File khác của buổi").length, 0);
      assert.equal(screen.queryAllByText("Chỉ giảng viên lớp và quản trị").length, 0);
      assert.equal(screen.queryAllByRole("link", { name: /Video chỉ|Video khác/ }).length, 0);
    } finally {
      cleanup();
    }
  }
});

test("lỗi mạng khi lấy file riêng ⇒ một câu báo, các nút tải khác không bị ảnh hưởng", async () => {
  try {
    await mount({
      sessionId: 23,
      fetchRecording: async () => ready,
      fetchDownloads: async () => downloads,
      fetchRieng: async () => {
        throw new ApiError(500, "server", "Lỗi.");
      },
    });
    await waitFor(() => assert.equal(screen.getAllByText("Không tải được danh sách file khác. Hãy tải lại trang.").length, 1));
    assert.equal(screen.getAllByRole("link", { name: "Tải video (MP4)" }).length, 1);
  } finally {
    cleanup();
  }
});

test("không được tải (403 ở danh sách file) ⇒ không có khối File khác kể cả khi file riêng có dữ liệu", async () => {
  try {
    await mount({
      sessionId: 23,
      fetchRecording: async () => ready,
      fetchDownloads: async () => {
        throw new ApiError(403, "forbidden", "Không có quyền.");
      },
      fetchRieng: async () => [tiengRieng("1", "A", true)],
    });
    await waitFor(() => assert.equal(screen.getAllByRole("tab", { name: "Phần 2" }).length, 1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(screen.queryAllByText("File khác của buổi").length, 0);
    assert.equal(screen.queryAllByRole("link", { name: /Tải tiếng riêng/ }).length, 0);
  } finally {
    cleanup();
  }
});
