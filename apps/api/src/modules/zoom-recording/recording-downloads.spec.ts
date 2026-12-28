import type { DownloadFileRow } from "./zoom-recording.repository";
import { buildDownloadParts, recordingFileName } from "./recording-downloads.service";
import { vttToSrt } from "./vtt-to-srt";

describe("vttToSrt", () => {
  it("bỏ header WEBVTT, NOTE, STYLE; đổi dấu chấm thành dấu phẩy; đánh số lại từ 1", () => {
    const vtt = [
      "WEBVTT - bản chữ",
      "",
      "NOTE ghi chú của dịch vụ",
      "",
      "STYLE",
      "::cue { color: white }",
      "",
      "cue-7",
      "00:00:01.000 --> 00:00:03.500 align:start position:10%",
      "Xin chào cả lớp",
      "",
      "00:01:02.250 --> 00:01:04.000",
      "<v Thầy Lực>Hôm nay mình học TCREI</v>",
      "dòng thứ hai",
      "",
    ].join("\r\n");
    expect(vttToSrt(vtt)).toBe(
      [
        "1",
        "00:00:01,000 --> 00:00:03,500",
        "Xin chào cả lớp",
        "",
        "2",
        "00:01:02,250 --> 00:01:04,000",
        "Hôm nay mình học TCREI",
        "dòng thứ hai",
        "",
      ].join("\n"),
    );
  });

  it("mốc không có giờ (MM:SS.mmm) được thêm 00:, giờ hai chữ số trở lên giữ nguyên", () => {
    expect(vttToSrt("WEBVTT\n\n01:02.003 --> 101:00:00.000\nA\n")).toBe("1\n00:01:02,003 --> 101:00:00,000\nA\n");
  });

  it("bỏ cue không có chữ và cue có mốc sai dạng; không đánh số lỗ", () => {
    const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n\n00:00:03.000 --> 00:00:04\nsai\n\n00:00:05.000 --> 00:00:06.000\nđúng\n";
    expect(vttToSrt(vtt)).toBe("1\n00:00:05,000 --> 00:00:06,000\nđúng\n");
  });

  it("có BOM đầu file vẫn nhận ra header", () => {
    expect(vttToSrt("\uFEFFWEBVTT\n\n00:00:00.000 --> 00:00:01.000\nA")).toBe("1\n00:00:00,000 --> 00:00:01,000\nA\n");
  });

  it("VTT rỗng ⇒ chuỗi rỗng", () => {
    expect(vttToSrt("WEBVTT\n")).toBe("");
  });
});

describe("recordingFileName", () => {
  it("một phần thì không ghi phần", () => {
    expect(recordingFileName("CB-K02", 3, 1, 1, "mp4")).toBe("CB-K02-buoi-3.mp4");
  });
  it("nhiều phần thì ghi -phan-n", () => {
    expect(recordingFileName("CB-K02", 3, 2, 2, "srt")).toBe("CB-K02-buoi-3-phan-2.srt");
  });
  it("bản MP4 tách khung thêm recording_type vào tên; không truyền thì tên y như cũ", () => {
    expect(recordingFileName("CB-K02", 3, 1, 1, "mp4", "gallery_view")).toBe("CB-K02-buoi-3-gallery_view.mp4");
    expect(recordingFileName("CB-K02", 3, 2, 2, "mp4", "active_speaker")).toBe("CB-K02-buoi-3-phan-2-active_speaker.mp4");
    expect(recordingFileName("CB-K02", 3, 2, 2, "mp4")).toBe("CB-K02-buoi-3-phan-2.mp4");
  });
  it("ký tự ngoài [A-Za-z0-9._-] trong mã lớp bị thay, không có dấu nháy lọt vào header", () => {
    expect(recordingFileName('Lớp "A"/K1', 1, 1, 1, "vtt")).toBe("L-p-A-K1-buoi-1.vtt");
  });
});

function row(partial: Partial<DownloadFileRow>): DownloadFileRow {
  return {
    cohortCode: "CB-K02",
    lessonOrder: 3,
    fileId: null,
    fileType: null,
    meetingUuid: null,
    recordingType: null,
    recordingStart: null,
    r2Key: null,
    vttR2KeyOpenai: null,
    vttR2KeyGemini: null,
    ...partial,
  };
}

