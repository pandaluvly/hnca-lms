import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { AUDIT_ACTIONS } from "./audit-action.types";
import { AuditWriterService } from "./audit-writer.service";

function makeTx(): { tx: PrismaTransactionClient; create: jest.Mock } {
  const create = jest.fn().mockResolvedValue({ id: 1n });
  return {
    tx: { auditLog: { create } } as unknown as PrismaTransactionClient,
    create,
  };
}

describe("AuditWriterService (SEC-AUDIT-01, 08. SPEC-security §7.3/§7.4)", () => {
  it("SEC-AUDIT-01 map đủ 11 cột ghi được (§7.1 + kenh) vào đúng transaction client được truyền", async () => {
    const { tx, create } = makeTx();

    await new AuditWriterService().write(tx, {
      actorId: 42n,
      kenh: "web",
      action: "web.curriculum_version.publish",
      resourceType: "curriculum_version",
      resourceId: 7n,
      beforeState: { status: "draft" },
      afterState: { status: "published" },
      reason: "Khoá version cho kỳ K01",
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (jest)",
    });

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      data: {
        actorId: 42n,
        kenh: "web",
        action: "web.curriculum_version.publish",
        resourceType: "curriculum_version",
        resourceId: 7n,
        beforeState: { status: "draft" },
        afterState: { status: "published" },
        reason: "Khoá version cho kỳ K01",
        ipAddress: "203.0.113.7",
        userAgent: "Mozilla/5.0 (jest)",
      },
    });
  });

  it("SEC-AUDIT-01 before/after/reason vắng mặt -> SQL NULL tường minh (Prisma.DbNull), KHÔNG phải JSON null literal", async () => {
    const { tx, create } = makeTx();

    await new AuditWriterService().write(tx, {
      actorId: null,
      kenh: "web",
      action: "web.curriculum_version.clone",
      resourceType: "curriculum_version",
      resourceId: 99n,
      beforeState: null,
      ipAddress: null,
      userAgent: null,
    });

    const data = create.mock.calls[0][0].data;
    expect(data.beforeState).toBe(Prisma.DbNull);
    expect(data.afterState).toBe(Prisma.DbNull);
    expect(data.reason).toBeUndefined();
    // Đường Bot Gateway ghi null cho ip/user-agent (là của BOT, không phải
    // của staff) — KHÔNG được đổi thành chuỗi rỗng hay giá trị giữ chỗ.
    expect(data.ipAddress).toBeNull();
    expect(data.userAgent).toBeNull();
  });

  it("SEC-AUDIT-01 lỗi ghi audit KHÔNG bị nuốt — ném ngược ra để transaction nghiệp vụ rollback (ZT-8)", async () => {
    const create = jest.fn().mockRejectedValue(new Error("permission denied"));
    const tx = { auditLog: { create } } as unknown as PrismaTransactionClient;

    await expect(
      new AuditWriterService().write(tx, {
        actorId: 42n,
        kenh: "web",
        action: "web.curriculum_version.publish",
        resourceType: "curriculum_version",
        resourceId: 7n,
        ipAddress: null,
        userAgent: null,
      }),
    ).rejects.toThrow("permission denied");
  });

  /**
   * `SEC-AUDIT-02` (§7.3 "Không thuộc scope bắt buộc", §3 mục 5 PLAN): hành
   * động **tự-phục-vụ của student** (nộp bài, tạo escalation, cập nhật
   * preference) KHÔNG được ghi `audit_logs` — chúng đã có domain event riêng
   * qua Outbox; ghi trùng chỉ làm bảng phình vô ích.
   *
   * Bằng chứng ở đây là **SOURCE THẬT của toàn bộ `apps/api/src`**, không
   * phải mock hay một hằng số cùng commit: quét mọi file `.ts` tìm lời gọi
   * `<...>audit<...>.write(` rồi đối chiếu với whitelist file đã retrofit.
   * Review độc lập lô 3a (job `9af4ea2a6a7d`) chỉ ra bản cũ của test này chỉ
   * đối chiếu blacklist tự viết với chính `AUDIT_ACTIONS` ⇒ gần tautology.
   * Bản này bắt được lỗi THẬT: nối audit write vào bất kỳ đường student nào
   * (ở bất kỳ service nào) sẽ làm test FAIL ngay.
   *
   * Vì sao phải tĩnh chứ không phải test hành vi: ở lô 3a `SubmissionsService`/
   * `EscalationsService` chưa hề nhận `AuditWriterService`, nên không tồn tại
   * mock nào để khẳng định "không gọi".
   */
  it("SEC-AUDIT-02 không file nào ngoài whitelist đã retrofit gọi audit write — quét source thật apps/api/src", () => {
    const SRC_ROOT = join(__dirname, "..", "..");
    // Lô 3a: `CurriculumService` (2 command). Lô 3b: 4 service còn lại (6
    // command — `escalations.service.ts` ghi từ `resolveStaffReply`, đường
    // Bot Gateway). Module nào ghi audit tiếp theo thì phải thêm dòng vào
    // đây MỘT CÁCH CÓ Ý THỨC — đó chính là điểm gác mà test này dựng lên.
    const ALLOWED = new Set([
      join("modules", "curriculum", "curriculum.service.ts"),
      join("modules", "cohorts", "cohorts.service.ts"),
      join("modules", "cohorts", "attendance-override.service.ts"),
      join("modules", "submissions", "submissions.service.ts"),
      join("modules", "enrollment", "enrollment.service.ts"),
      join("modules", "escalations", "escalations.service.ts"),
      join("modules", "zalo-staff-groups", "zalo-staff-groups.service.ts"),
      join("modules", "website-orders", "website-orders-admin.service.ts"),
      join("modules", "website-orders", "website-order-withdraw.service.ts"),
      join("modules", "khao-sat", "khao-sat.service.ts"),
      join("modules", "chung-nhan", "chung-nhan.service.ts"),
      join("modules", "hoc-bu", "hoc-bu.service.ts"),
      join("modules", "zoom-recording", "video-chapters.service.ts"),
      join("modules", "zoom-recording", "recording-downloads.service.ts"),
      // Mỗi lần lấy link tải file riêng của bản ghi (tiếng từng người, timeline, chat, tóm tắt) ghi `web.cohort_session.download_recording_rieng`
      // (`.ai/DC-zoom-keo-het-file-ghi-hinh.md` H4) — chỉ đường của nhân sự, học viên không có route tới đây.
      join("modules", "zoom-recording", "recording-rieng.service.ts"),
      // Quản trị duyệt mốc cắt đầu/cuối video buổi học (web và Zalo "ok") ghi `web.cohort_session.duyet_video_cat`.
      join("modules", "zoom-recording", "video-cat.service.ts"),
      // Mỗi lần lấy link tải file sách ghi `web.thu_vien.sach_tai` (`.ai/DC-thu-vien-pr1-doc-bai.md` H7) — chỉ đường tải sách.
      join("modules", "thu-vien", "thu-vien.service.ts"),
      // Nhập bản ghi Zoom thành video và đăng video ghi `web.thu_vien.video_nhap` / `video_dang` (`.ai/DC-thu-vien-pr7-video.md` H12).
      join("modules", "thu-vien", "thu-vien-video.service.ts"),
      // Gửi duyệt ghi `web.thu_vien.bai_gui`; duyệt, từ chối, gỡ, đổi cờ ghi `web.thu_vien.bai_*` (`.ai/DC-thu-vien-pr2-viet-duyet.md` H9, H13).
      join("modules", "thu-vien", "thu-vien-viet.service.ts"),
      join("modules", "thu-vien", "thu-vien-duyet.service.ts"),
      // Staff xoá bình luận của người khác ghi `web.thu_vien.binh_luan_xoa` (`.ai/DC-thu-vien-pr3-tuong-tac.md` B4). Học viên xoá bình luận của
      // mình KHÔNG ghi audit: nhánh ghi chỉ chạy khi người xoá không phải người viết, mà học viên chỉ xoá được của mình.
      join("modules", "thu-vien", "thu-vien-tuong-tac.service.ts"),
    ]);
    // Bắt theo **IMPORT**, không chỉ theo hình dạng lời gọi: một file muốn
    // ghi audit thì buộc phải import `AuditWriterService` (DI của Nest cần
    // class token thật, không có đường vòng). Kiểm import bịt các lỗ mà bản
    // chỉ-regex bỏ sót — property đặt tên khác (`this.writer.write(`), lời
    // gọi xuống dòng, alias import — vì tên property/định dạng gọi không
    // ảnh hưởng gì tới dòng import. Regex giữ lại làm lưới thứ hai cho
    // trường hợp lấy service qua `moduleRef.get(...)` không qua import type.
    const IMPORT_PATTERN = /from\s+["'][^"']*audit-writer\.service["']/;
    const CALL_PATTERN = /\b\w*[Aa]udit\w*\.write\s*\(/;

    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.name.endsWith(".ts") || entry.name.endsWith(".spec.ts")) {
          continue;
        }
        const rel = relative(SRC_ROOT, full);
        // Module audit là nơi ĐỊNH NGHĨA `write`, không phải nơi gọi.
        if (rel.startsWith(`modules${sep}audit${sep}`)) continue;
        const source = readFileSync(full, "utf8");
        if (!IMPORT_PATTERN.test(source) && !CALL_PATTERN.test(source)) {
          continue;
        }
        if (!ALLOWED.has(rel)) offenders.push(rel);
      }
    };
    walk(SRC_ROOT);

    expect(offenders).toEqual([]);
  });

  it("SEC-AUDIT-02 tập đóng AUDIT_ACTIONS không chứa hành động tự-phục-vụ của student (§7.3)", () => {
    // Hàng rào thứ hai: chặn lô 3b mở rộng tập đóng sai hướng ngay từ lúc
    // khai action, trước cả khi có call site để quét.
    const studentSelfService = [
      "submission.create",
      "escalation.create",
      "user.update_preference",
    ];
    for (const forbidden of studentSelfService) {
      expect(
        AUDIT_ACTIONS.some((a) => a.endsWith(forbidden)),
      ).toBe(false);
    }
  });

  it("SEC-AUDIT-01 mọi action trong tập đóng đều mang tiền tố nguồn request 'web.', 'bot.' hoặc 'website.' (§5 #F)", () => {
    for (const action of AUDIT_ACTIONS) {
      expect(action).toMatch(/^(web|bot|website)\.[a-z_]+\.[a-z_]+$/);
    }
    // Không trùng lặp — drift chính tả sẽ làm R-38 lọc sai âm thầm.
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
  });
});
