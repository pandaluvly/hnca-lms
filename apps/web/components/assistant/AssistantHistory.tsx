"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { AssistantAttachment } from "@/components/assistant/AssistantAttachment";
import { pairTurns, type Message } from "@/components/assistant/assistant-history";
import { boNguCanhBai } from "@/lib/hoi-be-thong";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ApiError, deleteAssistantSession, getAssistantSession, isAbortError, listAssistantSessions, type AssistantWorkspace } from "@/lib/api";
import { formatShortDate, formatTime, GIO_VIET_NAM } from "@/lib/format";
import type { AssistantSessionDetail, AssistantSessionSummary } from "@/lib/schemas";

const LOAD_ERROR = "Chưa tải được, thử lại nhé.";
const DELETE_ERROR = "Chưa xoá được, thử lại nhé.";

function whenLabel(iso: string): string {
  return `${formatShortDate(iso, GIO_VIET_NAM)} · ${formatTime(iso, GIO_VIET_NAM)}`;
}

function redirectIfUnauthorized(error: unknown): boolean {
  if (error instanceof ApiError && error.status === 401) {
    window.location.assign("/dang-nhap");
    return true;
  }
  return false;
}

type Props = {
  /** Về màn hình trò chuyện. */
  readonly onBack: () => void;
  /** Một phiên đã bị xoá; phiên `is_current` là phiên đang hiện ở màn hình trò chuyện. */
  readonly onDeleted: (session: { readonly id: string; readonly is_current: boolean }) => void;
  /** Luồng lịch sử: học viên hoặc workspace giảng viên. */
  readonly workspace?: AssistantWorkspace;
};

/** Danh sách phiên cũ, xem lại một phiên (chỉ đọc) và xoá phiên có xác nhận. */
export function AssistantHistory({ onBack, onDeleted, workspace = "hoc_vien" }: Props) {
  const [sessions, setSessions] = useState<readonly AssistantSessionSummary[] | null>(null);
  const [opened, setOpened] = useState<AssistantSessionDetail | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  async function loadList(signal?: AbortSignal) {
    setError(null);
    try {
      const list = await listAssistantSessions(signal, workspace);
      if (mounted.current && !signal?.aborted) setSessions(list);
    } catch (reason) {
      if (isAbortError(reason) || !mounted.current || redirectIfUnauthorized(reason)) return;
      setSessions([]);
      setError(LOAD_ERROR);
    }
  }

  // Chỉ tải một lần lúc mở; `loadList` đổi identity mỗi lần render nên đi qua Effect Event.
  const loadListLucMo = useEffectEvent((signal: AbortSignal) => loadList(signal));

  useEffect(() => {
    mounted.current = true;
    const abort = new AbortController();
    void loadListLucMo(abort.signal);
    return () => {
      mounted.current = false;
      abort.abort();
    };
  }, []);

  async function open(session: AssistantSessionSummary) {
    if (loadingId !== null) return;
    setError(null);
    setLoadingId(session.id);
    try {
      const detail = await getAssistantSession(session.id, undefined, workspace);
      if (mounted.current) {
        setOpened(detail);
        setConfirming(false);
      }
    } catch (reason) {
      if (isAbortError(reason) || !mounted.current || redirectIfUnauthorized(reason)) return;
      setError(LOAD_ERROR);
    } finally {
      if (mounted.current) setLoadingId(null);
    }
  }

  async function remove(session: AssistantSessionDetail) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteAssistantSession(session.id, workspace);
    } catch (reason) {
      // Chỉ `404 NOT_FOUND` của chính route xoá nghĩa là phiên đã không còn — đúng điều học viên muốn.
      // 404 mang mã khác (route sai, proxy) không chứng minh gì về phiên nên vẫn là lỗi.
      if (!(reason instanceof ApiError && reason.status === 404 && reason.code === "NOT_FOUND")) {
        if (mounted.current && !redirectIfUnauthorized(reason)) setError(DELETE_ERROR);
        if (mounted.current) setBusy(false);
        return;
      }
    }
    if (!mounted.current) return;
    onDeleted({ id: session.id, is_current: session.is_current });
    setOpened(null);
    setConfirming(false);
    setBusy(false);
    void loadList();
  }

  if (opened !== null) {
    const messages: readonly Message[] = pairTurns(opened.turns);
    return (
      <div className="mt-4 space-y-3">
        <Button type="button" variant="ghost" size="md" onClick={() => { setOpened(null); setConfirming(false); setError(null); }}>
          <ChevronLeft aria-hidden="true" />
          Các cuộc trò chuyện
        </Button>
        <p className="kieu-body-admin text-muted-foreground">
          {whenLabel(opened.started_at)}
          {opened.is_current ? " · đang trò chuyện" : ""}
        </p>
        <div className="space-y-2" aria-label="Nội dung cuộc trò chuyện">
          {messages.map((message, index) => (
            <div key={`${index}:${message.question}`} className="space-y-2">
              <div className="ml-auto max-w-[85%] space-y-2 rounded-[var(--radius)] bg-primary p-3 kieu-body-admin text-primary-foreground">
                {message.question === "" ? null : <p className="ml-auto whitespace-pre-wrap">{message.question}</p>}
                {message.tep ? <AssistantAttachment tep={message.tep} /> : null}
              </div>
              <p className="max-w-[85%] whitespace-pre-wrap rounded-[var(--radius)] bg-secondary p-3 kieu-body-admin">{message.reply}</p>
            </div>
          ))}
        </div>
        {error && !confirming ? <p className="kieu-body-admin text-danger-ink">{error}</p> : null}
        <Button type="button" variant="ghost" onClick={() => { setError(null); setConfirming(true); }}>Xoá cuộc trò chuyện này</Button>
        <Dialog
          open={confirming}
          tone="risk"
          busy={busy}
          onClose={() => { setConfirming(false); setError(null); }}
          title="Xoá cuộc trò chuyện này?"
          description="Xoá rồi không khôi phục được."
          confirm={{ label: "Xoá", onClick: () => void remove(opened), loading: busy, loadingText: "Đang xoá…" }}
        >
          {error ? <InlineAlert tone="danger">{error}</InlineAlert> : null}
        </Dialog>
      </div>
    );
  }

  return (
    <div className="mt-4 space-y-3">
      <Button type="button" variant="ghost" size="md" onClick={onBack}>
        <ChevronLeft aria-hidden="true" />
        Quay lại trò chuyện
      </Button>
      {sessions === null ? <p className="kieu-body-admin text-muted-foreground">Đang tải…</p> : null}
      {sessions !== null && sessions.length === 0 && !error ? (
        <p className="kieu-body-admin text-muted-foreground">Chưa có cuộc trò chuyện nào.</p>
      ) : null}
      {error ? <p className="kieu-body-admin text-danger-ink">{error}</p> : null}
      {sessions !== null && sessions.length > 0 ? (
        <ul className="space-y-2" aria-label="Các cuộc trò chuyện">
          {sessions.map((session) => (
            <li key={session.id}>
              <button
                type="button"
                className="w-full rounded-[var(--radius)] border p-3 text-left kieu-body-admin disabled:border-border-disabled disabled:bg-surface-disabled"
                disabled={loadingId !== null}
                onClick={() => void open(session)}
              >
                <span className="block text-muted-foreground">
                  {whenLabel(session.last_at)}
                  {session.is_current ? " · đang trò chuyện" : ""}
                </span>
                <span className="block">{boNguCanhBai(session.first_question)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
