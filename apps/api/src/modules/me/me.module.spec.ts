/**
 * `better-auth` là ESM thuần, Jest của repo này không parse được (đó cũng là lý do trước nay
 * chưa có test DI cấp module nào). Giả lập ĐÚNG một gói ở biên ngoài — phần còn lại của cây
 * DI vẫn là hàng thật, nên vẫn bắt được lỗi thiếu `imports`.
 */
jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({ api: {}, handler: jest.fn() })),
}));

import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  HEADERS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from "@nestjs/common/constants";
import { ConfigModule } from "@nestjs/config";
import { IS_PUBLIC_KEY } from "../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { updateMeBodySchema } from "./dto/update-me.dto";
import { createUploadIntentBodySchema } from "./dto/create-upload-intent.dto";
import { notificationIdParamSchema } from "./dto/notification-id.param";
import { cohortSessionIdParamSchema } from "./dto/cohort-session-id.param";
import { myAssignmentsQuerySchema } from "./dto/assignments.query";
import { meAssignmentIdParamSchema } from "./dto/assignment-id.param";
import { meAssignmentSubmissionsQuerySchema } from "./dto/assignment-submissions.query";
import { putAssignmentDraftBodySchema } from "./dto/assignment-draft.dto";
import { Test } from "@nestjs/testing";
import { PrismaModule } from "../../common/database/prisma.module";
import { AuditModule } from "../audit/audit.module";
import { EventsModule } from "../events/events.module";
import { CohortsService } from "../cohorts/cohorts.service";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { NotificationsService } from "../notifications/notifications.service";
import { SubmissionsService } from "../submissions/submissions.service";
import { R2Client } from "../storage/r2.client";
import { UsersService } from "../users/users.service";
import { MeController } from "./me.controller";
import { MeModule } from "./me.module";

/**
 * TEST DÂY NỐI — dựng module qua ĐÚNG DI của Nest, không `new MeController(...)` bằng tay.
 *
 * Vì sao phải có file này: 21 unit test của `me.controller.spec.ts` đều dựng controller bằng
 * `new`, nên chúng KHÔNG THỂ thấy `MeModule` quên `imports: [AuthModule]` — mà thiếu cái đó là
 * `AuthGuard` không resolve được `AuthService`/`HNCA_AUTH` và **cả ba endpoint chết ngay lúc
 * khởi động**. Review độc lập bắt được (2026-09-05), test không bắt được. Đây là đúng bài học
 * đã trả giá ở nợ N8: *test xanh không chứng minh dây nối đúng*.
 *
 * Giả lập ở biên module (`overrideProvider`) chứ không giả lập DI: nếu `MeModule` thiếu một
 * `imports` nào, `Test.createTestingModule(...).compile()` sẽ ném ngay tại đây.
 */
