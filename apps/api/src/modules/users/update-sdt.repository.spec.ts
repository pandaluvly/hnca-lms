import type { PrismaService } from "../../common/database/prisma.service";
import { UsersRepository } from "./users.repository";

/**
 * `UsersRepository.updateSdt` — câu ghi của `PATCH /v1/me` (SPEC-web §8 + §8d, v4.13).
 *
 * Test này soi CHÍNH CÂU SQL, không soi giá trị trả về. Lý do: toàn bộ authorization của route
 * nằm trong mệnh đề `WHERE id = :userId` — mất nó thì một lần PATCH ghi đè số điện thoại của
 * TOÀN BỘ bảng, mà một test kiểu "trả về 1" vẫn xanh y hệt.
 *
 * `$executeRaw` là tagged template: Prisma nhận `(strings, ...values)` và tự tham số hoá. Ráp
 * lại `strings` cho ta văn bản SQL thật, còn `values` cho ta thứ được BIND — hai thứ phải tách
 * rời, vì giá trị lọt vào văn bản SQL mới là chỗ SQL injection sống.
 */
function makePrisma(spy: jest.Mock) {
  return { $executeRaw: spy } as unknown as PrismaService;
}

/** Ráp mảng `strings` của tagged template thành SQL có chỗ trống, rồi nén khoảng trắng. */
function sqlOf(spy: jest.Mock): string {
  const strings = spy.mock.calls[0][0] as string[];
  return strings.join(" ? ").replace(/\s+/g, " ").trim();
}

function valuesOf(spy: jest.Mock): unknown[] {
  return spy.mock.calls[0].slice(1);
}

describe("UsersRepository.updateSdt (PATCH /v1/me, §8d)", () => {
  it("ghi ĐÚNG một row của actor — `WHERE id = <bind>` là toàn bộ authorization", async () => {
    const spy = jest.fn().mockResolvedValue(1);
    const repo = new UsersRepository(makePrisma(spy));

    await repo.updateSdt(42n, "0901234567");

    const sql = sqlOf(spy);
    expect(sql).toContain("UPDATE he_thong.nguoi_dung");
    expect(sql).toMatch(/WHERE id = \?/);
    // Không có mệnh đề nào khác nới rộng phạm vi ghi.
    expect(sql).not.toMatch(/OR\b/i);
  });

  it("`userId` và `sdt` được BIND, không nối vào văn bản SQL", async () => {
    const spy = jest.fn().mockResolvedValue(1);
    const repo = new UsersRepository(makePrisma(spy));

    await repo.updateSdt(42n, "0901234567");

    expect(valuesOf(spy)).toEqual(["0901234567", 42n]);
    expect(sqlOf(spy)).not.toContain("0901234567");
    expect(sqlOf(spy)).not.toContain("42");
  });

  it("chuỗi mang cú pháp SQL vẫn chỉ là GIÁ TRỊ, không thành câu lệnh", async () => {
    const spy = jest.fn().mockResolvedValue(1);
    const repo = new UsersRepository(makePrisma(spy));

    await repo.updateSdt(42n, "'; DROP TABLE he_thong.nguoi_dung; --");

    expect(valuesOf(spy)[0]).toBe("'; DROP TABLE he_thong.nguoi_dung; --");
    expect(sqlOf(spy)).not.toContain("DROP TABLE");
  });

  it("`null` đi xuống DB như NULL thật (xoá số), không bị đổi thành chuỗi", async () => {
    const spy = jest.fn().mockResolvedValue(1);
    const repo = new UsersRepository(makePrisma(spy));

    await repo.updateSdt(42n, null);

    expect(valuesOf(spy)).toEqual([null, 42n]);
  });

  it("chạm `updated_at` — hồ sơ đổi mà dấu thời gian đứng im là ca hỏng im lặng", async () => {
    const spy = jest.fn().mockResolvedValue(1);
    const repo = new UsersRepository(makePrisma(spy));

    await repo.updateSdt(42n, "0901234567");

    expect(sqlOf(spy)).toContain("updated_at = now()");
  });

  it("trả nguyên SỐ ROW bị ảnh hưởng — `0` là tín hiệu Service cần để ném USER_NOT_FOUND", async () => {
    const zero = jest.fn().mockResolvedValue(0);
    await expect(new UsersRepository(makePrisma(zero)).updateSdt(42n, "09")).resolves.toBe(0);

    const one = jest.fn().mockResolvedValue(1);
    await expect(new UsersRepository(makePrisma(one)).updateSdt(42n, "09")).resolves.toBe(1);
  });

  it("dùng `tx` khi caller truyền vào, không lén mở kết nối riêng", async () => {
    const prismaSpy = jest.fn().mockResolvedValue(1);
    const txSpy = jest.fn().mockResolvedValue(1);
    const repo = new UsersRepository(makePrisma(prismaSpy));

    await repo.updateSdt(42n, "0901234567", {
      tx: { $executeRaw: txSpy } as never,
    });

    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(prismaSpy).not.toHaveBeenCalled();
  });
});
