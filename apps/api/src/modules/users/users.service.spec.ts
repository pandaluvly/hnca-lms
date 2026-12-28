import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { PrismaService } from "../../common/database/prisma.service";
import type { UsersRepository } from "./users.repository";
import { UsersService } from "./users.service";

function makeRepo(overrides: Partial<UsersRepository> = {}) {
  return {
    claimAccountAtomic: jest.fn(),
    existsByNormalizedEmail: jest.fn(),
    findByAuthUserId: jest.fn(),
    findById: jest.fn(),
    findByTelegramUserId: jest.fn(),
    findByActiveZaloUserId: jest.fn(),
    findTelegramUserIdByUserId: jest.fn(),
    lockLinkTokenByHash: jest.fn(),
    markLinkTokenUsed: jest.fn(),
    createTelegramAccount: jest.fn(),
    findMeProfile: jest.fn(),
    updateSdt: jest.fn(),
    ...overrides,
  } as unknown as UsersRepository;
}

describe("UsersService.resolveZaloActor", () => {
  it.each([
    [null, { status: "not_linked" }],
    [{ id: 2n, isActive: true, roles: ["student"] }, { status: "ok", actor: { userId: "2", roles: ["student"] } }],
  ])("maps repository result to Zalo actor resolution", async (row, expected) => {
    const findByActiveZaloUserId = jest.fn().mockResolvedValue(row);
    const service = new UsersService(makeRepo({ findByActiveZaloUserId }), makeFakePrisma());
    await expect(service.resolveZaloActor("zalo-user")).resolves.toEqual(expected);
    expect(findByActiveZaloUserId).toHaveBeenCalledWith("zalo-user");
  });
});

/**
 * `PrismaService` giả — chỉ cần `$transaction`, và nó chạy callback NGAY với một `tx` giả.
 *
 * Không giả lập "transaction thật": test này canh việc service CÓ bọc transaction và có truyền
 * `tx` xuống repository, chứ không canh hành vi khoá row của Postgres (thứ chỉ đo được trên DB
 * thật). Callback chạy ngay nên lỗi ném ra trong đó vẫn nổi lên đúng như hàng thật.
 */
function makeFakePrisma() {
  return {
    $transaction: jest.fn(async (cb: (tx: unknown) => unknown) => cb(FAKE_TX)),
  } as unknown as PrismaService;
}

/** `tx` giả — service chỉ truyền xuyên qua Repository, không tự dùng Prisma API nào của `tx`. */
const FAKE_TX = { marker: "fake-tx" } as unknown as PrismaTransactionClient;

const P2002 = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
  code: "P2002",
  clientVersion: "test",
});

