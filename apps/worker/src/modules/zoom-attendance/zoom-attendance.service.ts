// Đối soát điểm danh một buổi Zoom với Report participants.
//
//   - Cửa sổ tính = giao của giờ học trên lịch với phòng thực (`windowOf`); luật xếp present/late/absent ở `zoom-attendance.compute.ts`.
//   - Thành công: thay các khoảng webhook/report của buổi bằng bản Report (`source = 'report'`), tính present/late/absent từng ghi
//     danh, ghi `attendance_records` theo quy tắc ưu tiên, tính lại tiến độ bài học, chốt `final` — MỘT transaction.
//   - Lỗi: ghi dấu lỗi + giờ thử lại (backoff). Quá `giveUpAfterMs` kể từ lần lỗi đầu ⇒ chốt `provisional` từ khoảng webhook
//     đang có (không động tới khoảng) và để cron báo staff.
//
// Danh tính chỉ qua `registrant_id` của ĐÚNG buổi (`zoom_registrants`); không khớp theo tên hay email. Khoảng của người không
// có registrant (host, vào bằng ID + passcode) vẫn được lưu để staff gán tay nhưng không tính cho ai.
//
// Log và mã lỗi chỉ chứa số hoặc enum cố định — không tên, email, uuid, thông báo lỗi thô.

import { createHash } from "node:crypto";
import { ZoomApiError, type ReportParticipant, type ZoomClient } from "@hnca/zoom-client";
import type { Pool, PoolClient } from "pg";
import type { Logger } from "pino";
import type { ZoomAttendanceJobConfig } from "../../config/constants.js";
import { withTransaction } from "../../db/tx.js";
import { computeNextAttempt } from "../../runtime/retry.js";
import { findAlertRecipients, insertStaffNotification } from "../zoom-recording-copy/zoom-recording-copy.repository.js";
import { uuidFromString } from "../zoom-recording-copy/zoom-recording-copy.service.js";
import { errorCodeOf, nextAttemptFor } from "../zoom-meetings/zoom-meetings.service.js";
import {
  attendanceWindowOf,
  computeAttendance,
  isUsableWindow,
  type AttendanceThresholds,
  type AttendanceWindow,
  type PresenceInterval,
} from "./zoom-attendance.compute.js";
import {
  claimProvisionalSessions,
  countAttendanceHealth,
  countIntervals,
  findDueSessions,
  listEligibleEnrollments,
  loadEnrollmentCohorts,
  loadMatchedIntervals,
  loadRegistrantMap,
  loadSessionMeetingFacts,
  lockPendingSession,
  markSessionFinal,
  markSessionProvisional,
  recomputeLessonProgress,
  recordSyncFailure,
  replaceIntervalsWithReport,
  upsertZoomAttendance,
  type AttendanceHealth,
  type AttendanceWrite,
  type DueSession,
  type ReportIntervalRow,
  type SessionMeetingFacts,
} from "./zoom-attendance.repository.js";

export type AttendanceZoomGateway = Pick<ZoomClient, "listMeetingParticipants">;

export interface ZoomAttendanceDeps {
  readonly pool: Pool;
  readonly zoom: AttendanceZoomGateway;
  readonly logger: Logger;
  readonly config: ZoomAttendanceJobConfig;
  /** Đồng hồ tiêm được CHỈ để test; production dùng `Date.now`. */
  readonly now?: () => number;
}

export interface ZoomAttendanceSummary {
  /** Buổi vừa chốt `final` theo Report. */
  finalized: number;
  /** Buổi vừa chốt `provisional` (hết hạn thử lại). */
  provisional: number;
  /** Buổi ghi nhận một lần đối soát lỗi (sẽ thử lại). */
  failed: number;
  /** Zoom báo 429: nhịp dừng sớm tới mốc này. */
  pausedUntil: Date | undefined;
}

/** Report của một lượt họp không có dòng nào khớp registrant của buổi dù webhook đã thấy học viên trong phòng: Report chưa sẵn sàng. */
export class ReportNotReadyError extends Error {
  constructor() {
    super("zoom attendance: report_empty");
    this.name = "ReportNotReadyError";
  }
}

