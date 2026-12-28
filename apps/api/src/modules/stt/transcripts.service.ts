import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { clipVtt, type KhungCat } from "@hnca/shared";
import { R2Client } from "../storage/r2.client";
import { phanChoHocVien } from "../zoom-recording/video-cat-hoc-vien";
import type { VttProvider } from "./stt.dto";
import { TranscriptsRepository, type TranscriptKeysRow } from "./transcripts.repository";

const ADMIN_ROLES = ["academic_admin", "super_admin"] as const;

/**
 * Chọn khoá VTT để trả: bản `preferred` nếu có, không thì bản còn lại; `null` khi cả hai chưa có.
 */
export function pickVttKey(
  keys: Pick<TranscriptKeysRow, "vttR2KeyOpenai" | "vttR2KeyGemini">,
  preferred: VttProvider,
): string | null {
  const byProvider: Record<VttProvider, string | null> = { openai: keys.vttR2KeyOpenai, gemini: keys.vttR2KeyGemini };
  const other: VttProvider = preferred === "openai" ? "gemini" : "openai";
  return byProvider[preferred] ?? byProvider[other];
}

type Audience = "student" | "staff";
/** Kết quả ghi log: chỉ các giá trị cố định này, không bao giờ khoá R2 hay chữ chuyển được. */
type Outcome = "served" | "forbidden" | "not_ready" | "storage_missing" | "storage_error";

@Injectable()
export class TranscriptsService {
  private readonly logger = new Logger(TranscriptsService.name);

  constructor(
    private readonly repository: TranscriptsRepository,
    private readonly r2: R2Client,
    private readonly configService: ConfigService<EnvConfig, true>,
  ) {}

  /**
   * Nội dung VTT của phần `part` cho học viên của buổi. Không đủ điều kiện xem (kể cả buổi không có) ⇒ 403 `NOT_ENROLLED`.
   * Buổi chưa qua bước cắt đầu/cuối ⇒ 404 `TRANSCRIPT_NOT_READY`. Phần học viên nhận bản cắt ⇒ phụ đề dời theo khung cắt
   * (`clipVtt`); khung không xác định được ⇒ 404, không bao giờ trả phụ đề của đoạn đã cắt bỏ.
   */
  async readForStudent(user: Pick<ResolvedWebUser, "userId">, sessionId: bigint, part: number): Promise<string> {
    const keys = await this.repository.findStudentTranscriptKeys(BigInt(user.userId), sessionId, part);
    if (!keys?.allowed) {
      this.log("student", "forbidden");
      throw new HncaException({ code: "NOT_ENROLLED", message: "Not allowed to read this session transcript." });
    }
    if (!keys.videoMo) return this.notReady("student", "not_ready");
    if (keys.catTrangThai === "bo_qua") return this.serve("student", keys);
    const khung = await this.khungCuaPhan(sessionId, part, keys.meetingUuid);
    if (khung === undefined) return this.notReady("student", "not_ready");
    const vtt = await this.serve("student", keys);
    return khung === null ? vtt : clipVtt(vtt, khung);
  }

  /**
   * Khung cắt của phần `part` (cùng số phần với trình phát). `null` = phần dùng file gốc; `undefined` = chưa xác định được
   * (phần lẽ ra có bản cắt mà thiếu, hoặc phần MP4 không khớp lượt họp của phụ đề).
   */
  private async khungCuaPhan(sessionId: bigint, part: number, meetingUuid: string | null): Promise<KhungCat | null | undefined> {
    const parts = phanChoHocVien(await this.repository.findCutMp4Rows(sessionId));
    if (parts === null) return undefined;
    const match = parts[part - 1];
    if (match === undefined || match.meetingUuid !== meetingUuid) {
      return parts.some((p) => p.khung !== null) ? undefined : null;
    }
    return match.khung;
  }

  /** Nội dung VTT của phần `part` cho staff: admin, staff của buổi, hoặc giảng viên của lớp. Ngoài ra ⇒ 403 `NOT_ASSIGNED`. */
  async readForStaff(user: Pick<ResolvedWebUser, "userId" | "roles">, sessionId: bigint, part: number): Promise<string> {
    const isAdmin = ADMIN_ROLES.some((role) => user.roles.includes(role));
    const keys = await this.repository.findStaffTranscriptKeys(BigInt(user.userId), isAdmin, sessionId, part);
    if (!keys?.allowed) {
      this.log("staff", "forbidden");
      throw new HncaException({ code: "NOT_ASSIGNED", message: "Actor is not staff of this session." });
    }
    return this.serve("staff", keys);
  }

  private async serve(audience: Audience, keys: TranscriptKeysRow): Promise<string> {
    const preferred = this.configService.get("STT_DISPLAY_PROVIDER", { infer: true });
    const key = pickVttKey(keys, preferred);
    if (key === null) return this.notReady(audience, "not_ready");

    let bytes: Uint8Array;
    try {
      bytes = await this.r2.getObject(key);
    } catch (error) {
      if (isMissingObject(error)) return this.notReady(audience, "storage_missing");
      this.log(audience, "storage_error");
      throw new HncaException({ code: "UPSTREAM_UNAVAILABLE", message: "Object storage is temporarily unavailable." });
    }
    this.log(audience, "served");
    return Buffer.from(bytes).toString("utf8");
  }

  private notReady(audience: Audience, outcome: "not_ready" | "storage_missing"): never {
    this.log(audience, outcome);
    throw new HncaException({ code: "TRANSCRIPT_NOT_READY", message: "The transcript is not ready yet." });
  }

  private log(audience: Audience, outcome: Outcome): void {
    this.logger.log(`op=transcript audience=${audience} outcome=${outcome}`);
  }
}

function isMissingObject(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404;
}
