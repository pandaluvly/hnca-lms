import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";

@Injectable()
export class AssistantAgyDailyRepository {
  constructor(private readonly prisma: PrismaService) {}

  async claimSlot(ngay: Date, cap: number): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ so_cau: number }[]>(Prisma.sql`
      INSERT INTO he_thong.assistant_agy_daily (ngay, so_cau)
      SELECT ${ngay}, 1 WHERE ${cap} > 0
      ON CONFLICT (ngay) DO UPDATE
        SET so_cau = he_thong.assistant_agy_daily.so_cau + 1
        WHERE he_thong.assistant_agy_daily.so_cau < ${cap}
      RETURNING so_cau
    `);
    return rows.length === 1;
  }
}
