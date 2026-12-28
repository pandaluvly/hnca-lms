/**
 * SEC-AUDIT-04 family — kiểm chứng thật (không mock) hiệu lực của migration
 * `db/migrations/010_audit_logs_immutability.sql` trên một Postgres thật.
 *
 * Nguồn sự thật: .ai/PLAN-audit-trail-phase3c-bis.md §3 (v8 PASS, job `5e10aefeff74`).
 *
 * Vì sao KHÔNG mock: test này tồn tại chính vì mock không thể chứng minh REVOKE/trigger
 * có tác dụng thật trên Postgres — chỉ một kết nối thật tới DB đã áp dụng migration 010
 * mới trả lời được câu hỏi "role bị revoke có thực sự bị chặn không".
 *
 * Bốn nhóm test, theo đúng thiết kế PLAN §3:
 *  - 04 / 04b : introspection thuần (has_table_privilege/has_sequence_privilege) — không
 *               thực hiện thao tác thật, chỉ hỏi ACL layer. Dùng bất kỳ connection nào
 *               (kể cả owner) vì các hàm này đọc pg_catalog, không cần connect AS role đó.
 *  - 04c/04d/04f : trigger layer — kết nối bằng OWNER (DATABASE_URL, chưa bị REVOKE gì) để
 *               chứng minh trigger tự nó chặn UPDATE/DELETE/TRUNCATE, kể cả khi
 *               session_replication_role='replica' (04f) — ENABLE ALWAYS TRIGGER giữ hiệu lực.
 *               Dùng SAVEPOINT để "hồi phục" sau mỗi exception, tránh 25P02
 *               (in_failed_sql_transaction) làm hỏng assertion của thao tác kế tiếp trong
 *               cùng 1 transaction. KHÔNG BAO GIỜ COMMIT — seed data bị xoá bằng ROLLBACK
 *               cuối cùng (bảng là append-only, không có cách nào DELETE thật để dọn dẹp).
 *  - 04h      : positive control — hnca_api_user vẫn INSERT được bình thường (chứng minh
 *               REVOKE không quá tay, không chặn nhầm quyền hợp lệ).
 *
 * Guard: skip toàn bộ nếu thiếu biến môi trường cần thiết (máy dev không có role thật) —
 * để `pnpm test` chạy được trên máy Panda mà không cần Postgres có sẵn 2 role này.
 *
 * MUST dùng `new pg.Client()` (không dùng `pg.Pool.query()`) cho mỗi test cần SAVEPOINT —
 * pool có thể trả về connection vật lý khác nhau giữa các query, làm đứt chuỗi SAVEPOINT.
 */
import { Client } from 'pg';

const OWNER_URL = process.env.DATABASE_URL;
const API_USER_URL = process.env.TEST_HNCA_API_USER_URL;
const WORKER_USER_URL = process.env.TEST_HNCA_WORKER_USER_URL;

const canRunOwnerTests = !!OWNER_URL;
const canRunAclTests = !!OWNER_URL && !!API_USER_URL && !!WORKER_USER_URL;
const canRunPositiveControl = !!API_USER_URL;

// Fail-loud trong CI: `.github/workflows/ci.yml` LUÔN set cả 3 biến (DATABASE_URL,
// TEST_HNCA_API_USER_URL, TEST_HNCA_WORKER_USER_URL) — nếu thiếu 1 trong 3 khi process.env.CI
// bật, đây là lỗi wiring CI (biến bị xoá/gõ sai tên), không phải máy dev thiếu Postgres. Skip
// im lặng trong trường hợp đó sẽ làm CI "xanh giả" — toàn bộ SEC-AUDIT-04 family không chạy mà
// không ai biết. Ở máy dev (không có process.env.CI) vẫn skip êm như cũ.
if (process.env.CI && !canRunAclTests) {
  throw new Error(
    'audit-logs-immutability.integration.spec.ts: process.env.CI bật nhưng thiếu DATABASE_URL/' +
      'TEST_HNCA_API_USER_URL/TEST_HNCA_WORKER_USER_URL — kiểm tra lại env của job `api` trong ' +
      '.github/workflows/ci.yml (PLAN §2.4). Test suite SEC-AUDIT-04 sẽ bị skip im lặng nếu ' +
      'không có check này, che mất một CI xanh giả.',
  );
}

const describeOwner = canRunOwnerTests ? describe : describe.skip;
const describeAcl = canRunAclTests ? describe : describe.skip;
const describePositive = canRunPositiveControl ? describe : describe.skip;

