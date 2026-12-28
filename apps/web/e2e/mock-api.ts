// Mock API phía trình duyệt cho ui-audit (ADR-006 C3): `page.route` phục vụ `/v1/**` và `/api/auth/**` bằng fixture,
// không cookie ký, không DB, không tiến trình api. Mỗi phản hồi đi qua đúng zod schema mà web dùng ở biên API
// (`lib/schemas.ts`) trước khi được phép trả về; fixture lệch hợp đồng ⇒ ném lỗi ngay ở đầu test.
// Lời gọi `/v1/**` không có trong bảng bị ghi lại và trả 404; spec kiểm danh sách này rỗng sau mỗi màn.
import type { Page } from "@playwright/test";
import type { z } from "zod";
import {
  adminOverviewResponseSchema,
  assignmentDraftResponseSchema,
  chungNhanPublicResponseSchema,
  cohortSessionDetailResponseSchema,
  assistantSessionsResponseSchema,
  enrollmentsResponseSchema,
  khaoSatResponseSchema,
  learnerHubCountsResponseSchema,
  meResponseSchema,
  myAssignmentsResponseSchema,
  myHocBuResponseSchema,
  notificationsResponseSchema,
  sessionHostStateResponseSchema,
  sessionsResponseSchema,
  staffCohortProgressResponseSchema,
  staffCohortSessionsResponseSchema,
  staffCohortSubmissionsResponseSchema,
  staffCohortsResponseSchema,
  submissionHistoryResponseSchema,
  websiteOrdersSummaryResponseSchema,
} from "../lib/schemas";
import * as fx from "./fixtures";

type Entry = { method: "GET"; pattern: RegExp; schema: z.ZodTypeAny; body: (match: RegExpMatchArray, url: URL) => unknown };

const staticEntry = (pattern: RegExp, schema: z.ZodTypeAny, body: unknown): Entry => ({ method: "GET", pattern, schema, body: () => body });

function notifications(url: URL) {
  const limit = Number(url.searchParams.get("limit") ?? "50");
  return { success: true, next_cursor: null, unread_count: fx.notificationsAll.filter((n) => n.read_at === null).length, data: fx.notificationsAll.slice(0, limit) };
}

