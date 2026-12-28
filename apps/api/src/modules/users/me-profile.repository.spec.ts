import type { PrismaService } from "../../common/database/prisma.service";
import { UsersRepository } from "./users.repository";

/**
 * §8b.3 nói rõ cách thực thi: **mỗi read endpoint khai `select` tường minh ở repository,
 * cấm `SELECT *`** — vì "một cột nhạy cảm thêm vào bảng sau này sẽ tự động rò rỉ".
 *
 * Test này canh đúng câu đó: nó soi THAM SỐ truyền cho Prisma, không soi kết quả. Kết quả
 * đúng không chứng minh được gì — bỏ `select` đi thì Prisma trả cả bảng và test kiểu
 * "so sánh output" vẫn xanh vì các cột thừa chỉ nằm im trong object.
 */
function makePrisma(row: unknown, spy: jest.Mock, gioiThieu: string | null = null) {
  return {
    nguoiDung: { findUnique: spy.mockResolvedValue(row) },
    $queryRaw: jest.fn().mockResolvedValue([{ gioi_thieu_ngan: gioiThieu }]),
  } as unknown as PrismaService;
}

const ROW = {
  id: 42n,
  email: "hocvien@example.com",
  hoTen: "Nguyễn Hưng",
  avatarUrl: null,
  sdt: "0901234567",
  danhXung: "anh",
  roles: [{ role: "student" }],
  telegramAccount: { telegramUsername: "hungnv" },
};

