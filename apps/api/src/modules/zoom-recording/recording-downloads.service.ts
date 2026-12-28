import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { isRiengKey, recordingPartKeyResolver, selectRecordingParts } from "@hnca/shared";
import type { EnvConfig } from "../../common/config/env.schema";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { R2Client } from "../storage/r2.client";
import { StorageService } from "../storage/storage.service";
import { pickVttKey } from "../stt/transcripts.service";
import type { VttProvider } from "../stt/stt.dto";
import { vttToSrt } from "./vtt-to-srt";
import { ZoomRecordingRepository, type DownloadFileRow } from "./zoom-recording.repository";
import { RECORDING_URL_TTL_SECONDS } from "./zoom-recording.service";

export const RECORDING_DOWNLOAD_KINDS = ["mp4", "m4a", "vtt", "srt"] as const;
export type RecordingDownloadKind = (typeof RECORDING_DOWNLOAD_KINDS)[number];

export interface RecordingDownloadPartDto {
  part: number;
  mp4: boolean;
  m4a: boolean;
  vtt: boolean;
  srt: boolean;
  /** `recording_type` của các bản MP4 khác (tách khung) cùng phần; rỗng khi chỉ có bản ưu tiên. */
  mp4_variants: string[];
}

export interface RecordingDownloadsDto {
  parts: RecordingDownloadPartDto[];
}

/** Kết quả một lần tải: chuyển hướng sang URL R2 ký, hoặc thân file do API dựng (SRT). */
export type RecordingDownload =
  | { readonly type: "redirect"; readonly url: string }
  | { readonly type: "body"; readonly contentType: string; readonly contentDisposition: string; readonly body: string };

interface DownloadPart {
  readonly part: number;
  readonly mp4Key: string;
  /** Mọi bản MP4 của phần theo `recording_type` (có cả bản ưu tiên), mỗi loại một khoá. */
  readonly mp4ByType: ReadonlyMap<string, string>;
  readonly m4aKey: string | null;
  readonly vttKey: string | null;
}

const CONTENT_TYPE: Record<RecordingDownloadKind, string> = {
  mp4: "video/mp4",
  m4a: "audio/mp4",
  vtt: "text/vtt; charset=utf-8",
  srt: "application/x-subrip; charset=utf-8",
};

/** Chỉ giữ chữ, số, `.`, `_`, `-` để tên file an toàn trong header `Content-Disposition`. */
function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "lop";
}

/**
 * `<mã lớp>-buoi-<số bài>[-phan-<n>][-<recording_type>].<đuôi>`; chỉ ghi phần khi buổi có hơn một phần, chỉ ghi
 * `recording_type` khi tải một bản MP4 tách khung.
 */
export function recordingFileName(
  cohortCode: string,
  lessonOrder: number,
  part: number,
  partCount: number,
  kind: RecordingDownloadKind,
  recordingType?: string,
): string {
  const partSuffix = partCount > 1 ? `-phan-${part}` : "";
  const typeSuffix = recordingType === undefined ? "" : `-${safeName(recordingType)}`;
  return `${safeName(cohortCode)}-buoi-${lessonOrder}${partSuffix}${typeSuffix}.${kind}`;
}

/**
 * Phần của bản ghi để tải: đánh số theo MP4 như trình phát (`selectRecordingParts`), M4A và VTT lấy theo cùng
 * đoạn ghi (lượt họp + mốc bắt đầu) của phần đó. M4A: file có `id` nhỏ nhất của phần. VTT (chỉ đoạn đầu của mỗi
 * lượt họp, vì phụ đề chạy theo lượt họp): bản `preferred` nếu có, không thì bản còn lại.
 */
export function buildDownloadParts(rows: readonly DownloadFileRow[], preferred: VttProvider): DownloadPart[] {
  const mp4 = rows.flatMap((row) =>
    row.fileType === "MP4" && row.fileId !== null && row.meetingUuid !== null && row.r2Key !== null
      ? [{ id: row.fileId.toString(), meetingUuid: row.meetingUuid, recordingType: row.recordingType, recordingStart: row.recordingStart, r2Key: row.r2Key }]
      : [],
  );
  const parts = selectRecordingParts(mp4);
  // Cùng cách chia đoạn với `selectRecordingParts` (tính trên MP4), để M4A/VTT rơi vào đúng phần của MP4.
  const keyOf = recordingPartKeyResolver(mp4.filter((file) => !isRiengKey(file.r2Key)));
  const firstPartOfMeeting = new Map<string, string>();
  for (const part of parts) if (!firstPartOfMeeting.has(part.meetingUuid)) firstPartOfMeeting.set(part.meetingUuid, part.partKey);
  const m4aByPart = new Map<string, string>();
  const vttByPart = new Map<string, string>();
  const mp4TypesByPart = new Map<string, Map<string, string>>();
  for (const row of rows) {
    // Khoá trong thư mục file riêng (tiếng từng người) không bao giờ là "Âm thanh (M4A)" hay bản MP4 của buổi.
    if (row.meetingUuid === null || row.r2Key === null || isRiengKey(row.r2Key)) continue;
    const key = keyOf(row.meetingUuid, row.recordingStart);
    if (row.fileType === "MP4" && row.recordingType !== null) {
      const byType = mp4TypesByPart.get(key) ?? new Map<string, string>();
      if (!byType.has(row.recordingType)) byType.set(row.recordingType, row.r2Key);
      mp4TypesByPart.set(key, byType);
    }
    if (row.fileType === "M4A" && !m4aByPart.has(key)) m4aByPart.set(key, row.r2Key);
    // Phụ đề chạy theo lượt họp: chỉ gắn cho đoạn ghi đầu của lượt (xem `firstPartOfMeeting`).
    if (row.fileType === "MP4" && !vttByPart.has(key) && firstPartOfMeeting.get(row.meetingUuid) === key) {
      const vtt = pickVttKey(row, preferred);
      if (vtt !== null) vttByPart.set(key, vtt);
    }
  }
  return parts.map((part) => ({
    part: part.part,
    mp4Key: part.r2Key,
    mp4ByType: mp4TypesByPart.get(part.partKey) ?? new Map<string, string>(),
    m4aKey: m4aByPart.get(part.partKey) ?? null,
    vttKey: vttByPart.get(part.partKey) ?? null,
  }));
}

