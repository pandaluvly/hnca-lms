"use client";

import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { AlertCircle, FileText, Paperclip, Send, X } from "lucide-react";
import { AssistantAttachment } from "@/components/assistant/AssistantAttachment";
import { AssistantHistory } from "@/components/assistant/AssistantHistory";
import { pairTurns, type Message } from "@/components/assistant/assistant-history";
import { AssistantQuickActions } from "@/components/assistant/AssistantQuickActions";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { ApiError, getAssistantSession, isAbortError, listAssistantSessions, sendAssistantMessage, type AssistantWorkspace } from "@/lib/api";
import { ASSISTANT_DISABLED_COPY, buildAssistantErrorCopy } from "@hnca/assistant/copy";
import { SDT_LIEN_HE_HIEN_THI } from "@/lib/lien-he";
import { kemNguCanhBai, tranCauHoi, type BaiDangHoi } from "@/lib/hoi-be-thong";
import type { QuickAction } from "@/lib/jit-engine";
import type { AssistantSessionTurn } from "@/lib/schemas";

/** Tải phiên hiện tại không được treo panel: quá hạn thì coi như lỗi tải và cho hỏi tiếp. */
const HISTORY_LOAD_TIMEOUT_MS = 10_000;

type HistoryState = "loading" | "ready" | "error";
type InitialPrompt = { readonly prompt: string; readonly question: string };
type LocalAttachment = NonNullable<AssistantSessionTurn["tep"]> & { readonly file: File };

const ATTACHMENT_ACCEPT = [
  "image/jpeg", "image/png", "image/webp", "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/plain", "text/csv",
].join(",");
const ATTACHMENT_MIME_TYPES = new Set(ATTACHMENT_ACCEPT.split(","));
// Some OSes report CSV as application/vnd.ms-excel or leave `type` empty, so the extension also counts.
const ATTACHMENT_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "pdf", "docx", "xlsx", "txt", "csv"]);
const IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function attachmentTypeAllowed(file: File): boolean {
  const extension = file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase() : "";
  return ATTACHMENT_MIME_TYPES.has(file.type) || ATTACHMENT_EXTENSIONS.has(extension);
}
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

function assistantErrorText(error: unknown, cachGoi: string): string {
  // Tab cũ còn mở sau khi lớp tắt cờ / hết khoá: API trả 403 kèm lý do (`.ai/DC-lop-tat-hoi-be-thong.md` T5).
  if (error instanceof ApiError && error.code === "ASSISTANT_NOT_ENABLED") {
    const lyDo = (error.details as { ly_do?: unknown } | null)?.ly_do;
    return ASSISTANT_DISABLED_COPY[lyDo === "het_khoa" ? "het_khoa" : "lop_tat"];
  }
  if (error instanceof ApiError && error.code === "ASSISTANT_ATTACHMENT_TOO_LARGE") return buildAssistantErrorCopy("ASSISTANT_ATTACHMENT_TOO_LARGE", cachGoi);
  if (error instanceof ApiError && error.code === "ASSISTANT_ATTACHMENT_UNSUPPORTED") return buildAssistantErrorCopy("ASSISTANT_ATTACHMENT_UNSUPPORTED", cachGoi);
  if (error instanceof ApiError && error.status === 429) return buildAssistantErrorCopy("ASSISTANT_USER_DAILY_LIMIT", cachGoi);
  if (error instanceof ApiError && error.status === 503) return buildAssistantErrorCopy("ASSISTANT_SYSTEM_BUDGET_EXHAUSTED", cachGoi, SDT_LIEN_HE_HIEN_THI);
  return buildAssistantErrorCopy("ASSISTANT_UPSTREAM_ERROR", cachGoi);
}

export function assistantFailure(error: unknown, cachGoi = "anh/chị"): { readonly message: string } | { readonly redirect: "/dang-nhap" } {
  if (error instanceof ApiError && error.status === 401) return { redirect: "/dang-nhap" };
  return { message: assistantErrorText(error, cachGoi) };
}

