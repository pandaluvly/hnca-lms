/**
 * `@hnca/assistant` publish qua `dist/` ESM thuần — ts-jest của `apps/api` không transpile được
 * (cùng lý do đã ghi ở `assistant.service.spec.ts`). `apps/api/package.json` `jest.moduleNameMapper`
 * trỏ specifier này THẲNG sang TS source thật (`packages/assistant/src/index.ts`, không qua
 * `dist/`) cho MỌI test — file này KHÔNG cần `jest.mock` gì cả, `WEB_TOOL_NAMES`/schema tham số
 * dưới đây là NGUYÊN VĂN schema `createAssistantToolFactory` (file dưới test) đang dùng để
 * validate tham số LLM, không phải một bản chép tay có thể lệch `.strict()`/field.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { Logger } from "@nestjs/common";
import type { ToolSet } from "ai";
import { STAFF_GROUP_TOOL_NAMES, WEB_TOOL_NAMES } from "@hnca/assistant";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { CohortsService } from "../cohorts/cohorts.service";
import type { SubmissionsService } from "../submissions/submissions.service";
import type { RagQueryService } from "../rag/rag-query.service";
import type { EnrollmentService } from "../enrollment/enrollment.service";
import type { PrismaService } from "../../common/database/prisma.service";
import type { UsersService } from "../users/users.service";
import { createAssistantToolFactory, createZaloGroupToolFactory, createZaloStaffGroupToolFactory, searchStaffKnowledge, type AssistantToolsDeps } from "./assistant.tools";
import { ALL_COHORTS_SCOPE } from "./assistant-staff-tools.repository";

/** Gọi thẳng `execute` của một tool trong `ToolSet` — bỏ qua tham số `options` thứ hai (dùng cho
 * abort signal/message id của SDK thật, không cần cho test logic thuần) mà không phải khai lại
 * kiểu `Tool<any,any>` đầy đủ ở từng chỗ gọi. */
function execTool(tools: ToolSet, name: string, args: unknown): Promise<unknown> {
  const t = tools[name] as unknown as { execute: (args: unknown, options: unknown) => Promise<unknown> };
  return t.execute(args, {});
}

/**
 * Unit test — mọi service phụ thuộc là FAKE (`jest.fn`), canh đúng LOGIC của 4 tool (Zero
 * Authority qua closure, ánh xạ lỗi nghiệp vụ/hạ tầng → `{error}`, fan-out RAG theo cohort active
 * — Q1 = A). Canh bằng DB thật + `AssistantModule` DI thật nằm ở
 * `assistant-tools.integration.spec.ts` (acceptance row 1/2).
 */
type LearnerToolDeps = AssistantToolsDeps & { usersService: Pick<UsersService, "getRolesByUserId"> };

function makeDeps<T extends object>(overrides: T = {} as T): LearnerToolDeps & T {
  return {
    usersService: { getRolesByUserId: jest.fn().mockResolvedValue(["student"]) },
    cohortsService: { getUpcomingSessionsForStudent: jest.fn() } as unknown as CohortsService,
    submissionsService: { getOpenAssignments: jest.fn() } as unknown as SubmissionsService,
    ragQueryService: {
      queryKnowledge: jest.fn(),
      queryKnowledgeDocuments: jest.fn().mockResolvedValue({ results: [] }),
    } as unknown as RagQueryService,
    enrollmentService: { listActiveEnrollmentCohorts: jest.fn() } as unknown as EnrollmentService,
    prisma: {} as unknown as PrismaService,
    ...overrides,
  } as LearnerToolDeps & T;
}

describe("createAssistantToolFactory — Zero Authority (mục 4 §2/§3)", () => {
  /** Tập key CHÍNH XÁC cho phép ở tham số mỗi tool — dùng `@hnca/assistant` được mock TRẢ VỀ
   * schema thật (`mockRealWebTools`, không chép tay), nên đây thực sự canh schema `assistant.tools
   * .ts` NGUYÊN VĂN đang dùng, không phải một bản sao đứng riêng. So bằng TẬP KEY CHÍNH XÁC
   * (không phải `arrayContaining`) — `arrayContaining(["user_id", ...])` chỉ đỏ khi CẢ 4 key cấm
   * cùng có mặt, một schema chỉ thêm ĐÚNG MỘT key lạ (vd `user_id`) vẫn lọt qua phép so đó. */
  const EXACT_ALLOWED_KEYS: Record<string, string[]> = {
    [WEB_TOOL_NAMES.XEM_LICH_HOC]: [],
    [WEB_TOOL_NAMES.XEM_BAI_TAP]: [],
    [WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU]: ["cau_hoi"],
    [WEB_TOOL_NAMES.XEM_BUOI_DA_HOC]: [],
  };

  it("mỗi tool có ĐÚNG VÀ CHỈ tập tham số của contract §3 — không tool nào có id người dùng/cohort", () => {
    const deps = makeDeps();
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    expect(Object.keys(tools).sort()).toEqual(
      [WEB_TOOL_NAMES.XEM_LICH_HOC, WEB_TOOL_NAMES.XEM_BAI_TAP, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, WEB_TOOL_NAMES.XEM_BUOI_DA_HOC].sort(),
    );
    // Mutation cần chặn (contract §6.7): gỡ closure actor, lấy userId/cohort từ tham số LLM —
    // MỌI key lạ (kể cả optional) đổi tập key này, nên phép so tập-key-CHÍNH-XÁC đỏ ngay, không
    // chỉ đỏ khi ai đó vô tình thêm đủ cả 4 tên nghi vấn cùng lúc.
    for (const [toolName, allowedKeys] of Object.entries(EXACT_ALLOWED_KEYS)) {
      const paramShape = (tools[toolName] as { inputSchema: { shape?: Record<string, unknown> } }).inputSchema.shape;
      expect(Object.keys(paramShape ?? {}).sort()).toEqual([...allowedKeys].sort());
    }
  });

  it("xem_lich_hoc: gọi cohortsService với ĐÚNG actor.userId của closure, không phải một actor khác", async () => {
    const getUpcomingSessionsForStudent = jest.fn().mockResolvedValue([]);
    const deps = makeDeps({
      cohortsService: { getUpcomingSessionsForStudent } as unknown as CohortsService,
    });
    const actorA = { userId: 111n };
    const tools = createAssistantToolFactory(deps)(actorA);

    await execTool(tools, WEB_TOOL_NAMES.XEM_LICH_HOC, {});

    expect(getUpcomingSessionsForStudent).toHaveBeenCalledWith(111n, null, 10);
  });
});