/** Không dựng được cửa sổ phòng thực [bắt đầu, kết thúc] của buổi nên không tính được phần trăm. */
export class AttendanceWindowError extends Error {
  constructor() {
    super("zoom attendance: no_window");
    this.name = "AttendanceWindowError";
  }
}

/** Buổi không có `meeting_uuid` nào để hỏi Report. */
export class NoMeetingUuidError extends Error {
  constructor() {
    super("zoom attendance: no_meeting_uuid");
    this.name = "NoMeetingUuidError";
  }
}

/** Mã lỗi ngắn ghi vào `attendance_sync_last_error_code` (khớp CHECK của 068): enum hoặc mã `ZoomApiError`, không chữ lỗi tự do. */
export function attendanceErrorCode(error: unknown): string {
  if (error instanceof ReportNotReadyError) return "report_empty";
  if (error instanceof AttendanceWindowError) return "no_window";
  if (error instanceof NoMeetingUuidError) return "no_meeting_uuid";
  return errorCodeOf(error);
}

function thresholdsOf(config: ZoomAttendanceJobConfig): AttendanceThresholds {
  return { presentPercent: config.presentPercent, lateAfterMs: config.lateAfterMs };
}

/** Khoá định danh của một dòng Report (chỉ để dedupe khi nạp lại): registrant → id Zoom → user id → băm tên hiển thị. */
export function participantKeyOf(row: ReportParticipant): string {
  if (row.registrantId !== undefined) return `r:${row.registrantId}`;
  if (row.id !== undefined) return `p:${row.id}`;
  if (row.userId !== undefined) return `u:${row.userId}`;
  return `n:${createHash("sha256").update(row.name ?? "").digest("hex").slice(0, 16)}`;
}

export interface ReportData {
  /** Dòng `in_meeting` của mọi lượt họp, kèm uuid lượt họp. */
  readonly rows: ReadonlyArray<{ readonly meetingUuid: string; readonly row: ReportParticipant }>;
}

async function fetchReport(deps: ZoomAttendanceDeps, session: DueSession, facts: SessionMeetingFacts): Promise<ReportData> {
  if (facts.meetingUuids.length === 0) throw new NoMeetingUuidError();
  const rows: Array<{ meetingUuid: string; row: ReportParticipant }> = [];
  for (const meetingUuid of facts.meetingUuids) {
    let report: ReportParticipant[];
    try {
      report = await deps.zoom.listMeetingParticipants(meetingUuid);
    } catch (error) {
      // 404 = Zoom không có báo cáo cho lượt họp này (vd. chỉ host vào nên Zoom bỏ). Chỉ hợp lệ khi khoảng đã lưu cũng không thấy
      // học viên nào trong lượt họp đó; nếu có thì `assertReportCoversSeenLearners` coi là Report chưa sẵn sàng.
      if (error instanceof ZoomApiError && error.status === 404) report = [];
      else throw error;
    }
    for (const row of report) if (row.status === "in_meeting") rows.push({ meetingUuid, row });
  }
  await assertReportCoversSeenLearners(deps, session, facts, rows);
  return { rows };
}

/**
 * Với MỖI lượt họp mà khoảng đã lưu (`webhook`, hoặc `report` của lần chốt trước khi buổi được đưa về `pending` để tính lại) đã
 * tự khớp học viên, Report phải có ít nhất một dòng `in_meeting` mang `registrant_id` của ĐÚNG buổi. Report chỉ có host, không
 * dòng nào có `registrant_id`, hoặc rỗng/404 ⇒ Report chưa sẵn sàng (thử lại), không chốt `final` rồi ghi "vắng" cho người đã
 * thấy trong phòng.
 */
async function assertReportCoversSeenLearners(
  deps: ZoomAttendanceDeps,
  session: DueSession,
  facts: SessionMeetingFacts,
  rows: ReadonlyArray<{ readonly meetingUuid: string; readonly row: ReportParticipant }>,
): Promise<void> {
  const watched = facts.meetingUuids.filter((meetingUuid) => (facts.matchedLearnerIntervals.get(meetingUuid) ?? 0) > 0);
  if (watched.length === 0) return;
  const registrants = await withTransaction(deps.pool, (client) =>
    loadRegistrantMap(
      client,
      session.id,
      rows.flatMap(({ row }) => (row.registrantId === undefined ? [] : [row.registrantId])),
    ),
  );
  for (const meetingUuid of watched) {
    const matched = rows.some((entry) => entry.meetingUuid === meetingUuid && entry.row.registrantId !== undefined && registrants.has(entry.row.registrantId));
    if (!matched) throw new ReportNotReadyError();
  }
}

