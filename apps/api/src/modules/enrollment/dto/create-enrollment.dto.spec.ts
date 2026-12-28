import { createEnrollmentBodySchema } from "./create-enrollment.dto";

describe("createEnrollmentBodySchema", () => {
  const body = {
    cohortId: "1",
    email: "hocvien@example.com",
    hoTen: "Nguyễn Văn A",
    sdt: "0900000000",
  };

  it("bắt staff nêu rõ đồng ý nhận tin thay vì âm thầm mặc định false", () => {
    expect(createEnrollmentBodySchema.safeParse(body).success).toBe(false);
    expect(createEnrollmentBodySchema.parse({ ...body, dongYNhanTin: false }).dongYNhanTin).toBe(false);
  });
});
