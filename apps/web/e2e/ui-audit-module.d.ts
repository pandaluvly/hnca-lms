// Khai báo kiểu cho bản chép nguyên văn scripts/ui-audit.mjs (panda-os ADR-006); file .mjs không đi kèm kiểu.
declare module "*/scripts/ui-audit.mjs" {
  import type { Page } from "@playwright/test";
  export interface UiAuditFinding {
    rule: string;
    target: string;
    detail: string;
  }
  export function auditPage(
    page: Page,
    options: { profile: "touch" | "pointer"; density?: "comfortable" | "compact"; content?: string; maxContentWidth?: number; appRoot?: string },
  ): Promise<UiAuditFinding[] & { axeVersion?: string }>;
  export function expectWithinBaseline(findings: UiAuditFinding[], options: { key: string; baselinePath: string; seenLog?: string }): void;
  export function readSeenKeys(seenLog: string): string[];
  export function assertNoOrphanKeys(options: { seenKeys: string[]; baselinePath: string }): void;
}
