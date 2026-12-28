import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

/**
 * Đọc TRỰC TIẾP bộ biến môi trường của step "CHAOS-DB-01 setup" (job `api`,
 * `.github/workflows/ci.yml`) — dùng chung bởi mọi test cần một bộ env HỢP LỆ đầy đủ (không có
 * `ANTHROPIC_API_KEY`) mà không chép tay literal. Hai lý do:
 *  1. Chống lệch: sửa `ci.yml` (thêm/đổi biến bước CHAOS-DB-01) mà quên sửa test sẽ tự lộ ra
 *     (đường dẫn `jobs.api.steps[...].env` không còn khớp → ném lỗi ngay).
 *  2. Không có literal `KEY: "value"` nào trong mã nguồn `.ts` để bất kỳ pattern quét nào phải
 *     phân biệt "giá trị CI công khai" với "secret thật" — toàn bộ giá trị nằm trong `ci.yml`.
 *
 * Nằm trong `src/common/config/` (không phải `apps/api/test/`) vì `tsconfig.json` khoá
 * `rootDir: "src"` — một file NGOÀI `src` được import bởi file TRONG `src` sẽ làm `tsc` báo lỗi
 * TS6059. Tên file này không kết thúc bằng "spec.ts" nên `tsconfig.build.json` vẫn đưa nó vào
 * bản build production — không import thật nào từ `main.ts` chạm tới nó (chỉ hai file spec dùng),
 * nên nó nằm im trong `dist/` mà không ai gọi, cùng mức chấp nhận được với việc `yaml` (dep của
 * riêng file này) có mặt trong `node_modules` của image dù chỉ dùng ở test.
 */
const REPO_ROOT = join(__dirname, "../../../../../");
const CI_YML_PATH = join(REPO_ROOT, ".github/workflows/ci.yml");

interface CiWorkflowStep {
  name?: string;
  env?: Record<string, string>;
}

interface CiWorkflowJob {
  env?: Record<string, string>;
  steps?: CiWorkflowStep[];
}

interface CiWorkflow {
  jobs: Record<string, CiWorkflowJob>;
}

export function loadChaosDb01Env(): Record<string, string> {
  const doc = parseYaml(readFileSync(CI_YML_PATH, "utf8")) as CiWorkflow;
  const apiJob = doc.jobs.api;
  if (!apiJob) {
    throw new Error(`ci.yml: job "api" không tồn tại — cấu trúc workflow đã đổi, cập nhật test này.`);
  }
  const step = apiJob.steps?.find((s) => s.name?.startsWith("CHAOS-DB-01 setup:") && s.env);
  if (!step?.env) {
    throw new Error(
      `ci.yml: không tìm thấy step "CHAOS-DB-01 setup: ..." có khối env trong job "api" — tên step đã đổi, cập nhật test này.`,
    );
  }
  // Job-level env (DATABASE_URL) TRƯỚC, step-level (PORT, các secret giả...) SAU — đúng thứ tự
  // GitHub Actions hợp nhất biến môi trường cho một bước (step kế thừa job, có thể ghi đè).
  return { ...(apiJob.env ?? {}), ...step.env };
}