type Props = {
  readonly quickActions: readonly QuickAction[];
  readonly mobile?: boolean;
  readonly onClose?: () => void;
  readonly initialPrompt?: InitialPrompt | null;
  /** Trần chờ tải lịch sử; chỉ test đổi giá trị này. */
  readonly historyTimeoutMs?: number;
  readonly cachGoi?: string;
  /** `staff`: Bé Thông của workspace giảng viên — lịch sử riêng của workspace này, không đính kèm tệp. */
  readonly workspace?: AssistantWorkspace;
  /** Bài đang hỏi (mở từ trang đọc): có dòng ngữ cảnh, và câu gửi đi kèm tiêu đề + slug của bài. */
  readonly bai?: BaiDangHoi;
  /** Câu điền sẵn vào ô hỏi lúc mở; KHÔNG tự gửi (`initialPrompt` mới tự gửi). */
  readonly cauDienSan?: string;
  /** Có thì đầu bảng có nút "Xem bài" (dưới 1280): thu bảng lại mà không đóng cuộc trò chuyện. */
  readonly onCollapse?: () => void;
};

/** Conversation surface for the desktop rail and the mobile modal sheet. */
export function AssistantPanel({ quickActions, mobile = false, onClose, initialPrompt = null, historyTimeoutMs = HISTORY_LOAD_TIMEOUT_MS, cachGoi = "anh/chị", workspace = "hoc_vien", bai, cauDienSan, onCollapse }: Props) {
  const staff = workspace === "staff";
  const [input, setInput] = useState(cauDienSan ?? "");
  const [messages, setMessages] = useState<readonly Message[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  /** Câu vừa gửi, hiện ngay trong khung chat trong lúc chờ trả lời (và còn đó nếu lỗi). */
  const [pendingQuestion, setPendingQuestion] = useState<{ readonly question: string; readonly tep?: LocalAttachment } | null>(null);
  const [attachment, setAttachment] = useState<LocalAttachment | null>(null);
  const [retryMessage, setRetryMessage] = useState<InitialPrompt | null>(null);
  const [historyState, setHistoryState] = useState<HistoryState>("loading");
  const [showHistory, setShowHistory] = useState(false);
  const historyLoad = useRef<AbortController | null>(null);
  const controller = useRef<AbortController | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const messageList = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const autoSentPrompt = useRef<string | null>(null);
  const localObjectUrls = useRef(new Set<string>());
  const tran = bai === undefined ? null : tranCauHoi(bai);
  // Không đặt `maxLength`: trình duyệt sẽ cắt chữ dán vào mà không báo.
  const quaDai = tran !== null && input.trim().length > tran;
  const idQuaDai = useId();

  const revokeAttachment = (value: LocalAttachment) => {
    URL.revokeObjectURL(value.url);
    localObjectUrls.current.delete(value.url);
  };

  const cancel = () => controller.current?.abort();
  const close = () => {
    cancel();
    onClose?.();
  };

  useEffect(() => {
    mounted.current = true;
    const objectUrls = localObjectUrls.current;
    return () => {
      mounted.current = false;
      cancel();
      for (const url of objectUrls) URL.revokeObjectURL(url);
      objectUrls.clear();
    };
  }, []);

  /** Phiên hiện tại trong `workspace` (nếu còn trong 24 giờ) — tải lại trang vẫn thấy; phiên học viên thấy cả từ kênh khác. */
  function loadCurrentSession() {
    historyLoad.current?.abort();
    const abort = new AbortController();
    historyLoad.current = abort;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, historyTimeoutMs);
    setHistoryState("loading");
    void (async () => {
      try {
        const sessions = await listAssistantSessions(abort.signal, workspace);
        const current = sessions.find((session) => session.is_current);
        const pairs = current ? pairTurns((await getAssistantSession(current.id, abort.signal, workspace)).turns) : [];
        if (abort.signal.aborted || !mounted.current) return;
        setMessages(pairs);
        setHistoryState("ready");
      } catch (reason) {
        if ((abort.signal.aborted && !timedOut) || !mounted.current) return;
        const failure = assistantFailure(reason, cachGoi);
        if ("redirect" in failure) {
          window.location.assign(failure.redirect);
          return;
        }
        setHistoryState("error");
      } finally {
        clearTimeout(timer);
      }
    })();
  }

  // Các effect chạy-một-lần dưới đây đọc `loadCurrentSession` / `mobile` qua Effect Event: giá trị mới nhất
  // lúc chạy, nhưng không thành dep nên không chạy lại khi chúng đổi.
  const taiPhienLucMo = useEffectEvent(() => loadCurrentSession());
  const focusLucMo = useEffectEvent(() => {
    const o = field.current;
    if (!mobile || o === null) return;
    o.focus();
    o.setSelectionRange(o.value.length, o.value.length);
    // `setSelectionRange` không tự cuộn: câu điền sẵn dài hơn khung thì con trỏ ở cuối bị khuất.
    o.scrollTop = o.scrollHeight;
  });

  useEffect(() => {
    taiPhienLucMo();
    return () => historyLoad.current?.abort();
  }, []);

  // Focus vào ô nhập chỉ MỘT lần lúc sheet mở. Gọi lại mỗi lần render thì việc tải lịch sử xong sau khi sheet đã
  // bắt đầu đóng (inert, còn trong DOM để chạy animation ra) sẽ giành focus khỏi nút mở.
  useEffect(() => {
    focusLucMo();
  }, []);

  async function ask(value = input, question = value) {
    const message = value.trim();
    if ((!message && attachment === null) || waiting || historyState === "loading") return;
    if (tran !== null && message.length > tran) return;
    const sent = attachment;
    setInput("");
    setAttachment(null);
    setError(null);
    setRetryMessage(null);
    setPendingQuestion({ question, ...(sent ? { tep: sent } : {}) });
    setWaiting(true);
    const abort = new AbortController();
    controller.current = abort;

    try {
      const guiDi = bai === undefined ? message : kemNguCanhBai(message, bai);
      const response = await sendAssistantMessage(guiDi, staff ? { signal: abort.signal, workspace: "staff" } : { file: sent?.file, signal: abort.signal });
      if (!abort.signal.aborted && mounted.current) {
        // `proposed_action` is deliberately not rendered: this phase is text-only.
        setMessages((previous) => [...previous, { question, reply: response.reply, ...(sent ? { tep: sent } : {}) }]);
        setPendingQuestion(null);
      }
    } catch (reason) {
      if (isAbortError(reason) || abort.signal.aborted || !mounted.current) return;
      const failure = assistantFailure(reason, cachGoi);
      if ("redirect" in failure) {
        window.location.assign(failure.redirect);
        return;
      }
      // The composer was cleared on send; a rejected file moves the text and file back into the composer, so the
      // unsent bubble goes away and the composer is the only holder of the file's object URL.
      if (sent) {
        setPendingQuestion(null);
        setInput(value);
        setAttachment(sent);
      }
      setError(failure.message);
      setRetryMessage({ prompt: message, question });
    } finally {
      if (!abort.signal.aborted && mounted.current) setWaiting(false);
    }
  }

  function selectAttachment(file: File | undefined) {
    if (file === undefined) return;
    if (!attachmentTypeAllowed(file)) {
      setError(buildAssistantErrorCopy("ASSISTANT_ATTACHMENT_UNSUPPORTED", cachGoi));
      return;
    }
    const max = IMAGE_MIME_TYPES.has(file.type) ? IMAGE_MAX_BYTES : DOCUMENT_MAX_BYTES;
    if (file.size > max) {
      setError(buildAssistantErrorCopy("ASSISTANT_ATTACHMENT_TOO_LARGE", cachGoi));
      return;
    }
    if (attachment !== null) revokeAttachment(attachment);
    const url = URL.createObjectURL(file);
    localObjectUrls.current.add(url);
    setAttachment({ file, ten: file.name, mime: file.type as LocalAttachment["mime"], url, expires_at: "" });
    setError(null);
  }

  // Danh sách tin cao bằng phần còn lại của khung và cuộn bên trong ⇒ tin mới nhất phải tự hiện ra ở đáy.
  // Sheet của trang lớp không tự cuộn; ngăn mở từ trang đọc thì có.
  const tuCuon = !mobile || bai !== undefined;
  useEffect(() => {
    if (!tuCuon) return;
    const list = messageList.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [tuCuon, messages, pendingQuestion, waiting, error, historyState]);

  const guiLoiNhacDau = useEffectEvent((prompt: string, question: string) => ask(prompt, question));

  useEffect(() => {
    if (initialPrompt === null || historyState === "loading" || autoSentPrompt.current === initialPrompt.prompt) return;
    autoSentPrompt.current = initialPrompt.prompt;
    void guiLoiNhacDau(initialPrompt.prompt, initialPrompt.question);
  }, [initialPrompt, historyState]);

  const header = (
    <header data-testid="assistant-header" className={mobile ? "flex items-center justify-between" : undefined}>
      {mobile ? <p className="kieu-title-sm">Bé Thông</p> : <CardHeader title={staff ? "Hỏi Bé Thông" : "Bé Thông"} className="mb-0" />}
      {mobile ? (
        <div className="flex items-center gap-1">
          {onCollapse ? (
            <Button type="button" variant="ghost" size="md" className="xl:hidden" onClick={onCollapse}>
              Xem bài
            </Button>
          ) : null}
          <Button type="button" variant="ghost" size="md" aria-label="Đóng Bé Thông" onClick={close}>
            <X aria-hidden="true" />
          </Button>
        </div>
      ) : null}
    </header>
  );
  // Khung mở từ trang đọc (Figma 551:5779) dùng cỡ chữ thân 16 cho ô hỏi, tin nhắn và lỗi.
  const chuTin = bai === undefined ? "kieu-body-admin" : "kieu-body";
  const body = (
    <>
      {header}
      <p className={`mt-1 text-muted-foreground ${bai === undefined ? "kieu-than" : "kieu-caption"}`}>{staff ? `Bé Thông tra cứu các lớp ${cachGoi} phụ trách, chỉ đọc; nhớ cuộc trò chuyện trong 24 giờ gần nhất.` : "Bé Thông nhớ cuộc trò chuyện trong 24 giờ gần nhất."}</p>
      {bai === undefined ? null : (
        <div className="mt-3 flex items-start gap-2 rounded-[var(--radius)] bg-surface-muted px-3 py-2">
          <FileText aria-hidden="true" strokeWidth={1.8} className="size-5 shrink-0" />
          <p className="min-w-0 flex-1 kieu-label text-foreground">Đang hỏi về bài: {bai.tieuDe}</p>
        </div>
      )}
      <div className="mt-2">
        <Button type="button" variant="ghost" size="md" className="-ml-4" aria-pressed={showHistory} onClick={() => setShowHistory((previous) => !previous)}>
          Các cuộc trò chuyện trước
        </Button>
      </div>
      {showHistory ? (
        <div className={`min-h-0 flex-1 overflow-y-auto ${mobile ? "" : "overscroll-contain"}`}>
          <AssistantHistory
            workspace={workspace}
            onBack={() => setShowHistory(false)}
            onDeleted={(session) => {
              if (!session.is_current) return;
              setMessages([]);
              setPendingQuestion(null);
              setError(null);
              setRetryMessage(null);
            }}
          />
        </div>
      ) : null}
      <div hidden={showHistory} className={showHistory ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
        <AssistantQuickActions actions={quickActions} disabled={waiting || historyState === "loading"} onAsk={(prompt, question) => void ask(prompt, question)} />
        <div ref={messageList} data-testid="assistant-messages" className={`mt-4 space-y-2 ${mobile ? "min-h-0 flex-1 overflow-y-auto" : "min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1"}`} aria-live="polite">
          {historyState === "loading" ? <p className="kieu-body-admin text-muted-foreground">Đang tải cuộc trò chuyện…</p> : null}
          {historyState === "error" ? (
            <div className="kieu-body-admin text-muted-foreground">
              <p>Chưa tải được cuộc trò chuyện trước.</p>
              {messages.length === 0 ? <Button type="button" variant="secondary" className="mt-2" onClick={loadCurrentSession}>Tải lại</Button> : null}
            </div>
          ) : null}
          {messages.map((message, index) => (
            <div key={`${message.question}:${index}`} className="hn-hien-len space-y-2">
              <div className={`ml-auto max-w-[85%] space-y-2 rounded-[var(--radius)] bg-primary p-3 ${chuTin} text-primary-foreground`}>
                {message.question === "" ? null : <p className="ml-auto whitespace-pre-wrap">{message.question}</p>}
                {message.tep ? <AssistantAttachment tep={message.tep} /> : null}
              </div>
              <p className={`max-w-[85%] whitespace-pre-wrap rounded-[var(--radius)] bg-secondary p-3 ${chuTin}`}>{message.reply}</p>
            </div>
          ))}
          {pendingQuestion !== null ? <div className={`hn-hien-len ml-auto max-w-[85%] space-y-2 rounded-[var(--radius)] bg-primary p-3 ${chuTin} text-primary-foreground`}>{pendingQuestion.question === "" ? null : <p className="ml-auto whitespace-pre-wrap">{pendingQuestion.question}</p>}{pendingQuestion.tep ? <AssistantAttachment tep={pendingQuestion.tep} /> : null}</div> : null}
          {waiting ? <p className="kieu-body-admin text-muted-foreground">Bé Thông đang trả lời…</p> : null}
          {error ? (
            <div className={`${chuTin} text-danger-ink`}>
              <p className="flex items-start gap-2">
                <AlertCircle aria-hidden="true" strokeWidth={1.8} className="mt-0.5 size-5 shrink-0" />
                <span className="min-w-0 flex-1">{error}</span>
              </p>
              {retryMessage ? <Button type="button" variant="secondary" size={bai === undefined ? "md" : "lg"} className="mt-2" onClick={() => void ask(retryMessage.prompt, retryMessage.question)}>Thử lại</Button> : null}
            </div>
          ) : null}
        </div>
        {attachment ? (
          <div className="mt-4 flex items-start gap-2">
            <div className="min-w-0 flex-1"><AssistantAttachment tep={attachment} preview /></div>
            <Button type="button" variant="ghost" size="md" aria-label="Bỏ tệp đính kèm" onClick={() => { revokeAttachment(attachment); setAttachment(null); }}><X aria-hidden="true" /></Button>
          </div>
        ) : null}
        <form
          className={`mt-4 flex items-end gap-2 ${mobile ? `sticky bottom-0 shrink-0 pt-4 ${bai === undefined ? "bg-background" : "bg-card"}` : ""}`}
          onSubmit={(event) => {
            event.preventDefault();
            void ask();
          }}
        >
          {staff ? null : <label className="inline-flex min-h-[var(--hnca-control-lg)] cursor-pointer items-center justify-center rounded-[var(--radius)] border px-3 text-primary">
            <span className="sr-only">Đính kèm tệp</span>
            <Paperclip aria-hidden="true" />
            <input aria-label="Đính kèm tệp" type="file" accept={ATTACHMENT_ACCEPT} className="sr-only" onChange={(event) => selectAttachment(event.currentTarget.files?.[0])} />
          </label>}
          {/* Ô tự giãn theo chữ, tối đa 4 dòng: lớp `after` chép chữ đang gõ để quyết chiều cao ô lưới, `textarea` nằm chồng lên. */}
          <div
            data-chu={input}
            className={`grid min-w-0 flex-1 grid-cols-1 after:invisible after:col-start-1 after:row-start-1 after:box-content after:max-h-[4lh] after:overflow-hidden after:border after:px-3 after:py-3 after:whitespace-pre-wrap after:[overflow-wrap:anywhere] after:content-[attr(data-chu)_'_'] ${bai === undefined ? "kieu-body-admin max-md:text-base" : "kieu-body"}`}
          >
            <textarea
              ref={field}
              rows={1}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                // Đang gõ dở tiếng Việt (bộ gõ còn ghép chữ) thì Enter thuộc về bộ gõ.
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                void ask();
              }}
              placeholder="Hỏi Bé Thông…"
              aria-label="Câu hỏi cho trợ lý"
              aria-invalid={quaDai || undefined}
              aria-describedby={quaDai ? idQuaDai : undefined}
              className="col-start-1 row-start-1 min-h-[var(--hnca-control-lg)] w-full resize-none self-stretch overflow-y-auto rounded-[var(--radius)] border border-border-control bg-background px-3 py-3"
            />
          </div>
          <Button type="submit" disabled={waiting || quaDai || historyState === "loading" || (input.trim() === "" && attachment === null)} aria-label="Gửi câu hỏi">
            <Send aria-hidden="true" />
          </Button>
        </form>
        {quaDai ? (
          <p id={idQuaDai} role="alert" className="mt-2 flex items-start gap-2 kieu-body text-danger-ink">
            <AlertCircle aria-hidden="true" strokeWidth={1.8} className="mt-0.5 size-5 shrink-0" />
            <span className="min-w-0 flex-1">Câu hỏi dài hơn {tran.toLocaleString("vi-VN")} ký tự, rút gọn lại để gửi.</span>
          </p>
        ) : null}
      </div>
    </>
  );
  return mobile ? (
    <section aria-label="Bé Thông" className={`flex h-full min-h-0 flex-col rounded-none border-0 p-4 shadow-none ${bai === undefined ? "bg-background" : "bg-card xl:p-5"}`}>
      {body}
    </section>
  ) : (
    <Card as="section" aria-label="Bé Thông" className="flex h-full min-h-0 flex-col overflow-hidden p-5">
      {body}
    </Card>
  );
}