/**
 * Admin và giảng viên được gán lớp tải bản ghi buổi (MP4, M4A, phụ đề VTT/SRT), không watermark. Mỗi lần tải ghi một
 * dòng audit `web.cohort_session.download_recording` TRƯỚC khi trả link/file; URL R2 ký mới mỗi lần, sống 300 giây,
 * `Content-Disposition: attachment`.
 */
@Injectable()
export class RecordingDownloadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repository: ZoomRecordingRepository,
    private readonly storage: StorageService,
    private readonly r2: R2Client,
    private readonly audit: AuditWriterService,
    private readonly configService: ConfigService<EnvConfig, true>,
  ) {}

  async list(userId: bigint, sessionId: bigint, isAdmin: boolean): Promise<RecordingDownloadsDto> {
    const { parts } = await this.load(userId, sessionId, isAdmin);
    return {
      parts: parts.map((part) => ({
        part: part.part,
        mp4: true,
        m4a: part.m4aKey !== null,
        vtt: part.vttKey !== null,
        srt: part.vttKey !== null,
        mp4_variants: [...part.mp4ByType.entries()].filter(([, key]) => key !== part.mp4Key).map(([type]) => type),
      })),
    };
  }

  async download(
    userId: bigint,
    sessionId: bigint,
    isAdmin: boolean,
    partNumber: number,
    kind: RecordingDownloadKind,
    auditContext: AuditContext,
    recordingType?: string,
  ): Promise<RecordingDownload> {
    const { parts, cohortCode, lessonOrder } = await this.load(userId, sessionId, isAdmin);
    const part = parts.find((candidate) => candidate.part === partNumber);
    let key: string | null = null;
    if (part !== undefined) {
      if (recordingType !== undefined) key = kind === "mp4" ? (part.mp4ByType.get(recordingType) ?? null) : null;
      else key = kind === "mp4" ? part.mp4Key : kind === "m4a" ? part.m4aKey : part.vttKey;
    }
    if (key === null) {
      throw new HncaException({ code: "RECORDING_FILE_NOT_FOUND", message: "Phần này chưa có file để tải." });
    }
    const fileName = recordingFileName(cohortCode, lessonOrder, partNumber, parts.length, kind, recordingType);
    const contentDisposition = `attachment; filename="${fileName}"`;

    if (kind === "srt") {
      const body = vttToSrt(await this.readObject(key));
      await this.writeAudit(sessionId, partNumber, kind, auditContext, recordingType);
      return { type: "body", contentType: CONTENT_TYPE.srt, contentDisposition, body };
    }
    const url = await this.storage.signDownloadUrl(key, RECORDING_URL_TTL_SECONDS, {
      contentType: CONTENT_TYPE[kind],
      contentDisposition,
    });
    await this.writeAudit(sessionId, partNumber, kind, auditContext, recordingType);
    return { type: "redirect", url };
  }

  private async load(userId: bigint, sessionId: bigint, isAdmin: boolean) {
    const rows = await this.repository.findDownloadRows(userId, sessionId, isAdmin);
    // Không dòng nào = cổng từ chối. Không phân biệt "không được gán lớp" với "buổi không tồn tại".
    const first = rows[0];
    if (first === undefined) {
      throw new HncaException({ code: "NOT_ASSIGNED", message: "Bạn không được tải bản ghi của buổi học này." });
    }
    const preferred = this.configService.get("STT_DISPLAY_PROVIDER", { infer: true });
    return { parts: buildDownloadParts(rows, preferred), cohortCode: first.cohortCode, lessonOrder: first.lessonOrder };
  }

  private async readObject(key: string): Promise<string> {
    try {
      return Buffer.from(await this.r2.getObject(key)).toString("utf8");
    } catch (error) {
      if (isMissingObject(error)) {
        throw new HncaException({ code: "RECORDING_FILE_NOT_FOUND", message: "Phần này chưa có file để tải." });
      }
      throw new HncaException({ code: "UPSTREAM_UNAVAILABLE", message: "Object storage is temporarily unavailable." });
    }
  }

  private async writeAudit(
    sessionId: bigint,
    part: number,
    kind: RecordingDownloadKind,
    auditContext: AuditContext,
    recordingType?: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort_session.download_recording",
        resourceType: "cohort_session",
        resourceId: sessionId,
        beforeState: null,
        afterState: recordingType === undefined ? { part, kind } : { part, kind, recording_type: recordingType },
        reason: null,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });
    });
  }
}

function isMissingObject(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404;
}
