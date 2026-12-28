import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { THU_VIEN_STAFF_ROLES } from "./thu-vien.types";

/**
 * Cổng quyền ĐỌC mục Tài liệu (`.ai/DR-thu-vien-tai-lieu.md` §4) — một chỗ duy nhất, route REST và tool MCP cùng gọi.
 * Được đọc khi có vai giảng viên/mentor/admin, hoặc có ít nhất một ghi danh `active`/`completed` ở bất kỳ lớp nào.
 * `suspended`, `pending`, `withdrawn`, `refunded`, chưa ghi danh ⇒ `THU_VIEN_KHONG_CO_QUYEN`.
 */
@Injectable()
export class ThuVienAccessService {
  constructor(private readonly prisma: PrismaService) {}

  /** `true` khi người này được đọc mục Tài liệu; `/v1/me` trả đúng giá trị này để web quyết định hiện mục nav. */
  async coQuyenDoc(user: ResolvedWebUser): Promise<boolean> {
    if (user.roles.some((role) => (THU_VIEN_STAFF_ROLES as readonly string[]).includes(role))) return true;
    const rows = await this.prisma.$queryRaw<Array<{ ok: number }>>`
      SELECT 1 AS ok
        FROM lop_hoc.enrollments
       WHERE user_id = ${BigInt(user.userId)} AND status IN ('active', 'completed')
       LIMIT 1`;
    return rows.length > 0;
  }

  async assertCoQuyenDoc(user: ResolvedWebUser): Promise<void> {
    if (await this.coQuyenDoc(user)) return;
    throw new HncaException({
      code: "THU_VIEN_KHONG_CO_QUYEN",
      message: "Mục Tài liệu dành cho học viên đã ghi danh.",
    });
  }
}