/**
 * Cửa sổ tính điểm danh của buổi = giao của giờ học trên lịch [`session_date`, `session_date` + `duration_minutes`] với phòng
 * thực (`attendanceWindowOf`). Phòng thực = [`actual_started_at`, `actual_ended_at`]; thiếu giờ bắt đầu thực thì lấy lần vào
 * sớm nhất trong Report; vẫn không dựng được phòng thực ⇒ `AttendanceWindowError`. Giao rỗng ⇒ dùng nguyên phòng thực.
 */
export function windowOf(
  session: Pick<DueSession, "scheduledStartAt" | "durationMinutes" | "startedAt" | "endedAt">,
  report: ReportData | undefined,
): AttendanceWindow {
  let startMs = session.startedAt?.getTime();
  if (startMs === undefined && report) {
    const joins = report.rows.map(({ row }) => row.joinTime.getTime());
    if (joins.length > 0) startMs = Math.min(...joins);
  }
  const room = { startMs: startMs ?? Number.NaN, endMs: session.endedAt.getTime() };
  if (!isUsableWindow(room)) throw new AttendanceWindowError();
  const scheduledStartMs = session.scheduledStartAt.getTime();
  const scheduled = { startMs: scheduledStartMs, endMs: scheduledStartMs + session.durationMinutes * 60_000 };
  return attendanceWindowOf(room, scheduled);
}

/** Tính trạng thái cho mọi ghi danh có mặt hoặc đủ điều kiện bị ghi vắng, rồi ghi + tính lại tiến độ. Trả số dòng ghi/giữ. */
async function writeAttendance(
  client: PoolClient,
  deps: ZoomAttendanceDeps,
  session: DueSession,
  window: { startMs: number; endMs: number },
): Promise<{ written: number; kept: number; progressRecomputed: number }> {
  const matched = await loadMatchedIntervals(client, session.id);
  const byEnrollment = new Map<string, PresenceInterval[]>();
  for (const interval of matched) {
    const list = byEnrollment.get(interval.enrollmentId) ?? [];
    list.push({ joinMs: interval.joinAt.getTime(), leaveMs: interval.leaveAt === null ? null : interval.leaveAt.getTime() });
    byEnrollment.set(interval.enrollmentId, list);
  }
  const eligible = await listEligibleEnrollments(client, { sessionId: session.id, cohortId: session.cohortId, endedAt: session.endedAt });
  const enrollmentIds = new Set<string>([...byEnrollment.keys(), ...eligible.map((e) => e.enrollmentId)]);

  const writes: AttendanceWrite[] = [];
  for (const enrollmentId of [...enrollmentIds].sort((a, b) => Number(BigInt(a) - BigInt(b)))) {
    const computed = computeAttendance(byEnrollment.get(enrollmentId) ?? [], window, thresholdsOf(deps.config));
    writes.push({ enrollmentId, status: computed.status, minutes: computed.minutes });
  }
  const result = await upsertZoomAttendance(client, session.id, writes);

  // Tiến độ bài học chỉ tính lại cho ghi danh thuộc đúng lớp của buổi (học bù: tiến độ thuộc lớp gốc, như đường check-in QR) và
  // chỉ khi điểm danh có/đã có tính là "đã học" (present, late) — vắng lần đầu không tạo dòng tiến độ rỗng.
  const attended = (status: string | null): boolean => status === "present" || status === "late";
  const touched = result.written.filter((w) => attended(w.status) || attended(w.previousStatus));
  const cohorts = await loadEnrollmentCohorts(client, touched.map((w) => w.enrollmentId));
  let progressRecomputed = 0;
  for (const w of touched) {
    if (cohorts.get(w.enrollmentId) !== session.cohortId) continue;
    await recomputeLessonProgress(client, w.enrollmentId, session.lessonId);
    progressRecomputed += 1;
  }
  return { written: result.written.length, kept: result.keptByPrecedence, progressRecomputed };
}

