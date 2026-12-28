import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";
import { ApiSchemaGuard } from "./api-schema-guard";

/**
 * Bao lâu thì một outbox event chưa xử lý bị coi là KẸT. Xem lý do chọn 5 phút
 * ở docstring `HealthController.outbox()` — tóm tắt: outbox poller chạy mỗi
 * 2 giây, nên đây là ~150 lần chu kỳ, rộng gấp nhiều lần theo đúng §V9.
 */
const OUTBOX_STUCK_AFTER_MS = 5 * 60_000;

/**
 * Health probes cho orchestrator (Coolify — xem 09. SPEC-deployment.md).
 * Đặt ngoài global prefix /v1 (xem main.ts) vì đây là infra endpoint,
 * không phải business API.
 */
@Controller("health")
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly schemaGuard: ApiSchemaGuard,
  ) {}

  /** Liveness: process còn sống, không phụ thuộc gì bên ngoài. */
  @Get("live")
  @HttpCode(HttpStatus.OK)
  live(): { status: "ok" } {
    return { status: "ok" };
  }

  /**
   * Readiness: sẵn sàng nhận traffic — verify Postgres connect được.
   *
   * SỬA (RULES §V9 — cùng họ lỗi "hnca-api chạy nhiều ngày, log sạch, trạng
   * thái Running, nhưng hostname DB không resolve, connect lazy nên không
   * lộ"): bản trước dùng `@HttpCode(HttpStatus.OK)` CỐ ĐỊNH — nhánh catch
   * trả body `{status:"degraded", db:false}` nhưng mã HTTP vẫn luôn 200.
   * Một monitor Kuma kiểu "HTTP status" (không đọc body JSON) sẽ mãi mãi
   * thấy xanh kể cả khi DB chết — đúng cái bẫy §V9 đang cố tránh, ngay
   * trong chính endpoint được sinh ra để tránh nó. Giờ ném
   * `ServiceUnavailableException` khi DB fail — `HncaExceptionFilter` (bắt
   * mọi exception) trả đúng 503 *và* đây vẫn là một exception thật (bắt
   * được nếu sau này gắn GlitchTip DSN) — một endpoint phục vụ cả 2 công cụ
   * theo đúng luật §V9.2.
   *
   * Cũng 503 khi DB thiếu cột mà code api hiện tại ghi (`ApiSchemaGuard`, vd migration 047 chưa áp).
   */
  @Get("ready")
  async ready(): Promise<{ status: "ok"; db: true }> {
    let schemaOk: boolean;
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      schemaOk = (await this.schemaGuard.check()).ok;
    } catch (err) {
      this.logger.error(
        `readiness check failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new ServiceUnavailableException("db unreachable");
    }
    // Thiếu cột của migration mới (`ApiSchemaGuard`): DB vẫn trả lời nhưng đường trợ lý sẽ 500.
    if (!schemaOk) throw new ServiceUnavailableException("schema missing");
    return { status: "ok", db: true };
  }

  /**
   * Sức khoẻ đường phát domain event (outbox) — RULES §V9, thêm 2026-09-06.
   *
   * VÌ SAO CẦN: nghiệm thu 7 lệnh khởi sinh trên PROD phát ra 3 domain event
   * ĐẦU TIÊN của hệ thống, CẢ BA chết `dead_letter` (n8n trả 401
   * `INVALID_SIGNATURE`), và KHÔNG AI ĐƯỢC BÁO — không monitor Kuma nào canh
   * outbox, không hook cảnh báo nào trong `apps/worker`, log container vẫn
   * sạch. Đúng họ lỗi im lặng mà §V9 sinh ra để chặn.
   *
   * ĐẾM HAI THỨ, KHÔNG PHẢI MỘT. Bản đầu chỉ đếm `dead_letter` và docstring
   * khoe là bắt được "đường phát event chết hẳn" — review độc lập 2026-09-06
   * bác đúng: **worker chết thì KHÔNG có row nào vào `dead_letter` cả**, chúng
   * kẹt ở `pending`/`processing` và monitor vẫn xanh trong khi đường phát đã
   * đứng hoàn toàn. Đó mới là ca hỏng lớn nhất, và bản đầu mù đúng ca đó.
   *   - `dead_letter` — worker CÓ chạy, đã thử và đã bỏ cuộc (vd n8n từ chối).
   *   - `stuck`       — worker KHÔNG chạy, hoặc chạy mà không nhả: row tới hạn
   *                     thử lại từ lâu mà vẫn nằm `pending`/`processing`.
   * Hai con số bắt hai kiểu hỏng LOẠI TRỪ NHAU. Thiếu một là mù một nửa.
   *
   * NGƯỠNG `stuck` = 5 phút, chọn theo số thật chứ không theo cảm giác: outbox
   * poller chạy mỗi `2_000ms` (`apps/worker/src/config/constants.ts`), nên 5
   * phút là ~150 lần chu kỳ. Rộng gấp nhiều lần chu kỳ đẩy — cùng nguyên tắc
   * "cửa sổ chờ phải rộng hơn chu kỳ, tối thiểu gấp đôi" (§V9, tiền lệ monitor
   * "Dia trong VPS < 25GB" tụt uptime còn ~47% vì đặt bằng nhau).
   *
   * VÌ SAO VẪN TRẢ HTTP 200 KHI CÓ VẤN ĐỀ: backlog outbox nghĩa là *đường phát
   * event hỏng*, KHÔNG phải *API hỏng* — API vẫn phục vụ request bình thường.
   * Trả 503 là nói dối về sức khoẻ của chính service và làm mọi monitor
   * status-only hiểu nhầm thành "app chết". Phát hiện giao cho KEYWORD của
   * Kuma: `"outbox_healthy":true`. Lối này đã chứng minh chạy thật trên chính
   * hệ thống này (`RUNBOOK-kuma-monitor-app-origin.md` §4(b): HTTP 200 mà
   * keyword không khớp vẫn ra Down).
   *
   * NGOẠI LỆ, và là ca đáng 503 thật: KHÔNG ĐỌC ĐƯỢC DB. Lúc đó tuyệt đối
   * không trả `0` — số 0 bịa ra làm monitor XANH trong khi thực tế không đo
   * được gì. Phân biệt "đo được và bằng 0" với "không đo được".
   *
   * VÌ SAO LẤY MẪU ĐỊNH KỲ Ở ĐÂY LÀ ĐỦ (thường thì KHÔNG đủ): cả hai con số
   * đọc TRẠNG THÁI BỀN trong bảng, không phải sự kiện thoáng qua — row nằm
   * nguyên tới khi có người/worker xử lý. Nên tự nó là chốt, không có cửa sổ
   * "hỏng rồi tự lành giữa hai nhịp đo". Đổi sang đếm lỗi theo CỬA SỔ THỜI
   * GIAN là mất tính chất chốt đó — đừng đổi mà không thay chốt khác.
   *
   * Route không cần đăng nhập, nên phản hồi chỉ có cờ `outbox_healthy`. Hai con số đếm ghi vào
   * log (mức warn) khi không khoẻ, để người trực đọc trong log container.
   */
  @Get("outbox")
  async outbox(): Promise<{
    status: "ok";
    outbox_healthy: boolean;
  }> {
    try {
      const stuckBefore = new Date(Date.now() - OUTBOX_STUCK_AFTER_MS);
      const [deadLetter, stuck] = await Promise.all([
        this.prisma.outboxEvent.count({ where: { status: "dead_letter" } }),
        this.prisma.outboxEvent.count({
          where: {
            status: { in: ["pending", "processing"] },
            nextAttemptAt: { lt: stuckBefore },
          },
        }),
      ]);
      const healthy = deadLetter === 0 && stuck === 0;
      if (!healthy) {
        this.logger.warn(`outbox unhealthy: dead_letter=${deadLetter} stuck=${stuck}`);
      }
      return { status: "ok", outbox_healthy: healthy };
    } catch (err) {
      this.logger.error(
        `outbox check failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new ServiceUnavailableException("db unreachable");
    }
  }
}
