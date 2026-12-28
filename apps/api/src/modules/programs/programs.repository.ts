import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";
import type { ProgramRecord } from "./programs.types";

@Injectable()
export class ProgramsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: {
    slug: string;
    title: string;
    description: string | null;
  }): Promise<ProgramRecord> {
    return this.prisma.program.create({
      data: input,
      select: {
        id: true,
        slug: true,
        title: true,
        description: true,
        isPublished: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async list(): Promise<ProgramRecord[]> {
    return this.prisma.program.findMany({
      orderBy: [{ title: "asc" }, { id: "asc" }],
      select: {
        id: true,
        slug: true,
        title: true,
        description: true,
        isPublished: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async findById(id: bigint): Promise<ProgramRecord | null> {
    return this.prisma.program.findUnique({
      where: { id },
      select: {
        id: true,
        slug: true,
        title: true,
        description: true,
        isPublished: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  /** Mọi course kèm program (nếu có) và cohort của nó — khung cây cho thống kê enrollment. */
  async listCoursesWithCohorts() {
    return this.prisma.course.findMany({
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      select: {
        id: true,
        slug: true,
        title: true,
        programId: true,
        cohorts: {
          orderBy: [{ startDate: "asc" }, { id: "asc" }],
          select: { id: true, code: true, title: true, status: true, capacity: true },
        },
      },
    });
  }

  async countEnrollmentsByCohortAndStatus(): Promise<
    Array<{ cohortId: bigint; status: string; count: number }>
  > {
    const rows = await this.prisma.enrollment.groupBy({
      by: ["cohortId", "status"],
      _count: { _all: true },
    });
    return rows.map((row) => ({
      cohortId: row.cohortId,
      status: row.status,
      count: row._count._all,
    }));
  }

  async cohortExists(id: bigint): Promise<boolean> {
    const cohort = await this.prisma.cohort.findUnique({ where: { id }, select: { id: true } });
    return cohort !== null;
  }

  /** Chỉ chọn `ho_ten` của người dùng — không email, số điện thoại hay dữ liệu nào khác. */
  async listCohortStudents(cohortId: bigint): Promise<Array<{ name: string; status: string }>> {
    const rows = await this.prisma.enrollment.findMany({
      where: { cohortId },
      orderBy: [{ user: { hoTen: "asc" } }, { id: "asc" }],
      select: { status: true, user: { select: { hoTen: true } } },
    });
    return rows.map((row) => ({ name: row.user.hoTen, status: row.status }));
  }
}
