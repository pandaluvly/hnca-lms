import { Injectable } from "@nestjs/common";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditAction, AuditResourceType } from "../audit/audit-action.types";
import type { AuditContext } from "../audit/audit.types";
import { VideoChaptersRepository, type ChapterTarget, type VideoChapterRow } from "./video-chapters.repository";

/** Chương học viên thấy: giây tính từ đầu phần 1 của bản ghi. */
export interface VideoChapterDto {
  start_sec: number;
  title: string;
}

export interface StaffVideoChapterDto extends VideoChapterDto {
  id: string;
  source: string;
  visible: boolean;
}

export interface CreateVideoChapterInput {
  readonly startSec: number;
  readonly title: string;
}

export interface UpdateVideoChapterInput {
  readonly startSec?: number;
  readonly title?: string;
  readonly visible?: boolean;
}

function toStaffDto(row: VideoChapterRow): StaffVideoChapterDto {
  return { id: row.id.toString(), start_sec: row.startSec, title: row.title, source: row.source, visible: row.visible };
}

function auditState(row: VideoChapterRow) {
  return { chapter_id: row.id.toString(), start_sec: row.startSec, title: row.title, visible: row.visible };
}

/**
 * Nơi chương được ghi: đích (buổi học hoặc bài video), cách khoá + kiểm quyền trong transaction, và dòng audit tương ứng.
 * Cùng một đường thêm/sửa/duyệt chạy cho cả hai đích; khác nhau chỉ ở ba thứ này.
 */
interface ChapterScope {
  readonly target: ChapterTarget;
  readonly authorize: (tx: PrismaTransactionClient) => Promise<void>;
  readonly audit: { readonly action: AuditAction; readonly resourceType: AuditResourceType };
}

/**
 * Chương của video: bản ghi buổi học (`.ai/DC-zoom-buoc-1.md` T12, staff nhập tay) và bài video của mục Tài liệu
 * (`.ai/DC-thu-vien-pr7-video.md` H10, chương AI chờ duyệt). Ghi buổi học: admin, hoặc giảng viên/mentor được gán lớp
 * (`trainer_assignments`) — cùng luật D4 của lệnh dán link recording. Ghi bài video: vai staff của route (video không thuộc lớp
 * nào, giống nhập và đăng video). Mọi lệnh ghi khoá dòng đích trước, nên kiểm "giây đã có chương" rồi mới ghi không bị lệnh
 * khác chen giữa. Không xoá chương: ẩn bằng cách bỏ duyệt.
 */
