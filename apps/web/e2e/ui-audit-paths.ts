// Nơi ui-audit.e2e.ts giữ baseline và log các khoá đã ghé (ADR-006). Dùng chung cho spec, setup và teardown.
import path from "node:path";

const WEB_DIR = path.resolve(__dirname, "..");
export const AUDIT_BASELINE = path.join(WEB_DIR, ".ui-audit-baseline.json");
export const AUDIT_SEEN_LOG = path.join(WEB_DIR, ".next", "ui-audit", "seen.log");
export const AUDIT_OUTPUT_DIR = path.join(WEB_DIR, ".next", "ui-audit", "results");
/** axe-core là devDependency trực tiếp, ghim đúng phiên bản của apps/web/package.json. */
export const AUDIT_APP_ROOT = WEB_DIR;