describe("MeModule — dây nối DI thật", () => {
  async function buildModule() {
    // `PrismaModule`/`EventsModule` là @Global() — chúng chỉ có mặt khi ROOT module nạp,
    // còn test dựng module cô lập thì không. Thêm đúng hai module toàn cục đó, và CỐ Ý KHÔNG
    // thêm `AuthModule`: nếu `MeModule` quên import nó thì test này phải đỏ.
    return Test.createTestingModule({ imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, EventsModule, AuditModule, MeModule] })
      // CỐ Ý KHÔNG override AuthGuard/RbacGuard: chính việc Nest phải RESOLVE ĐƯỢC phụ thuộc
      // của guard mới là thứ test này canh. Override guard đi thì `MeModule` quên
      // `imports: [AuthModule]` vẫn xanh — đã đo thật 2026-09-05, và đó đúng là bẫy "test
      // chứng minh một cái dây khác với dây chạy thật" của nợ N8.
      .overrideProvider(UsersService)
      .useValue({ getMeProfile: jest.fn(), updateMyProfile: jest.fn() })
      .overrideProvider(EnrollmentService)
      .useValue({ listMyEnrollments: jest.fn() })
      .overrideProvider(CohortsService)
      .useValue({ listStudentSessions: jest.fn() })
      .overrideProvider(SubmissionsService)
      .useValue({
        getMyAssignments: jest.fn(),
        getMySubmissionHistory: jest.fn(),
        // B-WEB-T3 — `createUploadIntentForMyAssignment` thêm vào constructor gián tiếp qua
        // `SubmissionsService` (route POST mới).
        createUploadIntentForMyAssignment: jest.fn(),
        // H1 (`.ai/DR-web-hoc-vien-v1.md` §9 D27, `.ai/PLAN-web-hoc-vien-H.md`) — nháp bài nộp,
        // hai route mới GET/PUT `.../draft`.
        getMyAssignmentDraft: jest.fn(),
        putMyAssignmentDraft: jest.fn(),
      })
      // B-WEB-T4 (R-08 + hai lệnh đánh dấu đã đọc, DR-web-hoc-vien-v1 D7) — `MeModule` giờ kéo
      // theo `NotificationsModule`.
      .overrideProvider(NotificationsService)
      .useValue({
        listMyNotifications: jest.fn(),
        markNotificationRead: jest.fn(),
        markAllNotificationsRead: jest.fn(),
      })
      // `MeModule` giờ kéo theo `SubmissionsModule` -> `StorageModule` (B-WEB-T2). `R2Client`
      // dựng `S3Client` thật trong constructor, đọc `R2_*` từ `ConfigService` — test này KHÔNG
      // nạp `R2_*` (`ignoreEnvFile: true`, không set env), nên override để không phụ thuộc vào
      // việc AWS SDK có chấp nhận credentials `undefined` lúc construct hay không.
      .overrideProvider(R2Client)
      .useValue({})
      .compile();
  }

  it("compile được — thiếu một `imports` nào là ném ngay ở bước này", async () => {
    const moduleRef = await buildModule();
    expect(moduleRef.get(MeController)).toBeInstanceOf(MeController);
    await moduleRef.close();
  });

  /**
   * `PATCH /v1/me` (§8d, v4.13) — canh DÂY NỐI ROUTE, không canh thân hàm.
   *
   * `me.controller.spec.ts` gọi `controller.updateMe(...)` THẲNG bằng tay, nên nó vẫn xanh
   * nguyên nếu `@Patch()` biến mất — lúc đó route không tồn tại, client nhận 404, mà không test
   * nào đỏ. Đây đúng loại bẫy "test chứng minh một cái dây khác với dây chạy thật" (nợ N8).
   */
  it("route PATCH được ĐĂNG KÝ thật ở path của `/v1/me`, không chỉ là một method public", () => {
    const handler = MeController.prototype.updateMe;

    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.PATCH);
    // Path rỗng ⇒ đúng `/v1/me`, không phải một sub-path nào khác.
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("/");
  });

  it("PATCH nằm dưới guard của controller và KHÔNG có gì nới lỏng lại", () => {
    // Guard khai ở cấp CLASS nên mọi route mới tự động được canh. Test này chốt đúng điều đó:
    // nếu ai đó gỡ `@UseGuards` khỏi class, route ghi này thành công khai mà không ai thấy.
    const guards = Reflect.getMetadata(GUARDS_METADATA, MeController) as unknown[];
    expect(guards).toBeDefined();
    expect(guards.map((g) => (g as { name: string }).name)).toEqual(
      expect.arrayContaining(["AuthGuard", "RbacGuard"]),
    );

    // Ba đường nới lỏng, mỗi đường một METADATA KEY RIÊNG — kiểm `GUARDS_METADATA` không thôi
    // là bỏ lọt hai đường sau (review độc lập bắt 07/09/2026):
    //   - `@UseGuards` cấp method đè guard của class;
    //   - `@Public()` (`hnca:isPublic`) cho AuthGuard bỏ qua session;
    //   - `@Roles(...)` (`hnca:roles`) THU HẸP route xuống một vai, trong khi §8d nói rõ mọi
    //     role có session đều phải đặt được số của chính mình.
    //
    // Và phải kiểm ở CẢ HAI TẦNG: `AuthGuard`/`RbacGuard` đọc bằng `getAllAndOverride([handler,
    // class])`, nên `@Public()`/`@Roles(...)` gắn lên CLASS cũng đổi authz của route này y hệt.
    // Chỉ kiểm handler là bỏ lọt đúng nửa đó (review độc lập vòng 2 bắt, 07/09/2026).
    const handler = MeController.prototype.updateMe;
    for (const target of [handler, MeController]) {
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, target)).toBeUndefined();
      expect(Reflect.getMetadata(ROLES_KEY, target)).toBeUndefined();
    }
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toBeUndefined();
  });

  /**
   * Integration review (plan A, finding "Important") — `getCohortSessionDetail`,
   * `listMyAssignments`, `listMyAssignmentSubmissions` (R-40, R-05, R-06) trước đây KHÔNG có
   * test canh dây nối route nào ở đây, dù `me.controller.spec.ts` cũng gọi cả ba thẳng bằng tay
   * (cùng lỗ hổng đã trả giá cho PATCH/upload-intents/notifications phía trên — nợ N8): xoá/đổi
   * path, method, `@Roles("student")`, hay `Cache-Control` trên BẤT KỲ route nào trong ba route
   * này vẫn để `me.controller.spec.ts` xanh nguyên.
   */
  it("route GET cohort-sessions/:id (R-40) ĐĂNG KÝ đúng path/method, có @Roles('student'), guard KHÔNG bị nới lỏng", () => {
    const handler = MeController.prototype.getCohortSessionDetail;

    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("cohort-sessions/:id");
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(["student"]);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toBeUndefined();

    const headers = Reflect.getMetadata(HEADERS_METADATA, handler) as Array<{
      name: string;
      value: string;
    }>;
    expect(headers).toEqual(
      expect.arrayContaining([{ name: "Cache-Control", value: "private, no-store" }]),
    );
  });

  it("param của route cohort-sessions/:id đi qua ĐÚNG schema Zod — pipe phải được gắn thật", () => {
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      MeController,
      "getCohortSessionDetail",
    ) as Record<string, { index: number; pipes: unknown[] }>;

    const paramArg = Object.values(args).find((arg) =>
      arg.pipes.some((pipe) => pipe instanceof ZodValidationPipe),
    );
    expect(paramArg).toBeDefined();

    const zodPipe = paramArg!.pipes.find(
      (pipe) => pipe instanceof ZodValidationPipe,
    ) as { schema: unknown } | undefined;
    expect(zodPipe).toBeDefined();
    expect(zodPipe!.schema).toBe(cohortSessionIdParamSchema);
  });

  it("route GET assignments (R-05) ĐĂNG KÝ đúng path/method, có @Roles('student'), guard KHÔNG bị nới lỏng", () => {
    const handler = MeController.prototype.listMyAssignments;

    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("assignments");
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(["student"]);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toBeUndefined();

    const headers = Reflect.getMetadata(HEADERS_METADATA, handler) as Array<{
      name: string;
      value: string;
    }>;
    expect(headers).toEqual(
      expect.arrayContaining([{ name: "Cache-Control", value: "private, no-store" }]),
    );
  });

  it("query của route assignments đi qua ĐÚNG schema Zod — pipe phải được gắn thật", () => {
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      MeController,
      "listMyAssignments",
    ) as Record<string, { index: number; pipes: unknown[] }>;

    const queryArg = Object.values(args).find((arg) =>
      arg.pipes.some((pipe) => pipe instanceof ZodValidationPipe),
    );
    expect(queryArg).toBeDefined();

    const zodPipe = queryArg!.pipes.find(
      (pipe) => pipe instanceof ZodValidationPipe,
    ) as { schema: unknown } | undefined;
    expect(zodPipe).toBeDefined();
    expect(zodPipe!.schema).toBe(myAssignmentsQuerySchema);
  });

  it("route GET assignments/:id/submissions (R-06) ĐĂNG KÝ đúng path/method, có @Roles('student'), guard KHÔNG bị nới lỏng", () => {
    const handler = MeController.prototype.listMyAssignmentSubmissions;

    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("assignments/:id/submissions");
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(["student"]);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toBeUndefined();

    const headers = Reflect.getMetadata(HEADERS_METADATA, handler) as Array<{
      name: string;
      value: string;
    }>;
    expect(headers).toEqual(
      expect.arrayContaining([{ name: "Cache-Control", value: "private, no-store" }]),
    );
  });

  /**
   * D20 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) thêm `@Query(meAssignmentSubmissionsQuerySchema)`
   * lên CÙNG method — route này giờ có HAI arg mang `ZodValidationPipe` (`@Param` + `@Query`), nên
   * `.find()` không lọc theo TÊN SCHEMA (chỉ "có ZodValidationPipe nào đó") không còn phân biệt
   * được cái nào là PARAM — số prefix của `ROUTE_ARGS_METADATA` phản ánh thứ tự Nest gắn decorator,
   * KHÔNG phải một hằng số paramtype cố định đọc được từ bên ngoài (đo thật: đổi tuỳ route). Lọc
   * bằng ĐÚNG identity của schema thay vì "ZodValidationPipe đầu tiên gặp được" — an toàn dù thêm
   * bao nhiêu Zod pipe khác lên cùng method.
   */
  it("param của route assignments/:id/submissions đi qua ĐÚNG schema Zod — pipe phải được gắn thật", () => {
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      MeController,
      "listMyAssignmentSubmissions",
    ) as Record<string, { index: number; pipes: unknown[] }>;

    const zodSchemaOf = (arg: { pipes: unknown[] }): unknown => {
      const pipe = arg.pipes.find((p) => p instanceof ZodValidationPipe) as
        | { schema: unknown }
        | undefined;
      return pipe?.schema;
    };

    const paramArg = Object.values(args).find(
      (arg) => zodSchemaOf(arg) === meAssignmentIdParamSchema,
    );
    expect(paramArg).toBeDefined();
  });

  it("query của route assignments/:id/submissions (D20) đi qua ĐÚNG schema Zod — pipe phải được gắn thật", () => {
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      MeController,
      "listMyAssignmentSubmissions",
    ) as Record<string, { index: number; pipes: unknown[] }>;

    const zodSchemaOf = (arg: { pipes: unknown[] }): unknown => {
      const pipe = arg.pipes.find((p) => p instanceof ZodValidationPipe) as
        | { schema: unknown }
        | undefined;
      return pipe?.schema;
    };

    const queryArg = Object.values(args).find(
      (arg) => zodSchemaOf(arg) === meAssignmentSubmissionsQuerySchema,
    );
    expect(queryArg).toBeDefined();
  });

  /**
   * `GET`/`PUT /v1/me/assignments/:id/draft` (D27, `.ai/PLAN-web-hoc-vien-H.md` Task H1) — cùng
   * lý do canh route ở trên: `me.controller.spec.ts` gọi các method thẳng bằng tay, không thấy
   * được nếu decorator biến mất hoặc `@Roles("student")` bị gỡ.
   */
  it("route GET assignments/:id/draft ĐĂNG KÝ đúng path/method, có @Roles('student'), guard KHÔNG bị nới lỏng", () => {
    const handler = MeController.prototype.getMyAssignmentDraft;

    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("assignments/:id/draft");
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(["student"]);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toBeUndefined();

    const headers = Reflect.getMetadata(HEADERS_METADATA, handler) as Array<{
      name: string;
      value: string;
    }>;
    expect(headers).toEqual(
      expect.arrayContaining([{ name: "Cache-Control", value: "private, no-store" }]),
    );
  });

  it("route PUT assignments/:id/draft ĐĂNG KÝ đúng path/method (PUT, không phải POST), có @Roles('student'), guard KHÔNG bị nới lỏng", () => {
    const handler = MeController.prototype.putMyAssignmentDraft;

    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.PUT);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("assignments/:id/draft");
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(["student"]);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toBeUndefined();

    const headers = Reflect.getMetadata(HEADERS_METADATA, handler) as Array<{
      name: string;
      value: string;
    }>;
    expect(headers).toEqual(
      expect.arrayContaining([{ name: "Cache-Control", value: "private, no-store" }]),
    );
  });

  it("body của route PUT .../draft đi qua ĐÚNG schema Zod — pipe phải được gắn thật", () => {
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      MeController,
      "putMyAssignmentDraft",
    ) as Record<string, { index: number; pipes: unknown[] }>;

    const bodyArg = Object.entries(args).find(([key]) => key.startsWith("3:"));
    expect(bodyArg).toBeDefined();

    const zodPipe = bodyArg![1].pipes.find(
      (pipe) => pipe instanceof ZodValidationPipe,
    ) as { schema: unknown } | undefined;
    expect(zodPipe).toBeDefined();
    expect(zodPipe!.schema).toBe(putAssignmentDraftBodySchema);
  });

  /**
   * `POST /v1/me/assignments/:id/upload-intents` (B-WEB-T3, DR-web-hoc-vien-v1 D5) — cùng lý do
   * canh route PATCH ở trên: `me.controller.spec.ts` gọi `controller.createUploadIntent(...)`
   * thẳng bằng tay, không thấy được nếu `@Post(...)` biến mất hoặc `@Roles("student")` bị gỡ.
   */
  it("route POST upload-intents ĐĂNG KÝ đúng path/method, có @Roles('student'), guard KHÔNG bị nới lỏng", () => {
    const handler = MeController.prototype.createUploadIntent;

    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(
      "assignments/:id/upload-intents",
    );
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(["student"]);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toBeUndefined();

    const headers = Reflect.getMetadata(HEADERS_METADATA, handler) as Array<{
      name: string;
      value: string;
    }>;
    expect(headers).toEqual(
      expect.arrayContaining([{ name: "Cache-Control", value: "private, no-store" }]),
    );
  });

  it("body của route upload-intents đi qua ĐÚNG schema Zod — pipe phải được gắn thật", () => {
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      MeController,
      "createUploadIntent",
    ) as Record<string, { index: number; pipes: unknown[] }>;

    // Prefix "3:" = BODY (cùng quy ước `ROUTE_ARGS_METADATA` đã dùng ở test PATCH phía trên) —
    // route này còn một `@Param(...)` khác (prefix "3:" chỉ khớp BODY, PARAM là prefix riêng),
    // nên lọc đúng theo prefix thay vì lấy ZodValidationPipe đầu tiên gặp được.
    const bodyArg = Object.entries(args).find(([key]) => key.startsWith("3:"));
    expect(bodyArg).toBeDefined();

    const zodPipe = bodyArg![1].pipes.find(
      (pipe) => pipe instanceof ZodValidationPipe,
    ) as { schema: unknown } | undefined;
    expect(zodPipe).toBeDefined();
    expect(zodPipe!.schema).toBe(createUploadIntentBodySchema);
  });

  it("body đi qua ĐÚNG schema Zod của route — pipe phải được gắn thật", () => {
    // Không có pipe thì mọi thứ trong §8d (`.strict()`, `1..20`, khoá bắt buộc) chỉ là một file
    // schema không ai gọi: body rác chảy thẳng xuống DB mà `update-me.dto.spec.ts` vẫn xanh vì
    // nó test schema TRỰC TIẾP, không test đường đi của request.
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      MeController,
      "updateMe",
    ) as Record<string, { index: number; pipes: unknown[] }>;

    const bodyArg = Object.entries(args).find(([key]) => key.startsWith("3:"));
    expect(bodyArg).toBeDefined();

    const pipes = bodyArg![1].pipes;
    const zodPipe = pipes.find((pipe) => pipe instanceof ZodValidationPipe) as
      | { schema: unknown }
      | undefined;
    expect(zodPipe).toBeDefined();
    // ĐÚNG schema, không phải "một schema nào đó" — gắn nhầm schema của route khác thì cận
    // validation sai mà không lỗi nào nổi lên.
    expect(zodPipe!.schema).toBe(updateMeBodySchema);
  });

  it("PATCH trả `Cache-Control: private, no-store` như R-01 — hồ sơ có PII, không được cache", () => {
    const headers = Reflect.getMetadata(
      HEADERS_METADATA,
      MeController.prototype.updateMe,
    ) as Array<{ name: string; value: string }>;

    expect(headers).toEqual(
      expect.arrayContaining([
        { name: "Cache-Control", value: "private, no-store" },
      ]),
    );
  });

  it("controller nhận đủ 5 service qua DI, không phải undefined", async () => {
    const moduleRef = await buildModule();
    const controller = moduleRef.get(MeController);

    // Đọc field private qua index signature — chấp nhận trong test để chứng minh DI đã bơm
    // thật, thay vì chỉ chứng minh "class dựng được".
    const deps = controller as unknown as Record<string, unknown>;
    expect(deps.usersService).toBeDefined();
    expect(deps.enrollmentService).toBeDefined();
    expect(deps.cohortsService).toBeDefined();
    // B-WEB-T2 (R-05/R-06) — `SubmissionsService` thêm vào constructor.
    expect(deps.submissionsService).toBeDefined();
    // B-WEB-T4 (R-08 + hai lệnh đánh dấu đã đọc) — `NotificationsService` thêm vào constructor.
    expect(deps.notificationsService).toBeDefined();

    await moduleRef.close();
  });

  /**
   * `POST /v1/me/notifications/:id/read` + `POST /v1/me/notifications/read-all` (B-WEB-T4,
   * DR-web-hoc-vien-v1 D7) — cùng lý do canh route upload-intents ở trên:
   * `me.controller.spec.ts` gọi `controller.markNotificationRead(...)`/
   * `controller.markAllNotificationsRead(...)` THẲNG bằng tay, không thấy được nếu `@Post(...)`
   * biến mất hoặc guard bị nới lỏng.
   */
  it("route POST notifications/:id/read ĐĂNG KÝ đúng path/method, KHÔNG @Roles (mọi vai có session), guard KHÔNG bị nới lỏng", () => {
    const handler = MeController.prototype.markNotificationRead;

    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("notifications/:id/read");
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toBeUndefined();

    const headers = Reflect.getMetadata(HEADERS_METADATA, handler) as Array<{
      name: string;
      value: string;
    }>;
    expect(headers).toEqual(
      expect.arrayContaining([{ name: "Cache-Control", value: "private, no-store" }]),
    );
  });

  it("route POST notifications/read-all ĐĂNG KÝ đúng path/method, KHÔNG @Roles, guard KHÔNG bị nới lỏng", () => {
    const handler = MeController.prototype.markAllNotificationsRead;

    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("notifications/read-all");
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toBeUndefined();
  });

  it("route GET notifications (R-08) ĐĂNG KÝ đúng path/method, KHÔNG @Roles (mọi vai có session)", () => {
    const handler = MeController.prototype.listMyNotifications;

    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("notifications");
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toBeUndefined();
  });

  it("param của route notifications/:id/read đi qua ĐÚNG schema Zod — pipe phải được gắn thật", () => {
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      MeController,
      "markNotificationRead",
    ) as Record<string, { index: number; pipes: unknown[] }>;

    // Prefix "4:" = PARAM (cùng quy ước `ROUTE_ARGS_METADATA` — BODY dùng "3:" ở test trên,
    // route này không có BODY nên PARAM lấy đúng slot kế tiếp).
    const paramArg = Object.values(args).find((arg) =>
      arg.pipes.some((pipe) => pipe instanceof ZodValidationPipe),
    );
    expect(paramArg).toBeDefined();

    const zodPipe = paramArg!.pipes.find(
      (pipe) => pipe instanceof ZodValidationPipe,
    ) as { schema: unknown } | undefined;
    expect(zodPipe).toBeDefined();
    expect(zodPipe!.schema).toBe(notificationIdParamSchema);
  });
});
