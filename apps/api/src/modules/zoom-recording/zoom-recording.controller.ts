import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, Patch, Post, Query, Req, Res, UseGuards } from "@nestjs/common";
import type { Request, Response } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { buildWebAuditContext } from "../audit/audit-context.util";
import { cohortSessionIdParamSchema, type CohortSessionIdParam } from "../cohorts/dto/cohort-session-id.param";
import {
  createVideoChapterBodySchema,
  updateVideoChapterBodySchema,
  videoChapterParamSchema,
  type CreateVideoChapterBody,
  type UpdateVideoChapterBody,
  type VideoChapterParam,
} from "./video-chapters.dto";
import { recordingDownloadQuerySchema, type RecordingDownloadQuery } from "./recording-downloads.dto";
import { recordingRiengParamSchema, type RecordingRiengParam } from "./recording-rieng.dto";
import { RecordingRiengService, type RecordingRiengDto } from "./recording-rieng.service";
import { RecordingDownloadsService, type RecordingDownloadsDto } from "./recording-downloads.service";
import { VideoChaptersService, type StaffVideoChapterDto } from "./video-chapters.service";
import { ZoomRecordingService, type SessionRecordingDto } from "./zoom-recording.service";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

function requireUser(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
  return user;
}

function isAdmin(user: ResolvedWebUser): boolean {
  return user.roles.includes("academic_admin") || user.roles.includes("super_admin");
}

/**
 * Xem lại bản ghi cloud Zoom đã chép sang R2 (`.ai/DC-zoom-buoc-1.md` T8) và tải file bản ghi cho staff. Route xem trả URL
 * R2 ký 300 giây; quyền do câu SQL lấy khoá R2 quyết định (người không đủ quyền nhận `403 FORBIDDEN`, route tải
 * `403 NOT_ASSIGNED`). Mọi phản hồi `no-store` vì chứa URL ký.
 */
@Controller()
@UseGuards(AuthGuard, RbacGuard)
export class ZoomRecordingController {
  constructor(
    private readonly zoomRecordingService: ZoomRecordingService,
    private readonly videoChaptersService: VideoChaptersService,
    private readonly recordingDownloadsService: RecordingDownloadsService,
    private readonly recordingRiengService: RecordingRiengService,
  ) {}

