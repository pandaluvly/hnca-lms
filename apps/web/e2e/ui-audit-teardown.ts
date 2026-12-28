// Sau một lượt chạy TRỌN BỘ: baseline không được giữ khoá mà không audit nào ghé (màn đổi tên, spec bị xoá, project bị bỏ),
// nếu không khoá chết đó thành chỗ trống cho vi phạm mới (ADR-004/005/006). Lượt chạy có lọc (tên file, --grep, --project…)
// chưa ghé hết khoá nên bỏ qua.
import { assertNoOrphanKeys, readSeenKeys } from "../../../scripts/ui-audit.mjs";
import { isFullRun } from "./ui-audit-argv";
import { AUDIT_BASELINE, AUDIT_SEEN_LOG } from "./ui-audit-paths";

export default function globalTeardown() {
  if (!isFullRun(process.argv)) return;
  assertNoOrphanKeys({ seenKeys: readSeenKeys(AUDIT_SEEN_LOG), baselinePath: AUDIT_BASELINE });
}
