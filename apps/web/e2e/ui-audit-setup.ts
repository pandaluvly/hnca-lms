// Mỗi lượt chạy bắt đầu với log khoá đã ghé rỗng, để ui-audit-teardown.ts chỉ thấy khoá của CHÍNH lượt này.
import fs from "node:fs";
import path from "node:path";
import { AUDIT_SEEN_LOG } from "./ui-audit-paths";

export default function globalSetup() {
  fs.mkdirSync(path.dirname(AUDIT_SEEN_LOG), { recursive: true });
  fs.rmSync(AUDIT_SEEN_LOG, { force: true });
}
