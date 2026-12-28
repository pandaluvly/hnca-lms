import { Logger } from "@nestjs/common";
import { generateText, type LanguageModel } from "ai";
import { classifyAgyFailure } from "./assistant-model.agy";
import { AssistantUsageRepository } from "./assistant-usage.repository";

/** Model trả lời được thì một giờ mới gọi thử lại. */
export const MODEL_PROBE_EVERY_MS = 60 * 60_000;
/** Lần gọi thử vừa hỏng thì 5 phút sau gọi lại, để phân biệt lỗi thoáng qua với hỏng thật. */
export const MODEL_PROBE_RETRY_AFTER_FAILURE_MS = 5 * 60_000;
export const MODEL_PROBE_TIMEOUT_MS = 20_000;
/** Hỏng liền bấy nhiêu lần gọi thử thì báo model hỏng; một lần hỏng lẻ chưa báo. */
export const MODEL_DOWN_AFTER_FAILURES = 2;
/** Cửa sổ đếm câu hỏi thật bị lỗi. Kuma gọi mỗi 5 phút nên mỗi câu lỗi nằm trong ~6 lần đo. */
export const UPSTREAM_ERROR_WINDOW_MS = 30 * 60_000;
/** Từ bấy nhiêu câu lỗi trong cửa sổ trở lên thì báo. */
export const UPSTREAM_ERROR_ALERT_THRESHOLD = 2;

export type ModelProbeReason = ReturnType<typeof classifyAgyFailure> | "ok" | "not_configured" | "not_checked";

export interface AssistantHealthReport {
  status: "ok";
  assistant_healthy: boolean;
  model_ok: boolean;
  model_reason: ModelProbeReason;
  model_consecutive_failures: number;
  model_checked_at: string | null;
  upstream_errors_30m: number;
}

/**
 * Canh Bé Thông bằng hai phép đo độc lập, đọc qua `GET /health/assistant` (monitor keyword của Kuma
 * tìm `"assistant_healthy":true`).
 *
 * 1. Gọi thử model chính (Gemini, `ASSISTANT_AGY_LANGUAGE_MODEL`) bằng một câu rất ngắn, đi thẳng vào
 *    model, không qua bộ định tuyến, không tính vào trần câu mỗi ngày. Bắt được key bị khoá, model bị
 *    gỡ, hết hạn mức, kể cả khi không ai hỏi. Kết quả được giữ lại: endpoint công khai gọi bao nhiêu
 *    lần thì mỗi giờ vẫn chỉ có một lời gọi thật (5 phút một lần khi đang hỏng), và các request đến
 *    cùng lúc chờ chung một lời gọi.
 * 2. Đếm câu hỏi thật kết thúc `upstream_error` trong 30 phút gần nhất (`he_thong.assistant_usage`).
 *    Bắt được lỗi người dùng gặp mà câu gọi thử không gặp: quá thời gian, lỗi công cụ, model dự
 *    phòng cũng hỏng. Cửa sổ rộng gấp 6 lần nhịp gọi của Kuma nên câu lỗi không lọt giữa hai lần đo.
 *    Ít người hỏi thì phép đo này có thể không đủ ngưỡng; ca đó do phép đo 1 bắt.
 *
 * Không cấu hình model chính thì `assistant_healthy` là `false`: Bé Thông khi đó chỉ còn đường
 * dự phòng.
 */
export class AssistantHealthService {
  private readonly logger = new Logger(AssistantHealthService.name);
  private lastProbeAtMs: number | null = null;
  private consecutiveFailures = 0;
  private lastReason: ModelProbeReason = "not_checked";
  private inflight: Promise<void> | null = null;

  constructor(
    private readonly model: LanguageModel | undefined,
    private readonly usage: AssistantUsageRepository,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Ném lỗi khi không đọc được DB; controller đổi thành 503. Lời gọi thử model không bao giờ ném. */
  async check(): Promise<AssistantHealthReport> {
    const [, upstreamErrors] = await Promise.all([
      this.refreshModelProbe(),
      this.usage.countUpstreamErrorsSince(new Date(this.now() - UPSTREAM_ERROR_WINDOW_MS)),
    ]);
    const modelOk = this.model !== undefined && this.consecutiveFailures < MODEL_DOWN_AFTER_FAILURES;
    return {
      status: "ok",
      assistant_healthy: modelOk && upstreamErrors < UPSTREAM_ERROR_ALERT_THRESHOLD,
      model_ok: modelOk,
      model_reason: this.model === undefined ? "not_configured" : this.lastReason,
      model_consecutive_failures: this.consecutiveFailures,
      model_checked_at: this.lastProbeAtMs === null ? null : new Date(this.lastProbeAtMs).toISOString(),
      upstream_errors_30m: upstreamErrors,
    };
  }

  private async refreshModelProbe(): Promise<void> {
    if (this.model === undefined) return;
    const waitMs = this.consecutiveFailures > 0 ? MODEL_PROBE_RETRY_AFTER_FAILURE_MS : MODEL_PROBE_EVERY_MS;
    if (this.lastProbeAtMs !== null && this.now() - this.lastProbeAtMs < waitMs) return;
    this.inflight ??= this.probe(this.model).finally(() => {
      this.inflight = null;
    });
    await this.inflight;
  }

  private async probe(model: LanguageModel): Promise<void> {
    try {
      await generateText({
        model,
        prompt: "Trả lời đúng một chữ: ok",
        abortSignal: AbortSignal.timeout(MODEL_PROBE_TIMEOUT_MS),
        maxRetries: 0,
      });
      this.consecutiveFailures = 0;
      this.lastReason = "ok";
    } catch (error) {
      this.consecutiveFailures += 1;
      this.lastReason = classifyAgyFailure(error);
      this.logger.warn({
        reason: "ASSISTANT_MODEL_PROBE_FAILED",
        provider_reason: this.lastReason,
        consecutive_failures: this.consecutiveFailures,
      });
    } finally {
      this.lastProbeAtMs = this.now();
    }
  }
}
