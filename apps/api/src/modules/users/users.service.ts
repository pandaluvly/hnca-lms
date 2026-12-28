import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { sha256Hex } from "../../common/utils/crypto.util";
import type {
  BotActorResolution,
  ResolvedWebUser,
} from "../../common/types/request-context.types";
import { UsersRepository } from "./users.repository";
import { isSdtTakenError } from "./sdt-taken-error";
import type {
  KenhBaoTatHoi,
  QuyenHoiBeThong,
  LinkTelegramAccountInput,
  LinkTelegramAccountResult,
  DanhXung,
  MeProfile,
  ProvisionStudentInput,
  ProvisionedStudent,
  ZaloActorResolution,
  ZaloGroupActorResolution,
} from "./users.types";

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly usersRepo: UsersRepository,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Exported Application Facade cho `EnrollmentModule` — lệnh 7
   * (`POST /v1/enrollments`, SPEC-web §8 v4.11).
   *
   * Vì sao nằm ở đây chứ không ở `EnrollmentRepository`: `he_thong.nguoi_dung`
   * và `user_roles` thuộc sở hữu của `UsersModule` (§4 Ownership Matrix) —
   * module khác được ĐỌC qua facade nhưng KHÔNG được ghi trực tiếp. §8 yêu cầu
   * ba bước (tìm/tạo user → cấp role → tạo enrollment) nằm trong CÙNG một
   * transaction, nên facade nhận `tx` từ caller thay vì tự mở transaction
   * riêng — hai transaction lồng nhau sẽ phá đúng tính nguyên tử đó.
   *
   * Idempotent: gọi lại với email đã có trả về đúng row cũ và không đổi
   * `ho_ten`/`sdt`. KHÔNG ghi đè hồ sơ người đã tồn tại — admin gõ nhầm tên ở
   * lần ghi danh lớp thứ hai không được phép sửa hồ sơ học viên; §8a mục 4
   * ghi rõ route sửa chưa đặc tả.
   */
  async provisionStudent(
    tx: PrismaTransactionClient,
    input: ProvisionStudentInput,
  ): Promise<ProvisionedStudent> {
    // Tìm-hoặc-tạo NGUYÊN TỬ, ba bước, không phải hai:
    //
    //   1. đọc — ca thường, rẻ nhất;
    //   2. `INSERT ... ON CONFLICT DO NOTHING` — nếu ghi được thì xong;
    //   3. ĐỌC LẠI khi bước 2 không trả row.
    //
    // Bước 3 KHÔNG thừa và cũng không phải phòng thủ mù. Dưới READ COMMITTED,
    // câu ở bước 2 chờ transaction đối thủ commit rồi mới "do nothing"; lúc
    // đó snapshot của bước 1 đã cũ, nên chỉ có một câu ĐỌC MỚI (snapshot mới)
    // mới thấy row vừa được người kia ghi. Bỏ bước 3 là trả `null` cho một
    // email thật sự đã tồn tại.
    const existing = await this.usersRepo.findByNormalizedEmail(input.email, {
      tx,
    });
    let inserted: Awaited<
      ReturnType<UsersRepository["createStudentUserIfAbsent"]>
    >;
    try {
      inserted = existing
        ? null
        : await this.usersRepo.createStudentUserIfAbsent(input, { tx });
    } catch (err) {
      if (isSdtTakenError(err)) {
        throw new HncaException({
          code: "SDT_TAKEN",
          message: "Số điện thoại này đã được một tài khoản khác dùng.",
        });
      }
      throw err;
    }
    const user =
      existing ??
      inserted ??
      (await this.usersRepo.findByNormalizedEmail(input.email, { tx }));

    if (!user) {
      // Không nuốt im lặng: tới đây mà vẫn không có row nghĩa là một giả định
      // nền đã sai (vd index `uq_users_email_normalized` biến mất), phải nổ
      // để còn thấy, chứ không trả về một user rỗng.
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to resolve or create the student user row.",
      });
    }

    // Cấp role cho CẢ HAI nhánh, không chỉ nhánh vừa tạo: một người có thể đã
    // tồn tại trong hệ thống với vai trò khác (vd `mentor`) mà chưa từng là
    // học viên. Chỉ cấp khi mới tạo là bỏ sót đúng ca đó.
    await this.usersRepo.grantRoleIfMissing(user.id, "student", { tx });

    // `created` phản ánh "CHÍNH lời gọi này ghi row xuống DB", không phải
    // "lúc đầu đọc không thấy" — ở nhánh thua race, bước 1 không thấy nhưng
    // row do người khác tạo.
    return { ...user, created: inserted !== null };
  }

  /**
   * Account Claim Facade — SPEC-api §8.1 / SPEC-web v4.8 §3.1 (dòng 51).
   * AuthModule gọi facade này SAU KHI Better Auth đã tự verify email — hàm
   * này KHÔNG verify gì thêm, chỉ thực thi claim nguyên tử + resolve actor.
   */
  async claimUserAccount(
    authUserId: string,
    verifiedEmail: string,
  ): Promise<ResolvedWebUser> {
    // `auth_user_id` có UNIQUE. Nếu chính danh tính Google này đã claim một
    // row `nguoi_dung` KHÁC (email khác), UPDATE ở đây sẽ đụng unique và
    // Prisma ném P2002 — trước bản sửa 2026-09-03 nó nổi lên thành 500, che
    // mất nguyên nhân thật. Đây là xung đột danh tính, đúng nghĩa 409.
    let affected: number;
    try {
      affected = await this.usersRepo.claimAccountAtomic(
        authUserId,
        verifiedEmail,
      );
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        this.logger.warn(
          "claimUserAccount: P2002 — auth_user_id này đã gắn một nguoi_dung khác (giá trị không log).",
        );
        throw new HncaException({
          code: "EMAIL_ALREADY_CLAIMED",
          message:
            "Tài khoản Google này đã được liên kết với một hồ sơ học viên khác. Liên hệ mentor nếu anh/chị nghĩ đây là nhầm lẫn.",
        });
      }
      throw err;
    }

    if (affected === 0) {
      const existing = await this.usersRepo.findByAuthUserId(authUserId);
      if (existing) {
        // Replay-safe: đã claim đúng bằng chính auth_user_id này trước đó.
        return this.toResolvedWebUser(existing);
      }

      // Claim trả 0 row ⇒ đúng 2 khả năng, và `.ai/DR-auth-google-bootstrap.md`
      // D3 (Panda duyệt 2026-09-03) đã ĐÓNG cách phân biệt. Trước đó chỗ này
      // dùng `UNPROCESSABLE_ENTITY` làm placeholder và tự ghi "KHÔNG coi là
      // đã đóng" — nay có contract nguồn nên thay bằng 2 mã riêng.
      //
      // D2 bỏ hẳn nhánh "user tự đăng ký": hệ thống LUÔN tạo `nguoi_dung`
      // trước (qua `POST /v1/enrollments` hoặc payment), học viên chỉ đăng
      // nhập để Claim. Nên "không có row nào mang email này" = chưa được ghi
      // danh, KHÔNG phải "người dùng mới".
      const emailTaken = await this.usersRepo.existsByNormalizedEmail(verifiedEmail);
      if (emailTaken) {
        // Row có thật nhưng UPDATE không khớp ⇒ `auth_user_id` đã mang giá
        // trị KHÁC. Hai danh tính Google cùng trỏ một email nghiệp vụ.
        this.logger.warn(
          "claimUserAccount: email đã được claim bởi auth_user_id khác (giá trị không log).",
        );
        throw new HncaException({
          code: "EMAIL_ALREADY_CLAIMED",
          message:
            "Email này đã được liên kết với một tài khoản Google khác. Liên hệ mentor nếu anh/chị nghĩ đây là nhầm lẫn.",
        });
      }

      // Không có row nào mang email đã verify. Thông báo phải NÓI ĐÚNG việc
      // cần làm — rủi ro số 1 của D1 Google-only là học viên đăng ký khoá
      // bằng email công ty rồi đăng nhập bằng Gmail cá nhân (DR §5).
      throw new HncaException({
        code: "ACCOUNT_NOT_PROVISIONED",
        message:
          "Email này chưa được ghi danh vào lớp nào. Kiểm tra anh/chị có đang đăng nhập bằng đúng email đã dùng khi đăng ký khoá học không; nếu đúng rồi mà vẫn báo lỗi, liên hệ mentor nhé.",
      });
    }

    const claimed = await this.usersRepo.findByAuthUserId(authUserId);
    if (!claimed) {
      // Không thể xảy ra nếu affected > 0 trong cùng transaction — phòng vệ.
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Claim succeeded but user row not found afterwards.",
      });
    }

    return this.toResolvedWebUser(claimed);
  }

  async resolveWebUserByAuthUserId(
    authUserId: string,
  ): Promise<ResolvedWebUser | null> {
    const user = await this.usersRepo.findByAuthUserId(authUserId);
    return user ? this.toResolvedWebUser(user) : null;
  }

  /**
   * Exported read facade cho lệnh gán trainer của `CohortsModule`: bảng
   * `he_thong.user_roles` thuộc UsersModule, nên caller không được tự query.
   * `null` phân biệt user không tồn tại với user có thật nhưng chưa có role.
   */
  async getRolesByUserId(
    userId: bigint,
    ctx: PrismaTransactionClient | undefined = undefined,
  ): Promise<string[] | null> {
    const user = await this.usersRepo.findById(
      userId,
      ctx === undefined ? {} : { tx: ctx },
    );
    return user?.roles ?? null;
  }

  async listCohortStaffCandidates(cohortId: bigint): Promise<Array<{ id: bigint; hoTen: string }>> {
    return this.usersRepo.findCohortStaffCandidates(cohortId);
  }

  /**
   * Class C actor resolution (§8.2).
   *
   * **Đọc `is_active` từ 07/09/2026 — đóng lỗ hổng auth có từ trước.** `UserWithRoles` MANG sẵn
   * cờ này (`users.repository.ts` đã select nó từ Phase 1) nhưng **không ai đọc**, nên vô hiệu
   * hoá một học viên KHÔNG cắt được quyền dùng bot: họ vẫn hỏi RAG, vẫn nộp bài, vẫn tạo
   * escalation, và — nặng nhất — vẫn được DUYỆT VÀO NHÓM Telegram qua API-BOT-06. Nhánh WEB đã
   * chặn từ 2026-09-03 (`toResolvedWebUser`), nên hai kênh lệch nhau về quyền suốt từ đó.
   *
   * Trả `BotActorResolution` chứ không `actor | null`: xem lý do ở khai báo type — ba call site
   * có ba hợp đồng đã freeze khác nhau, resolver không được tự chọn hộ.
   */
  async resolveBotActorByTelegramUserId(
    telegramUserId: bigint,
  ): Promise<BotActorResolution> {
    const user = await this.usersRepo.findByTelegramUserId(telegramUserId);
    if (!user) return { status: "not_linked" };
    if (!user.isActive) return { status: "deactivated", userId: user.id.toString() };
    return {
      status: "ok",
      actor: {
        userId: user.id.toString(),
        telegramUserId: telegramUserId.toString(),
        roles: user.roles,
      },
    };
  }

  async resolveZaloActor(zaloUserId: string): Promise<ZaloActorResolution> {
    const user = await this.usersRepo.findByActiveZaloUserId(zaloUserId);
    if (!user) return { status: "not_linked" };
    return {
      status: "ok",
      actor: { userId: user.id.toString(), roles: user.roles, hoTen: user.hoTen, danhXung: user.danhXung },
    };
  }

  /** Quyền hỏi Bé Thông của một người — `.ai/DC-lop-tat-hoi-be-thong.md` H1. */
  async quyenHoiBeThong(userId: bigint, now: Date = new Date()): Promise<QuyenHoiBeThong> {
    return this.usersRepo.quyenHoiBeThong(userId, now);
  }

  /** Trạng thái hỏi Bé Thông của một lớp (nhóm Zalo xét lớp của nhóm) — H5. */
  async lopConHoiDuoc(cohortId: bigint, now: Date = new Date()): Promise<QuyenHoiBeThong> {
    return this.usersRepo.lopConHoiDuoc(cohortId, now);
  }

  /** Giành chỗ câu báo tạm dừng hỏi đáp; `true` ⇒ được gửi câu báo — H2, H3, H5. */
  async giuChoBaoTatHoi(kenh: KenhBaoTatHoi, khoa: string, now: Date = new Date()): Promise<boolean> {
    return this.usersRepo.giuChoBaoTatHoi(kenh, khoa, now);
  }

  async findZaloGroupCohort(zaloChatId: string): Promise<bigint | null> {
    return this.usersRepo.findCohortIdForZaloGroup(zaloChatId);
  }

  async isActiveZaloStaffGroup(zaloChatId: string): Promise<boolean> { return this.usersRepo.findActiveZaloStaffGroup(zaloChatId); }

  async resolveZaloStaffActor(zaloUserId: string): Promise<ZaloGroupActorResolution> {
    const user = await this.usersRepo.findByActiveZaloStaffUserId(zaloUserId);
    if (!user) return { status: "not_member" };
    return { status: "ok", actor: { userId: user.id.toString(), roles: user.roles, hoTen: user.hoTen, danhXung: user.danhXung } };
  }

  async resolveZaloGroupActor(zaloUserId: string, cohortId: bigint): Promise<ZaloGroupActorResolution> {
    const user = await this.usersRepo.findByActiveZaloUserIdInCohort(zaloUserId, cohortId);
    if (!user) return { status: "not_member" };
    return { status: "ok", actor: { userId: user.id.toString(), roles: user.roles, hoTen: user.hoTen, danhXung: user.danhXung } };
  }

  /**
   * B15 — Exported Application Facade tối thiểu cho `EscalationsModule` (qua
   * `BotGatewayIngressService`, API-BOT-13 response field
   * `student_telegram_user_id`) — cùng pattern "Facade tối thiểu theo nhu
   * cầu" đã dùng ở `hasActiveEnrollment`/`listActiveEnrollmentCohorts`
   * (`EnrollmentService`, B13/B14). `null` khi user chưa link Telegram account
   * nào (không thể xảy ra thật trên nhánh gọi từ `resolveStaffReply` — actor
   * học viên của ticket LUÔN đã link Telegram để tạo ticket qua Bot Gateway
   * Class C ngay từ đầu — nhưng vẫn trả `null` thay vì throw, để caller tự
   * quyết định cách xử lý phòng vệ thay vì Facade tự đoán).
   */
  async resolveTelegramUserId(
    tx: PrismaTransactionClient,
    userId: bigint,
  ): Promise<bigint | null> {
    return this.usersRepo.findTelegramUserIdByUserId(userId, { tx });
  }

  /**
   * API-BOT-01 Bootstrap Account Link (§8.2 Class A, §13.2, §18 "Telegram
   * Account Link") — App Service Facade cho phần Users-domain. `tx` BẮT
   * BUỘC (không optional, cùng convention
   * `CommercialService.createFullRefund`/`EnrollmentService
   * .hasActiveEnrollment`): caller thật sự mở transaction cho TOÀN BỘ route
   * là `BotGatewayIngressService.linkTelegramAccount` — nơi DUY NHẤT có
   * quyền đọc `EnrollmentModule`/`BotGatewayModule` (`allowed_contexts`) mà
   * `UsersModule` KHÔNG được import (§12 "Read-only Dependencies: None",
   * và import ngược lại sẽ tạo cycle vì `BotGatewayModule` đã import
   * `UsersModule`). Hàm này CHỈ làm phần ghi thuộc `UsersModule`
   * (`telegram_link_tokens`, `telegram_accounts`) rồi trả `{userId, hoTen,
   * email}` — không biết gì về `allowed_contexts`.
   *
   * SPEC-bot §2.2 "Idempotent Reopen by Same Actor": token đã dùng
   * (`used_at IS NOT NULL`) VÀ đúng actor cũ (`used_by_telegram_id` khớp)
   * -> trả lại binding hiện có, KHÔNG ghi gì thêm, KHÔNG báo lỗi. Token đã
   * dùng bởi actor KHÁC -> `409 TOKEN_ALREADY_USED_BY_OTHER_USER`.
   * "Không tìm thấy" và "hết hạn" đều gộp vào `400 INVALID_OR_EXPIRED_TOKEN`
   * (SPEC-api §13.2 chỉ đóng băng ĐÚNG 2 error code cho route này —
   * CONTRA-09 đã đóng: KHÔNG dùng `TOKEN_EXPIRED`/`TOKEN_NOT_FOUND`/
   * `TELEGRAM_ALREADY_LINKED` của SPEC-bot cũ, generic hoá để chống token
   * enumeration).
   */
  async linkTelegramAccount(
    tx: PrismaTransactionClient,
    input: LinkTelegramAccountInput,
  ): Promise<LinkTelegramAccountResult> {
    const tokenHash = sha256Hex(input.linkToken);
    const token = await this.usersRepo.lockLinkTokenByHash(tokenHash, { tx });

    if (!token) {
      throw new HncaException({
        code: "INVALID_OR_EXPIRED_TOKEN",
        message: "Link token not found.",
      });
    }

    if (token.usedAt !== null) {
      if (token.usedByTelegramId === input.telegramUserId) {
        // Idempotent Reopen — cùng actor bấm lại deep link, trả lại binding
        // hiện có, KHÔNG re-write telegram_accounts/token.
        return this.loadLinkedUser(token.userId, tx);
      }
      throw new HncaException({
        code: "TOKEN_ALREADY_USED_BY_OTHER_USER",
        message:
          "Link token has already been used to link a different Telegram account.",
      });
    }

    if (token.expiresAt.getTime() <= Date.now()) {
      throw new HncaException({
        code: "INVALID_OR_EXPIRED_TOKEN",
        message: "Link token has expired.",
      });
    }

    const marked = await this.usersRepo.markLinkTokenUsed(
      token.id,
      input.telegramUserId,
      { tx },
    );
    if (marked !== 1) {
      // Không thể xảy ra: `lockLinkTokenByHash` vừa giữ `FOR UPDATE` trên
      // đúng row này trong CÙNG transaction ngay phía trên — phòng vệ CAS
      // double-safety, cùng nguyên tắc `markJoinRequestExecuted` (B12).
      this.logger.warn(
        `linkTelegramAccount: CAS markLinkTokenUsed affected 0 rows for tokenId=${token.id.toString()}.`,
      );
      throw new HncaException({
        code: "TOKEN_ALREADY_USED_BY_OTHER_USER",
        message: "Link token was consumed concurrently.",
      });
    }

    try {
      await this.usersRepo.createTelegramAccount(
        {
          userId: token.userId,
          telegramUserId: input.telegramUserId,
          telegramUsername: input.telegramUsername,
        },
        { tx },
      );
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        // UNIQUE(telegram_user_id) -> danh tính Telegram này đã gắn với một
        // `nguoi_dung` KHÁC `token.userId` (CONTRA-02 invariant 1-1) —
        // đúng scenario LINK-04 "Account Conflict" (SPEC-bot).
        // UNIQUE(user_id) -> `token.userId` đã có Telegram account khác từ
        // trước — SPEC-api §13.2 chỉ đóng băng ĐÚNG 2 error code cho route
        // này, không có code riêng cho nhánh này. CONTRA-PENDING: tái dùng
        // cùng code (không tự sáng tác), ghi nhận cho Panda/SPEC đóng băng
        // rõ hơn nếu cần phân biệt UI giữa 2 nhánh.
        this.logger.warn(
          `linkTelegramAccount: P2002 creating telegram_accounts for tokenId=${token.id.toString()}, telegramUserId=${input.telegramUserId.toString()}.`,
        );
        throw new HncaException({
          code: "TOKEN_ALREADY_USED_BY_OTHER_USER",
          message: "Telegram account is already linked to a different user.",
        });
      }
      throw err;
    }

    return this.loadLinkedUser(token.userId, tx);
  }

  private async loadLinkedUser(
    userId: bigint,
    tx: PrismaTransactionClient,
  ): Promise<LinkTelegramAccountResult> {
    const user = await this.usersRepo.findById(userId, { tx });
    if (!user) {
      // Không thể xảy ra trên đường gọi từ linkTelegramAccount (userId luôn
      // đến từ token.userId, có FK NOT NULL vào nguoi_dung) — phòng vệ type
      // narrowing, không phải nhánh nghiệp vụ.
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Linked user row not found after telegram_accounts write.",
      });
    }
    return { userId: user.id, hoTen: user.hoTen, email: user.email };
  }

  private toResolvedWebUser(user: {
    id: bigint;
    authUserId: string | null;
    email: string;
    isActive: boolean;
    roles: string[];
  }): ResolvedWebUser {
    // Lỗ hổng do review độc lập bắt (2026-09-03): `is_active` được ĐỌC vào
    // `UserWithRoles` từ Phase 1 nhưng KHÔNG nơi nào kiểm ⇒ tài khoản đã vô
    // hiệu hoá vẫn đăng nhập và thao tác bình thường.
    //
    // Đặt ở ĐÂY chứ không ở từng call site: đây là phễu chung của BA ĐƯỜNG
    // VÀO PHÍA WEB (`claimUserAccount` nhánh replay, nhánh claim mới, và
    // `resolveWebUserByAuthUserId`). Nhánh web mới thêm sau cũng tự bị chặn.
    //
    // ⚠️ PHẠM VI CÓ GIỚI HẠN — sửa lại sau khi review độc lập bắt bản nháp
    // đầu ghi nhầm là "phễu chung của cả ba đường vào" (nói quá):
    // luồng **Bot Class C KHÔNG đi qua đây**.
    // `resolveBotActorByTelegramUserId` gọi thẳng `findByTelegramUserId` rồi
    // dựng `ResolvedBotActor`, nên học viên đã vô hiệu hoá VẪN dùng được bot
    // Telegram. Lỗ hổng đó CÓ TRƯỚC thay đổi này và được ghi thành nợ có tên
    // ở `.ai/KNOWN_ISSUES.md` — không vá ở đây vì đụng Bot Class C (17 route
    // production) là scope khác, cần review riêng.
    if (!user.isActive) {
      throw new HncaException({
        code: "FORBIDDEN",
        message:
          "Tài khoản của anh/chị đang bị vô hiệu hoá. Liên hệ mentor để được hỗ trợ nhé.",
      });
    }

    if (!user.authUserId) {
      // Không thể xảy ra trên đường gọi từ claimUserAccount/findByAuthUserId
      // (cả hai đều lookup BẰNG auth_user_id) — phòng vệ type narrowing.
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Resolved user unexpectedly has no auth_user_id.",
      });
    }
    return {
      userId: user.id.toString(),
      authUserId: user.authUserId,
      email: user.email,
      roles: user.roles,
    };
  }

  /**
   * R-01 `GET /v1/me` — hồ sơ của chính actor trong session.
   *
   * Ném `USER_NOT_FOUND` chứ không trả `null`: `userId` đến từ session đã resolve, nên
   * không tìm thấy row nghĩa là dữ liệu đã lệch (user bị xoá mà session còn sống) — đó là
   * sự cố cần thấy, không phải ca bình thường để nuốt im lặng.
   */
  async getMeProfile(userId: bigint): Promise<MeProfile> {
    const profile = await this.usersRepo.findMeProfile(userId);
    if (!profile) {
      throw new HncaException({
        code: "USER_NOT_FOUND",
        message: "Không tìm thấy người dùng ứng với session hiện tại.",
      });
    }
    return profile;
  }

  /**
   * `PATCH /v1/me` — chính chủ tự đặt/xoá `sdt` và chọn `danh_xung` của mình (SPEC-web §8 + §8d).
   *
   * Vì sao đường ghi này tồn tại: §2 (Account Claim) cấm admin cấp danh tính, và lệnh 7 cố ý
   * KHÔNG ghi đè hồ sơ người đã tồn tại — nên trước v4.13 không ai set được `sdt` cho người đăng
   * nhập Google trước (Google không hỏi số điện thoại). `sdt` là field chết cho tới khi có route
   * này.
   *
   * **Ghi và đọc lại nằm trong CÙNG một transaction** — bản nháp đầu để hai câu trần với lập
   * luận "chỉ một câu ghi, không có bất biến bắc qua hai câu nên transaction không mua được gì".
   * Review độc lập bác đúng chỗ đó (07/09/2026), và nó lặp lại nguyên văn sai lầm đã trả giá ở
   * `CohortsService` (xem comment `cohorts.service.ts` §"chỉ một câu ghi nên không cần
   * transaction" là SAI): `UPDATE` giữ **row lock tới lúc commit**, nên bọc transaction thật sự
   * serialize hai PATCH cạnh tranh — người ghi thứ hai chờ, rồi ghi và đọc lại giá trị của chính
   * mình. Để trần thì T1 có thể đọc ra giá trị T2 vừa ghi và trả về cho T1 một số mà T1 không hề
   * gửi lên: response nói dối về việc vừa xảy ra.
   *
   * Đọc lại bằng `findMeProfile` **trong `tx`** (không gọi `getMeProfile`, vì hàm đó không nhận
   * `tx` — đọc ngoài transaction là mất đúng thứ vừa mua).
   *
   * Trả nguyên `MeProfile` (shape R-01) thay vì `void`: client thấy ngay giá trị ĐÃ NẰM TRONG DB
   * mà không phải gọi thêm `GET /v1/me`, và giá trị đó là của DB chứ không phải tiếng vọng của
   * body vừa gửi lên.
   */
  async updateMyProfile(
    userId: bigint,
    sdt: string | null,
    danhXung?: DanhXung | null,
  ): Promise<MeProfile> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const affected = await this.usersRepo.updateSdt(userId, sdt, { tx });
        if (affected === 0) {
          // Row biến mất trong khi session còn sống. Không nuốt im lặng thành "đã lưu" — người
          // dùng sẽ tin số đã được ghi trong khi không có row nào nhận nó.
          throw new HncaException({
            code: "USER_NOT_FOUND",
            message: "Không tìm thấy người dùng ứng với session hiện tại.",
          });
        }

        // `danhXung` vắng mặt = không đụng cột; `null` = học viên chọn lại "chưa chọn".
        if (danhXung !== undefined) {
          await this.usersRepo.updateDanhXung(userId, danhXung, { tx });
        }

        const profile = await this.usersRepo.findMeProfile(userId, { tx });
        if (!profile) {
          // Không thể xảy ra khi `affected > 0` trong CÙNG transaction (row đang bị chính ta khoá)
          // — phòng vệ, và nếu nổ thì đó là một giả định nền đã sai, phải thấy chứ không nuốt.
          throw new HncaException({
            code: "USER_NOT_FOUND",
            message: "Không tìm thấy người dùng ứng với session hiện tại.",
          });
        }
        return profile;
      });
    } catch (err) {
      if (isSdtTakenError(err)) {
        throw new HncaException({
          code: "SDT_TAKEN",
          message: "Số điện thoại này đã được một tài khoản khác dùng.",
        });
      }
      throw err;
    }
  }

  /** `PATCH /v1/me/gioi-thieu` — chính chủ tự đặt hoặc xoá câu giới thiệu ngắn hiện ở trang tác giả. Trả giá trị đã nằm trong DB. */
  async capNhatGioiThieuNgan(userId: bigint, gioiThieuNgan: string | null): Promise<string | null> {
    const affected = await this.usersRepo.updateGioiThieuNgan(userId, gioiThieuNgan);
    if (affected === 0) {
      throw new HncaException({ code: "USER_NOT_FOUND", message: "Không tìm thấy người dùng ứng với session hiện tại." });
    }
    return gioiThieuNgan;
  }
}
