/**
 * Chạy toàn bộ test của `apps/web`.
 *
 * ── VÌ SAO LÀ SCRIPT NÀY CHỨ KHÔNG PHẢI MỘT DÒNG `find` TRONG package.json ──
 *
 * Bẫy phải chặn: spec có trên đĩa nhưng runner không nạp, mà `pnpm test` vẫn báo
 * XANH. Đã xảy ra thật (2026-09-08): script cũ là `find lib -name '*.spec.ts*'`,
 * nên spec đặt ở `components/` không bao giờ chạy — 45 test xanh, không một tiếng
 * động. Người viết test tưởng đã canh gì đó, thực tế chưa canh gì.
 *
 * BỐN BẢN TRƯỚC đều là một phép canh RIÊNG, đứng ngoài soi chuỗi lệnh trong
 * `package.json` để ĐOÁN xem runner sẽ nạp file nào. Bản nào cũng lọt, và mỗi
 * lần lọt là một cách viết shell khác (đo được cả bốn):
 *   1. đọc thư mục sau `find`      -> đổi `-name '*.spec.ts*'`->`'*.spec.ts'`: 49 test còn 40, xanh.
 *   2. đọc thêm mẫu, glob->regex   -> thêm `! -name 'x'`: 49 còn 45, xanh. (Và `[t]` bị đỏ giả.)
 *   3. chạy cụm `$(...)` đầu tiên  -> script có hai cụm: 49 còn 45, xanh.
 *   4. `test:files` + đếm số cụm   -> `... && echo $(pnpm -s test:files) >/dev/null &&
 *                                     tsx --test ... lib/use-sign-out.spec.tsx`: 49 còn 5, xanh.
 *
 * Gốc sai không phải sơ suất từng bản, mà là chính cái thế trận: **soi một chuỗi
 * shell để chứng minh chương trình khác sẽ làm gì.** Shell luôn còn một cách viết
 * nữa. Đây đúng vết xe check S-6 (4 bản regex, 3 vòng review) mà `knip.jsonc` đã
 * ghi lại.
 *
 * Bản này bỏ hẳn thế trận đó: **không còn phép canh, vì không còn hai danh sách
 * để lệch nhau.** Mảng `specs` dưới đây vừa là "spec tìm thấy trên đĩa" vừa là
 * "file đem cho runner" — cùng một mảng, dùng hai lần trong cùng một tiến trình.
 * Muốn bỏ sót một spec thì phải sửa chính file này, và ở đây một bộ lọc là code
 * JavaScript nhìn thấy được, không phải một ký tự lọt trong chuỗi shell.
 *
 * Chạy: `pnpm test`.
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";
import { finished } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { phanLoai } from "./spec-naming.js";

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Quét toàn package: trả về file test sẽ chạy, và file trông-như-test bị bỏ sót.
 *
 * KHÔNG có danh sách thư mục để khai — đó là chủ ý: danh sách thư mục chính là
 * thứ đã bỏ sót `components/` ở bản đầu. Thêm test ở đâu cũng tự chạy.
 */
/** Đọc file; file nhị phân/không đọc được coi như rỗng, không làm vỡ cả lượt chạy. */
function docAnToan(duongDan: string): string {
  try {
    return readFileSync(duongDan, "utf8");
  } catch {
    return "";
  }
}

function quet(dir: string, ket: { chay: string[]; boSot: string[] } = { chay: [], boSot: [] }) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".next" || e.name === ".git") continue;
    const full = join(dir, e.name);
    // Bản SDK Zoom chép vào `public/zoom/sdk/` lúc build (~100 MB, đã .gitignore): không có test nào trong đó.
    if (e.isDirectory() && relative(pkgRoot, full) === join("public", "zoom", "sdk")) continue;
    if (e.isDirectory()) {
      quet(full, ket);
      continue;
    }
    const duongDan = relative(pkgRoot, full);
    // Đọc nội dung để nhận ra test theo `node:test`, không đoán theo tên.
    // `apps/web` chỉ vài chục file nguồn nên chi phí không đáng kể.
    const nhom = phanLoai(duongDan, docAnToan(full));
    if (nhom === "chay") ket.chay.push(duongDan);
    else if (nhom === "boSot") ket.boSot.push(duongDan);
  }
  return ket;
}

const { chay: specs, boSot } = quet(pkgRoot);
specs.sort();

// In TRƯỚC mọi nhánh thoát, kể cả nhánh lỗi: nếu ai thu hẹp `phanLoai` lại thì
// con số này tụt ngay trước mắt người chạy, thay vì lặng lẽ. Không phải phép
// canh — chỉ để thứ đang xảy ra nhìn thấy được.
console.log(`run-tests: nạp ${specs.length} file test`);

if (boSot.length > 0) {
  console.error(
    `\nrun-tests: ${boSot.length} file TRÔNG NHƯ test nhưng KHÔNG khớp quy ước đặt tên,\n` +
      "nên sẽ không chạy và cũng không có gì báo lỗi:\n  " +
      boSot.join("\n  ") +
      "\n\nQuy ước của repo này là `<tên>.spec.ts(x)` — đổi tên cho khớp. Nếu đây KHÔNG\n" +
      "file test thì đừng để nó trong thư mục `__tests__`/`tests`.\n",
  );
  process.exit(1);
}

if (specs.length === 0) {
  console.error(
    "run-tests: không tìm thấy file `*.spec.ts(x)` nào trong apps/web.\n" +
      "Trước đây có; nếu vừa đổi quy ước đặt tên thì sửa `scripts/spec-naming.ts`,\n" +
      "đừng để `pnpm test` xanh khi nó chẳng chạy gì.",
  );
  process.exit(1);
}

