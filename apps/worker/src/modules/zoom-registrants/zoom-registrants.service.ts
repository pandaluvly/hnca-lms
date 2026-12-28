import { MAX_REGISTRANTS_PER_CALL, ZoomApiError, type ZoomClient } from "@hnca/zoom-client";
import type { Pool, PoolClient } from "pg";
import type { Logger } from "pino";
import type { RetryPolicy } from "../../config/constants.js";
import { withTransaction } from "../../db/tx.js";
import { computeNextAttempt } from "../../runtime/retry.js";
import { errorCodeOf as meetingErrorCodeOf, nextAttemptFor } from "../zoom-meetings/zoom-meetings.service.js";
import {
  findApproveWork,
  findCancelWork,
  findCreateWork,
  reconcileRegistrantRows,
  recordRegistrantFailure,
  recordRegistrantsApproved,
  recordRegistrantsCancelled,
  recordRegistrantsCreated,
  type CreatedRegistrant,
  type CreateWork,
  type StatusWork,
} from "./zoom-registrants.repository.js";

export type ZoomRegistrantGateway = Pick<ZoomClient, "addRegistrants" | "updateRegistrantStatus">;

/** Số người tối đa mỗi lời gọi Zoom. */
const BATCH_SIZE = MAX_REGISTRANTS_PER_CALL;

/** Chờ mặc định khi Zoom báo 429 mà không kèm `Retry-After`. */
const DEFAULT_RATE_LIMIT_PAUSE_SECONDS = 60;

/**
 * Mã lỗi Zoom nói về CẢ meeting chứ không về từng người (lô nào cũng sẽ lỗi như nhau): 3001 meeting không
 * tồn tại, 3038 meeting đã qua, 303 meeting không phải loại 2. Gặp thì không tách đôi lô để tìm người lỗi.
 */
const MEETING_LEVEL_ZOOM_CODES: ReadonlySet<number> = new Set([3001, 3038, 303]);

export interface ZoomRegistrantSyncDeps {
  readonly pool: Pool;
  readonly zoom: ZoomRegistrantGateway;
  readonly logger: Logger;
  /** Trần số lời gọi Zoom của một nhịp; việc còn lại sang nhịp sau. */
  readonly maxCallsPerTick: number;
  readonly retry: RetryPolicy;
  /** Chỉ để test cố định "bây giờ" cho các truy vấn chọn việc. */
  readonly at?: Date;
}

export interface ZoomRegistrantSyncSummary {
  seeded: number;
  cancelledLocal: number;
  queuedForCancel: number;
  requeued: number;
  /** Registrant Zoom vừa tạo. */
  created: number;
  /** Registrant Zoom vừa huỷ. */
  cancelled: number;
  /** Registrant Zoom vừa duyệt lại. */
  approved: number;
  /** Dòng bị ghi nhận một lần lỗi (backoff đã đặt). */
  failed: number;
  /** Số lời gọi tới Zoom trong nhịp. */
  calls: number;
  /** Zoom báo 429: nhịp dừng ở đó; cron nghỉ tới thời điểm này. */
  pausedUntil: Date | undefined;
}

/** Ghi DB lỗi sau khi Zoom đã trả về; mã lỗi cố định, không mang thông báo của driver. */
class RegistrantStorageError extends Error {
  constructor() {
    super("zoom registrants: không ghi được kết quả vào DB");
    this.name = "RegistrantStorageError";
  }
}

function errorCodeOf(error: unknown): string {
  return error instanceof RegistrantStorageError ? "internal:db_write" : meetingErrorCodeOf(error);
}

interface WorkRow {
  readonly rowId: string;
  readonly meetingId: string;
  readonly attempts: number;
}

interface RunState {
  readonly deps: ZoomRegistrantSyncDeps;
  readonly summary: ZoomRegistrantSyncSummary;
  callsLeft: number;
  halted: boolean;
  /** Meeting đã bị Zoom từ chối ở cấp meeting trong nhịp này: các lô còn lại của nó không gọi nữa. */
  readonly deadMeetings: Map<string, ZoomApiError>;
}

interface ChunkIo<W extends WorkRow> {
  /** Gọi Zoom rồi ghi kết quả. Lỗi Zoom ném nguyên `ZoomApiError`; lỗi ghi DB ném `RegistrantStorageError`. */
  readonly call: (items: W[]) => Promise<void>;
  /** Dòng chờ tạo bị Zoom từ chối terminal chuyển `pending` → `failed`. */
  readonly markFailed: boolean;
  /** Meeting không còn (404): không còn registrant nào để thao tác, ghi lô là xong. */
  readonly onMeetingGone?: (items: W[]) => Promise<void>;
}

