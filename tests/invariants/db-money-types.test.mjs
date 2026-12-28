// =============================================================================
// L3 — TEST BẤT BIẾN: mọi cột tiền trong 4 schema nghiệp vụ là `numeric` hoặc `bigint`.
//
// Hai luật, đọc từ `information_schema.columns` của DB đang kết nối (toàn cây, không phụ thuộc diff —
// L2 `check-patterns.sh` chỉ thấy dòng thêm mới):
//   1. Cột có TÊN tiền phải là `numeric` (VND/USD thập phân) hoặc `bigint` (micro-USD). Tên tiền là
//      một đoạn tên cột (tách bằng `_`) bắt đầu bằng `amount`, `price`, `so_tien`, `hoc_phi`,
//      `balance`, một đoạn kết thúc bằng `micros`, hoặc đúng cụm `discount_value` (giá trị giảm của
//      coupon: tiền khi `discount_type = 'fixed_amount'`) — nên `list_price`, `final_amount`,
//      `cost_usd_micros`, `discount_value` đều bị soi, `integer` và `text` đều đỏ. `discount_type`
//      (text) và `currency` (text) không phải số tiền nên không nằm trong mẫu.
//   2. Không cột nào trong 4 schema là `real`/`double precision` (kể cả mảng của chúng), dù tên gì —
//      một cột float tên `ghi_chu` hôm nay có thể là tiền ngày mai.
//
// Số cột tiền đã soi phải > 0: mẫu tên sai (hoặc schema đổi tên cột) làm test soi 0 cột thì xanh rỗng,
// nên 0 cột là ĐỎ, và các cột neo (`final_amount`, `list_price` — khớp nhờ `price` —, `cost_usd_micros` — khớp nhờ `micros` —,
// `discount_value` — khớp nhờ cụm riêng) phải nằm trong tập đã soi.
//
// Schema `auth` (Better Auth) ngoài phạm vi, cùng các test `db-*` khác. Test không đổi schema/quyền
// nên không lấy khoá `db-grant-lock`.
// =============================================================================
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";

const { Client } = pg;

const SCHEMAS = ["he_thong", "lop_hoc", "dang_ky", "ho_tro"];
const MONEY_NAME = /(^|_)(amount|price|so_tien|hoc_phi|balance)|(^|_)discount_value($|_)|micros($|_)/;
const MONEY_UDTS = new Set(["numeric", "int8"]); // udt_name của numeric và bigint
const FLOAT_UDTS = new Set(["float4", "float8", "_float4", "_float8"]);
const ANCHORS = [
  "dang_ky.orders.final_amount",
  "dang_ky.orders.list_price",
  "dang_ky.coupons.discount_value",
  "he_thong.assistant_usage.cost_usd_micros",
];

/** @param {{schema: string, table: string, column: string, udt: string}[]} columns */
function classifyColumns(columns) {
  const moneyColumns = columns.filter((c) => MONEY_NAME.test(c.column));
  return {
    moneyColumns,
    badMoneyType: moneyColumns.filter((c) => !MONEY_UDTS.has(c.udt)),
    floatColumns: columns.filter((c) => FLOAT_UDTS.has(c.udt)),
  };
}

const label = (c) => `${c.schema}.${c.table}.${c.column} (${c.udt})`;

test("bộ phân loại: cột tiền sai kiểu và cột float đều bị bắt, cột tiền đúng kiểu thì không", () => {
  const col = (table, column, udt) => ({ schema: "dang_ky", table, column, udt });
  const { moneyColumns, badMoneyType, floatColumns } = classifyColumns([
    col("a", "tip_amount", "int4"),
    col("a", "list_price", "float8"),
    col("a", "so_tien_thu", "text"),
    col("a", "cost_usd_micros", "int8"),
    col("a", "discount_value", "int4"),
    col("a", "discount_type", "text"),
    col("a", "ghi_chu", "float8"),
    col("a", "ghi_chu_mang", "_float4"),
    col("a", "final_amount", "numeric"),
    col("a", "note", "text"),
  ]);
  assert.deepEqual(
    moneyColumns.map((c) => c.column),
    ["tip_amount", "list_price", "so_tien_thu", "cost_usd_micros", "discount_value", "final_amount"],
  );
  assert.deepEqual(
    badMoneyType.map((c) => c.column),
    ["tip_amount", "list_price", "so_tien_thu", "discount_value"],
  );
  assert.deepEqual(
    floatColumns.map((c) => c.column),
    ["list_price", "ghi_chu", "ghi_chu_mang"],
  );
});

const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  throw new Error(
    "db-money-types.test.mjs cần DATABASE_URL; không bỏ qua (skip) test này — " +
      "xem .ai/RAO-CUNG.md mục \"DB test local — quyền tối thiểu\" để dựng DB test tương đương CI.",
  );
}
assertNotProductionDatabase(DATABASE_URL, "db-money-types.test.mjs");

async function readColumns() {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT table_schema AS schema, table_name AS table, column_name AS column, udt_name AS udt
         FROM information_schema.columns
        WHERE table_schema = ANY($1)
        ORDER BY 1, 2, 3`,
      [SCHEMAS],
    );
    return rows;
  } finally {
    await client.end();
  }
}

test("mọi cột tên tiền trong 4 schema nghiệp vụ là numeric hoặc bigint", async () => {
  const { moneyColumns, badMoneyType } = classifyColumns(await readColumns());
  console.log(`db-money-types: đã soi ${moneyColumns.length} cột tên tiền`);
  assert.ok(moneyColumns.length > 0, "soi 0 cột tên tiền — mẫu tên sai hoặc schema đổi tên, test đang xanh rỗng");
  const soi = new Set(moneyColumns.map((c) => `${c.schema}.${c.table}.${c.column}`));
  for (const anchor of ANCHORS) {
    assert.ok(soi.has(anchor), `cột neo ${anchor} không nằm trong tập cột tiền đã soi — mẫu tên không còn khớp nó`);
  }
  assert.deepEqual(
    badMoneyType.map(label),
    [],
    "cột tên tiền không phải numeric/bigint — tiền VND/USD dùng NUMERIC(12,2), micro-USD dùng BIGINT",
  );
});

test("không cột nào trong 4 schema nghiệp vụ là real/double precision", async () => {
  const { floatColumns } = classifyColumns(await readColumns());
  assert.deepEqual(
    floatColumns.map(label),
    [],
    "cột float trong schema app — dùng NUMERIC cho số thập phân cần chính xác, hoặc BIGINT đơn vị nhỏ nhất",
  );
});
