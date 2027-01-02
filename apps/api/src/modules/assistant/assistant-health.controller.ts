import { Controller, Get, Logger, ServiceUnavailableException } from "@nestjs/common";
import { AssistantHealthService, type AssistantHealthReport } from "./assistant-health.service";

/**
 * `GET /health/assistant` (ngoài tiền tố `/v1`, cùng nhóm `health/{*path}` ở `configure-http-app.ts`).
 *
 * Bé Thông hỏng vẫn trả HTTP 200 với `assistant_healthy: false`, vì API vẫn phục vụ bình thường;
 * Kuma phát hiện bằng keyword `"assistant_healthy":true`, cùng cách `GET /health/outbox`. Chỉ trả
 * 503 khi không đọc được DB: lúc đó không có số đếm nào để trả, và không được bịa số 0.
 */
@Controller("health")
export class AssistantHealthController {
  private readonly logger = new Logger(AssistantHealthController.name);

  constructor(private readonly health: AssistantHealthService) {}

  @Get("assistant")
  async assistant(): Promise<AssistantHealthReport> {
    try {
      return await this.health.check();
    } catch {
      this.logger.error({ reason: "ASSISTANT_HEALTH_DB_FAILED" });
      throw new ServiceUnavailableException("db unreachable");
    }
  }
}
