import { Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";

/**
 * Cột mà code api hiện tại ghi trực tiếp nhưng do một migration GẦN ĐÂY thêm vào. Deploy api mới
 * lên DB chưa áp migration đó thì api vẫn khởi động, vẫn trả `SELECT 1` — chỉ các câu ghi cột này
 * lỗi 500. Chốt này làm ca đó lộ ra ở `/health/ready` (Kuma canh) và trong log lúc khởi động.
 * Mẫu: `apps/worker/src/db/schema-guard.ts`.
 */
export const API_REQUIRED_COLUMNS = [
  { schema: "he_thong", table: "assistant_usage", column: "muc_dich", migration: "047" },
  { schema: "lop_hoc", table: "cohorts", column: "zalo_group_invite_url", migration: "048" },
  { schema: "lop_hoc", table: "cohorts", column: "cho_phep_hoi_be_thong", migration: "051" },
] as const;

export type ApiRequiredColumn = (typeof API_REQUIRED_COLUMNS)[number];

export interface ApiSchemaGuardResult {
  ok: boolean;
  missing: ApiRequiredColumn[];
}

function columnKey(c: { schema: string; table: string; column: string }): string {
  return `${c.schema}.${c.table}.${c.column}`;
}

/** Câu log/thông báo chỉ ghép từ hằng số trong `API_REQUIRED_COLUMNS`, không chứa chữ từ ngoài. */
export function missingColumnMessage(c: ApiRequiredColumn): string {
  return `Schema guard: thiếu cột ${columnKey(c)} — migration ${c.migration} chưa áp. Đường API phụ thuộc cột này sẽ lỗi 500 tới khi áp.`;
}

/**
 * Kiểm một lần lúc khởi động (log lỗi nếu thiếu) và mỗi lần `/health/ready` gọi tới cho tới khi đủ
 * cột. Đủ rồi thì nhớ kết quả: migration không bị gỡ khi api đang chạy. Thiếu thì kiểm lại mỗi lần,
 * nên áp migration xong là readiness tự xanh, không cần khởi động lại api.
 *
 * Không làm bootstrap fail: Coolify healthcheck dùng `/health/live`, nên bootstrap fail là container
 * restart-loop và cả api sập, trong khi thiếu cột chỉ hỏng đường trợ lý (`09. SPEC-deployment.md` §4.5c).
 */
@Injectable()
export class ApiSchemaGuard implements OnApplicationBootstrap {
  private readonly logger = new Logger(ApiSchemaGuard.name);
  private confirmed = false;

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const result = await this.check();
      for (const c of result.missing) this.logger.error(missingColumnMessage(c));
    } catch (err) {
      this.logger.error(`Schema guard: không kiểm được schema lúc khởi động (${err instanceof Error ? err.name : "unknown"}).`);
    }
  }

  async check(): Promise<ApiSchemaGuardResult> {
    if (this.confirmed) return { ok: true, missing: [] };
    const rows = await this.prisma.$queryRaw<{ table_schema: string; table_name: string; column_name: string }[]>(Prisma.sql`
      SELECT table_schema, table_name, column_name FROM information_schema.columns
      WHERE (table_schema, table_name, column_name) IN (${Prisma.join(
        API_REQUIRED_COLUMNS.map((c) => Prisma.sql`(${c.schema}, ${c.table}, ${c.column})`),
      )})
    `);
    const present = new Set(rows.map((r) => columnKey({ schema: r.table_schema, table: r.table_name, column: r.column_name })));
    const missing = API_REQUIRED_COLUMNS.filter((c) => !present.has(columnKey(c)));
    this.confirmed = missing.length === 0;
    return { ok: this.confirmed, missing };
  }
}
