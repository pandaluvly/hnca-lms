import { Injectable, Logger } from "@nestjs/common";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { R2Client } from "../storage/r2.client";
import type { ChaptersBody, CompleteBody, VttProvider } from "./stt.dto";
import { SttJobsRepository } from "./stt-jobs.repository";

export interface ClaimedJobDto {
  job_id: string;
  lease_token: string;
  audio_r2_key: string;
  zoom_vtt_r2_key: string | null;
  output_prefix: string;
  /** Chỉ có ở việc của video (id bài viết); việc của buổi học không có khoá này. */
  bai_viet_id?: string;
}

/** Tên file VTT dịch vụ ghi dưới `output_prefix`, theo bên đám mây đã chuyển chữ. */
export function vttFileName(provider: VttProvider): string {
  return `transcript.${provider}.vtt`;
}

/** Thư mục chứa file âm thanh, có `/` cuối: nơi duy nhất dịch vụ được ghi VTT. */
export function outputPrefixOf(audioR2Key: string): string {
  return audioR2Key.slice(0, audioR2Key.lastIndexOf("/") + 1);
}

const PROVIDERS: readonly VttProvider[] = ["openai", "gemini"];

/** Kết quả ghi log: chỉ các giá trị cố định này, không bao giờ khoá R2, token hay chữ chuyển được. */
type Outcome =
  | "claimed" | "idle" | "extended" | "done" | "done_again" | "failed"
  | "lease_lost" | "bad_key" | "no_output" | "storage_missing" | "storage_error"
  | "chapters_added" | "chapters_skipped" | "not_video";
type Operation = "claim" | "heartbeat" | "complete" | "fail" | "chapters";

@Injectable()
export class SttJobsService {
  private readonly logger = new Logger(SttJobsService.name);

  constructor(
    private readonly repository: SttJobsRepository,
    private readonly r2: R2Client,
  ) {}

  /** Giành một việc; `null` khi hết việc (controller trả 204). */
  async claim(): Promise<ClaimedJobDto | null> {
    await this.repository.enqueueMissingJobs();
    await this.repository.failExhaustedExpiredJobs();
    const job = await this.repository.claimNextJob();
    if (!job) {
      this.log("claim", null, "idle");
      return null;
    }
    this.log("claim", job.id, "claimed");
    return {
      job_id: job.id.toString(),
      lease_token: job.leaseToken,
      audio_r2_key: job.audioR2Key,
      zoom_vtt_r2_key: job.zoomVttR2Key,
      output_prefix: outputPrefixOf(job.audioR2Key),
      ...(job.baiVietId === null ? {} : { bai_viet_id: job.baiVietId.toString() }),
    };
  }

  async heartbeat(id: bigint, leaseToken: string): Promise<{ lease_until: string }> {
    const leaseUntil = await this.repository.extendLease(id, leaseToken);
    if (!leaseUntil) throw this.leaseLost("heartbeat", id);
    this.log("heartbeat", id, "extended");
    return { lease_until: leaseUntil.toISOString() };
  }

