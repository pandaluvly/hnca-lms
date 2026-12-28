import { ZoomApiError, type ZoomClient } from "@hnca/zoom-client";
import type { Pool } from "pg";
import type { Logger } from "pino";
import type { RetryPolicy } from "../../config/constants.js";
import { withTransaction } from "../../db/tx.js";
import { classifyError, computeNextAttempt } from "../../runtime/retry.js";
import {
  findDueZoomSessions,
  findSessionsMissingPasscode,
  recordMeetingCreated,
  recordMeetingPasscode,
  recordMeetingUpdated,
  recordSyncFailure,
  type DueZoomSession,
  type PasscodeBackfillSession,
} from "./zoom-meetings.repository.js";

export type ZoomMeetingGateway = Pick<ZoomClient, "createMeeting" | "updateMeeting" | "deleteMeeting" | "getMeeting">;

export interface ZoomMeetingSyncDeps {
  readonly pool: Pool;
  readonly zoom: ZoomMeetingGateway;
  readonly hostUserId: string;
  readonly logger: Logger;
  readonly batchSize: number;
  readonly retry: RetryPolicy;
  /** Chỉ để test cố định "bây giờ" cho truy vấn chọn buổi. */
  readonly at?: Date;
  /**
   * Buổi mà Zoom đã trả meeting KHÔNG có passcode ⇒ thời điểm (ms) được hỏi lại. Giữ trong bộ nhớ của tiến trình để
   * nhịp mỗi phút không gọi lại Zoom cho meeting không bao giờ có passcode; khởi động lại thì hỏi lại một lần.
   */
  readonly passcodeAskAgainAt?: Map<string, number>;
}

/** Số buổi tối đa mỗi nhịp job bù passcode, và thời gian chờ trước khi hỏi lại meeting Zoom không có passcode. */
const PASSCODE_BACKFILL_BATCH = 20;
const PASSCODE_ABSENT_RECHECK_MS = 60 * 60 * 1000;

export interface ZoomMeetingSyncSummary {
  created: number;
  updated: number;
  failed: number;
  /** Số buổi đã bù passcode từ Zoom trong nhịp. */
  passcodesFilled: number;
  /** Zoom báo 429: nhịp dừng ở buổi đó; cron nghỉ tới thời điểm này. */
  pausedUntil: Date | undefined;
}

/** Ghi DB lỗi sau khi Zoom đã trả về; mã lỗi cố định, không mang thông báo của driver. */
class ZoomSyncStorageError extends Error {
  constructor() {
    super("zoom sync: không ghi được kết quả vào DB");
    this.name = "ZoomSyncStorageError";
  }
}

export function errorCodeOf(error: unknown): string {
  if (error instanceof ZoomApiError) return error.toErrorCode();
  if (error instanceof ZoomSyncStorageError) return "internal:db_write";
  return "internal:unknown";
}

/** Lỗi không thử lại được ngay (terminal) chờ trọn trần backoff: cấu hình/quyền có thể được sửa sau. */
export function nextAttemptFor(error: unknown, attempts: number, retry: RetryPolicy): Date {
  if (error instanceof ZoomApiError && error.kind === "rate_limited" && error.retryAfterSeconds !== undefined) {
    return new Date(Date.now() + error.retryAfterSeconds * 1000);
  }
  if (classifyError(error) === "terminal") return new Date(Date.now() + retry.maxMs);
  return computeNextAttempt(retry, attempts);
}

