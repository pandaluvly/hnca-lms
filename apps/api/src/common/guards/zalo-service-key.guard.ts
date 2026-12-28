import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import type { EnvConfig } from "../config/env.schema";
import { HncaException } from "../exceptions/hnca.exception";
import { timingSafeStringEqual } from "../utils/timing-safe.util";

export const ZALO_SERVICE_KEY_HEADER = "x-service-key";

@Injectable()
export class ZaloServiceKeyGuard implements CanActivate {
  constructor(private readonly configService: ConfigService<EnvConfig, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const provided = context.switchToHttp().getRequest<Request>().header(ZALO_SERVICE_KEY_HEADER);
    if (!provided) throw new HncaException({ code: "INVALID_SERVICE_KEY", message: "Missing X-Service-Key header." });
    const current = this.configService.get("ZALO_BOT_SERVICE_SECRET", { infer: true });
    if (timingSafeStringEqual(provided, current)) return true;
    const previous = this.configService.get("ZALO_BOT_SERVICE_SECRET_PREVIOUS", { infer: true });
    if (previous && timingSafeStringEqual(provided, previous)) return true;
    throw new HncaException({ code: "INVALID_SERVICE_KEY", message: "Invalid X-Service-Key." });
  }
}
