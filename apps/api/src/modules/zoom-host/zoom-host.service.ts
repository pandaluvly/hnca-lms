import { Injectable, Logger } from "@nestjs/common";
import { ZoomApiError } from "@hnca/zoom-client";
import type { EnvConfig } from "../../common/config/env.schema";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { isInsideZoomHostWindow, zoomHostWindow } from "./zoom-host-window";
import { ZoomHostRepository, type SessionStaffRole, type ZoomHostSessionRow } from "./zoom-host.repository";
import { signMeetingSdkJwt } from "./zoom-sdk-signature";
import { staffCustomerKey } from "./zoom-staff-key";
import { ZOOM_HOST_FETCH, ZoomRuntime } from "./zoom-runtime";

export { ZOOM_HOST_FETCH };

export interface HostTokenDto {
  meetingNumber: string;
  password: string;
  zak: string;
  sdkKey: string;
  signature: string;
  userName: string;
  userEmail: string | null;
  expiresAt: string;
}

export interface HostKeyDto {
  hostKey: string;
}

/** `host`: giảng viên chính hoặc admin, vào bằng ZAK. `participant`: trợ giảng/kỹ thuật viên, vào như người tham gia. */
export type ZoomEntryMode = "host" | "participant";

export interface HostStateDto {
  enabled: boolean;
  opensAt: string;
  closesAt: string;
  mode: ZoomEntryMode;
}

export interface PresenceParticipantDto {
  enrollmentId: string;
  hoTen: string;
  inRoom: boolean;
  firstJoinAt: string;
}

export interface PresenceUnmatchedDto {
  displayName: string | null;
  inRoom: boolean;
  firstJoinAt: string;
}

export interface PresenceStaffDto {
  /** Định danh người trong phòng do Zoom trả (webhook), đã gắn với registrant của nhân sự này ở server. */
  participantKey: string;
  /** Mã `customerKey` server cấp cho nhân sự này ở buổi này (cùng mã `cohost-candidates` trả), để trang dạy nối đúng người; `null` khi người gọi không phải giảng viên chính/admin hoặc chưa cấu hình khoá. */
  customerKey: string | null;
  hoTen: string;
  role: Exclude<SessionStaffRole, "lead">;
  inRoom: boolean;
  firstJoinAt: string;
}

export interface PresenceDto {
  inRoomCount: number;
  participants: PresenceParticipantDto[];
  /** Trợ giảng/kỹ thuật viên vào bằng registrant LMS tạo cho họ; không tính vào `unmatched`. */
  staff: PresenceStaffDto[];
  unmatched: PresenceUnmatchedDto[];
}

/** Kết quả ghi log: chỉ các giá trị cố định này, không bao giờ chữ tự do hay giá trị bí mật. */
type Outcome = "issued" | "forbidden" | "not_found" | "not_ready" | "outside_window" | "not_configured" | "zoom_error";
type Operation = "host_token" | "host_key" | "presence" | "host_state";

type ActorUser = Pick<ResolvedWebUser, "userId" | "roles">;

/** Buổi đã qua cổng "người này có phụ trách buổi không", kèm vai của họ. */
interface AuthorizedSession {
  readonly session: ZoomHostSessionRow;
  readonly staffRole: SessionStaffRole | null;
  readonly isAdmin: boolean;
}

const ADMIN_ROLES = ["academic_admin", "super_admin"] as const;
const HOSTABLE_STATUSES: readonly string[] = ["scheduled", "live"];

@Injectable()
export class ZoomHostService {
  private readonly logger = new Logger(ZoomHostService.name);

  constructor(
    private readonly repository: ZoomHostRepository,
    private readonly runtime: ZoomRuntime,
  ) {}

