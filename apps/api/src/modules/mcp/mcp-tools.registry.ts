import { z } from "zod";
import { positiveIdString } from "../../common/utils/pg-bigint-id";
import type { HncaRole } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { decodeCursor, encodeCursor } from "../../common/utils/cursor.util";
import type { AuditContext } from "../audit/audit.types";
import type { CohortsService } from "../cohorts/cohorts.service";
import { assignTrainerBodySchema } from "../cohorts/dto/assign-trainer.dto";
import { createCohortSessionsBodySchema } from "../cohorts/dto/create-cohort-sessions.dto";
import { createCohortBodySchema } from "../cohorts/dto/create-cohort.dto";
import type { CurriculumService } from "../curriculum/curriculum.service";
import { createAssignmentBodySchema } from "../curriculum/dto/create-assignment.dto";
import { createCourseBodySchema } from "../curriculum/dto/create-course.dto";
import { createCurriculumVersionBodySchema } from "../curriculum/dto/create-curriculum-version.dto";
import { createLessonBodySchema } from "../curriculum/dto/create-lesson.dto";
import type { EnrollmentService } from "../enrollment/enrollment.service";
import { myEnrollmentsQuerySchema } from "../me/dto/my-enrollments.query";
import { myAssignmentsQuerySchema } from "../me/dto/assignments.query";
import { putAssignmentDraftBodySchema } from "../me/dto/assignment-draft.dto";
import {
  knowledgeDocumentTitleSchema,
  knowledgeSearchQuerySchema,
} from "../assistant/dto/me-knowledge.dto";
import type { MeKnowledgeService } from "../assistant/me-knowledge.service";
import { createProgramBodySchema } from "../programs/dto/create-program.dto";
import type { ProgramsService } from "../programs/programs.service";
import { submitAssignmentBodySchema } from "../submissions/dto/submit-assignment.dto";
import type { MyAssignmentResponseDto } from "../submissions/submission.types";
import type { SubmissionsService } from "../submissions/submissions.service";
import { listBaiQuerySchema, slugParamSchema, timQuerySchema } from "../thu-vien/thu-vien.dto";
import type { ThuVienService } from "../thu-vien/thu-vien.service";
import { loadStudentSchedule, toEnrollmentView, type StudentSessionView } from "./student-views";
import type { UploadLinksService } from "./upload-links.service";

/** Service mà tool gọi — đúng các service REST đang dùng, không SQL riêng, không gọi HTTP. */
export interface McpToolDeps {
  programs: ProgramsService;
  curriculum: CurriculumService;
  cohorts: CohortsService;
  enrollment: EnrollmentService;
  submissions: SubmissionsService;
  uploadLinks: UploadLinksService;
  thuVien: ThuVienService;
  knowledge: MeKnowledgeService;
}

/** Ngữ cảnh của một lời gọi tool: actor đã resolve từ bearer token. */
export interface McpCallContext {
  actor: ResolvedWebUser;
  audit: AuditContext;
  correlationId?: string;
}

export interface McpToolDefinition<S extends z.AnyZodObject = z.AnyZodObject> {
  name: string;
  title: string;
  description: string;
  /** Danh sách role, so khớp không phân cấp như `RbacGuard`: actor cần ít nhất một role. */
  roles: readonly HncaRole[];
  /**
   * Route REST mà `roles` phải BẰNG ĐÚNG `@Roles` của nó (`tests/invariants/mcp-tool-roles.test.mjs`).
   * Tool phản chiếu một route thì ghi route đó; tool đọc không có route REST riêng ghi route
   * read-model `/v1/admin/*` mà nó đứng cạnh.
   */
  rolesFrom: readonly string[];
  readOnly: boolean;
  inputSchema: S;
  handler(deps: McpToolDeps, input: z.infer<S>, ctx: McpCallContext): Promise<unknown>;
}

function defineTool<S extends z.AnyZodObject>(tool: McpToolDefinition<S>): McpToolDefinition<S> {
  return tool;
}

/** Cùng luật `RbacGuard`: không phân cấp, actor có ít nhất một role trong danh sách. */
export function actorMayCallTool(
  tool: Pick<McpToolDefinition, "roles">,
  actorRoles: readonly string[],
): boolean {
  return tool.roles.some((role) => actorRoles.includes(role));
}

const positiveId = positiveIdString();

const ADMIN_COURSES_DEFAULT_LIMIT = 20;
const ADMIN_COURSES_MAX_LIMIT = 100;