// `--import` nhận URL tuyệt đối, không phải `./test/setup.ts`: chuỗi tương đối
// vừa phụ thuộc cwd, vừa bị knip đọc nhầm thành một import không giải được
// (S-6 đỏ ngay lần chạy đầu).
const setup = pathToFileURL(join(pkgRoot, "test", "setup.ts")).href;

/*
 * ── HAI CHỐT AN TOÀN: TRẦN HEAP VÀ TRẦN THỜI GIAN ──
 *
 * Trả giá thật 2026-09-10, lúc chạy bộ mutation §7.1 của lát A4: một mutation
 * làm tiến trình test phình **395 GB** physical footprint (đo bằng `vmmap`),
 * ~2 GB/giây, trên máy 32 GB RAM. macOS bung "system has run out of application
 * memory" ba lần, kéo chết network extension ⇒ mất DNS ⇒ mất mạng ⇒ phải reset
 * cứng máy. Từ ngoài nhìn vào, nó KHÔNG giống hết bộ nhớ chút nào — nó giống
 * "test chạy chậm 211 giây", nên người chạy còn cho chạy lại lần nữa.
 *
 * Hai trần dưới đây KHÔNG sửa được mutation hỏng — chúng đổi KIỂU HỎNG:
 *
 *   `--max-old-space-size` : vỡ heap ở 4 GB kèm "JavaScript heap out of memory"
 *                            + stack trace ĐỌC ĐƯỢC, thay vì nuốt cạn RAM máy.
 *                            Trần phải THẤP HƠN RAM máy mới có tác dụng; để mặc
 *                            định thì node lấy trần theo RAM và trần đó quá muộn.
 *   `--test-timeout`       : mặc định của `node:test` là 0 = KHÔNG GIỚI HẠN. Một
 *                            test treo sẽ treo mãi. 30s rộng gấp ~500 lần test
 *                            chậm nhất hiện có, nên không đỏ giả.
 *
 * `NODE_OPTIONS` nối THÊM chứ không đè: người chạy có thể đang đặt cờ khác
 * (`--inspect` khi gỡ lỗi). Đặt sau cùng để trần của ta thắng nếu trùng cờ.
 */
const TRAN_HEAP_MB = 4096;
const TRAN_MOI_TEST_MS = 30_000;

/**
 * Chạy trực tiếp qua API `node:test`, không chuyển `specs` sang đối số CLI.
 *
 * Node 22 áp glob lên cả từng đường dẫn CLI không có `*`; vì vậy một thư mục
 * Next.js như `[cohortId]` bị đọc thành character class và có thể biến mất im
 * lặng. `run({ files })` nhận mảng đường dẫn literal, còn stream bên dưới cho
 * ta đối chiếu từng file đã hoàn tất với đúng mảng đã quét.
 */
async function chayTests() {
  const duongDanTuyetDoi = specs.map((spec) => resolve(pkgRoot, spec));
  const daCoKetQua = new Map<string, number>();
  let thanhCong: boolean | undefined;

  // `run()` sinh worker Node mới; giữ trần heap cũ trong môi trường kế thừa.
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=${TRAN_HEAP_MB}`.trim();
  // Số hỗ trợ giả cho mọi spec (`lib/lien-he.ts` đọc lúc nạp module). Spec cần ca không có số thì xoá biến rồi mới import.
  process.env.NEXT_PUBLIC_SUPPORT_PHONE = "0900000000";
  // `run()` kế thừa execArgv của tiến trình này. Thêm setup vào đây thay vì vào
  // `files`, vì setup là hạ tầng chung chứ không phải một test cần đối chiếu.
  process.execArgv.push("--import", setup);

  try {
    const dongSuKien = run({
      files: duongDanTuyetDoi,
      // `tsx scripts/run-tests.ts` đã cài loader TSX trong execArgv, nên các
      // file `.ts`/`.tsx` vẫn nạp được trong test worker.
      timeout: TRAN_MOI_TEST_MS,
    });

    dongSuKien.on("data", (suKien) => {
      const duLieu = suKien.data as {
        counts?: { tests?: number };
        file?: string;
        success?: boolean;
      };
      if (suKien.type !== "test:summary") return;

      if (duLieu.file === undefined) {
        thanhCong = duLieu.success;
        return;
      }
      if (duongDanTuyetDoi.includes(duLieu.file)) {
        daCoKetQua.set(duLieu.file, duLieu.counts?.tests ?? 0);
      }
    });

    const reporter = dongSuKien.pipe(new spec());
    reporter.pipe(process.stdout);
    await finished(reporter);
  } catch (loi) {
    console.error(
      `\nrun-tests: không chạy được node:test.\n  ${
        loi instanceof Error ? loi.message : String(loi)
      }\n  số file test định nạp: ${specs.length}\n`,
    );
    process.exit(1);
  }

  const khongNap = duongDanTuyetDoi.filter((duongDan) => !daCoKetQua.has(duongDan));
  const khongCoTest = duongDanTuyetDoi.filter((duongDan) => daCoKetQua.get(duongDan) === 0);
  if (khongNap.length > 0 || khongCoTest.length > 0) {
    const danhSach = [
      ...khongNap.map((duongDan) => relative(pkgRoot, duongDan)),
      ...khongCoTest.map((duongDan) => relative(pkgRoot, duongDan)),
    ];
    console.error(
      `\nrun-tests: node:test không nạp được test thật từ ${danhSach.length} file đã chọn:\n  ` +
        `${danhSach.join("\n  ")}\n` +
        "  File không báo kết quả nào thường là worker chết giữa chừng — hay gặp nhất là hết bộ\n" +
        `  nhớ (trần hiện tại ${TRAN_HEAP_MB} MB) — chứ không phải test đỏ.\n`,
    );
    process.exit(1);
  }

  process.exit(thanhCong ? 0 : 1);
}

void chayTests();
