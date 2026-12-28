/** ESM-only, xem lý do đầy đủ ở `assistant.service.spec.ts` (cùng khuôn `jest.mock("better-auth", ...)`). */
jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
}));

import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import type { AssistantService } from "./assistant.service";
import type { AssistantSessionsService } from "./assistant-sessions.service";
import type { UsersService } from "../users/users.service";
import { AssistantController, canViewAssistantSession } from "./assistant.controller";
import { assistantSessionIdParamSchema } from "./dto/assistant-session.dto";

const USER: ResolvedWebUser = {
  userId: "42",
  authUserId: "auth-42",
  email: "hocvien@test.local",
  roles: ["student"],
};

function makeAssistantService(spy?: jest.Mock): AssistantService {
  return {
    sendMessage:
      spy ?? jest.fn().mockResolvedValue({ reply: "chào bạn", proposedAction: null }),
  } as unknown as AssistantService;
}

function makeSessionsService(overrides: Partial<Record<keyof AssistantSessionsService, jest.Mock>> = {}): AssistantSessionsService {
  return {
    listSessions: jest.fn().mockResolvedValue([]),
    getSession: jest.fn(),
    removeSession: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as AssistantSessionsService;
}

function makeUsersService(quyen: "duoc_hoi" | "lop_tat" | "het_khoa" = "duoc_hoi"): UsersService {
  return { quyenHoiBeThong: jest.fn().mockResolvedValue(quyen) } as unknown as UsersService;
}

describe("AssistantController.sendMessage", () => {
  it.each([["lop_tat"], ["het_khoa"]] as const)("không được hỏi (%s) ⇒ 403 ASSISTANT_NOT_ENABLED kèm lý do, KHÔNG gọi AssistantService", async (lyDo) => {
    const spy = jest.fn();
    const controller = new AssistantController(makeAssistantService(spy), makeSessionsService(), makeUsersService(lyDo));
    await expect(controller.sendMessage(USER, { message: "hỏi gì đó" })).rejects.toMatchObject({
      code: "ASSISTANT_NOT_ENABLED",
      details: { ly_do: lyDo },
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it("ném UNAUTHORIZED nếu không có session (AuthGuard lẽ ra đã chặn)", async () => {
    const controller = new AssistantController(makeAssistantService(), makeSessionsService(), makeUsersService());
    await expect(
      controller.sendMessage(undefined, { message: "hỏi gì đó" }),
    ).rejects.toThrow(HncaException);
  });

  /**
   * Acceptance row 1 (Zero Authority) — actor gửi lên `sendMessage()` PHẢI là `BigInt` dựng từ
   * `user.userId` (session), KHÔNG phải bất kỳ id nào khác. Vì `SendAssistantMessageBody` chỉ
   * có field `message` (schema `.strict()`), controller không có gì khác để đọc — test này canh
   * đúng việc actor không bị đổi nguồn dù ai đó nới lỏng type sau này.
   */
  it("gọi assistantService.sendMessage với userId TỪ SESSION và ĐÚNG message, không gì khác", async () => {
    const spy = jest.fn().mockResolvedValue({ reply: "ok", proposedAction: null });
    const controller = new AssistantController(makeAssistantService(spy), makeSessionsService(), makeUsersService());

    await controller.sendMessage(USER, { message: "Bài 3 nộp ở đâu?" });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(42n, "Bài 3 nộp ở đâu?", "web");
  });

  it("trả success envelope đúng shape contract §2 — proposed_action null ở V1", async () => {
    const controller = new AssistantController(
      makeAssistantService(jest.fn().mockResolvedValue({ reply: "Bé Thông trả lời đây", proposedAction: null })),
      makeSessionsService(),
      makeUsersService(),
    );

    const result = await controller.sendMessage(USER, { message: "hỏi gì đó" });

    expect(result).toEqual({
      success: true,
      data: { reply: "Bé Thông trả lời đây", proposed_action: null },
    });
  });

  it("để nguyên lỗi từ AssistantService (429/503/502) — controller không nuốt/đổi lỗi", async () => {
    const err = new HncaException({ code: "ASSISTANT_USER_DAILY_LIMIT", message: "x" });
    const controller = new AssistantController(makeAssistantService(jest.fn().mockRejectedValue(err)), makeSessionsService(), makeUsersService());

    await expect(controller.sendMessage(USER, { message: "hỏi tiếp" })).rejects.toBe(err);
  });
});

const SESSION_ID = "6f1c1a52-6a3e-4b7e-9c58-1f5d5d0d2a11";

it.each([
  ["owner", { ...USER }, "42", true],
  ["academic admin even when trainer", { ...USER, userId: "99", roles: ["trainer", "academic_admin"] }, "42", true],
  ["super admin", { ...USER, userId: "99", roles: ["super_admin"] }, "42", true],
  ["trainer only", { ...USER, userId: "99", roles: ["trainer"] }, "42", false],
  ["other", { ...USER, userId: "99", roles: ["student"] }, "42", false],
])("history viewer %s is %s", (_name, actor, ownerId, allowed) => {
  expect(canViewAssistantSession(actor as ResolvedWebUser, ownerId as string)).toBe(allowed);
});

describe("AssistantController — xem lại và xoá phiên", () => {
  it.each([
    ["listSessions", (c: AssistantController) => c.listSessions(undefined)],
    ["getSession", (c: AssistantController) => c.getSession(undefined, SESSION_ID)],
    ["deleteSession", (c: AssistantController) => c.deleteSession(undefined, SESSION_ID)],
  ])("%s ném UNAUTHORIZED nếu không có session", async (_name, call) => {
    const sessions = makeSessionsService();
    const controller = new AssistantController(makeAssistantService(), sessions, makeUsersService());
    await expect(call(controller)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(sessions.listSessions).not.toHaveBeenCalled();
    expect(sessions.getSession).not.toHaveBeenCalled();
    expect(sessions.removeSession).not.toHaveBeenCalled();
  });

  it("actor của cả ba route chỉ đến từ session", async () => {
    const detail = { id: SESSION_ID, started_at: "a", last_at: "b", is_current: true, turns: [] };
    const sessions = makeSessionsService({ getSession: jest.fn().mockResolvedValue(detail) });
    const controller = new AssistantController(makeAssistantService(), sessions, makeUsersService());

    await controller.listSessions(USER);
    await controller.getSession(USER, SESSION_ID);
    await controller.deleteSession(USER, SESSION_ID);

    expect(sessions.listSessions).toHaveBeenCalledWith(42n);
    expect(sessions.getSession).toHaveBeenCalledWith(42n, SESSION_ID);
    expect(sessions.removeSession).toHaveBeenCalledWith(42n, SESSION_ID);
  });

  it("trả success envelope đúng shape", async () => {
    const summary = { id: SESSION_ID, started_at: "a", last_at: "b", is_current: false, first_question: "hỏi" };
    const detail = { id: SESSION_ID, started_at: "a", last_at: "b", is_current: false, turns: [] };
    const controller = new AssistantController(
      makeAssistantService(),
      makeSessionsService({
        listSessions: jest.fn().mockResolvedValue([summary]),
        getSession: jest.fn().mockResolvedValue(detail),
      }),
      makeUsersService(),
    );

    await expect(controller.listSessions(USER)).resolves.toEqual({ success: true, data: { sessions: [summary] } });
    await expect(controller.getSession(USER, SESSION_ID)).resolves.toEqual({ success: true, data: detail });
    await expect(controller.deleteSession(USER, SESSION_ID)).resolves.toEqual({ success: true, data: { deleted: true } });
  });

  it("để nguyên 404 từ service", async () => {
    const err = new HncaException({ code: "NOT_FOUND", message: "x" });
    const controller = new AssistantController(
      makeAssistantService(),
      makeSessionsService({ getSession: jest.fn().mockRejectedValue(err), removeSession: jest.fn().mockRejectedValue(err) }),
      makeUsersService(),
    );

    await expect(controller.getSession(USER, SESSION_ID)).rejects.toBe(err);
    await expect(controller.deleteSession(USER, SESSION_ID)).rejects.toBe(err);
  });

  it("param :id chỉ nhận UUID", () => {
    expect(assistantSessionIdParamSchema.safeParse(SESSION_ID).success).toBe(true);
    expect(assistantSessionIdParamSchema.safeParse("42").success).toBe(false);
    expect(assistantSessionIdParamSchema.safeParse("../../etc").success).toBe(false);
  });
});
