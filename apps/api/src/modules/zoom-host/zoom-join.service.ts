import { Injectable, Logger } from "@nestjs/common";
import { ZoomApiError } from "@hnca/zoom-client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { isInsideZoomHostWindow, zoomHostWindow } from "./zoom-host-window";
import { ZoomHostRepository, type SessionStaffRole, type ZoomHostSessionRow } from "./zoom-host.repository";
import { canHost } from "./zoom-host.service";
import { ZoomJoinRepository } from "./zoom-join.repository";
import { ZoomRuntime } from "./zoom-runtime";
import { ZOOM_SDK_PARTICIPANT_SIGNATURE_TTL_SECONDS, signMeetingSdkJwt } from "./zoom-sdk-signature";
import { staffCustomerKey } from "./zoom-staff-key";

/** Học viên còn vào lại được chừng này phút sau giờ kết thúc, để buổi dạy quá giờ không khoá người rớt mạng. */
export const ZOOM_LEARNER_GRACE_AFTER_END_MINUTES = 30;

/** Zoom giới hạn mỗi trường tên 64 ký tự. */
const ZOOM_NAME_MAX_CHARS = 64;
const FALLBACK_STAFF_NAME = "Nhân sự";
const HOSTABLE_STATUSES: readonly string[] = ["scheduled", "live"];
const ZOOM_HOSTNAME = /(^|\.)zoom\.(us|com)$/iu;
const MAX_TK_LENGTH = 4096;

/** Thứ trang `/zoom/hoc.html` cần để vào phòng bằng quyền người tham gia (`role: 0`). */
export interface JoinTokenDto {
  meetingNumber: string;
  password: string;
  /** Token của registrant, lấy từ `join_url` riêng của chính người gọi. Bí mật ngắn hạn. */
  tk: string;
  sdkKey: string;
  signature: string;
  userName: string;
  userEmail: string | null;
  expiresAt: string;
}

export interface StaffJoinTokenDto extends JoinTokenDto {
  /** Mã nhận diện nhân sự gắn vào phòng; trang dạy của giảng viên chính dùng nó để nâng đồng chủ trì. */
  customerKey: string;
  /** Link vào phòng RIÊNG của nhân sự (app Zoom), cùng registrant với `tk`. Bí mật của riêng người này. */
  joinUrl: string;
}

export interface CohostCandidateDto {
  customerKey: string;
  hoTen: string;
  role: Exclude<SessionStaffRole, "lead">;
}

export interface CohostCandidatesDto {
  candidates: CohostCandidateDto[];
}

/** Kết quả ghi log: chỉ các giá trị cố định này, không bao giờ chữ tự do hay giá trị bí mật. */
type Outcome =
  | "issued"
  | "forbidden"
  | "not_found"
  | "not_ready"
  | "outside_window"
  | "registrant_missing"
  | "not_configured"
  | "zoom_error";
type Operation = "learner_join" | "staff_join" | "cohost_candidates";

type ActorUser = Pick<ResolvedWebUser, "userId" | "roles">;

const ADMIN_ROLES = ["academic_admin", "super_admin"] as const;

