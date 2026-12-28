// Dòng lệnh `playwright test` này có phải lượt chạy TRỌN BỘ (không chọn tập con) không? Chỉ khi đó ui-audit-teardown.ts mới
// được báo khoá mồ côi. Danh sách cờ lấy từ `playwright test --help` của @playwright/test đang ghim (1.63.0); kiểm lại khi nâng phiên bản.

/** Cờ chọn tập con test: lượt chạy lọc chưa ghé hết khoá baseline. */
const FILTER_FLAGS = ["-g", "--grep", "-G", "--grep-invert", "--project", "--shard", "--last-failed", "--only-changed", "--test-list", "--test-list-invert", "--list", "--ui"];
/** Cờ bắt buộc có giá trị: `--cờ giá-trị` nuốt token kế tiếp kể cả khi nó bắt đầu bằng "-". */
const TAKES_VALUE = [
  "--add-reporter", "--browser", "-c", "--config", "--global-timeout", "-j", "--workers", "--last-failed-file", "--max-failures", "--output",
  "--repeat-each", "--reporter", "--retries", "--run-agents", "--timeout", "--trace", "--tsconfig", "--ui-host", "--ui-port", "--update-source-method",
];
/** Cờ có giá trị tuỳ chọn: chỉ nuốt token kế tiếp khi nó không bắt đầu bằng "-". */
const OPTIONAL_VALUE = ["--shuffle", "--debug", "-u", "--update-snapshots"];

export function isFullRun(argv: readonly string[]): boolean {
  const at = argv.indexOf("test");
  if (at < 0) return false;
  const args = argv.slice(at + 1);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--") return false; // mọi thứ sau đó là bộ lọc theo vị trí
    if (!arg.startsWith("-")) return false; // đối số trần lọc theo tên file
    const eq = arg.indexOf("=");
    // `-gfoo` / `-j4`: cờ một gạch có giá trị dính liền.
    const name = eq >= 0 ? arg.slice(0, eq) : /^-[A-Za-z]./.test(arg) ? arg.slice(0, 2) : arg;
    if (FILTER_FLAGS.includes(name)) return false;
    const glued = eq >= 0 || name !== arg;
    if (!glued && TAKES_VALUE.includes(name)) i++;
    else if (!glued && OPTIONAL_VALUE.includes(name) && i + 1 < args.length && !(args[i + 1] ?? "").startsWith("-")) i++;
  }
  return true;
}
