import { SetMetadata } from "@nestjs/common";

export const BOT_INGRESS_CLASS_KEY = "hnca:botIngressClass";

/**
 * Class A/B/C — SPEC-api §8.2. Guard đọc metadata này để quyết định có chạy
 * BotActorContextResolver (chỉ Class C) hay không. KHÔNG đặt decorator này
 * lên route ngoài Bot Gateway module.
 */
export type BotIngressClass = "A" | "B" | "C";

export const BotIngressClassMeta = (ingressClass: BotIngressClass) =>
  SetMetadata(BOT_INGRESS_CLASS_KEY, ingressClass);