describe("createZaloGroupToolFactory — cohort-only public data", () => {
  it("never calls private readers and its assignment result cannot contain attempt/status fields", async () => {
    const getUpcomingSessionsForCohort = jest.fn().mockResolvedValue([]);
    const listOpenAssignmentsForCohort = jest.fn().mockResolvedValue([
      { title: "BTVN chung", deadline: "2026-10-01T10:00:00.000Z" },
    ]);
    const queryCohortKnowledge = jest.fn().mockResolvedValue({ results: [] });
    const deps = makeDeps({
      cohortsService: { getUpcomingSessionsForCohort, getPastSessionsForCohort: jest.fn(), getUpcomingSessionsForStudent: jest.fn() } as unknown as CohortsService,
      submissionsService: { listOpenAssignmentsForCohort, getOpenAssignments: jest.fn() } as unknown as SubmissionsService,
      ragQueryService: {
        queryCohortKnowledge,
        queryCohortKnowledgeDocuments: jest.fn().mockResolvedValue({ results: [] }),
        queryKnowledge: jest.fn(),
      } as unknown as RagQueryService,
    });
    const tools = createZaloGroupToolFactory(deps)({ cohortId: 77n });

    await execTool(tools, WEB_TOOL_NAMES.XEM_LICH_HOC, {});
    const assignments = await execTool(tools, WEB_TOOL_NAMES.XEM_BAI_TAP, {});
    await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "hỏi" });

    expect(getUpcomingSessionsForCohort).toHaveBeenCalledWith(77n, 10);
    expect(listOpenAssignmentsForCohort).toHaveBeenCalledWith(77n);
    expect(queryCohortKnowledge).toHaveBeenCalledWith({ cohortId: 77n, queryText: "hỏi" });
    expect(assignments).toEqual({
      timezone: "Asia/Ho_Chi_Minh",
      assignments: [{ title: "BTVN chung", deadline: "17:00 01/10/2026" }],
    });
    expect(JSON.stringify(assignments)).not.toMatch(/status|attempt|link/i);
  });
});

describe("createZaloStaffGroupToolFactory — only internal staff data", () => {
  it("exposes exactly the seven internal read tools and returns contact fields only from its staff repository", async () => {
    const staffToolsRepository = {
      listCohorts: jest.fn().mockResolvedValue([]),
      findCohortMatches: jest.fn().mockResolvedValue([]),
      listSessions: jest.fn(), listAssignments: jest.fn(), listStudents: jest.fn(),
      findStudents: jest.fn().mockResolvedValue([{ ho_ten: "Lan", sdt: "0900000000", email: "lan@example.test", cohort_code: "K1", cohort_title: "Lớp 1" }]),
    };
    const tools = createZaloStaffGroupToolFactory(makeDeps({ staffToolsRepository: staffToolsRepository as never, ragQueryService: { queryCohortKnowledge: jest.fn(), queryCohortKnowledgeDocuments: jest.fn() } as never }))({ zaloChatId: "staff-chat" });

    expect(Object.keys(tools).sort()).toEqual(Object.values(STAFF_GROUP_TOOL_NAMES).sort());
    const result = await execTool(tools, STAFF_GROUP_TOOL_NAMES.TIM_HOC_VIEN, { tu_khoa: "Lan" });

    expect(result).toEqual({ students: [expect.objectContaining({ sdt: "0900000000", email: "lan@example.test" })] });
    expect(JSON.stringify(result)).not.toMatch(/token|password|submission|file/i);
  });

  it("danh_ba_staff passes the keyword through and returns only name, roles and assigned classes", async () => {
    const findStaffDirectory = jest.fn().mockResolvedValue([
      { ho_ten: "Lực", vai_tro: ["trainer"], sdt: "0900000000", email: "luc@example.test", lop_phu_trach: [{ code: "K1", title: "Lớp 1", vai_tro_lop: "lead_trainer", cohort_id: 9n }] },
    ]);
    const tools = createZaloStaffGroupToolFactory(makeDeps({ staffToolsRepository: { findStaffDirectory } as never, ragQueryService: { queryCohortKnowledge: jest.fn(), queryCohortKnowledgeDocuments: jest.fn() } as never }))({ zaloChatId: "staff-chat" });

    const byName = await execTool(tools, STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF, { tu_khoa: "Lực" });
    await execTool(tools, STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF, {});

    expect(findStaffDirectory.mock.calls).toEqual([["Lực"], [null]]);
    expect(byName).toEqual({ staff: [{ ho_ten: "Lực", vai_tro: ["trainer"], lop_phu_trach: [{ code: "K1", title: "Lớp 1", vai_tro_lop: "lead_trainer" }] }] });
  });
});

describe("danh_ba_staff is never in a learner, guest or class-group toolset", () => {
  it("createAssistantToolFactory (học viên/khách, web và Zalo riêng) and createZaloGroupToolFactory do not register it", () => {
    const learner = createAssistantToolFactory(makeDeps())({ userId: 1n });
    const classGroup = createZaloGroupToolFactory(makeDeps({
      cohortsService: { getUpcomingSessionsForCohort: jest.fn(), getPastSessionsForCohort: jest.fn() } as unknown as CohortsService,
      submissionsService: { listOpenAssignmentsForCohort: jest.fn() } as unknown as SubmissionsService,
      ragQueryService: { queryCohortKnowledge: jest.fn(), queryCohortKnowledgeDocuments: jest.fn() } as unknown as RagQueryService,
    }))({ cohortId: 1n });

    expect(Object.keys(learner)).not.toContain(STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF);
    expect(Object.keys(classGroup)).not.toContain(STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF);
    expect(Object.keys(learner).sort()).toEqual(Object.values(WEB_TOOL_NAMES).sort());
    expect(Object.keys(classGroup).sort()).toEqual(Object.values(WEB_TOOL_NAMES).sort());
  });
});

