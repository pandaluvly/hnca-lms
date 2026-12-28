/**
 * Phân loại file của `apps/web`: cái nào là test được chạy, cái nào là test bị
 * BỎ SÓT, cái nào là file thường.
 *
 * Tách khỏi `run-tests.ts` để **test được**: `run-tests.ts` chạy cả bộ test ngay
 * khi nạp, nên một spec import nó sẽ tự gọi lại chính mình. Ở đây chỉ có hàm
 * thuần, `test/spec-naming.spec.ts` kiểm bằng bảng.
 *
 * ── VÌ SAO ĐỌC AST, KHÔNG PHẢI DÒ CHUỖI ────────────────────────────────────
 *
 * Bẫy phải chặn: file có test nhưng runner không nạp ⇒ không chạy mà cũng không
 * báo. Đã xảy ra thật (2026-09-08): `lib/foo.test.ts` và
 * `components/__tests__/bar.ts` bị nuốt trong khi `pnpm test` vẫn 49/49 xanh.
 *
 * Hai lối đã thử và bỏ:
 *   1. đoán theo TÊN FILE — ngõ cụt hai đầu: còn nuốt `x-test.ts`, `test_x.ts`,
 *      `x.e2e.ts`, `kiem-tra.ts`; lại ĐỎ GIẢ với `ABTest.tsx`. "Cái tên này có
 *      nghĩa là test không" vốn là chuyện phỏng đoán.
 *   2. dò CHUỖI trong nội dung (`node:test` + `test(`) kèm tự lọc comment — vẫn
 *      hở cả hai chiều: nuốt `import { test as kiemTra }` và `test.skip(...)`;
 *      đỏ giả với `export const huongDan = 'import test from "node:test"; ...'`
 *      vì một chuỗi chứa ví dụ code trông y hệt code.
 *
 * Không mẫu regex nào phân biệt được "chuỗi chứa code" với "code" — đó đúng là
 * việc của trình phân tích cú pháp. Đây cũng chính là bài học check S-6 mà
 * `knip.jsonc` đã ghi: 4 bản regex rồi Panda chốt đổi sang công cụ đọc AST.
 *
 * Nên bản này hỏi TypeScript. `typescript` vốn đã là devDependency của
 * `apps/web`, `ts.createSourceFile` không cần tsconfig hay type-check, chỉ parse.
 */

import ts from "typescript";

/** Đuôi file có thể chứa mã. Rộng hơn `.ts/.tsx` có chủ đích: `foo.spec.js` */
/** không được `tsx --test` nạp, nên nếu nó có test thì phải bị chặn. */
const DUOI_MA = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/i;

/** Quy ước DUY NHẤT được chạy. Runner là `tsx`, nên chỉ `.ts`/`.tsx`. */
export const LA_FILE_TEST = /\.spec\.tsx?$/;

/**
 * Tên nhập từ `node:test` mà chỉ file test mới cần.
 *
 * `afterEach`/`beforeEach`/`mock`... KHÔNG nằm đây, có chủ ý: `test/setup.ts` nạp
 * `afterEach` một cách chính đáng (dọn DOM cho mọi spec) mà bản thân nó không
 * phải file test. Thiếu phân biệt này thì chính hạ tầng bị báo là test bỏ sót.
 */
const TEN_KHAI_BAO_TEST = new Set(["test", "describe", "it", "suite"]);

/**
 * `default` cũng tính: `import { default as kiemTra } from "node:test"` là cách
 * viết tương đương `import kiemTra from "node:test"`, mà export mặc định của
 * `node:test` CHÍNH LÀ hàm `test`. Bỏ sót ca này là nuốt im lặng — review độc
 * lập bắt.
 */
const TEN_NHAP_LA_TEST = new Set([...TEN_KHAI_BAO_TEST, "default"]);

/**
 * Bóc các lớp VỎ không đổi giá trị, để thấy giá trị thật bên trong.
 *
 * Ba lớp đầu trúng ba vòng review liên tiếp (`await import(...)`,
 * `(require(...))`, `require(...) as any`); rồi hai vòng nữa vì QUÊN GỌI hàm này
 * ở chỗ đọc khoá. Đó là lý do nó nằm ở module scope và mọi chỗ đọc chuỗi đều
 * phải đi qua `chuoiHang()` bên dưới — không còn chỗ nào để quên.
 *
 * Ranh giới: chỉ bóc thứ KHÔNG ĐỔI giá trị. `??`/`||` là biểu thức CHỌN giá trị
 * nên KHÔNG nằm đây (xem "giới hạn đã biết" trong `test/spec-naming.spec.ts`).
 */