describe("UsersService.claimUserAccount", () => {
  it("claim thành công (affected=1) -> trả ResolvedWebUser", async () => {
    const repo = makeRepo({
      claimAccountAtomic: jest.fn().mockResolvedValue(1),
      findByAuthUserId: jest.fn().mockResolvedValue({
        id: 42n,
        authUserId: "auth_1",
        email: "student@example.com",
        hoTen: "Nguyen Van A",
        isActive: true,
        roles: ["student"],
      }),
    });
    const service = new UsersService(repo, makeFakePrisma());

    const result = await service.claimUserAccount(
      "auth_1",
      "student@example.com",
    );

    expect(result).toEqual({
      userId: "42",
      authUserId: "auth_1",
      email: "student@example.com",
      roles: ["student"],
    });
  });

  it("replay idempotent (affected=0 nhưng đã claim đúng auth_user_id này trước đó) -> vẫn trả user, không throw", async () => {
    const repo = makeRepo({
      claimAccountAtomic: jest.fn().mockResolvedValue(0),
      findByAuthUserId: jest.fn().mockResolvedValue({
        id: 42n,
        authUserId: "auth_1",
        email: "student@example.com",
        hoTen: "Nguyen Van A",
        isActive: true,
        roles: ["student"],
      }),
    });
    const service = new UsersService(repo, makeFakePrisma());

    const result = await service.claimUserAccount(
      "auth_1",
      "student@example.com",
    );

    expect(result.userId).toBe("42");
  });

  // `.ai/DR-auth-google-bootstrap.md` D3 (Panda duyệt 2026-09-03) đóng
  // CONTRA-PENDING cũ: trước đây CẢ HAI nhánh dưới đây đều trả cùng một
  // `UNPROCESSABLE_ENTITY`, nên học viên bị tắc không biết vì sao. Hai test
  // này khoá đúng chỗ phân biệt — xoá một trong hai là mở lại lỗ hổng.

  it("affected=0, KHÔNG có nguoi_dung nào mang email đó -> ACCOUNT_NOT_PROVISIONED (403, chưa được ghi danh)", async () => {
    const repo = makeRepo({
      claimAccountAtomic: jest.fn().mockResolvedValue(0),
      findByAuthUserId: jest.fn().mockResolvedValue(null),
      existsByNormalizedEmail: jest.fn().mockResolvedValue(false),
    });
    const service = new UsersService(repo, makeFakePrisma());

    await expect(
      service.claimUserAccount("auth_2", "nobody@example.com"),
    ).rejects.toMatchObject({
      code: "ACCOUNT_NOT_PROVISIONED",
    } as Partial<HncaException>);
  });

  it("affected=0 nhưng CÓ nguoi_dung mang email đó -> EMAIL_ALREADY_CLAIMED (409, xung đột danh tính)", async () => {
    const repo = makeRepo({
      claimAccountAtomic: jest.fn().mockResolvedValue(0),
      findByAuthUserId: jest.fn().mockResolvedValue(null),
      existsByNormalizedEmail: jest.fn().mockResolvedValue(true),
    });
    const service = new UsersService(repo, makeFakePrisma());

    await expect(
      service.claimUserAccount("auth_2", "taken@example.com"),
    ).rejects.toMatchObject({
      code: "EMAIL_ALREADY_CLAIMED",
    } as Partial<HncaException>);
  });

  it("replay idempotent KHÔNG được hỏi existsByNormalizedEmail — nhánh đó phải thoát sớm", async () => {
    const existsByNormalizedEmail = jest.fn();
    const repo = makeRepo({
      claimAccountAtomic: jest.fn().mockResolvedValue(0),
      findByAuthUserId: jest.fn().mockResolvedValue({
        id: 42n,
        authUserId: "auth_1",
        email: "student@example.com",
        hoTen: "Nguyen Van A",
        isActive: true,
        roles: ["student"],
      }),
      existsByNormalizedEmail,
    });
    const service = new UsersService(repo, makeFakePrisma());

    await service.claimUserAccount("auth_1", "student@example.com");

    expect(existsByNormalizedEmail).not.toHaveBeenCalled();
  });
});

describe("UsersService — chặn tài khoản đã vô hiệu hoá & xung đột danh tính", () => {
  // Cả hai lỗ hổng dưới đây do review độc lập bắt (Claude Opus qua Fleet,
  // 2026-09-03). Trước đó không test nào phủ.

  it("is_active = false -> FORBIDDEN, KHÔNG cho đăng nhập (lỗ hổng: cột này đọc từ Phase 1 mà chưa ai kiểm)", async () => {
    const repo = makeRepo({
      claimAccountAtomic: jest.fn().mockResolvedValue(1),
      findByAuthUserId: jest.fn().mockResolvedValue({
        id: 9n,
        authUserId: "auth_9",
        email: "disabled@example.com",
        hoTen: "Da vo hieu hoa",
        isActive: false,
        roles: ["student"],
      }),
    });
    const service = new UsersService(repo, makeFakePrisma());

    await expect(
      service.claimUserAccount("auth_9", "disabled@example.com"),
    ).rejects.toMatchObject({ code: "FORBIDDEN" } as Partial<HncaException>);
  });

  it("resolveWebUserByAuthUserId cũng chặn is_active = false — phễu chung, không nhánh nào lách được", async () => {
    const repo = makeRepo({
      findByAuthUserId: jest.fn().mockResolvedValue({
        id: 9n,
        authUserId: "auth_9",
        email: "disabled@example.com",
        hoTen: "Da vo hieu hoa",
        isActive: false,
        roles: ["student"],
      }),
    });
    const service = new UsersService(repo, makeFakePrisma());

    await expect(
      service.resolveWebUserByAuthUserId("auth_9"),
    ).rejects.toMatchObject({ code: "FORBIDDEN" } as Partial<HncaException>);
  });

  it("P2002 khi auth_user_id đã gắn nguoi_dung khác -> EMAIL_ALREADY_CLAIMED (409), KHÔNG phải 500", async () => {
    const repo = makeRepo({
      claimAccountAtomic: jest.fn().mockRejectedValue(P2002),
    });
    const service = new UsersService(repo, makeFakePrisma());

    await expect(
      service.claimUserAccount("auth_trung", "x@example.com"),
    ).rejects.toMatchObject({
      code: "EMAIL_ALREADY_CLAIMED",
    } as Partial<HncaException>);
  });
});