describe("createAssistantToolFactory — giờ Việt Nam cho tool web", () => {
  it("xem_lich_hoc: 13:00Z là 20:00 giờ Việt Nam và trả timezone cho model", async () => {
    const getUpcomingSessionsForStudent = jest.fn().mockResolvedValue([
      {
        cohort_session_id: 1,
        cohort_id: 10,
        cohort_code: "K10",
        session_number: 1,
        title: "Buổi tối",
        start_time: "2026-09-22T13:00:00.000Z",
        end_time: "2026-09-22T15:00:00.000Z",
        is_rescheduled: false,
      },
    ]);
    const deps = makeDeps({
      cohortsService: { getUpcomingSessionsForStudent } as unknown as CohortsService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = await execTool(tools, WEB_TOOL_NAMES.XEM_LICH_HOC, {});

    expect(result).toEqual({
      timezone: "Asia/Ho_Chi_Minh",
      sessions: [
        {
          cohort_code: "K10",
          session_number: 1,
          title: "Buổi tối",
          start_time: "20:00 22/09/2026",
          end_time: "22:00 22/09/2026",
          is_rescheduled: false,
        },
      ],
    });
  });

  it("xem_lich_hoc: 17:30Z sang 00:30 của ngày Việt Nam kế tiếp", async () => {
    const getUpcomingSessionsForStudent = jest.fn().mockResolvedValue([
      {
        cohort_session_id: 2,
        cohort_id: 10,
        cohort_code: "K10",
        session_number: 2,
        title: "Qua nửa đêm",
        start_time: "2026-09-22T17:30:00.000Z",
        end_time: "2026-09-22T19:30:00.000Z",
        is_rescheduled: false,
      },
    ]);
    const deps = makeDeps({
      cohortsService: { getUpcomingSessionsForStudent } as unknown as CohortsService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = (await execTool(tools, WEB_TOOL_NAMES.XEM_LICH_HOC, {})) as {
      sessions: Array<{ start_time: string; end_time: string }>;
    };

    expect(result.sessions[0]).toMatchObject({
      start_time: "00:30 23/09/2026",
      end_time: "02:30 23/09/2026",
    });
  });
});

describe("createAssistantToolFactory — lỗi nghiệp vụ/hạ tầng không làm vỡ câu trả lời (contract §3, acceptance row 3)", () => {
  it("xem_lich_hoc: NOT_ENROLLED ⇒ {error}, KHÔNG ném", async () => {
    const getUpcomingSessionsForStudent = jest
      .fn()
      .mockRejectedValue(new HncaException({ code: "NOT_ENROLLED", message: "no enrollment" }));
    const deps = makeDeps({
      cohortsService: { getUpcomingSessionsForStudent } as unknown as CohortsService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = await execTool(tools, WEB_TOOL_NAMES.XEM_LICH_HOC, {});

    expect(result).toEqual({ error: expect.any(String) });
  });

  it("xem_lich_hoc: lỗi hạ tầng (DB) ⇒ {error} + log tên lỗi AN TOÀN, KHÔNG log message", async () => {
    class FakeDbError extends Error {
      constructor() {
        super("MẬT KHẨU-KHÔNG-ĐƯỢC-LỌT-VÀO-LOG");
        this.name = "PrismaClientKnownRequestError";
      }
    }
    const getUpcomingSessionsForStudent = jest.fn().mockRejectedValue(new FakeDbError());
    const deps = makeDeps({
      cohortsService: { getUpcomingSessionsForStudent } as unknown as CohortsService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    const result = await execTool(tools, WEB_TOOL_NAMES.XEM_LICH_HOC, {});

    expect(result).toEqual({ error: expect.any(String) });
    const logged = warnSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("PrismaClientKnownRequestError");
    expect(logged).not.toContain("MẬT KHẨU-KHÔNG-ĐƯỢC-LỌT-VÀO-LOG");
    warnSpy.mockRestore();
  });

  /**
   * `queryKnowledge` ném NOT_ENROLLED cho MỘT cohort rồi ném lỗi hạ tầng cho cohort CÒN LẠI —
   * nghĩa là KHÔNG cohort nào tra thành công. Contract §3/§6 row 3: model phải nhận `{error}`,
   * không phải `{results: []}` — mảng rỗng chỉ hợp lệ khi MỌI cohort tra THÀNH CÔNG mà không ra
   * gì (row 5), không phải khi không cohort nào tra được.
   */
  it("tra_cuu_tai_lieu: MỌI cohort đều lỗi (NOT_ENROLLED + hạ tầng) ⇒ {error}, KHÔNG phải {results: []}", async () => {
    const queryKnowledge = jest
      .fn()
      .mockRejectedValueOnce(new HncaException({ code: "NOT_ENROLLED", message: "x" }))
      .mockRejectedValueOnce(new Error("infra boom"));
    const listActiveEnrollmentCohorts = jest.fn().mockResolvedValue([
      { cohortId: 1n, cohortCode: "K1" },
      { cohortId: 2n, cohortCode: "K2" },
    ]);
    const deps = makeDeps({
      ragQueryService: {
        queryKnowledge,
        queryKnowledgeDocuments: jest.fn().mockResolvedValue({ results: [] }),
      } as unknown as RagQueryService,
      enrollmentService: { listActiveEnrollmentCohorts } as unknown as EnrollmentService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "câu hỏi hợp lệ" });

    expect(result).toEqual({ error: expect.any(String) });
    expect(queryKnowledge).toHaveBeenCalledTimes(2);
  });

  it("tra_cuu_tai_lieu: MỌI cohort đều lỗi hạ tầng (không phải nghiệp vụ) ⇒ {error} + log AN TOÀN", async () => {
    class FakeQdrantError extends Error {
      constructor() {
        super("MẬT KHẨU-KHÔNG-ĐƯỢC-LỌT-VÀO-LOG");
        this.name = "QdrantClientError";
      }
    }
    const queryKnowledge = jest.fn().mockRejectedValue(new FakeQdrantError());
    const listActiveEnrollmentCohorts = jest.fn().mockResolvedValue([{ cohortId: 1n, cohortCode: "K1" }]);
    const deps = makeDeps({
      ragQueryService: {
        queryKnowledge,
        queryKnowledgeDocuments: jest.fn().mockResolvedValue({ results: [] }),
      } as unknown as RagQueryService,
      enrollmentService: { listActiveEnrollmentCohorts } as unknown as EnrollmentService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    const result = await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "câu hỏi hợp lệ" });

    expect(result).toEqual({ error: expect.any(String) });
    const logged = warnSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("QdrantClientError");
    expect(logged).not.toContain("MẬT KHẨU-KHÔNG-ĐƯỢC-LỌT-VÀO-LOG");
    warnSpy.mockRestore();
  });

  /**
   * Cohort đầu tra THÀNH CÔNG nhưng không ra đoạn nào, cohort sau lỗi hạ tầng — đây KHÔNG phải
   * "mọi cohort thành công mà rỗng" (row 5), nên KHÔNG được trả `{results: []}` (tài liệu có thể
   * nằm đúng ở cohort vừa lỗi) — phải là `{error}`.
   */
  it("tra_cuu_tai_lieu: 1 cohort thành công NHƯNG rỗng + 1 cohort lỗi hạ tầng ⇒ {error} (không phải mảng rỗng)", async () => {
    const queryKnowledge = jest
      .fn()
      .mockResolvedValueOnce({ results: [] })
      .mockRejectedValueOnce(new Error("infra boom"));
    const listActiveEnrollmentCohorts = jest.fn().mockResolvedValue([
      { cohortId: 1n, cohortCode: "K1" },
      { cohortId: 2n, cohortCode: "K2" },
    ]);
    const deps = makeDeps({
      ragQueryService: {
        queryKnowledge,
        queryKnowledgeDocuments: jest.fn().mockResolvedValue({ results: [] }),
      } as unknown as RagQueryService,
      enrollmentService: { listActiveEnrollmentCohorts } as unknown as EnrollmentService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "câu hỏi hợp lệ" });

    expect(result).toEqual({ error: expect.any(String) });
  });

  /**
   * Cohort đầu tra THÀNH CÔNG và có nội dung, cohort sau lỗi — có nội dung thật thì PHẢI trả về,
   * không được giấu sau `{error}` chỉ vì một cohort khác lỗi.
   */
  it("tra_cuu_tai_lieu: 1 cohort có kết quả THẬT + 1 cohort lỗi ⇒ vẫn trả {results} của cohort thành công, không phải {error}", async () => {
    const queryKnowledge = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            lesson_id: 1,
            lesson_title: "Bài 1",
            section_title: "Phần 1",
            content_chunk: "nội dung thật",
            citation: "Buổi 1",
            similarity_score: 0.9,
          },
        ],
      })
      .mockRejectedValueOnce(new Error("infra boom"));
    const listActiveEnrollmentCohorts = jest.fn().mockResolvedValue([
      { cohortId: 1n, cohortCode: "K1" },
      { cohortId: 2n, cohortCode: "K2" },
    ]);
    const deps = makeDeps({
      ragQueryService: {
        queryKnowledge,
        queryKnowledgeDocuments: jest.fn().mockResolvedValue({ results: [] }),
      } as unknown as RagQueryService,
      enrollmentService: { listActiveEnrollmentCohorts } as unknown as EnrollmentService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = (await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "câu hỏi hợp lệ" })) as {
      results: Array<{ cohort_code: string }>;
    };

    expect(result).not.toHaveProperty("error");
    expect(result.results).toHaveLength(1);
    expect(result.results[0]?.cohort_code).toBe("K1");
  });
});

describe("createAssistantToolFactory — tra_cuu_tai_lieu fan-out theo TỪNG cohort active (Q1 = A, acceptance row 4)", () => {
  it("actor có 2 cohort active ⇒ queryKnowledge được gọi cho CẢ HAI cohort, kết quả gộp + gắn ĐÚNG cohort_code", async () => {
    const listActiveEnrollmentCohorts = jest.fn().mockResolvedValue([
      { cohortId: 10n, cohortCode: "K10" },
      { cohortId: 20n, cohortCode: "K20" },
    ]);
    const queryKnowledge = jest.fn().mockImplementation(async ({ cohortId }: { cohortId: bigint }) => ({
      results: [
        {
          lesson_id: 1,
          lesson_title: `bài của ${cohortId}`,
          section_title: "phần 1",
          content_chunk: "nội dung",
          citation: "Buổi 1",
          similarity_score: 0.9,
        },
      ],
    }));
    const deps = makeDeps({
      enrollmentService: { listActiveEnrollmentCohorts } as unknown as EnrollmentService,
      ragQueryService: {
        queryKnowledge,
        queryKnowledgeDocuments: jest.fn().mockResolvedValue({ results: [] }),
      } as unknown as RagQueryService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = (await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "câu hỏi hợp lệ" })) as { results: Array<{ cohort_code: string }> };

    // Mutation cần chặn: "chỉ tra cohort đầu tiên" — phải gọi ĐÚNG 2 lần, một cho mỗi cohort.
    expect(queryKnowledge).toHaveBeenCalledTimes(2);
    expect(queryKnowledge).toHaveBeenCalledWith({ actorUserId: 1n, cohortId: 10n, queryText: "câu hỏi hợp lệ" });
    expect(queryKnowledge).toHaveBeenCalledWith({ actorUserId: 1n, cohortId: 20n, queryText: "câu hỏi hợp lệ" });

    // Mutation cần chặn: "kết quả thiếu cohort_code".
    expect(result.results).toHaveLength(2);
    expect(result.results.map((r) => r.cohort_code).sort()).toEqual(["K10", "K20"]);
    // similarity_score/lesson_id KHÔNG được lộ ra model (contract §3: "bỏ similarity_score, id nội bộ").
    for (const row of result.results) {
      expect(row).not.toHaveProperty("similarity_score");
      expect(row).not.toHaveProperty("lesson_id");
    }
  });

  it("actor 0 cohort active ⇒ {error}, KHÔNG gọi queryKnowledge lần nào", async () => {
    const listActiveEnrollmentCohorts = jest.fn().mockResolvedValue([]);
    const queryKnowledge = jest.fn();
    const deps = makeDeps({
      enrollmentService: { listActiveEnrollmentCohorts } as unknown as EnrollmentService,
      ragQueryService: {
        queryKnowledge,
        queryKnowledgeDocuments: jest.fn().mockResolvedValue({ results: [] }),
      } as unknown as RagQueryService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "câu hỏi hợp lệ" });

    expect(result).toEqual({ error: expect.any(String) });
    expect(queryKnowledge).not.toHaveBeenCalled();
  });
});

describe("createAssistantToolFactory — tra_cuu_tai_lieu: nhân sự tra mọi tài liệu kho (.ai/DC-be-thong-staff-tra-moi-tai-lieu.md)", () => {
  const docRow = {
    document_id: "164",
    document_title: "AI tạo sinh là gì",
    section_title: "Năm từ cần biết",
    content_chunk: "AI tạo sinh là loại AI tạo ra nội dung mới",
    citation: "AI tạo sinh là gì (kiến thức chung)",
    similarity_score: 0.8,
  };

  function depsFor(roles: string[] | null, activeCohorts: Array<{ cohortId: bigint; cohortCode: string }>) {
    const queryKnowledge = jest.fn().mockResolvedValue({ results: [] });
    const queryKnowledgeDocuments = jest.fn().mockResolvedValue({ results: [] });
    const queryAllKnowledgeDocuments = jest.fn().mockResolvedValue({ results: [docRow] });
    const getRolesByUserId = jest.fn().mockResolvedValue(roles);
    const deps = makeDeps({
      usersService: { getRolesByUserId },
      enrollmentService: { listActiveEnrollmentCohorts: jest.fn().mockResolvedValue(activeCohorts) } as unknown as EnrollmentService,
      ragQueryService: { queryKnowledge, queryKnowledgeDocuments, queryAllKnowledgeDocuments } as unknown as RagQueryService,
    });
    return { deps, queryKnowledge, queryKnowledgeDocuments, queryAllKnowledgeDocuments, getRolesByUserId };
  }

  it.each([["super_admin"], ["academic_admin"], ["trainer"], ["mentor"], ["finance_admin"]])(
    "vai %s không có lớp active ⇒ tra mọi tài liệu kho, không báo không có khoá",
    async (role) => {
      const { deps, queryKnowledge, queryKnowledgeDocuments, queryAllKnowledgeDocuments, getRolesByUserId } = depsFor([role, "student"], []);
      const tools = createAssistantToolFactory(deps)({ userId: 7n });

      const result = await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "AI tạo sinh là gì" });

      expect(getRolesByUserId).toHaveBeenCalledWith(7n);
      expect(queryAllKnowledgeDocuments).toHaveBeenCalledWith({ queryText: "AI tạo sinh là gì" });
      expect(queryKnowledgeDocuments).not.toHaveBeenCalled();
      expect(queryKnowledge).not.toHaveBeenCalled();
      const { document_id: _id, similarity_score: _score, ...expected } = docRow;
      expect(result).toEqual({ results: [expected] });
    },
  );

  it("nhân sự có lớp active ⇒ vẫn tra bài học của lớp đó, tài liệu kho lấy từ mọi phạm vi", async () => {
    const { deps, queryKnowledge, queryKnowledgeDocuments, queryAllKnowledgeDocuments } = depsFor(["trainer", "student"], [{ cohortId: 3n, cohortCode: "K3" }]);
    const tools = createAssistantToolFactory(deps)({ userId: 7n });

    await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "AI tạo sinh là gì" });

    expect(queryKnowledge).toHaveBeenCalledWith({ actorUserId: 7n, cohortId: 3n, queryText: "AI tạo sinh là gì" });
    expect(queryAllKnowledgeDocuments).toHaveBeenCalledTimes(1);
    expect(queryKnowledgeDocuments).not.toHaveBeenCalled();
  });

  it("chỉ là học viên, không có lớp active ⇒ vẫn báo không có khoá, không tra tài liệu kho nào", async () => {
    const { deps, queryKnowledgeDocuments, queryAllKnowledgeDocuments } = depsFor(["student"], []);
    const tools = createAssistantToolFactory(deps)({ userId: 7n });

    const result = await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "AI tạo sinh là gì" });

    expect(result).toEqual({ error: "Học viên hiện không có khoá học nào đang hoạt động." });
    expect(queryAllKnowledgeDocuments).not.toHaveBeenCalled();
    expect(queryKnowledgeDocuments).not.toHaveBeenCalled();
  });

  it("chỉ là học viên, có lớp active ⇒ tài liệu kho theo phạm vi ghi danh, không tra mọi phạm vi", async () => {
    const { deps, queryKnowledgeDocuments, queryAllKnowledgeDocuments } = depsFor(["student"], [{ cohortId: 3n, cohortCode: "K3" }]);
    const tools = createAssistantToolFactory(deps)({ userId: 7n });

    await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "AI tạo sinh là gì" });

    expect(queryKnowledgeDocuments).toHaveBeenCalledWith({ actorUserId: 7n, queryText: "AI tạo sinh là gì" });
    expect(queryAllKnowledgeDocuments).not.toHaveBeenCalled();
  });

  it("người dùng không tồn tại (vai null) ⇒ xử như học viên không có lớp", async () => {
    const { deps, queryAllKnowledgeDocuments } = depsFor(null, []);
    const tools = createAssistantToolFactory(deps)({ userId: 7n });

    const result = await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "AI tạo sinh là gì" });

    expect(result).toEqual({ error: "Học viên hiện không có khoá học nào đang hoạt động." });
    expect(queryAllKnowledgeDocuments).not.toHaveBeenCalled();
  });

  it("đọc vai lỗi ⇒ {error} hạ tầng, không tra gì và không báo sai là không có khoá", async () => {
    const { deps, queryKnowledgeDocuments, queryAllKnowledgeDocuments, getRolesByUserId } = depsFor(["trainer"], []);
    getRolesByUserId.mockRejectedValue(new Error("db down"));
    const tools = createAssistantToolFactory(deps)({ userId: 7n });
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    const result = await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "AI tạo sinh là gì" });

    expect(result).toEqual({ error: expect.any(String) });
    expect(result).not.toEqual({ error: "Học viên hiện không có khoá học nào đang hoạt động." });
    expect(queryAllKnowledgeDocuments).not.toHaveBeenCalled();
    expect(queryKnowledgeDocuments).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("nhân sự: tra tài liệu kho lỗi và không có lớp ⇒ {error} hạ tầng, không phải {results: []}", async () => {
    const { deps, queryAllKnowledgeDocuments } = depsFor(["super_admin"], []);
    queryAllKnowledgeDocuments.mockRejectedValue(new Error("qdrant down"));
    const tools = createAssistantToolFactory(deps)({ userId: 7n });
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    const result = await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "AI tạo sinh là gì" });

    expect(result).toEqual({ error: expect.any(String) });
    warnSpy.mockRestore();
  });
});