  /**
   * Ghi nhận việc xong. Mỗi khoá VTT phải đúng `output_prefix` + tên file của bên đó (400), phải có thật trên R2 (409);
   * rồi `running` → `done` bằng một câu UPDATE kiểm lại trạng thái và mã giành việc (409 khi đã đổi tay).
   * Gọi lại với cùng mã và cùng khoá sau khi đã `done` trả thành công, để dịch vụ thử lại được khi mất kết nối giữa chừng.
   */
  async complete(id: bigint, body: CompleteBody): Promise<{ status: "done" }> {
    const job = await this.repository.findForComplete(id);
    if (!job || job.leaseToken !== body.lease_token) throw this.leaseLost("complete", id);
    if (job.status !== "running" && job.status !== "done") throw this.leaseLost("complete", id);
    if (job.audioR2Key === null) throw this.leaseLost("complete", id);

    const prefix = outputPrefixOf(job.audioR2Key);
    const keys: Record<VttProvider, string | null> = { openai: null, gemini: null };
    for (const provider of PROVIDERS) {
      const key = body.vtt[provider];
      if (key === undefined) continue;
      if (key !== `${prefix}${vttFileName(provider)}`) {
        this.log("complete", id, "bad_key");
        throw new HncaException({ code: "VALIDATION_FAILED", message: "VTT key is outside the job output prefix." });
      }
      keys[provider] = key;
    }
    if (keys.openai === null && keys.gemini === null) {
      this.log("complete", id, "no_output");
      throw new HncaException({ code: "VALIDATION_FAILED", message: "At least one VTT key is required." });
    }

    if (job.status === "done") {
      if (job.vttR2KeyOpenai !== keys.openai || job.vttR2KeyGemini !== keys.gemini) throw this.leaseLost("complete", id);
      this.log("complete", id, "done_again");
      return { status: "done" };
    }

    for (const provider of PROVIDERS) {
      const key = keys[provider];
      if (key === null) continue;
      await this.assertOnStorage(id, key);
    }

    const written = await this.repository.markDone(id, body.lease_token, keys, JSON.stringify(body.stats));
    if (!written) throw this.leaseLost("complete", id);
    this.log("complete", id, "done");
    return { status: "done" };
  }

  /**
   * Nhận chương AI gợi ý của dịch vụ cho việc của VIDEO, khi việc còn `running` với đúng lease (gọi TRƯỚC `complete`).
   * Việc của buổi học ⇒ 422 (DC H10 chỉ cho video). Bài đã có chương (staff nhập, hoặc lần gợi ý trước) ⇒ 200, `inserted: 0`.
   * Chương vào ở trạng thái chưa duyệt: học viên không thấy cho tới khi staff duyệt.
   */
  async addChapters(id: bigint, body: ChaptersBody): Promise<{ inserted: number }> {
    const outcome = await this.repository.insertAiChapters(
      id,
      body.lease_token,
      body.chapters.map((chapter) => ({ startSec: chapter.start_sec, title: chapter.title })),
    );
    if (outcome === "lease_lost") throw this.leaseLost("chapters", id);
    if (outcome === "not_video") {
      this.log("chapters", id, "not_video");
      throw new HncaException({ code: "UNPROCESSABLE_ENTITY", message: "Chapters can only be suggested for a video job." });
    }
    this.log("chapters", id, outcome.inserted > 0 ? "chapters_added" : "chapters_skipped");
    return { inserted: outcome.inserted };
  }

  async fail(id: bigint, leaseToken: string, errorCode: string): Promise<{ status: "failed"; attempts: number }> {
    const attempts = await this.repository.markFailed(id, leaseToken, errorCode);
    if (attempts === null) throw this.leaseLost("fail", id);
    this.log("fail", id, "failed");
    return { status: "failed", attempts };
  }

  private async assertOnStorage(id: bigint, key: string): Promise<void> {
    let head: Awaited<ReturnType<R2Client["headObject"]>>;
    try {
      head = await this.r2.headObject(key);
    } catch {
      this.log("complete", id, "storage_error");
      throw new HncaException({ code: "UPSTREAM_UNAVAILABLE", message: "Object storage is temporarily unavailable." });
    }
    if (head === null || head.sizeBytes <= 0) {
      this.log("complete", id, "storage_missing");
      throw new HncaException({ code: "STT_OUTPUT_NOT_ON_STORAGE", message: "VTT object is not on storage." });
    }
  }

  private leaseLost(op: Operation, id: bigint): HncaException {
    this.log(op, id, "lease_lost");
    return new HncaException({ code: "LEASE_LOST", message: "The job is no longer held by this lease." });
  }

  private log(op: Operation, jobId: bigint | null, outcome: Outcome): void {
    this.logger.log(`op=${op} outcome=${outcome}${jobId === null ? "" : ` job=${jobId}`}`);
  }
}
