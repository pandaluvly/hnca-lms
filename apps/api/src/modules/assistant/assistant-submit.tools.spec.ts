jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for jest)"),
}));

import type { ToolSet } from "ai";
import { ZALO_SUBMIT_TOOL_NAMES } from "@hnca/assistant";
import type { PrismaService } from "../../common/database/prisma.service";
import type { AssistantTurnsRepository } from "./assistant-turns.repository";
import type { AssistantUsageRepository } from "./assistant-usage.repository";
import { AssistantService, type ZaloPrivateAssistantOptions } from "./assistant.service";
import { createZaloGroupToolFactory } from "./assistant.tools";
import type { AssistantChannel } from "@hnca/assistant";

/** Tool ghi `nop_bai_bang_anh`/`nop_bai_bang_link` chỉ có ở Zalo riêng của học viên (`.ai/DC-nop-bai-qua-zalo.md` §2 A4, §4). */

const prisma = { $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb({})) } as unknown as PrismaService;
const repo = {
  lockUserForUsage: jest.fn().mockResolvedValue(undefined),
  countUsageForUserDay: jest.fn().mockResolvedValue(0),
  sumSystemCostForDay: jest.fn().mockResolvedValue(0n),
  findLearnerProfile: jest.fn().mockResolvedValue({ hoTen: "Nguyễn Văn Khang", danhXung: null }),
  insertPendingUsage: jest.fn().mockResolvedValue(1n),
  finalizeUsage: jest.fn().mockResolvedValue(undefined),
} as unknown as AssistantUsageRepository;
const turns = {
  findCurrentSessionTurns: jest.fn().mockResolvedValue([]),
  findLatestSessionAttachment: jest.fn().mockResolvedValue(undefined),
  appendPair: jest.fn().mockResolvedValue(undefined),
} as unknown as AssistantTurnsRepository;

const submitTools = Object.fromEntries(Object.values(ZALO_SUBMIT_TOOL_NAMES).map((name) => [name, {}])) as unknown as ToolSet;

async function toolNamesFor(channel: AssistantChannel, options?: ZaloPrivateAssistantOptions): Promise<string[]> {
  const generate = jest.fn().mockResolvedValue({ text: "ok", steps: 0, inputTokens: 0, outputTokens: 0, outcome: "ok" });
  const service = new AssistantService(
    prisma,
    repo,
    turns,
    { isAvailable: () => true, generate },
    () => ({ xem_bai_tap: {} }) as unknown as ToolSet,
    () => ({ xem_bai_tap: {} }) as unknown as ToolSet,
    () => ({ bai_tap_lop: {} }) as unknown as ToolSet,
    undefined,
    () => submitTools,
  );
  await service.sendMessage(7n, "nộp bài", channel, new Date(), channel === "zalo_group" ? 9n : undefined, channel === "zalo_staff_group" ? "chat-1" : undefined, options);
  return Object.keys((generate.mock.calls[0]![0] as { tools: ToolSet }).tools);
}

describe("registry tool nộp bài bằng ảnh", () => {
  it("Zalo riêng của học viên có bai_tap_dang_mo + nop_bai_bang_anh + nop_bai_bang_link", async () => {
    expect(await toolNamesFor("zalo")).toEqual(expect.arrayContaining(Object.values(ZALO_SUBMIT_TOOL_NAMES)));
  });

  it.each([
    ["zalo_group", undefined],
    ["web", undefined],
    ["zalo_staff_group", undefined],
    ["zalo", { isStaff: true, includeLearnerTools: true }],
  ] as const)("kênh %s (%j) KHÔNG có tool nộp bài nào", async (channel, options) => {
    const names = await toolNamesFor(channel, options);
    for (const name of Object.values(ZALO_SUBMIT_TOOL_NAMES)) expect(names).not.toContain(name);
  });

  it("factory nhóm lớp thật không đăng ký tool nộp bài nào", () => {
    const service = { bind: () => jest.fn() };
    const groupTools = createZaloGroupToolFactory({
      cohortsService: { getUpcomingSessionsForCohort: service, getPastSessionsForCohort: service },
      submissionsService: { listOpenAssignmentsForCohort: service },
      ragQueryService: { queryCohortKnowledge: service, queryCohortKnowledgeDocuments: service },
      enrollmentService: {},
      prisma: {},
    } as never)({ cohortId: 9n });

    for (const name of Object.values(ZALO_SUBMIT_TOOL_NAMES)) expect(Object.keys(groupTools)).not.toContain(name);
  });
});