describe("buildDownloadParts", () => {
  it("buổi chưa có file ⇒ không có phần nào", () => {
    expect(buildDownloadParts([row({})], "openai")).toEqual([]);
  });

  it("đánh số theo MP4; M4A và VTT đi theo cùng meeting_uuid, không theo thứ tự id M4A", () => {
    const rows = [
      // M4A của lượt họp sau lại có id nhỏ hơn: không được kéo nó thành phần 1.
      row({ fileId: 1n, fileType: "M4A", meetingUuid: "late", r2Key: "late.m4a" }),
      row({ fileId: 2n, fileType: "MP4", meetingUuid: "late", recordingStart: new Date("2026-11-01T13:00:00Z"), r2Key: "late.mp4", vttR2KeyGemini: "late.gemini.vtt" }),
      row({ fileId: 3n, fileType: "MP4", meetingUuid: "early", recordingType: "gallery_view", recordingStart: new Date("2026-11-01T12:00:00Z"), r2Key: "early.gallery.mp4" }),
      row({ fileId: 4n, fileType: "MP4", meetingUuid: "early", recordingType: "shared_screen_with_speaker_view", recordingStart: new Date("2026-11-01T12:00:00Z"), r2Key: "early.mp4", vttR2KeyOpenai: "early.openai.vtt", vttR2KeyGemini: "early.gemini.vtt" }),
      row({ fileId: 5n, fileType: "M4A", meetingUuid: "early", r2Key: "early.m4a" }),
    ];
    expect(buildDownloadParts(rows, "openai")).toEqual([
      {
        part: 1,
        mp4Key: "early.mp4",
        mp4ByType: new Map([
          ["gallery_view", "early.gallery.mp4"],
          ["shared_screen_with_speaker_view", "early.mp4"],
        ]),
        m4aKey: "early.m4a",
        vttKey: "early.openai.vtt",
      },
      { part: 2, mp4Key: "late.mp4", mp4ByType: new Map(), m4aKey: "late.m4a", vttKey: "late.gemini.vtt" },
    ]);
    expect(buildDownloadParts(rows, "gemini")[0]!.vttKey).toBe("early.gemini.vtt");
  });

  it("một lượt họp ghi hai đoạn: hai phần, M4A theo đúng đoạn, phụ đề (chạy theo lượt họp) chỉ gắn đoạn đầu", () => {
    const t1 = new Date("2026-12-10T12:22:17Z");
    const t2 = new Date("2026-12-10T14:48:41Z");
    const vtt = { vttR2KeyOpenai: "m.openai.vtt" };
    const rows = [
      row({ fileId: 27n, fileType: "MP4", meetingUuid: "m", recordingType: "shared_screen_with_speaker_view", recordingStart: t1, r2Key: "d1.ssv.mp4", ...vtt }),
      row({ fileId: 28n, fileType: "MP4", meetingUuid: "m", recordingType: "active_speaker", recordingStart: t1, r2Key: "d1.as.mp4", ...vtt }),
      row({ fileId: 29n, fileType: "M4A", meetingUuid: "m", recordingType: "audio_only", recordingStart: t1, r2Key: "d1.m4a" }),
      row({ fileId: 30n, fileType: "MP4", meetingUuid: "m", recordingType: "shared_screen_with_speaker_view", recordingStart: t2, r2Key: "d2.ssv.mp4", ...vtt }),
      row({ fileId: 33n, fileType: "M4A", meetingUuid: "m", recordingType: "audio_only", recordingStart: t2, r2Key: "d2.m4a" }),
      row({ fileId: 35n, fileType: "MP4", meetingUuid: "m", recordingType: "active_speaker", recordingStart: t2, r2Key: "d2.as.mp4", ...vtt }),
    ];
    expect(buildDownloadParts(rows, "openai")).toEqual([
      {
        part: 1,
        mp4Key: "d1.ssv.mp4",
        mp4ByType: new Map([
          ["shared_screen_with_speaker_view", "d1.ssv.mp4"],
          ["active_speaker", "d1.as.mp4"],
        ]),
        m4aKey: "d1.m4a",
        vttKey: "m.openai.vtt",
      },
      {
        part: 2,
        mp4Key: "d2.ssv.mp4",
        mp4ByType: new Map([
          ["shared_screen_with_speaker_view", "d2.ssv.mp4"],
          ["active_speaker", "d2.as.mp4"],
        ]),
        m4aKey: "d2.m4a",
        vttKey: null,
      },
    ]);
  });

  it("lượt họp chỉ có M4A (chưa có MP4) không thành phần", () => {
    expect(buildDownloadParts([row({ fileId: 1n, fileType: "M4A", meetingUuid: "u", r2Key: "u.m4a" })], "openai")).toEqual([]);
  });

  it("M4A nằm trong thư mục file riêng (tiếng từng người) KHÔNG bao giờ thành \"Âm thanh (M4A)\" của phần, dù có id nhỏ nhất", () => {
    const rows = [
      row({ fileId: 1n, fileType: "M4A", meetingUuid: "u", r2Key: "zoom-recordings/7/9/0123456789abcdef/rieng/tieng-rieng/pa-1.m4a" }),
      row({ fileId: 2n, fileType: "MP4", meetingUuid: "u", r2Key: "u.mp4" }),
    ];
    expect(buildDownloadParts(rows, "openai")).toEqual([{ part: 1, mp4Key: "u.mp4", mp4ByType: new Map(), m4aKey: null, vttKey: null }]);
    const withCommon = [...rows, row({ fileId: 3n, fileType: "M4A", meetingUuid: "u", r2Key: "u.m4a" })];
    expect(buildDownloadParts(withCommon, "openai")[0]!.m4aKey).toBe("u.m4a");
  });

  it("bản MP4 tách khung: mỗi recording_type một khoá, theo đúng lượt họp của phần; M4A, khoá file riêng và loại không khai không lọt vào", () => {
    const rows = [
      row({ fileId: 1n, fileType: "MP4", meetingUuid: "u1", recordingType: "speaker_view", recordingStart: new Date("2026-11-01T10:00:00Z"), r2Key: "u1.speaker.mp4" }),
      row({ fileId: 2n, fileType: "MP4", meetingUuid: "u1", recordingType: "active_speaker", recordingStart: new Date("2026-11-01T10:00:00Z"), r2Key: "u1.active.mp4" }),
      row({ fileId: 3n, fileType: "MP4", meetingUuid: "u1", recordingType: "shared_screen", recordingStart: new Date("2026-11-01T10:00:00Z"), r2Key: "u1.shared.mp4" }),
      row({ fileId: 4n, fileType: "MP4", meetingUuid: "u1", recordingType: "shared_screen", r2Key: "u1.shared.dup.mp4" }),
      row({ fileId: 5n, fileType: "MP4", meetingUuid: "u1", recordingType: null, r2Key: "u1.untyped.mp4" }),
      row({ fileId: 6n, fileType: "MP4", meetingUuid: "u1", recordingType: "gallery_view", r2Key: "zoom-recordings/7/9/0123456789abcdef/rieng/tieng-rieng/x.mp4" }),
      row({ fileId: 7n, fileType: "M4A", meetingUuid: "u1", recordingType: "audio_only", r2Key: "u1.m4a" }),
      row({ fileId: 8n, fileType: "MP4", meetingUuid: "u2", recordingType: "gallery_view", recordingStart: new Date("2026-11-01T12:00:00Z"), r2Key: "u2.gallery.mp4" }),
    ];
    const [first, second] = buildDownloadParts(rows, "openai");
    // Bản mặc định của phần giữ nguyên: theo thứ tự ưu tiên của selectRecordingParts, không đổi vì có thêm bản tách khung.
    expect(first!.mp4Key).toBe("u1.speaker.mp4");
    expect([...first!.mp4ByType]).toEqual([
      ["speaker_view", "u1.speaker.mp4"],
      ["active_speaker", "u1.active.mp4"],
      ["shared_screen", "u1.shared.mp4"],
    ]);
    expect([...second!.mp4ByType]).toEqual([["gallery_view", "u2.gallery.mp4"]]);
  });
});
