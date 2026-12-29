// Áp MỘT event Zoom thô vào dữ liệu LMS, trong transaction của event (do cron mở).
//
// Payload là dữ liệu bên ngoài: mọi trường đọc qua zod, trường nào thiếu/sai kiểu ⇒ `ZoomPayloadError`
// (lỗi cuối: thử lại không sửa được payload). Không nơi nào trong file này log hay ném chữ của Zoom — kết quả
// chỉ là enum `ZoomApplyOutcome`.
//
// Định danh người tham gia: `participant_uuid` (thiếu thì `user_id`) chỉ để ghép `left` với `joined`. Ghi danh
// chỉ đến từ `registrant_id`; không có hoặc không khớp thì `enrollment_id` NULL (unmatched).

import { normalizeRecordingType, riengLoaiOfRecordingFile, riengTenHienThi } from "@hnca/shared";
import { z } from "zod";
import type { PoolClient } from "pg";
import {
  applyMeetingEnded,
  applyMeetingStarted,
  closeLatestOpenInterval,
  findEnrollmentByRegistrant,
  insertRecordingFile,
  insertRiengFile,
  insertWebhookInterval,
  isVideoMeeting,
  lockSessionByMeetingId,
  type ZoomApplyOutcome,
  type ZoomEventRow,
} from "./zoom-webhook.repository.js";

export class ZoomPayloadError extends Error {
  constructor() {
    super("zoom webhook payload is malformed");
    this.name = "ZoomPayloadError";
  }
}

/**
 * Event hợp lệ về cấu trúc nhưng thiếu trường mà hợp đồng bắt buộc (`meeting.started` thiếu `uuid` /
 * `start_time`, `meeting.ended` thiếu `end_time`). KHÔNG được ghi gì và KHÔNG được coi là đã xử lý: cron ghi
 * `invalid_payload`, tăng số lần thử và đẩy lần thử kế tiếp tới trần backoff để staff thấy; payload thô còn
 * nguyên tới hết hạn dọn.
 */
export class ZoomIncompleteEventError extends Error {
  constructor() {
    super("zoom webhook event is missing a required field");
    this.name = "ZoomIncompleteEventError";
  }
}

/** Zoom gửi id số lẫn chuỗi tuỳ event; luôn so sánh dạng chuỗi. */
const idSchema = z.union([z.string().min(1), z.number().int()]).transform(String);
const optionalString = z.string().min(1).optional().nullable();
const isoDate = z.string().datetime({ offset: true }).transform((value) => new Date(value));

const meetingObjectSchema = z
  .object({
    id: idSchema,
    uuid: z.unknown().optional(),
    start_time: z.unknown().optional(),
    end_time: z.unknown().optional(),
  })
  .passthrough();

const participantSchema = z
  .object({
    user_id: optionalString,
    participant_uuid: optionalString,
    registrant_id: optionalString,
    user_name: z.string().optional().nullable(),
    join_time: isoDate.optional(),
    leave_time: isoDate.optional(),
  })
  .passthrough();

const recordingFileSchema = z
  .object({ id: idSchema, file_type: z.string().optional().nullable() })
  .passthrough();

const envelopeSchema = z.object({
  payload: z.object({ object: z.record(z.string(), z.unknown()) }).passthrough(),
});

const DISPLAY_NAME_MAX = 200;

/** Chuỗi không rỗng, hoặc `null` (thiếu / rỗng / sai kiểu). */
function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** Số byte nguyên không âm, hoặc `null`. */
function byteCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Đuôi file chữ thường, tối đa 8 ký tự chữ-số, hoặc `null`. */
function cleanExtension(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/^\./, "").toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(cleaned) ? cleaned : null;
}

/** Mốc giờ ISO 8601 có offset, hoặc `null` (thiếu / rỗng / không parse được). */
function isoTime(value: unknown): Date | null {
  const parsed = isoDate.safeParse(value);
  return parsed.success && !Number.isNaN(parsed.data.getTime()) ? parsed.data : null;
}

/**
 * `file_type` Zoom của file cần chép về bảng chung `zoom_recording_files` (học viên xem được MP4). `TRANSCRIPT` là phụ đề có
 * tên người nói, `CC` là phụ đề chạy theo lời nói (không có tên người nói). TIMELINE, CHAT, SUMMARY và tiếng từng người
 * (`participant_audio_files`) đi vào bảng riêng `zoom_recording_rieng`, chỉ nhân sự được tải; loại khác bỏ qua.
 */
const RECORDING_FILE_TYPES = new Set(["MP4", "M4A", "TRANSCRIPT", "CC"]);

/** Một dòng của `participant_audio_files`; trường nào sai kiểu thì coi như thiếu, không làm hỏng event. */
const participantAudioSchema = z.object({ id: idSchema }).passthrough();

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ZoomPayloadError();
  return parsed.data;
}

export async function processZoomEvent(client: PoolClient, event: ZoomEventRow): Promise<ZoomApplyOutcome> {
  const handler = HANDLERS[event.eventType];
  if (!handler) return "ignored_event";

  const { payload } = parse(envelopeSchema, event.payload);
  const object = payload.object;
  const meeting = parse(meetingObjectSchema, object);

  const lookup = await lockSessionByMeetingId(client, meeting.id);
  if (lookup.kind === "none") return "no_session";
  if (lookup.kind === "ambiguous") return "ambiguous_session";
  return handler(client, { sessionId: lookup.session.id, event, meeting, object });
}