@Injectable()
export class VideoChaptersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repository: VideoChaptersRepository,
    private readonly audit: AuditWriterService,
  ) {}

  /** Chương học viên được thấy (đã duyệt) của một đích. */
  async listVisible(target: ChapterTarget): Promise<VideoChapterDto[]> {
    const rows = await this.repository.findVisibleChapters(target);
    return rows.map((row) => ({ start_sec: row.startSec, title: row.title }));
  }

  async listForStaff(userId: bigint, sessionId: bigint, isAdmin: boolean): Promise<StaffVideoChapterDto[]> {
    const rows = await this.repository.findStaffChapters(userId, sessionId, isAdmin);
    if (rows === null) {
      throw new HncaException({ code: "FORBIDDEN", message: "Bạn không có quyền xem chương của buổi học này." });
    }
    return rows.map(toStaffDto);
  }

  async listForStaffVideo(baiId: bigint): Promise<StaffVideoChapterDto[]> {
    const rows = await this.repository.findStaffVideoChapters(baiId);
    if (rows === null) throw videoNotFound();
    return rows.map(toStaffDto);
  }

  create(
    sessionId: bigint,
    actorId: bigint,
    isAdmin: boolean,
    input: CreateVideoChapterInput,
    auditContext: AuditContext,
  ): Promise<StaffVideoChapterDto> {
    return this.createIn(this.sessionScope(sessionId, actorId, isAdmin), actorId, input, auditContext);
  }

  update(
    sessionId: bigint,
    chapterId: bigint,
    actorId: bigint,
    isAdmin: boolean,
    input: UpdateVideoChapterInput,
    auditContext: AuditContext,
  ): Promise<StaffVideoChapterDto> {
    return this.updateIn(this.sessionScope(sessionId, actorId, isAdmin), chapterId, actorId, input, auditContext);
  }

  createForVideo(baiId: bigint, actorId: bigint, input: CreateVideoChapterInput, auditContext: AuditContext): Promise<StaffVideoChapterDto> {
    return this.createIn(this.videoScope(baiId), actorId, input, auditContext);
  }

  updateForVideo(
    baiId: bigint,
    chapterId: bigint,
    actorId: bigint,
    input: UpdateVideoChapterInput,
    auditContext: AuditContext,
  ): Promise<StaffVideoChapterDto> {
    return this.updateIn(this.videoScope(baiId), chapterId, actorId, input, auditContext);
  }

  private sessionScope(sessionId: bigint, actorId: bigint, isAdmin: boolean): ChapterScope {
    return {
      target: { kind: "session", id: sessionId },
      authorize: async (tx) => {
        const session = await this.repository.lockSession(tx, sessionId);
        if (session === null) {
          throw new HncaException({ code: "SESSION_NOT_FOUND", message: "Cohort session not found." });
        }
        if (!isAdmin && !(await this.repository.isAssignedToCohort(tx, session.cohortId, actorId))) {
          throw new HncaException({ code: "NOT_ASSIGNED", message: "Actor is not assigned to this cohort." });
        }
      },
      audit: { action: "web.cohort_session.set_video_chapter", resourceType: "cohort_session" },
    };
  }

  private videoScope(baiId: bigint): ChapterScope {
    return {
      target: { kind: "video", id: baiId },
      authorize: async (tx) => {
        if (!(await this.repository.lockVideo(tx, baiId))) throw videoNotFound();
      },
      audit: { action: "web.thu_vien.video_chuong", resourceType: "thu_vien_video" },
    };
  }

  private createIn(
    scope: ChapterScope,
    actorId: bigint,
    input: CreateVideoChapterInput,
    auditContext: AuditContext,
  ): Promise<StaffVideoChapterDto> {
    return this.prisma.$transaction(async (tx) => {
      await scope.authorize(tx);
      if (await this.repository.isStartTaken(tx, scope.target, input.startSec, null)) throw startTaken();
      const created = await this.repository.insertChapter(tx, scope.target, actorId, input.startSec, input.title);
      await this.writeAudit(tx, scope, auditContext, null, created);
      return toStaffDto(created);
    });
  }

  private updateIn(
    scope: ChapterScope,
    chapterId: bigint,
    actorId: bigint,
    input: UpdateVideoChapterInput,
    auditContext: AuditContext,
  ): Promise<StaffVideoChapterDto> {
    return this.prisma.$transaction(async (tx) => {
      await scope.authorize(tx);
      const before = await this.repository.findChapter(tx, scope.target, chapterId);
      if (before === null) {
        throw new HncaException({ code: "NOT_FOUND", message: "Không tìm thấy chương này." });
      }
      const next = {
        startSec: input.startSec ?? before.startSec,
        title: input.title ?? before.title,
        visible: input.visible ?? before.visible,
      };
      if (next.startSec !== before.startSec && (await this.repository.isStartTaken(tx, scope.target, next.startSec, chapterId))) {
        throw startTaken();
      }
      const updated = await this.repository.updateChapter(tx, chapterId, actorId, next);
      await this.writeAudit(tx, scope, auditContext, before, updated);
      return toStaffDto(updated);
    });
  }

  private writeAudit(
    tx: PrismaTransactionClient,
    scope: ChapterScope,
    auditContext: AuditContext,
    before: VideoChapterRow | null,
    after: VideoChapterRow,
  ): Promise<void> {
    return this.audit.write(tx, {
      actorId: auditContext.actorId,
      kenh: auditContext.kenh,
      action: scope.audit.action,
      resourceType: scope.audit.resourceType,
      resourceId: scope.target.id,
      beforeState: before === null ? null : auditState(before),
      afterState: auditState(after),
      reason: null,
      ipAddress: auditContext.ipAddress,
      userAgent: auditContext.userAgent,
    });
  }
}

function startTaken(): HncaException {
  return new HncaException({ code: "CHAPTER_START_TAKEN", message: "Đã có chương ở đúng giây đó." });
}

function videoNotFound(): HncaException {
  return new HncaException({ code: "NOT_FOUND", message: "Không tìm thấy bài video." });
}
