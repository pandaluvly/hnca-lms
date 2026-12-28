import type { Request } from "express";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import type { AuditContext } from "./audit.types";
import { resolveClientIp } from "./client-ip";

/**
 * Dựng `AuditContext` cho **đường Web** (route đi qua `AuthGuard` + `RbacGuard`,
 * actor lấy từ `@CurrentUser` — xem `.ai/PLAN-audit-trail-phase3.md` §5 #A:
 * đối chiếu code xác nhận `@CurrentUser`/`ResolvedWebUser` là decorator của
 * đường Web, `@CurrentActor`/`ResolvedBotActor` CHỈ dùng cho Bot Gateway
 * Class C).
 *
 * Gom vào một helper dùng chung thay vì lặp lại ở từng controller — lô 3b còn
 * 5 route Web nữa phải retrofit, mỗi chỗ tự trích IP/user-agent là 5 cơ hội
 * để lệch nhau.
 *
 * `?? null` chứ không để `undefined`: cột `ip_address`/`user_agent` nullable,
 * và `AuditContext` chốt 1 kiểu `| null` cho cả hai đường vào (§2.2 PLAN).
 */
export function buildWebAuditContext(
  user: ResolvedWebUser,
  req: Request,
): AuditContext {
  return {
    actorId: BigInt(user.userId),
    kenh: "web",
    ipAddress: resolveClientIp(req),
    userAgent: req.headers["user-agent"] ?? null,
  };
}