export async function syncZoomRegistrants(deps: ZoomRegistrantSyncDeps): Promise<ZoomRegistrantSyncSummary> {
  const counts = await withTransaction(deps.pool, (client) => reconcileRegistrantRows(client, deps.at));
  const summary: ZoomRegistrantSyncSummary = {
    ...counts,
    created: 0,
    cancelled: 0,
    approved: 0,
    failed: 0,
    calls: 0,
    pausedUntil: undefined,
  };
  const run: RunState = { deps, summary, callsLeft: deps.maxCallsPerTick, halted: false, deadMeetings: new Map() };

  // Thu hồi quyền vào phòng trước, rồi mới cấp thêm.
  const markCancelled = async (batch: StatusWork[]) => {
    await store(deps.pool, (client) => recordRegistrantsCancelled(client, batch.map((b) => b.rowId)));
    summary.cancelled += batch.length;
  };
  await runPhase(run, (client, limit) => findCancelWork(client, limit, deps.at), () => ({
    markFailed: false,
    call: async (batch: StatusWork[]) => {
      await deps.zoom.updateRegistrantStatus(batch[0]!.meetingId, "cancel", batch.map(toRef));
      await markCancelled(batch);
    },
    onMeetingGone: markCancelled,
  }));
  await runPhase(run, (client, limit) => findApproveWork(client, limit, deps.at), () => ({
    markFailed: false,
    call: async (batch: StatusWork[]) => {
      await deps.zoom.updateRegistrantStatus(batch[0]!.meetingId, "approve", batch.map(toRef));
      await store(deps.pool, (client) => recordRegistrantsApproved(client, batch.map((b) => b.rowId)));
      summary.approved += batch.length;
    },
  }));
  await runPhase(run, (client, limit) => findCreateWork(client, limit, deps.at), () => ({
    markFailed: true,
    call: (batch: CreateWork[]) => createBatch(run, batch),
  }));
  return summary;
}

const toRef = (work: StatusWork) => ({ id: work.registrantId, email: work.email });

const normalizeEmail = (email: string) => email.trim().toLowerCase();

async function store<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  try {
    return await withTransaction(pool, fn);
  } catch {
    throw new RegistrantStorageError();
  }
}

/**
 * Tạo registrant cho một lô. Zoom trả về danh sách người đã tạo; khớp với dòng của lô theo email chỉ để ghép
 * phản hồi với đúng dòng vừa gửi. Người không có trong phản hồi giữ nguyên `pending` và chờ backoff.
 */
async function createBatch(run: RunState, batch: CreateWork[]): Promise<void> {
  const { deps, summary } = run;
  const returned = await deps.zoom.addRegistrants(
    batch[0]!.meetingId,
    batch.map((b) => ({ email: b.email, firstName: b.firstName, lastName: b.lastName })),
  );
  const byEmail = new Map(returned.map((r) => [normalizeEmail(r.email), r]));
  const created: CreatedRegistrant[] = [];
  const missing: CreateWork[] = [];
  for (const work of batch) {
    const match = byEmail.get(normalizeEmail(work.email));
    if (match) created.push({ rowId: work.rowId, registrantId: match.registrantId, joinUrl: match.joinUrl });
    else missing.push(work);
  }
  await store(deps.pool, (client) => recordRegistrantsCreated(client, created));
  summary.created += created.length;
  if (missing.length > 0) {
    const attempts = Math.max(...missing.map((m) => m.attempts)) + 1;
    await failRows(run, missing, "transient:not_in_response", computeNextAttempt(deps.retry, attempts), false);
  }
}

async function runPhase<W extends WorkRow>(
  run: RunState,
  find: (client: PoolClient, limit: number) => Promise<W[]>,
  ioFor: (items: W[]) => ChunkIo<W>,
): Promise<void> {
  if (run.halted || run.callsLeft <= 0) return;
  const work = await withTransaction(run.deps.pool, (client) => find(client, run.callsLeft * BATCH_SIZE));
  for (const chunk of chunkByMeeting(work)) {
    if (run.halted) return;
    await processChunk(run, chunk, ioFor(chunk));
  }
}

