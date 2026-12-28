import type { ZodTypeAny } from "zod";
import { auditLogsQuerySchema } from "../../modules/audit/dto/audit-logs-query.dto";
import { escalationIdParamSchema } from "../../modules/bot-gateway/dto/escalation-id.param";
import { assignEscalationBodySchema } from "../../modules/bot-gateway/dto/assign-escalation.dto";
import { courseIdParamsSchema } from "../../modules/catalog/catalog.controller";
import { assignTrainerBodySchema } from "../../modules/cohorts/dto/assign-trainer.dto";
import { cohortIdParamSchema as cohortsCohortIdParamSchema } from "../../modules/cohorts/dto/cohort-id.param";
import { cohortSessionIdParamSchema as cohortsCohortSessionIdParamSchema } from "../../modules/cohorts/dto/cohort-session-id.param";
import { cohortSessionItemSchema } from "../../modules/cohorts/dto/create-cohort-sessions.dto";
import { createCohortBodySchema } from "../../modules/cohorts/dto/create-cohort.dto";
import {
  cohortCurriculumAccessParamSchema,
  grantCohortCurriculumAccessBodySchema,
} from "../../modules/cohorts/dto/grant-cohort-curriculum-access.dto";
import { staffCohortIdParamSchema } from "../../modules/cohorts/dto/staff-cohort-sessions.query";
import { createCourseBodySchema } from "../../modules/curriculum/dto/create-course.dto";
import { createCurriculumVersionBodySchema } from "../../modules/curriculum/dto/create-curriculum-version.dto";
import { curriculumVersionIdParamSchema } from "../../modules/curriculum/dto/curriculum-version-id.param";
import { lessonIdParamSchema } from "../../modules/curriculum/dto/lesson-id.param";
import { createEnrollmentBodySchema } from "../../modules/enrollment/dto/create-enrollment.dto";
import { enrollmentIdParamSchema } from "../../modules/enrollment/dto/enrollment-id.param";
import { formAssignmentIdParamSchema } from "../../modules/forms/dto/form-assignment-id.param";
import { submitFormResponseBodySchema } from "../../modules/forms/dto/submit-form-response.dto";
import {
  cohortKnowledgeDocParamsSchema,
  cohortKnowledgeParamsSchema,
  courseKnowledgeDocParamsSchema,
  courseKnowledgeParamsSchema,
  globalKnowledgeDocParamsSchema,
} from "../../modules/knowledge-documents/dto/knowledge-documents.dto";
import { MCP_TOOLS } from "../../modules/mcp/mcp-tools.registry";
import { assignmentDraftQuerySchema } from "../../modules/me/dto/assignment-draft.dto";
import { meAssignmentIdParamSchema } from "../../modules/me/dto/assignment-id.param";
import { meAssignmentSubmissionsQuerySchema } from "../../modules/me/dto/assignment-submissions.query";
import { myAssignmentsQuerySchema } from "../../modules/me/dto/assignments.query";
import { cohortSessionIdParamSchema as meCohortSessionIdParamSchema } from "../../modules/me/dto/cohort-session-id.param";
import { cohortIdParamSchema as meCohortIdParamSchema } from "../../modules/me/dto/cohort-sessions.query";
import { notificationIdParamSchema } from "../../modules/me/dto/notification-id.param";
import { programIdParamSchema } from "../../modules/programs/dto/program-id.param";
import { assignmentIdParamSchema } from "../../modules/submissions/dto/assignment-id.param";
import { submissionIdParamSchema } from "../../modules/submissions/dto/submission-id.param";
import { approveZaloLinkRequestBodySchema } from "../../modules/zalo-link/dto/approve-zalo-link-request.dto";
import { zaloLinkIdParamSchema } from "../../modules/zalo-link/dto/zalo-link-id.param";
import { decodeCursor } from "./cursor.util";
import { knowledgeDocumentIdParamSchema } from "../../modules/assistant/dto/me-knowledge.dto";

/**
 * Mọi schema id mà API ép sang BigInt rồi đưa xuống Postgres `bigint`: id vượt
 * 9223372036854775807 phải bị chính schema từ chối (400 / MCP -32602), không lọt xuống Prisma
 * thành 500. "007" giữ đúng hành vi hiện có của từng dạng: dạng chuỗi `^[1-9][0-9]*$` từ chối,
 * dạng `z.coerce.bigint()` nhận thành 7n.
 */
const PG_MAX = "9223372036854775807";
const OVER_RANGE = ["9223372036854775808", "99999999999999999999", "1".repeat(40)];
/** Chuỗi `BigInt()` đọc ra 7n mà không phải chuỗi chữ số thập phân. */
const DISGUISED = [" 7", "7 ", "7\n", "\t7", "0x7", "0X7", "0b111", "0o7", "+7"];

type Form = "string" | "coerce";

function field(schema: { shape: Record<string, ZodTypeAny> }, key: string): ZodTypeAny {
  const value = schema.shape[key];
  if (!value) throw new Error(`missing field ${key}`);
  return value;
}