/** Cột id thật là BIGINT GENERATED ALWAYS AS IDENTITY (migration 001 dòng 95) — không set id. */
async function insertProbeRow(client: Client): Promise<number> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO he_thong.audit_logs (action, resource_type, resource_id, reason)
     VALUES ('SEC_AUDIT_04_PROBE', 'test_resource', 999999, 'integration-test seed — never committed')
     RETURNING id`,
  );
  return Number(res.rows[0].id);
}

describeAcl('SEC-AUDIT-04 / 04b — ACL layer (introspection, không thực hiện thao tác thật)', () => {
  let client: Client;

  beforeAll(async () => {
    client = new Client({ connectionString: OWNER_URL });
    await client.connect();
  });

  afterAll(async () => {
    await client.end();
  });

  test('SEC-AUDIT-04: hnca_worker_user không còn bất kỳ quyền ghi nào trên audit_logs', async () => {
    const privileges = ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'TRIGGER', 'REFERENCES'];
    for (const priv of privileges) {
      const res = await client.query<{ has: boolean }>(
        `SELECT has_table_privilege('hnca_worker_user', 'he_thong.audit_logs', $1) AS has`,
        [priv],
      );
      expect(res.rows[0].has).toBe(false);
    }
  });

  test('SEC-AUDIT-04: hnca_worker_user không có quyền UPDATE (setval) trên sequence của id', async () => {
    const res = await client.query<{ seq: string | null }>(
      `SELECT pg_get_serial_sequence('he_thong.audit_logs', 'id') AS seq`,
    );
    const seqName = res.rows[0].seq;
    expect(seqName).not.toBeNull();
    const priv = await client.query<{ has: boolean }>(
      `SELECT has_sequence_privilege('hnca_worker_user', $1, 'UPDATE') AS has`,
      [seqName],
    );
    expect(priv.rows[0].has).toBe(false);
  });

  test('SEC-AUDIT-04b: hnca_api_user chỉ còn INSERT — không còn UPDATE/DELETE/TRUNCATE/TRIGGER/REFERENCES', async () => {
    const revoked = ['UPDATE', 'DELETE', 'TRUNCATE', 'TRIGGER', 'REFERENCES'];
    for (const priv of revoked) {
      const res = await client.query<{ has: boolean }>(
        `SELECT has_table_privilege('hnca_api_user', 'he_thong.audit_logs', $1) AS has`,
        [priv],
      );
      expect(res.rows[0].has).toBe(false);
    }

    const insertRes = await client.query<{ has: boolean }>(
      `SELECT has_table_privilege('hnca_api_user', 'he_thong.audit_logs', 'INSERT') AS has`,
    );
    expect(insertRes.rows[0].has).toBe(true);
  });

  test('SEC-AUDIT-04b: hnca_api_user không có quyền UPDATE (setval) trên sequence của id', async () => {
    const res = await client.query<{ seq: string | null }>(
      `SELECT pg_get_serial_sequence('he_thong.audit_logs', 'id') AS seq`,
    );
    const seqName = res.rows[0].seq;
    expect(seqName).not.toBeNull();
    const priv = await client.query<{ has: boolean }>(
      `SELECT has_sequence_privilege('hnca_api_user', $1, 'UPDATE') AS has`,
      [seqName],
    );
    expect(priv.rows[0].has).toBe(false);
  });
});

describeOwner('SEC-AUDIT-04c/04d/04f — trigger layer (kết nối owner, chưa bị REVOKE gì)', () => {
  let client: Client;

  beforeEach(async () => {
    client = new Client({ connectionString: OWNER_URL });
    await client.connect();
    await client.query('BEGIN');
  });

  afterEach(async () => {
    // KHÔNG BAO GIỜ COMMIT — seed data (SEC_AUDIT_04_PROBE) bị xoá bằng ROLLBACK.
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  });

  test('SEC-AUDIT-04c: trigger chặn UPDATE và DELETE theo dòng, kể cả cho owner', async () => {
    const id = await insertProbeRow(client);

    await client.query('SAVEPOINT before_update');
    await expect(
      client.query(`UPDATE he_thong.audit_logs SET reason = 'mutated' WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: 'P0001' });
    await client.query('ROLLBACK TO SAVEPOINT before_update');

    await client.query('SAVEPOINT before_delete');
    await expect(client.query(`DELETE FROM he_thong.audit_logs WHERE id = $1`, [id])).rejects.toMatchObject({
      code: 'P0001',
    });
    await client.query('ROLLBACK TO SAVEPOINT before_delete');
  });

  test('SEC-AUDIT-04d: trigger chặn TRUNCATE, kể cả cho owner', async () => {
    await insertProbeRow(client);

    await client.query('SAVEPOINT before_truncate');
    await expect(client.query(`TRUNCATE he_thong.audit_logs`)).rejects.toMatchObject({ code: 'P0001' });
    await client.query('ROLLBACK TO SAVEPOINT before_truncate');
  });

  test('SEC-AUDIT-04f: ENABLE ALWAYS TRIGGER giữ hiệu lực dù session_replication_role=replica', async () => {
    await client.query(`SET LOCAL session_replication_role = 'replica'`);
    const id = await insertProbeRow(client);

    await client.query('SAVEPOINT before_update');
    await expect(
      client.query(`UPDATE he_thong.audit_logs SET reason = 'mutated' WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: 'P0001' });
    await client.query('ROLLBACK TO SAVEPOINT before_update');

    await client.query('SAVEPOINT before_delete');
    await expect(client.query(`DELETE FROM he_thong.audit_logs WHERE id = $1`, [id])).rejects.toMatchObject({
      code: 'P0001',
    });
    await client.query('ROLLBACK TO SAVEPOINT before_delete');
  });
});

describePositive('SEC-AUDIT-04h — positive control (hnca_api_user vẫn INSERT được bình thường)', () => {
  let client: Client;

  beforeEach(async () => {
    client = new Client({ connectionString: API_USER_URL });
    await client.connect();
    await client.query('BEGIN');
  });

  afterEach(async () => {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  });

  test('hnca_api_user vẫn INSERT được — REVOKE không chặn nhầm quyền hợp lệ', async () => {
    const id = await insertProbeRow(client);
    expect(id).toBeGreaterThan(0);
  });
});