describe("createAssistantToolFactory — Qdrant rỗng (acceptance row 5, DR §6.1)", () => {
  it("adapter trả [] cho mọi cohort ⇒ model nhận { results: [] }, KHÔNG bọc thành {error}", async () => {
    const listActiveEnrollmentCohorts = jest.fn().mockResolvedValue([{ cohortId: 1n, cohortCode: "K1" }]);
    const queryKnowledge = jest.fn().mockResolvedValue({ results: [] });
    const deps = makeDeps({
      enrollmentService: { listActiveEnrollmentCohorts } as unknown as EnrollmentService,
      ragQueryService: {
        queryKnowledge,
        queryKnowledgeDocuments: jest.fn().mockResolvedValue({ results: [] }),
      } as unknown as RagQueryService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "câu hỏi hợp lệ" });

    expect(result).toEqual({ results: [] });
  });
});

describe("createAssistantToolFactory — xem_bai_tap", () => {
  const ORIGINAL_WEB_BASE_URL = process.env.HNCA_WEB_BASE_URL;
  afterEach(() => {
    if (ORIGINAL_WEB_BASE_URL === undefined) delete process.env.HNCA_WEB_BASE_URL;
    else process.env.HNCA_WEB_BASE_URL = ORIGINAL_WEB_BASE_URL;
  });

  it("0 bài mở ⇒ { assignments: [] }, không đụng HNCA_WEB_BASE_URL", async () => {
    delete process.env.HNCA_WEB_BASE_URL;
    const getOpenAssignments = jest.fn().mockResolvedValue([]);
    const deps = makeDeps({ submissionsService: { getOpenAssignments } as unknown as SubmissionsService });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = await execTool(tools, WEB_TOOL_NAMES.XEM_BAI_TAP, {});

    expect(result).toEqual({ timezone: "Asia/Ho_Chi_Minh", assignments: [] });
  });

  it("NOT_ENROLLED ⇒ {error}, KHÔNG ném", async () => {
    const getOpenAssignments = jest
      .fn()
      .mockRejectedValue(new HncaException({ code: "NOT_ENROLLED", message: "no enrollment" }));
    const deps = makeDeps({ submissionsService: { getOpenAssignments } as unknown as SubmissionsService });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = await execTool(tools, WEB_TOOL_NAMES.XEM_BAI_TAP, {});

    expect(result).toEqual({ error: expect.any(String) });
  });

  it("lỗi hạ tầng (DB) ⇒ {error} + log tên lỗi AN TOÀN, KHÔNG log message", async () => {
    class FakeDbError extends Error {
      constructor() {
        super("MẬT KHẨU-KHÔNG-ĐƯỢC-LỌT-VÀO-LOG");
        this.name = "PrismaClientKnownRequestError";
      }
    }
    const getOpenAssignments = jest.fn().mockRejectedValue(new FakeDbError());
    const deps = makeDeps({ submissionsService: { getOpenAssignments } as unknown as SubmissionsService });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    const result = await execTool(tools, WEB_TOOL_NAMES.XEM_BAI_TAP, {});

    expect(result).toEqual({ error: expect.any(String) });
    const logged = warnSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("PrismaClientKnownRequestError");
    expect(logged).not.toContain("MẬT KHẨU-KHÔNG-ĐƯỢC-LỌT-VÀO-LOG");
    warnSpy.mockRestore();
  });

  it("có bài mở nhưng thiếu HNCA_WEB_BASE_URL ⇒ {error} thay vì link hỏng", async () => {
    delete process.env.HNCA_WEB_BASE_URL;
    const getOpenAssignments = jest.fn().mockResolvedValue([
      {
        assignment_id: 1,
        cohort_id: 10,
        title: "Bài 1",
        deadline: null,
        is_overdue: false,
        max_attempts: 3,
        current_attempts: 0,
        status: "open",
      },
    ]);
    const deps = makeDeps({ submissionsService: { getOpenAssignments } as unknown as SubmissionsService });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = await execTool(tools, WEB_TOOL_NAMES.XEM_BAI_TAP, {});

    expect(result).toEqual({ error: expect.any(String) });
  });

  it("có bài mở + HNCA_WEB_BASE_URL hợp lệ (không trailing slash) ⇒ link dựng từ cohort_id của bài tập, gắn cohort_code khi khớp", async () => {
    process.env.HNCA_WEB_BASE_URL = "https://web.test.local";
    const getOpenAssignments = jest.fn().mockResolvedValue([
      {
        assignment_id: 7,
        cohort_id: 10,
        title: "Bài 1",
        deadline: "2026-10-01T00:00:00.000Z",
        is_overdue: false,
        max_attempts: 3,
        current_attempts: 1,
        status: "open",
      },
    ]);
    const listActiveEnrollmentCohorts = jest.fn().mockResolvedValue([{ cohortId: 10n, cohortCode: "K10" }]);
    const deps = makeDeps({
      submissionsService: { getOpenAssignments } as unknown as SubmissionsService,
      enrollmentService: { listActiveEnrollmentCohorts } as unknown as EnrollmentService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = (await execTool(tools, WEB_TOOL_NAMES.XEM_BAI_TAP, {})) as { assignments: Array<Record<string, unknown>> };

    expect(result.assignments).toHaveLength(1);
    const [entry] = result.assignments;
    expect(entry?.cohort_code).toBe("K10");
    expect(entry?.link).toBe("https://web.test.local/lop-cua-toi/10/bai-tap");
    expect(entry).not.toHaveProperty("assignment_id");
  });

  it("deadline được đổi sang giờ Việt Nam, null vẫn là null, và trả timezone cho model", async () => {
    process.env.HNCA_WEB_BASE_URL = "https://web.test.local";
    const getOpenAssignments = jest.fn().mockResolvedValue([
      {
        assignment_id: 7,
        cohort_id: 10,
        title: "Có hạn",
        deadline: "2026-09-22T13:00:00.000Z",
        is_overdue: false,
        max_attempts: 3,
        current_attempts: 1,
        status: "open",
      },
      {
        assignment_id: 8,
        cohort_id: 10,
        title: "Không hạn",
        deadline: null,
        is_overdue: false,
        max_attempts: 3,
        current_attempts: 0,
        status: "open",
      },
    ]);
    const listActiveEnrollmentCohorts = jest.fn().mockResolvedValue([{ cohortId: 10n, cohortCode: "K10" }]);
    const deps = makeDeps({
      submissionsService: { getOpenAssignments } as unknown as SubmissionsService,
      enrollmentService: { listActiveEnrollmentCohorts } as unknown as EnrollmentService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = (await execTool(tools, WEB_TOOL_NAMES.XEM_BAI_TAP, {})) as {
      timezone: string;
      assignments: Array<{ deadline: string | null }>;
    };

    expect(result.timezone).toBe("Asia/Ho_Chi_Minh");
    expect(result.assignments.map((assignment) => assignment.deadline)).toEqual(["20:00 22/09/2026", null]);
  });

  it("HNCA_WEB_BASE_URL có trailing slash ⇒ link giống hệt bản không trailing slash (base có subpath)", async () => {
    const getOpenAssignments = jest.fn().mockResolvedValue([
      {
        assignment_id: 7,
        cohort_id: 10,
        title: "Bài 1",
        deadline: "2026-10-01T00:00:00.000Z",
        is_overdue: false,
        max_attempts: 3,
        current_attempts: 1,
        status: "open",
      },
    ]);
    const listActiveEnrollmentCohorts = jest.fn().mockResolvedValue([{ cohortId: 10n, cohortCode: "K10" }]);
    const deps = makeDeps({
      submissionsService: { getOpenAssignments } as unknown as SubmissionsService,
      enrollmentService: { listActiveEnrollmentCohorts } as unknown as EnrollmentService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    process.env.HNCA_WEB_BASE_URL = "https://web.test.local/app";
    const withoutSlash = (await execTool(tools, WEB_TOOL_NAMES.XEM_BAI_TAP, {})) as {
      assignments: Array<Record<string, unknown>>;
    };

    process.env.HNCA_WEB_BASE_URL = "https://web.test.local/app/";
    const withSlash = (await execTool(tools, WEB_TOOL_NAMES.XEM_BAI_TAP, {})) as {
      assignments: Array<Record<string, unknown>>;
    };

    expect(withoutSlash.assignments[0]?.link).toBe("https://web.test.local/app/lop-cua-toi/10/bai-tap");
    expect(withSlash.assignments[0]?.link).toBe("https://web.test.local/app/lop-cua-toi/10/bai-tap");
  });

  it("[discriminating] link KHÔNG được dùng path /nop-bai hay query assignment_id — route đó không tồn tại trong apps/web/app", async () => {
    process.env.HNCA_WEB_BASE_URL = "https://web.test.local";
    const getOpenAssignments = jest.fn().mockResolvedValue([
      {
        assignment_id: 7,
        cohort_id: 10,
        title: "Bài 1",
        deadline: "2026-10-01T00:00:00.000Z",
        is_overdue: false,
        max_attempts: 3,
        current_attempts: 1,
        status: "open",
      },
    ]);
    const listActiveEnrollmentCohorts = jest.fn().mockResolvedValue([{ cohortId: 10n, cohortCode: "K10" }]);
    const deps = makeDeps({
      submissionsService: { getOpenAssignments } as unknown as SubmissionsService,
      enrollmentService: { listActiveEnrollmentCohorts } as unknown as EnrollmentService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    const result = (await execTool(tools, WEB_TOOL_NAMES.XEM_BAI_TAP, {})) as { assignments: Array<Record<string, unknown>> };
    const link = String(result.assignments[0]?.link);

    expect(link).not.toContain("nop-bai");
    expect(link).not.toContain("assignment_id=");
    expect(link).toBe("https://web.test.local/lop-cua-toi/10/bai-tap");
  });

  it("path segment /lop-cua-toi/<cohortId>/bai-tap khớp route thật trên web — đổi tên route web sẽ làm test này đỏ", () => {
    const webRoutePath = path.join(
      __dirname,
      "..",
      "..",
      "..",
      "..",
      "web",
      "app",
      "(shell)",
      "lop-cua-toi",
      "[cohortId]",
      "bai-tap",
      "page.tsx",
    );

    expect(fs.existsSync(webRoutePath)).toBe(true);
  });
});

describe("tra_cuu_tai_lieu — gộp tài liệu khoá/lớp (.ai/DC-be-thong-tai-lieu-khoa-lop.md §3.3)", () => {
  function lessonRow(title: string, score: number) {
    return { lesson_id: 1, lesson_title: title, section_title: "phần", content_chunk: title, citation: `[${title}]`, similarity_score: score };
  }
  function docRow(title: string, score: number) {
    return { document_id: "55", document_title: title, section_title: "Trang 1", content_chunk: title, citation: `${title} (tài liệu khoá) — tr. 1`, similarity_score: score };
  }

  it("học viên: tài liệu khoá/lớp tra theo actor của closure, gộp với bài học theo điểm, cắt top 5, không lộ điểm", async () => {
    const listActiveEnrollmentCohorts = jest.fn().mockResolvedValue([{ cohortId: 10n, cohortCode: "K10" }]);
    const queryKnowledge = jest.fn().mockResolvedValue({
      results: [lessonRow("bài 1", 0.5), lessonRow("bài 2", 0.45), lessonRow("bài 3", 0.4), lessonRow("bài 4", 0.35)],
    });
    const queryKnowledgeDocuments = jest.fn().mockResolvedValue({
      results: [docRow("sổ tay", 0.9), docRow("thuật ngữ", 0.42), docRow("FAQ", 0.34)],
    });
    const deps = makeDeps({
      enrollmentService: { listActiveEnrollmentCohorts } as unknown as EnrollmentService,
      ragQueryService: { queryKnowledge, queryKnowledgeDocuments } as unknown as RagQueryService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 42n });

    const result = (await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "sổ tay" })) as {
      results: Array<Record<string, unknown>>;
    };

    expect(queryKnowledgeDocuments).toHaveBeenCalledWith({ actorUserId: 42n, queryText: "sổ tay" });
    expect(result.results.map((r) => r.content_chunk)).toEqual(["sổ tay", "bài 1", "bài 2", "thuật ngữ", "bài 3"]);
    expect(result.results[0]).toEqual({
      document_title: "sổ tay",
      section_title: "Trang 1",
      content_chunk: "sổ tay",
      citation: "sổ tay (tài liệu khoá) — tr. 1",
    });
    for (const row of result.results) expect(row).not.toHaveProperty("similarity_score");
  });

  it("học viên: tài liệu khoá/lớp lỗi hạ tầng và bài học rỗng ⇒ {error}, không nói 'chưa có'", async () => {
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const deps = makeDeps({
      enrollmentService: {
        listActiveEnrollmentCohorts: jest.fn().mockResolvedValue([{ cohortId: 10n, cohortCode: "K10" }]),
      } as unknown as EnrollmentService,
      ragQueryService: {
        queryKnowledge: jest.fn().mockResolvedValue({ results: [] }),
        queryKnowledgeDocuments: jest.fn().mockRejectedValue(new Error("qdrant down")),
      } as unknown as RagQueryService,
    });
    const tools = createAssistantToolFactory(deps)({ userId: 1n });

    expect(await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "sổ tay" })).toEqual({ error: expect.any(String) });
  });

  it("nhóm lớp: bài học chưa mở (LOCKED) vẫn trả tài liệu khoá/lớp của đúng lớp nhóm", async () => {
    const queryCohortKnowledgeDocuments = jest.fn().mockResolvedValue({ results: [docRow("sổ tay", 0.8)] });
    const deps = makeDeps({
      cohortsService: { getUpcomingSessionsForCohort: jest.fn(), getPastSessionsForCohort: jest.fn() } as unknown as CohortsService,
      submissionsService: { listOpenAssignmentsForCohort: jest.fn() } as unknown as SubmissionsService,
      ragQueryService: {
        queryCohortKnowledge: jest.fn().mockRejectedValue(
          new HncaException({ code: "LOCKED_CURRICULUM_ACCESS", message: "locked" }),
        ),
        queryCohortKnowledgeDocuments,
      } as unknown as RagQueryService,
    });
    const tools = createZaloGroupToolFactory(deps)({ cohortId: 77n });

    const result = await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "sổ tay" });

    expect(queryCohortKnowledgeDocuments).toHaveBeenCalledWith({ cohortId: 77n, queryText: "sổ tay" });
    expect(result).toEqual({
      results: [{ document_title: "sổ tay", section_title: "Trang 1", content_chunk: "sổ tay", citation: "sổ tay (tài liệu khoá) — tr. 1" }],
    });
  });

  it("nhóm lớp: hàng tài liệu có document_id vào tool thì ra khỏi tool KHÔNG còn document_id (Bé Thông không đổi hành vi)", async () => {
    const deps = makeDeps({
      cohortsService: { getUpcomingSessionsForCohort: jest.fn(), getPastSessionsForCohort: jest.fn() } as unknown as CohortsService,
      submissionsService: { listOpenAssignmentsForCohort: jest.fn() } as unknown as SubmissionsService,
      ragQueryService: {
        queryCohortKnowledge: jest.fn().mockResolvedValue({ results: [lessonRow("bài 1", 0.5)] }),
        queryCohortKnowledgeDocuments: jest.fn().mockResolvedValue({ results: [docRow("sổ tay", 0.9)] }),
      } as unknown as RagQueryService,
    });
    const tools = createZaloGroupToolFactory(deps)({ cohortId: 77n });

    const result = (await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "sổ tay" })) as {
      results: Array<Record<string, unknown>>;
    };

    expect(result.results).toHaveLength(2);
    for (const row of result.results) expect(row).not.toHaveProperty("document_id");
    expect(JSON.stringify(result)).not.toContain("document_id");
  });
});

