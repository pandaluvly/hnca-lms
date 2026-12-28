import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
import { UsersRepository } from "./users.repository";

/**
 * `.ai/DC-lop-tat-hoi-be-thong.md` T1 + T2 trên Postgres thật. Câu đọc/ghi chạy dưới role thật
 * `hnca_api_user` (`TEST_HNCA_API_USER_URL`); fixture dựng bằng `DATABASE_URL`. Mốc giờ tiêm qua
 * tham số `now`, không phụ thuộc giờ máy.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;

function assertTestDatabase(url: string | undefined, name: string): string {
  const dbName = /\/([^/?]+)(\?.*)?$/.exec(url ?? "")?.[1];
  if (!url || !dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(`${name} must point at a test database; refusing integration test.`);
  }
  return url;
}
const fixtureUrl = assertTestDatabase(DATABASE_URL, "DATABASE_URL");
const apiUrl = assertTestDatabase(API_DATABASE_URL, "TEST_HNCA_API_USER_URL");

/** 10:00 giờ VN ngày 16/10/2026. */
const NOW = new Date("2026-10-16T03:00:00.000Z");

describe("Quyền hỏi Bé Thông + chốt câu báo — Postgres thật, role hnca_api_user", () => {
  const marker = `qhbt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let db: Client;
  const apiPrisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });
  const repo = new UsersRepository(apiPrisma as never);
  let courseId = "";
  let versionId = "";
  let lessonId = "";
  const cohortIds: string[] = [];
  const userIds: string[] = [];
  const claimKeys: string[] = [];
  let seq = 0;

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    courseId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-c`, marker])).rows[0]!.id;
    versionId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [courseId, `${marker}-v`, marker])).rows[0]!.id;
    lessonId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'B1') RETURNING id", [versionId])).rows[0]!.id;
  });

  afterAll(async () => {
    await apiPrisma.$disconnect();
    await db.query("DELETE FROM he_thong.be_thong_tat_hoi_da_bao WHERE khoa = ANY($1::text[])", [claimKeys]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])", [userIds]).catch(() => undefined);
    await db.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [userIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.lessons WHERE id = $1", [lessonId]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]).catch(() => undefined);
    await db.end();
  });

  async function user(roles: string[] = ["student"]): Promise<bigint> {
    seq += 1;
    const id = (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'HV') RETURNING id", [`${marker}-${seq}@example.test`])).rows[0]!.id;
    userIds.push(id);
    for (const role of roles) await db.query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [id, role]);
    return BigInt(id);
  }

  async function cohort(opts: { bat: boolean; endDate?: string | null; lastSession?: string | null }): Promise<bigint> {
    seq += 1;
    const id = (await db.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, end_date, status, cho_phep_hoi_be_thong)
       VALUES ($1, $2, $3, 'L', DATE '2026-09-01', $4, 'in_progress', $5) RETURNING id`,
      [courseId, versionId, `${marker}-L${seq}`, opts.endDate ?? null, opts.bat],
    )).rows[0]!.id;
    cohortIds.push(id);
    if (opts.lastSession) {
      await db.query(
        "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, $3, $4)",
        [id, lessonId, opts.lastSession, `${marker}-s${seq}`],
      );
    }
    return BigInt(id);
  }

  async function enroll(userId: bigint, cohortId: bigint, status = "active"): Promise<void> {
    await db.query(
      "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now())",
      [userId.toString(), cohortId.toString(), status],
    );
  }

  describe("T1 — quyenHoiBeThong / lopConHoiDuoc", () => {
    test("chỉ học lớp tắt cờ ⇒ lop_tat", async () => {
      const u = await user();
      await enroll(u, await cohort({ bat: false, endDate: "2026-12-31" }));
      await expect(repo.quyenHoiBeThong(u, NOW)).resolves.toBe("lop_tat");
    });

    test("lớp tắt + lớp bật còn hạn ⇒ duoc_hoi", async () => {
      const u = await user();
      await enroll(u, await cohort({ bat: false, endDate: "2026-12-31" }));
      await enroll(u, await cohort({ bat: true, endDate: "2026-12-31" }));
      await expect(repo.quyenHoiBeThong(u, NOW)).resolves.toBe("duoc_hoi");
    });

    test("chỉ lớp bật đã kết thúc ⇒ het_khoa; thêm lớp tắt vẫn het_khoa", async () => {
      const u = await user();
      await enroll(u, await cohort({ bat: true, endDate: "2026-10-15" }));
      await expect(repo.quyenHoiBeThong(u, NOW)).resolves.toBe("het_khoa");
      await enroll(u, await cohort({ bat: false, endDate: "2026-12-31" }));
      await expect(repo.quyenHoiBeThong(u, NOW)).resolves.toBe("het_khoa");
    });

    test("end_date = hôm nay giờ VN ⇒ còn hỏi; 0h ngày sau giờ VN ⇒ hết khoá", async () => {
      const u = await user();
      const c = await cohort({ bat: true, endDate: "2026-10-16" });
      await enroll(u, c);
      await expect(repo.quyenHoiBeThong(u, new Date("2026-10-16T16:59:59.000Z"))).resolves.toBe("duoc_hoi");
      await expect(repo.quyenHoiBeThong(u, new Date("2026-10-16T17:00:00.000Z"))).resolves.toBe("het_khoa");
      await expect(repo.lopConHoiDuoc(c, new Date("2026-10-16T16:59:59.000Z"))).resolves.toBe("duoc_hoi");
      await expect(repo.lopConHoiDuoc(c, new Date("2026-10-16T17:00:00.000Z"))).resolves.toBe("het_khoa");
    });

    test("end_date NULL ⇒ lấy ngày (giờ VN) của buổi cuối", async () => {
      const u = await user();
      // 15/10 23:30 giờ VN = 15/10 16:30Z ⇒ ngày kết thúc 15/10 ⇒ 16/10 đã hết khoá.
      await enroll(u, await cohort({ bat: true, endDate: null, lastSession: "2026-10-15T16:30:00.000Z" }));
      await expect(repo.quyenHoiBeThong(u, NOW)).resolves.toBe("het_khoa");
      const v = await user();
      // 16/10 00:30 giờ VN (15/10 17:30Z) ⇒ ngày kết thúc 16/10 ⇒ còn hỏi cả ngày 16/10.
      await enroll(v, await cohort({ bat: true, endDate: null, lastSession: "2026-10-15T17:30:00.000Z" }));
      await expect(repo.quyenHoiBeThong(v, NOW)).resolves.toBe("duoc_hoi");
    });

    test("end_date NULL và chưa có buổi ⇒ coi là chưa kết thúc", async () => {
      const u = await user();
      await enroll(u, await cohort({ bat: true, endDate: null }));
      await expect(repo.quyenHoiBeThong(u, NOW)).resolves.toBe("duoc_hoi");
    });

    test("ghi danh không active (withdrawn) không tính ⇒ lop_tat", async () => {
      const u = await user();
      await enroll(u, await cohort({ bat: true, endDate: "2026-12-31" }), "withdrawn");
      await expect(repo.quyenHoiBeThong(u, NOW)).resolves.toBe("lop_tat");
    });

    test("completed ở lớp bật còn hạn ⇒ het_khoa; ở lớp tắt ⇒ lop_tat; thêm active lớp bật còn hạn ⇒ duoc_hoi", async () => {
      const u = await user();
      await enroll(u, await cohort({ bat: true, endDate: "2026-12-31" }), "completed");
      await expect(repo.quyenHoiBeThong(u, NOW)).resolves.toBe("het_khoa");
      await enroll(u, await cohort({ bat: true, endDate: "2026-12-31" }));
      await expect(repo.quyenHoiBeThong(u, NOW)).resolves.toBe("duoc_hoi");
      const v = await user();
      await enroll(v, await cohort({ bat: false, endDate: "2026-12-31" }), "completed");
      await expect(repo.quyenHoiBeThong(v, NOW)).resolves.toBe("lop_tat");
      const w = await user();
      await enroll(w, await cohort({ bat: true, endDate: "2026-10-01" }), "completed");
      await expect(repo.quyenHoiBeThong(w, NOW)).resolves.toBe("het_khoa");
    });

    test.each([["pending"], ["suspended"], ["withdrawn"], ["deferred"], ["transferred"], ["refunded"]])(
      "chỉ có ghi danh %s ở lớp bật (còn hạn hoặc đã kết thúc) ⇒ lop_tat",
      async (status) => {
        const u = await user();
        await enroll(u, await cohort({ bat: true, endDate: "2026-12-31" }), status);
        await enroll(u, await cohort({ bat: true, endDate: "2026-10-01" }), status);
        await expect(repo.quyenHoiBeThong(u, NOW)).resolves.toBe("lop_tat");
      },
    );

    test.each([["trainer"], ["mentor"], ["academic_admin"], ["super_admin"], ["finance_admin"]])(
      "staff (%s) không ghi danh lớp nào ⇒ duoc_hoi",
      async (role) => {
        const u = await user([role]);
        await expect(repo.quyenHoiBeThong(u, NOW)).resolves.toBe("duoc_hoi");
      },
    );

    test("lopConHoiDuoc: lớp tắt ⇒ lop_tat (kể cả đã kết thúc); bật còn hạn ⇒ duoc_hoi", async () => {
      await expect(repo.lopConHoiDuoc(await cohort({ bat: false, endDate: "2026-10-01" }), NOW)).resolves.toBe("lop_tat");
      await expect(repo.lopConHoiDuoc(await cohort({ bat: true, endDate: "2026-12-31" }), NOW)).resolves.toBe("duoc_hoi");
    });
  });

  describe("T2 — giuChoBaoTatHoi (một câu ghi, chạy dưới hnca_api_user)", () => {
    function key(label: string): string {
      const k = `${marker}-${label}`;
      claimKeys.push(k);
      return k;
    }

    async function setBaoLuc(kenh: string, khoa: string, at: string): Promise<void> {
      await db.query("UPDATE he_thong.be_thong_tat_hoi_da_bao SET bao_luc = $3 WHERE kenh = $1 AND khoa = $2", [kenh, khoa, at]);
    }

    test("hai lời giành đồng thời trên hai kết nối ⇒ đúng một bên thắng", async () => {
      const prismaB = new PrismaClient({ datasources: { db: { url: apiUrl } } });
      try {
        const repoB = new UsersRepository(prismaB as never);
        const k = key("dong-thoi");
        const results = await Promise.all([repo.giuChoBaoTatHoi("zalo_1_1", k, NOW), repoB.giuChoBaoTatHoi("zalo_1_1", k, NOW)]);
        expect(results.filter(Boolean)).toHaveLength(1);
      } finally {
        await prismaB.$disconnect();
      }
    });

    test("1-1: lần 2 trong 24h rỗng; bao_luc lùi 25h ⇒ giành lại được", async () => {
      const k = key("mot-mot");
      await expect(repo.giuChoBaoTatHoi("zalo_1_1", k, NOW)).resolves.toBe(true);
      await expect(repo.giuChoBaoTatHoi("zalo_1_1", k, new Date(NOW.getTime() + 23 * 3_600_000))).resolves.toBe(false);
      await setBaoLuc("zalo_1_1", k, new Date(NOW.getTime() - 25 * 3_600_000).toISOString());
      await expect(repo.giuChoBaoTatHoi("zalo_1_1", k, NOW)).resolves.toBe(true);
    });

    test("nhóm: báo 23h59 VN hôm qua ⇒ 0h01 hôm nay giành lại được", async () => {
      const k = key("nhom-qua-ngay");
      // 15/10 23:59 VN = 15/10 16:59Z
      await expect(repo.giuChoBaoTatHoi("zalo_nhom", k, new Date("2026-10-15T16:59:00.000Z"))).resolves.toBe(true);
      // 16/10 00:01 VN = 15/10 17:01Z
      await expect(repo.giuChoBaoTatHoi("zalo_nhom", k, new Date("2026-10-15T17:01:00.000Z"))).resolves.toBe(true);
    });

    test("nhóm: báo 0h01 hôm nay ⇒ 23h59 cùng ngày rỗng; báo đúng 0h00 cũng chặn cả ngày", async () => {
      const k = key("nhom-trong-ngay");
      await expect(repo.giuChoBaoTatHoi("zalo_nhom", k, new Date("2026-10-15T17:01:00.000Z"))).resolves.toBe(true);
      await expect(repo.giuChoBaoTatHoi("zalo_nhom", k, new Date("2026-10-16T16:59:00.000Z"))).resolves.toBe(false);
      const k0 = key("nhom-0h");
      await expect(repo.giuChoBaoTatHoi("zalo_nhom", k0, new Date("2026-10-15T17:00:00.000Z"))).resolves.toBe(true);
      await expect(repo.giuChoBaoTatHoi("zalo_nhom", k0, new Date("2026-10-16T16:59:00.000Z"))).resolves.toBe(false);
    });

    test("hai kênh tách nhau: cùng khoá ở 1-1 và nhóm không chặn lẫn nhau", async () => {
      const k = key("hai-kenh");
      await expect(repo.giuChoBaoTatHoi("zalo_1_1", k, NOW)).resolves.toBe(true);
      await expect(repo.giuChoBaoTatHoi("zalo_nhom", k, NOW)).resolves.toBe(true);
    });
  });
});