function bocVo(bt: ts.Expression): ts.Expression {
  if (
    ts.isAwaitExpression(bt) ||
    ts.isParenthesizedExpression(bt) ||
    ts.isAsExpression(bt) ||
    ts.isSatisfiesExpression(bt) ||
    ts.isTypeAssertionExpression(bt) ||
    ts.isNonNullExpression(bt)
  ) {
    return bocVo(bt.expression);
  }
  // `(0, require("node:test"))` — toán tử phẩy trả về TOÁN HẠNG CUỐI.
  if (ts.isBinaryExpression(bt) && bt.operatorToken.kind === ts.SyntaxKind.CommaToken) {
    return bocVo(bt.right);
  }
  return bt;
}

/**
 * CHUỖI HẰNG mà một nút biểu thị, sau khi bóc hết vỏ. `undefined` nếu không phải.
 *
 * ĐIỂM VÀO DUY NHẤT cho mọi chỗ cần đọc chuỗi — tên module, khoá destructuring,
 * khoá `obj["..."]`. Bốn chỗ đó từng đọc thẳng `isStringLiteralLike`, và hai
 * trong bốn đã lọt vì quên bóc vỏ (review độc lập bắt ở vòng 9 và 10). Một điểm
 * vào thì sửa một lần là đúng hết.
 */
function chuoiHang(nut: ts.Node | undefined): string | undefined {
  if (nut === undefined) return undefined;
  const bt = ts.isExpression(nut) ? bocVo(nut) : nut;
  return ts.isStringLiteralLike(bt) ? bt.text : undefined;
}

/**
 * File có nạp `node:test` theo lối chỉ file test mới dùng không?
 *
 * Xét TÊN ĐƯỢC NHẬP, không phải tên cục bộ — nên `import { test as kiemTra }`
 * vẫn bắt được, còn `test.skip(...)` thì khỏi cần xét lời gọi. Nạp mặc định hoặc
 * namespace tự nó đã đủ kết luận: export mặc định của `node:test` CHÍNH LÀ hàm
 * `test`.
 */
