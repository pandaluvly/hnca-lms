import { Readable } from "node:stream";
import { ZoomApiError } from "./errors.js";

const DEFAULT_API_BASE_URL = "https://api.zoom.us/v2";
const DEFAULT_TOKEN_URL = "https://zoom.us/oauth/token";
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const TOKEN_EXPIRY_MARGIN_MS = 5 * 60_000;
const MEETING_TIMEZONE = "Asia/Ho_Chi_Minh";
const DEFAULT_DOWNLOAD_HEADER_TIMEOUT_MS = 60_000;
const DEFAULT_DOWNLOAD_IDLE_TIMEOUT_MS = 60_000;
/** Hạn (giây) của `download_access_token`; đủ cho file nhiều GB chép chậm, Zoom cho tối đa 7 ngày. */
const RECORDING_TOKEN_TTL_SECONDS = 21_600;

export interface ZoomClientConfig {
  readonly accountId: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly fetchFn?: typeof fetch;
  /** Đồng hồ (ms epoch) tiêm được để test hạn token. */
  readonly now?: () => number;
  readonly apiBaseUrl?: string;
  readonly tokenUrl?: string;
  readonly requestTimeoutMs?: number;
  /** Chờ tối đa bao lâu cho tới khi Zoom trả header của lượt tải file bản ghi. */
  readonly downloadHeaderTimeoutMs?: number;
  /** Luồng tải im quá bấy lâu (không nhận thêm byte nào) thì coi là đứt. */
  readonly downloadIdleTimeoutMs?: number;
}

export interface CreateMeetingInput {
  readonly topic: string;
  readonly startTime: Date;
  readonly durationMinutes: number;
}

export interface UpdateMeetingInput {
  readonly topic?: string;
  readonly startTime?: Date;
  readonly durationMinutes?: number;
}

/**
 * Bản đọc lại của meeting. Cố ý KHÔNG có `start_url` (đường vào bằng quyền host). `joinUrl` (link của
 * host/meeting, không phải link riêng của registrant) người gọi không được lưu. `password` là passcode của meeting:
 * worker lưu nó vào `cohort_sessions.meeting_passcode` (học viên thấy sau khi buổi mở); không ghi log.
 */
export interface ZoomMeeting {
  readonly id: string;
  readonly uuid: string;
  readonly topic: string;
  readonly startTime: string | undefined;
  readonly durationMinutes: number | undefined;
  readonly joinUrl: string | undefined;
  readonly password: string | undefined;
}

/** Số trang tối đa đọc cho một meeting; vượt ⇒ coi là phản hồi hỏng thay vì lặp vô hạn. */
const MAX_REPORT_PAGES = 100;
const REPORT_PAGE_SIZE = 300;

/** Zoom nhận tối đa 30 registrant mỗi lời gọi (`batch_registrants` và `registrants/status`). */
export const MAX_REGISTRANTS_PER_CALL = 30;

export interface RegistrantInput {
  readonly email: string;
  readonly firstName: string;
  /** Zoom bắt buộc `last_name` (HTTP 400 mã 300 nếu thiếu). */
  readonly lastName: string;
}

/**
 * Một registrant do Zoom tạo. `joinUrl` là bí mật của riêng người đó: người gọi chỉ được ghi vào kho
 * dữ liệu của chính nó, không log, không trả ra ngoài.
 */
export interface RegisteredRegistrant {
  readonly email: string;
  readonly registrantId: string;
  readonly joinUrl: string;
}

export type RegistrantStatusAction = "approve" | "cancel";

export interface RegistrantRef {
  readonly id: string;
  readonly email: string;
}

/** Một file trong danh sách bản ghi của meeting. `downloadUrl` cần ghép `download_access_token`; không log. */
export interface RecordingFile {
  readonly id: string;
  /** `MP4`, `M4A`, `TRANSCRIPT`, ... (chữ hoa). */
  readonly fileType: string;
  readonly fileSize: number | undefined;
  /** `shared_screen_with_speaker_view`, `audio_only`, ... (chữ thường). */
  readonly recordingType: string | undefined;
  /** Chuỗi ISO 8601 do Zoom trả. */
  readonly recordingStart: string | undefined;
  /** Chuỗi ISO 8601 do Zoom trả. */
  readonly recordingEnd: string | undefined;
  /** `m4a`, `json`, `txt`... (chữ thường, không dấu chấm). */
  readonly fileExtension: string | undefined;
  readonly downloadUrl: string | undefined;
}

