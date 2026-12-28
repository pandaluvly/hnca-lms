import { randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { FormsRepository } from "./forms.repository";
import type {
  CoercedFormAnswer,
  FormQuestionRecord,
  SubmitFormResponseResponseDto,
} from "./form.types";

export interface SubmitFormResponseAnswerInput {
  questionId: bigint;
  value: number | string | string[];
}

export interface SubmitFormResponseInput {
  answers: SubmitFormResponseAnswerInput[];
}

/**
 * Application Service cho command duy nhất `FormsModule` freeze ở SPEC-api
 * §14 / SPEC-web v4.8 §8:
 *   - `POST /v1/forms/:id/responses` (Actor "Public / Student" — xem
 *     docstring `submitFormResponse` cho quyết định actor).
 *
 * Class A theo §7, generic Web idempotency (CONTRA-14) vẫn tắt — cùng quy
 * ước B7-B10: domain check + business write + outbox write trong MỘT
 * `prisma.$transaction`.
 *
 * `:id` trong route = `form_assignments.id`, xem docstring
 * `FormAssignmentForResponseRecord` (form.types.ts) cho lý do đọc từ DDL.
 */
@Injectable()
export class FormsService {
  private readonly logger = new Logger(FormsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly formsRepo: FormsRepository,
    private readonly outbox: OutboxWriterService,
  ) {}

  /**
   * Actor tối thiểu "Public / Student" (§14): KHÔNG dùng `@Public()`
   * (bypass AuthGuard hoàn toàn) — `form_participations.user_id` là
   * `NOT NULL REFERENCES nguoi_dung(id)` (migration 005 dòng 212), nghĩa là
   * ngay cả với form `anonymous_to_staff`, actor BẮT BUỘC phải là user đã
   * resolve được (đã đăng nhập) để chống nộp lặp — "ẩn danh" ở đây chỉ có
   * nghĩa là KHÔNG ghi `user_id` vào `form_responses`, không phải cho phép
   * khách vãng lai chưa đăng nhập. Đọc "Public" trong §14 là "không giới
   * hạn role cụ thể" (không `@Roles(...)`) — KHÔNG phải "không cần
   * AuthGuard".
   *
   * Người nộp phải có ghi danh `active` hoặc `completed` ở đối tượng form được gán
   * (`target_type`/`target_id`, xem `FormsRepository.isEnrolledInFormTarget`), kiểm trong cùng
   * transaction với câu ghi. Không đạt thì trả `FORM_CLOSED` giống ca form không tồn tại, để người
   * gọi không dò được form của lớp khác.
   */
  async submitFormResponse(
    formAssignmentId: bigint,
    actorUserId: bigint,
    input: SubmitFormResponseInput,
    correlationId?: string,
  ): Promise<SubmitFormResponseResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const assignment = await this.formsRepo.findFormAssignmentForResponse(
        formAssignmentId,
        { tx },
      );
      // §14 Expected Errors chỉ liệt `400 FORM_CLOSED` / `409 ALREADY_SUBMITTED`
      // — không có 404 riêng. "Không tồn tại" và "is_active=false" gộp về
      // FORM_CLOSED (tránh tự sáng tác code mới, cùng nguyên tắc B10
      // SUB-IDOR-01: 0 kết quả -> code từ chối chung, không phân biệt).
      if (!assignment || !assignment.isActive) {
        throw new HncaException({
          code: "FORM_CLOSED",
          message: "Form is not open for responses.",
        });
      }
      if (assignment.responseMode === "student_choice") {
        throw new HncaException({
          code: "FORM_CLOSED",
          message: "This form must be submitted through its cohort survey route.",
        });
      }
      const enrolled = await this.formsRepo.isEnrolledInFormTarget(
        assignment.targetType,
        assignment.targetId,
        actorUserId,
        { tx },
      );
      if (!enrolled) {
        throw new HncaException({
          code: "FORM_CLOSED",
          message: "Form is not open for responses.",
        });
      }

      const alreadyParticipated = await this.formsRepo.hasParticipated(
        formAssignmentId,
        actorUserId,
        { tx },
      );
      if (alreadyParticipated) {
        throw new HncaException({
          code: "ALREADY_SUBMITTED",
          message: "You have already submitted a response for this form.",
        });
      }

      const questions = await this.formsRepo.findQuestionsForVersion(
        assignment.formVersionId,
        { tx },
      );
      const coercedAnswers = this.validateAndCoerceAnswers(
        questions,
        input.answers,
      );

      try {
        await this.formsRepo.createParticipation(formAssignmentId, actorUserId, {
          tx,
        });
      } catch (err) {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === "P2002"
        ) {
          // Race: request khác đã INSERT cùng (form_assignment_id, user_id)
          // giữa lúc `hasParticipated` đọc ở trên và INSERT này — backstop
          // `UNIQUE(form_assignment_id, user_id)` (migration 005 dòng 214).
          this.logger.warn(
            `submitFormResponse: unique violation on form_participations for formAssignmentId=${formAssignmentId}, userId=${actorUserId} — concurrent submission.`,
          );
          throw new HncaException({
            code: "ALREADY_SUBMITTED",
            message:
              "A concurrent response for this form was just submitted (race).",
          });
        }
        throw err;
      }

      const isAnonymous = assignment.responseMode === "anonymous_to_staff";
      const response = await this.formsRepo.createResponse(
        {
          formAssignmentId,
          // INV-016 (COMMENT ON TABLE form_responses, migration 005 dòng
          // 245-248): TUYỆT ĐỐI không ghi user_id khi anonymous_to_staff.
          userId: isAnonymous ? null : actorUserId,
          anonymousToken: isAnonymous ? randomUUID() : null,
        },
        { tx },
      );

      await this.formsRepo.createAnswers(response.id, coercedAnswers, { tx });

      await this.outbox.emit(tx, {
        eventType: "form.submitted",
        aggregateId: response.id,
        payload: {
          form_response_id: response.id.toString(),
          form_assignment_id: formAssignmentId.toString(),
          // INV-016 áp dụng CẢ cho outbox payload — event này có consumer
          // ngoài hnca-api (n8n, §10.2 dòng 25) nên leak user_id vào đây
          // phá vỡ đúng lời hứa ẩn danh mà migration comment yêu cầu.
          ...(isAnonymous ? {} : { user_id: actorUserId.toString() }),
        },
        correlationId,
      });

      return {
        responseId: response.id.toString(),
        submittedAt: response.submittedAt.toISOString(),
      };
    });
  }

  /**
   * Validate answers theo đúng `form_questions` của `form_version` (KHÔNG
   * fetch-rồi-lọc theo tên bảng khác — chỉ dùng dữ liệu đã load sẵn).
   *
   * CONTRA-PENDING (không tự quyết, chỉ ghi nhận): `options_json` shape
   * KHÔNG được freeze ở bất kỳ SPEC nào (SPEC-web/SPEC-api chỉ ghi
   * `JSONB`), nên B11 KHÔNG validate giá trị `single_choice`/
   * `multiple_choice` so với nội dung thật của `options_json` — chỉ ép
   * đúng kiểu dữ liệu (string / string[]). Việc "chọn có nằm trong danh
   * sách option không" cần spec đóng băng shape của `options_json` trước.
   */
  private validateAndCoerceAnswers(
    questions: FormQuestionRecord[],
    answers: SubmitFormResponseAnswerInput[],
  ): CoercedFormAnswer[] {
    const questionsById = new Map(questions.map((q) => [q.id, q]));
    const coercedByQuestionId = new Map<bigint, CoercedFormAnswer>();

    for (const answer of answers) {
      const question = questionsById.get(answer.questionId);
      if (!question) {
        throw new HncaException({
          code: "VALIDATION_FAILED",
          message: `Question "${answer.questionId}" does not belong to this form.`,
        });
      }
      if (coercedByQuestionId.has(answer.questionId)) {
        throw new HncaException({
          code: "VALIDATION_FAILED",
          message: `Duplicate answer for question "${answer.questionId}".`,
        });
      }
      coercedByQuestionId.set(
        answer.questionId,
        this.coerceAnswerValue(question, answer.value),
      );
    }

    for (const question of questions) {
      if (question.isRequired && !coercedByQuestionId.has(question.id)) {
        throw new HncaException({
          code: "VALIDATION_FAILED",
          message: `Missing required answer for question "${question.id}".`,
        });
      }
    }

    return Array.from(coercedByQuestionId.values());
  }

  private coerceAnswerValue(
    question: FormQuestionRecord,
    value: number | string | string[],
  ): CoercedFormAnswer {
    const base = { questionId: question.id, numberValue: null, textValue: null, jsonValue: null };

    switch (question.questionType) {
      case "rating_5":
      case "nps_10": {
        const max = question.questionType === "rating_5" ? 5 : 10;
        if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) {
          throw new HncaException({
            code: "VALIDATION_FAILED",
            message: `Question "${question.id}" (${question.questionType}) requires an integer between 0 and ${max}.`,
          });
        }
        return { ...base, numberValue: value };
      }
      case "rating_5_per_session": {
        throw new HncaException({
          code: "VALIDATION_FAILED",
          message: `Question "${question.id}" must be submitted through its cohort survey route.`,
        });
      }
      case "short_text":
      case "long_text": {
        const maxLen = question.questionType === "short_text" ? 500 : 5000;
        if (typeof value !== "string" || value.trim().length === 0) {
          throw new HncaException({
            code: "VALIDATION_FAILED",
            message: `Question "${question.id}" (${question.questionType}) requires non-empty text.`,
          });
        }
        if (value.length > maxLen) {
          throw new HncaException({
            code: "VALIDATION_FAILED",
            message: `Question "${question.id}" answer exceeds max length (${maxLen}).`,
          });
        }
        return { ...base, textValue: value };
      }
      case "single_choice": {
        if (typeof value !== "string" || value.length === 0) {
          throw new HncaException({
            code: "VALIDATION_FAILED",
            message: `Question "${question.id}" (single_choice) requires a single string option.`,
          });
        }
        return { ...base, jsonValue: value as Prisma.InputJsonValue };
      }
      case "multiple_choice": {
        if (
          !Array.isArray(value) ||
          value.length === 0 ||
          !value.every((v) => typeof v === "string" && v.length > 0)
        ) {
          throw new HncaException({
            code: "VALIDATION_FAILED",
            message: `Question "${question.id}" (multiple_choice) requires a non-empty array of string options.`,
          });
        }
        return { ...base, jsonValue: value as Prisma.InputJsonValue };
      }
      /* istanbul ignore next -- exhaustive theo FORM_QUESTION_TYPES, CHECK constraint DB đã chặn giá trị lạ */
      default: {
        const exhaustiveCheck: never = question.questionType;
        throw new Error(`Unknown question_type: ${String(exhaustiveCheck)}`);
      }
    }
  }
}
