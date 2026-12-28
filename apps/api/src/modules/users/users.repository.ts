import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";
import type { RepositoryContext } from "../../common/database/base.repository";
import { doiTienTo0084 } from "../../common/utils/sdt.util";
import { STAFF_ROLES } from "./users.types";
import type {
  DanhXung,
  KenhBaoTatHoi,
  MeProfile,
  QuyenHoiBeThong,
  ProvisionStudentInput,
  TelegramLinkTokenRecord,
  UserWithRoles,
} from "./users.types";

/**
 * Physical writer của `he_thong.nguoi_dung`, `user_roles`, `telegram_accounts`
 * là `hnca-api` (§4 Ownership Matrix). Module này là logical consumer duy nhất
 * — không module nào khác được query trực tiếp 3 bảng này.
 */
@Injectable()
export class UsersRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByAuthUserId(
    authUserId: string,
    ctx: RepositoryContext = {},
  ): Promise<UserWithRoles | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.nguoiDung.findUnique({
      where: { authUserId },
      include: { roles: true },
    });
    if (!row) return null;
    return {
      id: row.id,
      authUserId: row.authUserId,
      email: row.email,
      hoTen: row.hoTen,
      isActive: row.isActive,
      roles: row.roles.map((r) => r.role),
    };
  }

  async findCohortStaffCandidates(cohortId: bigint, ctx: RepositoryContext = {}): Promise<Array<{ id: bigint; hoTen: string }>> {
    const client = ctx.tx ?? this.prisma;
    return client.nguoiDung.findMany({
      where: {
        roles: { some: { role: { in: ["trainer", "mentor", "academic_admin"] } } },
        trainerAssignments: { none: { cohortId } },
      },
      select: { id: true, hoTen: true },
      orderBy: [{ hoTen: "asc" }, { id: "asc" }],
    });
  }

  /**
   * R-01 `GET /v1/me` — hồ sơ của chính actor trong session.
   *
   * `select` tường minh theo §8b.3: cấm `SELECT *`, cấm trả thẳng entity Prisma ra controller.
   * Cột nhạy cảm thêm vào bảng sau này sẽ tự rò rỉ nếu dùng `SELECT *`.
   *
   * Lấy `telegramUsername` kèm luôn trong cùng một query (quan hệ 1-1) — không phải 2 vòng
   * đi-về DB, và KHÔNG trả `telegramUserId` (SPEC cấm tường minh).
   */
  async findMeProfile(
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<MeProfile | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.nguoiDung.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        hoTen: true,
        avatarUrl: true,
        sdt: true,
        danhXung: true,
        roles: { select: { role: true } },
        telegramAccount: { select: { telegramUsername: true } },
      },
    });
    if (!row) return null;
    const gioiThieu = await client.$queryRaw<Array<{ gioi_thieu_ngan: string | null }>>`
      SELECT gioi_thieu_ngan FROM he_thong.nguoi_dung WHERE id = ${userId}`;
    return {
      id: row.id,
      email: row.email,
      hoTen: row.hoTen,
      avatarUrl: row.avatarUrl,
      sdt: row.sdt,
      danhXung: row.danhXung === "anh" || row.danhXung === "chi" ? row.danhXung : null,
      gioiThieuNgan: gioiThieu[0]?.gioi_thieu_ngan ?? null,
      roles: row.roles.map((r) => r.role),
      telegramLinked: row.telegramAccount !== null,
      telegramUsername: row.telegramAccount?.telegramUsername ?? null,
    };
  }

  /**
   * `PATCH /v1/me` — ghi `sdt` lên CHÍNH row của actor (SPEC-web §8 + §8d, v4.13).
   *
   * `WHERE id = :userId` là toàn bộ authorization của câu này: `userId` luôn đến từ session đã
   * resolve, KHÔNG bao giờ từ body (§8b.2 nguyên tắc 3). Không có tham số nào khác trỏ được sang
   * row người khác.
   *
   * Trả **số row bị ảnh hưởng** thay vì `void`, cùng convention `claimAccountAtomic`: `0` là tín
   * hiệu row không còn tồn tại (session sống sót lâu hơn user) — Service dịch thành
   * `404 USER_NOT_FOUND` thay vì báo thành công cho một lần ghi không xảy ra.
   *
   * `updated_at = now()` phải viết tay: đây là `$executeRaw`, không đi qua `@updatedAt` của
   * Prisma. Bỏ sót là để hồ sơ đổi mà dấu thời gian đứng im.
   */
  async updateSdt(
    userId: bigint,
    sdt: string | null,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    return client.$executeRaw`
      UPDATE he_thong.nguoi_dung
      SET sdt = ${sdt === null ? null : doiTienTo0084(sdt)}, updated_at = now()
      WHERE id = ${userId}
    `;
  }

  /**
   * `PATCH /v1/me` — ghi `danh_xung` lên CHÍNH row của actor, cùng `WHERE id = :userId` và cùng
   * quy ước trả số row như `updateSdt`. Giá trị hợp lệ do Zod và CHECK `nguoi_dung_danh_xung_check`
   * giữ.
   */
  async updateDanhXung(
    userId: bigint,
    danhXung: DanhXung | null,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    return client.$executeRaw`
      UPDATE he_thong.nguoi_dung
      SET danh_xung = ${danhXung}, updated_at = now()
      WHERE id = ${userId}
    `;
  }

  /** `gioiThieuNgan` đã trim, `null` khi trống; CHECK `chk_nguoi_dung_gioi_thieu_ngan` giữ cận 300 ký tự. Trả số dòng đổi. */
  async updateGioiThieuNgan(
    userId: bigint,
    gioiThieuNgan: string | null,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    return client.$executeRaw`
      UPDATE he_thong.nguoi_dung
      SET gioi_thieu_ngan = ${gioiThieuNgan}, updated_at = now()
      WHERE id = ${userId}
    `;
  }

  async findById(
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<UserWithRoles | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.nguoiDung.findUnique({
      where: { id: userId },
      include: { roles: true },
    });
    if (!row) return null;
    return {
      id: row.id,
      authUserId: row.authUserId,
      email: row.email,
      hoTen: row.hoTen,
      isActive: row.isActive,
      roles: row.roles.map((r) => r.role),
    };
  }

  /**
   * Class C actor resolution (§8.2) — tra `telegram_accounts` bằng
   * `telegram_user_id` (index nóng nhất hệ thống, migration 001 dòng 89),
   * trả kèm roles để guard gán thẳng vào `req.actor`.
   */
  async findByTelegramUserId(
    telegramUserId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<UserWithRoles | null> {
    const client = ctx.tx ?? this.prisma;
    const account = await client.telegramAccount.findUnique({
      where: { telegramUserId },
      include: { user: { include: { roles: true } } },
    });
    if (!account) return null;
    return {
      id: account.user.id,
      authUserId: account.user.authUserId,
      email: account.user.email,
      hoTen: account.user.hoTen,
      isActive: account.user.isActive,
      roles: account.user.roles.map((r) => r.role),
    };
  }

  async findByActiveZaloUserId(
    zaloUserId: string,
    ctx: RepositoryContext = {},
  ): Promise<Pick<UserWithRoles, "id" | "isActive" | "roles" | "hoTen"> & { danhXung: string | null } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint; isActive: boolean; roles: string[]; hoTen: string; danhXung: string | null }>>`
      SELECT u.id,
             u.is_active AS "isActive",
             u.ho_ten AS "hoTen",
             u.danh_xung AS "danhXung",
             COALESCE(array_agg(ur.role::text) FILTER (WHERE ur.role IS NOT NULL), ARRAY[]::text[]) AS roles
      FROM he_thong.zalo_links zl
      JOIN he_thong.nguoi_dung u ON u.id = zl.user_id
      LEFT JOIN he_thong.user_roles ur ON ur.user_id = u.id
      WHERE zl.zalo_user_id = ${zaloUserId}
        AND zl.unlinked_at IS NULL
        AND u.is_active = true
        AND EXISTS (
          SELECT 1
          FROM he_thong.user_roles eligible_role
          WHERE eligible_role.user_id = u.id
            AND eligible_role.role IN ('student', 'trainer', 'mentor', 'academic_admin', 'finance_admin', 'super_admin')
        )
      GROUP BY u.id, u.is_active, u.ho_ten, u.danh_xung
    `;
    const row = rows[0];
    return row ?? null;
  }

  async findCohortIdForZaloGroup(
    zaloChatId: string,
    ctx: RepositoryContext = {},
  ): Promise<bigint | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ cohort_id: bigint }>>`
      SELECT cohort_id
      FROM he_thong.zalo_group_cohorts
      WHERE zalo_chat_id = ${zaloChatId}
      LIMIT 1
    `;
    return rows[0]?.cohort_id ?? null;
  }

  async findActiveZaloStaffGroup(zaloChatId: string, ctx: RepositoryContext = {}): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ one: number }>>`
      SELECT 1 AS one FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = ${zaloChatId} AND removed_at IS NULL LIMIT 1
    `;
    return rows.length > 0;
  }

  async findByActiveZaloStaffUserId(zaloUserId: string, ctx: RepositoryContext = {}): Promise<Pick<UserWithRoles, "id" | "isActive" | "roles" | "hoTen"> & { danhXung: string | null } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint; isActive: boolean; roles: string[]; hoTen: string; danhXung: string | null }>>`
      SELECT u.id, u.is_active AS "isActive", u.ho_ten AS "hoTen", u.danh_xung AS "danhXung", COALESCE(array_agg(ur.role::text) FILTER (WHERE ur.role IS NOT NULL), ARRAY[]::text[]) AS roles
      FROM he_thong.zalo_links zl JOIN he_thong.nguoi_dung u ON u.id = zl.user_id LEFT JOIN he_thong.user_roles ur ON ur.user_id = u.id
      WHERE zl.zalo_user_id = ${zaloUserId} AND zl.unlinked_at IS NULL AND u.is_active = true
      GROUP BY u.id, u.is_active, u.ho_ten, u.danh_xung
      HAVING bool_or(ur.role IN ('trainer','mentor','academic_admin','finance_admin','super_admin'))
    `;
    return rows[0] ?? null;
  }

  /** One statement intentionally combines an active Zalo link, active account, and either a
   * student enrollment in this cohort or any staff role (`STAFF_ROLES`, no assignment needed).
   * Returning null for every miss lets the route give indistinguishable denials to strangers and
   * known non-members. */
  async findByActiveZaloUserIdInCohort(
    zaloUserId: string,
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<Pick<UserWithRoles, "id" | "isActive" | "roles" | "hoTen"> & { danhXung: string | null } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint; isActive: boolean; roles: string[]; hoTen: string; danhXung: string | null }>>`
      SELECT u.id,
             u.is_active AS "isActive",
             u.ho_ten AS "hoTen",
             u.danh_xung AS "danhXung",
             COALESCE(array_agg(ur.role::text) FILTER (WHERE ur.role IS NOT NULL), ARRAY[]::text[]) AS roles
      FROM he_thong.zalo_links zl
      JOIN he_thong.nguoi_dung u ON u.id = zl.user_id
      LEFT JOIN he_thong.user_roles ur ON ur.user_id = u.id
      WHERE zl.zalo_user_id = ${zaloUserId}
        AND zl.unlinked_at IS NULL
        AND u.is_active = true
        AND (
          EXISTS (
            SELECT 1
            FROM lop_hoc.enrollments e
            WHERE e.user_id = u.id
              AND e.cohort_id = ${cohortId}
              AND e.status IN ('active', 'completed', 'suspended')
              AND EXISTS (
                SELECT 1
                FROM he_thong.user_roles student_role
                WHERE student_role.user_id = u.id
                  AND student_role.role = 'student'
              )
          )
          OR EXISTS (
            SELECT 1
            FROM he_thong.user_roles staff_role
            WHERE staff_role.user_id = u.id
              AND staff_role.role::text IN (${Prisma.join([...STAFF_ROLES])})
          )
        )
      GROUP BY u.id, u.is_active, u.ho_ten, u.danh_xung
    `;
    return rows[0] ?? null;
  }

  /**
   * Account Claim Facade atomic update — SPEC-web v4.8 §3.1 (dòng 51),
   * nguyên văn: chỉ claim nếu email khớp normalized VÀ (chưa claim HOẶC đã
   * claim đúng bằng chính auth_user_id này — idempotent replay-safe).
   *
   * Raw SQL bắt buộc: Prisma updateMany không diễn tả được OR-condition
   * kèm expression index `lower(trim(email))` một cách an toàn theo đúng
   * migration 001 (uq_users_email_normalized).
   *
   * @returns số row bị ảnh hưởng. 0 = không tìm thấy user theo email HOẶC
   *          email đã bị claim bởi auth_user_id KHÁC (xung đột) — caller
   *          (UsersService) chịu trách nhiệm phân biệt hai case này.
   */
  async claimAccountAtomic(
    authUserId: string,
    verifiedEmail: string,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.$executeRaw`
      UPDATE he_thong.nguoi_dung
      SET auth_user_id = ${authUserId}, updated_at = now()
      WHERE lower(trim(email)) = lower(trim(${verifiedEmail}))
        AND (auth_user_id IS NULL OR auth_user_id = ${authUserId})
    `;
    return result;
  }

  /**
   * Phân biệt hai lý do `claimAccountAtomic` trả 0 row (`.ai/DR-auth-google-bootstrap.md`
   * D3): "chưa được ghi danh" vs "email đã bị danh tính khác chiếm".
   *
   * Chuẩn hoá `lower(trim(...))` phải KHỚP CHÍNH XÁC với `claimAccountAtomic`
   * và với bất biến DDL `uq_users_email_normalized ON (lower(trim(email)))` —
   * lệch cách chuẩn hoá sẽ cho ra kết luận ngược (báo "chưa ghi danh" trong
   * khi row có thật, chỉ khác khoảng trắng/hoa thường).
   */
  async existsByNormalizedEmail(
    email: string,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ one: number }>>`
      SELECT 1 AS one
      FROM he_thong.nguoi_dung
      WHERE lower(trim(email)) = lower(trim(${email}))
      LIMIT 1
    `;
    return rows.length > 0;
  }

  /**
   * API-BOT-01 (§18 Row-Lock Matrix "Telegram Account Link" — khoá
   * `telegram_link_tokens`). `SELECT ... FOR UPDATE` bắt buộc (Prisma
   * `findUnique` không hỗ trợ `FOR UPDATE`, cùng pattern
   * `CommercialRepository.lockOrderForUpdate`) — token này quyết định
   * nhánh nghiệp vụ (mới / reopen / conflict), phải khoá row trước khi
   * Service đọc để tránh hai request cùng token race nhau.
   */
  /**
   * Lệnh 7 (`POST /v1/enrollments`) — tìm học viên theo email ĐÃ CHUẨN HOÁ.
   *
   * `lower(trim(email))` phải KHỚP CHÍNH XÁC bất biến DDL
   * `uq_users_email_normalized ON (lower(trim(email)))` và khớp
   * `claimAccountAtomic`/`existsByNormalizedEmail` ở trên. Lệch cách chuẩn hoá
   * là tạo được HAI row cho cùng một người (một "A@x.com", một "a@x.com"),
   * rồi Account Claim lúc Panda đăng nhập Google sẽ gắn vào row nào không ai
   * đoán được. Prisma không diễn đạt được index trên biểu thức ⇒ `$queryRaw`.
   */
  async findByNormalizedEmail(
    email: string,
    ctx: RepositoryContext = {},
  ): Promise<{
    id: bigint;
    email: string;
    hoTen: string;
    sdt: string | null;
  } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{ id: bigint; email: string; ho_ten: string; sdt: string | null }>
    >`
      SELECT id, email, ho_ten, sdt
      FROM he_thong.nguoi_dung
      WHERE lower(trim(email)) = lower(trim(${email}))
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      hoTen: row.ho_ten,
      sdt: row.sdt,
    };
  }

  /**
   * Lệnh 7 — tạo học viên với `auth_user_id = NULL`, KHÔNG ném nếu email đã
   * tồn tại (trả `null` thay vì `P2002`).
   *
   * `auth_user_id = NULL` là BẮT BUỘC, không phải bỏ sót (§8 + §2 SPEC-web):
   * admin KHÔNG BAO GIỜ cấp danh tính. Row được tạo trước, học viên tự gắn
   * `auth_user_id` khi đăng nhập Google lần đầu qua Account Claim. Gán sẵn
   * một giá trị ở đây là mở đường chiếm danh tính người khác.
   *
   * `ON CONFLICT DO NOTHING` chứ không phải `INSERT` trần — review độc lập
   * bắt (2026-09-05): hai request ghi danh CÙNG một email vào HAI cohort KHÁC
   * NHAU giữ hai row-lock cohort khác nhau, nên không có gì serialize chúng
   * với nhau; cả hai cùng thấy "email chưa có" rồi cùng INSERT. Với `INSERT`
   * trần, request thua nhận `P2002` từ `uq_users_email_normalized` và rơi ra
   * ngoài thành **500**, trong khi đúng nghĩa nghiệp vụ chỉ là "người này đã
   * có sẵn". Khoá row cohort KHÔNG che được ca này vì hai cohort khác nhau.
   *
   * Phải `$queryRaw`: Prisma không diễn đạt được `ON CONFLICT` trên index
   * BIỂU THỨC (`uq_users_email_normalized ON (lower(trim(email)))`), và
   * `upsert` của Prisma lại là check-then-write ở tầng client — đúng cái đang
   * phải bỏ.
   */
  async createStudentUserIfAbsent(
    input: ProvisionStudentInput,
    ctx: RepositoryContext = {},
  ): Promise<{
    id: bigint;
    email: string;
    hoTen: string;
    sdt: string | null;
  } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{ id: bigint; email: string; ho_ten: string; sdt: string | null }>
    >`
      INSERT INTO he_thong.nguoi_dung (email, ho_ten, sdt, auth_user_id)
      VALUES (${input.email}, ${input.hoTen}, ${input.sdt == null ? null : doiTienTo0084(input.sdt)}, NULL)
      ON CONFLICT ((lower(trim(email)))) DO NOTHING
      RETURNING id, email, ho_ten, sdt
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      hoTen: row.ho_ten,
      sdt: row.sdt,
    };
  }

  /**
   * Lệnh 7 — cấp role, IDEMPOTENT theo `UNIQUE(user_id, role)`.
   *
   * Người đã có role `student` từ lớp trước ghi danh lớp mới là chuyện bình
   * thường; ném lỗi trùng ở đây sẽ chặn đúng ca đó. `skipDuplicates` biến
   * lần cấp thứ hai thành no-op thay vì P2002.
   */
  async grantRoleIfMissing(
    userId: bigint,
    role: string,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.userRole.createMany({
      data: [{ userId, role }],
      skipDuplicates: true,
    });
  }

  async lockLinkTokenByHash(
    tokenHash: string,
    ctx: RepositoryContext = {},
  ): Promise<TelegramLinkTokenRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        user_id: bigint;
        expires_at: Date;
        used_at: Date | null;
        used_by_telegram_id: bigint | null;
      }>
    >`
      SELECT id, user_id, expires_at, used_at, used_by_telegram_id
      FROM he_thong.telegram_link_tokens
      WHERE token_hash = ${tokenHash}
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      expiresAt: row.expires_at,
      usedAt: row.used_at,
      usedByTelegramId: row.used_by_telegram_id,
    };
  }

  /**
   * CAS `UPDATE ... WHERE used_at IS NULL` — chống consume 2 lần cho cùng
   * một token. Phòng vệ double-safety dù `lockLinkTokenByHash` đã giữ
   * `FOR UPDATE` trên đúng row này trong cùng transaction (cùng nguyên tắc
   * `BotGatewayRepo.markJoinRequestExecuted`, B12).
   */
  async markLinkTokenUsed(
    id: bigint,
    telegramUserId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.telegramLinkToken.updateMany({
      where: { id, usedAt: null },
      data: { usedAt: new Date(), usedByTelegramId: telegramUserId },
    });
    return result.count;
  }

  /**
   * B15 — reverse lookup (`user_id -> telegram_user_id`), hướng NGƯỢC với
   * `findByTelegramUserId`. Dùng bởi `EscalationsModule` orchestration (qua
   * `BotGatewayIngressService`, API-BOT-13 `staff-reply` response field
   * `student_telegram_user_id`) — `EscalationsModule` không có quyền đọc
   * `telegram_accounts` trực tiếp (§12 Ownership Matrix), cùng nguyên tắc
   * "All Domain Facades" mà `BotGatewayIngressService` đã áp dụng cho mọi
   * cross-module read khác.
   */
  async findTelegramUserIdByUserId(
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<bigint | null> {
    const client = ctx.tx ?? this.prisma;
    const account = await client.telegramAccount.findUnique({
      where: { userId },
      select: { telegramUserId: true },
    });
    return account?.telegramUserId ?? null;
  }

  /**
   * INSERT `telegram_accounts`. Có thể P2002 trên `user_id` HOẶC
   * `telegram_user_id` (cả hai đều UNIQUE — CONTRA-02, migration 001 dòng
   * 79-86). Caller (`UsersService.linkTelegramAccount`) chịu trách nhiệm
   * bắt lỗi và map error code — Repository không quyết định nghiệp vụ.
   */
  async createTelegramAccount(
    input: {
      userId: bigint;
      telegramUserId: bigint;
      telegramUsername: string | null;
    },
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.telegramAccount.create({
      data: {
        userId: input.userId,
        telegramUserId: input.telegramUserId,
        telegramUsername: input.telegramUsername,
      },
    });
  }

  /**
   * Quyền hỏi Bé Thông của một người (`.ai/DC-lop-tat-hoi-be-thong.md` §3 T1), một câu SQL:
   * staff ⇒ `duoc_hoi`; có ghi danh `active` ở lớp bật cờ chưa kết thúc ⇒ `duoc_hoi`; không có ca đó
   * nhưng có ghi danh ở lớp bật cờ mà `completed` hoặc lớp đã kết thúc ⇒ `het_khoa`; còn lại (kể cả chỉ
   * có ghi danh pending/suspended/withdrawn/deferred/transferred/refunded) ⇒ `lop_tat`.
   * `now` tiêm vào để test không phụ thuộc giờ máy.
   */
  async quyenHoiBeThong(userId: bigint, now: Date): Promise<QuyenHoiBeThong> {
    const rows = await this.prisma.$queryRaw<Array<{ is_staff: boolean; con_hoi: boolean; het: boolean }>>`
      WITH lop AS (
        SELECT c.cho_phep_hoi_be_thong AS bat, e.status = 'completed' OR ${lopDaKetThucSql(now)} AS ket_thuc
        FROM lop_hoc.enrollments e
        JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
        WHERE e.user_id = ${userId} AND e.status IN ('active', 'completed')
      )
      SELECT
        EXISTS (
          SELECT 1 FROM he_thong.user_roles ur
          WHERE ur.user_id = ${userId} AND ur.role::text IN (${Prisma.join([...STAFF_ROLES])})
        ) AS is_staff,
        COALESCE(bool_or(bat AND NOT ket_thuc), false) AS con_hoi,
        COALESCE(bool_or(bat AND ket_thuc), false) AS het
      FROM lop
    `;
    const row = rows[0];
    if (row?.is_staff || row?.con_hoi) return "duoc_hoi";
    return row?.het ? "het_khoa" : "lop_tat";
  }

  /** Trạng thái hỏi Bé Thông của chính một lớp (dùng cho nhóm Zalo của lớp). */
  async lopConHoiDuoc(cohortId: bigint, now: Date): Promise<QuyenHoiBeThong> {
    const rows = await this.prisma.$queryRaw<Array<{ bat: boolean; ket_thuc: boolean }>>`
      SELECT c.cho_phep_hoi_be_thong AS bat, ${lopDaKetThucSql(now)} AS ket_thuc
      FROM lop_hoc.cohorts c
      WHERE c.id = ${cohortId}
    `;
    const row = rows[0];
    if (!row || !row.bat) return "lop_tat";
    return row.ket_thuc ? "het_khoa" : "duoc_hoi";
  }

  /**
   * Giành chỗ báo "Bé Thông tạm dừng hỏi đáp" bằng MỘT câu ghi: chỉ được báo khi chưa có hàng,
   * hoặc lần báo trước đã qua mốc. 1-1: mốc là 24 giờ cuộn (`bao_luc <= now - 24h`). Nhóm: mốc là
   * 0h hôm nay giờ VN (`bao_luc < 0h`, nên lần báo đúng 0h00 vẫn chặn cả ngày). Hai lời giành đồng
   * thời: Postgres khoá hàng xung đột, đúng một bên nhận hàng trả về.
   */
  async giuChoBaoTatHoi(kenh: KenhBaoTatHoi, khoa: string, now: Date): Promise<boolean> {
    const moc = kenh === "zalo_1_1"
      ? Prisma.sql`be_thong_tat_hoi_da_bao.bao_luc <= ${now}::timestamptz - interval '24 hours'`
      : Prisma.sql`be_thong_tat_hoi_da_bao.bao_luc < (date_trunc('day', ${now}::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')`;
    const rows = await this.prisma.$queryRaw<Array<{ ok: number }>>`
      INSERT INTO he_thong.be_thong_tat_hoi_da_bao (kenh, khoa, bao_luc)
      VALUES (${kenh}, ${khoa}, ${now}::timestamptz)
      ON CONFLICT (kenh, khoa) DO UPDATE SET bao_luc = EXCLUDED.bao_luc
        WHERE ${moc}
      RETURNING 1 AS ok
    `;
    return rows.length === 1;
  }
}

/**
 * Lớp đã kết thúc khi giờ VN hiện tại `>=` 0h ngày sau ngày kết thúc — cả ngày kết thúc vẫn hỏi
 * được. Ngày kết thúc là `end_date`, rỗng thì lấy ngày (giờ VN) của buổi muộn nhất; rỗng cả hai ⇒
 * chưa kết thúc. Biểu thức tham chiếu alias `c` của `lop_hoc.cohorts`.
 */
function lopDaKetThucSql(now: Date): Prisma.Sql {
  return Prisma.sql`COALESCE(
    (${now}::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh') >= (
      COALESCE(
        c.end_date,
        (SELECT (max(s.session_date) AT TIME ZONE 'Asia/Ho_Chi_Minh')::date FROM lop_hoc.cohort_sessions s WHERE s.cohort_id = c.id)
      ) + 1
    )::timestamp,
    false
  )`;
}