/**
 * Tiếng riêng của MỘT người tham gia (`participant_audio_files`). `fileName` là tên hiển thị Zoom của người đó: dữ liệu cá
 * nhân, người gọi không log.
 */
export interface ParticipantAudioFile {
  readonly id: string;
  readonly fileName: string | undefined;
  readonly fileSize: number | undefined;
  /** Chuỗi ISO 8601 do Zoom trả. */
  readonly recordingStart: string | undefined;
  /** Chuỗi ISO 8601 do Zoom trả. */
  readonly recordingEnd: string | undefined;
  /** `m4a`... (chữ thường, không dấu chấm). */
  readonly fileExtension: string | undefined;
  readonly downloadUrl: string | undefined;
}

/**
 * Danh sách file của một meeting kèm token tải. `downloadAccessToken` là bí mật: không log, không lưu.
 * `participantAudioFiles` rỗng khi meeting không bật thu tiếng riêng từng người.
 */
export interface MeetingRecordings {
  readonly downloadAccessToken: string;
  readonly files: readonly RecordingFile[];
  readonly participantAudioFiles: readonly ParticipantAudioFile[];
}

/** Một file trong danh sách bản ghi của cả tài khoản; cố ý không có `downloadUrl` (không cần và không phải log thêm). */
export interface UserRecordingFile {
  readonly id: string;
  /** `MP4`, `M4A`, `TRANSCRIPT`, ... (chữ hoa). */
  readonly fileType: string;
  readonly fileSize: number | undefined;
}

/** Một meeting có bản ghi cloud trong danh sách của user. `startTime` là chuỗi ISO 8601 do Zoom trả. */
export interface UserRecordingMeeting {
  readonly uuid: string;
  /** Số meeting cố định của Zoom (dạng chuỗi); khác `uuid`, vốn là của riêng từng lượt họp. */
  readonly meetingId: string | undefined;
  readonly topic: string;
  readonly startTime: string;
  readonly durationMinutes: number | undefined;
  readonly files: readonly UserRecordingFile[];
}

/** Luồng byte của một file bản ghi; đọc tới hết hoặc `destroy()` để huỷ lượt tải. */
export interface RecordingDownload {
  readonly stream: Readable;
  /** `Content-Length` Zoom khai cho lượt tải này, nếu có. */
  readonly contentLength: number | undefined;
}

/**
 * Một dòng của Report participants. `registrantId` có khi người đó vào bằng link riêng của registrant (yêu cầu
 * `include_fields=registrant_id`). `status` là `in_meeting` hoặc `in_waiting_room`; người gọi chỉ cộng thời gian
 * của dòng `in_meeting`. `name` có thể bị Zoom ẩn; người gọi không dùng nó để khớp danh tính.
 */
export interface ReportParticipant {
  /** `id` Zoom cấp cho người tham gia trong báo cáo; có thể rỗng với người ngoài tài khoản. */
  readonly id: string | undefined;
  readonly userId: string | undefined;
  readonly name: string | undefined;
  readonly registrantId: string | undefined;
  readonly status: string | undefined;
  readonly joinTime: Date;
  /** `undefined` nếu Zoom không khai giờ rời hợp lệ. */
  readonly leaveTime: Date | undefined;
}

interface CachedToken {
  readonly value: string;
  readonly refreshAtMs: number;
}

interface RequestOutcome {
  readonly status: number;
  readonly body: unknown;
  readonly retryAfterSeconds: number | undefined;
}

export class ZoomClient {
  private readonly accountId: string;
  private readonly basicAuth: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly apiBaseUrl: string;
  private readonly tokenUrl: string;
  private readonly requestTimeoutMs: number;
  private readonly downloadHeaderTimeoutMs: number;
  private readonly downloadIdleTimeoutMs: number;
  private cachedToken: CachedToken | undefined;
  private tokenInFlight: Promise<CachedToken> | undefined;