async function finalizeFromReport(deps: ZoomAttendanceDeps, session: DueSession, report: ReportData): Promise<boolean> {
  const window = windowOf(session, report);
  return withTransaction(deps.pool, async (client) => {
    if (!(await lockPendingSession(client, session.id))) return false;
    const registrants = await loadRegistrantMap(
      client,
      session.id,
      report.rows.flatMap(({ row }) => (row.registrantId === undefined ? [] : [row.registrantId])),
    );
    const intervals: ReportIntervalRow[] = report.rows.map(({ meetingUuid, row }) => ({
      meetingUuid,
      enrollmentId: row.registrantId === undefined ? null : (registrants.get(row.registrantId) ?? null),
      registrantId: row.registrantId ?? null,
      participantKey: participantKeyOf(row),
      displayName: row.name === undefined ? null : row.name.slice(0, 200),
      joinAt: row.joinTime,
      leaveAt: row.leaveTime ?? null,
    }));
    await replaceIntervalsWithReport(client, session.id, intervals);
    const stats = await writeAttendance(client, deps, session, window);
    await markSessionFinal(client, session.id);
    deps.logger.info(
      { job: deps.config.name, sessionId: session.id, reportRows: intervals.length, matched: intervals.filter((i) => i.enrollmentId !== null).length, ...stats },
      "zoom attendance: đã chốt final theo Report.",
    );
    return true;
  });
}

async function finalizeProvisional(deps: ZoomAttendanceDeps, session: DueSession): Promise<boolean> {
  return withTransaction(deps.pool, async (client) => {
    if (!(await lockPendingSession(client, session.id))) return false;
    // Không có khoảng nào để dựa vào ⇒ không ghi điểm danh: ghi "vắng" cho mọi người từ dữ liệu rỗng là kết luận không có cơ sở.
    // Buổi vẫn chốt provisional và staff được báo để nhập tay.
    let stats: { written: number; kept: number; progressRecomputed: number } | undefined;
    if ((await countIntervals(client, session.id)) > 0) {
      let window: { startMs: number; endMs: number } | undefined;
      try {
        window = windowOf(session, undefined);
      } catch (error) {
        if (!(error instanceof AttendanceWindowError)) throw error;
      }
      if (window) stats = await writeAttendance(client, deps, session, window);
    }
    await markSessionProvisional(client, session.id);
    deps.logger.warn(
      { job: deps.config.name, sessionId: session.id, wroteAttendance: stats !== undefined, ...(stats ?? {}) },
      "zoom attendance: chốt provisional — không lấy được Report trong hạn.",
    );
    return true;
  });
}

/**
 * Một buổi không bao giờ làm hỏng cả nhịp: lỗi đối soát, lỗi khi chốt provisional hay lỗi khi ghi dấu lỗi đều dừng ở đây. Buổi lỗi
 * được đẩy `attendance_sync_next_at` lên theo backoff để không chiếm đầu hàng đợi; nếu chính việc ghi dấu cũng lỗi thì chỉ còn log
 * mã lỗi, buổi sau trong batch vẫn chạy.
 */
