import { HncaException } from "../../common/exceptions/hnca.exception";
import type { PrismaService } from "../../common/database/prisma.service";
import type { AssistantUsageMucDich, AssistantUsageRepository } from "./assistant-usage.repository";
import {
  ASSISTANT_SYSTEM_DAILY_BUDGET_USD_MICROS,
  ASSISTANT_USER_DAILY_LIMIT,
  computeCostUsdMicros,
} from "./assistant.constants";
import type { AssistantGenerateResult } from "./assistant.types";

/**
 * Cổng trần dùng chung của Bé Thông và "AI đọc giúp" (`.ai/DC-ai-ho-tro-kiem-bai.md` §6): trong MỘT
 * transaction giữ khoá advisory theo `user_id`, đếm lượt hôm nay (mọi `muc_dich`) ⇒ đủ 30 thì `429`;
 * tổng chi phí hệ thống hôm nay ≥ $10 thì `503`; còn lại ghi dòng giữ chỗ rồi commit. Khoá chỉ giữ
 * trong bước đếm + ghi chỗ, không giữ lúc gọi model. Trả id dòng giữ chỗ để caller finalize.
 */
export async function reserveAssistantUsage(
  prisma: PrismaService,
  repo: AssistantUsageRepository,
  userId: bigint,
  usageDay: Date,
  mucDich: AssistantUsageMucDich,
): Promise<bigint> {
  return prisma.$transaction(async (tx) => {
    await repo.lockUserForUsage(userId, { tx });

    const usedToday = await repo.countUsageForUserDay(userId, usageDay, { tx });
    if (usedToday >= ASSISTANT_USER_DAILY_LIMIT) {
      throw new HncaException({
        code: "ASSISTANT_USER_DAILY_LIMIT",
        message: "Daily assistant question limit reached.",
      });
    }

    const systemCostToday = await repo.sumSystemCostForDay(usageDay, { tx });
    if (systemCostToday >= ASSISTANT_SYSTEM_DAILY_BUDGET_USD_MICROS) {
      throw new HncaException({
        code: "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED",
        message: "System-wide daily assistant budget exhausted.",
      });
    }

    return repo.insertPendingUsage(userId, usageDay, { tx }, mucDich);
  });
}

/** Chi phí ghi vào `assistant_usage`: lượt trả lời qua agy không tính tiền, lượt Claude tính theo token. */
export function usageCostUsdMicros(result: AssistantGenerateResult): bigint {
  return result.provider === "agy" ? 0n : computeCostUsdMicros(result.inputTokens, result.outputTokens);
}
