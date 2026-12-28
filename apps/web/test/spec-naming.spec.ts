/**
 * Khoá phép phân loại file test (`scripts/spec-naming.ts`).
 *
 * VÌ SAO CẦN: phần này canh cái bẫy IM LẶNG — file có test nhưng runner không
 * nạp thì không chạy mà cũng không báo. Đã xảy ra thật (2026-09-08):
 * `lib/foo.test.ts` và `components/__tests__/bar.ts` bị nuốt trong khi
 * `pnpm test` vẫn 49/49 xanh.
 *
 * Ban đầu tôi kết luận nhầm rằng phép chặn này "không thể có test thường trực,
 * vì nó canh file KHÔNG tồn tại trong repo". Review độc lập bác đúng: tách phần
 * phân loại thành hàm thuần thì kiểm được bằng bảng, không cần tạo file thật.
 * Bài học: *"không test được" thường chỉ có nghĩa là "chưa tách đúng chỗ"*.
 *
 * Bảng đi theo CẶP TÊN + NỘI DUNG, vì đó đúng là thứ `phanLoai` căn cứ. Ba cột
 * đều quan trọng như nhau:
 *   `chay`  thiếu ⇒ test đúng quy ước lại không chạy;
 *   `boSot` thiếu ⇒ bẫy im lặng sống lại;
 *   `khac`  thiếu ⇒ ĐỎ GIẢ, mà check kêu oan thì lần sau không ai chạy nữa —
 *           tệ hơn không có check.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { phanLoai, type NhomFile } from "../scripts/spec-naming.js";

const CO_TEST = 'import test from "node:test";\ntest("x", () => {});\n';
const CO_TEST_REQUIRE = 'const { test } = require("node:test");\ntest("x", () => {});\n';
const CO_TEST_DYNAMIC = 'const { describe } = await import("node:test");\ndescribe("x", () => {});\n';
const KHONG_TEST = 'export const x = 1;\n';
const NHAC_TRONG_COMMENT = '// đừng dùng `node:test` ở đây\nexport const x = 1;\n';
/** Đúng nội dung `test/setup.ts`: nạp `node:test` chính đáng mà KHÔNG khai báo test nào. */
const HA_TANG_DUNG_NODE_TEST =
  'import "global-jsdom/register";\nimport { afterEach } from "node:test";\nafterEach(() => {});\n';