  constructor(config: ZoomClientConfig) {
    this.accountId = config.accountId;
    this.basicAuth = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64");
    this.fetchFn = config.fetchFn ?? fetch;
    this.now = config.now ?? Date.now;
    this.apiBaseUrl = config.apiBaseUrl ?? DEFAULT_API_BASE_URL;
    this.tokenUrl = config.tokenUrl ?? DEFAULT_TOKEN_URL;
    this.requestTimeoutMs = config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.downloadHeaderTimeoutMs = config.downloadHeaderTimeoutMs ?? DEFAULT_DOWNLOAD_HEADER_TIMEOUT_MS;
    this.downloadIdleTimeoutMs = config.downloadIdleTimeoutMs ?? DEFAULT_DOWNLOAD_IDLE_TIMEOUT_MS;
  }

  async createMeeting(hostUserId: string, input: CreateMeetingInput): Promise<ZoomMeeting> {
    const { body } = await this.call("POST", `/users/${encodeURIComponent(hostUserId)}/meetings`, {
      topic: input.topic,
      type: 2,
      start_time: toZoomInstant(input.startTime),
      duration: input.durationMinutes,
      timezone: MEETING_TIMEZONE,
      settings: {
        approval_type: 0,
        registration_type: 1,
        waiting_room: true,
        join_before_host: false,
        auto_recording: "cloud",
        registrants_email_notification: false,
        registrants_confirmation_email: false,
        meeting_authentication: false,
        allow_multiple_devices: false,
      },
    });
    return toMeeting(body);
  }

  async updateMeeting(meetingId: string, input: UpdateMeetingInput): Promise<void> {
    const payload: Record<string, unknown> = { timezone: MEETING_TIMEZONE };
    if (input.topic !== undefined) payload.topic = input.topic;
    if (input.startTime !== undefined) payload.start_time = toZoomInstant(input.startTime);
    if (input.durationMinutes !== undefined) payload.duration = input.durationMinutes;
    await this.call("PATCH", `/meetings/${encodeURIComponent(meetingId)}`, payload);
  }

  /** Trả `false` khi Zoom báo meeting không còn (404): coi như đã xoá, không ném lỗi. */
  async deleteMeeting(meetingId: string): Promise<boolean> {
    try {
      await this.call("DELETE", `/meetings/${encodeURIComponent(meetingId)}`);
      return true;
    } catch (error) {
      if (error instanceof ZoomApiError && error.status === 404) return false;
      throw error;
    }
  }

  async getMeeting(meetingId: string): Promise<ZoomMeeting> {
    const { body } = await this.call("GET", `/meetings/${encodeURIComponent(meetingId)}`);
    return toMeeting(body);
  }

  /**
   * Danh sách file bản ghi của một lượt họp (`meetingUuid`) kèm `download_access_token` (bearer S2S bị Zoom từ
   * chối khi tải file nên phải xin token riêng). uuid bắt đầu bằng `/` hoặc chứa `//` phải mã hoá URL HAI lần.
   * Phần tử thiếu `id` hoặc `file_type` bị bỏ. Bản ghi đã bị xoá ⇒ `ZoomApiError` terminal với `status` 404.
   */
  async listRecordingFiles(meetingUuid: string): Promise<MeetingRecordings> {
    const { body } = await this.call(
      "GET",
      `/meetings/${encodeMeetingUuid(meetingUuid)}/recordings?include_fields=download_access_token&ttl=${RECORDING_TOKEN_TTL_SECONDS}`,
    );
    const token = isRecord(body) ? body.download_access_token : undefined;
    const items = isRecord(body) ? body.recording_files : undefined;
    if (typeof token !== "string" || token === "" || !Array.isArray(items)) {
      throw new ZoomApiError({ kind: "transient", reason: "bad_response" });
    }
    const files: RecordingFile[] = [];
    for (const item of items) {
      if (!isRecord(item)) continue;
      const id = typeof item.id === "string" ? item.id : undefined;
      const fileType = typeof item.file_type === "string" ? item.file_type.toUpperCase() : undefined;
      if (!id || !fileType) continue;
      files.push({
        id,
        fileType,
        fileSize: typeof item.file_size === "number" && Number.isFinite(item.file_size) ? item.file_size : undefined,
        recordingType: typeof item.recording_type === "string" && item.recording_type !== "" ? item.recording_type : undefined,
        recordingStart: nonEmptyString(item.recording_start),
        recordingEnd: nonEmptyString(item.recording_end),
        fileExtension: fileExtensionOf(item.file_extension),
        downloadUrl: nonEmptyString(item.download_url),
      });
    }
    const participantAudioFiles: ParticipantAudioFile[] = [];
    const audioItems = isRecord(body) && Array.isArray(body.participant_audio_files) ? body.participant_audio_files : [];
    for (const item of audioItems) {
      if (!isRecord(item)) continue;
      const id = typeof item.id === "string" ? item.id : undefined;
      if (!id) continue;
      participantAudioFiles.push({
        id,
        fileName: nonEmptyString(item.file_name),
        fileSize: typeof item.file_size === "number" && Number.isFinite(item.file_size) ? item.file_size : undefined,
        recordingStart: nonEmptyString(item.recording_start),
        recordingEnd: nonEmptyString(item.recording_end),
        fileExtension: fileExtensionOf(item.file_extension),
        downloadUrl: nonEmptyString(item.download_url),
      });
    }
    return { downloadAccessToken: token, files, participantAudioFiles };
  }