async function processChunk<W extends WorkRow>(run: RunState, items: W[], io: ChunkIo<W>): Promise<void> {
  const meetingId = items[0]!.meetingId;
  const dead = run.deadMeetings.get(meetingId);
  if (dead) {
    await handleMeetingLevel(run, items, io, dead);
    return;
  }
  if (run.halted || run.callsLeft <= 0) return;
  run.callsLeft -= 1;
  run.summary.calls += 1;
  try {
    await io.call(items);
  } catch (error) {
    await handleFailure(run, items, io, error);
  }
}

async function handleFailure<W extends WorkRow>(run: RunState, items: W[], io: ChunkIo<W>, error: unknown): Promise<void> {
  const { deps } = run;
  if (error instanceof ZoomApiError && error.kind === "rate_limited") {
    const seconds = error.retryAfterSeconds ?? DEFAULT_RATE_LIMIT_PAUSE_SECONDS;
    run.halted = true;
    run.summary.pausedUntil = new Date(Date.now() + seconds * 1000);
    deps.logger.warn({ job: "zoom_registrant_sync", pauseSeconds: seconds }, "zoom registrant sync: Zoom báo 429 — dừng nhịp, các dòng giữ nguyên.");
    return;
  }
  if (error instanceof ZoomApiError && isMeetingLevel(error)) {
    run.deadMeetings.set(items[0]!.meetingId, error);
    await handleMeetingLevel(run, items, io, error);
    return;
  }
  if (error instanceof ZoomApiError && error.kind === "terminal" && error.status === 400 && items.length > 1) {
    // Một người trong lô làm cả lô bị từ chối (email sai định dạng…): tách đôi để cô lập, người còn lại vẫn được xử lý.
    const middle = Math.ceil(items.length / 2);
    for (const half of [items.slice(0, middle), items.slice(middle)]) {
      if (run.halted) return;
      await processChunk(run, half, io);
    }
    return;
  }
  const attempts = Math.max(...items.map((i) => i.attempts)) + 1;
  await failRows(run, items, errorCodeOf(error), nextAttemptFor(error, attempts, deps.retry), error instanceof ZoomApiError && error.kind === "terminal" && io.markFailed);
}

/** Zoom từ chối cả meeting: ghi lỗi cho cả lô, không tách đôi, các lô còn lại của meeting không gọi nữa. */
async function handleMeetingLevel<W extends WorkRow>(run: RunState, items: W[], io: ChunkIo<W>, error: ZoomApiError): Promise<void> {
  if (error.status === 404 && io.onMeetingGone) {
    await io.onMeetingGone(items);
    return;
  }
  const attempts = Math.max(...items.map((i) => i.attempts)) + 1;
  await failRows(run, items, error.toErrorCode(), nextAttemptFor(error, attempts, run.deps.retry), io.markFailed);
}

function isMeetingLevel(error: ZoomApiError): boolean {
  if (error.kind !== "terminal") return false;
  return error.status === 404 || (error.zoomCode !== undefined && MEETING_LEVEL_ZOOM_CODES.has(error.zoomCode));
}

async function failRows(run: RunState, rows: readonly WorkRow[], errorCode: string, nextAt: Date, markFailed: boolean): Promise<void> {
  await withTransaction(run.deps.pool, (client) =>
    recordRegistrantFailure(client, { rowIds: rows.map((r) => r.rowId), errorCode, nextAt, markFailed }),
  );
  run.summary.failed += rows.length;
  run.deps.logger.warn(
    { job: "zoom_registrant_sync", meetingId: rows[0]!.meetingId, rows: rows.length, errorCode, nextAt: nextAt.toISOString() },
    "zoom registrant sync: lô lỗi — thử lại theo backoff.",
  );
}

/** Gom theo meeting (giữ thứ tự gặp), mỗi lô tối đa `BATCH_SIZE` người. */
function chunkByMeeting<W extends WorkRow>(work: readonly W[]): W[][] {
  const byMeeting = new Map<string, W[]>();
  for (const item of work) {
    const list = byMeeting.get(item.meetingId);
    if (list) list.push(item);
    else byMeeting.set(item.meetingId, [item]);
  }
  const chunks: W[][] = [];
  for (const list of byMeeting.values()) {
    for (let i = 0; i < list.length; i += BATCH_SIZE) chunks.push(list.slice(i, i + BATCH_SIZE));
  }
  return chunks;
}
