import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { buildWebAuditContext } from "../audit/audit-context.util";
import {
  createVideoChapterBodySchema,
  updateVideoChapterBodySchema,
  videoChapterParamSchema,
  type CreateVideoChapterBody,
  type UpdateVideoChapterBody,
  type VideoChapterParam,
} from "../zoom-recording/video-chapters.dto";
import { VideoChaptersService } from "../zoom-recording/video-chapters.service";
import {
  idParamSchema,
  listBaiQuerySchema,
  nhapVideoBodySchema,
  slugParamSchema,
  tacGiaQuerySchema,
  timQuerySchema,
  type ListBaiQuery,
  type NhapVideoBody,
  type TacGiaQuery,
  type TimQuery,
} from "./thu-vien.dto";
import { ThuVienService } from "./thu-vien.service";
import { ThuVienVideoService } from "./thu-vien-video.service";

const STAFF_ROLES = ["trainer", "mentor", "academic_admin", "super_admin"] as const;

function actor(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
  return user;
}

/**
 * Mục Tài liệu — phần đọc (`.ai/DR-thu-vien-tai-lieu.md` §6). Vai vào route: học viên và staff; học viên còn phải có ghi danh
 * `active`/`completed` (cổng `ThuVienAccessService`, ném `THU_VIEN_KHONG_CO_QUYEN`).
 */
@Controller("thu-vien")
@UseGuards(AuthGuard, RbacGuard)
export class ThuVienController {
  constructor(
    private readonly service: ThuVienService,
    private readonly video: ThuVienVideoService,
    private readonly chapters: VideoChaptersService,
  ) {}

  @Get("bai")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async listBai(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Query(new ZodValidationPipe(listBaiQuerySchema)) query: ListBaiQuery,
  ) {
    const page = await this.service.listBai(actor(user), query);
    return { success: true as const, next_cursor: page.next_cursor, data: page.items };
  }

  @Get("tong-quan")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async tongQuan(@CurrentUser() user: ResolvedWebUser | undefined) {
    return { success: true as const, data: await this.service.tongQuan(actor(user)) };
  }

  @Get("tim")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async tim(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Query(new ZodValidationPipe(timQuerySchema)) query: TimQuery,
  ) {
    return { success: true as const, data: await this.service.tim(actor(user), query.q) };
  }

  @Get("bai/:slug")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async getBai(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(slugParamSchema)) params: { slug: string },
  ) {
    const resolved = actor(user);
    const bai = await this.service.getBai(resolved, params.slug);
    // Bài video: thêm phần video (link ký, chương, chữ). Cổng quyền đọc Tài liệu đã chạy ở `getBai` và chạy lại ở `video.xem`.
    const data = bai.loai === "video" ? { ...bai, video: await this.video.xem(resolved, BigInt(bai.id)) } : bai;
    return { success: true as const, data };
  }

  /** Bản ghi cloud Zoom 30 ngày chưa gắn buổi học, chưa nhập — danh sách cho staff chọn nhập thành video. */
  @Get("zoom-ban-ghi")
  @Roles(...STAFF_ROLES)
  async listZoomBanGhi() {
    return { success: true as const, data: await this.video.listZoomBanGhi() };
  }

  @Post("video")
  @Roles(...STAFF_ROLES)
  async nhapVideo(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Body(new ZodValidationPipe(nhapVideoBodySchema)) body: NhapVideoBody,
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    return { success: true as const, data: await this.video.nhap(resolved, body, buildWebAuditContext(resolved, req)) };
  }

  @Post("video/:id/dang")
  @Roles(...STAFF_ROLES)
  async dangVideo(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    return { success: true as const, data: await this.video.dang(resolved, BigInt(params.id), buildWebAuditContext(resolved, req)) };
  }

  /**
   * Mọi chương của bài video, kể cả chương AI chờ duyệt, cho staff. Cùng quy tắc chương với route buổi học
   * (`VideoChaptersService`); chỉ khác đích (`bai_viet_id`). Học viên không có vai ở đây — họ chỉ thấy chương đã duyệt qua `GET bai/:slug`.
   */
  @Get("video/:id/chuong")
  @Roles(...STAFF_ROLES)
  async listVideoChuong(@Param(new ZodValidationPipe(idParamSchema)) params: { id: string }) {
    return { success: true as const, data: await this.chapters.listForStaffVideo(BigInt(params.id)) };
  }

  /** Thêm chương tay cho video (hiện ngay cho học viên). */
  @Post("video/:id/chuong")
  @Roles(...STAFF_ROLES)
  @HttpCode(HttpStatus.CREATED)
  async themVideoChuong(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(createVideoChapterBodySchema)) body: CreateVideoChapterBody,
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    const data = await this.chapters.createForVideo(
      BigInt(params.id),
      BigInt(resolved.userId),
      { startSec: body.start_sec, title: body.title },
      buildWebAuditContext(resolved, req),
    );
    return { success: true as const, data };
  }

  /** Sửa giây, tên, hoặc duyệt/ẩn một chương (duyệt chương AI = `visible: true`). Không có route xoá: ẩn là cách gỡ. */
  @Patch("video/:id/chuong/:chapterId")
  @Roles(...STAFF_ROLES)
  @HttpCode(HttpStatus.OK)
  async suaVideoChuong(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(videoChapterParamSchema)) params: VideoChapterParam,
    @Body(new ZodValidationPipe(updateVideoChapterBodySchema)) body: UpdateVideoChapterBody,
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    const data = await this.chapters.updateForVideo(
      BigInt(params.id),
      BigInt(params.chapterId),
      BigInt(resolved.userId),
      { startSec: body.start_sec, title: body.title, visible: body.visible },
      buildWebAuditContext(resolved, req),
    );
    return { success: true as const, data };
  }

  @Get("tac-gia/:id")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async getTacGia(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Query(new ZodValidationPipe(tacGiaQuerySchema)) query: TacGiaQuery,
  ) {
    const page = await this.service.getTacGia(actor(user), BigInt(params.id), query.cursor);
    const { next_cursor, ...data } = page;
    return { success: true as const, next_cursor, data };
  }

  @Get("sach")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async listSach(@CurrentUser() user: ResolvedWebUser | undefined) {
    return { success: true as const, data: await this.service.listSach(actor(user)) };
  }

  @Get("sach/:id")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async getSach(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
  ) {
    return { success: true as const, data: await this.service.getSach(actor(user), BigInt(params.id)) };
  }

  @Get("sach/:id/tai")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async taiSach(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    return { success: true as const, data: await this.service.taiSach(resolved, BigInt(params.id), buildWebAuditContext(resolved, req)) };
  }
}
