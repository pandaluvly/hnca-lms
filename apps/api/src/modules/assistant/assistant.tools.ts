import { Logger } from "@nestjs/common";
import { tool, type ToolSet } from "ai";
import {
  WEB_TOOL_DESCRIPTIONS,
  WEB_TOOL_NAMES,
  STAFF_GROUP_TOOL_DESCRIPTIONS,
  STAFF_GROUP_TOOL_NAMES,
  baiTapLopParameters,
  danhBaStaffParameters,
  hocVienLopParameters,
  lichHocLopParameters,
  timHocVienParameters,
  traCuuTaiLieuStaffParameters,
  traCuuTaiLieuParameters,
  xemBaiTapParameters,
  xemBuoiDaHocParameters,
  xemLichHocParameters,
} from "@hnca/assistant";
import type { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { CohortsService } from "../cohorts/cohorts.service";
import type { PastSessionDto } from "../cohorts/cohorts.types";
import type { ActiveEnrollmentCohortRecord } from "../enrollment/enrollment.types";
import type { EnrollmentService } from "../enrollment/enrollment.service";
import type { RagQueryService } from "../rag/rag-query.service";
import { RAG_TOP_K } from "../rag/rag.constants";
import type { SubmissionsService } from "../submissions/submissions.service";
import type { UsersService } from "../users/users.service";
import { STAFF_ROLES } from "../users/users.types";
import { describeErrorSafely } from "./assistant.logging";
import type {
  AssistantActor,
  AssistantGroupActor,
  AssistantGroupToolFactory,
  AssistantToolFactory,
  AssistantStaffGroupActor,
  AssistantStaffGroupToolFactory,
} from "./assistant.types";
import { ALL_COHORTS_SCOPE, type AssistantStaffToolsRepository, type StaffCohortMatch, type StaffCohortScope } from "./assistant-staff-tools.repository";

const logger = new Logger("AssistantTools");

const STAFF_ROLE_SET: ReadonlySet<string> = new Set(STAFF_ROLES);

/** Số buổi tối đa `xem_lich_hoc` lấy — cùng giá trị bot dùng cho `get_lich_hoc` (không có yêu
 * cầu khác trong contract mục 4 §3). */
const UPCOMING_SESSIONS_LIMIT = 10;
/** Số buổi đã học tối đa `xem_buoi_da_hoc` trả (buổi gần nhất trước). */
const PAST_SESSIONS_LIMIT = 20;
const VIETNAM_TIME_ZONE = "Asia/Ho_Chi_Minh";

export function formatVietnamTime(value: string): string {
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: VIETNAM_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hourCycle: "h23",
  }).format(new Date(value));
}

/** 3 App Service nội bộ (gọi trực tiếp, KHÔNG qua HTTP — DR §6 mục 4) + `PrismaService` (chỉ
 * dùng làm `tx` cho `EnrollmentService.listActiveEnrollmentCohorts`, cùng cách `RagQueryService
 * .queryKnowledge` tự truyền `this.prisma` làm `tx` cho một lệnh đọc độc lập không cần mở
 * transaction — xem docstring `rag-query.service.ts`). */
export interface AssistantToolsDeps {
  cohortsService: CohortsService;
  submissionsService: SubmissionsService;
  ragQueryService: RagQueryService;
  enrollmentService: EnrollmentService;
  prisma: PrismaService;
}

interface AssistantStaffGroupToolsDeps extends AssistantToolsDeps {
  staffToolsRepository: AssistantStaffToolsRepository;
}

function cohortChoice(matches: StaffCohortMatch[]) {
  return { matches: matches.map((row) => ({ id: row.id.toString(), code: row.code, title: row.title })) };
}

