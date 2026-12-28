"use client";

import { useState, type RefObject } from "react";
import { Send } from "lucide-react";
import { AssistantQuickActions } from "@/components/assistant/AssistantQuickActions";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import type { QuickAction } from "@/lib/jit-engine";

type Props = {
  readonly onOpen: () => void;
  readonly onAsk: (prompt: string, question?: string) => void;
  readonly openerRef: RefObject<HTMLButtonElement | null>;
  readonly quickActions: readonly QuickAction[];
};

/** Compact mobile entry; the complete conversation opens in a sheet. */
export function AssistantEntry({ onOpen, onAsk, openerRef, quickActions }: Props) {
  const [input, setInput] = useState("");
  const submit = () => {
    const prompt = input.trim();
    if (!prompt) return;
    setInput("");
    onAsk(prompt);
  };

  return (
    <Card as="section" aria-label="Bé Thông" className="lg:hidden">
      <CardBody>
        <div data-testid="assistant-header">
          <CardHeader title="Bé Thông" className="mb-0" />
        </div>
        <p className="kieu-than mt-1 text-muted-foreground">Bé Thông nhớ cuộc trò chuyện trong 24 giờ gần nhất.</p>
        <AssistantQuickActions actions={quickActions} disabled={false} onAsk={onAsk} />
        <form
          className="mt-3 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <input
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="Hỏi Bé Thông…"
            className="min-h-11 min-w-0 flex-1 rounded-[var(--radius)] border bg-background px-3 kieu-body-admin max-md:text-base"
          />
          <Button type="submit" disabled={input.trim() === ""} aria-label="Gửi câu hỏi">
            <Send aria-hidden="true" />
          </Button>
        </form>
        <button
          ref={openerRef}
          type="button"
          className="kieu-label mt-2 inline-flex min-h-11 items-center text-primary underline"
          onClick={onOpen}
        >
          Mở Bé Thông
        </button>
      </CardBody>
    </Card>
  );
}
