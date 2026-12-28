import { Prisma } from "@prisma/client";
import type { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { formSubmittedEmitSchema } from "../events/dto/outbox-event-emit.schemas";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import type { FormsRepository } from "./forms.repository";
import { FormsService } from "./forms.service";
import type {
  FormAssignmentForResponseRecord,
  FormQuestionRecord,
} from "./form.types";

/** Cùng pattern `submissions.service.spec.ts` (B10): `$transaction` mock chạy callback ngay với một `tx` cố định. */
function makePrisma(): { prisma: PrismaService; tx: unknown } {
  const tx = { marker: "fake-tx" };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(tx),
    ),
  };
  return { prisma: prisma as unknown as PrismaService, tx };
}

function makeRepo(
  overrides: Partial<Record<keyof FormsRepository, jest.Mock>> = {},
): FormsRepository {
  return {
    findFormAssignmentForResponse: jest.fn(),
    isEnrolledInFormTarget: jest.fn().mockResolvedValue(true),
    hasParticipated: jest.fn().mockResolvedValue(false),
    findQuestionsForVersion: jest.fn().mockResolvedValue([]),
    createParticipation: jest.fn().mockResolvedValue({ id: 700n }),
    createResponse: jest.fn(),
    createAnswers: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as FormsRepository;
}

function makeOutbox(): OutboxWriterService {
  return {
    emit: jest.fn().mockResolvedValue({ eventId: "evt-1" }),
  } as unknown as OutboxWriterService;
}

const IDENTIFIED_ASSIGNMENT: FormAssignmentForResponseRecord = {
  id: 10n,
  formVersionId: 100n,
  targetType: "cohort",
  targetId: 5n,
  responseMode: "identified",
  isActive: true,
};

const ANONYMOUS_ASSIGNMENT: FormAssignmentForResponseRecord = {
  ...IDENTIFIED_ASSIGNMENT,
  responseMode: "anonymous_to_staff",
};

const RATING_QUESTION: FormQuestionRecord = {
  id: 1n,
  orderIndex: 1,
  questionType: "rating_5",
  label: "Bạn đánh giá buổi học thế nào?",
  isRequired: true,
  optionsJson: null,
};

const TEXT_QUESTION: FormQuestionRecord = {
  id: 2n,
  orderIndex: 2,
  questionType: "short_text",
  label: "Góp ý thêm",
  isRequired: false,
  optionsJson: null,
};

const SINGLE_CHOICE_QUESTION: FormQuestionRecord = {
  id: 3n,
  orderIndex: 3,
  questionType: "single_choice",
  label: "Bạn biết khoá học qua đâu?",
  isRequired: true,
  optionsJson: ["facebook", "friend", "other"],
};

const RESPONSE_RESULT = {
  id: 900n,
  submittedAt: new Date("2026-08-20T10:00:00.000Z"),
};

describe("FormsService.submitFormResponse", () => {
  it("form identified, đủ answer -> INSERT participation + response(userId set) + answers, emit form.submitted kèm user_id", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findFormAssignmentForResponse: jest
        .fn()
        .mockResolvedValue(IDENTIFIED_ASSIGNMENT),
      findQuestionsForVersion: jest
        .fn()
        .mockResolvedValue([RATING_QUESTION, TEXT_QUESTION]),
      createResponse: jest.fn().mockResolvedValue(RESPONSE_RESULT),
    });
    const outbox = makeOutbox();
    const service = new FormsService(prisma, repo, outbox);

    const result = await service.submitFormResponse(
      10n,
      42n,
      {
        answers: [
          { questionId: 1n, value: 5 },
          { questionId: 2n, value: "Rất hữu ích" },
        ],
      },
      "cid-1",
    );

    expect(result).toEqual({
      responseId: "900",
      submittedAt: "2026-08-20T10:00:00.000Z",
    });
    expect(repo.createParticipation).toHaveBeenCalledWith(10n, 42n, { tx });
    expect(repo.createResponse).toHaveBeenCalledWith(
      { formAssignmentId: 10n, userId: 42n, anonymousToken: null },
      { tx },
    );
    expect(repo.createAnswers).toHaveBeenCalledWith(
      900n,
      expect.arrayContaining([
        { questionId: 1n, numberValue: 5, textValue: null, jsonValue: null },
        {
          questionId: 2n,
          numberValue: null,
          textValue: "Rất hữu ích",
          jsonValue: null,
        },
      ]),
      { tx },
    );
    expect(outbox.emit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        eventType: "form.submitted",
        aggregateId: 900n,
        correlationId: "cid-1",
        payload: expect.objectContaining({
          form_response_id: "900",
          form_assignment_id: "10",
          user_id: "42",
        }),
      }),
    );
    // CONTRACT-EVENT-04/05 (`docs/spec/10. SPEC-testing.md §6`): validate ĐÚNG args
    // THẬT `FormsService.submitFormResponse` truyền vào `outbox.emit()`.
    expect(() =>
      formSubmittedEmitSchema.parse((outbox.emit as jest.Mock).mock.calls[0][1]),
    ).not.toThrow();
  });

  it("form anonymous_to_staff -> response.userId=null + anonymousToken sinh mới, outbox KHÔNG chứa user_id (INV-016)", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findFormAssignmentForResponse: jest
        .fn()
        .mockResolvedValue(ANONYMOUS_ASSIGNMENT),
      findQuestionsForVersion: jest.fn().mockResolvedValue([RATING_QUESTION]),
      createResponse: jest.fn().mockResolvedValue(RESPONSE_RESULT),
    });
    const outbox = makeOutbox();
    const service = new FormsService(prisma, repo, outbox);

    await service.submitFormResponse(
      10n,
      42n,
      { answers: [{ questionId: 1n, value: 4 }] },
      undefined,
    );

    expect(repo.createResponse).toHaveBeenCalledWith(
      expect.objectContaining({ formAssignmentId: 10n, userId: null }),
      { tx },
    );
    const createResponseCallArg = (repo.createResponse as jest.Mock).mock
      .calls[0][0];
    expect(typeof createResponseCallArg.anonymousToken).toBe("string");
    expect(createResponseCallArg.anonymousToken.length).toBeGreaterThan(0);

    const emittedPayload = (outbox.emit as jest.Mock).mock.calls[0][1]
      .payload as Record<string, unknown>;
    expect(emittedPayload).not.toHaveProperty("user_id");
    // CONTRACT-EVENT-05: nhánh anonymous cũng phải khớp schema (user_id optional).
    expect(() =>
      formSubmittedEmitSchema.parse((outbox.emit as jest.Mock).mock.calls[0][1]),
    ).not.toThrow();
  });

  it("single_choice -> jsonValue nhận string, không đụng numberValue/textValue", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findFormAssignmentForResponse: jest
        .fn()
        .mockResolvedValue(IDENTIFIED_ASSIGNMENT),
      findQuestionsForVersion: jest
        .fn()
        .mockResolvedValue([SINGLE_CHOICE_QUESTION]),
      createResponse: jest.fn().mockResolvedValue(RESPONSE_RESULT),
    });
    const service = new FormsService(prisma, repo, makeOutbox());

    await service.submitFormResponse(
      10n,
      42n,
      { answers: [{ questionId: 3n, value: "facebook" }] },
      undefined,
    );

    expect(repo.createAnswers).toHaveBeenCalledWith(
      900n,
      [
        {
          questionId: 3n,
          numberValue: null,
          textValue: null,
          jsonValue: "facebook",
        },
      ],
      expect.anything(),
    );
  });

  it("form không tồn tại (0 row) -> FORM_CLOSED, HTTP 400 (không rơi vào fallback 500)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findFormAssignmentForResponse: jest.fn().mockResolvedValue(null),
    });
    const service = new FormsService(prisma, repo, makeOutbox());

    const err = await service
      .submitFormResponse(999n, 42n, { answers: [] }, undefined)
      .catch((e: unknown) => e);

    expect(err).toMatchObject({ code: "FORM_CLOSED" });
    // Bug thật phát hiện qua review_diff độc lập trước khi commit: FORM_CLOSED
    // từng thiếu trong HTTP_STATUS_BY_ERROR_CODE (error-codes.ts), khiến
    // HncaException fallback `?? 500` thay vì `400` theo §14. Assert trực
    // tiếp getStatus() ở đây để hồi quy không lặp lại lỗi này.
    expect((err as HncaException).getStatus()).toBe(400);
  });

  it("form is_active=false -> FORM_CLOSED, HTTP 400", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findFormAssignmentForResponse: jest
        .fn()
        .mockResolvedValue({ ...IDENTIFIED_ASSIGNMENT, isActive: false }),
    });
    const service = new FormsService(prisma, repo, makeOutbox());

    const err = await service
      .submitFormResponse(
        10n,
        42n,
        { answers: [{ questionId: 1n, value: 5 }] },
        undefined,
      )
      .catch((e: unknown) => e);

    expect(err).toMatchObject({ code: "FORM_CLOSED" });
    expect((err as HncaException).getStatus()).toBe(400);
  });

  it("người nộp không ghi danh ở đối tượng của form -> FORM_CLOSED, không ghi gì", async () => {
    const { prisma, tx } = makePrisma();
    const isEnrolledInFormTarget = jest.fn().mockResolvedValue(false);
    const createParticipation = jest.fn();
    const createResponse = jest.fn();
    const repo = makeRepo({
      findFormAssignmentForResponse: jest
        .fn()
        .mockResolvedValue(IDENTIFIED_ASSIGNMENT),
      isEnrolledInFormTarget,
      createParticipation,
      createResponse,
    });
    const outbox = makeOutbox();
    const service = new FormsService(prisma, repo, outbox);

    const err = await service
      .submitFormResponse(
        10n,
        42n,
        { answers: [{ questionId: 1n, value: 5 }] },
        undefined,
      )
      .catch((e: unknown) => e);

    expect(err).toMatchObject({ code: "FORM_CLOSED" });
    expect((err as HncaException).getStatus()).toBe(400);
    expect(isEnrolledInFormTarget).toHaveBeenCalledWith("cohort", 5n, 42n, { tx });
    expect(createParticipation).not.toHaveBeenCalled();
    expect(createResponse).not.toHaveBeenCalled();
    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("actor đã nộp trước đó (form_participations) -> ALREADY_SUBMITTED, HTTP 409", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findFormAssignmentForResponse: jest
        .fn()
        .mockResolvedValue(IDENTIFIED_ASSIGNMENT),
      hasParticipated: jest.fn().mockResolvedValue(true),
    });
    const service = new FormsService(prisma, repo, makeOutbox());

    const err = await service
      .submitFormResponse(
        10n,
        42n,
        { answers: [{ questionId: 1n, value: 5 }] },
        undefined,
      )
      .catch((e: unknown) => e);

    expect(err).toMatchObject({ code: "ALREADY_SUBMITTED" });
    expect((err as HncaException).getStatus()).toBe(409);
  });

  it("race: unique violation (P2002) khi INSERT form_participations -> ALREADY_SUBMITTED", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError(
      "unique violation",
      { code: "P2002", clientVersion: "6.19.3" },
    );
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findFormAssignmentForResponse: jest
        .fn()
        .mockResolvedValue(IDENTIFIED_ASSIGNMENT),
      findQuestionsForVersion: jest.fn().mockResolvedValue([RATING_QUESTION]),
      createParticipation: jest.fn().mockRejectedValue(p2002),
    });
    const service = new FormsService(prisma, repo, makeOutbox());

    await expect(
      service.submitFormResponse(
        10n,
        42n,
        { answers: [{ questionId: 1n, value: 5 }] },
        undefined,
      ),
    ).rejects.toMatchObject({ code: "ALREADY_SUBMITTED" });
  });

  it("thiếu answer cho question bắt buộc -> VALIDATION_FAILED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findFormAssignmentForResponse: jest
        .fn()
        .mockResolvedValue(IDENTIFIED_ASSIGNMENT),
      findQuestionsForVersion: jest
        .fn()
        .mockResolvedValue([RATING_QUESTION, TEXT_QUESTION]),
    });
    const service = new FormsService(prisma, repo, makeOutbox());

    await expect(
      service.submitFormResponse(10n, 42n, { answers: [] }, undefined),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("answer trỏ tới questionId không thuộc form này -> VALIDATION_FAILED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findFormAssignmentForResponse: jest
        .fn()
        .mockResolvedValue(IDENTIFIED_ASSIGNMENT),
      findQuestionsForVersion: jest.fn().mockResolvedValue([RATING_QUESTION]),
    });
    const service = new FormsService(prisma, repo, makeOutbox());

    await expect(
      service.submitFormResponse(
        10n,
        42n,
        { answers: [{ questionId: 999n, value: 5 }] },
        undefined,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("2 answer trùng questionId trong 1 request -> VALIDATION_FAILED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findFormAssignmentForResponse: jest
        .fn()
        .mockResolvedValue(IDENTIFIED_ASSIGNMENT),
      findQuestionsForVersion: jest.fn().mockResolvedValue([RATING_QUESTION]),
    });
    const service = new FormsService(prisma, repo, makeOutbox());

    await expect(
      service.submitFormResponse(
        10n,
        42n,
        {
          answers: [
            { questionId: 1n, value: 5 },
            { questionId: 1n, value: 4 },
          ],
        },
        undefined,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("rating_5 vượt trần (6) -> VALIDATION_FAILED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findFormAssignmentForResponse: jest
        .fn()
        .mockResolvedValue(IDENTIFIED_ASSIGNMENT),
      findQuestionsForVersion: jest.fn().mockResolvedValue([RATING_QUESTION]),
    });
    const service = new FormsService(prisma, repo, makeOutbox());

    await expect(
      service.submitFormResponse(
        10n,
        42n,
        { answers: [{ questionId: 1n, value: 6 }] },
        undefined,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("rating_5 nhận string thay vì number -> VALIDATION_FAILED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findFormAssignmentForResponse: jest
        .fn()
        .mockResolvedValue(IDENTIFIED_ASSIGNMENT),
      findQuestionsForVersion: jest.fn().mockResolvedValue([RATING_QUESTION]),
    });
    const service = new FormsService(prisma, repo, makeOutbox());

    await expect(
      service.submitFormResponse(
        10n,
        42n,
        { answers: [{ questionId: 1n, value: "5" as unknown as number }] },
        undefined,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("short_text optional (is_required=false) không được trả lời -> vẫn thành công", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findFormAssignmentForResponse: jest
        .fn()
        .mockResolvedValue(IDENTIFIED_ASSIGNMENT),
      findQuestionsForVersion: jest
        .fn()
        .mockResolvedValue([RATING_QUESTION, TEXT_QUESTION]),
      createResponse: jest.fn().mockResolvedValue(RESPONSE_RESULT),
    });
    const service = new FormsService(prisma, repo, makeOutbox());

    const result = await service.submitFormResponse(
      10n,
      42n,
      { answers: [{ questionId: 1n, value: 3 }] },
      undefined,
    );

    expect(result.responseId).toBe("900");
    expect(repo.createAnswers).toHaveBeenCalledWith(
      900n,
      [{ questionId: 1n, numberValue: 3, textValue: null, jsonValue: null }],
      expect.anything(),
    );
  });
});
