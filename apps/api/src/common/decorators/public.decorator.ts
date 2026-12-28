import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC_KEY = "hnca:isPublic";

/**
 * Đánh dấu route KHÔNG cần AuthGuard (Better Auth session). Dùng cho health
 * probes, webhook ingress (verify bằng provider signature riêng, không phải
 * Better Auth session), và Bot Gateway (verify bằng BotServiceKeyGuard riêng).
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
