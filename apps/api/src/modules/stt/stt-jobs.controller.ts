import { Body, Controller, Header, HttpCode, Param, Post, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { Public } from "../../common/decorators/public.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import {
  chaptersBodySchema,
  completeBodySchema,
  failBodySchema,
  heartbeatBodySchema,
  sttJobIdParamSchema,
  type ChaptersBody,
  type CompleteBody,
  type FailBody,
  type HeartbeatBody,
  type SttJobIdParam,
} from "./stt.dto";
import { SttServiceTokenGuard } from "./stt-service-token.guard";
import { SttJobsService } from "./stt-jobs.service";

/**
 * Bốn route để dịch vụ `apps/stt` (container riêng, chạy PhoWhisper) nhận việc và báo kết quả. Người gọi duy nhất là
 * dịch vụ đó; nó xác thực bằng `SttServiceTokenGuard`, không bằng phiên Better Auth. Thân và phản hồi chỉ có id, khoá R2,
 * mã lỗi ngắn và số đếm: không có chữ chuyển được.
 */
@Controller("stt")
@UseGuards(SttServiceTokenGuard)
export class SttJobsController {
  constructor(private readonly sttJobsService: SttJobsService) {}

  /**
   * `POST /v1/stt/jobs/claim` — dịch vụ chuyển chữ là máy gọi máy, không có phiên người dùng để AuthGuard xác thực
   * (.ai/DC-zoom-buoc-1.md T9). Xác thực thay thế: SttServiceTokenGuard cấp class — `Authorization: Bearer
   * STT_SERVICE_TOKEN` so timing-safe, kiểm trước mọi xử lý; chưa đặt token thì trả 503, không ghi gì.
   * Giành một việc còn lượt (200) hoặc hết việc (204).
   */
  @Public()
  @Post("jobs/claim")
  async claim(@Res() res: Response): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    const job = await this.sttJobsService.claim();
    if (job === null) {
      res.status(204).end();
      return;
    }
    res.status(200).json(job);
  }

  /**
   * `POST /v1/stt/jobs/:id/heartbeat` — dịch vụ chuyển chữ gia hạn lease, máy gọi máy, không có phiên người dùng
   * (.ai/DC-zoom-buoc-1.md T9). Xác thực thay thế: SttServiceTokenGuard cấp class, cộng mã giành việc `lease_token`
   * trong thân; việc không còn `running` với mã đó ⇒ 409 `LEASE_LOST`.
   */
  @Public()
  @Post("jobs/:id/heartbeat")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  heartbeat(
    @Param(new ZodValidationPipe(sttJobIdParamSchema)) params: SttJobIdParam,
    @Body(new ZodValidationPipe(heartbeatBodySchema)) body: HeartbeatBody,
  ): Promise<{ lease_until: string }> {
    return this.sttJobsService.heartbeat(params.id, body.lease_token);
  }

  /**
   * `POST /v1/stt/jobs/:id/complete` — dịch vụ chuyển chữ báo xong và nộp khoá VTT, máy gọi máy, không có phiên người
   * dùng (.ai/DC-zoom-buoc-1.md T9). Xác thực thay thế: SttServiceTokenGuard cấp class, cộng `lease_token`; khoá VTT phải
   * nằm đúng thư mục ghi của việc (400) và có thật trên R2 (409) trước khi việc thành `done`.
   */
  @Public()
  @Post("jobs/:id/complete")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  complete(
    @Param(new ZodValidationPipe(sttJobIdParamSchema)) params: SttJobIdParam,
    @Body(new ZodValidationPipe(completeBodySchema)) body: CompleteBody,
  ): Promise<{ status: "done" }> {
    return this.sttJobsService.complete(params.id, body);
  }

  /**
   * `POST /v1/stt/jobs/:id/chapters` — dịch vụ chuyển chữ nộp chương AI gợi ý cho video, máy gọi máy, không có phiên người
   * dùng (`.ai/DC-thu-vien-pr7-video.md` H10). Xác thực thay thế: SttServiceTokenGuard cấp class, cộng `lease_token`; việc
   * không còn `running` với mã đó ⇒ 409 `LEASE_LOST`; việc của buổi học ⇒ 422. Chương vào ở trạng thái chưa duyệt.
   */
  @Public()
  @Post("jobs/:id/chapters")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  chapters(
    @Param(new ZodValidationPipe(sttJobIdParamSchema)) params: SttJobIdParam,
    @Body(new ZodValidationPipe(chaptersBodySchema)) body: ChaptersBody,
  ): Promise<{ inserted: number }> {
    return this.sttJobsService.addChapters(params.id, body);
  }

  /**
   * `POST /v1/stt/jobs/:id/fail` — dịch vụ chuyển chữ báo việc hỏng, máy gọi máy, không có phiên người dùng
   * (.ai/DC-zoom-buoc-1.md T9). Xác thực thay thế: SttServiceTokenGuard cấp class, cộng `lease_token`; thân chỉ nhận mã
   * lỗi ngắn, không nhận chữ tự do. Đủ 3 lần hỏng thì việc không được giành lại.
   */
  @Public()
  @Post("jobs/:id/fail")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  fail(
    @Param(new ZodValidationPipe(sttJobIdParamSchema)) params: SttJobIdParam,
    @Body(new ZodValidationPipe(failBodySchema)) body: FailBody,
  ): Promise<{ status: "failed"; attempts: number }> {
    return this.sttJobsService.fail(params.id, body.lease_token, body.error_code);
  }
}