/** [đường dẫn, nội dung, nhóm kỳ vọng] */
const BANG: [string, string, NhomFile][] = [
  // ── chay: đúng quy ước `.spec.ts(x)` ──
  ["lib/api.spec.ts", CO_TEST, "chay"],
  ["lib/use-sign-out.spec.tsx", CO_TEST, "chay"],
  ["components/nut.spec.tsx", CO_TEST, "chay"],
  ["app/trang.spec.ts", CO_TEST, "chay"],
  ["thu muc co khoang trang/x.spec.ts", CO_TEST, "chay"],

  // ── boSot: CÓ test nhưng runner không nạp. Tên gì cũng bắt được. ──
  ["lib/x.test.ts", CO_TEST, "boSot"],
  ["lib/x-test.ts", CO_TEST, "boSot"],
  ["lib/test_x.ts", CO_TEST, "boSot"],
  ["lib/spec_x.ts", CO_TEST, "boSot"],
  ["lib/x.e2e.ts", CO_TEST, "boSot"],
  ["lib/xTest.ts", CO_TEST, "boSot"],
  ["lib/kiem-tra-dang-xuat.ts", CO_TEST, "boSot"], // tên tiếng Việt, không mẫu nào đoán nổi
  ["lib/a.ts", CO_TEST_REQUIRE, "boSot"],
  ["lib/b.ts", CO_TEST_DYNAMIC, "boSot"],
  // Tên module nằm trong BIẾN — bản dò chặt (đòi `from`/`import` liền trước) sẽ
  // nuốt ca này. Đó là lý do phép dò được nới.
  // Hai ca review độc lập nêu ở vòng 3 — bản dò chuỗi nuốt cả hai.
  ["lib/alias.ts", 'import { test as kiemTra } from "node:test";\nkiemTra("x", () => {});\n', "boSot"],
  ["lib/skip.ts", 'import test from "node:test";\ntest.skip("x", () => {});\n', "boSot"],
  ["lib/mac-dinh-va-ten.ts", 'import test, { describe } from "node:test";\ndescribe("x", () => {});\n', "boSot"],
  // `{ default as X }` tương đương `import X from` — review độc lập bắt ca này.
  [
    "lib/default-as.ts",
    'import { default as kiemTra } from "node:test";\nkiemTra("x", () => {});\n',
    "boSot",
  ],
  // Hai ca review độc lập bắt ở vòng 5 — đều là lỗi ĐỐI XỨNG của hai bản vá trước:
  // thêm `default` cho specifier mà quên cho ràng buộc; bóc `await` mà quên bóc ngoặc.
  [
    "lib/default-dynamic.ts",
    'const { default: t } = await import("node:test");\nt("x", () => {});\n',
    "boSot",
  ],
  [
    "lib/paren-require.ts",
    'const { test } = (require("node:test"));\ntest("x", () => {});\n',
    "boSot",
  ],
  // Vỏ KIỂU — review độc lập bắt ở vòng 6. Cùng nhóm rẻ với ngoặc/`await`.
  [
    "lib/as-any.ts",
    'const { test } = require("node:test") as any;\ntest("x", () => {});\n',
    "boSot",
  ],
  [
    "lib/satisfies.ts",
    'const { it } = (await import("node:test")) satisfies object;\nit("x", () => {});\n',
    "boSot",
  ],
  [
    "lib/non-null.ts",
    'const { describe } = require("node:test")!;\ndescribe("x", () => {});\n',
    "boSot",
  ],
  // Lấy THUỘC TÍNH ngay trên lời gọi nạp — review độc lập bắt ở vòng 7.
  ["lib/prop-test.ts", 'const test = require("node:test").test;\ntest("x", () => {});\n', "boSot"],
  [
    "lib/prop-await.ts",
    'const test = (await import("node:test")).test;\ntest("x", () => {});\n',
    "boSot",
  ],
  ["lib/prop-default.ts", 'const t = require("node:test").default;\nt("x", () => {});\n', "boSot"],
  ["lib/prop-index.ts", 'const it = require("node:test")["it"];\nit("x", () => {});\n', "boSot"],
  // Khoá của element access cũng khoác vỏ được — review độc lập bắt ở vòng 10.
  [
    "lib/prop-index-ngoac.ts",
    'const t = require("node:test")[("test")];\nt("x", () => {});\n',
    "boSot",
  ],
  [
    "lib/prop-index-as.ts",
    'const t = require("node:test")["test" as const];\nt("x", () => {});\n',
    "boSot",
  ],
  // TÊN MODULE cũng khoác vỏ được. Ca này CHƯA AI nêu — lộ ra khi gom mọi chỗ
  // đọc chuỗi về một hàm `chuoiHang()` duy nhất.
  [
    "lib/module-ngoac.ts",
    'const { test } = require(("node:test"));\ntest("x", () => {});\n',
    "boSot",
  ],
  // Vỏ quanh CHÍNH callee — review độc lập bắt ở vòng 11.
  [
    "lib/callee-ngoac.ts",
    'const { test } = (require)("node:test");\ntest("x", () => {});\n',
    "boSot",
  ],
  [
    "lib/callee-as.ts",
    'const { test } = (require as NodeRequire)("node:test");\ntest("x", () => {});\n',
    "boSot",
  ],
  [
    "lib/module-as.ts",
    'const { test } = require("node:test" as const);\ntest("x", () => {});\n',
    "boSot",
  ],
  // Khoá dạng CHUỖI trong destructuring — cùng vòng 7.
  ["lib/key-chuoi.ts", 'const { "test": t } = require("node:test");\nt("x", () => {});\n', "boSot"],
  // Khoá TÍNH TOÁN với chuỗi hằng — review độc lập bắt ở vòng 8.
  [
    "lib/key-tinh-toan.ts",
    'const { ["test"]: t } = require("node:test");\nt("x", () => {});\n',
    "boSot",
  ],
  // Khoá tính toán KHOÁC VỎ — review độc lập bắt ở vòng 9.
  [
    "lib/key-ngoac.ts",
    'const { [("test")]: t } = require("node:test");\nt("x", () => {});\n',
    "boSot",
  ],
  [
    "lib/key-as-const.ts",
    'const { ["test" as const]: t } = require("node:test");\nt("x", () => {});\n',
    "boSot",
  ],
  [
    "lib/key-phay.ts",
    'const { [(0, "test")]: t } = require("node:test");\nt("x", () => {});\n',
    "boSot",
  ],
  // Toán tử phẩy trả về toán hạng cuối ⇒ vẫn là vỏ.
  ["lib/comma.ts", 'const { test } = (0, require("node:test"));\ntest("x", () => {});\n', "boSot"],
  ["lib/import-equals.ts", 'import test = require("node:test");\ntest("x", () => {});\n', "boSot"],
  ["lib/require-ca-module.ts", 'const t = require("node:test");\nt("x", () => {});\n', "boSot"],
  ["lib/require-alias.ts", 'const { test: kt } = require("node:test");\nkt("x", () => {});\n', "boSot"],
  ["lib/suite.ts", 'import { suite } from "node:test";\nsuite("x", () => {});\n', "boSot"],
  ["lib/doi-ten.ts", 'import t from "node:test";\nt("x", () => {});\n', "boSot"],
  ["lib/namespace.ts", 'import * as nt from "node:test";\nnt.test("x", () => {});\n', "boSot"],
  ["lib/x.spec.js", CO_TEST, "boSot"], // đúng tên nhưng đuôi runner không nạp
  ["lib/x.test.mts", CO_TEST, "boSot"],
  ["components/__tests__/x.ts", CO_TEST, "boSot"],
  ["__tests__/sau/nua/x.tsx", CO_TEST, "boSot"],
  ["tests/helper.ts", CO_TEST, "boSot"],

  // ── khac: KHÔNG có test ⇒ tuyệt đối không được kêu ──
  ["components/ABTest.tsx", KHONG_TEST, "khac"], // tên dính chữ Test — đỏ giả của bản trước
  ["components/TestimonialCard.tsx", KHONG_TEST, "khac"],
  ["lib/latest.ts", KHONG_TEST, "khac"],
  ["lib/manifest.ts", KHONG_TEST, "khac"],
  ["lib/x.testing.ts", KHONG_TEST, "khac"],
  ["lib/testUtils.ts", KHONG_TEST, "khac"],
  ["lib/api.ts", KHONG_TEST, "khac"],
  // Nạp `node:test` để mượn tiện ích nhưng KHÔNG khai báo test nào ⇒ không mất gì.
  ["lib/tien-ich.ts", 'import { afterEach } from "node:test";\nafterEach(() => {});\n', "khac"],
  // Hạ tầng nạp `node:test` để lấy `afterEach` — KHÔNG phải file test.
  // Đây đúng là ca mà bản dò-chuỗi-thô kêu oan.
  ["test/setup.ts", HA_TANG_DUNG_NODE_TEST, "khac"],
  ["test/kit.tsx", KHONG_TEST, "khac"],
  // Comment VIẾT RA cú pháp nạp làm ví dụ — chính `spec-naming.ts` từng bị nó tố.
  // Giống HÌNH DẠNG THẬT của `spec-naming.ts`: comment viết ra cả cú pháp nạp lẫn
  // ví dụ khai báo test. Bỏ lọc comment ⇒ file này bị tố ⇒ ca này đỏ.
  [
    "scripts/spec-naming.ts",
    [
      "/**",
      " * Dấu hiệu nạp `node:test`.",
      ' * ví dụ: import test from "node:test"; rồi test("x", () => {});',
      " */",
      "const RX = /x/;",
      'export const ok = RX.test("a");',
      "",
    ].join("\n"),
    "khac",
  ],
  ["scripts/run-tests.ts", '// chạy qua `node:test`\nexport {};\n', "khac"],
  // `.test(` là lời gọi PHƯƠNG THỨC, không phải khai báo test.
  [
    "lib/regex.ts",
    'import { afterEach } from "node:test";\nafterEach(() => {});\nexport const y = /a/.test("a");\n',
    "khac",
  ],
  // Ca ĐỎ GIẢ review độc lập nêu ở vòng 3: chuỗi CHỨA ví dụ code trông y hệt code.
  // Chỉ parser mới phân biệt được; bản dò chuỗi kêu oan ở đây.
  [
    "lib/huong-dan.ts",
    `export const huongDan = 'import test from "node:test"; test("x", () => {})';\n`,
    "khac",
  ],
  // Block comment có dòng KHÔNG mở đầu bằng `*` — bản tự lọc comment theo dòng
  // từng đỏ giả ở đây; parser thì không.
  ["lib/block-comment.ts", '/*\nimport test from "node:test";\n*/\nexport const x = 1;\n', "khac"],
  // `import "node:test"` trơn: không lấy tên nào ra ⇒ không kết luận được.
  ["lib/nap-tron.ts", 'import "node:test";\nexport const x = 1;\n', "khac"],
  // Nạp CHỈ KIỂU không khai báo test nào — tính vào là đỏ giả.
  ["lib/chi-kieu.ts", 'import { type test } from "node:test";\nexport const x = 1;\n', "khac"],
  ["lib/chi-kieu-2.ts", 'import type { TestContext } from "node:test";\nexport const x = 1;\n', "khac"],
  // Nạp MẶC ĐỊNH nhưng chỉ-kiểu: `importClause.isTypeOnly`. Thiếu ca này thì
  // mutation bỏ phép kiểm đó không làm test nào đỏ.
  ["lib/chi-kieu-3.ts", 'import type test from "node:test";\nexport const x = 1;\n', "khac"],
  // `require("node:test")` trơn không gán vào đâu ⇒ chẳng khai báo gì; phải xử
  // giống `import "node:test"` trơn, nếu không là lệch luật.
  ["lib/require-tron.ts", 'require("node:test");\nexport const x = 1;\n', "khac"],
  // Mượn tiện ích qua require — cùng luật với `import { afterEach }`.
  [
    "lib/require-tien-ich.ts",
    'const { afterEach } = require("node:test");\nafterEach(() => {});\n',
    "khac",
  ],
  ["lib/vitest.ts", 'import { test } from "vitest";\ntest("x", () => {});\n', "khac"],
  // Re-export: không khai báo test nào trong file này, chỉ chuyển tiếp. Review
  // Claude/opus nêu ở vòng chốt — cùng họ giới hạn đã tuyên bố mà chưa có ca.
  ["lib/re-export.ts", 'export { test } from "node:test";\n', "khac"],
  ["lib/re-export-sao.ts", 'export * from "node:test";\n', "khac"],
  // ⚠️ GIỚI HẠN ĐÃ BIẾT — MỘT HỌ, cố ý khoá lại ở đây để không âm thầm biến mất.
  // Ba ca dưới THỰC SỰ có test mà vẫn xếp `khac` ⇒ sẽ bị nuốt. Chung một nguyên
  // nhân: giá trị module đi qua một bước trung gian mà chỉ phân tích LUỒNG DỮ
  // LIỆU mới lần được — đắt hơn nhiều so với thứ nó mua về, và không ai viết
  // test kiểu đó khi đã có `import test from "node:test"`.
  // RANH GIỚI đã chọn, phát biểu rõ sau bảy vòng review:
  //   LÀM  — vỏ KHÔNG ĐỔI giá trị (`await`, ngoặc, `as`/`satisfies`/`<T>x`/`!`,
  //          toán tử phẩy) và lấy thuộc tính NGAY trên lời gọi nạp. Bóc ra là
  //          thấy ngay, mỗi thứ một dòng.
  //   KHÔNG — biểu thức CHỌN giá trị (`??`, `||`) và lần theo BIẾN. Cả hai đòi
  //          suy luận xem giá trị nào thật sự chảy tới đâu: bài toán khác hẳn.
  [
    "lib/module-trong-bien.ts",
    'const mod = "node:test";\nconst { test } = await import(mod);\ntest("x", () => {});\n',
    "khac",
  ],
  // Lấy thuộc tính KHÔNG phải tên khai báo test ⇒ mượn tiện ích, không phải test.
  ["lib/prop-mock.ts", 'const m = require("node:test").mock;\nm.fn();\n', "khac"],
  // Khoá TÍNH TOÁN với tên KHÔNG phải khai báo test ⇒ mượn tiện ích, không phải test.
  ["lib/key-mock.ts", 'const { ["mock"]: m } = require("node:test");\nm.fn();\n', "khac"],
  ["lib/index-mock.ts", 'const m = require("node:test")[("mock")];\nm.fn();\n', "khac"],
  // `...test` là tên CỤC BỘ của phần còn lại, không phải tên lấy từ module ⇒
  // xét nó là ĐỎ GIẢ. Review độc lập bắt ở vòng 8.
  [
    "lib/rest-binding.ts",
    'const { ...test } = require("node:test");\nexport const x = test;\n',
    "khac",
  ],
  // `??`/`||` là biểu thức CHỌN giá trị, không phải vỏ — thuộc giới hạn dưới đây.
  ["lib/fallback.ts", 'const { test } = require("node:test") ?? {};\ntest("x", () => {});\n', "khac"],
  ["lib/gan-sau.ts", 'let test;\ntest = require("node:test");\ntest("x", () => {});\n', "khac"],
  [
    "lib/promise-then.ts",
    'import("node:test").then(({ test }) => test("x", () => {}));\n',
    "khac",
  ],
  ["app/globals.css", CO_TEST, "khac"], // không phải file mã
  ["README.md", CO_TEST, "khac"],
  // Chữ "node:test" trong comment KHÔNG có dấu nháy ⇒ không tính là nạp.
  ["lib/ghi-chu.ts", NHAC_TRONG_COMMENT, "khac"],
];

for (const nhom of ["chay", "boSot", "khac"] as const) {
  const cua = BANG.filter(([, , n]) => n === nhom);
  test(`phanLoai: ${cua.length} ca phải xếp vào "${nhom}"`, () => {
    const sai = cua
      .map(([p, noiDung]) => [p, phanLoai(p, noiDung)] as const)
      .filter(([, got]) => got !== nhom)
      .map(([p, got]) => `${p} -> ${got}`);
    assert.deepEqual(sai, [], `xếp sai nhóm (kỳ vọng "${nhom}")`);
  });
}