const UPCOMING_DEFAULT_LIMIT = 5;
const UPCOMING_MAX_LIMIT = 20;

/** `cohortId` tuỳ chọn của tool học viên ⇒ tham số `cohortId: bigint | null` của service. */
function optionalId(id: string | undefined): bigint | null {
  return id === undefined ? null : BigInt(id);
}

/**
 * Cổng phạm vi lớp của `GET /v1/me/cohorts/:id/sessions` (`CohortResourceGuard`, audience
 * `student`): học viên phải có enrollment ở lớp `cohortId`, không thì `FORBIDDEN`.
 */
async function assertStudentInCohort(deps: McpToolDeps, userId: bigint, cohortId: bigint): Promise<void> {
  try {
    await deps.enrollment.getStudentProgress(userId, cohortId);
  } catch (err) {
    if (err instanceof HncaException && err.code === "NOT_ENROLLED") {
      throw new HncaException({ code: "FORBIDDEN", message: "Actor không được phép truy cập lớp học này." });
    }
    throw err;
  }
}

const submitShape = submitAssignmentBodySchema.innerType().shape;
const draftShape = putAssignmentDraftBodySchema.shape;

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  defineTool({
    name: "list_programs",
    title: "Danh sách chương trình",
    description: "Liệt kê mọi chương trình (program), mỗi chương trình nhóm nhiều khoá học.",
    roles: ["academic_admin", "super_admin"],
    rolesFrom: ["GET /v1/admin/programs"],
    readOnly: true,
    inputSchema: z.object({}).strict(),
    handler: (deps) => deps.programs.listPrograms(),
  }),
  defineTool({
    name: "create_program",
    title: "Tạo chương trình",
    description: "Tạo một chương trình mới (chỉ để nhóm khoá học). `slug` dạng kebab-case, duy nhất.",
    roles: ["academic_admin"],
    rolesFrom: ["POST /v1/programs"],
    readOnly: false,
    inputSchema: createProgramBodySchema,
    handler: (deps, input) => deps.programs.createProgram(input),
  }),
  defineTool({
    name: "list_courses",
    title: "Danh sách khoá học",
    description:
      "Liệt kê khoá học. Có `programId` ⇒ mọi khoá của chương trình đó theo thứ tự `sortOrder`; " +
      "không có ⇒ mọi khoá, phân trang bằng `limit` (tối đa 100) và `cursor` lấy từ `nextCursor`. " +
      "Hai cách đều trả cùng dạng dòng: kèm `hien_tren_danh_muc` và `open_cohorts`.",
    roles: ["academic_admin", "super_admin"],
    rolesFrom: ["GET /v1/admin/courses", "GET /v1/admin/programs/:id/courses"],
    readOnly: true,
    inputSchema: z
      .object({
        programId: positiveId.optional(),
        limit: z.number().int().positive().max(ADMIN_COURSES_MAX_LIMIT).optional(),
        cursor: z.string().optional(),
      })
      .strict(),
    handler: async (deps, input) => {
      if (input.programId !== undefined) {
        if (input.limit !== undefined || input.cursor !== undefined) {
          throw new HncaException({
            code: "BAD_REQUEST",
            message: "`limit`/`cursor` chỉ dùng khi không truyền `programId`.",
          });
        }
        const programId = BigInt(input.programId);
        await deps.programs.getProgram(programId);
        return { courses: await deps.curriculum.listAdminProgramCourses(programId), nextCursor: null };
      }
      const page = await deps.curriculum.listAdminCourses(
        input.limit ?? ADMIN_COURSES_DEFAULT_LIMIT,
        input.cursor === undefined ? null : decodeCursor(input.cursor).id,
      );
      return {
        courses: page.rows,
        nextCursor: page.nextCursor === null ? null : encodeCursor({ id: page.nextCursor }),
      };
    },
  }),
  defineTool({
    name: "get_course",
    title: "Chi tiết khoá học",
    description:
      "Một khoá học kèm mọi phiên bản giáo trình (curriculum version) của nó; mỗi phiên bản có " +
      "trạng thái (draft/published/archived) và danh sách bài học, bài tập, tài liệu.",
    roles: ["academic_admin", "super_admin"],
    rolesFrom: ["GET /v1/admin/curriculum-versions/:id"],
    readOnly: true,
    inputSchema: z.object({ courseId: positiveId }).strict(),
    handler: (deps, input) => deps.curriculum.getAdminCourse(BigInt(input.courseId)),
  }),
  defineTool({
    name: "create_course",
    title: "Tạo khoá học",
    description:
      "Tạo một khoá học. `programId` (tuỳ chọn) gắn khoá vào chương trình; `sortOrder` là thứ tự " +
      "trong chương trình.",
    roles: ["academic_admin"],
    rolesFrom: ["POST /v1/courses"],
    readOnly: false,
    inputSchema: createCourseBodySchema,
    handler: (deps, input) => deps.curriculum.createCourse(input),
  }),
  defineTool({
    name: "create_curriculum_version",
    title: "Tạo phiên bản giáo trình",
    description:
      "Tạo một phiên bản giáo trình ở trạng thái draft cho một khoá học. Thêm bài học/bài tập " +
      "vào draft rồi publish; phiên bản đã publish không sửa được nữa.",
    roles: ["academic_admin"],
    rolesFrom: ["POST /v1/curriculum-versions"],
    readOnly: false,
    inputSchema: createCurriculumVersionBodySchema,
    handler: (deps, input) => deps.curriculum.createCurriculumVersion(input),
  }),
  defineTool({
    name: "add_lesson",
    title: "Thêm bài học",
    description: "Thêm một bài học vào phiên bản giáo trình còn draft. `orderIndex` duy nhất trong phiên bản.",
    roles: ["academic_admin"],
    rolesFrom: ["POST /v1/curriculum-versions/:id/lessons"],
    readOnly: false,
    inputSchema: createLessonBodySchema.extend({ curriculumVersionId: positiveId }),
    handler: (deps, input) => {
      const { curriculumVersionId, ...lesson } = input;
      return deps.curriculum.createLesson(BigInt(curriculumVersionId), lesson);
    },
  }),
  defineTool({
    name: "add_assignment",
    title: "Thêm bài tập",
    description:
      "Gắn bài tập (một bài tập cho một bài học) vào bài học chưa có bài tập, của phiên bản giáo trình draft hoặc published (không archived). Bài tập đã gắn thì không sửa được.",
    roles: ["academic_admin"],
    rolesFrom: ["POST /v1/lessons/:id/assignment"],
    readOnly: false,
    inputSchema: createAssignmentBodySchema.extend({ lessonId: positiveId }),
    handler: (deps, input) => {
      const { lessonId, ...assignment } = input;
      return deps.curriculum.createAssignment(BigInt(lessonId), assignment);
    },
  }),
  defineTool({
    name: "publish_curriculum_version",
    title: "Publish phiên bản giáo trình",
    description:
      "Publish một phiên bản giáo trình draft (cần ít nhất một bài học). Sau khi publish, nội " +
      "dung phiên bản bị khoá vĩnh viễn; muốn sửa phải tạo phiên bản mới.",
    roles: ["academic_admin"],
    rolesFrom: ["POST /v1/curriculum-versions/:id/publish"],
    readOnly: false,
    inputSchema: z.object({ curriculumVersionId: positiveId }).strict(),
    handler: (deps, input, ctx) =>
      deps.curriculum.publishVersion(BigInt(input.curriculumVersionId), ctx.audit, ctx.correlationId),
  }),
  defineTool({
    name: "create_cohort",
    title: "Tạo lớp (khoá học số N)",
    description:
      "Tạo một lớp ở trạng thái draft cho một khoá học, ghim một phiên bản giáo trình đã publish. " +
      "Ngày theo dạng YYYY-MM-DD. Mở tuyển sinh bằng `open_enrollment`.",
    roles: ["academic_admin"],
    rolesFrom: ["POST /v1/cohorts"],
    readOnly: false,
    inputSchema: createCohortBodySchema,
    handler: (deps, input) => deps.cohorts.createCohort(input),
  }),
  defineTool({
    name: "add_cohort_sessions",
    title: "Thêm buổi học cho lớp",
    description:
      "Thêm một hoặc nhiều buổi học (tối đa 100) cho lớp, mỗi buổi gắn một bài học của phiên bản " +
      "giáo trình lớp đang dùng. Thời điểm theo ISO 8601 có múi giờ. Ghi tất cả hoặc không gì cả.",
    roles: ["academic_admin"],
    rolesFrom: ["POST /v1/cohorts/:id/sessions"],
    readOnly: false,
    inputSchema: z.object({ cohortId: positiveId, sessions: createCohortSessionsBodySchema }).strict(),
    handler: (deps, input, ctx) => deps.cohorts.createSessions(
      BigInt(input.cohortId),
      BigInt(ctx.actor.userId),
      input.sessions,
    ),
  }),
  defineTool({
    name: "assign_trainer",
    title: "Gán giảng viên/mentor cho lớp",
    description: "Gán một người dùng làm giảng viên hoặc mentor của lớp. Gán lại cùng cặp không tạo bản trùng.",
    roles: ["academic_admin", "super_admin"],
    rolesFrom: ["POST /v1/cohorts/:id/trainers"],
    readOnly: false,
    // `trainer_id` là chuỗi id: schema REST (`positiveBigintId()`) sinh JSON Schema chứa BigInt,
    // không serialize được trong `tools/list`.
    inputSchema: z
      .object({
        cohortId: positiveId,
        trainer_id: positiveId,
        role: assignTrainerBodySchema.shape.role,
      })
      .strict(),
    handler: (deps, input, ctx) =>
      deps.cohorts.assignTrainer(
        BigInt(input.cohortId),
        BigInt(input.trainer_id),
        input.role,
        ctx.audit,
      ),
  }),
  defineTool({
    name: "open_enrollment",
    title: "Mở tuyển sinh",
    description: "Chuyển lớp từ draft sang mở tuyển sinh (lớp phải ghim phiên bản giáo trình đã publish).",
    roles: ["academic_admin"],
    rolesFrom: ["POST /v1/cohorts/:id/open-enrollment"],
    readOnly: false,
    inputSchema: z.object({ cohortId: positiveId }).strict(),
    handler: (deps, input, ctx) =>
      deps.cohorts.openEnrollment(BigInt(input.cohortId), ctx.audit, ctx.correlationId),
  }),
  defineTool({
    name: "grant_cohort_curriculum_access",
    title: "Cho lớp xem phiên bản giáo trình mới hơn",
    description:
      "Cho học viên của một lớp xem thêm mọi bài học của một phiên bản giáo trình đã publish, mới hơn " +
      "phiên bản lớp đang ghim, của cùng khoá (tài liệu tham khảo). Phiên bản đang ghim hoặc cũ hơn bị " +
      "từ chối. Lịch học, bài tập và chấm điểm của lớp không đổi.",
    roles: ["academic_admin"],
    rolesFrom: ["POST /v1/cohorts/:id/curriculum-access"],
    readOnly: false,
    inputSchema: z.object({ cohortId: positiveId, curriculumVersionId: positiveId }).strict(),
    handler: (deps, input, ctx) =>
      deps.cohorts.grantCurriculumAccess(
        BigInt(input.cohortId),
        BigInt(input.curriculumVersionId),
        BigInt(ctx.actor.userId),
        ctx.audit.kenh,
      ),
  }),
  defineTool({
    name: "enrollment_stats",
    title: "Thống kê sĩ số",
    description:
      "Sĩ số theo chương trình → khoá học → lớp: sức chứa, số enrollment theo từng trạng thái, " +
      "số chỗ đã chiếm (enrollment active + suspended cộng suất đang giữ chờ thanh toán còn hạn) " +
      "và số chỗ còn lại.",
    roles: ["academic_admin", "super_admin"],
    rolesFrom: ["GET /v1/admin/programs"],
    readOnly: true,
    inputSchema: z.object({}).strict(),
    handler: (deps) => deps.programs.getEnrollmentStats(),
  }),
  defineTool({
    name: "list_cohort_students",
    title: "Danh sách học viên của lớp",
    description:
      "Học viên đã ghi danh vào một lớp: chỉ tên hiển thị và trạng thái enrollment (không email, " +
      "số điện thoại hay thông tin thanh toán).",
    roles: ["academic_admin", "super_admin"],
    rolesFrom: ["GET /v1/admin/programs"],
    readOnly: true,
    inputSchema: z.object({ cohortId: positiveId }).strict(),
    handler: (deps, input) => deps.programs.listCohortStudents(BigInt(input.cohortId)),
  }),
  defineTool({
    name: "my_enrollments",
    title: "Lớp của tôi",
    description:
      "Các lớp học viên đang ghi danh (mọi trạng thái, lọc được bằng `status`), kèm khoá học và " +
      "tiến độ: số bài đã học, số bài tập đã đạt.",
    roles: ["student"],
    rolesFrom: ["GET /v1/me/enrollments"],
    readOnly: true,
    inputSchema: myEnrollmentsQuerySchema,
    handler: async (deps, input, ctx) => {
      const rows = await deps.enrollment.listMyEnrollments(BigInt(ctx.actor.userId), input.status ?? null);
      return rows.map(toEnrollmentView);
    },
  }),
  defineTool({
    name: "my_schedule",
    title: "Lịch học của một lớp",
    description:
      "Mọi buổi học của một lớp mà học viên ghi danh. Buổi chưa mở chỉ hiện \"Buổi N\" và không có " +
      "link vào lớp; buổi đã mở có tên bài, link/mật khẩu phòng học. `cohortId` lấy từ `my_enrollments`.",
    roles: ["student"],
    rolesFrom: ["GET /v1/me/cohorts/:id/sessions"],
    readOnly: true,
    inputSchema: z.object({ cohortId: positiveId }).strict(),
    handler: async (deps, input, ctx) => {
      const userId = BigInt(ctx.actor.userId);
      const cohortId = BigInt(input.cohortId);
      await assertStudentInCohort(deps, userId, cohortId);
      return loadStudentSchedule(deps.cohorts, userId, cohortId);
    },
  }),
  defineTool({
    name: "my_assignments",
    title: "Bài tập của tôi",
    description:
      "Bài tập của các buổi đã mở ở lớp học viên đang học (hoặc một lớp với `cohortId`), kèm hạn " +
      "nộp, lượt đã dùng và lần nộp gần nhất. `status` lọc: open, submitted, passed, needs_revision, " +
      "overdue (chỉ bài chưa nộp lần nào mà đã qua hạn; bài đã nộp giữ trạng thái chấm dù qua hạn).",
    roles: ["student"],
    rolesFrom: ["GET /v1/me/assignments"],
    readOnly: true,
    inputSchema: z
      .object({ cohortId: positiveId.optional(), status: myAssignmentsQuerySchema.shape.status })
      .strict(),
    handler: (deps, input, ctx) =>
      deps.submissions.getMyAssignments(
        BigInt(ctx.actor.userId),
        optionalId(input.cohortId),
        input.status ?? null,
      ),
  }),
  defineTool({
    name: "my_upcoming",
    title: "Việc sắp tới",
    description:
      "Các buổi học sắp tới (đánh dấu buổi bị dời lịch bằng `is_rescheduled`) và bài tập còn phải " +
      "nộp (chưa nộp và chưa quá hạn, hoặc cần nộp lại), hạn gần nhất trước.",
    roles: ["student"],
    rolesFrom: ["GET /v1/me/cohorts/:id/sessions", "GET /v1/me/assignments"],
    readOnly: true,
    inputSchema: z
      .object({
        cohortId: positiveId.optional(),
        limit: z.number().int().positive().max(UPCOMING_MAX_LIMIT).optional(),
      })
      .strict(),
    handler: async (deps, input, ctx) => {
      const userId = BigInt(ctx.actor.userId);
      const cohortId = optionalId(input.cohortId);
      const upcoming = await deps.cohorts.getUpcomingSessionsForStudent(
        userId,
        cohortId,
        input.limit ?? UPCOMING_DEFAULT_LIMIT,
      );
      // Nội dung buổi lấy từ lịch R-03 (đã che theo release), không từ bản ghi "sắp tới": chỉ
      // mượn của nó thứ tự, phạm vi thời gian và cờ dời lịch.
      const schedules = new Map<number, Map<string, StudentSessionView>>();
      for (const cid of new Set(upcoming.map((u) => u.cohort_id))) {
        const rows = await loadStudentSchedule(deps.cohorts, userId, BigInt(cid));
        schedules.set(cid, new Map(rows.map((r) => [r.id, r])));
      }
      const sessions = upcoming.flatMap((u) => {
        const view = schedules.get(u.cohort_id)?.get(String(u.cohort_session_id));
        return view ? [{ cohort_id: String(u.cohort_id), cohort_code: u.cohort_code, is_rescheduled: u.is_rescheduled, ...view }] : [];
      });
      const due: MyAssignmentResponseDto[] = [
        ...(await deps.submissions.getMyAssignments(userId, cohortId, "open")),
        ...(await deps.submissions.getMyAssignments(userId, cohortId, "needs_revision")),
      ].sort((a, b) => (a.deadline ?? "9999").localeCompare(b.deadline ?? "9999"));
      return { sessions, assignments_due: due };
    },
  }),
  defineTool({
    name: "my_grades",
    title: "Điểm và nhận xét",
    description:
      "Các lần nộp bài của chính học viên kèm điểm, trạng thái chấm và nhận xét của người chấm. " +
      "`assignmentId` ⇒ một bài; không có ⇒ mọi bài đã nộp (lọc lớp bằng `cohortId`).",
    roles: ["student"],
    rolesFrom: ["GET /v1/me/assignments/:id/submissions"],
    readOnly: true,
    inputSchema: z
      .object({ assignmentId: positiveId.optional(), cohortId: positiveId.optional() })
      .strict(),
    handler: async (deps, input, ctx) => {
      const userId = BigInt(ctx.actor.userId);
      const cohortId = optionalId(input.cohortId);
      if (input.assignmentId !== undefined) {
        const assignmentId = BigInt(input.assignmentId);
        const submissions = await deps.submissions.getMySubmissionHistory(userId, assignmentId, cohortId);
        return [{ assignment_id: input.assignmentId, cohort_id: input.cohortId ?? null, submissions }];
      }
      const assignments = await deps.submissions.getMyAssignments(userId, cohortId, null);
      const out = [];
      for (const a of assignments) {
        if (a.latest_submission === null) continue;
        const submissions = await deps.submissions.getMySubmissionHistory(
          userId,
          BigInt(a.assignment_id),
          BigInt(a.cohort_id),
        );
        out.push({ assignment_id: String(a.assignment_id), cohort_id: String(a.cohort_id), title: a.title, submissions });
      }
      return out;
    },
  }),
  defineTool({
    name: "get_session_materials",
    title: "Tài liệu của một buổi học",
    description:
      "Chi tiết một buổi học của lớp mình: mô tả bài, link ghi hình, tài liệu (file riêng là link " +
      "tải hết hạn sau 15 phút) và bài tập. Buổi chưa mở không có nội dung. `sessionId` lấy từ `my_schedule`.",
    roles: ["student"],
    rolesFrom: ["GET /v1/me/cohort-sessions/:id"],
    readOnly: true,
    inputSchema: z.object({ sessionId: positiveId }).strict(),
    handler: (deps, input, ctx) =>
      deps.cohorts.getStudentSessionDetail(BigInt(ctx.actor.userId), BigInt(input.sessionId)),
  }),
  defineTool({
    name: "get_lesson",
    title: "Nội dung một bài học",
    description:
      "Nội dung một bài học: bài đã mở cho lớp học viên đang học, hoặc mọi bài của phiên bản giáo " +
      "trình mới hơn được cấp thêm cho lớp làm tài liệu tham khảo. Gồm mô tả, video, tài liệu " +
      "(file riêng là link tải 15 phút) và đề bài tập.",
    roles: ["student"],
    rolesFrom: ["GET /v1/me/cohort-sessions/:id"],
    readOnly: true,
    inputSchema: z.object({ lessonId: positiveId }).strict(),
    handler: (deps, input, ctx) =>
      deps.curriculum.getStudentLesson(BigInt(ctx.actor.userId), BigInt(input.lessonId)),
  }),
  defineTool({
    name: "save_assignment_draft",
    title: "Lưu nháp bài làm",
    description:
      "Ghi đè nháp bài làm của học viên cho một bài tập (chưa nộp). Bỏ trống cả `submissionText` " +
      "và `externalUrl` ⇒ xoá nháp. `attemptsSeen` = số lần nộp hiện có của bài (đếm từ " +
      "`my_grades`); lệch ⇒ lỗi DRAFT_STALE, không ghi.",
    roles: ["student"],
    rolesFrom: ["PUT /v1/me/assignments/:id/draft"],
    readOnly: false,
    inputSchema: z
      .object({
        assignmentId: positiveId,
        cohortId: positiveId.optional(),
        submissionText: draftShape.submission_text,
        externalUrl: draftShape.external_url,
        attemptsSeen: draftShape.attempts_seen,
      })
      .strict(),
    handler: (deps, input, ctx) =>
      deps.submissions.putMyAssignmentDraft(
        BigInt(ctx.actor.userId),
        BigInt(input.assignmentId),
        optionalId(input.cohortId),
        {
          submissionText:
            input.submissionText !== undefined && input.submissionText.length > 0 ? input.submissionText : null,
          externalUrl: input.externalUrl !== undefined && input.externalUrl.length > 0 ? input.externalUrl : null,
          attemptsSeen: input.attemptsSeen,
        },
      ),
  }),
  defineTool({
    name: "create_submission_upload_link",
    title: "Tạo link tải file bài nộp",
    description:
      "Tạo một link web dùng một lần, hết hạn sau 30 phút, để học viên tải file bài làm lên (PDF, " +
      "ZIP, JSON, DOCX hoặc ảnh PNG, JPG, WebP, HEIC, tối đa 25 MB). Học viên mở link trong trình duyệt, đăng nhập đúng tài " +
      "khoản này, chọn file. Sau đó dùng `my_pending_uploads` để lấy `uploadId` rồi `submit_assignment`.",
    roles: ["student"],
    rolesFrom: ["POST /v1/me/assignments/:id/upload-intents", "POST /v1/me/upload-links/upload-intents"],
    readOnly: false,
    inputSchema: z.object({ assignmentId: positiveId, cohortId: positiveId.optional() }).strict(),
    handler: (deps, input, ctx) =>
      deps.uploadLinks.createLink(BigInt(ctx.actor.userId), BigInt(input.assignmentId), optionalId(input.cohortId)),
  }),
  defineTool({
    name: "my_pending_uploads",
    title: "File đã tải lên, chưa nộp",
    description:
      "Các file học viên đã tải lên (qua link của `create_submission_upload_link`) và đã có trên " +
      "kho lưu trữ nhưng chưa gắn vào bài nộp nào. Dùng `upload_id` trong `uploadIds` của `submit_assignment`.",
    roles: ["student"],
    rolesFrom: ["POST /v1/assignments/:id/submissions"],
    readOnly: true,
    inputSchema: z.object({ assignmentId: positiveId.optional() }).strict(),
    handler: (deps, input, ctx) =>
      deps.uploadLinks.listVerifiedPendingUploads(BigInt(ctx.actor.userId), optionalId(input.assignmentId)),
  }),
  defineTool({
    name: "submit_assignment",
    title: "Nộp bài",
    description:
      "Nộp bài tập (tính một lượt nộp). BẮT BUỘC trước khi gọi: hiển thị cho học viên NGUYÊN VĂN " +
      "nội dung sẽ nộp (chữ, link, tên các file) và chỉ gọi sau khi học viên xác nhận rõ ràng là " +
      "muốn nộp đúng nội dung đó. Cần ít nhất một trong `submissionText`, `externalUrl`, `uploadIds` " +
      "(từ `my_pending_uploads`). Cùng luật như nộp trên web: số lượt tối đa, phải đang học lớp đó.",
    roles: ["student"],
    rolesFrom: ["POST /v1/assignments/:id/submissions"],
    readOnly: false,
    inputSchema: z
      .object({
        assignmentId: positiveId,
        cohortId: positiveId.optional(),
        submissionText: submitShape.submissionText,
        externalUrl: submitShape.externalUrl,
        uploadIds: submitShape.uploadIds,
      })
      .strict(),
    handler: (deps, input, ctx) => {
      const body = submitAssignmentBodySchema.safeParse({
        uploadIds: input.uploadIds,
        submissionText: input.submissionText,
        externalUrl: input.externalUrl,
      });
      if (!body.success) {
        throw new HncaException({
          code: "VALIDATION_FAILED",
          message: body.error.issues[0]?.message ?? "Invalid submission.",
        });
      }
      return deps.submissions.submitAssignment(
        BigInt(input.assignmentId),
        BigInt(ctx.actor.userId),
        {
          uploadIds: body.data.uploadIds,
          submissionText: body.data.submissionText ?? null,
          externalUrl: body.data.externalUrl ?? null,
          cohortId: optionalId(input.cohortId),
        },
        ctx.correlationId,
      );
    },
  }),
  defineTool({
    name: "library_list",
    title: "Danh sách bài trong mục Tài liệu",
    description:
      "Liệt kê bài đã đăng trong mục Tài liệu, bài ghim trước rồi mới nhất trước, 20 bài một trang. Lọc bằng `nhom` " +
      "(vd `lam-viec-voi-ai`) hoặc `tac_gia` (id người viết); trang kế tiếp dùng `cursor` lấy từ `next_cursor`. " +
      "Trang đầu kèm danh sách sách sưu tầm (`sach`). Chỉ người đã từng học (ghi danh đang học hoặc đã hoàn thành) " +
      "và staff dùng được.",
    roles: ["student", "trainer", "mentor", "academic_admin", "super_admin"],
    rolesFrom: ["GET /v1/thu-vien/bai", "GET /v1/thu-vien/sach"],
    readOnly: true,
    inputSchema: listBaiQuerySchema,
    handler: async (deps, input, ctx) => {
      const page = await deps.thuVien.listBai(ctx.actor, input);
      const sach = input.cursor === undefined ? await deps.thuVien.listSach(ctx.actor) : undefined;
      return { bai: page.items, next_cursor: page.next_cursor, ...(sach === undefined ? {} : { sach }) };
    },
  }),
  defineTool({
    name: "library_read_article",
    title: "Đọc một bài trong mục Tài liệu",
    description:
      "Đọc nguyên văn một bài đã đăng (markdown) theo `slug` lấy từ `library_list` hoặc `library_search`. " +
      "Trả tiêu đề, phụ đề, nhóm, tác giả và nội dung.",
    roles: ["student", "trainer", "mentor", "academic_admin", "super_admin"],
    rolesFrom: ["GET /v1/thu-vien/bai/:slug"],
    readOnly: true,
    inputSchema: slugParamSchema,
    handler: async (deps, input, ctx) => {
      const bai = await deps.thuVien.getBai(ctx.actor, input.slug);
      return {
        tieu_de: bai.tieu_de,
        phu_de: bai.phu_de,
        nhom: bai.nhom,
        tac_gia: bai.tac_gia,
        noi_dung_md: bai.noi_dung_md,
      };
    },
  }),
  defineTool({
    name: "library_search",
    title: "Tìm bài trong mục Tài liệu",
    description:
      "Tìm bài đã đăng có tiêu đề, phụ đề hoặc nội dung chứa cụm `q` (2 đến 100 ký tự, không phân biệt hoa thường). " +
      "Trả tối đa 10 bài, khớp tiêu đề đứng trước. Đọc nội dung bằng `library_read_article`.",
    roles: ["student", "trainer", "mentor", "academic_admin", "super_admin"],
    rolesFrom: ["GET /v1/thu-vien/tim"],
    readOnly: true,
    inputSchema: timQuerySchema,
    handler: (deps, input, ctx) => deps.thuVien.tim(ctx.actor, input.q),
  }),
  defineTool({
    name: "search_knowledge",
    title: "Tìm trong kho kiến thức",
    description:
      "Tìm trong kho kiến thức Bé Thông đang dùng: bài học, tài liệu khoá/lớp và kiến thức chung, đúng " +
      "phạm vi của người gọi. Trả các đoạn liên quan kèm nguồn (`citation`); đoạn của tài liệu kho có " +
      "`document_id` để đọc trọn bằng `read_knowledge_document`. `cohort` (mã, tên hoặc id lớp) chỉ có " +
      "nghĩa với giảng viên/quản trị: giới hạn việc tìm trong một lớp.",
    roles: ["student", "trainer", "mentor", "academic_admin", "super_admin"],
    rolesFrom: ["GET /v1/me/knowledge/search"],
    readOnly: true,
    inputSchema: z
      .object({
        query: knowledgeSearchQuerySchema.shape.q,
        cohort: knowledgeSearchQuerySchema.shape.lop,
      })
      .strict(),
    handler: (deps, input, ctx) => deps.knowledge.search(ctx.actor, { q: input.query, lop: input.cohort }),
  }),
  defineTool({
    name: "read_knowledge_document",
    title: "Đọc trọn một tài liệu trong kho",
    description:
      "Đọc nội dung một tài liệu markdown hoặc văn bản thuần trong kho kiến thức (cắt ở 200.000 ký tự, " +
      "`truncated` báo có bị cắt). Cho `documentId` (lấy từ `document_id` của `search_knowledge`) hoặc " +
      "`title`; tên khớp nhiều tài liệu ⇒ lỗi kèm danh sách để chọn lại bằng id. Tài liệu PDF chỉ tra " +
      "được bằng `search_knowledge`. Chỉ đọc được tài liệu trong phạm vi của người gọi.",
    roles: ["student", "trainer", "mentor", "academic_admin", "super_admin"],
    rolesFrom: ["GET /v1/me/knowledge/documents/:id", "GET /v1/me/knowledge/documents"],
    readOnly: true,
    inputSchema: z.object({ documentId: positiveId.optional(), title: knowledgeDocumentTitleSchema.optional() }).strict(),
    handler: (deps, input, ctx) => {
      if ((input.documentId === undefined) === (input.title === undefined)) {
        throw new HncaException({
          code: "VALIDATION_FAILED",
          message: "Cần đúng một trong `documentId` hoặc `title`.",
        });
      }
      return input.documentId !== undefined
        ? deps.knowledge.readById(ctx.actor, input.documentId)
        : deps.knowledge.readByTitle(ctx.actor, input.title!);
    },
  }),
];
