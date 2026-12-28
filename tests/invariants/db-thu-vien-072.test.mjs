// L3 — migration 072 (mục Tài liệu): ràng buộc và quyền của sáu bảng mới + hai cột mới, chạy trên Postgres thật.
// Mỗi CHECK có một ca đỏ (đúng mã lỗi Postgres: 23514 CHECK, 23505 UNIQUE/PK, 23503 FK, 42501 thiếu quyền, kèm tên
// ràng buộc) và một ca xanh đi qua. Ca nào vào transaction rồi ROLLBACK nên không để lại dòng nào.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const API_USER_URL = process.env.TEST_HNCA_API_USER_URL;
const WORKER_USER_URL = process.env.TEST_HNCA_WORKER_USER_URL;

if (!DATABASE_URL) throw new Error("db-thu-vien-072.test.mjs cần DATABASE_URL của DB test.");
if (!API_USER_URL) throw new Error("db-thu-vien-072.test.mjs cần TEST_HNCA_API_USER_URL (kết nối bằng hnca_api_user).");
if (!WORKER_USER_URL) throw new Error("db-thu-vien-072.test.mjs cần TEST_HNCA_WORKER_USER_URL (kết nối bằng hnca_worker_user).");
assertNotProductionDatabase(DATABASE_URL, "db-thu-vien-072.test.mjs");
assertNotProductionDatabase(API_USER_URL, "db-thu-vien-072.test.mjs (TEST_HNCA_API_USER_URL)");
assertNotProductionDatabase(WORKER_USER_URL, "db-thu-vien-072.test.mjs (TEST_HNCA_WORKER_USER_URL)");

const MIGRATION_BODY = readFileSync(new URL("../../db/migrations/072_thu_vien.sql", import.meta.url), "utf8")
  .replace(/^BEGIN;$/m, "")
  .replace(/^COMMIT;$/m, "");
const WORKER_GRANTS_SQL = readFileSync(new URL("../../db/grants/hnca_worker_user.sql", import.meta.url), "utf8");

const BANG = ["bai_viet", "bai_viet_anh", "bai_viet_thich", "binh_luan", "theo_doi_tac_gia", "thu_vien_sach"].map((t) => `lop_hoc.${t}`);
const SEQUENCES = ["bai_viet", "bai_viet_anh", "binh_luan", "thu_vien_sach"].map((t) => `lop_hoc.${t}_id_seq`);
const NHOM = [
  "lam-viec-voi-ai", "noi-dung-thuong-hieu", "tai-lieu-tro-ly", "khach-hang", "giao-viec",
  "van-hanh", "ky-thuat", "nen-tang", "tra-cuu", "chia-se", "buoi-mentor",
];

async function withClient(url, fn, { lock = false } = {}) {
  const client = new Client({ connectionString: url });
  await client.connect();
  if (lock) await acquireGrantLock(client);
  try {
    await client.query("BEGIN");
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    if (lock) await releaseGrantLock(client);
    await client.end();
  }
}
const withSuperuser = (fn, opts) => withClient(DATABASE_URL, fn, opts);

async function expectReject(client, sql, params, code, constraint) {
  await client.query("SAVEPOINT expect_reject");
  await assert.rejects(client.query(sql, params), (err) => {
    assert.equal(err.code, code, `mã lỗi ${err.code} (${err.message})`);
    if (constraint) assert.equal(err.constraint, constraint);
    return true;
  });
  await client.query("ROLLBACK TO SAVEPOINT expect_reject");
}

async function expectOk(client, sql, params) {
  await client.query("SAVEPOINT expect_ok");
  const result = await client.query(sql, params);
  await client.query("ROLLBACK TO SAVEPOINT expect_ok");
  return result;
}

