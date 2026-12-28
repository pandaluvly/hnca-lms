import { Inject, Injectable, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ZoomClient } from "@hnca/zoom-client";
import type { EnvConfig } from "../../common/config/env.schema";

/** Chỗ tiêm `fetch` giả khi test; production không khai nên `ZoomClient` dùng `fetch` toàn cục. */
export const ZOOM_HOST_FETCH = Symbol("ZOOM_HOST_FETCH");

/** Cấu hình Zoom đọc từ env và một `ZoomClient` dùng chung cho mọi service của module (host, học viên, nhân sự). */
@Injectable()
export class ZoomRuntime {
  private zoomClient: { readonly credentialsKey: string; readonly client: ZoomClient } | undefined;

  constructor(
    private readonly configService: ConfigService<EnvConfig, true>,
    @Optional() @Inject(ZOOM_HOST_FETCH) private readonly fetchFn?: typeof fetch,
  ) {}

  /** `ConfigService.get` trả chuỗi `process.env` thô khi giá trị đã validate là `undefined`, nên rỗng coi như vắng. */
  env(key: keyof EnvConfig): string | undefined {
    const value = this.configService.get(key, { infer: true }) as unknown;
    return typeof value === "string" && value.trim() !== "" ? value : undefined;
  }

  /** Một `ZoomClient` dùng chung (giữ token S2S); đổi hoặc mất thông tin đăng nhập thì dựng lại hoặc không có. */
  client(): ZoomClient | undefined {
    const accountId = this.env("ZOOM_ACCOUNT_ID");
    const clientId = this.env("ZOOM_CLIENT_ID");
    const clientSecret = this.env("ZOOM_CLIENT_SECRET");
    if (!accountId || !clientId || !clientSecret) return undefined;
    const credentialsKey = JSON.stringify([accountId, clientId, clientSecret]);
    if (this.zoomClient?.credentialsKey !== credentialsKey) {
      this.zoomClient = {
        credentialsKey,
        client: new ZoomClient({ accountId, clientId, clientSecret, ...(this.fetchFn ? { fetchFn: this.fetchFn } : {}) }),
      };
    }
    return this.zoomClient.client;
  }
}