  /**
   * Liệt kê bản ghi cloud của một user trong khoảng `from`..`to` (`YYYY-MM-DD`; Zoom nhận tối đa một tháng mỗi lần).
   * Đọc hết các trang (`next_page_token`); meeting thiếu `uuid` hoặc `start_time` bị bỏ. Không trả token tải.
   */
  async listUserRecordings(userId: string, from: string, to: string): Promise<UserRecordingMeeting[]> {
    const meetings: UserRecordingMeeting[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_REPORT_PAGES; page += 1) {
      const query = new URLSearchParams({ from, to, page_size: String(REPORT_PAGE_SIZE) });
      if (pageToken !== undefined) query.set("next_page_token", pageToken);
      const { body } = await this.call("GET", `/users/${encodeURIComponent(userId)}/recordings?${query.toString()}`);
      const items = isRecord(body) ? body.meetings : undefined;
      if (!Array.isArray(items)) throw new ZoomApiError({ kind: "transient", reason: "bad_response" });
      for (const item of items) {
        if (!isRecord(item)) continue;
        const uuid = nonEmptyString(item.uuid);
        const startTime = nonEmptyString(item.start_time);
        if (uuid === undefined || startTime === undefined) continue;
        const files: UserRecordingFile[] = [];
        for (const file of Array.isArray(item.recording_files) ? item.recording_files : []) {
          if (!isRecord(file)) continue;
          const id = nonEmptyString(file.id);
          const fileType = nonEmptyString(file.file_type);
          if (id === undefined || fileType === undefined) continue;
          files.push({
            id,
            fileType: fileType.toUpperCase(),
            fileSize: typeof file.file_size === "number" && Number.isFinite(file.file_size) ? file.file_size : undefined,
          });
        }
        const meetingId = typeof item.id === "number" && Number.isFinite(item.id) ? String(item.id) : nonEmptyString(item.id);
        meetings.push({
          uuid,
          meetingId,
          topic: typeof item.topic === "string" ? item.topic : "",
          startTime,
          durationMinutes: typeof item.duration === "number" && Number.isFinite(item.duration) ? item.duration : undefined,
          files,
        });
      }
      const next = isRecord(body) ? body.next_page_token : undefined;
      if (typeof next !== "string" || next === "") return meetings;
      pageToken = next;
    }
    throw new ZoomApiError({ kind: "transient", reason: "bad_response" });
  }

  /**
   * Mở lượt tải một file bản ghi dạng LUỒNG (không đọc cả file vào RAM). `downloadUrl` phải là `https` trên
   * `zoom.us`; token ghép vào query và không xuất hiện ở lỗi nào. Luồng im quá `downloadIdleTimeoutMs` thì đứt
   * bằng lỗi `transient`. 404/410 ⇒ lỗi terminal mang `status` đó (bản ghi đã xoá).
   */
  async openRecordingDownload(downloadUrl: string, downloadAccessToken: string): Promise<RecordingDownload> {
    const url = parseDownloadUrl(downloadUrl);
    url.searchParams.set("access_token", downloadAccessToken);
    const controller = new AbortController();
    const headerTimer = setTimeout(() => controller.abort(), this.downloadHeaderTimeoutMs);
    let response: Response;
    try {
      response = await this.fetchFn(url.toString(), { method: "GET", signal: controller.signal });
    } catch (error) {
      throw new ZoomApiError({ kind: "transient", reason: isAbortLike(error) ? "timeout" : "network" });
    } finally {
      clearTimeout(headerTimer);
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      throw errorFromOutcome({
        status: response.status,
        body: undefined,
        retryAfterSeconds: parseRetryAfter(response.headers.get("retry-after")),
      });
    }
    if (!response.body) throw new ZoomApiError({ kind: "transient", reason: "bad_response", status: response.status });
    const lengthHeader = response.headers.get("content-length");
    const contentLength = lengthHeader !== null && /^\d{1,15}$/.test(lengthHeader.trim()) ? Number(lengthHeader.trim()) : undefined;
    const chunks = readWithIdleTimeout(response.body, controller, this.downloadIdleTimeoutMs);
    return { stream: Readable.from(chunks, { objectMode: false }), contentLength };
  }