describe("UsersRepository.findMeProfile (R-01)", () => {
  it("khai select TƯỜNG MINH, không bao giờ để Prisma trả cả bảng", async () => {
    const spy = jest.fn();
    const repo = new UsersRepository(makePrisma(ROW, spy));

    await repo.findMeProfile(42n);

    const args = spy.mock.calls[0][0];
    expect(args.where).toEqual({ id: 42n });
    expect(args.select).toBeDefined();
    expect(args.include).toBeUndefined();
    // Danh sách cột đúng bằng hợp đồng R-01 — thừa một cột là rò rỉ, thiếu một cột là vỡ hình dạng.
    expect(Object.keys(args.select).sort()).toEqual(
      ["avatarUrl", "danhXung", "email", "hoTen", "id", "roles", "sdt", "telegramAccount"].sort(),
    );
  });

  it("danhXung chỉ nhận anh | chi, giá trị khác thành null", async () => {
    const anh = await new UsersRepository(makePrisma(ROW, jest.fn())).findMeProfile(42n);
    expect(anh?.danhXung).toBe("anh");
    const other = await new UsersRepository(makePrisma({ ...ROW, danhXung: "em" }, jest.fn())).findMeProfile(42n);
    expect(other?.danhXung).toBeNull();
    const none = await new UsersRepository(makePrisma({ ...ROW, danhXung: null }, jest.fn())).findMeProfile(42n);
    expect(none?.danhXung).toBeNull();
  });

  it("gioiThieuNgan lấy từ cột gioi_thieu_ngan (Prisma schema không mô hình cột này, nên đọc bằng SQL)", async () => {
    const co = await new UsersRepository(makePrisma(ROW, jest.fn(), "Mentor mảng nội dung")).findMeProfile(42n);
    expect(co?.gioiThieuNgan).toBe("Mentor mảng nội dung");
    const chua = await new UsersRepository(makePrisma(ROW, jest.fn(), null)).findMeProfile(42n);
    expect(chua?.gioiThieuNgan).toBeNull();
  });

  it("KHÔNG đọc telegramUserId từ DB — không lấy thì không thể lỡ trả ra", async () => {
    const spy = jest.fn();
    const repo = new UsersRepository(makePrisma(ROW, spy));

    await repo.findMeProfile(42n);

    const telegramSelect = spy.mock.calls[0][0].select.telegramAccount.select;
    expect(telegramSelect).toEqual({ telegramUsername: true });
  });

  it("telegramLinked là boolean DẪN XUẤT từ EXISTS, không phải cột trong bảng", async () => {
    const spy = jest.fn();
    const repo = new UsersRepository(
      makePrisma({ ...ROW, telegramAccount: null }, spy),
    );

    const profile = await repo.findMeProfile(42n);

    expect(profile?.telegramLinked).toBe(false);
    expect(profile?.telegramUsername).toBeNull();
  });

  it("không có row ⇒ trả null (để service quyết định ném lỗi gì)", async () => {
    const repo = new UsersRepository(makePrisma(null, jest.fn()));
    await expect(repo.findMeProfile(999n)).resolves.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 7 lệnh khai sinh dữ liệu — lát C (lệnh 7): tìm/tạo học viên.
// ---------------------------------------------------------------------------

describe("UsersRepository — lệnh 7", () => {
  /**
   * Chuẩn hoá phải KHỚP CHÍNH XÁC bất biến DDL `uq_users_email_normalized ON
   * (lower(trim(email)))` và khớp `claimAccountAtomic`/`existsByNormalizedEmail`.
   * Lệch cách chuẩn hoá = tạo được HAI row cho cùng một người (một
   * "A@x.com", một "a@x.com"), rồi Account Claim lúc Panda đăng nhập Google
   * gắn vào row nào không ai đoán được — học viên mất sạch lớp đã ghi danh.
   */
  it("findByNormalizedEmail so khớp bằng lower(trim(...)) cả hai vế", async () => {
    const queryRaw = jest.fn().mockResolvedValue([]);
    const prisma = { $queryRaw: queryRaw } as unknown as PrismaService;

    await expect(
      new UsersRepository(prisma).findByNormalizedEmail("  A@X.com "),
    ).resolves.toBeNull();

    const text = (queryRaw.mock.calls[0][0] as string[]).join("?");
    expect(text).toContain("lower(trim(email))");
    expect(text).toContain("lower(trim(");
  });

  /**
   * Review độc lập bắt (2026-09-05): `INSERT` trần ở đây là race
   * check-then-insert. Hai request ghi danh CÙNG email vào HAI cohort KHÁC
   * NHAU giữ hai row-lock cohort khác nhau ⇒ không gì serialize chúng; request
   * thua nhận `P2002` và rơi ra thành 500, trong khi nghiệp vụ chỉ là "người
   * này đã có sẵn".
   */
  it("createStudentUserIfAbsent dùng ON CONFLICT DO NOTHING và ghi auth_user_id = NULL", async () => {
    const queryRaw = jest
      .fn()
      .mockResolvedValue([{ id: 50n, email: "a@x.com", ho_ten: "A" }]);
    const prisma = { $queryRaw: queryRaw } as unknown as PrismaService;

    await expect(
      new UsersRepository(prisma).createStudentUserIfAbsent({
        email: "a@x.com",
        hoTen: "A",
        sdt: null,
      }),
    ).resolves.toEqual({ id: 50n, email: "a@x.com", hoTen: "A" });

    const text = (queryRaw.mock.calls[0][0] as string[]).join("?");
    expect(text).toContain("ON CONFLICT ((lower(trim(email)))) DO NOTHING");
    // §8 + §2 SPEC-web: học viên tự gắn `auth_user_id` khi đăng nhập Google
    // lần đầu (Account Claim). Gán sẵn ở đây là mở đường chiếm danh tính.
    expect(text).toContain("auth_user_id");
    expect(text).toContain("NULL");
  });

  it("createStudentUserIfAbsent trả null khi email đã tồn tại — KHÔNG ném P2002", async () => {
    const queryRaw = jest.fn().mockResolvedValue([]);
    const prisma = { $queryRaw: queryRaw } as unknown as PrismaService;
    await expect(
      new UsersRepository(prisma).createStudentUserIfAbsent({
        email: "a@x.com",
        hoTen: "A",
        sdt: null,
      }),
    ).resolves.toBeNull();
  });

  it("grantRoleIfMissing dùng skipDuplicates — cấp lại role đã có là no-op", async () => {
    const createMany = jest.fn().mockResolvedValue({ count: 0 });
    const prisma = { userRole: { createMany } } as unknown as PrismaService;

    await new UsersRepository(prisma).grantRoleIfMissing(50n, "student");

    // Người đã có role `student` từ lớp trước ghi danh lớp mới là chuyện bình
    // thường — ném P2002 ở đây sẽ chặn đúng ca đó.
    expect(createMany).toHaveBeenCalledWith({
      data: [{ userId: 50n, role: "student" }],
      skipDuplicates: true,
    });
  });
});
