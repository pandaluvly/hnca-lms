import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { ENROLLMENT_STATUSES } from "../enrollment/enrollment.types";
import type { CreateProgramBody } from "./dto/create-program.dto";
import { ProgramsRepository } from "./programs.repository";
import {
  type CohortStudentDto,
  type CourseEnrollmentStatsDto,
  type EnrollmentStatsDto,
  type ProgramDto,
  type ProgramRecord,
} from "./programs.types";

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

@Injectable()
export class ProgramsService {
  constructor(
    private readonly programsRepository: ProgramsRepository,
    private readonly enrollmentService: EnrollmentService,
  ) {}

  async createProgram(input: CreateProgramBody): Promise<ProgramDto> {
    try {
      return this.toDto(
        await this.programsRepository.create({
          slug: input.slug,
          title: input.title,
          description: input.description ?? null,
        }),
      );
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new HncaException({
          code: "BAD_REQUEST",
          message: `slug "${input.slug}" đã được dùng.`,
        });
      }
      throw err;
    }
  }

  async listPrograms(): Promise<ProgramDto[]> {
    return (await this.programsRepository.list()).map((program) => this.toDto(program));
  }

  async getProgram(id: bigint): Promise<ProgramDto> {
    const program = await this.programsRepository.findById(id);
    if (!program) {
      throw new HncaException({ code: "NOT_FOUND", message: "Program not found." });
    }
    return this.toDto(program);
  }

  /** Sĩ số theo cây program → course → cohort. Program không có course vẫn được liệt kê. */
  async getEnrollmentStats(): Promise<EnrollmentStatsDto> {
    const [programs, courses, counts] = await Promise.all([
      this.programsRepository.list(),
      this.programsRepository.listCoursesWithCohorts(),
      this.programsRepository.countEnrollmentsByCohortAndStatus(),
    ]);
    const seatsByCohort = await this.enrollmentService.countConsumedSeatsByCohort(
      courses.flatMap((course) => course.cohorts.map((cohort) => cohort.id)),
    );

    const countsByCohort = new Map<bigint, Record<string, number>>();
    for (const row of counts) {
      let byStatus = countsByCohort.get(row.cohortId);
      if (!byStatus) {
        byStatus = Object.fromEntries(ENROLLMENT_STATUSES.map((status) => [status, 0]));
        countsByCohort.set(row.cohortId, byStatus);
      }
      byStatus[row.status] = (byStatus[row.status] ?? 0) + row.count;
    }

    const coursesByProgram = new Map<bigint | null, CourseEnrollmentStatsDto[]>();
    for (const course of courses) {
      const dto: CourseEnrollmentStatsDto = {
        id: course.id.toString(),
        slug: course.slug,
        title: course.title,
        cohorts: course.cohorts.map((cohort) => {
          const enrollmentsByStatus =
            countsByCohort.get(cohort.id) ??
            Object.fromEntries(ENROLLMENT_STATUSES.map((status) => [status, 0]));
          const seatsTaken = seatsByCohort.get(cohort.id) ?? 0;
          return {
            id: cohort.id.toString(),
            code: cohort.code,
            title: cohort.title,
            status: cohort.status,
            capacity: cohort.capacity,
            enrollmentsByStatus,
            seatsTaken,
            seatsLeft: Math.max(cohort.capacity - seatsTaken, 0),
          };
        }),
      };
      const bucket = coursesByProgram.get(course.programId) ?? [];
      bucket.push(dto);
      coursesByProgram.set(course.programId, bucket);
    }

    return {
      programs: programs.map((program) => ({
        id: program.id.toString(),
        slug: program.slug,
        title: program.title,
        courses: coursesByProgram.get(program.id) ?? [],
      })),
      coursesWithoutProgram: coursesByProgram.get(null) ?? [],
    };
  }

  async listCohortStudents(cohortId: bigint): Promise<CohortStudentDto[]> {
    if (!(await this.programsRepository.cohortExists(cohortId))) {
      throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
    }
    return this.programsRepository.listCohortStudents(cohortId);
  }

  private toDto(program: ProgramRecord): ProgramDto {
    return {
      id: program.id.toString(),
      slug: program.slug,
      title: program.title,
      description: program.description,
      isPublished: program.isPublished,
      createdAt: program.createdAt.toISOString(),
      updatedAt: program.updatedAt.toISOString(),
    };
  }
}