  /**
   * Report participants của một lượt họp (`GET /report/meetings/{uuid}/participants`, cần gói Pro): đọc hết các trang
   * (300 dòng/trang) kèm `registrant_id`. uuid bắt đầu bằng `/` hoặc chứa `//` phải mã hoá URL HAI lần. Dòng không có
   * `join_time` hợp lệ bị bỏ (không cộng được thời gian); dòng không phải object bị bỏ. Meeting Zoom không còn báo
   * cáo (hơn 15 tháng, hoặc chỉ một người) ⇒ `ZoomApiError` terminal với `status` 404.
   */
  async listMeetingParticipants(meetingUuid: string): Promise<ReportParticipant[]> {
    const participants: ReportParticipant[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_REPORT_PAGES; page += 1) {
      const query = new URLSearchParams({ page_size: String(REPORT_PAGE_SIZE), include_fields: "registrant_id" });
      if (pageToken !== undefined) query.set("next_page_token", pageToken);
      const { body } = await this.call("GET", `/report/meetings/${encodeMeetingUuid(meetingUuid)}/participants?${query.toString()}`);
      const items = isRecord(body) ? body.participants : undefined;
      if (!Array.isArray(items)) throw new ZoomApiError({ kind: "transient", reason: "bad_response" });
      for (const item of items) {
        if (!isRecord(item)) continue;
        const joinTime = parseInstant(item.join_time);
        if (joinTime === undefined) continue;
        participants.push({
          id: nonEmptyString(item.id),
          userId: nonEmptyString(item.user_id),
          name: nonEmptyString(item.name),
          registrantId: nonEmptyString(item.registrant_id),
          status: nonEmptyString(item.status),
          joinTime,
          leaveTime: parseInstant(item.leave_time),
        });
      }
      const next = isRecord(body) ? body.next_page_token : undefined;
      if (typeof next !== "string" || next === "") return participants;
      pageToken = next;
    }
    throw new ZoomApiError({ kind: "transient", reason: "bad_response" });
  }

  /**
   * ZAK (hạn khoảng 2 giờ) của user chủ meeting, để Meeting SDK vào phòng với quyền host. Mỗi lời gọi lấy
   * một token mới, không cache. Giá trị trả về là bí mật: người gọi chỉ đưa thẳng cho SDK, không lưu, không log.
   */
  async getZak(hostUserId: string): Promise<string> {
    const { body } = await this.call("GET", `/users/${encodeURIComponent(hostUserId)}/token?type=zak`);
    const token = isRecord(body) ? body.token : undefined;
    if (typeof token !== "string" || token === "") throw new ZoomApiError({ kind: "transient", reason: "bad_response" });
    return token;
  }

  /**
   * Đăng ký tối đa 30 người vào meeting loại 2 trong MỘT lời gọi, tự duyệt. Trả về đúng những người Zoom
   * trả lại (đủ `email`, `registrant_id`, `join_url`); phần tử thiếu hoặc hỏng bị bỏ, người gọi tự đối chiếu
   * theo email để biết ai chưa được tạo. Không gửi email xác nhận cho học viên.
   */
  async addRegistrants(meetingId: string, registrants: readonly RegistrantInput[]): Promise<RegisteredRegistrant[]> {
    assertRegistrantCount(registrants.length);
    const { body } = await this.call("POST", `/meetings/${encodeURIComponent(meetingId)}/batch_registrants`, {
      auto_approve: true,
      registrants_confirmation_email: false,
      registrants: registrants.map((r) => ({ email: r.email, first_name: r.firstName, last_name: r.lastName })),
    });
    const items = isRecord(body) ? body.registrants : undefined;
    if (!Array.isArray(items)) throw new ZoomApiError({ kind: "transient", reason: "bad_response" });
    const result: RegisteredRegistrant[] = [];
    for (const item of items) {
      if (!isRecord(item)) continue;
      const { email, registrant_id: registrantId, join_url: joinUrl } = item;
      if (typeof email !== "string" || typeof registrantId !== "string" || typeof joinUrl !== "string") continue;
      if (email === "" || registrantId === "" || joinUrl === "") continue;
      result.push({ email, registrantId, joinUrl });
    }
    return result;
  }