describe("searchStaffKnowledge — lớp chưa mở bài không làm hỏng lượt tìm (DR D3a)", () => {
  const cohorts = [
    { id: 1n, code: "K01", title: "Lớp 1" },
    { id: 2n, code: "K02", title: "Lớp 2" },
  ];
  const lesson = (title: string) => ({
    lesson_id: 1,
    lesson_title: title,
    section_title: "phần",
    content_chunk: title,
    citation: `[${title}]`,
    similarity_score: 0.8,
  });
  const doc = (title: string) => ({
    document_id: "55",
    document_title: title,
    section_title: "Trang 1",
    content_chunk: title,
    citation: `${title} (tài liệu lớp K01) — tr. 1`,
    similarity_score: 0.7,
  });
  const locked = () => new HncaException({ code: "LOCKED_CURRICULUM_ACCESS", message: "locked" });

  function deps(queryCohortKnowledge: jest.Mock) {
    const queryCohortKnowledgeDocuments = jest.fn(async ({ cohortId }: { cohortId: bigint }) => ({
      results: [doc(cohortId === 1n ? "tài liệu lớp khoá" : "tài liệu lớp mở")],
    }));
    const queryAllKnowledgeDocuments = jest.fn().mockResolvedValue({ results: [doc("tài liệu kho")] });
    const findCohortById = jest.fn(async (id: bigint) => cohorts.find((c) => c.id === id) ?? null);
    return {
      queryCohortKnowledgeDocuments,
      queryAllKnowledgeDocuments,
      deps: {
        ragQueryService: { queryCohortKnowledge, queryCohortKnowledgeDocuments, queryAllKnowledgeDocuments } as unknown as RagQueryService,
        staffToolsRepository: { listCohorts: jest.fn().mockResolvedValue(cohorts), findCohortById } as never,
      },
    };
  }

  it("một lớp ném LOCKED_CURRICULUM_ACCESS ⇒ vẫn có bài học lớp kia; tài liệu kho tra MỘT lần cho mọi phạm vi", async () => {
    const queryCohortKnowledge = jest.fn(async ({ cohortId }: { cohortId: bigint }) => {
      if (cohortId === 1n) throw locked();
      return { results: [lesson("bài lớp mở")] };
    });
    const { deps: d, queryCohortKnowledgeDocuments, queryAllKnowledgeDocuments } = deps(queryCohortKnowledge);

    const out = await searchStaffKnowledge(d, ALL_COHORTS_SCOPE, "G0", undefined);

    expect(queryAllKnowledgeDocuments).toHaveBeenCalledTimes(1);
    expect(queryAllKnowledgeDocuments).toHaveBeenCalledWith({ queryText: "G0" });
    expect(queryCohortKnowledgeDocuments).not.toHaveBeenCalled();
    if (!("results" in out)) throw new Error("expected results");
    expect(out.results.map((r) => r.content_chunk).sort()).toEqual(["bài lớp mở", "tài liệu kho"]);
  });

  it("phạm vi giảng viên không có lớp nào ⇒ vẫn tra mọi tài liệu kho", async () => {
    const { deps: d, queryAllKnowledgeDocuments } = deps(jest.fn());
    (d.staffToolsRepository as unknown as { listCohorts: jest.Mock }).listCohorts.mockResolvedValue([]);

    const out = await searchStaffKnowledge(d, { kind: "trainer", trainerId: 9n }, "G0", undefined);

    expect(queryAllKnowledgeDocuments).toHaveBeenCalledTimes(1);
    if (!("results" in out)) throw new Error("expected results");
    expect(out.results.map((r) => r.content_chunk)).toEqual(["tài liệu kho"]);
  });

  it("nêu đúng một lớp ⇒ tài liệu kho của lớp đó, không tra mọi phạm vi", async () => {
    const { deps: d, queryCohortKnowledgeDocuments, queryAllKnowledgeDocuments } = deps(jest.fn().mockResolvedValue({ results: [] }));

    const out = await searchStaffKnowledge(d, ALL_COHORTS_SCOPE, "G0", "2");

    expect(queryAllKnowledgeDocuments).not.toHaveBeenCalled();
    expect(queryCohortKnowledgeDocuments).toHaveBeenCalledWith({ cohortId: 2n, queryText: "G0" });
    if (!("results" in out)) throw new Error("expected results");
    expect(out.results).toEqual([expect.objectContaining({ content_chunk: "tài liệu lớp mở", cohort_code: "K02" })]);
  });

  it("lỗi hạ tầng (không phải LOCKED) vẫn ném nguyên văn, không bị nuốt", async () => {
    const boom = new Error("qdrant down");
    const queryCohortKnowledge = jest.fn(async ({ cohortId }: { cohortId: bigint }) => {
      if (cohortId === 1n) throw boom;
      return { results: [lesson("bài lớp mở")] };
    });
    const { deps: d } = deps(queryCohortKnowledge);

    await expect(searchStaffKnowledge(d, ALL_COHORTS_SCOPE, "G0", undefined)).rejects.toBe(boom);
  });
});

