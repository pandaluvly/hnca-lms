import { HncaException } from "../../common/exceptions/hnca.exception";
import type { StudentRecordingFileRow, ZoomRecordingRepository } from "./zoom-recording.repository";
import { RECORDING_URL_TTL_SECONDS, ZoomRecordingService } from "./zoom-recording.service";
import type { StorageService } from "../storage/storage.service";
import type { VideoChaptersService } from "./video-chapters.service";

/** Mặc định buổi `bo_qua` (học viên xem file gốc); test cắt đầu/cuối tự đặt trạng thái. */
const BO_QUA = { videoMo: true, catTrangThai: "bo_qua", duyetDauGiay: null, duyetCuoiGiay: null, catR2Key: null, catTuGiay: null, catDenGiay: null };

function row(partial: Partial<StudentRecordingFileRow> & { fileId: bigint | null }): StudentRecordingFileRow {
  return { meetingUuid: "u1", recordingType: "speaker_view", recordingStart: new Date("2035-01-01T10:00:00Z"), status: "copied", r2Key: `k/${partial.fileId}`, retriable: false, ...BO_QUA, ...partial };
}

function build(rows: StudentRecordingFileRow[]) {
  const sign = jest.fn(async (key: string, ttl: number, response?: { contentType: string; contentDisposition: string }) => `https://r2.test/${key}?ttl=${ttl}&type=${response?.contentType}&disp=${response?.contentDisposition}`);
  const repository = { findStudentRecordingRows: jest.fn().mockResolvedValue(rows), findStaffRecordingRows: jest.fn().mockResolvedValue(rows) } as unknown as ZoomRecordingRepository;
  const chapters = { listVisible: jest.fn().mockResolvedValue([{ start_sec: 1440, title: "Vào bài" }]) } as unknown as VideoChaptersService;
  return { service: new ZoomRecordingService(repository, { signDownloadUrl: sign } as unknown as StorageService, chapters), sign, repository, chapters };
}