function table(role: fx.Role | null): Entry[] {
  const common: Entry[] = role === null ? [] : [
    staticEntry(/^\/v1\/me$/, meResponseSchema, { success: true, data: fx.ME[role] }),
    { method: "GET", pattern: /^\/v1\/me\/notifications$/, schema: notificationsResponseSchema, body: (_m, url) => notifications(url) },
  ];
  const student: Entry[] = [
    staticEntry(/^\/v1\/me\/enrollments$/, enrollmentsResponseSchema, fx.enrollments),
    { method: "GET", pattern: /^\/v1\/me\/cohorts\/(\d+)\/sessions$/, schema: sessionsResponseSchema, body: (m) => (Number(m[1]) === fx.COHORT_LIVE ? fx.liveSessions : fx.selfPacedSessions) },
    { method: "GET", pattern: /^\/v1\/me\/cohorts\/(\d+)\/hoc-bu$/, schema: myHocBuResponseSchema, body: () => ({ success: true, data: [] }) },
    { method: "GET", pattern: /^\/v1\/me\/assignments$/, schema: myAssignmentsResponseSchema, body: (_m, url) => (Number(url.searchParams.get("cohort_id")) === fx.COHORT_LIVE ? fx.myAssignmentsLive : fx.myAssignmentsSelfPaced) },
    { method: "GET", pattern: /^\/v1\/cohorts\/(\d+)\/khao-sat$/, schema: khaoSatResponseSchema, body: () => fx.khaoSatClosed },
    staticEntry(new RegExp(`^/v1/me/cohort-sessions/${fx.SESSION_WITH_ASSIGNMENT}$`), cohortSessionDetailResponseSchema, fx.sessionDetailWithAssignment),
    staticEntry(new RegExp(`^/v1/me/assignments/${fx.ASSIGNMENT_OPEN}/draft$`), assignmentDraftResponseSchema, { success: true, data: null }),
    staticEntry(new RegExp(`^/v1/me/assignments/${fx.ASSIGNMENT_OPEN}/submissions$`), submissionHistoryResponseSchema, { success: true, next_cursor: null, data: [] }),
  ];
  const staff: Entry[] = [
    staticEntry(/^\/v1\/staff\/cohorts$/, staffCohortsResponseSchema, fx.staffCohorts),
    { method: "GET", pattern: /^\/v1\/cohort-sessions\/(\d+)\/host-state$/, schema: sessionHostStateResponseSchema, body: () => fx.hostState },
    staticEntry(/^\/v1\/me\/assistant\/staff\/sessions$/, assistantSessionsResponseSchema, fx.assistantSessionsEmpty),
    { method: "GET", pattern: /^\/v1\/staff\/cohorts\/(\d+)\/sessions$/, schema: staffCohortSessionsResponseSchema, body: (m) => fx.staffSessionsByCohort[m[1] ?? ""] },
    { method: "GET", pattern: /^\/v1\/staff\/cohorts\/(\d+)\/progress$/, schema: staffCohortProgressResponseSchema, body: (m) => fx.staffProgressByCohort[m[1] ?? ""] },
    { method: "GET", pattern: /^\/v1\/staff\/cohorts\/(\d+)\/submissions$/, schema: staffCohortSubmissionsResponseSchema, body: (m) => fx.staffSubmissionsByCohort[m[1] ?? ""] },
  ];
  const admin: Entry[] = [
    staticEntry(/^\/v1\/admin\/overview$/, adminOverviewResponseSchema, fx.adminOverview),
    staticEntry(/^\/v1\/admin\/website-orders\/summary$/, websiteOrdersSummaryResponseSchema, fx.websiteOrdersSummary),
    staticEntry(/^\/v1\/admin\/learner-hub-counts$/, learnerHubCountsResponseSchema, fx.learnerHubCounts),
  ];
  const pub: Entry[] = [staticEntry(new RegExp(`^/v1/chung-nhan/${fx.CERT_CODE}$`), chungNhanPublicResponseSchema, fx.certificatePublic)];
  return [...common, ...(role === "student" ? student : []), ...(role === "trainer" || role === "admin" ? staff : []), ...(role === "admin" ? admin : []), ...pub];
}

export type MockApi = { readonly unmatched: string[] };

/** Cài mock cho một trang. `role = null` là khách chưa đăng nhập: `/v1/me` trả 401 như api thật. */
export async function installApi(page: Page, role: fx.Role | null): Promise<MockApi> {
  const entries = table(role);
  const unmatched: string[] = [];
  const json = (status: number, body: unknown) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

  // Kiểm trước, đủ mọi fixture tĩnh: lỗi hợp đồng hiện ở đây chứ không đợi tới lúc trang gọi.
  for (const entry of entries) {
    const probe = entry.pattern.source.includes("(\\d+)") ? null : entry.body([] as unknown as RegExpMatchArray, new URL("http://x/"));
    if (probe !== null) entry.schema.parse(probe);
  }

  await page.route(/\/v1\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (role === null && url.pathname === "/v1/me") return route.fulfill(json(401, { success: false, error: { code: "UNAUTHENTICATED", message: "Chưa đăng nhập." } }));
    for (const entry of entries) {
      const match = url.pathname.match(entry.pattern);
      if (match === null || request.method() !== entry.method) continue;
      const body = entry.body(match, url);
      entry.schema.parse(body);
      return route.fulfill(json(200, body));
    }
    unmatched.push(`${request.method()} ${url.pathname}${url.search}`);
    return route.fulfill(json(404, { success: false, error: { code: "NOT_FOUND", message: "Không có trong fixture ui-audit." } }));
  });
  await page.route(/\/api\/auth\//, async (route) => {
    unmatched.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    return route.fulfill(json(404, {}));
  });
  return { unmatched };
}
