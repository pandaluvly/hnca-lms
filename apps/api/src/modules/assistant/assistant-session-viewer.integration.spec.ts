import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { UsersService } from "../users/users.service";
import { AssistantController } from "./assistant.controller";
import { AssistantService } from "./assistant.service";
import { AssistantSessionsService } from "./assistant-sessions.service";

const SESSION_ID = "6f1c1a52-6a3e-4b7e-9c58-1f5d5d0d2a11";
const COOKIE_NAME = "hnca-session";
const actors = new Map<string, ResolvedWebUser>();

const sessionService = {
  getSession: jest.fn().mockResolvedValue({
    id: SESSION_ID,
    started_at: "2026-09-01T00:00:00.000Z",
    last_at: "2026-09-01T00:01:00.000Z",
    is_current: true,
    turns: [{ role: "user", content: "ảnh", channel: "web", created_at: "2026-09-01T00:00:00.000Z", tep: { ten: "a.png", mime: "image/png", url: "https://r2.test/tep-signed", expires_at: "2026-09-01T00:15:00.000Z" } }],
  }),
};

describe("assistant session history viewer authorization — real Nest route and guards", () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AssistantController],
      providers: [
        AuthGuard,
        RbacGuard,
        { provide: AssistantService, useValue: {} },
        { provide: AssistantSessionsService, useValue: sessionService },
        { provide: UsersService, useValue: { quyenHoiBeThong: async () => "duoc_hoi" } },
        { provide: AuthService, useValue: { resolveSessionActor: (token: string) => actors.get(token) ?? null } },
        { provide: HNCA_AUTH, useValue: { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE_NAME } } }) } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    await app.listen(0);
    const address = app.getHttpServer().address();
    const port = typeof address === "object" && address ? address.port : address;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => { await app.close(); });

  afterEach(() => { actors.clear(); sessionService.getSession.mockClear(); });

  it.each([
    ["owner", { userId: "42", roles: ["student"] }, 200],
    ["super_admin", { userId: "99", roles: ["super_admin"] }, 200],
    ["academic_admin also trainer", { userId: "99", roles: ["trainer", "academic_admin"] }, 200],
    ["trainer only", { userId: "99", roles: ["trainer"] }, 403],
    ["other student", { userId: "99", roles: ["student"] }, 403],
    // Counterexample for removing @Roles: ownership alone is insufficient at the route boundary.
    ["owner without an allowed route role", { userId: "42", roles: [] }, 403],
  ])("%s receives the contract status through AuthGuard + RbacGuard + handler", async (_name, partial, expectedStatus) => {
    actors.set("actor", { authUserId: "auth", email: "viewer@test.local", ...partial } as ResolvedWebUser);
    const response = await fetch(`${baseUrl}/me/assistant/sessions/users/42/${SESSION_ID}`, { headers: { Cookie: `${COOKIE_NAME}=actor` } });

    expect(response.status).toBe(expectedStatus);
    if (expectedStatus === 200) {
      await expect(response.json()).resolves.toMatchObject({
        success: true,
        data: { turns: [{ tep: { url: "https://r2.test/tep-signed" } }] },
      });
      expect(sessionService.getSession).toHaveBeenCalledWith(42n, SESSION_ID);
    } else {
      await expect(response.json()).resolves.toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
      expect(sessionService.getSession).not.toHaveBeenCalled();
    }
  });

  it("trainer-only owner is rejected on the learner-only owner route before a signed URL can be issued", async () => {
    actors.set("trainer-owner", {
      authUserId: "auth",
      email: "trainer@test.local",
      userId: "42",
      roles: ["trainer"],
    } as ResolvedWebUser);

    const response = await fetch(`${baseUrl}/me/assistant/sessions/${SESSION_ID}`, {
      headers: { Cookie: `${COOKIE_NAME}=trainer-owner` },
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
    expect(sessionService.getSession).not.toHaveBeenCalled();
  });
});