const mcpTools = new Map(MCP_TOOLS.map((tool) => [tool.name, tool.inputSchema]));
function mcpField(tool: string, key: string): ZodTypeAny {
  const schema = mcpTools.get(tool);
  if (!schema) throw new Error(`missing MCP tool ${tool}`);
  return field(schema, key);
}

const CASES: Array<[string, ZodTypeAny, Form]> = [
  ["cohorts cohortIdParamSchema.id", field(cohortsCohortIdParamSchema, "id"), "string"],
  ["cohorts cohortSessionIdParamSchema.id", field(cohortsCohortSessionIdParamSchema, "id"), "string"],
  ["cohorts cohortSessionItemSchema.lessonId", field(cohortSessionItemSchema, "lessonId"), "string"],
  ["cohorts createCohortBodySchema.courseId", field(createCohortBodySchema, "courseId"), "string"],
  ["cohorts createCohortBodySchema.curriculumVersionId", field(createCohortBodySchema, "curriculumVersionId"), "string"],
  ["cohorts grant body curriculumVersionId", field(grantCohortCurriculumAccessBodySchema, "curriculumVersionId"), "string"],
  ["cohorts curriculum-access param id", field(cohortCurriculumAccessParamSchema, "id"), "string"],
  ["cohorts curriculum-access param curriculumVersionId", field(cohortCurriculumAccessParamSchema, "curriculumVersionId"), "string"],
  ["cohorts assignTrainerBodySchema.trainer_id", field(assignTrainerBodySchema, "trainer_id"), "coerce"],
  ["cohorts staffCohortIdParamSchema.id", field(staffCohortIdParamSchema, "id"), "coerce"],
  ["curriculum createCourseBodySchema.programId", field(createCourseBodySchema, "programId"), "string"],
  ["curriculum createCurriculumVersionBodySchema.courseId", field(createCurriculumVersionBodySchema, "courseId"), "string"],
  ["curriculum curriculumVersionIdParamSchema.id", field(curriculumVersionIdParamSchema, "id"), "string"],
  ["curriculum lessonIdParamSchema.id", field(lessonIdParamSchema, "id"), "string"],
  ["enrollment createEnrollmentBodySchema.cohortId", field(createEnrollmentBodySchema, "cohortId"), "string"],
  ["enrollment enrollmentIdParamSchema.id", field(enrollmentIdParamSchema, "id"), "string"],
  ["forms formAssignmentIdParamSchema.id", field(formAssignmentIdParamSchema, "id"), "string"],
  [
    "forms answers[].questionId",
    field(submitFormResponseBodySchema.shape.answers.element, "questionId"),
    "string",
  ],
  ["programs programIdParamSchema.id", field(programIdParamSchema, "id"), "string"],
  ["submissions assignmentIdParamSchema.id", field(assignmentIdParamSchema, "id"), "string"],
  ["submissions submissionIdParamSchema.id", field(submissionIdParamSchema, "id"), "string"],
  ["audit auditLogsQuerySchema.resource_id", field(auditLogsQuerySchema, "resource_id"), "string"],
  ["audit auditLogsQuerySchema.actor_id", field(auditLogsQuerySchema, "actor_id"), "string"],
  ["bot-gateway escalationIdParamSchema.id", field(escalationIdParamSchema, "id"), "string"],
  ["zalo-link zaloLinkIdParamSchema.id", field(zaloLinkIdParamSchema, "id"), "string"],
  ["catalog courseIdParamsSchema.id", field(courseIdParamsSchema, "id"), "coerce"],
  ["me cohortIdParamSchema.id", field(meCohortIdParamSchema, "id"), "coerce"],
  ["me cohortSessionIdParamSchema.id", field(meCohortSessionIdParamSchema, "id"), "coerce"],
  ["me meAssignmentIdParamSchema.id", field(meAssignmentIdParamSchema, "id"), "coerce"],
  ["me notificationIdParamSchema.id", field(notificationIdParamSchema, "id"), "coerce"],
  ["me assignmentDraftQuerySchema.cohort_id", field(assignmentDraftQuerySchema, "cohort_id"), "coerce"],
  ["me meAssignmentSubmissionsQuerySchema.cohort_id", field(meAssignmentSubmissionsQuerySchema, "cohort_id"), "coerce"],
  ["me myAssignmentsQuerySchema.cohort_id", field(myAssignmentsQuerySchema, "cohort_id"), "coerce"],
  ["knowledge course params courseId", field(courseKnowledgeParamsSchema, "courseId"), "coerce"],
  ["knowledge course doc params courseId", field(courseKnowledgeDocParamsSchema, "courseId"), "coerce"],
  ["knowledge course doc params docId", field(courseKnowledgeDocParamsSchema, "docId"), "coerce"],
  ["knowledge cohort params id", field(cohortKnowledgeParamsSchema, "id"), "coerce"],
  ["knowledge cohort doc params id", field(cohortKnowledgeDocParamsSchema, "id"), "coerce"],
  ["knowledge cohort doc params docId", field(cohortKnowledgeDocParamsSchema, "docId"), "coerce"],
  ["knowledge global doc params docId", field(globalKnowledgeDocParamsSchema, "docId"), "coerce"],
  ["me knowledge documentId param", knowledgeDocumentIdParamSchema, "string"],
  ...(
    [
      ["list_courses", "programId"],
      ["get_course", "courseId"],
      ["add_lesson", "curriculumVersionId"],
      ["add_assignment", "lessonId"],
      ["publish_curriculum_version", "curriculumVersionId"],
      ["add_cohort_sessions", "cohortId"],
      ["assign_trainer", "cohortId"],
      ["assign_trainer", "trainer_id"],
      ["open_enrollment", "cohortId"],
      ["grant_cohort_curriculum_access", "cohortId"],
      ["grant_cohort_curriculum_access", "curriculumVersionId"],
      ["list_cohort_students", "cohortId"],
      ["my_schedule", "cohortId"],
      ["my_assignments", "cohortId"],
      ["my_upcoming", "cohortId"],
      ["my_grades", "assignmentId"],
      ["my_grades", "cohortId"],
      ["get_session_materials", "sessionId"],
      ["get_lesson", "lessonId"],
      ["save_assignment_draft", "assignmentId"],
      ["save_assignment_draft", "cohortId"],
      ["create_submission_upload_link", "assignmentId"],
      ["create_submission_upload_link", "cohortId"],
      ["my_pending_uploads", "assignmentId"],
      ["read_knowledge_document", "documentId"],
      ["submit_assignment", "assignmentId"],
      ["submit_assignment", "cohortId"],
      ["create_course", "programId"],
      ["create_curriculum_version", "courseId"],
      ["create_cohort", "courseId"],
      ["create_cohort", "curriculumVersionId"],
    ] as const
  ).map(([tool, key]): [string, ZodTypeAny, Form] => [`mcp ${tool}.${key}`, mcpField(tool, key), "string"]),
];

