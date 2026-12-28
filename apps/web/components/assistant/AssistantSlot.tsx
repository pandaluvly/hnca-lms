"use client";

import { useContext, useEffect, useRef, useState } from "react";
import { AssistantEntry } from "@/components/assistant/AssistantEntry";
import { AssistantPanel } from "@/components/assistant/AssistantPanel";
import type { QuickAction } from "@/lib/jit-engine";
import { MOTION_BASE_MS } from "@/lib/motion";
import { duocHoiBeThong } from "@/lib/be-thong";
import { cachGoiTuMe } from "@/lib/cach-goi";
import { ShellSessionContext } from "@/lib/shell-session";
import { useModalBehavior } from "@/lib/use-modal-behavior";

export function AssistantSlot({ quickActions = [] }: { readonly quickActions?: readonly QuickAction[] }) {
  const me = useContext(ShellSessionContext)?.me ?? null;
  const cachGoi = cachGoiTuMe(me);
  const [open, setOpen] = useState(false);
  // Sheet đóng vẫn nằm trong cây thêm một `--motion-duration-base` để chạy animation thoát.
  const [leaving, setLeaving] = useState(false);
  const [sheetKey, setSheetKey] = useState(0);
  const [initialPrompt, setInitialPrompt] = useState<{ readonly prompt: string; readonly question: string } | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearLeaveTimer = () => {
    if (leaveTimer.current !== null) clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
  };
  useEffect(() => clearLeaveTimer, []);

  const openSheet = () => {
    setLeaving(false);
    setSheetKey((key) => key + 1);
    setOpen(true);
  };
  const askFromEntry = (prompt: string, question = prompt) => {
    setInitialPrompt({ prompt, question });
    openSheet();
  };
  const close = () => {
    if (!open) return;
    setOpen(false);
    setInitialPrompt(null);
    setLeaving(true);
    clearLeaveTimer();
    leaveTimer.current = setTimeout(() => setLeaving(false), MOTION_BASE_MS);
    queueMicrotask(() => opener.current?.focus());
  };

  // Focus vào ô nhập do `AssistantPanel` tự đặt, và focus về nút mở do `close` đặt (sheet còn nằm trong cây để chạy
  // animation ra), nên hook chỉ lo Tab xoay vòng, Escape và khoá cuộn nền.
  useModalBehavior({ active: open, containerRef: sheetRef, onEscape: close, restoreFocus: false });

  // Không được hỏi Bé Thông (lớp tắt cờ / hết khoá) ⇒ không vẽ ô hỏi. API vẫn chặn riêng (403).
  if (!duocHoiBeThong(me)) return null;

  return (
    <aside aria-label="Trợ lý Bé Thông" className="lg:h-full">
      <div className="hidden lg:block lg:h-full">
        <AssistantPanel quickActions={quickActions} cachGoi={cachGoi} />
      </div>
      <AssistantEntry openerRef={opener} quickActions={quickActions} onAsk={askFromEntry} onOpen={openSheet} />
      {open || leaving ? (
        <div
          ref={sheetRef}
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          aria-label="Bé Thông"
          aria-hidden={leaving ? true : undefined}
          inert={leaving}
          className={`${leaving ? "hn-panel-ra" : "hn-panel-vao"} fixed inset-0 z-[var(--z-modal)] flex h-[100dvh] flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] lg:hidden`}
        >
          <AssistantPanel key={sheetKey} quickActions={quickActions} mobile initialPrompt={initialPrompt} onClose={close} cachGoi={cachGoi} />
        </div>
      ) : null}
    </aside>
  );
}
