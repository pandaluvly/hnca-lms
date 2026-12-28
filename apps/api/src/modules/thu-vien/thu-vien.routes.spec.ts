import { RequestMethod } from "@nestjs/common";
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { ROLES_KEY } from "../../common/decorators/roles.decorator";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { nhapVideoBodySchema } from "./thu-vien.dto";
import { ThuVienController } from "./thu-vien.controller";
import type { ThuVienService } from "./thu-vien.service";
import type { VideoChaptersService } from "../zoom-recording/video-chapters.service";
import type { ThuVienVideoService } from "./thu-vien-video.service";

const handlers = ThuVienController.prototype as unknown as Record<string, () => unknown>;
const STAFF = ["trainer", "mentor", "academic_admin", "super_admin"];

describe("route video của mục Tài liệu (DC pr7 T4)", () => {
  it("controller đi qua AuthGuard rồi RbacGuard", () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ThuVienController)).toEqual([AuthGuard, RbacGuard]);
  });

  it.each([
    ["listZoomBanGhi", RequestMethod.GET, "zoom-ban-ghi"],
    ["nhapVideo", RequestMethod.POST, "video"],
    ["dangVideo", RequestMethod.POST, "video/:id/dang"],
    ["listVideoChuong", RequestMethod.GET, "video/:id/chuong"],
    ["themVideoChuong", RequestMethod.POST, "video/:id/chuong"],
    ["suaVideoChuong", RequestMethod.PATCH, "video/:id/chuong/:chapterId"],
  ] as const)("%s: %s %s chỉ cho staff — học viên không có trong danh sách vai", (handler, method, path) => {
    expect(Reflect.getMetadata(METHOD_METADATA, handlers[handler]!)).toBe(method);
    expect(Reflect.getMetadata(PATH_METADATA, handlers[handler]!)).toBe(path);
    expect(Reflect.getMetadata(ROLES_KEY, handlers[handler]!)).toEqual(STAFF);
  });

  it("body nhập video: đủ bốn trường, nhóm thuộc danh sách đóng, không nhận trường lạ", () => {
    const ok = { meeting_uuid: "abc==", tieu_de: "Buổi mentor 27/11", nhom: "buoi-mentor", da_bao_ghi_hinh: true };
    expect(nhapVideoBodySchema.safeParse(ok).success).toBe(true);
    for (const bad of [
      { ...ok, nhom: "khong-co" },
      { ...ok, tieu_de: "ngắn" },
      { ...ok, meeting_uuid: "" },
      { ...ok, da_bao_ghi_hinh: undefined },
      { ...ok, da_bao_ghi_hinh: "true" },
      { ...ok, trang_thai: "da_dang" },
    ]) {
      expect(nhapVideoBodySchema.safeParse(bad).success).toBe(false);
    }
    // `false` qua được schema để service trả 422 có thông điệp rõ (kiểm ở service, không chỉ ở lớp validate).
    expect(nhapVideoBodySchema.safeParse({ ...ok, da_bao_ghi_hinh: false }).success).toBe(true);
  });
});

describe("GET bai/:slug — bài video mang thêm phần video, bài thường thì không", () => {
  const user: ResolvedWebUser = { userId: "7", authUserId: "a7", email: "u@example.test", roles: ["student"] };
  const videoDto = { trang_thai: "san_sang" as const, phan: [], chuong: [], vtt_url: null, thoi_luong_giay: null, anh_bia_giay: null };
  function controllerFor(loai: "bai" | "video") {
    const xem = jest.fn().mockResolvedValue(videoDto);
    const service = { getBai: jest.fn().mockResolvedValue({ id: "42", loai, slug: "x" }) } as unknown as ThuVienService;
    const controller = new ThuVienController(service, { xem } as unknown as ThuVienVideoService, {} as unknown as VideoChaptersService);
    return { controller, xem };
  }

  it("loai = video ⇒ gọi xem với đúng id bài và gắn kết quả vào `video`", async () => {
    const { controller, xem } = controllerFor("video");
    const out = await controller.getBai(user, { slug: "x" });
    expect(xem).toHaveBeenCalledWith(user, 42n);
    expect(out.data).toMatchObject({ loai: "video", video: videoDto });
  });

  it("loai = bai ⇒ không gọi xem, không có khoá `video`", async () => {
    const { controller, xem } = controllerFor("bai");
    const out = await controller.getBai(user, { slug: "x" });
    expect(xem).not.toHaveBeenCalled();
    expect(out.data).not.toHaveProperty("video");
  });
});