describe("xem_buoi_da_hoc — buổi đã học kèm link trang buổi", () => {
  const BASE_URL = "https://hnca.test";
  const past = (overrides: Record<string, unknown> = {}) => ({
    cohort_session_id: 24,
    cohort_id: 8,
    cohort_code: "NC-K01",
    session_number: 1,
    title: "Kick off",
    start_time: "2026-12-10T13:00:00.000Z",
    recording: "co",
    ...overrides,
  });
  const groupFakes = {
    submissionsService: { listOpenAssignmentsForCohort: jest.fn() } as unknown as SubmissionsService,
    ragQueryService: { queryCohortKnowledge: jest.fn(), queryCohortKnowledgeDocuments: jest.fn() } as unknown as RagQueryService,
  };
  let savedBaseUrl: string | undefined;
  beforeEach(() => {
    savedBaseUrl = process.env.HNCA_WEB_BASE_URL;
    process.env.HNCA_WEB_BASE_URL = BASE_URL;
  });
  afterEach(() => {
    if (savedBaseUrl === undefined) delete process.env.HNCA_WEB_BASE_URL;
    else process.env.HNCA_WEB_BASE_URL = savedBaseUrl;
  });

  it("học viên: gọi đúng actor.userId + giới hạn 20; buổi có bản ghi ⇒ ban_ghi co + link trang buổi; buổi chưa có ⇒ chua_co", async () => {
    const getPastSessionsForStudent = jest.fn().mockResolvedValue([
      past(),
      past({ cohort_session_id: 25, session_number: 2, title: "Buổi 2", recording: "chua_co" }),
      past({ cohort_session_id: 26, session_number: 3, title: "Buổi 3", recording: "dang_xu_ly" }),
    ]);
    const tools = createAssistantToolFactory(
      makeDeps({ cohortsService: { getPastSessionsForStudent } as unknown as CohortsService }),
    )({ userId: 111n });

    const result = await execTool(tools, WEB_TOOL_NAMES.XEM_BUOI_DA_HOC, {});

    expect(getPastSessionsForStudent).toHaveBeenCalledWith(111n, 20);
    expect(result).toEqual({
      timezone: "Asia/Ho_Chi_Minh",
      sessions: [
        { cohort_code: "NC-K01", buoi_so: 1, title: "Kick off", start_time: "20:00 10/12/2026", ban_ghi: "co", link: `${BASE_URL}/lop-cua-toi/8/buoi/24` },
        { cohort_code: "NC-K01", buoi_so: 2, title: "Buổi 2", start_time: "20:00 10/12/2026", ban_ghi: "chua_co", link: `${BASE_URL}/lop-cua-toi/8/buoi/25` },
        { cohort_code: "NC-K01", buoi_so: 3, title: "Buổi 3", start_time: "20:00 10/12/2026", ban_ghi: "dang_xu_ly", link: `${BASE_URL}/lop-cua-toi/8/buoi/26` },
      ],
    });
  });

  it("học viên: không có buổi nào đã học ⇒ danh sách rỗng, không cần HNCA_WEB_BASE_URL", async () => {
    delete process.env.HNCA_WEB_BASE_URL;
    const tools = createAssistantToolFactory(
      makeDeps({ cohortsService: { getPastSessionsForStudent: jest.fn().mockResolvedValue([]) } as unknown as CohortsService }),
    )({ userId: 1n });
    expect(await execTool(tools, WEB_TOOL_NAMES.XEM_BUOI_DA_HOC, {})).toEqual({ timezone: "Asia/Ho_Chi_Minh", sessions: [] });
  });

  it("thiếu HNCA_WEB_BASE_URL khi có buổi ⇒ lỗi thân thiện, log lỗi, không có link", async () => {
    delete process.env.HNCA_WEB_BASE_URL;
    const errorLog = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const tools = createAssistantToolFactory(
      makeDeps({ cohortsService: { getPastSessionsForStudent: jest.fn().mockResolvedValue([past()]) } as unknown as CohortsService }),
    )({ userId: 1n });
    const result = await execTool(tools, WEB_TOOL_NAMES.XEM_BUOI_DA_HOC, {});
    expect(result).toEqual({ error: expect.any(String) });
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("HNCA_WEB_BASE_URL"));
    errorLog.mockRestore();
  });

  it("NOT_ENROLLED và lỗi hạ tầng đều thành {error}, không ném", async () => {
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const notEnrolled = createAssistantToolFactory(
      makeDeps({
        cohortsService: {
          getPastSessionsForStudent: jest.fn().mockRejectedValue(new HncaException({ code: "NOT_ENROLLED", message: "x" })),
        } as unknown as CohortsService,
      }),
    )({ userId: 1n });
    expect(await execTool(notEnrolled, WEB_TOOL_NAMES.XEM_BUOI_DA_HOC, {})).toEqual({ error: expect.any(String) });
    const infra = createAssistantToolFactory(
      makeDeps({ cohortsService: { getPastSessionsForStudent: jest.fn().mockRejectedValue(new Error("db down")) } as unknown as CohortsService }),
    )({ userId: 1n });
    expect(await execTool(infra, WEB_TOOL_NAMES.XEM_BUOI_DA_HOC, {})).toEqual({ error: expect.any(String) });
    warn.mockRestore();
  });

  it("nhóm lớp: chỉ hỏi đúng cohortId của nhóm, kết quả chỉ chứa dữ liệu cấp lớp (không user/enrollment)", async () => {
    const getPastSessionsForCohort = jest.fn().mockResolvedValue([past(), past({ cohort_session_id: 25, session_number: 2, recording: "chua_co" })]);
    const tools = createZaloGroupToolFactory(
      makeDeps({ ...groupFakes, cohortsService: { getPastSessionsForCohort, getUpcomingSessionsForCohort: jest.fn() } as unknown as CohortsService }),
    )({ cohortId: 8n });

    const result = (await execTool(tools, WEB_TOOL_NAMES.XEM_BUOI_DA_HOC, {})) as { sessions: Array<Record<string, unknown>> };

    expect(getPastSessionsForCohort).toHaveBeenCalledWith(8n, 20);
    expect(result.sessions.map((s) => [s.buoi_so, s.ban_ghi, s.link])).toEqual([
      [1, "co", `${BASE_URL}/lop-cua-toi/8/buoi/24`],
      [2, "chua_co", `${BASE_URL}/lop-cua-toi/8/buoi/25`],
    ]);
    expect(Object.keys(result.sessions[0]!).sort()).toEqual(["ban_ghi", "buoi_so", "cohort_code", "link", "start_time", "title"]);
  });

  it("nhóm lớp: lỗi hạ tầng thành {error}", async () => {
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const tools = createZaloGroupToolFactory(
      makeDeps({ ...groupFakes, cohortsService: { getPastSessionsForCohort: jest.fn().mockRejectedValue(new Error("db down")), getUpcomingSessionsForCohort: jest.fn() } as unknown as CohortsService }),
    )({ cohortId: 8n });
    expect(await execTool(tools, WEB_TOOL_NAMES.XEM_BUOI_DA_HOC, {})).toEqual({ error: expect.any(String) });
    warn.mockRestore();
  });
});