export async function syncDueZoomMeetings(deps: ZoomMeetingSyncDeps): Promise<ZoomMeetingSyncSummary> {
  const summary: ZoomMeetingSyncSummary = { created: 0, updated: 0, failed: 0, passcodesFilled: 0, pausedUntil: undefined };
  const due = await withTransaction(deps.pool, (client) => findDueZoomSessions(client, deps.batchSize, deps.at));

  for (const session of due) {
    try {
      if (session.meetingId === null) {
        const recorded = await createMeetingFor(deps, session);
        if (recorded) summary.created += 1;
      } else {
        await updateMeetingFor(deps, session, session.meetingId);
        summary.updated += 1;
      }
    } catch (error) {
      summary.failed += 1;
      const attempts = session.attempts + 1;
      const nextAt = nextAttemptFor(error, attempts, deps.retry);
      const errorCode = errorCodeOf(error);
      await withTransaction(deps.pool, (client) => recordSyncFailure(client, { sessionId: session.sessionId, errorCode, nextAt }));
      deps.logger.warn(
        { job: "zoom_meeting_sync", sessionId: session.sessionId, errorCode, attempts, nextAt: nextAt.toISOString() },
        "zoom meeting sync: đồng bộ buổi lỗi — thử lại theo backoff.",
      );
      if (error instanceof ZoomApiError && error.kind === "rate_limited") {
        summary.pausedUntil = nextAt;
        break;
      }
    }
  }
  if (summary.pausedUntil === undefined) await backfillPasscodes(deps, summary);
  return summary;
}

/**
 * Bù `meeting_passcode` cho buổi job đã tạo meeting từ trước khi job lưu passcode: đọc lại meeting từ Zoom rồi ghi.
 * Chạy SAU vòng tạo/đẩy giờ và HOÀN TOÀN tách khỏi trạng thái đồng bộ meeting: mọi lỗi (đọc DB, Zoom, ghi DB, thiếu quyền)
 * chỉ để lại một dòng log cảnh báo với mã cố định và backoff trong bộ nhớ (`passcodeAskAgainAt`); KHÔNG ghi
 * `zoom_sync_attempts`/`zoom_sync_next_at`/`zoom_sync_last_error_code`, KHÔNG cộng `failed`, KHÔNG đặt `pausedUntil`.
 * Bù lỗi nên không làm trễ việc đẩy giờ của buổi bị dời và không làm Kuma của job đỏ.
 */
async function backfillPasscodes(deps: ZoomMeetingSyncDeps, summary: ZoomMeetingSyncSummary): Promise<void> {
  const askAgainAt = deps.passcodeAskAgainAt ?? new Map<string, number>();
  const nowMs = (): number => deps.at?.getTime() ?? Date.now();
  let pending: PasscodeBackfillSession[];
  try {
    pending = (
      await withTransaction(deps.pool, (client) => findSessionsMissingPasscode(client, PASSCODE_BACKFILL_BATCH, deps.at))
    ).filter((session) => (askAgainAt.get(session.sessionId) ?? 0) <= nowMs());
  } catch (error) {
    deps.logger.warn(
      { job: "zoom_meeting_sync", errorCode: errorCodeOf(new ZoomSyncStorageError()), cause: error instanceof Error ? error.name : "unknown" },
      "zoom meeting sync: không chọn được buổi thiếu passcode.",
    );
    return;
  }

  for (const session of pending) {
    try {
      const meeting = await deps.zoom.getMeeting(session.meetingId);
      if (meeting.password === undefined || meeting.password === "") {
        askAgainAt.set(session.sessionId, nowMs() + PASSCODE_ABSENT_RECHECK_MS);
        continue;
      }
      const passcode = meeting.password;
      let written: boolean;
      try {
        written = await withTransaction(deps.pool, (client) =>
          recordMeetingPasscode(client, { sessionId: session.sessionId, meetingId: session.meetingId, passcode }),
        );
      } catch {
        throw new ZoomSyncStorageError();
      }
      if (written) summary.passcodesFilled += 1;
    } catch (error) {
      const nextAt = nextAttemptFor(error, 1, deps.retry);
      askAgainAt.set(session.sessionId, nextAt.getTime());
      deps.logger.warn(
        { job: "zoom_meeting_sync", sessionId: session.sessionId, errorCode: errorCodeOf(error), nextAt: nextAt.toISOString() },
        "zoom meeting sync: bù passcode lỗi — thử lại sau theo backoff trong bộ nhớ.",
      );
      if (error instanceof ZoomApiError && error.kind === "rate_limited") return;
    }
  }
}