function nhapKhaiBaoTest(nguon: ts.SourceFile): boolean {
  let thay = false;

  /** Tên NHẬP trong `{ a as b }` là `a` — nên alias không làm mất dấu. */
  const tenNhapCoTest = (khoan: ts.NamedImportBindings | undefined): boolean => {
    if (!khoan) return false;
    if (ts.isNamespaceImport(khoan)) return true;
    return khoan.elements.some(
      (e) => !e.isTypeOnly && TEN_NHAP_LA_TEST.has((e.propertyName ?? e.name).text),
    );
  };

  /**
   * Cùng luật đó cho `const { a: b } = require(...)`.
   *
   * Dùng `TEN_NHAP_LA_TEST` (có `default`) chứ không phải `TEN_KHAI_BAO_TEST`:
   * `const { default: t } = await import("node:test")` là bản CJS/động của
   * `import t from "node:test"`. Bản trước quên đối xứng này ⇒ nuốt im lặng.
   */
  const rangBuocCoTest = (ten: ts.BindingName): boolean => {
    // `const t = require("node:test")`: `t` là cả module, và module đó GỌI ĐƯỢC.
    if (ts.isIdentifier(ten)) return true;
    if (!ts.isObjectBindingPattern(ten)) return false;
    return ten.elements.some((e) => {
      // `const { ...test } = require(...)`: `test` ở đây là tên CỤC BỘ của phần
      // còn lại, không phải tên lấy từ module ⇒ không kết luận gì. Xét nó là
      // ĐỎ GIẢ — review độc lập bắt.
      if (e.dotDotDotToken) return false;

      const goc = e.propertyName ?? e.name;

      // Khoá dạng CHUỖI (`{ "test": t }`) hay TÍNH TOÁN (`{ ["test"]: t }`,
      // `{ [("test")]: t }`) — `chuoiHang` lo hết, kể cả khi chuỗi khoác vỏ.
      const khoa = ts.isComputedPropertyName(goc) ? chuoiHang(goc.expression) : chuoiHang(goc);
      if (khoa !== undefined) return TEN_NHAP_LA_TEST.has(khoa);

      return ts.isIdentifier(goc) && TEN_NHAP_LA_TEST.has(goc.text);
    });
  };

  const laLoiGoiNap = (bt: ts.Expression): boolean => {
    if (!ts.isCallExpression(bt)) return false;
    // Bóc vỏ quanh CHÍNH callee: `(require)("node:test")`,
    // `(require as NodeRequire)("node:test")`. Cùng loại vỏ, cùng cách xử — chỗ
    // thứ NĂM và là chỗ cuối trong file soi một biểu thức mà chưa bóc vỏ.
    const callee = bocVo(bt.expression);
    const laNap =
      callee.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(callee) && callee.text === "require");
    return laNap && bt.arguments.length > 0 && laNodeTest(bt.arguments[0]);
  };

  /** Tên thuộc tính lấy NGAY trên một lời gọi nạp `node:test`, nếu có. */
  const layTenThuocTinh = (bt: ts.Expression): string | undefined => {
    if (ts.isPropertyAccessExpression(bt) && laLoiGoiNap(bocVo(bt.expression))) {
      return bt.name.text;
    }
    // `require("node:test")[("test")]` — khoá cũng có thể khoác vỏ.
    if (ts.isElementAccessExpression(bt) && laLoiGoiNap(bocVo(bt.expression))) {
      return chuoiHang(bt.argumentExpression);
    }
    return undefined;
  };

  const diQua = (nut: ts.Node): void => {
    if (thay) return;

    // `import ... from "node:test"` — bỏ qua import CHỈ KIỂU: `import type { test }`
    // và `import { type test }` không khai báo test nào, tính vào là ĐỎ GIẢ.
    if (ts.isImportDeclaration(nut) && laNodeTest(nut.moduleSpecifier)) {
      const khoan = nut.importClause;
      // `import "node:test"` trơn: không lấy tên nào ra ⇒ không kết luận được.
      if (
        khoan &&
        !khoan.isTypeOnly &&
        (khoan.name !== undefined || tenNhapCoTest(khoan.namedBindings))
      ) {
        thay = true;
      }
    }

    // `import x = require("node:test")`
    if (ts.isImportEqualsDeclaration(nut) && !nut.isTypeOnly) {
      const tc = nut.moduleReference;
      if (ts.isExternalModuleReference(tc) && laNodeTest(tc.expression)) thay = true;
    }

    // `const { test } = require("node:test")` · `const { it } = await import("node:test")`
    //
    // Xét qua KHAI BÁO BIẾN chứ không bắt mọi `CallExpression`: một lời gọi
    // `require("node:test");` trơn không gán vào đâu thì chẳng khai báo test nào —
    // tính vào là đỏ giả, và lệch với cách xử `import "node:test"` trơn ở trên.
    if (ts.isVariableDeclaration(nut) && nut.initializer) {
      const bt = bocVo(nut.initializer);

      // `const { test } = require("node:test")`
      if (laLoiGoiNap(bt) && rangBuocCoTest(nut.name)) thay = true;

      // `const test = require("node:test").test` · `(await import(...)).default`
      // Lấy thuộc tính NGAY trên lời gọi nạp: tên thuộc tính đã tự nói lên tất
      // cả, không cần lần theo biến nào.
      const tenThuocTinh = layTenThuocTinh(bt);
      if (tenThuocTinh !== undefined && TEN_NHAP_LA_TEST.has(tenThuocTinh)) thay = true;
    }

    ts.forEachChild(nut, diQua);
  };

  diQua(nguon);
  return thay;
}

/** Đối số/định danh module có đúng là `node:test` không. */
function laNodeTest(nut: ts.Node | undefined): boolean {
  return chuoiHang(nut) === "node:test";
}

export type NhomFile = "chay" | "boSot" | "khac";

/**
 * Xếp một file vào một trong ba nhóm.
 *
 * @param duongDan đường dẫn TƯƠNG ĐỐI so với `apps/web`, ví dụ `lib/api.spec.ts`
 * @param noiDung  nội dung file
 */
export function phanLoai(duongDan: string, noiDung: string): NhomFile {
  const ten = duongDan.slice(duongDan.lastIndexOf("/") + 1);
  if (LA_FILE_TEST.test(ten)) return "chay";
  if (!DUOI_MA.test(ten)) return "khac";

  // `.tsx` cần cờ JSX riêng, nếu không `<div/>` làm parser hiểu sai thành generic.
  const nguon = ts.createSourceFile(
    duongDan,
    noiDung,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ false,
    /\.[jt]sx$/i.test(ten) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  return nhapKhaiBaoTest(nguon) ? "boSot" : "khac";
}