async function seedUsers(client) {
  const marker = `l3-072-${randomUUID()}`;
  const ids = [];
  for (const i of [1, 2, 3]) {
    const { rows: [u] } = await client.query("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${marker}-${i}@example.test`, `${marker}-${i}`]);
    ids.push(u.id);
  }
  return { marker, userId: ids[0], userId2: ids[1], userId3: ids[2] };
}

const BAI_COLS = "slug, tac_gia_id, tieu_de, noi_dung_md";
async function insertBai(client, userId, marker, extra = {}) {
  const cols = { slug: `${marker}-${randomUUID().slice(0, 8)}`, tac_gia_id: userId, tieu_de: "Tiêu đề hợp lệ", noi_dung_md: "Nội dung", ...extra };
  const keys = Object.keys(cols);
  const { rows: [r] } = await client.query(
    `INSERT INTO lop_hoc.bai_viet (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    keys.map((k) => cols[k]),
  );
  return r.id;
}
const BAI_INSERT = `INSERT INTO lop_hoc.bai_viet (${BAI_COLS}) VALUES ($1, $2, $3, $4)`;

test("072: áp thân migration hai lần liên tiếp không lỗi", async () => {
  await withSuperuser(async (client) => {
    await client.query(MIGRATION_BODY);
    await client.query(MIGRATION_BODY);
  }, { lock: true });
});

test("072 bai_viet: slug — đúng dạng thì qua; hoa, dấu, khoảng trắng, gạch đôi, rỗng bị CHECK; trùng bị 23505", async () => {
  await withSuperuser(async (client) => {
    const { marker, userId } = await seedUsers(client);
    await client.query(BAI_INSERT, [`${marker}-a-1`, userId, "Tiêu đề hợp lệ", "x"]);
    for (const xau of ["Hoa", "có-dấu", "co khoang", "gach--doi", "-dau", "cuoi-", "", `${"a".repeat(201)}`]) {
      await expectReject(client, BAI_INSERT, [xau, userId, "Tiêu đề hợp lệ", "x"], "23514", "chk_bai_viet_slug");
    }
    await expectReject(client, BAI_INSERT, [`${marker}-a-1`, userId, "Tiêu đề hợp lệ", "x"], "23505", "uq_bai_viet_slug");
    await expectOk(client, BAI_INSERT, ["a".repeat(200), userId, "Tiêu đề hợp lệ", "x"]);
  });
});

test("072 bai_viet: tiêu đề 5–150 ký tự; phụ đề ≤ 300; nội dung ≤ 200.000; khoá ngoại tác giả", async () => {
  await withSuperuser(async (client) => {
    const { marker, userId } = await seedUsers(client);
    const slug = () => `${marker}-${randomUUID().slice(0, 8)}`;
    await expectReject(client, BAI_INSERT, [slug(), userId, "Abcd", "x"], "23514", "chk_bai_viet_tieu_de");
    await expectReject(client, BAI_INSERT, [slug(), userId, "x".repeat(151), "x"], "23514", "chk_bai_viet_tieu_de");
    await expectOk(client, BAI_INSERT, [slug(), userId, "Năm k", "x"]);
    await expectOk(client, BAI_INSERT, [slug(), userId, "x".repeat(150), "x"]);

    const withPhuDe = (v) => client.query("INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, phu_de) VALUES ($1, $2, $3, $4, $5)", [slug(), userId, "Tiêu đề hợp lệ", "x", v]);
    await expectReject(client, "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, phu_de) VALUES ($1, $2, $3, $4, $5)", [slug(), userId, "Tiêu đề hợp lệ", "x", "x".repeat(301)], "23514", "chk_bai_viet_phu_de");
    await client.query("SAVEPOINT p");
    await withPhuDe("x".repeat(300));
    await withPhuDe(null);
    await client.query("ROLLBACK TO SAVEPOINT p");

    await expectReject(client, BAI_INSERT, [slug(), userId, "Tiêu đề hợp lệ", "x".repeat(200001)], "23514", "chk_bai_viet_noi_dung_md");
    await expectOk(client, BAI_INSERT, [slug(), userId, "Tiêu đề hợp lệ", "x".repeat(200000)]);
    await expectOk(client, BAI_INSERT, [slug(), userId, "Tiêu đề hợp lệ", ""]);

    await expectReject(client, BAI_INSERT, [slug(), -1, "Tiêu đề hợp lệ", "x"], "23503");
    await expectReject(client, "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, duyet_boi) VALUES ($1, $2, $3, $4, $5)", [slug(), userId, "Tiêu đề hợp lệ", "x", -1], "23503");
  });
});

test("072 bai_viet: nhóm là danh sách đóng (đủ 11 nhóm kể cả buoi-mentor, hoặc NULL); trạng thái là danh sách đóng", async () => {
  await withSuperuser(async (client) => {
    const { marker, userId } = await seedUsers(client);
    for (const nhom of NHOM) await insertBai(client, userId, marker, { nhom });
    await insertBai(client, userId, marker, { nhom: null });
    for (const xau of ["", "khac", "Lam-viec-voi-ai", "buoi_mentor"]) {
      await expectReject(client, "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, nhom) VALUES ($1, $2, $3, $4, $5)",
        [`${marker}-n`, userId, "Tiêu đề hợp lệ", "x", xau], "23514", "chk_bai_viet_nhom");
    }
    const { rows: [macDinh] } = await client.query("SELECT trang_thai FROM lop_hoc.bai_viet WHERE id = $1", [await insertBai(client, userId, marker)]);
    assert.equal(macDinh.trang_thai, "nhap");
    for (const trangThai of ["nhap", "cho_duyet"]) await insertBai(client, userId, marker, { trang_thai: trangThai });
    await insertBai(client, userId, marker, { trang_thai: "da_dang", dang_luc: new Date() });
    await insertBai(client, userId, marker, { trang_thai: "tu_choi", ly_do_tu_choi: "Thiếu chú thích ảnh" });
    await insertBai(client, userId, marker, { trang_thai: "go", ly_do_go: "Trùng bài khác" });
    for (const xau of ["", "published", "Nhap", "xoa"]) {
      await expectReject(client, "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, trang_thai) VALUES ($1, $2, $3, $4, $5)",
        [`${marker}-t`, userId, "Tiêu đề hợp lệ", "x", xau], "23514", "chk_bai_viet_trang_thai");
    }
  });
});

test("072 bai_viet: lý do từ chối / lý do gỡ bắt buộc đúng trạng thái; cho_be_thong chỉ khi da_dang; da_dang phải có dang_luc", async () => {
  await withSuperuser(async (client) => {
    const { marker, userId } = await seedUsers(client);
    const ins = (extra) => insertBai(client, userId, marker, extra);
    const reject = async (extra, constraint) => {
      await client.query("SAVEPOINT r");
      await assert.rejects(ins(extra), (err) => {
        assert.equal(err.code, "23514", err.message);
        assert.equal(err.constraint, constraint);
        return true;
      });
      await client.query("ROLLBACK TO SAVEPOINT r");
    };
    await reject({ trang_thai: "tu_choi" }, "chk_bai_viet_ly_do_tu_choi");
    await reject({ trang_thai: "tu_choi", ly_do_tu_choi: "   " }, "chk_bai_viet_ly_do_tu_choi");
    await reject({ trang_thai: "go" }, "chk_bai_viet_ly_do_go");
    await reject({ trang_thai: "go", ly_do_go: "" }, "chk_bai_viet_ly_do_go");
    await ins({ trang_thai: "nhap", ly_do_tu_choi: "để lại lý do cũ" });

    for (const trangThai of ["nhap", "cho_duyet", "tu_choi", "go"]) {
      await reject({ trang_thai: trangThai, cho_be_thong: true, ly_do_tu_choi: "x", ly_do_go: "x" }, "chk_bai_viet_cho_be_thong");
    }
    await ins({ trang_thai: "da_dang", dang_luc: new Date(), cho_be_thong: true });
    await ins({ trang_thai: "nhap", cho_be_thong: false });

    await reject({ trang_thai: "da_dang" }, "chk_bai_viet_dang_luc");

    // Đổi trạng thái của dòng có sẵn cũng bị chặn (UPDATE đi qua cùng CHECK).
    const id = await ins({ trang_thai: "da_dang", dang_luc: new Date(), cho_be_thong: true });
    await expectReject(client, "UPDATE lop_hoc.bai_viet SET trang_thai = 'go', ly_do_go = 'lý do' WHERE id = $1", [id], "23514", "chk_bai_viet_cho_be_thong");
    await expectOk(client, "UPDATE lop_hoc.bai_viet SET trang_thai = 'go', ly_do_go = 'lý do', cho_be_thong = false WHERE id = $1", [id]);
  });
});

test("072 bai_viet: bản sửa dở (ban_sua_*) theo cùng giới hạn độ dài, NULL được", async () => {
  await withSuperuser(async (client) => {
    const { marker, userId } = await seedUsers(client);
    const id = await insertBai(client, userId, marker, { trang_thai: "da_dang", dang_luc: new Date() });
    const upd = (col, v) => [`UPDATE lop_hoc.bai_viet SET ${col} = $1 WHERE id = $2`, [v, id]];
    await expectReject(client, ...upd("ban_sua_tieu_de", "Abcd"), "23514", "chk_bai_viet_ban_sua_tieu_de");
    await expectReject(client, ...upd("ban_sua_tieu_de", "x".repeat(151)), "23514", "chk_bai_viet_ban_sua_tieu_de");
    await expectOk(client, ...upd("ban_sua_tieu_de", "Tiêu đề mới"));
    await expectReject(client, ...upd("ban_sua_phu_de", "x".repeat(301)), "23514", "chk_bai_viet_ban_sua_phu_de");
    await expectOk(client, ...upd("ban_sua_phu_de", "x".repeat(300)));
    await expectReject(client, ...upd("ban_sua_md", "x".repeat(200001)), "23514", "chk_bai_viet_ban_sua_md");
    await expectOk(client, ...upd("ban_sua_md", "x".repeat(200000)));
    await expectOk(client, ...upd("ban_sua_md", null));
  });
});

test("072 bai_viet_anh: loại ảnh danh sách đóng, 0 < kích thước ≤ 5 MB, r2_key không rỗng và duy nhất, khoá ngoại", async () => {
  await withSuperuser(async (client) => {
    const { marker, userId } = await seedUsers(client);
    const baiId = await insertBai(client, userId, marker);
    const INS = "INSERT INTO lop_hoc.bai_viet_anh (bai_viet_id, r2_key, mime, size_bytes, tao_boi) VALUES ($1, $2, $3, $4, $5)";
    for (const mime of ["image/jpeg", "image/png", "image/webp", "image/gif", "image/svg+xml"]) {
      await client.query(INS, [baiId, `${marker}/${mime}`, mime, 1, userId]);
    }
    for (const mime of ["image/bmp", "application/pdf", "IMAGE/PNG", ""]) {
      await expectReject(client, INS, [baiId, `${marker}/x`, mime, 1, userId], "23514", "chk_bai_viet_anh_mime");
    }
    await expectReject(client, INS, [baiId, `${marker}/x`, "image/png", 0, userId], "23514", "chk_bai_viet_anh_size");
    await expectReject(client, INS, [baiId, `${marker}/x`, "image/png", 5242881, userId], "23514", "chk_bai_viet_anh_size");
    await expectOk(client, INS, [baiId, `${marker}/ok`, "image/png", 5242880, userId]);
    await expectReject(client, INS, [baiId, "", "image/png", 1, userId], "23514", "chk_bai_viet_anh_r2_key");
    await expectReject(client, INS, [baiId, `${marker}/image/png`, "image/png", 1, userId], "23505", "uq_bai_viet_anh_r2_key");
    await expectReject(client, INS, [-1, `${marker}/x`, "image/png", 1, userId], "23503");
    await expectReject(client, INS, [baiId, `${marker}/x`, "image/png", 1, -1], "23503");
  });
});

test("072 bai_viet_thich: thích trùng ⇒ lỗi khoá chính; khoá ngoại bài và người; người khác thích được", async () => {
  await withSuperuser(async (client) => {
    const { marker, userId, userId2 } = await seedUsers(client);
    const baiId = await insertBai(client, userId, marker);
    const INS = "INSERT INTO lop_hoc.bai_viet_thich (bai_viet_id, user_id) VALUES ($1, $2)";
    await client.query(INS, [baiId, userId]);
    await expectReject(client, INS, [baiId, userId], "23505", "bai_viet_thich_pkey");
    await client.query(INS, [baiId, userId2]);
    await expectReject(client, INS, [-1, userId], "23503");
    await expectReject(client, INS, [baiId, -1], "23503");
    const { rows: [{ n }] } = await client.query("SELECT count(*)::int AS n FROM lop_hoc.bai_viet_thich WHERE bai_viet_id = $1", [baiId]);
    assert.equal(n, 2);
  });
});

test("072 binh_luan: nội dung 1–5.000 ký tự; cha_id phải là bình luận CÙNG bài; không tự làm cha mình; xoa_boi cần xoa_luc", async () => {
  await withSuperuser(async (client) => {
    const { marker, userId } = await seedUsers(client);
    const bai1 = await insertBai(client, userId, marker);
    const bai2 = await insertBai(client, userId, marker);
    const INS = "INSERT INTO lop_hoc.binh_luan (bai_viet_id, cha_id, user_id, noi_dung) VALUES ($1, $2, $3, $4) RETURNING id";
    const { rows: [goc] } = await client.query(INS, [bai1, null, userId, "Bình luận gốc"]);
    await client.query(INS, [bai1, goc.id, userId, "Trả lời cùng bài"]);

    await expectReject(client, INS, [bai2, goc.id, userId, "Trả lời nhầm sang bài khác"], "23503", "fk_binh_luan_cha_cung_bai");
    await expectReject(client, INS, [bai1, 999999999, userId, "Cha không tồn tại"], "23503", "fk_binh_luan_cha_cung_bai");

    await expectReject(client, INS, [bai1, null, userId, ""], "23514", "chk_binh_luan_noi_dung");
    await expectReject(client, INS, [bai1, null, userId, "x".repeat(5001)], "23514", "chk_binh_luan_noi_dung");
    await expectOk(client, INS, [bai1, null, userId, "x".repeat(5000)]);
    await expectOk(client, INS, [bai1, null, userId, "x"]);

    await expectReject(client, "UPDATE lop_hoc.binh_luan SET cha_id = id WHERE id = $1", [goc.id], "23514", "chk_binh_luan_khong_tu_tra_loi");

    await expectReject(client, "UPDATE lop_hoc.binh_luan SET xoa_boi = $2 WHERE id = $1", [goc.id, userId], "23514", "chk_binh_luan_xoa");
    await expectOk(client, "UPDATE lop_hoc.binh_luan SET xoa_boi = $2, xoa_luc = now() WHERE id = $1", [goc.id, userId]);
    await expectReject(client, INS, [-1, null, userId, "Bài không tồn tại"], "23503");
    await expectReject(client, INS, [bai1, null, -1, "Người không tồn tại"], "23503");
  });
});

test("072 theo_doi_tac_gia: không tự theo dõi mình; theo dõi trùng ⇒ 23505; khoá ngoại", async () => {
  await withSuperuser(async (client) => {
    const { userId, userId2 } = await seedUsers(client);
    const INS = "INSERT INTO lop_hoc.theo_doi_tac_gia (nguoi_theo_doi_id, tac_gia_id) VALUES ($1, $2)";
    await expectReject(client, INS, [userId, userId], "23514", "chk_theo_doi_tac_gia_khong_tu_theo_doi");
    await client.query(INS, [userId, userId2]);
    await expectReject(client, INS, [userId, userId2], "23505", "theo_doi_tac_gia_pkey");
    await client.query(INS, [userId2, userId]);
    await expectReject(client, INS, [-1, userId2], "23503");
    await expectReject(client, INS, [userId, -1], "23503");
  });
});

test("072 thu_vien_sach: file cần quyền phát hành + ghi chú; phải có file hoặc link; file đi cùng mime và kích thước; danh sách đóng quyền", async () => {
  await withSuperuser(async (client) => {
    const { userId } = await seedUsers(client);
    const COLS = ["tieu_de", "tac_gia", "tom_tat_md", "link_chinh_thuc", "file_key", "file_mime", "file_size_bytes", "quyen_phat_hanh", "quyen_ghi_chu", "tao_boi"];
    const base = { tieu_de: "Sách mẫu", tac_gia: "Tác giả", tom_tat_md: "Tóm tắt", link_chinh_thuc: null, file_key: null, file_mime: null, file_size_bytes: null, quyen_phat_hanh: null, quyen_ghi_chu: null, tao_boi: userId };
    const run = (extra) => {
      const v = { ...base, ...extra };
      return [`INSERT INTO lop_hoc.thu_vien_sach (${COLS.join(", ")}) VALUES (${COLS.map((_, i) => `$${i + 1}`).join(", ")})`, COLS.map((c) => v[c])];
    };
    const FILE = { file_key: "thu-vien/sach/a.pdf", file_mime: "application/pdf", file_size_bytes: 1000 };
    const QUYEN = { quyen_phat_hanh: "tac_gia_cho_phep", quyen_ghi_chu: "Tác giả đồng ý bằng email 01/12/2026" };
    const LINK = { link_chinh_thuc: "https://example.com/mua" };

    // Xanh: chỉ link; chỉ file có quyền; cả hai.
    await expectOk(client, ...run(LINK));
    await expectOk(client, ...run({ ...FILE, ...QUYEN }));
    await expectOk(client, ...run({ ...FILE, ...QUYEN, ...LINK }));
    for (const q of ["tac_gia_cho_phep", "mien_phi_cong_khai", "cua_doi_minh"]) await expectOk(client, ...run({ ...LINK, quyen_phat_hanh: q }));

    // Đỏ 1: có file mà thiếu quyền phát hành hoặc ghi chú (trống cũng không được).
    await expectReject(client, ...run({ ...FILE, ...LINK }), "23514", "chk_thu_vien_sach_file_can_quyen");
    await expectReject(client, ...run({ ...FILE, ...LINK, quyen_phat_hanh: "tac_gia_cho_phep" }), "23514", "chk_thu_vien_sach_file_can_quyen");
    await expectReject(client, ...run({ ...FILE, ...LINK, quyen_ghi_chu: "có ghi chú nhưng thiếu loại quyền" }), "23514", "chk_thu_vien_sach_file_can_quyen");
    await expectReject(client, ...run({ ...FILE, ...LINK, ...QUYEN, quyen_ghi_chu: "   " }), "23514", "chk_thu_vien_sach_file_can_quyen");
    // Đỏ 2: không file, không link.
    await expectReject(client, ...run({}), "23514", "chk_thu_vien_sach_co_file_hoac_link");
    await expectReject(client, ...run({ ...QUYEN }), "23514", "chk_thu_vien_sach_co_file_hoac_link");
    // Phụ: file_key, mime, kích thước đi cùng nhau; quyền ngoài danh sách; link không phải https; độ dài.
    await expectReject(client, ...run({ ...LINK, ...QUYEN, file_key: "k" }), "23514", "chk_thu_vien_sach_file_di_cung");
    await expectReject(client, ...run({ ...LINK, file_mime: "application/pdf" }), "23514", "chk_thu_vien_sach_file_di_cung");
    await expectReject(client, ...run({ ...FILE, ...QUYEN, file_size_bytes: 0 }), "23514", "chk_thu_vien_sach_file_di_cung");
    await expectReject(client, ...run({ ...LINK, quyen_phat_hanh: "tu_do" }), "23514", "chk_thu_vien_sach_quyen_phat_hanh");
    await expectReject(client, ...run({ link_chinh_thuc: "http://example.com" }), "23514", "chk_thu_vien_sach_link");
    await expectReject(client, ...run({ ...LINK, tieu_de: "" }), "23514", "chk_thu_vien_sach_tieu_de");
    await expectReject(client, ...run({ ...LINK, tac_gia: "x".repeat(201) }), "23514", "chk_thu_vien_sach_tac_gia");
    await expectReject(client, ...run({ ...LINK, tom_tat_md: "x".repeat(20001) }), "23514", "chk_thu_vien_sach_tom_tat");
    await expectReject(client, ...run({ ...LINK, tao_boi: -1 }), "23503");
    // Mặc định an toàn: sách mới ẩn.
    const [sql, params] = run(LINK);
    const { rows: [moi] } = await client.query(`${sql} RETURNING hien, thu_tu`, params);
    assert.deepEqual({ hien: moi.hien, thu_tu: moi.thu_tu }, { hien: false, thu_tu: 0 });
  });
});

test("072 cột mới: gioi_thieu_ngan ≤ 300; knowledge_documents.bai_viet_id có khoá ngoại; từ 076 UNIQUE chỉ áp cho nguon='bai_viet'", async () => {
  await withSuperuser(async (client) => {
    const { marker, userId } = await seedUsers(client);
    const UPD = "UPDATE he_thong.nguoi_dung SET gioi_thieu_ngan = $2 WHERE id = $1";
    await expectOk(client, UPD, [userId, "x".repeat(300)]);
    await expectOk(client, UPD, [userId, null]);
    await expectReject(client, UPD, [userId, "x".repeat(301)], "23514", "chk_nguoi_dung_gioi_thieu_ngan");

    const baiId = await insertBai(client, userId, marker);
    const bai2 = await insertBai(client, userId, marker);
    const INS = "INSERT INTO lop_hoc.knowledge_documents (scope, title, storage_key, mime_type, file_size_bytes, uploaded_by, bai_viet_id) VALUES ('global', $1, $2, 'text/markdown', 10, $3, $4)";
    await client.query(INS, [`${marker}-1`, `${marker}/1.md`, userId, baiId]);
    // Dòng upload nối cùng bài (liên kết do script nhập PR 1) không bị UNIQUE: 076 H2 chỉ áp UNIQUE cho nguon = 'bai_viet'
    // (db-thu-vien-076.test.mjs kiểm phần UNIQUE đó).
    await client.query(INS, [`${marker}-2`, `${marker}/2.md`, userId, baiId]);
    await client.query(INS, [`${marker}-3`, `${marker}/3.md`, userId, bai2]);
    await client.query(INS, [`${marker}-4`, `${marker}/4.md`, userId, null]);
    await client.query(INS, [`${marker}-5`, `${marker}/5.md`, userId, null]);
    await expectReject(client, INS, [`${marker}-6`, `${marker}/6.md`, userId, -1], "23503", "fk_knowledge_documents_bai_viet");
  });
});

test("072: hnca_api_user (kết nối thật) SELECT/INSERT/UPDATE sáu bảng; DELETE chỉ thích + theo dõi; xoá bài/bình luận/ảnh/sách và TRUNCATE bị 42501", async () => {
  await withClient(API_USER_URL, async (client) => {
    const { rows: [who] } = await client.query("SELECT current_user AS u");
    assert.equal(who.u, "hnca_api_user");
    const { marker, userId, userId2 } = await seedUsers(client);

    const baiId = await insertBai(client, userId, marker);
    await client.query("UPDATE lop_hoc.bai_viet SET sua_luc = now() WHERE id = $1", [baiId]);
    const { rows: [anh] } = await client.query(
      "INSERT INTO lop_hoc.bai_viet_anh (bai_viet_id, r2_key, mime, size_bytes, tao_boi) VALUES ($1, $2, 'image/png', 1, $3) RETURNING id", [baiId, `${marker}/a`, userId]);
    await client.query("UPDATE lop_hoc.bai_viet_anh SET size_bytes = 2 WHERE id = $1", [anh.id]);
    const { rows: [bl] } = await client.query("INSERT INTO lop_hoc.binh_luan (bai_viet_id, user_id, noi_dung) VALUES ($1, $2, 'x') RETURNING id", [baiId, userId]);
    await client.query("UPDATE lop_hoc.binh_luan SET sua_luc = now() WHERE id = $1", [bl.id]);
    const { rows: [sach] } = await client.query(
      "INSERT INTO lop_hoc.thu_vien_sach (tieu_de, tac_gia, tom_tat_md, link_chinh_thuc, tao_boi) VALUES ('S', 'T', 'x', 'https://example.com', $1) RETURNING id", [userId]);
    await client.query("UPDATE lop_hoc.thu_vien_sach SET hien = true WHERE id = $1", [sach.id]);
    await client.query("INSERT INTO lop_hoc.bai_viet_thich (bai_viet_id, user_id) VALUES ($1, $2)", [baiId, userId2]);
    await client.query("INSERT INTO lop_hoc.theo_doi_tac_gia (nguoi_theo_doi_id, tac_gia_id) VALUES ($1, $2)", [userId2, userId]);
    await client.query("UPDATE lop_hoc.bai_viet_thich SET tao_luc = now()");
    await client.query("UPDATE lop_hoc.theo_doi_tac_gia SET tao_luc = now()");
    for (const t of BANG) {
      const { rows } = await client.query(`SELECT 1 FROM ${t} LIMIT 1`);
      assert.ok(rows.length >= 0);
    }

    // Bỏ thích, bỏ theo dõi: xoá dòng được.
    const bo = await client.query("DELETE FROM lop_hoc.bai_viet_thich WHERE bai_viet_id = $1 AND user_id = $2", [baiId, userId2]);
    assert.equal(bo.rowCount, 1);
    const boTheoDoi = await client.query("DELETE FROM lop_hoc.theo_doi_tac_gia WHERE nguoi_theo_doi_id = $1 AND tac_gia_id = $2", [userId2, userId]);
    assert.equal(boTheoDoi.rowCount, 1);

    // Còn lại xoá mềm: DELETE và TRUNCATE đều bị từ chối, kể cả WHERE false.
    for (const t of ["lop_hoc.bai_viet", "lop_hoc.bai_viet_anh", "lop_hoc.binh_luan", "lop_hoc.thu_vien_sach"]) {
      await expectReject(client, `DELETE FROM ${t} WHERE false`, [], "42501");
    }
    for (const t of BANG) await expectReject(client, `TRUNCATE ${t}`, [], "42501");

    // Sequence: USAGE + SELECT, không setval.
    for (const s of SEQUENCES) {
      await client.query(`SELECT nextval('${s}')`);
      await client.query(`SELECT last_value FROM ${s}`);
      await expectReject(client, `SELECT setval('${s}', 1000000)`, [], "42501");
    }

    // Cột mới trên bảng có sẵn đọc/ghi được bằng quyền mức bảng sẵn có.
    await client.query("UPDATE he_thong.nguoi_dung SET gioi_thieu_ngan = 'Giới thiệu' WHERE id = $1", [userId]);
    const { rows: [nd] } = await client.query("SELECT gioi_thieu_ngan FROM he_thong.nguoi_dung WHERE id = $1", [userId]);
    assert.equal(nd.gioi_thieu_ngan, "Giới thiệu");
    await client.query("SELECT bai_viet_id FROM lop_hoc.knowledge_documents LIMIT 1");
  });
});

test("072: hnca_worker_user (kết nối thật) không đọc, không ghi sáu bảng và sequence (42501)", async () => {
  await withClient(WORKER_USER_URL, async (client) => {
    const { rows: [who] } = await client.query("SELECT current_user AS u");
    assert.equal(who.u, "hnca_worker_user");
    for (const t of BANG) {
      await expectReject(client, `SELECT 1 FROM ${t}`, [], "42501");
      await expectReject(client, `UPDATE ${t} SET tao_luc = tao_luc WHERE false`, [], "42501");
    }
    await expectReject(client, "INSERT INTO lop_hoc.bai_viet_thich (bai_viet_id, user_id) VALUES (1, 1)", [], "42501");
    for (const s of SEQUENCES) {
      await expectReject(client, `SELECT nextval('${s}')`, [], "42501");
      await expectReject(client, `SELECT last_value FROM ${s}`, [], "42501");
    }
    // Cột mới của nguoi_dung không nằm trong quyền cột của worker.
    await expectReject(client, "SELECT gioi_thieu_ngan FROM he_thong.nguoi_dung", [], "42501");
    await expectReject(client, "SELECT bai_viet_id FROM lop_hoc.knowledge_documents", [], "42501");
  }, { lock: true });
});

test("072: hnca_zalobot_user và hnca_ingestion_user không đọc, không ghi bảng và sequence kể cả khi vừa bị GRANT rộng", async () => {
  await withSuperuser(async (client) => {
    for (const role of ["hnca_zalobot_user", "hnca_ingestion_user"]) {
      const { rows } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
      if (rows.length === 0) await client.query(`CREATE ROLE ${role}`);
      await client.query(`GRANT USAGE ON SCHEMA lop_hoc TO ${role}`);
      for (const t of BANG) await client.query(`GRANT ALL ON ${t} TO ${role}`);
      for (const s of SEQUENCES) await client.query(`GRANT ALL ON SEQUENCE ${s} TO ${role}`);
    }
    await client.query(MIGRATION_BODY);
    for (const role of ["hnca_zalobot_user", "hnca_ingestion_user"]) {
      await client.query(`SET LOCAL ROLE ${role}`);
      for (const t of BANG) await expectReject(client, `SELECT 1 FROM ${t}`, [], "42501");
      await expectReject(client, "INSERT INTO lop_hoc.bai_viet_thich (bai_viet_id, user_id) VALUES (1, 1)", [], "42501");
      for (const s of SEQUENCES) await expectReject(client, `SELECT nextval('${s}')`, [], "42501");
      await client.query("RESET ROLE");
    }
  }, { lock: true });
});

test("072: migration cấp đúng quyền bảng + sequence cho hnca_api_user, thu quyền worker, không cấp PUBLIC; file grants của worker cũng thu", async () => {
  await withSuperuser(async (client) => {
    const PRIVS = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];
    const privileges = async (role, table) => {
      const { rows } = await client.query(
        "SELECT p AS privilege, has_table_privilege($1, $2, p) AS granted FROM unnest($3::text[]) p", [role, table, PRIVS]);
      return Object.fromEntries(rows.map((r) => [r.privilege, r.granted]));
    };
    const seqPrivileges = async (role, seq) => {
      const { rows } = await client.query(
        "SELECT p AS privilege, has_sequence_privilege($1, $2, p) AS granted FROM unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) p", [role, seq]);
      return Object.fromEntries(rows.map((r) => [r.privilege, r.granted]));
    };
    for (const t of BANG) {
      await client.query(`REVOKE ALL ON ${t} FROM hnca_api_user`);
      await client.query(`GRANT ALL ON ${t} TO hnca_worker_user, PUBLIC`);
    }
    for (const s of SEQUENCES) await client.query(`GRANT ALL ON SEQUENCE ${s} TO hnca_worker_user, hnca_api_user, PUBLIC`);

    await client.query(MIGRATION_BODY);

    const DUOC_XOA = new Set(["lop_hoc.bai_viet_thich", "lop_hoc.theo_doi_tac_gia"]);
    for (const t of BANG) {
      assert.deepEqual(
        await privileges("hnca_api_user", t),
        { SELECT: true, INSERT: true, UPDATE: true, DELETE: DUOC_XOA.has(t), TRUNCATE: false, REFERENCES: false, TRIGGER: false },
        `quyền hnca_api_user trên ${t}`,
      );
      assert.ok(Object.values(await privileges("hnca_worker_user", t)).every((v) => v === false), `worker còn quyền trên ${t}`);
      const { rows: congKhai } = await client.query("SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = $1::regclass AND a.grantee = 0", [t]);
      assert.deepEqual(congKhai, [], `${t} còn cấp cho PUBLIC`);
    }
    for (const s of SEQUENCES) {
      assert.deepEqual(await seqPrivileges("hnca_api_user", s), { USAGE: true, SELECT: true, UPDATE: false });
      assert.ok(Object.values(await seqPrivileges("hnca_worker_user", s)).every((v) => v === false), `worker còn quyền trên ${s}`);
      const { rows: congKhai } = await client.query("SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = $1::regclass AND a.grantee = 0", [s]);
      assert.deepEqual(congKhai, [], `${s} còn cấp cho PUBLIC`);
    }

    for (const t of BANG) await client.query(`GRANT ALL ON ${t} TO hnca_worker_user`);
    await client.query(WORKER_GRANTS_SQL);
    for (const t of BANG) {
      assert.ok(Object.values(await privileges("hnca_worker_user", t)).every((v) => v === false), `file grants của worker không thu quyền trên ${t}`);
    }
  }, { lock: true });
});
