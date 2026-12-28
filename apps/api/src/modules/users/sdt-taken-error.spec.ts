import { isSdtTakenError } from "./sdt-taken-error";

const MEASURED_SDT_ERROR = {
  code: "P2010",
  meta: {
    code: "23505",
    message: "Key (sdt_chuan)=(0900000880) already exists.",
  },
};

describe("isSdtTakenError", () => {
  it("nhận diện đúng lỗi unique sdt_chuan đo từ Prisma raw query", () => {
    expect(isSdtTakenError(MEASURED_SDT_ERROR)).toBe(true);
  });

  it("không gán SDT_TAKEN cho unique email", () => {
    expect(
      isSdtTakenError({
        code: "P2010",
        meta: {
          code: "23505",
          message:
            "Key (lower(TRIM(BOTH FROM email)))=(hocvien@example.test) already exists.",
        },
      }),
    ).toBe(false);
  });

  it("đòi đủ code và meta của lỗi raw PostgreSQL", () => {
    expect(isSdtTakenError({ code: "P2002", meta: MEASURED_SDT_ERROR.meta })).toBe(false);
    expect(isSdtTakenError({ code: "P2010", meta: { code: "23505" } })).toBe(false);
  });
});