/** `tk` của registrant nằm trong `join_url` riêng; thiếu, sai dạng hay không phải link Zoom thì không dùng được. */
export function registrantTokenFromJoinUrl(joinUrl: string | null): string | null {
  if (joinUrl === null || joinUrl === "") return null;
  let url: URL;
  try {
    url = new URL(joinUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !ZOOM_HOSTNAME.test(url.hostname)) return null;
  const tk = url.searchParams.get("tk");
  return tk !== null && tk !== "" && tk.length <= MAX_TK_LENGTH ? tk : null;
}

function clipName(value: string): string {
  return Array.from(value).slice(0, ZOOM_NAME_MAX_CHARS).join("").trim();
}

/** Zoom đòi `first_name` và `last_name`: `lastName` là từ cuối, `firstName` là phần còn lại; tên một từ thì cả hai là từ đó. */
export function splitRegistrantName(hoTen: string): { firstName: string; lastName: string } {
  const words = hoTen.trim().split(/\s+/u).filter((w) => w !== "");
  if (words.length === 0) words.push(FALLBACK_STAFF_NAME);
  const last = words[words.length - 1]!;
  const rest = words.slice(0, -1).join(" ");
  return { firstName: clipName(rest === "" ? last : rest), lastName: clipName(last) };
}

/**
 * Vào phòng Zoom bằng trang web với quyền người tham gia (`.ai/DC-zoom-t6-vao-hoc-web.md`): học viên bằng registrant
 * của chính mình, trợ giảng/kỹ thuật viên bằng registrant LMS tạo cho họ. Mỗi lời gọi cấp chữ ký mới, không lưu gì
 * ở server ngoài registrant của nhân sự, và không có trạng thái "đã dùng": chỉ POST có đăng nhập mới lấy được, nên
 * bot xem trước link (chỉ GET trang tĩnh) không tiêu được gì.
 */
@Injectable()
export class ZoomJoinService {
  private readonly logger = new Logger(ZoomJoinService.name);

  constructor(
    private readonly hostRepository: ZoomHostRepository,
    private readonly joinRepository: ZoomJoinRepository,
    private readonly runtime: ZoomRuntime,
  ) {}

  /**
   * Học viên xin vào phòng. Thứ tự kiểm: có quyền với buổi (ghi danh hợp lệ; buổi không tồn tại hay không phải của mình
   * đều `403 NOT_ENROLLED`), lớp `zoom_auto` và buổi có phòng, buổi đã mở và chưa quá giờ, có registrant của chính mình,
   * đủ cấu hình. `tk` chỉ lấy từ `join_url` của registrant gắn với ghi danh mà cổng đã dùng.
   */
  async issueLearnerJoinToken(userId: bigint, sessionId: bigint, now: Date): Promise<JoinTokenDto> {
    const op: Operation = "learner_join";
    const gate = await this.joinRepository.findLearnerJoinGate(userId, sessionId, ZOOM_LEARNER_GRACE_AFTER_END_MINUTES);
    if (!gate) throw this.fail(op, sessionId, "forbidden", "NOT_ENROLLED", "Learner has no access to this session.");
    if (!gate.zoomAuto || gate.meetingProvider !== "zoom" || !gate.meetingId || !HOSTABLE_STATUSES.includes(gate.status)) {
      throw this.fail(op, gate.sessionId, "not_ready", "ZOOM_MEETING_NOT_READY", "This session has no Zoom meeting to join.");
    }
    if (!gate.isReleased || gate.isOver) {
      throw this.fail(op, gate.sessionId, "outside_window", "ZOOM_OUTSIDE_WINDOW", "This session is not open for joining now.");
    }
    const tk = registrantTokenFromJoinUrl(gate.joinUrl);
    if (tk === null) {
      throw this.fail(op, gate.sessionId, "registrant_missing", "ZOOM_REGISTRANT_NOT_READY", "No Zoom registration is ready for this learner.");
    }

    const sdkKey = this.runtime.env("ZOOM_SDK_KEY");
    const sdkSecret = this.runtime.env("ZOOM_SDK_SECRET");
    if (!sdkKey || !sdkSecret) {
      throw this.fail(op, gate.sessionId, "not_configured", "SERVICE_UNAVAILABLE", "Zoom join access is not configured.");
    }
    const password = gate.meetingPasscode ?? (await this.roomPassword(op, gate.sessionId, gate.meetingId));
    const { signature, expiresAt } = signMeetingSdkJwt({
      sdkKey,
      sdkSecret,
      meetingNumber: gate.meetingId,
      role: 0,
      nowMs: now.getTime(),
      ttlSeconds: ZOOM_SDK_PARTICIPANT_SIGNATURE_TTL_SECONDS,
    });
    this.log(op, gate.sessionId, "issued");
    return {
      meetingNumber: gate.meetingId,
      password,
      tk,
      sdkKey,
      signature,
      userName: gate.hoTen,
      userEmail: gate.email,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Trợ giảng/kỹ thuật viên xin vào phòng như người tham gia. Giảng viên chính và admin vào bằng `host-token`,
   * nên ở đây họ nhận `403 NOT_ASSIGNED` (không được phân công vai trợ giảng/kỹ thuật viên của buổi này).
   * Cùng khung giờ và điều kiện "buổi sẵn sàng" với host.
   */
  async issueStaffJoinToken(sessionId: bigint, actor: ActorUser, now: Date): Promise<StaffJoinTokenDto> {
    const op: Operation = "staff_join";
    const { session, userId } = await this.authorizeParticipantStaff(op, sessionId, actor);
    this.assertReady(op, session);
    this.assertInWindow(op, session, now);

    const sdkKey = this.runtime.env("ZOOM_SDK_KEY");
    const sdkSecret = this.runtime.env("ZOOM_SDK_SECRET");
    const client = this.runtime.client();
    if (!sdkKey || !sdkSecret || !client || session.meetingId === null) {
      throw this.fail(op, session.id, "not_configured", "SERVICE_UNAVAILABLE", "Zoom join access is not configured.");
    }
    const user = await this.hostRepository.findUser(userId);
    if (!user) throw this.fail(op, session.id, "forbidden", "NOT_ASSIGNED", "Actor is not staff of this session.");

    let joinUrl: string;
    let password: string;
    try {
      if (user.email === null || user.email.trim() === "") {
        const stored = await this.joinRepository.findStaffRegistrant(session.id, userId);
        if (!stored || stored.meetingId !== session.meetingId) {
          throw this.fail(op, session.id, "registrant_missing", "ZOOM_REGISTRANT_NOT_READY", "Staff account has no email to register with.");
        }
      }
      joinUrl = await this.ensureStaffJoinUrl(client, session.id, session.meetingId, userId, user);
      password = (await client.getMeeting(session.meetingId)).password ?? "";
    } catch (error) {
      if (error instanceof ZoomApiError) throw this.fail(op, session.id, "zoom_error", "UPSTREAM_UNAVAILABLE", "Zoom is temporarily unavailable.");
      throw error;
    }

    const tk = registrantTokenFromJoinUrl(joinUrl);
    if (tk === null) throw this.fail(op, session.id, "zoom_error", "UPSTREAM_UNAVAILABLE", "Zoom is temporarily unavailable.");
    const { signature, expiresAt } = signMeetingSdkJwt({
      sdkKey,
      sdkSecret,
      meetingNumber: session.meetingId,
      role: 0,
      nowMs: now.getTime(),
      ttlSeconds: ZOOM_SDK_PARTICIPANT_SIGNATURE_TTL_SECONDS,
    });
    this.log(op, session.id, "issued");
    return {
      meetingNumber: session.meetingId,
      password,
      tk,
      sdkKey,
      signature,
      userName: user.hoTen,
      userEmail: user.email,
      customerKey: staffCustomerKey(sdkSecret, session.id, userId),
      joinUrl,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Link vào phòng RIÊNG của một trợ giảng/kỹ thuật viên cho buổi (cùng registrant với đường SDK web), để nhắc lịch cho
   * người đứng lớp gửi đúng người. Tạo registrant ở Zoom nếu chưa có. Trả `null` khi không áp dụng: người này không phải
   * trợ giảng/kỹ thuật viên của buổi, buổi chưa là phòng Zoom tự động, thiếu email hoặc chưa cấu hình Zoom. Lỗi từ Zoom
   * ném `ZoomApiError` nguyên văn để người gọi tự quyết thử lại. Không kiểm khung giờ: nhắc lịch đi trước giờ học.
   */
  async resolveStaffPersonalJoinUrl(sessionId: bigint, userId: bigint): Promise<string | null> {
    const session = await this.hostRepository.findSession(sessionId);
    if (!session || session.meetingId === null) return null;
    const ready = session.zoomAuto && session.meetingProvider === "zoom" && HOSTABLE_STATUSES.includes(session.status);
    if (!ready) return null;
    const role = await this.hostRepository.findSessionStaffRole(session.id, userId);
    if (role !== "assistant" && role !== "technician") return null;
    const client = this.runtime.client();
    const user = await this.hostRepository.findUser(userId);
    if (!client || !user) return null;
    const stored = await this.joinRepository.findStaffRegistrant(session.id, userId);
    if ((stored === null || stored.meetingId !== session.meetingId) && (user.email === null || user.email.trim() === "")) return null;
    return this.ensureStaffJoinUrl(client, session.id, session.meetingId, userId, user);
  }

  /** Registrant đã lưu cho (buổi, nhân sự) nếu còn thuộc đúng phòng này; không thì tạo ở Zoom rồi lưu, dưới khoá theo (buổi, người) để hai lời gọi cùng lúc không tạo hai registrant. */
  private async ensureStaffJoinUrl(
    client: NonNullable<ReturnType<ZoomRuntime["client"]>>,
    sessionId: bigint,
    meetingId: string,
    userId: bigint,
    user: { readonly hoTen: string; readonly email: string | null },
  ): Promise<string> {
    const stored = await this.joinRepository.findStaffRegistrant(sessionId, userId);
    if (stored && stored.meetingId === meetingId) return stored.joinUrl;
    const email = (user.email ?? "").trim();
    const saved = await this.joinRepository.ensureStaffRegistrant(sessionId, userId, meetingId, async () => {
      const created = await client.addRegistrants(meetingId, [{ email, ...splitRegistrantName(user.hoTen) }]);
      const registrant = created.find((r) => r.email.trim().toLowerCase() === email.toLowerCase()) ?? (created.length === 1 ? created[0] : undefined);
      if (!registrant) throw new ZoomApiError({ kind: "transient", reason: "bad_response" });
      return { meetingId, registrantId: registrant.registrantId, joinUrl: registrant.joinUrl };
    });
    return saved.joinUrl;
  }

  /**
   * Danh sách trợ giảng/kỹ thuật viên kèm mã nhận diện, cho trang dạy của giảng viên chính nâng đồng chủ trì. Chỉ
   * người làm host được xem (giảng viên chính hoặc admin): mã là thứ chứng minh "người này là nhân sự của buổi".
   */
  async getCohostCandidates(sessionId: bigint, actor: ActorUser, now: Date): Promise<CohostCandidatesDto> {
    const op: Operation = "cohost_candidates";
    const session = await this.hostRepository.findSession(sessionId);
    if (!session) throw this.fail(op, sessionId, "not_found", "SESSION_NOT_FOUND", "Cohort session not found.");
    const isAdmin = ADMIN_ROLES.some((role) => actor.roles.includes(role));
    const staffRole = await this.hostRepository.findSessionStaffRole(session.id, BigInt(actor.userId));
    if (!isAdmin && staffRole === null) throw this.fail(op, session.id, "forbidden", "NOT_ASSIGNED", "Actor is not staff of this session.");
    if (!canHost(isAdmin, staffRole)) throw this.fail(op, session.id, "forbidden", "ZOOM_HOST_LEAD_ONLY", "Only the lead of this session can host it.");
    this.assertReady(op, session);
    this.assertInWindow(op, session, now);
    const sdkSecret = this.runtime.env("ZOOM_SDK_SECRET");
    if (!sdkSecret) throw this.fail(op, session.id, "not_configured", "SERVICE_UNAVAILABLE", "Zoom join access is not configured.");

    const rows = await this.joinRepository.findCohostCandidates(session.id);
    this.log(op, session.id, "issued");
    return {
      candidates: rows.map((row) => ({
        customerKey: staffCustomerKey(sdkSecret, session.id, row.userId),
        hoTen: row.hoTen,
        role: row.role,
      })),
    };
  }

  private async authorizeParticipantStaff(
    op: Operation,
    sessionId: bigint,
    actor: ActorUser,
  ): Promise<{ session: ZoomHostSessionRow; userId: bigint }> {
    const session = await this.hostRepository.findSession(sessionId);
    if (!session) throw this.fail(op, sessionId, "not_found", "SESSION_NOT_FOUND", "Cohort session not found.");
    const userId = BigInt(actor.userId);
    const staffRole = await this.hostRepository.findSessionStaffRole(session.id, userId);
    if (staffRole !== "assistant" && staffRole !== "technician") {
      throw this.fail(op, session.id, "forbidden", "NOT_ASSIGNED", "Actor is not an assistant or technician of this session.");
    }
    return { session, userId };
  }

  /** Mật khẩu phòng từ Zoom khi DB chưa có (buổi tạo trước khi worker lưu passcode). */
  private async roomPassword(op: Operation, sessionId: bigint, meetingId: string): Promise<string> {
    const client = this.runtime.client();
    if (!client) throw this.fail(op, sessionId, "not_configured", "SERVICE_UNAVAILABLE", "Zoom join access is not configured.");
    try {
      return (await client.getMeeting(meetingId)).password ?? "";
    } catch (error) {
      if (error instanceof ZoomApiError) throw this.fail(op, sessionId, "zoom_error", "UPSTREAM_UNAVAILABLE", "Zoom is temporarily unavailable.");
      throw error;
    }
  }

  private assertReady(op: Operation, session: ZoomHostSessionRow): void {
    const ready =
      session.zoomAuto &&
      session.meetingProvider === "zoom" &&
      session.meetingId !== null &&
      session.meetingId !== "" &&
      HOSTABLE_STATUSES.includes(session.status);
    if (!ready) throw this.fail(op, session.id, "not_ready", "ZOOM_MEETING_NOT_READY", "This session has no Zoom meeting to join.");
  }

  private assertInWindow(op: Operation, session: ZoomHostSessionRow, now: Date): void {
    if (!isInsideZoomHostWindow(zoomHostWindow(session.sessionDate, session.durationMinutes), now)) {
      throw this.fail(op, session.id, "outside_window", "ZOOM_OUTSIDE_WINDOW", "Now is outside the window to join this session.");
    }
  }

  private fail(op: Operation, sessionId: bigint, outcome: Outcome, code: ConstructorParameters<typeof HncaException>[0]["code"], message: string): HncaException {
    this.log(op, sessionId, outcome);
    return new HncaException({ code, message });
  }

  private log(op: Operation, sessionId: bigint, outcome: Outcome): void {
    this.logger.log(`op=${op} outcome=${outcome} session=${sessionId}`);
  }
}