function parseStaffCohortId(term: string): bigint | null {
  const match = /^(?:lớp\s*|lop\s*|id\s*|#\s*)?(\d+)$/iu.exec(term.trim());
  return match ? BigInt(match[1]!) : null;
}

const PENDING_REVIEW_PAGE_SIZE = 100;

/** Hàng đợi chấm của một lớp, đúng nguồn trang "Bài cần chấm" (`GET /staff/cohorts/:id/submissions`,
 * status `submitted`): cùng điều kiện ghi danh, attempt mới nhất và giáo trình của lớp. */
async function* pendingReviewQueue(deps: Pick<AssistantToolsDeps, "submissionsService">, actorUserId: bigint, cohortId: bigint) {
  let cursor: { submittedAt: Date; id: bigint } | null = null;
  do {
    const page: Awaited<ReturnType<SubmissionsService["listStaffCohortSubmissions"]>> = await deps.submissionsService.listStaffCohortSubmissions(actorUserId, cohortId, "submitted", PENDING_REVIEW_PAGE_SIZE, cursor);
    yield* page.rows;
    cursor = page.nextCursor;
  } while (cursor !== null);
}

/** Câu trả về khi một giảng viên hỏi lớp ngoài các lớp được phân công (hoặc lớp không tồn tại). */
export const STAFF_COHORT_OUT_OF_SCOPE = "Không tìm thấy lớp này trong các lớp thầy/cô phụ trách.";

type ResolvedStaffCohort = StaffCohortMatch | { matches: ReturnType<typeof cohortChoice>["matches"] } | { error: string };

async function resolveOneStaffCohort(repository: AssistantStaffToolsRepository, term: string, scope: StaffCohortScope): Promise<ResolvedStaffCohort> {
  const cohortId = parseStaffCohortId(term);
  if (cohortId !== null) {
    const cohort = await repository.findCohortById(cohortId, scope);
    if (cohort) return cohort;
  }
  const matches = await repository.findCohortMatches(term, scope);
  if (matches.length === 0 && scope.kind === "trainer") return { error: STAFF_COHORT_OUT_OF_SCOPE };
  return matches.length === 1 ? matches[0]! : cohortChoice(matches);
}

function isUnresolved(resolved: ResolvedStaffCohort): resolved is Exclude<ResolvedStaffCohort, StaffCohortMatch> {
  return "matches" in resolved || "error" in resolved;
}

/** Câu ngắn cho model khi một tool không tra được — không bao giờ ném để lỗi nghiệp vụ/hạ tầng
 * làm vỡ câu trả lời (mục 4 §3). */
const FRIENDLY_ERRORS = {
  NOT_ENROLLED: "Không tìm thấy lớp học đang hoạt động gắn với tài khoản này.",
  LICH_HOC_INFRA: "Không lấy được lịch học lúc này, thử lại sau.",
  BAI_TAP_INFRA: "Không lấy được danh sách bài tập lúc này, thử lại sau.",
  BUOI_DA_HOC_INFRA: "Không lấy được danh sách buổi đã học lúc này, thử lại sau.",
  TAI_LIEU_INFRA: "Không tra được tài liệu lúc này, thử lại sau.",
  KHONG_CO_KHOA_ACTIVE: "Học viên hiện không có khoá học nào đang hoạt động.",
  WEB_BASE_URL_MISSING: "Trang nộp bài online chưa sẵn sàng (lỗi cấu hình hệ thống, đã báo đội vận hành).",
  SESSION_LINK_BASE_URL_MISSING: "Trang xem lại buổi học chưa sẵn sàng (lỗi cấu hình hệ thống, đã báo đội vận hành).",
} as const;

function isNotEnrolled(err: unknown): boolean {
  return err instanceof HncaException && err.code === "NOT_ENROLLED";
}

function isLockedCurriculumAccess(err: unknown): boolean {
  return err instanceof HncaException && err.code === "LOCKED_CURRICULUM_ACCESS";
}

function logInfraError(toolName: string, err: unknown): void {
  const { errorName, httpStatus } = describeErrorSafely(err);
  logger.warn(`${toolName}: lỗi hạ tầng — ${errorName ?? "unknown"} (http ${httpStatus ?? "n/a"})`);
}

/** `<HNCA_WEB_BASE_URL>/lop-cua-toi/<cohort_id>/bai-tap` — trang bài tập có thật của web
 * (`apps/web/app/(shell)/lop-cua-toi/[cohortId]/bai-tap/page.tsx`). Dựng từ `cohort_id` của CHÍNH bài
 * tập đó (không phải LLM input — Zero Authority qua tool, DR §2). `/nop-bai` không tồn tại trong
 * `apps/web/app`. */
export function buildSubmitLink(webBaseUrl: string, cohortId: number): string {
  const base = webBaseUrl.endsWith("/") ? webBaseUrl : `${webBaseUrl}/`;
  return new URL(`lop-cua-toi/${cohortId}/bai-tap`, base).toString();
}

/** `<HNCA_WEB_BASE_URL>/lop-cua-toi/<cohort_id>/buoi/<session_id>` — trang chi tiết buổi của web
 * (`apps/web/app/(shell)/lop-cua-toi/[cohortId]/buoi/[sessionId]/page.tsx`); trang tự kiểm quyền và ký URL
 * bản ghi, tool không ký gì. Cả hai id lấy từ chính dòng buổi, không từ input của model. */
export function buildSessionLink(webBaseUrl: string, cohortId: number, sessionId: number): string {
  const base = webBaseUrl.endsWith("/") ? webBaseUrl : `${webBaseUrl}/`;
  return new URL(`lop-cua-toi/${cohortId}/buoi/${sessionId}`, base).toString();
}

/** Kết quả `xem_buoi_da_hoc` dùng chung cho hai factory: chỉ dữ liệu cấp lớp, không có gì riêng của người hỏi. */
function presentPastSessions(sessions: PastSessionDto[], logName: string) {
  if (sessions.length === 0) return { timezone: VIETNAM_TIME_ZONE, sessions: [] };
  const webBaseUrl = process.env.HNCA_WEB_BASE_URL;
  if (!webBaseUrl) {
    logger.error(`${logName}: thiếu biến môi trường HNCA_WEB_BASE_URL — không dựng được link buổi học.`);
    return { error: FRIENDLY_ERRORS.SESSION_LINK_BASE_URL_MISSING };
  }
  return {
    timezone: VIETNAM_TIME_ZONE,
    sessions: sessions.map((session) => ({
      cohort_code: session.cohort_code,
      buoi_so: session.session_number,
      title: session.title,
      start_time: formatVietnamTime(session.start_time),
      ban_ghi: session.recording,
      link: buildSessionLink(webBaseUrl, session.cohort_id, session.cohort_session_id),
    })),
  };
}

/** Một đoạn trả cho model: đoạn bài học có `lesson_title`, đoạn tài liệu khoá/lớp có
 * `document_title`. */
type TaiLieuRow = {
  /** Chỉ có ở đoạn tài liệu kho (`lop_hoc.knowledge_documents`). Tool Bé Thông không trả field này
   * cho model; `me/knowledge` và tool MCP dùng nó để đọc trọn tài liệu. */
  document_id?: string;
  section_title: string;
  content_chunk: string;
  citation: string;
  lesson_title?: string;
  document_title?: string;
  cohort_code?: string;
  cohort_title?: string;
};

/** Gộp đoạn bài học và đoạn tài liệu khoá/lớp: xếp theo điểm giảm dần, cắt `RAG_TOP_K`
 * (`.ai/DC-be-thong-tai-lieu-khoa-lop.md` §3.3). Điểm không trả cho model. */
function mergeByScore(found: Array<{ score: number; row: TaiLieuRow }>): TaiLieuRow[] {
  return [...found]
    .sort((a, b) => b.score - a.score)
    .slice(0, RAG_TOP_K)
    .map(({ row }) => row);
}

/** Bỏ `document_id` trước khi đưa kết quả tìm cho model Bé Thông (hành vi Bé Thông không đổi). */
function withoutDocumentId({ document_id: _documentId, ...row }: TaiLieuRow): Omit<TaiLieuRow, "document_id"> {
  return row;
}

function cohortCodeMap(cohorts: ActiveEnrollmentCohortRecord[]): Map<bigint, string> {
  return new Map(cohorts.map((c) => [c.cohortId, c.cohortCode]));
}

export type LearnerKnowledgeSearchResult =
  | { results: TaiLieuRow[] }
  | { error: string; reason: "khong_co_khoa_active" | "ha_tang" };

/**
 * Tra tài liệu cho MỘT học viên: bài học của từng lớp đang ghi danh `active` + tài liệu khoá/lớp/kiến
 * thức chung trong phạm vi ghi danh của chính họ. Tool `tra_cuu_tai_lieu` của Bé Thông web và
 * `GET /v1/me/knowledge/search` (cùng tool MCP `search_knowledge`) cùng gọi hàm này — không có đường
 * tìm thứ hai. Đoạn tài liệu kho mang `document_id`; Bé Thông bỏ field đó trước khi trả cho model.
 */
export async function searchLearnerKnowledge(
  deps: Pick<AssistantToolsDeps, "ragQueryService" | "enrollmentService" | "prisma">,
  actorUserId: bigint,
  cauHoi: string,
  moiTaiLieuKho = false,
): Promise<LearnerKnowledgeSearchResult> {
  let cohorts: ActiveEnrollmentCohortRecord[];
  try {
    cohorts = await deps.enrollmentService.listActiveEnrollmentCohorts(deps.prisma, actorUserId);
  } catch (err) {
    logInfraError(WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, err);
    return { error: FRIENDLY_ERRORS.TAI_LIEU_INFRA, reason: "ha_tang" };
  }
  if (cohorts.length === 0 && !moiTaiLieuKho) return { error: FRIENDLY_ERRORS.KHONG_CO_KHOA_ACTIVE, reason: "khong_co_khoa_active" };

  // Q1 = A (contract §9): tra TỪNG cohort active rồi gộp — actor không truyền cohort nào,
  // nên không có đường nào để LLM tự chọn/bịa một cohort_id.
  const found: Array<{ score: number; row: TaiLieuRow }> = [];
  let succeededCohorts = 0;
  for (const cohort of cohorts) {
    try {
      const { results: rows } = await deps.ragQueryService.queryKnowledge({
        actorUserId,
        cohortId: cohort.cohortId,
        queryText: cauHoi,
      });
      succeededCohorts += 1;
      for (const row of rows) {
        found.push({
          score: row.similarity_score,
          row: {
            lesson_title: row.lesson_title,
            section_title: row.section_title,
            content_chunk: row.content_chunk,
            citation: row.citation,
            cohort_code: cohort.cohortCode,
          },
        });
      }
    } catch (err) {
      // Một cohort lỗi (NOT_ENROLLED/LOCKED_CURRICULUM_ACCESS/hạ tầng) KHÔNG được làm vỡ
      // kết quả của các cohort active KHÁC đã tra thành công — bỏ qua cohort này, ghi log
      // nếu là lỗi hạ tầng (business error không log, đúng như hai tool kia).
      if (!isNotEnrolled(err) && !isLockedCurriculumAccess(err)) {
        logInfraError(WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, err);
      }
    }
  }
  // Tài liệu kho (`.ai/DC-be-thong-tai-lieu-khoa-lop.md` H2): học viên tra trong phạm vi ghi danh
  // `active` của CHÍNH actor; nhân sự (`moiTaiLieuKho`, caller tính từ vai) tra mọi tài liệu kho
  // (`.ai/DC-be-thong-staff-tra-moi-tai-lieu.md`). Không bao giờ lấy phạm vi từ tham số của model.
  let documentsOk = true;
  try {
    const { results: rows } = moiTaiLieuKho
      ? await deps.ragQueryService.queryAllKnowledgeDocuments({ queryText: cauHoi })
      : await deps.ragQueryService.queryKnowledgeDocuments({ actorUserId, queryText: cauHoi });
    for (const { similarity_score, ...row } of rows) found.push({ score: similarity_score, row });
  } catch (err) {
    documentsOk = false;
    logInfraError(WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, err);
  }
  const results = mergeByScore(found);
  // `{ results: [] }` CHỈ khi MỌI nguồn tra THÀNH CÔNG mà không ra đoạn nào (Qdrant 0
  // điểm, DR §6.1) — đây là tín hiệu "chắc chắn không có", prompt §4 dặn model nói thẳng
  // "chưa có trong tài liệu" khi thấy mảng rỗng. Nếu CÓ nguồn lỗi mà kết quả rỗng, đó
  // KHÔNG phải "chắc chắn không có" — tài liệu có thể nằm đúng ở nguồn vừa lỗi, nên phải
  // báo `{error}` thay vì để model nói sai "chưa có trong tài liệu của lớp" (contract §3).
  // Có kết quả thật (dù chỉ từ một nguồn) vẫn trả về — không giấu nội dung tìm được chỉ
  // vì một nguồn khác lỗi.
  if (results.length === 0 && (succeededCohorts < cohorts.length || !documentsOk)) {
    return { error: FRIENDLY_ERRORS.TAI_LIEU_INFRA, reason: "ha_tang" };
  }
  return { results };
}

/**
 * Dựng bộ 4 tool CHỈ ĐỌC cho MỘT actor cụ thể — gọi lại mỗi request
 * (`AssistantService.sendMessage` → `ASSISTANT_TOOL_FACTORY`), KHÔNG BAO GIỜ dựng một lần rồi
 * dùng chung cho nhiều actor (mục 4 §2: "Zero Authority qua tool" — actor đóng gói trong closure
 * này là nguồn DUY NHẤT xác định "học viên này", không tool nào nhận tham số id).
 *
 * Chỉ đọc — canh bằng `tests/invariants/assistant-tools-read-only.test.mjs` (mục 4 §5): mọi lời
 * gọi service trong file này chỉ được là `getUpcomingSessionsForStudent`/`getPastSessionsForStudent`/
 * `getOpenAssignments`/`queryKnowledge`/`listActiveEnrollmentCohorts`, không có write nào.
 */
export function createAssistantToolFactory(
  deps: AssistantToolsDeps & { usersService: Pick<UsersService, "getRolesByUserId"> },
): AssistantToolFactory {
  return (actor: AssistantActor): ToolSet => ({
    [WEB_TOOL_NAMES.XEM_LICH_HOC]: tool({
      description: WEB_TOOL_DESCRIPTIONS[WEB_TOOL_NAMES.XEM_LICH_HOC],
      inputSchema: xemLichHocParameters,
      execute: async () => {
        try {
          const sessions = await deps.cohortsService.getUpcomingSessionsForStudent(
            actor.userId,
            null,
            UPCOMING_SESSIONS_LIMIT,
          );
          return {
            timezone: VIETNAM_TIME_ZONE,
            sessions: sessions.map(({ cohort_session_id: _id, cohort_id: _cohortId, start_time, end_time, ...rest }) => ({
              ...rest,
              start_time: formatVietnamTime(start_time),
              end_time: formatVietnamTime(end_time),
            })),
          };
        } catch (err) {
          if (isNotEnrolled(err)) return { error: FRIENDLY_ERRORS.NOT_ENROLLED };
          logInfraError(WEB_TOOL_NAMES.XEM_LICH_HOC, err);
          return { error: FRIENDLY_ERRORS.LICH_HOC_INFRA };
        }
      },
    }),

    [WEB_TOOL_NAMES.XEM_BAI_TAP]: tool({
      description: WEB_TOOL_DESCRIPTIONS[WEB_TOOL_NAMES.XEM_BAI_TAP],
      inputSchema: xemBaiTapParameters,
      execute: async () => {
        try {
          const assignments = await deps.submissionsService.getOpenAssignments(actor.userId, null);
          if (assignments.length === 0) return { timezone: VIETNAM_TIME_ZONE, assignments: [] };

          const webBaseUrl = process.env.HNCA_WEB_BASE_URL;
          if (!webBaseUrl) {
            logger.error(
              `${WEB_TOOL_NAMES.XEM_BAI_TAP}: thiếu biến môi trường HNCA_WEB_BASE_URL — không dựng được link nộp bài.`,
            );
            return { error: FRIENDLY_ERRORS.WEB_BASE_URL_MISSING };
          }

          const cohorts = await deps.enrollmentService.listActiveEnrollmentCohorts(deps.prisma, actor.userId);
          const codeByCohortId = cohortCodeMap(cohorts);

          return {
            timezone: VIETNAM_TIME_ZONE,
            assignments: assignments.map((a) => {
              const cohortCode = codeByCohortId.get(BigInt(a.cohort_id));
              return {
                ...(cohortCode !== undefined ? { cohort_code: cohortCode } : {}),
                title: a.title,
                deadline: a.deadline === null ? null : formatVietnamTime(a.deadline),
                is_overdue: a.is_overdue,
                status: a.status,
                current_attempts: a.current_attempts,
                max_attempts: a.max_attempts,
                link: buildSubmitLink(webBaseUrl, a.cohort_id),
              };
            }),
          };
        } catch (err) {
          if (isNotEnrolled(err)) return { error: FRIENDLY_ERRORS.NOT_ENROLLED };
          logInfraError(WEB_TOOL_NAMES.XEM_BAI_TAP, err);
          return { error: FRIENDLY_ERRORS.BAI_TAP_INFRA };
        }
      },
    }),

    [WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU]: tool({
      description: WEB_TOOL_DESCRIPTIONS[WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU],
      inputSchema: traCuuTaiLieuParameters,
      execute: async ({ cau_hoi }) => {
        let roles: string[] | null;
        try {
          roles = await deps.usersService.getRolesByUserId(actor.userId);
        } catch (err) {
          logInfraError(WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, err);
          return { error: FRIENDLY_ERRORS.TAI_LIEU_INFRA };
        }
        const laNhanSu = (roles ?? []).some((role) => STAFF_ROLE_SET.has(role));
        const found = await searchLearnerKnowledge(deps, actor.userId, cau_hoi, laNhanSu);
        return "results" in found ? { results: found.results.map(withoutDocumentId) } : { error: found.error };
      },
    }),
    [WEB_TOOL_NAMES.XEM_BUOI_DA_HOC]: tool({
      description: WEB_TOOL_DESCRIPTIONS[WEB_TOOL_NAMES.XEM_BUOI_DA_HOC],
      inputSchema: xemBuoiDaHocParameters,
      execute: async () => {
        try {
          const sessions = await deps.cohortsService.getPastSessionsForStudent(actor.userId, PAST_SESSIONS_LIMIT);
          return presentPastSessions(sessions, WEB_TOOL_NAMES.XEM_BUOI_DA_HOC);
        } catch (err) {
          if (isNotEnrolled(err)) return { error: FRIENDLY_ERRORS.NOT_ENROLLED };
          logInfraError(WEB_TOOL_NAMES.XEM_BUOI_DA_HOC, err);
          return { error: FRIENDLY_ERRORS.BUOI_DA_HOC_INFRA };
        }
      },
    }),
  });
}

/** Group-only tools.  Keep this factory separate from the actor-private factory above: its
 * closure has a cohort id but no user id, and each return object is explicitly public-to-group. */
export function createZaloGroupToolFactory(deps: AssistantToolsDeps): AssistantGroupToolFactory {
  const getUpcomingSessionsForCohort = deps.cohortsService.getUpcomingSessionsForCohort.bind(deps.cohortsService);
  const getPastSessionsForCohort = deps.cohortsService.getPastSessionsForCohort.bind(deps.cohortsService);
  const listOpenAssignmentsForCohort = deps.submissionsService.listOpenAssignmentsForCohort.bind(deps.submissionsService);
  const queryCohortKnowledge = deps.ragQueryService.queryCohortKnowledge.bind(deps.ragQueryService);
  const queryCohortKnowledgeDocuments = deps.ragQueryService.queryCohortKnowledgeDocuments.bind(deps.ragQueryService);
  return (actor: AssistantGroupActor): ToolSet => ({
    [WEB_TOOL_NAMES.XEM_LICH_HOC]: tool({
      description: WEB_TOOL_DESCRIPTIONS[WEB_TOOL_NAMES.XEM_LICH_HOC],
      inputSchema: xemLichHocParameters,
      execute: async () => {
        try {
          const sessions = await getUpcomingSessionsForCohort(
            actor.cohortId,
            UPCOMING_SESSIONS_LIMIT,
          );
          return {
            timezone: VIETNAM_TIME_ZONE,
            sessions: sessions.map(({ start_time, end_time, cohort_session_id: _sessionId, cohort_id: _cohortId, meeting_url: _meetingUrl, ...rest }) => ({
              ...rest,
              start_time: formatVietnamTime(start_time),
              end_time: formatVietnamTime(end_time),
            })),
          };
        } catch (err) {
          logInfraError(WEB_TOOL_NAMES.XEM_LICH_HOC, err);
          return { error: FRIENDLY_ERRORS.LICH_HOC_INFRA };
        }
      },
    }),
    [WEB_TOOL_NAMES.XEM_BAI_TAP]: tool({
      description: WEB_TOOL_DESCRIPTIONS[WEB_TOOL_NAMES.XEM_BAI_TAP],
      inputSchema: xemBaiTapParameters,
      execute: async () => {
        try {
          const assignments = await listOpenAssignmentsForCohort(actor.cohortId);
          return {
            timezone: VIETNAM_TIME_ZONE,
            assignments: assignments.map((assignment) => ({
              title: assignment.title,
              deadline: assignment.deadline === null ? null : formatVietnamTime(assignment.deadline),
            })),
          };
        } catch (err) {
          logInfraError(WEB_TOOL_NAMES.XEM_BAI_TAP, err);
          return { error: FRIENDLY_ERRORS.BAI_TAP_INFRA };
        }
      },
    }),
    [WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU]: tool({
      description: WEB_TOOL_DESCRIPTIONS[WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU],
      inputSchema: traCuuTaiLieuParameters,
      execute: async ({ cau_hoi }) => {
        const found: Array<{ score: number; row: TaiLieuRow }> = [];
        let failed = false;
        try {
          const { results } = await queryCohortKnowledge({ cohortId: actor.cohortId, queryText: cau_hoi });
          for (const { lesson_title, section_title, content_chunk, citation, similarity_score } of results) {
            found.push({ score: similarity_score, row: { lesson_title, section_title, content_chunk, citation } });
          }
        } catch (err) {
          // Bài học chưa mở (LOCKED) không phải lỗi: tài liệu khoá/lớp vẫn tra được.
          if (!isLockedCurriculumAccess(err)) {
            failed = true;
            logInfraError(WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, err);
          }
        }
        try {
          const { results } = await queryCohortKnowledgeDocuments({ cohortId: actor.cohortId, queryText: cau_hoi });
          for (const { similarity_score, document_id: _documentId, ...row } of results) found.push({ score: similarity_score, row });
        } catch (err) {
          failed = true;
          logInfraError(WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, err);
        }
        const results = mergeByScore(found);
        if (results.length === 0 && failed) return { error: FRIENDLY_ERRORS.TAI_LIEU_INFRA };
        return { results };
      },
    }),
    [WEB_TOOL_NAMES.XEM_BUOI_DA_HOC]: tool({
      description: WEB_TOOL_DESCRIPTIONS[WEB_TOOL_NAMES.XEM_BUOI_DA_HOC],
      inputSchema: xemBuoiDaHocParameters,
      execute: async () => {
        try {
          return presentPastSessions(await getPastSessionsForCohort(actor.cohortId, PAST_SESSIONS_LIMIT), WEB_TOOL_NAMES.XEM_BUOI_DA_HOC);
        } catch (err) {
          logInfraError(WEB_TOOL_NAMES.XEM_BUOI_DA_HOC, err);
          return { error: FRIENDLY_ERRORS.BUOI_DA_HOC_INFRA };
        }
      },
    }),
  });
}

/** Staff tools, read-only. Zalo internal group and private Zalo staff chats see every cohort
 * (the channel selection in AssistantService is their authorization boundary). The web staff
 * workspace passes a server-computed `scope`: every cohort and student lookup is filtered
 * in SQL to that scope, student contacts included. */
export function createZaloStaffGroupToolFactory(deps: AssistantStaffGroupToolsDeps): AssistantStaffGroupToolFactory {
  const staff = deps.staffToolsRepository;
  return (actor: AssistantStaffGroupActor): ToolSet => {
    const webStaff = "webStaffUserId" in actor;
    const scope = webStaff ? actor.scope : ALL_COHORTS_SCOPE;
    const actorUserId = webStaff ? actor.webStaffUserId : "userId" in actor ? actor.userId : 0n;
    return {
    [STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP]: tool({
      description: STAFF_GROUP_TOOL_DESCRIPTIONS[STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP],
      inputSchema: xemLichHocParameters,
      execute: async () => ({ cohorts: (await staff.listCohorts(scope)).map((row) => ({ ...row, id: row.id.toString(), enrolled_count: Number(row.enrolled_count) })) }),
    }),
    [STAFF_GROUP_TOOL_NAMES.LICH_HOC_LOP]: tool({
      description: STAFF_GROUP_TOOL_DESCRIPTIONS[STAFF_GROUP_TOOL_NAMES.LICH_HOC_LOP],
      inputSchema: lichHocLopParameters,
      execute: async ({ lop }) => {
        const resolved = await resolveOneStaffCohort(staff, lop, scope);
        if (isUnresolved(resolved)) return resolved;
        const now = new Date();
        const sessions = await staff.listSessions(resolved.id, now);
        const formatSession = (session: { title: string; start_time: Date; end_time: Date; status: string }) => ({
          title: session.title,
          starts_at: formatVietnamTime(session.start_time.toISOString()),
          ends_at: formatVietnamTime(session.end_time.toISOString()),
          status: session.status,
        });
        return {
          cohort: { id: resolved.id.toString(), code: resolved.code, title: resolved.title },
          bay_gio: formatVietnamTime(now.toISOString()),
          sap_toi: sessions.sap_toi.map(formatSession),
          da_hoc_gan_day: sessions.da_hoc_gan_day.map(formatSession),
        };
      },
    }),
    [STAFF_GROUP_TOOL_NAMES.BAI_TAP_LOP]: tool({
      description: STAFF_GROUP_TOOL_DESCRIPTIONS[STAFF_GROUP_TOOL_NAMES.BAI_TAP_LOP],
      inputSchema: baiTapLopParameters,
      execute: async ({ lop }) => {
        const resolved = await resolveOneStaffCohort(staff, lop, scope);
        if (isUnresolved(resolved)) return resolved;
        return { cohort: { id: resolved.id.toString(), code: resolved.code, title: resolved.title }, assignments: (await staff.listAssignments(resolved.id)).map((row) => ({ ...row, deadline: row.deadline?.toISOString() ?? null, submitted_count: Number(row.submitted_count), missing_count: Number(row.missing_count) })) };
      },
    }),
    [STAFF_GROUP_TOOL_NAMES.HOC_VIEN_LOP]: tool({
      description: STAFF_GROUP_TOOL_DESCRIPTIONS[STAFF_GROUP_TOOL_NAMES.HOC_VIEN_LOP],
      inputSchema: hocVienLopParameters,
      execute: async ({ lop }) => {
        const resolved = await resolveOneStaffCohort(staff, lop, scope);
        if (isUnresolved(resolved)) return resolved;
        return { cohort: { id: resolved.id.toString(), code: resolved.code, title: resolved.title }, students: (await staff.listStudents(resolved.id)).map((row) => ({ ...row, lessons_completed: Number(row.lessons_completed), lessons_total: Number(row.lessons_total) })) };
      },
    }),
    [STAFF_GROUP_TOOL_NAMES.TIM_HOC_VIEN]: tool({
      description: STAFF_GROUP_TOOL_DESCRIPTIONS[STAFF_GROUP_TOOL_NAMES.TIM_HOC_VIEN],
      inputSchema: timHocVienParameters,
      execute: async ({ tu_khoa }) => ({ students: await staff.findStudents(tu_khoa, scope) }),
    }),
    [STAFF_GROUP_TOOL_NAMES.BAI_CHO_CHAM]: tool({
      description: STAFF_GROUP_TOOL_DESCRIPTIONS[STAFF_GROUP_TOOL_NAMES.BAI_CHO_CHAM],
      inputSchema: xemLichHocParameters,
      execute: async () => {
        const groups = new Map<string, { cohort: { id: string; code: string; title: string }; assignment_title: string; pending_count: number; oldest: Date }>();
        for (const cohort of await staff.listCohorts(scope)) {
          for await (const row of pendingReviewQueue(deps, actorUserId, cohort.id)) {
            const key = `${cohort.id}:${row.assignment.id}`;
            const submittedAt = new Date(row.submitted_at);
            const group = groups.get(key);
            if (group) {
              group.pending_count += 1;
              if (submittedAt < group.oldest) group.oldest = submittedAt;
            } else {
              groups.set(key, { cohort: { id: cohort.id.toString(), code: cohort.code, title: cohort.title }, assignment_title: row.assignment.title, pending_count: 1, oldest: submittedAt });
            }
          }
        }
        const rows = [...groups.values()].sort((a, b) => a.oldest.getTime() - b.oldest.getTime());
        return {
          tong_bai_cho_cham: rows.reduce((total, row) => total + row.pending_count, 0),
          trang_cham: "/giang-vien/bai-can-cham",
          bai_cho_cham: rows.map((row) => ({
            cohort: row.cohort,
            assignment_title: row.assignment_title,
            pending_count: row.pending_count,
            oldest_submitted_at: formatVietnamTime(row.oldest.toISOString()),
          })),
        };
      },
    }),
    [STAFF_GROUP_TOOL_NAMES.TRA_CUU_TAI_LIEU]: tool({
      description: STAFF_GROUP_TOOL_DESCRIPTIONS[STAFF_GROUP_TOOL_NAMES.TRA_CUU_TAI_LIEU],
      inputSchema: traCuuTaiLieuStaffParameters,
      execute: async ({ cau_hoi, lop }) => {
        const found = await searchStaffKnowledge(deps, scope, cau_hoi, lop);
        return "results" in found ? { results: found.results.map(withoutDocumentId) } : found;
      },
    }),
    // Danh bạ đội ngũ có ở cả nhóm Zalo nội bộ lẫn workspace giảng viên trên web; chỉ trả tên, vai trò, lớp phụ trách.
    [STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF]: tool({
      description: STAFF_GROUP_TOOL_DESCRIPTIONS[STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF],
      inputSchema: danhBaStaffParameters,
      execute: async ({ tu_khoa }) => ({
        staff: (await staff.findStaffDirectory(tu_khoa ?? null)).map(({ ho_ten, vai_tro, lop_phu_trach }) => ({
          ho_ten,
          vai_tro,
          lop_phu_trach: lop_phu_trach.map(({ code, title, vai_tro_lop }) => ({ code, title, vai_tro_lop })),
        })),
      }),
    }),
  };
  };
}

export type StaffKnowledgeSearchResult =
  | { results: TaiLieuRow[] }
  | { matches: ReturnType<typeof cohortChoice>["matches"] }
  | { error: string };

/**
 * Tra tài liệu cho nhân sự. Bài học theo lớp trong `scope` (server tính, không nhận từ model). Có `lop`
 * ⇒ bài học + tài liệu kho của đúng lớp đó (mơ hồ hay ngoài phạm vi ⇒ trả `{ matches }`/`{ error }` để
 * người hỏi chọn lại). Không có `lop` ⇒ bài học của mọi lớp trong phạm vi + MỌI tài liệu kho tra một lần
 * (`.ai/DC-be-thong-staff-tra-moi-tai-lieu.md`). Tool staff của Bé Thông và `GET /v1/me/knowledge/search`
 * cùng gọi hàm này. Đoạn tài liệu kho mang `document_id`.
 */
export async function searchStaffKnowledge(
  deps: Pick<AssistantStaffGroupToolsDeps, "ragQueryService" | "staffToolsRepository">,
  scope: StaffCohortScope,
  cauHoi: string,
  lop: string | undefined,
): Promise<StaffKnowledgeSearchResult> {
  const staff = deps.staffToolsRepository;
  const queryCohortKnowledge = deps.ragQueryService.queryCohortKnowledge.bind(deps.ragQueryService);
  const queryCohortKnowledgeDocuments = deps.ragQueryService.queryCohortKnowledgeDocuments.bind(deps.ragQueryService);
  const resolved = lop ? await resolveOneStaffCohort(staff, lop, scope) : null;
  if (resolved && isUnresolved(resolved)) return resolved;
  const cohorts = resolved ? [resolved] : await staff.listCohorts(scope);
  const results = [] as TaiLieuRow[];
  if (!resolved) {
    const documents = await deps.ragQueryService.queryAllKnowledgeDocuments({ queryText: cauHoi });
    results.push(...documents.results.map(({ similarity_score: _score, ...row }) => row));
  }
  for (const cohort of cohorts) {
    const found: Array<{ score: number; row: TaiLieuRow }> = [];
    try {
      const lessons = await queryCohortKnowledge({ cohortId: cohort.id, queryText: cauHoi });
      for (const { similarity_score, lesson_id: _lessonId, ...row } of lessons.results) {
        found.push({ score: similarity_score, row: { ...row, cohort_code: cohort.code, cohort_title: cohort.title } });
      }
    } catch (err) {
      // Lớp chưa mở buổi nào: chỉ bỏ phần bài học của lớp đó, tài liệu kho và các lớp khác vẫn tra.
      if (!isLockedCurriculumAccess(err)) throw err;
    }
    if (resolved) {
      const documents = await queryCohortKnowledgeDocuments({ cohortId: cohort.id, queryText: cauHoi });
      for (const { similarity_score, ...row } of documents.results) {
        found.push({ score: similarity_score, row: { ...row, cohort_code: cohort.code, cohort_title: cohort.title } });
      }
    }
    results.push(...mergeByScore(found));
  }
  return { results };
}