  /** Huỷ hoặc duyệt lại tối đa 30 registrant theo `registrant_id`. Zoom trả 204: thành công cho cả lô. */
  async updateRegistrantStatus(
    meetingId: string,
    action: RegistrantStatusAction,
    registrants: readonly RegistrantRef[],
  ): Promise<void> {
    assertRegistrantCount(registrants.length);
    await this.call("PUT", `/meetings/${encodeURIComponent(meetingId)}/registrants/status`, {
      action,
      registrants: registrants.map((r) => ({ id: r.id, email: r.email })),
    });
  }

  private async call(method: string, path: string, payload?: unknown): Promise<RequestOutcome> {
    for (let attempt = 0; ; attempt += 1) {
      const token = await this.getToken();
      const outcome = await this.send(`${this.apiBaseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token.value}`,
          ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      if (outcome.status === 401 && attempt === 0) {
        this.dropToken(token);
        continue;
      }
      if (outcome.status >= 200 && outcome.status < 300) return outcome;
      throw errorFromOutcome(outcome);
    }
  }

  /** Nhiều lời gọi cùng lúc lúc hết hạn dùng chung một lần lấy token. */
  private getToken(): Promise<CachedToken> {
    if (this.cachedToken && this.now() < this.cachedToken.refreshAtMs) return Promise.resolve(this.cachedToken);
    if (!this.tokenInFlight) {
      const pending = this.fetchToken().finally(() => {
        if (this.tokenInFlight === pending) this.tokenInFlight = undefined;
      });
      this.tokenInFlight = pending;
    }
    return this.tokenInFlight;
  }

  private dropToken(used: CachedToken): void {
    if (this.cachedToken === used) this.cachedToken = undefined;
  }

  private async fetchToken(): Promise<CachedToken> {
    const url = new URL(this.tokenUrl);
    url.searchParams.set("grant_type", "account_credentials");
    url.searchParams.set("account_id", this.accountId);
    const outcome = await this.send(url.toString(), {
      method: "POST",
      headers: { Authorization: `Basic ${this.basicAuth}` },
    });
    if (outcome.status < 200 || outcome.status >= 300) throw errorFromOutcome(outcome);

    const body = outcome.body;
    const accessToken = isRecord(body) ? body.access_token : undefined;
    const expiresIn = isRecord(body) ? body.expires_in : undefined;
    if (typeof accessToken !== "string" || accessToken === "" || typeof expiresIn !== "number") {
      throw new ZoomApiError({ kind: "transient", reason: "bad_response", status: outcome.status });
    }
    const token: CachedToken = {
      value: accessToken,
      refreshAtMs: this.now() + Math.max(0, expiresIn * 1000 - TOKEN_EXPIRY_MARGIN_MS),
    };
    this.cachedToken = token;
    return token;
  }

  private async send(url: string, init: RequestInit): Promise<RequestOutcome> {
    let response: Response;
    try {
      response = await this.fetchFn(url, { ...init, signal: AbortSignal.timeout(this.requestTimeoutMs) });
    } catch (error) {
      throw new ZoomApiError({ kind: "transient", reason: isAbortLike(error) ? "timeout" : "network" });
    }
    const retryAfterSeconds = parseRetryAfter(response.headers.get("retry-after"));
    let body: unknown;
    try {
      const text = await response.text();
      body = text === "" ? undefined : JSON.parse(text);
    } catch {
      body = undefined;
      if (response.status >= 200 && response.status < 300 && response.status !== 204) {
        throw new ZoomApiError({ kind: "transient", reason: "bad_response", status: response.status });
      }
    }
    return { status: response.status, body, retryAfterSeconds };
  }
}

/** Mã hoá uuid cho đường dẫn Zoom: uuid bắt đầu bằng `/` hoặc chứa `//` phải mã hoá HAI lần. */
function encodeMeetingUuid(uuid: string): string {
  const once = encodeURIComponent(uuid);
  return uuid.startsWith("/") || uuid.includes("//") ? encodeURIComponent(once) : once;
}

/** URL tải file chỉ được là `https` trên `zoom.us`; sai ⇒ lỗi terminal, không gọi mạng. */
function parseDownloadUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ZoomApiError({ kind: "terminal", reason: "bad_response" });
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || (host !== "zoom.us" && !host.endsWith(".zoom.us"))) {
    throw new ZoomApiError({ kind: "terminal", reason: "bad_response" });
  }
  return url;
}