describe("UsersService.linkTelegramAccount", () => {
  const BASE_INPUT = {
    linkToken: "a".repeat(20),
    telegramUserId: 987654321n,
    telegramUsername: "hung_ai",
  };
  const BASE_TOKEN = {
    id: 5n,
    userId: 42n,
    expiresAt: new Date(Date.now() + 60_000),
    usedAt: null,
    usedByTelegramId: null,
  };
  const BASE_USER = {
    id: 42n,
    authUserId: "auth_1",
    email: "student@example.com",
    hoTen: "Nguyen Van A",
    isActive: true,
    roles: ["student"],
  };

  it("token mới, chưa dùng -> mark used + INSERT telegram_accounts, trả {userId, hoTen, email}", async () => {
    const repo = makeRepo({
      lockLinkTokenByHash: jest.fn().mockResolvedValue(BASE_TOKEN),
      markLinkTokenUsed: jest.fn().mockResolvedValue(1),
      createTelegramAccount: jest.fn().mockResolvedValue(undefined),
      findById: jest.fn().mockResolvedValue(BASE_USER),
    });
    const service = new UsersService(repo, makeFakePrisma());

    const result = await service.linkTelegramAccount(FAKE_TX, BASE_INPUT);

    expect(repo.markLinkTokenUsed).toHaveBeenCalledWith(
      BASE_TOKEN.id,
      BASE_INPUT.telegramUserId,
      { tx: FAKE_TX },
    );
    expect(repo.createTelegramAccount).toHaveBeenCalledWith(
      {
        userId: BASE_TOKEN.userId,
        telegramUserId: BASE_INPUT.telegramUserId,
        telegramUsername: BASE_INPUT.telegramUsername,
      },
      { tx: FAKE_TX },
    );
    expect(result).toEqual({
      userId: 42n,
      hoTen: "Nguyen Van A",
      email: "student@example.com",
    });
  });

  it("token không tồn tại -> 400 INVALID_OR_EXPIRED_TOKEN", async () => {
    const repo = makeRepo({ lockLinkTokenByHash: jest.fn().mockResolvedValue(null) });
    const service = new UsersService(repo, makeFakePrisma());

    await expect(
      service.linkTelegramAccount(FAKE_TX, BASE_INPUT),
    ).rejects.toMatchObject({ code: "INVALID_OR_EXPIRED_TOKEN" } as Partial<HncaException>);
  });

  it("token hết hạn (chưa dùng) -> 400 INVALID_OR_EXPIRED_TOKEN", async () => {
    const repo = makeRepo({
      lockLinkTokenByHash: jest.fn().mockResolvedValue({
        ...BASE_TOKEN,
        expiresAt: new Date(Date.now() - 1000),
      }),
    });
    const service = new UsersService(repo, makeFakePrisma());

    await expect(
      service.linkTelegramAccount(FAKE_TX, BASE_INPUT),
    ).rejects.toMatchObject({ code: "INVALID_OR_EXPIRED_TOKEN" } as Partial<HncaException>);
  });

  it("Idempotent Reopen — token đã dùng bởi ĐÚNG telegram_user_id này -> trả lại binding hiện có, KHÔNG re-write", async () => {
    const repo = makeRepo({
      lockLinkTokenByHash: jest.fn().mockResolvedValue({
        ...BASE_TOKEN,
        usedAt: new Date(),
        usedByTelegramId: BASE_INPUT.telegramUserId,
      }),
      findById: jest.fn().mockResolvedValue(BASE_USER),
    });
    const service = new UsersService(repo, makeFakePrisma());

    const result = await service.linkTelegramAccount(FAKE_TX, BASE_INPUT);

    expect(repo.markLinkTokenUsed).not.toHaveBeenCalled();
    expect(repo.createTelegramAccount).not.toHaveBeenCalled();
    expect(result).toEqual({
      userId: 42n,
      hoTen: "Nguyen Van A",
      email: "student@example.com",
    });
  });

  it("token đã dùng bởi telegram_user_id KHÁC -> 409 TOKEN_ALREADY_USED_BY_OTHER_USER", async () => {
    const repo = makeRepo({
      lockLinkTokenByHash: jest.fn().mockResolvedValue({
        ...BASE_TOKEN,
        usedAt: new Date(),
        usedByTelegramId: 111111111n,
      }),
    });
    const service = new UsersService(repo, makeFakePrisma());

    await expect(
      service.linkTelegramAccount(FAKE_TX, BASE_INPUT),
    ).rejects.toMatchObject({
      code: "TOKEN_ALREADY_USED_BY_OTHER_USER",
    } as Partial<HncaException>);
  });

  it("markLinkTokenUsed CAS affected=0 (raced) -> 409 TOKEN_ALREADY_USED_BY_OTHER_USER", async () => {
    const repo = makeRepo({
      lockLinkTokenByHash: jest.fn().mockResolvedValue(BASE_TOKEN),
      markLinkTokenUsed: jest.fn().mockResolvedValue(0),
    });
    const service = new UsersService(repo, makeFakePrisma());

    await expect(
      service.linkTelegramAccount(FAKE_TX, BASE_INPUT),
    ).rejects.toMatchObject({
      code: "TOKEN_ALREADY_USED_BY_OTHER_USER",
    } as Partial<HncaException>);
    expect(repo.createTelegramAccount).not.toHaveBeenCalled();
  });

  it("createTelegramAccount P2002 (telegram_user_id hoặc user_id UNIQUE conflict) -> 409 TOKEN_ALREADY_USED_BY_OTHER_USER", async () => {
    const repo = makeRepo({
      lockLinkTokenByHash: jest.fn().mockResolvedValue(BASE_TOKEN),
      markLinkTokenUsed: jest.fn().mockResolvedValue(1),
      createTelegramAccount: jest.fn().mockRejectedValue(P2002),
    });
    const service = new UsersService(repo, makeFakePrisma());

    await expect(
      service.linkTelegramAccount(FAKE_TX, BASE_INPUT),
    ).rejects.toMatchObject({
      code: "TOKEN_ALREADY_USED_BY_OTHER_USER",
    } as Partial<HncaException>);
  });
});

