import { RequestMethod } from "@nestjs/common";
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { ROLES_KEY } from "../../common/decorators/roles.decorator";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZaloServiceKeyGuard } from "../../common/guards/zalo-service-key.guard";
import { ZaloChannelVideoCatController } from "../zalo-channel/zalo-channel-video-cat.controller";
import { VideoCatController } from "./video-cat.controller";
import { ZoomRecordingController } from "./zoom-recording.controller";

const HEADERS_METADATA = "__headers__";
const handlers = ZoomRecordingController.prototype as unknown as Record<string, () => unknown>;

describe("route xem lại bản ghi Zoom", () => {
  it("controller đi qua AuthGuard rồi RbacGuard, không có route công khai", () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ZoomRecordingController)).toEqual([AuthGuard, RbacGuard]);
  });

  it.each([
    ["studentRecording", "me/cohort-sessions/:id/recording", ["student"]],
    ["staffRecording", "cohort-sessions/:id/recording", ["academic_admin", "super_admin", "trainer", "mentor"]],
    ["recordingDownloads", "cohort-sessions/:id/recording/downloads", ["academic_admin", "super_admin", "trainer"]],
    ["downloadRecording", "cohort-sessions/:id/recording/download", ["academic_admin", "super_admin", "trainer"]],
    ["recordingRieng", "cohort-sessions/:id/recording/rieng", ["academic_admin", "super_admin", "trainer"]],
    ["downloadRecordingRieng", "cohort-sessions/:id/recording/rieng/:fileId/download", ["academic_admin", "super_admin", "trainer"]],
  ] as const)("%s: GET %s, đúng role, Cache-Control no-store", (handler, path, roles) => {
    expect(Reflect.getMetadata(METHOD_METADATA, handlers[handler]!)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, handlers[handler]!)).toBe(path);
    expect(Reflect.getMetadata(ROLES_KEY, handlers[handler]!)).toEqual(roles);
    expect(Reflect.getMetadata(HEADERS_METADATA, handlers[handler]!)).toEqual([{ name: "Cache-Control", value: "no-store" }]);
  });

  it("route file riêng (tiếng từng người, chat, tóm tắt) KHÔNG mở cho vai học viên", () => {
    for (const handler of ["recordingRieng", "downloadRecordingRieng"]) {
      expect(Reflect.getMetadata(ROLES_KEY, handlers[handler]!)).not.toContain("student");
    }
  });

  it.each([
    ["staffChapters", RequestMethod.GET, "cohort-sessions/:id/video-chapters"],
    ["createChapter", RequestMethod.POST, "cohort-sessions/:id/video-chapters"],
    ["updateChapter", RequestMethod.PATCH, "cohort-sessions/:id/video-chapters/:chapterId"],
  ] as const)("%s: route chương chỉ cho staff", (handler, method, path) => {
    expect(Reflect.getMetadata(METHOD_METADATA, handlers[handler]!)).toBe(method);
    expect(Reflect.getMetadata(PATH_METADATA, handlers[handler]!)).toBe(path);
    expect(Reflect.getMetadata(ROLES_KEY, handlers[handler]!)).toEqual(["academic_admin", "super_admin", "trainer", "mentor"]);
  });
});

describe("route duyệt cắt đầu/cuối video", () => {
  const catHandlers = VideoCatController.prototype as unknown as Record<string, () => unknown>;

  it("trang quản trị: AuthGuard rồi RbacGuard; chỉ academic_admin và super_admin; no-store", () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, VideoCatController)).toEqual([AuthGuard, RbacGuard]);
    for (const [handler, method, path] of [
      ["get", RequestMethod.GET, "cohort-sessions/:id/video-cat"],
      ["duyet", RequestMethod.POST, "cohort-sessions/:id/video-cat/duyet"],
    ] as const) {
      expect(Reflect.getMetadata(METHOD_METADATA, catHandlers[handler]!)).toBe(method);
      expect(Reflect.getMetadata(PATH_METADATA, catHandlers[handler]!)).toBe(path);
      expect(Reflect.getMetadata(ROLES_KEY, catHandlers[handler]!)).toEqual(["academic_admin", "super_admin"]);
      expect(Reflect.getMetadata(HEADERS_METADATA, catHandlers[handler]!)).toEqual([{ name: "Cache-Control", value: "no-store" }]);
    }
  });

  it("Zalo ok: chỉ khoá dịch vụ zalo-bot, POST channels/zalo/video-cat/ok", () => {
    const zalo = ZaloChannelVideoCatController.prototype as unknown as Record<string, () => unknown>;
    expect(Reflect.getMetadata(GUARDS_METADATA, ZaloChannelVideoCatController)).toEqual([ZaloServiceKeyGuard]);
    expect(Reflect.getMetadata(PATH_METADATA, ZaloChannelVideoCatController)).toBe("channels/zalo/video-cat");
    expect(Reflect.getMetadata(METHOD_METADATA, zalo.ok!)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(PATH_METADATA, zalo.ok!)).toBe("ok");
  });
});