/**
 * Đọc luồng web theo từng khối; im quá `idleMs` thì huỷ lượt tải và ném `transient`. Timer chỉ chạy lúc chờ
 * Zoom, không chạy lúc người đọc xử lý khối trước (backpressure không bị tính là đứt).
 */
async function* readWithIdleTimeout(
  body: ReadableStream<Uint8Array>,
  controller: AbortController,
  idleMs: number,
): AsyncGenerator<Uint8Array, void, undefined> {
  const reader = body.getReader();
  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const idle = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new ZoomApiError({ kind: "transient", reason: "timeout" }));
        }, idleMs);
      });
      const read = reader.read();
      // Lượt đọc bị bỏ lại sau khi hết hạn rỗi không được thành unhandled rejection.
      read.catch(() => undefined);
      let chunk: Awaited<typeof read>;
      try {
        chunk = await Promise.race([read, idle]);
      } catch (error) {
        if (error instanceof ZoomApiError) throw error;
        throw new ZoomApiError({ kind: "transient", reason: isAbortLike(error) ? "timeout" : "network" });
      } finally {
        clearTimeout(timer);
      }
      if (chunk.done) return;
      yield chunk.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** Lỗi lập trình của người gọi (lô rỗng hoặc quá 30), không phải lỗi Zoom: ném trước khi gọi mạng. */
function assertRegistrantCount(count: number): void {
  if (count < 1 || count > MAX_REGISTRANTS_PER_CALL) {
    throw new RangeError(`Zoom registrants: lô phải có 1..${MAX_REGISTRANTS_PER_CALL} người, nhận ${count}`);
  }
}

function errorFromOutcome(outcome: RequestOutcome): ZoomApiError {
  const { status, body, retryAfterSeconds } = outcome;
  const zoomCode = isRecord(body) && typeof body.code === "number" ? body.code : undefined;
  const kind = status === 429 ? "rate_limited" : status === 408 || status >= 500 ? "transient" : "terminal";
  return new ZoomApiError({
    kind,
    reason: "http",
    status,
    ...(zoomCode === undefined ? {} : { zoomCode }),
    ...(kind === "rate_limited" && retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  });
}

function toMeeting(body: unknown): ZoomMeeting {
  if (!isRecord(body) || (typeof body.id !== "number" && typeof body.id !== "string")) {
    throw new ZoomApiError({ kind: "transient", reason: "bad_response" });
  }
  return {
    id: String(body.id),
    uuid: typeof body.uuid === "string" ? body.uuid : "",
    topic: typeof body.topic === "string" ? body.topic : "",
    startTime: typeof body.start_time === "string" ? body.start_time : undefined,
    durationMinutes: typeof body.duration === "number" ? body.duration : undefined,
    joinUrl: typeof body.join_url === "string" ? body.join_url : undefined,
    password: typeof body.password === "string" ? body.password : undefined,
  };
}

/** Zoom nhận `yyyy-MM-ddTHH:mm:ssZ`, không có phần mili giây. */
function toZoomInstant(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** Đuôi file Zoom khai, chữ thường, bỏ dấu chấm đầu; `undefined` nếu rỗng hoặc không phải chuỗi. */
function fileExtensionOf(value: unknown): string | undefined {
  const text = nonEmptyString(value);
  return text === undefined ? undefined : text.replace(/^\./, "").toLowerCase() || undefined;
}

function parseInstant(value: unknown): Date | undefined {
  if (typeof value !== "string" || value === "") return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function parseRetryAfter(header: string | null): number | undefined {
  if (header === null || !/^\d{1,9}$/.test(header.trim())) return undefined;
  return Number(header.trim());
}

function isAbortLike(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
