// Chọn các PHẦN của bản ghi một buổi từ các file MP4 đã chép sang R2. Worker (ghi `cohort_sessions.recording_r2_key`)
// và API (trả danh sách phần cho trình phát) dùng chung hàm này để không lệch nhau.
//
// Một buổi có thể có nhiều phần: mỗi lượt họp (`meeting_uuid`) và trong một lượt, mỗi đoạn ghi (dừng rồi ghi lại cho ra
// `recording_start` khác, xem `recordingPartKeyResolver`) là một phần. Trong mỗi phần, Zoom cho nhiều bản MP4 theo `recording_type`; chỉ giữ MỘT bản
// theo thứ tự ưu tiên dưới đây.
//
// Khoá R2 trong thư mục file riêng (`rieng/`: tiếng từng người, chat...) không bao giờ được chọn, dù người gọi đưa vào: đây là
// lớp chặn cuối để học viên không thể nghe giọng riêng của người khác, ngoài việc các file đó nằm ở bảng khác.

import { isRiengKey } from "./zoom-recording-rieng";

/** Thứ tự ưu tiên `recording_type` của MP4: đứng trước thì thắng; loại không có trong danh sách xếp sau cùng. */
export const MP4_RECORDING_TYPE_PRIORITY: readonly string[] = [
  "shared_screen_with_speaker_view",
  "shared_screen_with_gallery_view",
  "speaker_view",
  "active_speaker",
  "gallery_view",
  "shared_screen",
];

/**
 * `recording_type` Zoom khai, chuẩn về dạng lưu được (`^[a-z0-9_]{1,64}$`, CHECK của 064/080). Zoom thêm hậu tố
 * `(CC)` khi bản có phụ đề đốt sẵn, vd `shared_screen_with_speaker_view(CC)`: bỏ hậu tố để giữ đúng loại.
 * Giá trị khác dạng trên ⇒ `null`.
 */
export function normalizeRecordingType(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const type = value.trim().replace(/\s*\(cc\)$/i, "");
  return /^[a-z0-9_]{1,64}$/.test(type) ? type : null;
}

/** Hai mốc `recording_start` cùng lượt họp cách nhau không quá chừng này thì là cùng một đoạn ghi. */
export const RECORDING_SEGMENT_GAP_MS = 60_000;

/** Khoá phần: lượt họp + mốc bắt đầu của đoạn ghi (rỗng khi cả lượt họp không có mốc nào). */
export function recordingPartKey(meetingUuid: string, segmentStart: Date | null): string {
  return `${meetingUuid}#${segmentStart === null ? "" : segmentStart.toISOString()}`;
}

/**
 * Hàm gán khoá phần cho file của buổi. Trong một lượt họp, mốc xếp tăng dần; mốc cách mốc mở đầu đoạn đang xét quá
 * `RECORDING_SEGMENT_GAP_MS` thì mở đoạn mới (dừng ghi rồi ghi lại). File không có mốc thuộc đoạn sớm nhất của lượt họp.
 */
export function recordingPartKeyResolver(
  files: readonly { readonly meetingUuid: string; readonly recordingStart: Date | null }[],
): (meetingUuid: string, recordingStart: Date | null) => string {
  const startsByMeeting = new Map<string, number[]>();
  for (const file of files) {
    if (file.recordingStart === null) continue;
    const list = startsByMeeting.get(file.meetingUuid) ?? [];
    list.push(file.recordingStart.getTime());
    startsByMeeting.set(file.meetingUuid, list);
  }
  const segmentsByMeeting = new Map<string, number[]>();
  for (const [meetingUuid, starts] of startsByMeeting) {
    const segments: number[] = [];
    for (const start of [...starts].sort((x, y) => x - y)) {
      if (segments.length === 0 || start - segments[segments.length - 1]! > RECORDING_SEGMENT_GAP_MS) segments.push(start);
    }
    segmentsByMeeting.set(meetingUuid, segments);
  }
  return (meetingUuid, recordingStart) => {
    const segments = segmentsByMeeting.get(meetingUuid);
    if (!segments || segments.length === 0) return recordingPartKey(meetingUuid, null);
    if (recordingStart === null) return recordingPartKey(meetingUuid, new Date(segments[0]!));
    const time = recordingStart.getTime();
    let chosen = segments[0]!;
    for (const segment of segments) if (segment <= time) chosen = segment;
    return recordingPartKey(meetingUuid, new Date(chosen));
  };
}

export interface RecordingFileCandidate {
  readonly id: string;
  readonly meetingUuid: string;
  readonly recordingType: string | null;
  readonly recordingStart: Date | null;
  readonly r2Key: string;
}

export interface RecordingPart {
  /** 1, 2, ... theo mốc bắt đầu của từng đoạn ghi (mọi lượt họp xếp chung). */
  readonly part: number;
  readonly meetingUuid: string;
  /** Khoá đoạn ghi của phần (`recordingPartKeyResolver`): gom M4A/VTT cùng đoạn với bản MP4 này. */
  readonly partKey: string;
  readonly r2Key: string;
}

function rank(recordingType: string | null): number {
  const index = recordingType === null ? -1 : MP4_RECORDING_TYPE_PRIORITY.indexOf(recordingType);
  return index === -1 ? MP4_RECORDING_TYPE_PRIORITY.length : index;
}

function startMs(file: RecordingFileCandidate): number {
  return file.recordingStart === null ? Number.POSITIVE_INFINITY : file.recordingStart.getTime();
}

function compareIds(a: string, b: string): number {
  return a.length === b.length ? (a < b ? -1 : a > b ? 1 : 0) : a.length - b.length;
}

/** Cùng một phần: loại ưu tiên trước, rồi file bắt đầu sớm hơn, rồi `id` nhỏ hơn. */
function compareWithinPart(a: RecordingFileCandidate, b: RecordingFileCandidate): number {
  return rank(a.recordingType) - rank(b.recordingType) || startMs(a) - startMs(b) || compareIds(a.id, b.id);
}

/**
 * Mỗi đoạn ghi (`recordingPartKeyResolver`) một phần, lấy bản ưu tiên nhất của nó; các phần xếp theo mốc
 * `recording_start` (không có mốc thì xếp sau cùng), hoà thì theo `id` nhỏ nhất.
 */
export function selectRecordingParts(files: readonly RecordingFileCandidate[]): RecordingPart[] {
  const byPart = new Map<string, RecordingFileCandidate[]>();
  const usable = files.filter((file) => !isRiengKey(file.r2Key));
  const keyOf = recordingPartKeyResolver(usable);
  for (const file of usable) {
    const key = keyOf(file.meetingUuid, file.recordingStart);
    const group = byPart.get(key);
    if (group) group.push(file);
    else byPart.set(key, [file]);
  }
  const groups = [...byPart.entries()].map(([partKey, group]) => ({
    partKey,
    meetingUuid: group[0]!.meetingUuid,
    best: [...group].sort(compareWithinPart)[0]!,
    earliestStart: Math.min(...group.map(startMs)),
    smallestId: group.map((f) => f.id).sort(compareIds)[0]!,
  }));
  groups.sort((a, b) => {
    if (a.earliestStart !== b.earliestStart) return a.earliestStart < b.earliestStart ? -1 : 1;
    return compareIds(a.smallestId, b.smallestId);
  });
  return groups.map((group, index) => ({ part: index + 1, meetingUuid: group.meetingUuid, partKey: group.partKey, r2Key: group.best.r2Key }));
}
