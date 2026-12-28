"use client";

import { useState } from "react";
import { Check, Copy, Sparkles } from "lucide-react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError, aiDocGiup } from "@/lib/api";
import type { AiDocGiupResult } from "@/lib/schemas";
import { toneClass, type Tone } from "@/lib/status";

const AI_DOC_GIUP_TITLE = "AI đọc giúp — chỉ để tham khảo, không phải kết quả chấm";

const NHAN_XET: Record<AiDocGiupResult["doi_chieu_de"][number]["nhan_xet"], { label: string; tone: Tone }> = {
  co: { label: "Có", tone: "success" },
  thieu: { label: "Thiếu", tone: "danger" },
  chua_ro: { label: "Chưa rõ", tone: "neutral" },
};

/** Câu báo lỗi theo `error.code` của `POST /v1/submissions/:id/ai-doc-giup`. */
function aiDocGiupErrorText(error: unknown): string {
  if (!(error instanceof ApiError)) return "AI chưa đọc được bài, thử lại sau.";
  switch (error.code) {
    case "ASSISTANT_USER_DAILY_LIMIT":
      return "Hôm nay anh/chị đã dùng hết lượt trợ lý AI (tính chung với Bé Thông). Mai thử lại nhé.";
    case "AI_DOC_GIUP_SUBMISSION_DAILY_LIMIT":
      return "Bài này đã được AI đọc 3 lần hôm nay. Mai thử lại nhé.";
    case "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED":
      return "Trợ lý AI tạm nghỉ tới hết hôm nay. Anh/chị vẫn chấm bài bình thường.";
    case "AI_DOC_GIUP_UNREADABLE":
      return "AI không đọc được bài này. Anh/chị vẫn chấm bài bình thường.";
    case "SUBMISSION_ALREADY_REVIEWED":
      return "Bài này đã được chấm, AI không đọc nữa.";
  }
  if (error.kind === "unauthorized") return "Phiên đăng nhập đã hết. Tải lại trang để đăng nhập.";
  if (error.kind === "forbidden" || error.kind === "not_found") return "Anh/chị không dùng được AI đọc giúp cho bài này.";
  return "AI chưa đọc được bài, thử lại sau.";
}

function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("done");
    } catch {
      setState("failed");
    }
  }
  return (
    <span className="flex shrink-0 items-center gap-1">
      <Button variant="ghost" size="sm" onClick={copy} aria-label={`Chép: ${text}`}>
        {state === "done" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        Chép
      </Button>
      {state !== "idle" ? <span role="status" className="kieu-caption text-muted-foreground">{state === "done" ? "Đã chép" : "Chưa chép được"}</span> : null}
    </span>
  );
}

function Items({ title, items }: { title: string; items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <section className="mt-4">
      <h3 className="kieu-than-strong">{title}</h3>
      <ul className="mt-1 space-y-1">
        {items.map((item, index) => (
          <li key={`${index}-${item}`} className="flex items-start justify-between gap-2 kieu-than">
            <span className="min-w-0 break-words py-2">{item}</span>
            <CopyButton text={item} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Khung "AI đọc giúp" cạnh form chấm (`.ai/DC-ai-ho-tro-kiem-bai.md` §3). Chỉ nhận `submissionId`:
 * không có prop nào chạm state của form chấm, nên bản soi không tự điền điểm, kết quả hay nhận xét.
 * Giảng viên muốn dùng ý nào thì bấm "Chép" rồi tự dán.
 */
export function AiDocGiupPanel({ submissionId }: { submissionId: string }) {
  const [state, setState] = useState<{ kind: "idle" } | { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; data: AiDocGiupResult }>({ kind: "idle" });

  async function read() {
    setState({ kind: "loading" });
    try {
      setState({ kind: "ready", data: await aiDocGiup(submissionId) });
    } catch (error) {
      setState({ kind: "error", message: aiDocGiupErrorText(error) });
    }
  }

  const loading = state.kind === "loading";
  return (
    <section aria-labelledby="ai-doc-giup-title" aria-busy={loading || undefined} className="rounded-[var(--radius)] border bg-card p-4">
      <h2 id="ai-doc-giup-title" className="flex items-start gap-2 kieu-title-sm">
        <span className="flex h-[1lh] shrink-0 items-center"><Sparkles className="size-4" aria-hidden="true" /></span>
        <span>{AI_DOC_GIUP_TITLE}</span>
      </h2>
      {state.kind === "idle" ? <p className="mt-2 kieu-body-admin text-muted-foreground">AI tóm tắt bài và đối chiếu với đề. AI không chấm điểm; anh/chị quyết định kết quả.</p> : null}
      <Button variant="secondary" className="mt-3" onClick={read} loading={loading} loadingText="AI đang đọc bài…">
        {state.kind === "ready" ? "Đọc lại" : "AI đọc giúp"}
      </Button>
      {state.kind === "error" ? <InlineAlert tone="danger" className="mt-3">{state.message}</InlineAlert> : null}
      {state.kind === "ready" ? (
        <div className="mt-2">
          <Items title="Tóm tắt" items={[state.data.tom_tat]} />
          {state.data.doi_chieu_de.length > 0 ? (
            <section className="mt-4">
              <h3 className="kieu-than-strong">Đối chiếu với đề</h3>
              <ul className="mt-1 space-y-2">
                {state.data.doi_chieu_de.map((row, index) => {
                  const nhanXet = NHAN_XET[row.nhan_xet];
                  return (
                    <li key={`${index}-${row.yeu_cau}`} className="flex items-start justify-between gap-2 kieu-than">
                      <span className="min-w-0 break-words py-2">
                        <span className={`mr-2 inline-flex rounded-[var(--radius-pill)] px-2 py-0.5 kieu-caption font-medium ${toneClass[nhanXet.tone]}`}>{nhanXet.label}</span>
                        {row.yeu_cau}
                        {row.dan_chung ? <span className="mt-1 block kieu-body-admin text-muted-foreground">{row.dan_chung}</span> : null}
                      </span>
                      <CopyButton text={`${row.yeu_cau} — ${nhanXet.label}${row.dan_chung ? `: ${row.dan_chung}` : ""}`} />
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
          <Items title="Điểm mạnh" items={state.data.diem_manh} />
          <Items title="Cần xem lại" items={state.data.can_xem_lai} />
          <Items title="Ý gợi ý cho nhận xét" items={state.data.goi_y_nhan_xet} />
          <Items title="Cảnh báo" items={state.data.canh_bao} />
        </div>
      ) : null}
    </section>
  );
}
