import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";
import type { RepositoryContext } from "../../common/database/base.repository";
import type {
  CoercedFormAnswer,
  CreateFormResponseInput,
  CreateFormResponseResult,
  FormAssignmentForResponseRecord,
  FormQuestionRecord,
  FormQuestionType,
  FormResponseMode,
} from "./form.types";

/**
 * Physical writer của `lop_hoc.forms`, `form_versions`, `form_questions`,
 * `form_assignments`, `form_participations`, `form_responses`, `form_answers`
 * (nhánh `hnca-api`, §4 Ownership Matrix — toàn bộ 7 bảng cùng
 * `FormsModule`). B11 chỉ chạm 4 bảng cần cho command `submitFormResponse`
 * (`form_assignments` đọc, `form_questions` đọc, `form_participations` +
 * `form_responses` + `form_answers` ghi) — `forms`/`form_versions` KHÔNG có
 * command nào freeze ở `§14` cho B11 (tạo form/version là admin tool ngoài
 * scope route này). Field allowlist tường minh mọi query — không `SELECT *`.
 */
@Injectable()
export class FormsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findFormAssignmentForResponse(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<FormAssignmentForResponseRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.formAssignment.findUnique({
      where: { id },
      select: {
        id: true,
        formVersionId: true,
        targetType: true,
        targetId: true,
        responseMode: true,
        isActive: true,
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      formVersionId: row.formVersionId,
      targetType: row.targetType,
      targetId: row.targetId,
      responseMode: row.responseMode as FormResponseMode,
      isActive: row.isActive,
    };
  }

  /**
   * Người dùng có ghi danh `active` hoặc `completed` ở lớp mà form được gán không. `cohort` so
   * thẳng `cohort_id`; `cohort_session` đi qua lớp của buổi; `course` nhận mọi lớp thuộc khoá đó.
   * `target_type` lạ trả `false`. Học viên `suspended`, `withdrawn`, `refunded`… không được nộp.
   */
  async isEnrolledInFormTarget(
    targetType: string,
    targetId: bigint,
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const status = { in: ["active", "completed"] };
    if (targetType === "cohort") {
      return (await client.enrollment.count({ where: { userId, cohortId: targetId, status } })) > 0;
    }
    if (targetType === "cohort_session") {
      const session = await client.cohortSession.findUnique({
        where: { id: targetId },
        select: { cohortId: true },
      });
      if (!session) return false;
      return (
        (await client.enrollment.count({ where: { userId, cohortId: session.cohortId, status } })) > 0
      );
    }
    if (targetType === "course") {
      return (
        (await client.enrollment.count({ where: { userId, status, cohort: { courseId: targetId } } })) > 0
      );
    }
    return false;
  }

  /**
   * Chống nộp lặp — `UNIQUE(form_assignment_id, user_id)` (migration 005
   * dòng 214). `findFirst` thay vì `findUnique` theo compound key để không
   * phụ thuộc tên field Prisma tự sinh cho `@@unique` không đặt tên.
   */
  async hasParticipated(
    formAssignmentId: bigint,
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.formParticipation.findFirst({
      where: { formAssignmentId, userId },
      select: { id: true },
    });
    return row !== null;
  }

  async findQuestionsForVersion(
    formVersionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<FormQuestionRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.formQuestion.findMany({
      where: { formVersionId },
      select: {
        id: true,
        orderIndex: true,
        questionType: true,
        label: true,
        isRequired: true,
        optionsJson: true,
      },
      orderBy: { orderIndex: "asc" },
    });
    return rows.map((row) => ({
      id: row.id,
      orderIndex: row.orderIndex,
      questionType: row.questionType as FormQuestionType,
      label: row.label,
      isRequired: row.isRequired,
      optionsJson: row.optionsJson,
    }));
  }

  /** Bắt `P2002` trên `UNIQUE(form_assignment_id, user_id)` ở Service — race chống nộp lặp. */
  async createParticipation(
    formAssignmentId: bigint,
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint }> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.formParticipation.create({
      data: { formAssignmentId, userId },
      select: { id: true },
    });
    return { id: row.id };
  }

  /**
   * INV-016 (ẩn danh, COMMENT ON TABLE `form_responses` migration 005 dòng
   * 245-248): khi `response_mode='anonymous_to_staff'`, `input.userId` PHẢI
   * là `null` — Service chịu trách nhiệm quyết định trước khi gọi hàm này,
   * Repository chỉ INSERT nguyên văn field đã được quyết định (không tự
   * suy luận response_mode ở đây).
   */
  async createResponse(
    input: CreateFormResponseInput,
    ctx: RepositoryContext = {},
  ): Promise<CreateFormResponseResult> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.formResponse.create({
      data: {
        formAssignmentId: input.formAssignmentId,
        userId: input.userId,
        anonymousToken: input.anonymousToken,
      },
      select: { id: true, submittedAt: true },
    });
    return { id: row.id, submittedAt: row.submittedAt };
  }

  /** `UNIQUE(response_id, question_id)` (migration 005 dòng 240) — mỗi câu hỏi tối đa 1 answer/response, đã đảm bảo bởi Service (không cho trùng questionId trong 1 request). */
  async createAnswers(
    responseId: bigint,
    answers: CoercedFormAnswer[],
    ctx: RepositoryContext = {},
  ): Promise<void> {
    if (answers.length === 0) return;
    const client = ctx.tx ?? this.prisma;
    await client.formAnswer.createMany({
      data: answers.map((a) => ({
        responseId,
        questionId: a.questionId,
        numberValue: a.numberValue,
        textValue: a.textValue,
        jsonValue: a.jsonValue ?? undefined,
      })),
    });
  }
}