describe("UsersService.resolveTelegramUserId", () => {
  it("user đã link Telegram -> trả telegram_user_id", async () => {
    const repo = makeRepo({
      findTelegramUserIdByUserId: jest.fn().mockResolvedValue(123456789n),
    });
    const service = new UsersService(repo, makeFakePrisma());

    const result = await service.resolveTelegramUserId(FAKE_TX, 42n);

    expect(repo.findTelegramUserIdByUserId).toHaveBeenCalledWith(42n, { tx: FAKE_TX });
    expect(result).toBe(123456789n);
  });

  it("user chưa link Telegram -> null", async () => {
    const repo = makeRepo({ findTelegramUserIdByUserId: jest.fn().mockResolvedValue(null) });
    const service = new UsersService(repo, makeFakePrisma());

    const result = await service.resolveTelegramUserId(FAKE_TX, 42n);

    expect(result).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 7 lệnh khai sinh dữ liệu — lát C (lệnh 7): facade tạo học viên.
// ---------------------------------------------------------------------------

describe("UsersService.provisionStudent (lệnh 7)", () => {
  const TX = { marker: "fake-tx" } as never;
  const INPUT = {
    email: "hocvien@example.com",
    hoTen: "Nguyễn Văn A",
    sdt: "0900000000",
  };

  function build(overrides: Record<string, jest.Mock> = {}) {
    const repo = {
      findByNormalizedEmail: jest.fn().mockResolvedValue(null),
      createStudentUserIfAbsent: jest
        .fn()
        .mockResolvedValue({ id: 50n, email: INPUT.email, hoTen: INPUT.hoTen }),
      grantRoleIfMissing: jest.fn().mockResolvedValue(undefined),
      ...overrides,
    };
    return {
      repo,
      service: new UsersService(repo as never, makeFakePrisma()),
    };
  }

  it("email chưa có -> tạo user mới + cấp role student, tất cả trong tx được truyền", async () => {
    const { service, repo } = build();
    const result = await service.provisionStudent(TX, INPUT);

    expect(result).toEqual({
      id: 50n,
      email: INPUT.email,
      hoTen: INPUT.hoTen,
      created: true,
    });
    expect(repo.findByNormalizedEmail).toHaveBeenCalledWith(INPUT.email, {
      tx: TX,
    });
    expect(repo.createStudentUserIfAbsent).toHaveBeenCalledWith(INPUT, {
      tx: TX,
    });
    expect(repo.grantRoleIfMissing).toHaveBeenCalledWith(50n, "student", {
      tx: TX,
    });
  });

  it("email đã có -> DÙNG LẠI row cũ, KHÔNG tạo thêm", async () => {
    const { service, repo } = build({
      findByNormalizedEmail: jest
        .fn()
        .mockResolvedValue({ id: 50n, email: INPUT.email, hoTen: "Tên Cũ" }),
    });
    const result = await service.provisionStudent(TX, INPUT);

    expect(result.created).toBe(false);
    expect(repo.createStudentUserIfAbsent).not.toHaveBeenCalled();
    // KHÔNG ghi đè hồ sơ người đã tồn tại: admin gõ nhầm tên ở lần ghi danh
    // lớp thứ hai không được phép sửa hồ sơ học viên (§8a mục 4 — route sửa
    // chưa đặc tả).
    expect(result.hoTen).toBe("Tên Cũ");
  });

  /**
   * NHÁNH THUA RACE — chính là lỗ review độc lập bắt (2026-09-05).
   *
   * Hai request ghi danh CÙNG một email vào HAI cohort KHÁC NHAU giữ hai
   * row-lock cohort khác nhau, nên không gì serialize chúng: cả hai cùng đọc
   * "chưa có". Người thua phải nhận lại row của người thắng, KHÔNG được nổ
   * 500. `ON CONFLICT DO NOTHING` trả 0 row ⇒ phải ĐỌC LẠI bằng một câu mới
   * (snapshot mới) mới thấy row vừa commit.
   */
  it("thua race: insert trả null -> ĐỌC LẠI và dùng row của người thắng, created = false", async () => {
    const findByNormalizedEmail = jest
      .fn()
      .mockResolvedValueOnce(null) // lần đọc đầu: chưa thấy
      .mockResolvedValueOnce({ id: 51n, email: INPUT.email, hoTen: "Tên Kia" }); // đọc lại: người kia đã ghi
    const { service, repo } = build({
      findByNormalizedEmail,
      createStudentUserIfAbsent: jest.fn().mockResolvedValue(null),
    });

    const result = await service.provisionStudent(TX, INPUT);

    expect(result).toEqual({
      id: 51n,
      email: INPUT.email,
      hoTen: "Tên Kia",
      created: false,
    });
    expect(findByNormalizedEmail).toHaveBeenCalledTimes(2);
    // Vẫn phải cấp role cho row của người thắng.
    expect(repo.grantRoleIfMissing).toHaveBeenCalledWith(51n, "student", {
      tx: TX,
    });
  });

  it("insert trả null và đọc lại VẪN không thấy -> ném, không trả user rỗng", async () => {
    const { service } = build({
      findByNormalizedEmail: jest.fn().mockResolvedValue(null),
      createStudentUserIfAbsent: jest.fn().mockResolvedValue(null),
    });
    await expect(service.provisionStudent(TX, INPUT)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });

  /**
   * Cấp role cho CẢ HAI nhánh: một người có thể đã tồn tại với vai trò khác
   * (vd `mentor`) mà chưa từng là học viên. Chỉ cấp khi mới tạo là bỏ sót
   * đúng ca đó — và học viên sẽ nhận 403 ở mọi route `@Roles("student")`.
   */
  it("user ĐÃ CÓ vẫn được cấp role student (idempotent)", async () => {
    const { service, repo } = build({
      findByNormalizedEmail: jest
        .fn()
        .mockResolvedValue({ id: 50n, email: INPUT.email, hoTen: "Tên Cũ" }),
    });
    await service.provisionStudent(TX, INPUT);
    expect(repo.grantRoleIfMissing).toHaveBeenCalledWith(50n, "student", {
      tx: TX,
    });
  });
});

/**
 * `PATCH /v1/me` (SPEC-web §8 + §8d, v4.13) — chính chủ tự đặt/xoá `sdt`.
 *
 * Điều PHẢI chứng minh được:
 *  - ghi 0 row KHÔNG được báo thành công (session sống lâu hơn row user);
 *  - giá trị trả về là thứ ĐỌC LẠI TỪ DB, không phải giá trị vừa truyền vào;
 *  - `null` xuống tới repository nguyên vẹn — xoá số là thao tác thật.
 */
describe("UsersService.updateMyProfile (PATCH /v1/me, §8d)", () => {
  const PROFILE = {
    id: 42n,
    email: "hocvien@example.com",
    hoTen: "Nguyễn Hưng",
    avatarUrl: null,
    sdt: "0901234567",
    danhXung: null,
    roles: ["student"],
    telegramLinked: false,
    telegramUsername: null,
  };

  function build(overrides: Record<string, unknown> = {}) {
    const repo = makeRepo({
      updateSdt: jest.fn().mockResolvedValue(1),
      updateDanhXung: jest.fn().mockResolvedValue(1),
      findMeProfile: jest.fn().mockResolvedValue(PROFILE),
      ...overrides,
    } as never);
    const prisma = makeFakePrisma();
    return { repo, prisma, service: new UsersService(repo, prisma) };
  }

  /**
   * Chốt CƠ CHẾ, không chỉ chốt kết quả: cả hai câu phải nằm trong CÙNG transaction.
   *
   * Bản nháp đầu để hai câu trần với lập luận "không có bất biến bắc qua hai câu". Review độc
   * lập bác (07/09/2026): `UPDATE` giữ row lock tới lúc commit, nên transaction thật sự
   * serialize hai PATCH cạnh tranh. Để trần thì response có thể trả về số của người khác vừa
   * ghi — đúng ca mà §8d mục 2 hứa là không xảy ra. Test "so sánh output" KHÔNG bắt được ca đó
   * (mock trả gì cũng khớp), nên phải soi `tx` được truyền xuống.
   */
  it("ghi và đọc lại nằm trong CÙNG một transaction, cả hai đều nhận `tx`", async () => {
    const { service, repo, prisma } = build();

    await service.updateMyProfile(42n, "0987654321");

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(repo.updateSdt).toHaveBeenCalledWith(42n, "0987654321", { tx: FAKE_TX });
    expect(repo.findMeProfile).toHaveBeenCalledWith(42n, { tx: FAKE_TX });
  });

  it("có `danhXung` ⇒ ghi cùng transaction; vắng mặt ⇒ không đụng cột", async () => {
    const withValue = build({ findMeProfile: jest.fn().mockResolvedValue({ ...PROFILE, danhXung: "chi" }) });
    const result = await withValue.service.updateMyProfile(42n, "0987654321", "chi");
    expect(withValue.repo.updateDanhXung).toHaveBeenCalledWith(42n, "chi", { tx: FAKE_TX });
    expect(result.danhXung).toBe("chi");

    const cleared = build();
    await cleared.service.updateMyProfile(42n, "0987654321", null);
    expect(cleared.repo.updateDanhXung).toHaveBeenCalledWith(42n, null, { tx: FAKE_TX });

    const absent = build();
    await absent.service.updateMyProfile(42n, "0987654321");
    expect(absent.repo.updateDanhXung).not.toHaveBeenCalled();
  });

  it("trả GIÁ TRỊ ĐỌC LẠI TỪ DB, không dội lại tham số truyền vào", async () => {
    const { service } = build({
      findMeProfile: jest.fn().mockResolvedValue({ ...PROFILE, sdt: "0900000000" }),
    });

    const result = await service.updateMyProfile(42n, "0987654321");

    expect(result.sdt).toBe("0900000000");
  });

  it("`null` xuống repository nguyên vẹn — xoá số là thao tác thật, không phải no-op", async () => {
    const { service, repo } = build({
      findMeProfile: jest.fn().mockResolvedValue({ ...PROFILE, sdt: null }),
    });

    const result = await service.updateMyProfile(42n, null);

    expect(repo.updateSdt).toHaveBeenCalledWith(42n, null, { tx: FAKE_TX });
    expect(result.sdt).toBeNull();
  });

  it("UPDATE trúng 0 row ⇒ USER_NOT_FOUND, và KHÔNG đọc lại hồ sơ", async () => {
    // Không nuốt thành "đã lưu": người dùng sẽ tin số đã được ghi trong khi không row nào nhận.
    const { service, repo } = build({ updateSdt: jest.fn().mockResolvedValue(0) });

    await expect(service.updateMyProfile(42n, "0901234567")).rejects.toMatchObject({
      code: "USER_NOT_FOUND",
    });
    expect(repo.findMeProfile).not.toHaveBeenCalled();
  });

  it("ghi được nhưng đọc lại KHÔNG thấy row ⇒ vẫn USER_NOT_FOUND, không trả hồ sơ rỗng", async () => {
    const { service } = build({ findMeProfile: jest.fn().mockResolvedValue(null) });

    await expect(service.updateMyProfile(42n, "0901234567")).rejects.toBeInstanceOf(
      HncaException,
    );
  });
});

/**
 * LỖ HỔNG AUTH đóng 07/09/2026 — chốt ở ĐÚNG dòng đóng nó.
 *
 * Vì sao file này cần test riêng dù guard và Bot Gateway service đều đã có: cả hai chỗ đó **mock
 * resolver**, nên chúng chứng minh "nếu resolver nói deactivated thì tôi chặn" — KHÔNG chứng minh
 * resolver có nói thế hay không. Đo thật 07/09: gỡ dòng kiểm `is_active` khỏi resolver mà 94 test
 * của hai file kia vẫn XANH. Đây là dòng duy nhất đứng giữa một tài khoản đã bị vô hiệu hoá và
 * toàn bộ 21 route Class C.
 */
describe("UsersService.resolveBotActorByTelegramUserId — đọc `is_active`", () => {
  const LINKED = {
    id: 42n,
    authUserId: null,
    email: "hocvien@example.com",
    hoTen: "Nguyễn Hưng",
    isActive: true,
    roles: ["student"],
  };

  function build(user: unknown) {
    const repo = makeRepo({ findByTelegramUserId: jest.fn().mockResolvedValue(user) });
    return new UsersService(repo, makeFakePrisma());
  }

  it("`is_active = false` ⇒ trả `deactivated`, KHÔNG trả actor", async () => {
    const result = await build({ ...LINKED, isActive: false }).resolveBotActorByTelegramUserId(
      111n,
    );

    expect(result).toEqual({ status: "deactivated", userId: "42" });
    // Không có `actor` nghĩa là không call site nào có thể vô tình dùng tiếp.
    expect(result).not.toHaveProperty("actor");
  });

  it("`is_active = true` ⇒ trả actor bình thường", async () => {
    const result = await build(LINKED).resolveBotActorByTelegramUserId(111n);

    expect(result).toEqual({
      status: "ok",
      actor: { userId: "42", telegramUserId: "111", roles: ["student"] },
    });
  });

  it("chưa liên kết ⇒ `not_linked`, PHÂN BIỆT được với `deactivated`", async () => {
    // Hai ca này phải khác nhau vì bot map câu trả lời cho học viên theo mã; gộp là bảo người
    // vừa bị dừng tài khoản đi gõ `/start`.
    const result = await build(null).resolveBotActorByTelegramUserId(111n);

    expect(result).toEqual({ status: "not_linked" });
  });
});