async function reconcileOne(deps: ZoomAttendanceDeps, session: DueSession, summary: ZoomAttendanceSummary): Promise<void> {
  const now = deps.now ?? Date.now;
  let failure: unknown;
  try {
    const facts = await withTransaction(deps.pool, (client) => loadSessionMeetingFacts(client, session));
    const report = await fetchReport(deps, session, facts);
    if (await finalizeFromReport(deps, session, report)) summary.finalized += 1;
    return;
  } catch (error) {
    failure = error;
  }

  const giveUp = session.firstFailedAt !== null && now() - session.firstFailedAt.getTime() >= deps.config.giveUpAfterMs;
  if (giveUp) {
    try {
      if (await finalizeProvisional(deps, session)) summary.provisional += 1;
      return;
    } catch (error) {
      failure = error;
    }
  }

  summary.failed += 1;
  const attemptsAfter = session.attempts + 1;
  const nextAttemptAt =
    failure instanceof ZoomApiError ? nextAttemptFor(failure, attemptsAfter, deps.config.retry) : computeNextAttempt(deps.config.retry, attemptsAfter);
  const errorCode = attendanceErrorCode(failure);
  if (failure instanceof ZoomApiError && failure.kind === "rate_limited") summary.pausedUntil = nextAttemptAt;
  try {
    await withTransaction(deps.pool, (client) => recordSyncFailure(client, session.id, { errorCode, nextAttemptAt }));
    deps.logger.warn(
      { job: deps.config.name, sessionId: session.id, errorCode, attempts: attemptsAfter },
      "zoom attendance: đối soát lỗi — sẽ thử lại.",
    );
  } catch (recordError) {
    deps.logger.error(
      { job: deps.config.name, sessionId: session.id, errorCode, recordErrorCode: attendanceErrorCode(recordError) },
      "zoom attendance: đối soát lỗi và không ghi được dấu thử lại — buổi sau trong nhịp vẫn chạy.",
    );
  }
}

/**
 * Đối soát tuần tự các buổi tới hạn (tối đa `batchSize`). Lỗi một buổi không chặn buổi sau; Zoom báo 429 thì dừng nhịp.
 * Chạy lại an toàn: buổi đã chốt không còn `pending` nên không được nhận lại; điểm danh ghi lại cho kết quả giống nhau
 * không đổi dòng nào.
 */
export async function reconcileDueSessions(deps: ZoomAttendanceDeps, options: { at?: Date } = {}): Promise<ZoomAttendanceSummary> {
  const summary: ZoomAttendanceSummary = { finalized: 0, provisional: 0, failed: 0, pausedUntil: undefined };
  const due = await withTransaction(deps.pool, (client) =>
    findDueSessions(client, { batchSize: deps.config.batchSize, settleAfterMs: deps.config.settleAfterMs, ...(options.at ? { at: options.at } : {}) }),
  );
  for (const session of due) {
    await reconcileOne(deps, session, summary);
    if (summary.pausedUntil) break;
  }
  return summary;
}

export interface ProvisionalAlertSummary {
  /** Buổi vừa được báo staff (mỗi buổi một lần). */
  readonly alerted: number;
  /** Chưa có ai giữ vai admin học vụ / super admin: không đánh dấu buổi nào là đã báo. */
  readonly noRecipients: boolean;
}

/** Báo staff trong app (chuông) mỗi buổi chốt provisional, đúng một lần mỗi buổi (`attendance_alerted_at`). */
export async function alertProvisionalSessions(pool: Pool): Promise<ProvisionalAlertSummary> {
  return withTransaction(pool, async (client) => {
    const recipients = await findAlertRecipients(client);
    if (recipients.length === 0) return { alerted: 0, noRecipients: true };
    const sessions = await claimProvisionalSessions(client);
    for (const session of sessions) {
      const when = session.sessionDate.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", dateStyle: "short", timeStyle: "short" });
      for (const userId of recipients) {
        await insertStaffNotification(client, {
          userId,
          sourceEventId: uuidFromString(`zoom-attendance-provisional:${session.id}`),
          type: "zoom.attendance_provisional",
          title: "Điểm danh Zoom mới là tạm tính",
          body:
            `Buổi ${when} của lớp "${session.cohortTitle}" chưa lấy được báo cáo người tham gia từ Zoom sau 24 giờ, ` +
            `nên điểm danh đang ghi tạm theo dữ liệu thời gian thực. Cần kiểm tra và sửa tay nếu có học viên bị tính sai.`,
          data: { cohort_id: Number(session.cohortId), cohort_session_id: Number(session.id) },
        });
      }
    }
    return { alerted: sessions.length, noRecipients: false };
  });
}

export async function readAttendanceHealth(pool: Pool, config: ZoomAttendanceJobConfig): Promise<AttendanceHealth> {
  return withTransaction(pool, (client) =>
    countAttendanceHealth(client, { downAfterMs: config.kumaDownAfterMs, provisionalDownForMs: config.provisionalDownForMs }),
  );
}
