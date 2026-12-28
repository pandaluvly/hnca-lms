import "reflect-metadata";
import { Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Client } from "pg";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { CohortsController } from "./cohorts.controller";
import { CohortsService } from "./cohorts.service";
import { EnrollmentService } from "../enrollment/enrollment.service";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || !/\/[^/?]*test[^/?]*/i.test(databaseUrl)) {
  throw new Error("cohorts-zalo-group-invite-url integration requires a test DATABASE_URL");
}

const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: "hnca-test-session" } } }) };
const fakeCohortsService = { setZaloGroupInviteUrl: jest.fn(async () => ({ zalo_group_invite_url: null })) };
const fakeAuthService = {
  resolveSessionActor: async () => ({ userId: 1n, email: "admin@example.test", roles: ["academic_admin"] }),
};

@Module({
  controllers: [CohortsController],
  providers: [
    { provide: CohortsService, useValue: fakeCohortsService },
    { provide: EnrollmentService, useValue: {} },
    { provide: AuthService, useValue: fakeAuthService },
    { provide: HNCA_AUTH, useValue: fakeAuth },
  ],
})
class CohortZaloGroupInviteUrlHttpHarnessModule {}

describe("PATCH /v1/cohorts/:id/zalo-group-invite-url — HTTP và DB thật", () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [CohortZaloGroupInviteUrlHttpHarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1");
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  });

  afterAll(async () => {
    await app.close();
  });

  test("link sai bị route PATCH thật từ chối 422 trước khi gọi service", async () => {
    const response = await fetch(`${baseUrl}/v1/cohorts/1/zalo-group-invite-url`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: "hnca-test-session=session" },
      body: JSON.stringify({ zalo_group_invite_url: "https://zalo.me/g/" }),
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ success: false, error: { code: "UNPROCESSABLE_ENTITY" } });
    expect(fakeCohortsService.setZaloGroupInviteUrl).not.toHaveBeenCalled();
  });

  test("CHECK PostgreSQL thật từ chối link sai ngay cả khi bỏ qua API", async () => {
    const client = new Client({ connectionString: databaseUrl });
    const marker = `zalo-invite-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await client.connect();
    let courseId = "";
    let versionId = "";
    let cohortId = "";
    try {
      courseId = (await client.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker])).rows[0]!.id;
      versionId = (await client.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [courseId, `${marker}-v1`, marker])).rows[0]!.id;
      cohortId = (await client.query<{ id: string }>("INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, current_date) RETURNING id", [courseId, versionId, `${marker}-C`, marker])).rows[0]!.id;
      await expect(client.query("UPDATE lop_hoc.cohorts SET zalo_group_invite_url = 'https://zalo.me/g/' WHERE id = $1", [cohortId])).rejects.toMatchObject({ code: "23514" });
    } finally {
      if (cohortId) await client.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [cohortId]).catch(() => undefined);
      if (versionId) await client.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]).catch(() => undefined);
      if (courseId) await client.query("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]).catch(() => undefined);
      await client.end();
    }
  });
});
