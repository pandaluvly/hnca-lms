import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";

export interface AgyUsageDay {
  ngay: Date;
  soCau: number;
}

/** Số ngày gần nhất trả về cho trang usage agy. */
export const AGY_USAGE_DAYS = 30;

@Injectable()
export class AgyUsageService {
  constructor(private readonly prisma: PrismaService) {}

  /** Đọc bộ đếm `he_thong.assistant_agy_daily`, ngày mới nhất trước. Chỉ đọc. */
  async listRecent(): Promise<AgyUsageDay[]> {
    return this.prisma.$queryRaw<AgyUsageDay[]>`
      SELECT ngay, so_cau AS "soCau"
      FROM he_thong.assistant_agy_daily
      ORDER BY ngay DESC
      LIMIT ${AGY_USAGE_DAYS}
    `;
  }
}