describe("ZoomRecordingService", () => {
  it("cổng từ chối (không dòng nào) ⇒ FORBIDDEN, không ký URL nào", async () => {
    const { service, sign } = build([]);
    const forbidden = { code: "FORBIDDEN", status: 403 };
    await expect(service.getStudentRecording(1n, 2n)).rejects.toBeInstanceOf(HncaException);
    await expect(service.getStudentRecording(1n, 2n)).rejects.toMatchObject(forbidden);
    await expect(service.getStaffRecording(1n, 2n, true)).rejects.toMatchObject(forbidden);
    expect(sign).not.toHaveBeenCalled();
  });

  it("ký mỗi phần 300 giây, video/mp4, inline; chỉ MP4 đã copied có khoá", async () => {
    const { service, sign } = build([
      row({ fileId: 1n, recordingType: "gallery_view" }),
      row({ fileId: 2n, recordingType: "shared_screen_with_speaker_view" }),
      row({ fileId: 3n, meetingUuid: "u2", recordingStart: new Date("2035-01-01T12:00:00Z") }),
      row({ fileId: 4n, status: "pending", r2Key: null }),
    ]);
    const result = await service.getStudentRecording(1n, 2n);
    expect(result.status).toBe("ready");
    expect(result.parts.map((p) => p.part)).toEqual([1, 2]);
    expect(sign).toHaveBeenCalledTimes(2);
    expect(sign).toHaveBeenNthCalledWith(1, "k/2", RECORDING_URL_TTL_SECONDS, { contentType: "video/mp4", contentDisposition: "inline" });
    expect(sign).toHaveBeenNthCalledWith(2, "k/3", RECORDING_URL_TTL_SECONDS, { contentType: "video/mp4", contentDisposition: "inline" });
    expect(RECORDING_URL_TTL_SECONDS).toBe(300);
    expect(result.chapters).toEqual([{ start_sec: 1440, title: "Vào bài" }]);
  });

  it("chương chỉ đọc khi cổng đã cho qua và bản ghi ready; processing/none trả mảng rỗng", async () => {
    const denied = build([]);
    await expect(denied.service.getStudentRecording(1n, 2n)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(denied.chapters.listVisible).not.toHaveBeenCalled();
    const pending = build([row({ fileId: 1n, status: "pending", r2Key: null })]);
    expect((await pending.service.getStudentRecording(1n, 2n)).chapters).toEqual([]);
    expect(pending.chapters.listVisible).not.toHaveBeenCalled();
    const ready = build([row({ fileId: 1n })]);
    await ready.service.getStudentRecording(1n, 9n);
    expect(ready.chapters.listVisible).toHaveBeenCalledWith({ kind: "session", id: 9n });
  });

  it("chưa phần nào xong: processing khi còn dòng chờ/đang chép/thử lại, none khi chỉ còn lỗi cuối hoặc không có file", async () => {
    const none = { fileId: null, meetingUuid: null, recordingType: null, recordingStart: null, status: null, r2Key: null, retriable: false, ...BO_QUA };
    expect((await build([none]).service.getStudentRecording(1n, 2n)).status).toBe("none");
    expect((await build([row({ fileId: 1n, status: "pending", r2Key: null })]).service.getStudentRecording(1n, 2n)).status).toBe("processing");
    expect((await build([row({ fileId: 1n, status: "copying", r2Key: null })]).service.getStudentRecording(1n, 2n)).status).toBe("processing");
    expect((await build([row({ fileId: 1n, status: "failed", r2Key: null, retriable: true })]).service.getStudentRecording(1n, 2n)).status).toBe("processing");
    expect((await build([row({ fileId: 1n, status: "failed", r2Key: null, retriable: false })]).service.getStudentRecording(1n, 2n)).status).toBe("none");
  });

  it("staff truyền cờ admin xuống repository", async () => {
    const { service, repository } = build([row({ fileId: 1n })]);
    await service.getStaffRecording(7n, 9n, false);
    expect(repository.findStaffRecordingRows).toHaveBeenCalledWith(7n, 9n, false);
  });

  it("cắt đầu/cuối: chưa mở ⇒ processing, không ký; da_mo dùng bản cắt cho phần đầu/cuối, thiếu bản cắt ⇒ processing; chương dời theo mốc đầu", async () => {
    const choDuyet = build([row({ fileId: 1n, videoMo: false, catTrangThai: "cho_duyet" })]);
    expect(await choDuyet.service.getStudentRecording(1n, 2n)).toEqual({ status: "processing", parts: [], chapters: [] });
    expect(choDuyet.sign).not.toHaveBeenCalled();
    const daMo = { videoMo: true, catTrangThai: "da_mo", duyetDauGiay: 600, duyetCuoiGiay: 9000 };
    const hai = build([
      row({ fileId: 1n, ...daMo, catR2Key: "k/1.cat", catTuGiay: 598, catDenGiay: null }),
      row({ fileId: 2n, meetingUuid: "u2", recordingStart: new Date("2035-01-01T12:00:00Z"), ...daMo, catR2Key: "k/2.cat", catTuGiay: 0, catDenGiay: 9001 }),
    ]);
    const ok = await hai.service.getStudentRecording(1n, 2n);
    expect(hai.sign.mock.calls.map((call) => call[0])).toEqual(["k/1.cat", "k/2.cat"]);
    expect(ok.chapters).toEqual([{ start_sec: 842, title: "Vào bài" }]);
    const thieu = build([row({ fileId: 1n, ...daMo, catR2Key: null, catTuGiay: null })]);
    expect((await thieu.service.getStudentRecording(1n, 2n)).status).toBe("processing");
    expect(thieu.sign).not.toHaveBeenCalled();
    expect((await thieu.service.getStaffRecording(1n, 2n, true)).status).toBe("ready");
    expect(thieu.sign).toHaveBeenCalledWith("k/1", RECORDING_URL_TTL_SECONDS, { contentType: "video/mp4", contentDisposition: "inline" });
  });
});