  @Get("me/cohort-sessions/:id/recording")
  @Roles("student")
  @Header("Cache-Control", "no-store")
  async studentRecording(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<SessionRecordingDto>> {
    const actor = requireUser(user);
    return { success: true, data: await this.zoomRecordingService.getStudentRecording(BigInt(actor.userId), BigInt(params.id)) };
  }

  @Get("cohort-sessions/:id/recording")
  @Roles("academic_admin", "super_admin", "trainer", "mentor")
  @Header("Cache-Control", "no-store")
  async staffRecording(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<SessionRecordingDto>> {
    const actor = requireUser(user);
    return {
      success: true,
      data: await this.zoomRecordingService.getStaffRecording(BigInt(actor.userId), BigInt(params.id), isAdmin(actor)),
    };
  }

  /**
   * File nào của từng phần tải được. Chỉ admin và giảng viên được gán lớp (luật D4); người khác `403 NOT_ASSIGNED`
   * (web ẩn hàng nút tải). Không ký URL, không ghi audit.
   */
  @Get("cohort-sessions/:id/recording/downloads")
  @Roles("academic_admin", "super_admin", "trainer")
  @Header("Cache-Control", "no-store")
  async recordingDownloads(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<RecordingDownloadsDto>> {
    const actor = requireUser(user);
    return {
      success: true,
      data: await this.recordingDownloadsService.list(BigInt(actor.userId), BigInt(params.id), isAdmin(actor)),
    };
  }

  /**
   * Tải một file: ghi audit rồi `302` sang URL R2 ký 300 giây (`attachment`) với MP4/M4A/VTT; SRT do API đổi từ VTT và
   * trả thẳng thân file. Web dùng link thường cùng origin nên URL ký không nằm trong trang.
   */
  @Get("cohort-sessions/:id/recording/download")
  @Roles("academic_admin", "super_admin", "trainer")
  @Header("Cache-Control", "no-store")
  async downloadRecording(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @Query(new ZodValidationPipe(recordingDownloadQuerySchema)) query: RecordingDownloadQuery,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const actor = requireUser(user);
    const result = await this.recordingDownloadsService.download(
      BigInt(actor.userId),
      BigInt(params.id),
      isAdmin(actor),
      query.part,
      query.kind,
      buildWebAuditContext(actor, req),
      query.recording_type,
    );
    res.setHeader("Cache-Control", "no-store");
    if (result.type === "redirect") {
      res.redirect(302, result.url);
      return;
    }
    res.setHeader("Content-Type", result.contentType);
    res.setHeader("Content-Disposition", result.contentDisposition);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(result.body);
  }

  /**
   * File RIÊNG đã chép của buổi (tiếng từng người, timeline, chat, tóm tắt AI). Chỉ admin và giảng viên được gán lớp (luật D4);
   * học viên và người khác `403`. Không ký URL, không ghi audit.
   */
  @Get("cohort-sessions/:id/recording/rieng")
  @Roles("academic_admin", "super_admin", "trainer")
  @Header("Cache-Control", "no-store")
  async recordingRieng(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<RecordingRiengDto>> {
    const actor = requireUser(user);
    return {
      success: true,
      data: await this.recordingRiengService.list(BigInt(actor.userId), BigInt(params.id), isAdmin(actor)),
    };
  }

  /** Tải một file riêng: ghi audit rồi `302` sang URL R2 ký 300 giây (`attachment`). Cùng quyền với danh sách. */
  @Get("cohort-sessions/:id/recording/rieng/:fileId/download")
  @Roles("academic_admin", "super_admin", "trainer")
  @Header("Cache-Control", "no-store")
  async downloadRecordingRieng(
    @Param(new ZodValidationPipe(recordingRiengParamSchema)) params: RecordingRiengParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const actor = requireUser(user);
    const result = await this.recordingRiengService.download(
      BigInt(actor.userId),
      BigInt(params.id),
      isAdmin(actor),
      BigInt(params.fileId),
      buildWebAuditContext(actor, req),
    );
    res.setHeader("Cache-Control", "no-store");
    res.redirect(302, result.url);
  }

  /** Mọi chương của buổi (cả chương đang ẩn) cho màn staff. Quyền cùng vế với route xem bản ghi của staff. */
  @Get("cohort-sessions/:id/video-chapters")
  @Roles("academic_admin", "super_admin", "trainer", "mentor")
  @Header("Cache-Control", "no-store")
  async staffChapters(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<StaffVideoChapterDto[]>> {
    const actor = requireUser(user);
    return {
      success: true,
      data: await this.videoChaptersService.listForStaff(BigInt(actor.userId), BigInt(params.id), isAdmin(actor)),
    };
  }

  /** Thêm chương (hiện ngay cho học viên). Ghi: admin, hoặc giảng viên/mentor được gán lớp của buổi. */
  @Post("cohort-sessions/:id/video-chapters")
  @Roles("academic_admin", "super_admin", "trainer", "mentor")
  @HttpCode(HttpStatus.CREATED)
  async createChapter(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @Body(new ZodValidationPipe(createVideoChapterBodySchema)) body: CreateVideoChapterBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<StaffVideoChapterDto>> {
    const actor = requireUser(user);
    const data = await this.videoChaptersService.create(
      BigInt(params.id),
      BigInt(actor.userId),
      isAdmin(actor),
      { startSec: body.start_sec, title: body.title },
      buildWebAuditContext(actor, req),
    );
    return { success: true, data };
  }

  /** Sửa giây, tên, hoặc ẩn/hiện một chương. Không có route xoá: ẩn là cách gỡ chương khỏi trình phát. */
  @Patch("cohort-sessions/:id/video-chapters/:chapterId")
  @Roles("academic_admin", "super_admin", "trainer", "mentor")
  @HttpCode(HttpStatus.OK)
  async updateChapter(
    @Param(new ZodValidationPipe(videoChapterParamSchema)) params: VideoChapterParam,
    @Body(new ZodValidationPipe(updateVideoChapterBodySchema)) body: UpdateVideoChapterBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<StaffVideoChapterDto>> {
    const actor = requireUser(user);
    const data = await this.videoChaptersService.update(
      BigInt(params.id),
      BigInt(params.chapterId),
      BigInt(actor.userId),
      isAdmin(actor),
      { startSec: body.start_sec, title: body.title, visible: body.visible },
      buildWebAuditContext(actor, req),
    );
    return { success: true, data };
  }
}
