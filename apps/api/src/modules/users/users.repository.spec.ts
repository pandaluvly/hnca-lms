import type { PrismaService } from "../../common/database/prisma.service";
import { UsersRepository } from "./users.repository";

/**
 * Ánh xạ cột SQL → record của `UsersRepository` — thêm 2026-09-06 sau review
 * độc lập vòng 11 (codex/sol).
 *
 * Vì sao cần: cả hai hàm dưới đây dùng `$queryRaw` và ánh xạ TAY từ snake_case
 * (`ho_ten`, `sdt`) sang camelCase. Từ v4.12, `sdt` đi thẳng vào payload
 * `enrollment.created` gửi sang n8n, nên ánh xạ sai ở đây = **PII sai người**
 * nằm vĩnh viễn trong `outbox_events` và mọi backup (§6.7), và mọi consumer
 * tương lai đọc payload đó đều nhận dữ liệu sai.
 *
 * (Bản đầu của docstring này viết "n8n nhắn vào số điện thoại sai" — SAI:
 * `06. SPEC-n8n.md` §5 nói workflow `enrollment.created` CHỈ log ID và KHÔNG
 * gửi tin/email. Sửa 06/09 sau review vòng 17.)
 *
 * Trước file này KHÔNG có test nào chạm tầng repository của users: hoán vị
 * `sdt: row.ho_ten` compile sạch (cả hai đều `string`/`string | null`) và toàn
 * bộ suite vẫn xanh. Đây là đường thứ tư của cùng lỗ hổng "test xanh không
 * chứng minh dây nối" mà các vòng 8/9/10 đã đóng cho `cohort_sessions`.
 *
 * Giá trị fixture cố ý KHÁC NHAU rõ rệt (tên có dấu, email, số điện thoại) để
 * hoán vị bất kỳ cặp nào là đỏ.
 */
describe("UsersRepository — ánh xạ cột SQL → record", () => {
  const RAW = {
    id: 50n,
    email: "hocvien@example.com",
    ho_ten: "Nguyễn Văn A",
    sdt: "0900000000",
  };

  describe("findByNormalizedEmail", () => {
    it("ánh xạ đủ 4 field, không hoán vị ho_ten/sdt", async () => {
      const $queryRaw = jest.fn().mockResolvedValue([RAW]);
      const repo = new UsersRepository({
        $queryRaw,
      } as unknown as PrismaService);

      await expect(
        repo.findByNormalizedEmail("hocvien@example.com"),
      ).resolves.toEqual({
        id: 50n,
        email: "hocvien@example.com",
        hoTen: "Nguyễn Văn A",
        sdt: "0900000000",
      });
    });

    it("sdt NULL trong DB giữ nguyên null, không thành undefined", async () => {
      const $queryRaw = jest.fn().mockResolvedValue([{ ...RAW, sdt: null }]);
      const repo = new UsersRepository({
        $queryRaw,
      } as unknown as PrismaService);

      const row = await repo.findByNormalizedEmail("hocvien@example.com");
      expect(row?.sdt).toBeNull();
    });

    it("không có row -> null (không phải object rỗng)", async () => {
      const $queryRaw = jest.fn().mockResolvedValue([]);
      const repo = new UsersRepository({
        $queryRaw,
      } as unknown as PrismaService);

      await expect(
        repo.findByNormalizedEmail("khongco@example.com"),
      ).resolves.toBeNull();
    });
  });

  describe("createStudentUserIfAbsent", () => {
    it("ánh xạ đủ 4 field từ RETURNING", async () => {
      const $queryRaw = jest.fn().mockResolvedValue([RAW]);
      const repo = new UsersRepository({
        $queryRaw,
      } as unknown as PrismaService);

      await expect(
        repo.createStudentUserIfAbsent({
          email: "hocvien@example.com",
          hoTen: "Nguyễn Văn A",
          sdt: "0900000000",
        }),
      ).resolves.toEqual({
        id: 50n,
        email: "hocvien@example.com",
        hoTen: "Nguyễn Văn A",
        sdt: "0900000000",
      });
    });

    /**
     * `ON CONFLICT DO NOTHING` không trả row khi thua race — phải là `null` để
     * `UsersService` biết mà ĐỌC LẠI (bước 3), chứ không được ném hay trả rỗng.
     */
    it("thua race (ON CONFLICT DO NOTHING, 0 row) -> null", async () => {
      const $queryRaw = jest.fn().mockResolvedValue([]);
      const repo = new UsersRepository({
        $queryRaw,
      } as unknown as PrismaService);

      await expect(
        repo.createStudentUserIfAbsent({
          email: "hocvien@example.com",
          hoTen: "Nguyễn Văn A",
          sdt: null,
        }),
      ).resolves.toBeNull();
    });
  });
});