  /**
   * Cấp những thứ trang dạy cần để vào phòng bằng quyền host. ZAK lấy mới ở mỗi lần gọi, không lưu ở đâu cả.
   * Thứ tự kiểm: buổi tồn tại, người gọi là staff của buổi hoặc admin, người gọi là giảng viên chính hoặc admin,
   * buổi sẵn sàng, đang trong khung giờ, đủ cấu hình. Chỉ MỘT người vào bằng ZAK của tài khoản host: trợ giảng và kỹ
   * thuật viên vào như người tham gia (`ZoomJoinService.issueStaffJoinToken`).
   */
  async issueHostToken(sessionId: bigint, actor: ActorUser, now: Date): Promise<HostTokenDto> {
    const op: Operation = "host_token";
    const session = await this.authorizeHost(op, sessionId, actor);
    this.assertReady(op, session, true);
    this.assertInWindow(op, session, now);

    const hostUserId = this.env("ZOOM_HOST_USER_ID");
    const sdkKey = this.env("ZOOM_SDK_KEY");
    const sdkSecret = this.env("ZOOM_SDK_SECRET");
    const client = this.client();
    if (!hostUserId || !sdkKey || !sdkSecret || !client || session.meetingId === null) {
      throw this.fail(op, session.id, "not_configured", "SERVICE_UNAVAILABLE", "Zoom host access is not configured.");
    }

    let password: string;
    let zak: string;
    try {
      const [meeting, token] = await Promise.all([client.getMeeting(session.meetingId), client.getZak(hostUserId)]);
      password = meeting.password ?? "";
      zak = token;
    } catch (error) {
      if (error instanceof ZoomApiError) {
        throw this.fail(op, session.id, "zoom_error", "UPSTREAM_UNAVAILABLE", "Zoom is temporarily unavailable.");
      }
      throw error;
    }

    const user = await this.repository.findUser(BigInt(actor.userId));
    const { signature, expiresAt } = signMeetingSdkJwt({
      sdkKey,
      sdkSecret,
      meetingNumber: session.meetingId,
      role: 1,
      nowMs: now.getTime(),
    });
    this.log(op, session.id, "issued");
    return {
      meetingNumber: session.meetingId,
      password,
      zak,
      sdkKey,
      signature,
      userName: user?.hoTen ?? "Giảng viên",
      userEmail: user?.email ?? null,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /** Host key dự phòng: cùng luật quyền và khung giờ với `issueHostToken`. */
  async getHostKey(sessionId: bigint, actor: ActorUser, now: Date): Promise<HostKeyDto> {
    const op: Operation = "host_key";
    const session = await this.authorizeHost(op, sessionId, actor);
    this.assertReady(op, session, true);
    this.assertInWindow(op, session, now);
    const hostKey = this.env("ZOOM_HOST_KEY");
    if (!hostKey) throw this.fail(op, session.id, "not_configured", "SERVICE_UNAVAILABLE", "Zoom host key is not configured.");
    this.log(op, session.id, "issued");
    return { hostKey };
  }

  /** Cho trang chủ giảng viên biết có hiện nút "Bắt đầu dạy" không, và khung giờ mở. Không trả gì bí mật. */
  async getHostState(sessionId: bigint, actor: ActorUser): Promise<HostStateDto> {
    const op: Operation = "host_state";
    const { session, staffRole, isAdmin } = await this.authorize(op, sessionId, actor);
    const window = zoomHostWindow(session.sessionDate, session.durationMinutes);
    const enabled = this.isReady(session, true);
    this.log(op, session.id, "issued");
    return {
      enabled,
      opensAt: window.opensAt.toISOString(),
      closesAt: window.closesAt.toISOString(),
      mode: canHost(isAdmin, staffRole) ? "host" : "participant",
    };
  }

  /**
   * Ai đang trong phòng, từ các khoảng `webhook` của buổi. Người đã khớp ghi danh hiện tên học viên trong LMS;
   * người chưa khớp nằm riêng một nhóm với tên hiển thị trong phòng và không bao giờ được gán theo tên.
   * Không tính có mặt/muộn/vắng.
   */
  async getPresence(sessionId: bigint, actor: ActorUser): Promise<PresenceDto> {
    const op: Operation = "presence";
    const { session, staffRole, isAdmin } = await this.authorize(op, sessionId, actor);
    this.assertReady(op, session, false);
    const rows = await this.repository.findWebhookPresence(session.id);
    // `customerKey` là mã chứng minh "người này là nhân sự của buổi": chỉ người làm host (giảng viên chính, admin) được thấy,
    // cùng luật với `cohost-candidates`. Trợ giảng/kỹ thuật viên gọi presence nhận `null`.
    const sdkSecret = canHost(isAdmin, staffRole) ? this.runtime.env("ZOOM_SDK_SECRET") : undefined;

    const matched = new Map<string, PresenceParticipantDto>();
    const staff = new Map<string, PresenceStaffDto>();
    const unmatched = new Map<string, PresenceUnmatchedDto>();
    for (const row of rows) {
      const inRoom = row.leaveAt === null;
      if (row.enrollmentId === null && row.staffName !== null && row.staffRole !== null && row.staffRole !== "lead" && row.staffUserId !== null) {
        const existing = staff.get(row.participantKey);
        if (existing) existing.inRoom = existing.inRoom || inRoom;
        else {
          const customerKey = sdkSecret ? staffCustomerKey(sdkSecret, session.id, row.staffUserId) : null;
          staff.set(row.participantKey, { participantKey: row.participantKey, customerKey, hoTen: row.staffName, role: row.staffRole, inRoom, firstJoinAt: row.joinAt.toISOString() });
        }
      } else if (row.enrollmentId !== null) {
        const key = row.enrollmentId.toString();
        const existing = matched.get(key);
        if (existing) existing.inRoom = existing.inRoom || inRoom;
        else matched.set(key, { enrollmentId: key, hoTen: row.hoTen ?? "Học viên", inRoom, firstJoinAt: row.joinAt.toISOString() });
      } else {
        const existing = unmatched.get(row.participantKey);
        if (existing) existing.inRoom = existing.inRoom || inRoom;
        else unmatched.set(row.participantKey, { displayName: row.displayName, inRoom, firstJoinAt: row.joinAt.toISOString() });
      }
    }
    const participants = [...matched.values()];
    const staffInRoom = [...staff.values()];
    const strangers = [...unmatched.values()];
    this.log(op, session.id, "issued");
    return {
      inRoomCount:
        participants.filter((p) => p.inRoom).length + staffInRoom.filter((p) => p.inRoom).length + strangers.filter((p) => p.inRoom).length,
      participants,
      staff: staffInRoom,
      unmatched: strangers,
    };
  }

  /** Người gọi là staff (bất kỳ vai) của đúng buổi này hoặc admin. */
  private async authorize(op: Operation, sessionId: bigint, actor: ActorUser): Promise<AuthorizedSession> {
    const session = await this.repository.findSession(sessionId);
    if (!session) throw this.fail(op, sessionId, "not_found", "SESSION_NOT_FOUND", "Cohort session not found.");
    const isAdmin = ADMIN_ROLES.some((role) => actor.roles.includes(role));
    const staffRole = await this.repository.findSessionStaffRole(session.id, BigInt(actor.userId));
    if (!isAdmin && staffRole === null) {
      throw this.fail(op, session.id, "forbidden", "NOT_ASSIGNED", "Actor is not staff of this session.");
    }
    return { session, staffRole, isAdmin };
  }

  /** Như `authorize`, và chỉ giảng viên chính hoặc admin được làm host. */
  private async authorizeHost(op: Operation, sessionId: bigint, actor: ActorUser): Promise<ZoomHostSessionRow> {
    const { session, staffRole, isAdmin } = await this.authorize(op, sessionId, actor);
    if (!canHost(isAdmin, staffRole)) {
      throw this.fail(op, session.id, "forbidden", "ZOOM_HOST_LEAD_ONLY", "Only the lead of this session can host it.");
    }
    return session;
  }

  private isReady(session: ZoomHostSessionRow, requireOpenStatus: boolean): boolean {
    if (!session.zoomAuto || session.meetingProvider !== "zoom" || session.meetingId === null || session.meetingId === "") return false;
    return !requireOpenStatus || HOSTABLE_STATUSES.includes(session.status);
  }

  private assertReady(op: Operation, session: ZoomHostSessionRow, requireOpenStatus: boolean): void {
    if (!this.isReady(session, requireOpenStatus)) {
      throw this.fail(op, session.id, "not_ready", "ZOOM_MEETING_NOT_READY", "This session has no Zoom meeting to host.");
    }
  }

  private assertInWindow(op: Operation, session: ZoomHostSessionRow, now: Date): void {
    if (!isInsideZoomHostWindow(zoomHostWindow(session.sessionDate, session.durationMinutes), now)) {
      throw this.fail(op, session.id, "outside_window", "ZOOM_OUTSIDE_WINDOW", "Now is outside the window to host this session.");
    }
  }

  private fail(op: Operation, sessionId: bigint, outcome: Outcome, code: ConstructorParameters<typeof HncaException>[0]["code"], message: string): HncaException {
    this.log(op, sessionId, outcome);
    return new HncaException({ code, message });
  }

  private log(op: Operation, sessionId: bigint, outcome: Outcome): void {
    this.logger.log(`op=${op} outcome=${outcome} session=${sessionId}`);
  }

  private env(key: keyof EnvConfig): string | undefined {
    return this.runtime.env(key);
  }

  private client() {
    return this.runtime.client();
  }
}

/** Làm host (ZAK) chỉ dành cho giảng viên chính của buổi hoặc admin. */
export function canHost(isAdmin: boolean, staffRole: SessionStaffRole | null): boolean {
  return isAdmin || staffRole === "lead";
}