interface HandlerContext {
  readonly sessionId: string;
  readonly event: ZoomEventRow;
  readonly meeting: z.infer<typeof meetingObjectSchema>;
  readonly object: Record<string, unknown>;
}

type Handler = (client: PoolClient, context: HandlerContext) => Promise<ZoomApplyOutcome>;

/**
 * Xếp hàng một dòng `pending` mỗi file cần chép; `ON CONFLICT` ở repository giữ gửi lại event không nhân dòng. File chung
 * (MP4, M4A, TRANSCRIPT, CC) vào `zoom_recording_files`; file riêng (tiếng từng người, timeline, chat, tóm tắt AI) vào
 * `zoom_recording_rieng`.
 */
async function queueRecordingFiles(client: PoolClient, { sessionId, meeting, object }: HandlerContext): Promise<ZoomApplyOutcome> {
  const meetingUuid = nonEmptyString(meeting.uuid);
  if (!meetingUuid) throw new ZoomPayloadError();
  // Lượt họp đã nhập làm bài video: file của nó do API xếp theo bài; không tạo dòng buổi học trùng meeting_uuid.
  if (await isVideoMeeting(client, meetingUuid)) return "video_meeting";
  const files = parse(z.array(recordingFileSchema), object.recording_files ?? []);
  let queued = 0;
  for (const file of files) {
    const fileType = file.file_type?.toUpperCase();
    if (!fileType) continue;
    if (RECORDING_FILE_TYPES.has(fileType)) {
      await insertRecordingFile(client, { sessionId, meetingUuid, zoomFileId: file.id, fileType });
      queued += 1;
      continue;
    }
    const recordingType = normalizeRecordingType(file.recording_type);
    const loai = riengLoaiOfRecordingFile(fileType, recordingType);
    if (loai === null) continue;
    await insertRiengFile(client, {
      sessionId,
      meetingUuid,
      zoomFileId: file.id,
      loai,
      recordingType,
      tenHienThi: null,
      fileExtension: cleanExtension(file.file_extension),
      fileSize: byteCount(file.file_size),
      recordingStart: isoTime(file.recording_start),
      recordingEnd: isoTime(file.recording_end),
    });
    queued += 1;
  }
  // Tiếng riêng từng người: danh sách thiếu hay sai kiểu thì bỏ qua, không làm hỏng việc xếp hàng các file chung ở trên.
  const audioList = Array.isArray(object.participant_audio_files) ? object.participant_audio_files : [];
  for (const entry of audioList) {
    const parsed = participantAudioSchema.safeParse(entry);
    if (!parsed.success) continue;
    const audio = parsed.data as Record<string, unknown> & { id: string };
    await insertRiengFile(client, {
      sessionId,
      meetingUuid,
      zoomFileId: audio.id,
      loai: "tieng_rieng",
      recordingType: null,
      tenHienThi: riengTenHienThi(audio.file_name),
      fileExtension: cleanExtension(audio.file_extension),
      fileSize: byteCount(audio.file_size),
      recordingStart: isoTime(audio.recording_start),
      recordingEnd: isoTime(audio.recording_end),
    });
    queued += 1;
  }
  return queued > 0 ? "applied" : "no_recording_files";
}

const HANDLERS: Record<string, Handler | undefined> = {
  "meeting.started": async (client, { sessionId, meeting }) => {
    const meetingUuid = nonEmptyString(meeting.uuid);
    const startedAt = isoTime(meeting.start_time);
    if (!meetingUuid || !startedAt) throw new ZoomIncompleteEventError();
    await applyMeetingStarted(client, sessionId, { meetingUuid, startedAt });
    return "applied";
  },

  "meeting.ended": async (client, { sessionId, meeting }) => {
    const endedAt = isoTime(meeting.end_time);
    if (!endedAt) throw new ZoomIncompleteEventError();
    await applyMeetingEnded(client, sessionId, { endedAt });
    return "applied";
  },

  "meeting.participant_joined": async (client, { sessionId, event, meeting, object }) => {
    const participant = parse(participantSchema, object.participant);
    const participantKey = participant.participant_uuid ?? participant.user_id;
    const joinAt = participant.join_time ?? event.eventTs;
    const meetingUuid = nonEmptyString(meeting.uuid);
    if (!meetingUuid || !participantKey || !joinAt) throw new ZoomPayloadError();

    const registrantId = participant.registrant_id ?? null;
    const enrollmentId = registrantId ? await findEnrollmentByRegistrant(client, sessionId, registrantId) : null;
    await insertWebhookInterval(client, {
      sessionId,
      meetingUuid,
      enrollmentId,
      registrantId,
      participantKey,
      displayName: participant.user_name?.slice(0, DISPLAY_NAME_MAX) || null,
      joinAt,
    });
    return "applied";
  },

  "meeting.participant_left": async (client, { sessionId, event, meeting, object }) => {
    const participant = parse(participantSchema, object.participant);
    const participantKey = participant.participant_uuid ?? participant.user_id;
    const leaveAt = participant.leave_time ?? event.eventTs;
    const meetingUuid = nonEmptyString(meeting.uuid);
    if (!meetingUuid || !participantKey || !leaveAt) throw new ZoomPayloadError();

    const closed = await closeLatestOpenInterval(client, { sessionId, meetingUuid, participantKey, leaveAt });
    return closed ? "applied" : "no_open_interval";
  },

  "recording.completed": queueRecordingFiles,

  // Zoom gửi TRANSCRIPT sau `recording.completed`, trong một event riêng cùng dạng `payload.object.recording_files`.
  "recording.transcript_completed": queueRecordingFiles,
};