async function createMeetingFor(deps: ZoomMeetingSyncDeps, session: DueZoomSession): Promise<boolean> {
  const meeting = await deps.zoom.createMeeting(deps.hostUserId, {
    topic: session.topic,
    startTime: session.sessionDate,
    durationMinutes: session.durationMinutes,
  });

  let recorded: boolean;
  try {
    recorded = await withTransaction(deps.pool, (client) =>
      recordMeetingCreated(client, {
        sessionId: session.sessionId,
        meetingId: meeting.id,
        syncedSequence: session.calendarSequence,
      }),
    );
  } catch {
    await discardOrphanMeeting(deps, session, meeting.id);
    throw new ZoomSyncStorageError();
  }
  if (!recorded) {
    await discardOrphanMeeting(deps, session, meeting.id);
    deps.logger.warn(
      { job: "zoom_meeting_sync", sessionId: session.sessionId, reason: "no_longer_eligible" },
      "zoom meeting sync: buổi không còn đủ điều kiện lúc ghi (đã có meeting, lớp tắt zoom_auto hoặc buổi không còn scheduled) — đã xoá meeting vừa tạo.",
    );
  }
  if (recorded && meeting.password !== undefined && meeting.password !== "") {
    await recordPasscodeBestEffort(deps, session, meeting.id, meeting.password);
  }
  return recorded;
}

/**
 * Passcode đi kèm meeting vừa tạo, ghi ở giao dịch riêng SAU khi `meeting_id` đã commit: ghi lỗi (vd. quyền cột chưa áp)
 * không được làm mất meeting vừa tạo. Buổi vẫn thiếu passcode thì job bù passcode đọc lại từ Zoom ở nhịp sau.
 */
async function recordPasscodeBestEffort(deps: ZoomMeetingSyncDeps, session: DueZoomSession, meetingId: string, passcode: string): Promise<void> {
  try {
    await withTransaction(deps.pool, (client) => recordMeetingPasscode(client, { sessionId: session.sessionId, meetingId, passcode }));
  } catch (error) {
    deps.logger.warn(
      { job: "zoom_meeting_sync", sessionId: session.sessionId, errorCode: errorCodeOf(new ZoomSyncStorageError()), cause: error instanceof Error ? error.name : "unknown" },
      "zoom meeting sync: chưa ghi được passcode của meeting vừa tạo — job bù passcode sẽ thử lại.",
    );
  }
}

async function updateMeetingFor(deps: ZoomMeetingSyncDeps, session: DueZoomSession, meetingId: string): Promise<void> {
  await deps.zoom.updateMeeting(meetingId, {
    startTime: session.sessionDate,
    durationMinutes: session.durationMinutes,
  });
  try {
    await withTransaction(deps.pool, (client) =>
      recordMeetingUpdated(client, { sessionId: session.sessionId, meetingId, syncedSequence: session.calendarSequence }),
    );
  } catch {
    throw new ZoomSyncStorageError();
  }
}

/**
 * Meeting đã tạo trên Zoom mà DB không giữ được ⇒ xoá ngay để lần sau không sinh meeting thứ hai cho
 * cùng buổi. Xoá lỗi thì log id meeting (số, không phải chữ của Zoom) để dọn tay.
 */
async function discardOrphanMeeting(deps: ZoomMeetingSyncDeps, session: DueZoomSession, meetingId: string): Promise<void> {
  try {
    await deps.zoom.deleteMeeting(meetingId);
  } catch (error) {
    deps.logger.error(
      { job: "zoom_meeting_sync", sessionId: session.sessionId, orphanMeetingId: meetingId, errorCode: errorCodeOf(error) },
      "zoom meeting sync: không xoá được meeting mồ côi — cần xoá tay trên Zoom.",
    );
  }
}
