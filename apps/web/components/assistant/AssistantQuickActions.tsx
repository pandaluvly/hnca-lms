"use client";

import Link from "next/link";
import type { QuickAction } from "@/lib/jit-engine";

type Props = {
  readonly actions: readonly QuickAction[];
  readonly disabled: boolean;
  readonly onAsk: (prompt: string, question?: string) => void;
};

/** Chip gợi ý: mở trang hoặc gửi câu hỏi cho Bé Thông — hai loại cùng một kiểu viền. */
const CHIP =
  "inline-flex min-h-11 items-center rounded-[var(--radius-pill)] border px-3 kieu-body-admin transition-[background-color,scale] duration-[var(--motion-duration-fast)] ease-standard hover:bg-primary-fill active:scale-[0.98] disabled:pointer-events-none disabled:border-border-disabled disabled:bg-surface-disabled disabled:text-text-on-disabled";

/** A JIT action either navigates directly or submits its prompt to Bé Thông. */
export function AssistantQuickActions({ actions, disabled, onAsk }: Props) {
  if (actions.length === 0) return null;

  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {actions.map((action) =>
        action.kind === "link" ? (
          <Link
            key={`${action.label}:${action.href}`}
            href={action.href}
            className={CHIP}
          >
            {action.label}
          </Link>
        ) : (
          <button key={`${action.label}:${action.prompt}`} type="button" className={CHIP} disabled={disabled} onClick={() => onAsk(action.prompt, action.label)}>
            {action.label}
          </button>
        ),
      )}
    </div>
  );
}