describe("schema id ép sang Postgres bigint", () => {
  test("bảng phủ mọi tool MCP có tham số id", () => {
    const withIdInput = MCP_TOOLS.filter((tool) =>
      Object.keys(tool.inputSchema.shape).some((key) => /id$/i.test(key) && !/^uploadIds$/.test(key)),
    ).map((tool) => tool.name);
    const covered = new Set(CASES.filter(([name]) => name.startsWith("mcp ")).map(([name]) => name.slice(4).split(".")[0]));
    expect(withIdInput.filter((name) => !covered.has(name))).toEqual([]);
  });

  describe.each(CASES)("%s", (_name, schema, form) => {
    test.each(["1", PG_MAX])("%s ⇒ hợp lệ", (value) => {
      const parsed = schema.safeParse(value);
      expect(parsed.success).toBe(true);
      expect(parsed.success && String(parsed.data)).toBe(value);
    });

    test.each([...OVER_RANGE, "-1", "0", "abc", "12abc", "", ...DISGUISED])("%j ⇒ bị từ chối", (value) => {
      expect(schema.safeParse(value).success).toBe(false);
    });

    test.each([7, 1e20])("số JSON %p ⇒ bị từ chối", (value) => {
      expect(schema.safeParse(value).success).toBe(false);
    });

    test("\"007\" giữ hành vi hiện có của dạng schema", () => {
      const parsed = schema.safeParse("007");
      if (form === "string") {
        expect(parsed.success).toBe(false);
      } else {
        expect(parsed.success && parsed.data).toBe(7n);
      }
    });
  });

  test("zalo-link approve userId: web gửi số JSON nên nhận số nguyên dương; chuỗi theo luật chung", () => {
    const userId = field(approveZaloLinkRequestBodySchema, "userId");
    for (const [value, expected] of [[7, 7n], ["7", 7n], ["007", 7n], [PG_MAX, BigInt(PG_MAX)]] as const) {
      const parsed = userId.safeParse(value);
      expect(parsed.success && parsed.data).toBe(expected);
    }
    for (const value of [...OVER_RANGE, "-1", "0", "abc", "", ...DISGUISED, 0, -1, 1.5, 1e20, Number.NaN, true, null]) {
      expect(userId.safeParse(value).success).toBe(false);
    }
  });

  test("bot-gateway assign_escalation: id ngoài miền bigint bị từ chối, giữ nguyên việc nhận 0 và số âm", () => {
    const assignee = field(assignEscalationBodySchema, "assignee_user_id");
    for (const value of [PG_MAX, "1", "0", "-1", "-9223372036854775808"]) {
      expect(assignee.safeParse(value).success).toBe(true);
    }
    for (const value of [...OVER_RANGE, "-9223372036854775809", "abc"]) {
      expect(assignee.safeParse(value).success).toBe(false);
    }
  });

  test("id vượt miền nằm trong cursor ⇒ VALIDATION_FAILED", () => {
    const cursor = (id: number) => Buffer.from(JSON.stringify({ id }), "utf8").toString("base64url");
    expect(decodeCursor(cursor(Number.MAX_SAFE_INTEGER)).id).toBe(BigInt(Number.MAX_SAFE_INTEGER));
    for (const id of [1e19, 1e20, 1e40]) {
      expect(() => decodeCursor(cursor(id))).toThrow(expect.objectContaining({ code: "VALIDATION_FAILED" }));
    }
  });
});
