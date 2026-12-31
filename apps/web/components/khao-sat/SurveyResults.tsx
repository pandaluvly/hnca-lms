"use client";

/**
 * Thẻ "Khảo sát" trong màn lớp của staff: hàng số (đã nộp / sĩ số, NPS, hài lòng, muốn được liên hệ) kèm nút tải CSV,
 * đếm từng lựa chọn của mọi câu chọn (cả câu 10 tư vấn, câu 12 trích dẫn), hài lòng theo buổi, danh sách bài nộp mở ra
 * xem đủ câu trả lời, người muốn được liên hệ và đồng ý trích dẫn (admin rút được). Bài ẩn danh hiện "Ẩn danh" và không
 * có cột liên hệ/trích dẫn (API không bao giờ nối bài ẩn danh với lựa chọn liên hệ). Khoá chưa có khảo sát hiện trạng thái
 * trống, không phải màn lỗi.
 */

import { useEffect, useRef, useState } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/section-card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { ApiError, getKhaoSatResults, withdrawKhaoSatQuote } from "@/lib/api";
import { formatShortDate, formatTime } from "@/lib/format";
import type { KhaoSatResults, StaffCohortSession } from "@/lib/schemas";
import { laQuanTri } from "@/lib/roles";
import { useShellSession } from "@/lib/shell-session";
import { useAsync } from "@/lib/use-async";

const GIO_VN = "Asia/Ho_Chi_Minh";
const CHOICE_TYPES = new Set(["single_choice", "multiple_choice"]);
/** Câu 0 (cách gửi) đã thể hiện ở cột họ tên; câu 10/12 nằm ở cột liên hệ/trích dẫn. */
const KHONG_HIEN_TRONG_CAU_TRA_LOI = new Set([0, 100, 120]);

type Question = NonNullable<KhaoSatResults["questions"]>[number];
type Response = KhaoSatResults["responses"][number];
type Answer = Response["answers"][number];

/** Số câu hiển thị: `order_index` 1 là câu 1, còn lại `order_index / 10` (30 ⇒ câu 3). Cùng cách đánh số với CSV. */
function soCau(orderIndex: number): string {
  return String(orderIndex < 10 ? orderIndex : orderIndex / 10);
}

function motSoLe(value: number): string {
  return value.toFixed(1).replace(".", ",");
}

function valueText(value: unknown): string {
  if (Array.isArray(value)) return value.filter((v) => typeof v === "string").join(" · ");
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (value !== null && typeof value === "object") return Object.entries(value).map(([id, r]) => `Buổi #${id}: ${String(r)}`).join("; ");
  return "";
}

function answerText(answer: Answer | undefined): string {
  if (answer === undefined) return "";
  if (answer.number !== null) return String(Number(answer.number));
  const chosen = valueText(answer.value);
  if (answer.text === null) return chosen;
  return chosen === "" ? answer.text : `${chosen} — Khác: ${answer.text}`;
}

function snapshotLines(snapshot: unknown): string[] {
  if (snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)) return [];
  return Object.entries(snapshot).flatMap(([question, value]) => typeof value === "string" && value.trim() ? [`Câu ${question}: ${value}`] : []);
}

/** API trả `404 NOT_FOUND` khi khoá của lớp chưa có khảo sát: đó là trạng thái bình thường, bấm "Thử lại" không đổi được gì. */
const CHUA_CO_KHAO_SAT = "chua-co-khao-sat";

async function taiKetQua(cohortId: string): Promise<KhaoSatResults | typeof CHUA_CO_KHAO_SAT> {
  try {
    return await getKhaoSatResults(cohortId);
  } catch (error) {
    if (error instanceof ApiError && error.kind === "not_found" && error.code === "NOT_FOUND") return CHUA_CO_KHAO_SAT;
    throw error;
  }
}

export function SurveyResults({ cohortId, sessions }: { cohortId: string; sessions: StaffCohortSession[] }) {
  const session = useShellSession();
  const root = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const panel = root.current?.parentElement;
    if (!panel) return;
    const sync = () => setVisible(!panel.hidden);
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
    return () => observer.disconnect();
  }, []);
  const state = useAsync(`khao-sat-results:${cohortId}:${visible}`, () => visible ? taiKetQua(cohortId) : Promise.resolve(null));
  if (!visible) return <div ref={root} />;
  if (state.status === "loading") return <div ref={root}><LoadingState /></div>;
  if (state.status === "error") return <div ref={root}><ErrorState message={state.forbidden ? "Tài khoản này không có quyền xem kết quả khảo sát của lớp." : state.message} onRetry={state.forbidden ? undefined : state.reload} /></div>;
  const result = state.data;
  if (result === null) return <div ref={root} />;
  if (result === CHUA_CO_KHAO_SAT) return (
    <div ref={root}>
      <SectionCard title="Kết quả khảo sát cuối khoá">
        <EmptyState title="Lớp này chưa có khảo sát" description="Hiện chỉ khoá Cơ bản có khảo sát cuối khoá." />
      </SectionCard>
    </div>
  );
  const questions = result.questions ?? [];
  return (
    <div ref={root}>
      <section className="mt-4 flex flex-col gap-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="kieu-title-sm">Kết quả khảo sát cuối khoá</h2>
          <ButtonLink variant="secondary" size="sm" href={`/v1/cohorts/${encodeURIComponent(cohortId)}/khao-sat/ket-qua.csv`}>
            Tải CSV (Excel)
          </ButtonLink>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Metric label="Đã nộp" value={result.enrolled_count === undefined ? String(result.count) : `${result.count}/${result.enrolled_count}`} />
          <Metric label="NPS" value={result.nps === null ? "Chưa có" : `${result.nps > 0 ? "+" : ""}${result.nps}`} />
          <Metric label="Hài lòng trung bình" value={result.mean_rating === null ? "Chưa có" : `${motSoLe(result.mean_rating)}/5`} />
          <Metric label="Muốn được liên hệ" value={String(result.contacts.length)} />
        </div>
        <OptionCounts counts={result.option_counts} questions={questions} />
        <MeanPerSession values={result.mean_per_session} sessions={sessions} />
        <Submissions responses={result.responses} questions={questions} />
        <ContactList contacts={result.contacts} />
        <QuoteConsents cohortId={cohortId} consents={result.quote_consents} canWithdraw={laQuanTri(session.me?.roles ?? [])} reload={state.reload} />
      </section>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="rounded-[var(--radius)] border p-3"><p className="kieu-caption text-muted-foreground">{label}</p><p className="mt-1 kieu-title-sm tabular-nums">{value}</p></div>;
}

function MeanPerSession({ values, sessions }: { values: KhaoSatResults["mean_per_session"]; sessions: StaffCohortSession[] }) {
  const byId = new Map(sessions.map((session) => [String(session.id), session]));
  const entries = Object.entries(values).sort(([first], [second]) => (byId.get(first)?.lesson.order_index ?? Number.MAX_SAFE_INTEGER) - (byId.get(second)?.lesson.order_index ?? Number.MAX_SAFE_INTEGER));
  if (entries.length === 0) return null;
  return <section><h3 className="kieu-title-sm font-medium">Hài lòng theo buổi</h3><ul className="mt-2 space-y-2 kieu-body-admin">{entries.map(([sessionId, mean]) => {
    const session = byId.get(sessionId);
    const label = session === undefined ? `Buổi ${sessionId}` : `Buổi ${session.lesson.order_index}: ${session.lesson.title}`;
    return <li key={sessionId}>{label}: {mean.toFixed(1)}</li>;
  })}</ul></section>;
}

/** Mỗi câu chọn một khối, lựa chọn xếp theo số người chọn giảm dần, thanh ngang tỉ lệ với lựa chọn nhiều nhất. */
function OptionCounts({ counts, questions }: { counts: KhaoSatResults["option_counts"]; questions: Question[] }) {
  const labelOf = new Map(questions.map((q) => [String(q.order_index), q.label]));
  const choiceOrders = questions.filter((q) => CHOICE_TYPES.has(q.question_type) && q.order_index !== 0).map((q) => String(q.order_index));
  const orders = [...new Set([...choiceOrders, ...Object.keys(counts)])].filter((order) => Object.keys(counts[order] ?? {}).length > 0).sort((a, b) => Number(a) - Number(b));
  return (
    <section>
      <h3 className="kieu-title-sm font-medium">Đếm từng lựa chọn</h3>
      {orders.length === 0 ? <p className="mt-2 kieu-body-admin text-muted-foreground">Chưa có dữ liệu.</p> : (
        <div className="mt-2 grid gap-4 lg:grid-cols-2">
          {orders.map((order) => {
            const options = Object.entries(counts[order] ?? {}).sort(([, a], [, b]) => b - a);
            const max = Math.max(...options.map(([, n]) => n));
            const label = labelOf.get(order);
            return (
              <div key={order} className="rounded-[var(--radius)] border p-3">
                <p className="kieu-body-admin font-medium">Câu {soCau(Number(order))}{label ? `. ${label}` : ""}</p>
                <ul className="mt-2 space-y-2 kieu-body-admin">
                  {options.map(([option, n]) => (
                    <li key={option}>
                      <div className="flex justify-between gap-3"><span>{option}</span><span className="tabular-nums font-medium">{n}</span></div>
                      <div className="mt-1 h-1.5 rounded-full bg-muted" aria-hidden="true"><div className="h-1.5 rounded-full bg-primary" style={{ width: `${Math.round((n / max) * 100)}%` }} /></div>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function Submissions({ responses, questions }: { responses: KhaoSatResults["responses"]; questions: Question[] }) {
  const shown = questions.filter((q) => !KHONG_HIEN_TRONG_CAU_TRA_LOI.has(q.order_index));
  return (
    <section>
      <h3 className="kieu-title-sm font-medium">Bài nộp ({responses.length})</h3>
      {responses.length === 0 ? <p className="mt-2 kieu-body-admin text-muted-foreground">Chưa có bài nộp.</p> : (
        <ul className="mt-2 flex flex-col gap-2">
          {responses.map((response, index) => <Submission key={response.id ?? `an-danh-${index}`} response={response} questions={shown} />)}
        </ul>
      )}
    </section>
  );
}

function Submission({ response, questions }: { response: Response; questions: Question[] }) {
  const byOrder = new Map(response.answers.map((answer) => [answer.order_index, answer]));
  const when = response.submitted_at ? `${formatShortDate(response.submitted_at, GIO_VN)} ${formatTime(response.submitted_at, GIO_VN)}` : "—";
  const name = response.anonymous ? "Ẩn danh" : response.name ?? "Không có tên";
  const lienHe = response.lien_he;
  const trichDan = lienHe === undefined ? "—" : lienHe.trich_dan_rut ? "Đã rút" : lienHe.trich_dan ?? "—";
  // Câu không có trong `questions` (API cũ) vẫn hiện theo số câu.
  const rows = questions.length > 0
    ? questions.map((q) => ({ key: q.order_index, label: `Câu ${soCau(q.order_index)}. ${q.label}`, text: answerText(byOrder.get(q.order_index)) }))
    : response.answers.filter((a) => !KHONG_HIEN_TRONG_CAU_TRA_LOI.has(a.order_index)).map((a) => ({ key: a.order_index, label: `Câu ${soCau(a.order_index)}`, text: answerText(a) }));
  return (
    <li className="rounded-[var(--radius)] border">
      <details>
        <summary className="grid min-h-11 cursor-pointer grid-cols-2 gap-x-4 gap-y-1 p-3 kieu-body-admin sm:grid-cols-[8rem_1fr_4rem_5rem_1fr_1fr]">
          <span className="tabular-nums text-muted-foreground">{when}</span>
          <span className="font-medium">{name}</span>
          <span>NPS {answerText(byOrder.get(1)) || "—"}</span>
          <span>Hài lòng {answerText(byOrder.get(20)) || "—"}</span>
          <span className="text-muted-foreground">Liên hệ: {lienHe?.tu_van ?? "—"}</span>
          <span className="text-muted-foreground">Trích dẫn: {trichDan}</span>
        </summary>
        <dl className="flex flex-col gap-3 border-t p-3 kieu-body-admin">
          {rows.map((row) => (
            <div key={row.key}>
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="mt-1 whitespace-pre-wrap">{row.text || "—"}</dd>
            </div>
          ))}
        </dl>
      </details>
    </li>
  );
}

function ContactList({ contacts }: { contacts: KhaoSatResults["contacts"] }) {
  return <section><h3 className="kieu-title-sm font-medium">Người muốn được liên hệ</h3>{contacts.length === 0 ? <p className="mt-2 kieu-body-admin text-muted-foreground">Chưa có yêu cầu liên hệ.</p> : <ul className="mt-2 space-y-3">{contacts.map((contact) => <li key={contact.id} className="rounded border p-3 kieu-body-admin"><p className="font-medium">{contact.name ?? "Không có tên"}</p>{contact.tu_van ? <p className="mt-1">Học tiếp/tư vấn: {contact.tu_van}</p> : null}</li>)}</ul>}</section>;
}

function QuoteConsents({ cohortId, consents, canWithdraw, reload }: { cohortId: string; consents: KhaoSatResults["quote_consents"]; canWithdraw: boolean; reload: () => void }) {
  const [pending, setPending] = useState<string | null>(null);
  return <section><h3 className="kieu-title-sm font-medium">Đồng ý trích dẫn</h3>{consents.length === 0 ? <p className="mt-2 kieu-body-admin text-muted-foreground">Chưa có đồng ý trích dẫn.</p> : <ul className="mt-2 space-y-3">{consents.map((consent) => <li key={consent.id} className="rounded border p-3 kieu-body-admin"><p className="font-medium">{consent.name ?? "Không có tên"}</p>{consent.trich_dan ? <p className="mt-1">Cách ghi tên: {consent.trich_dan}</p> : null}{snapshotLines(consent.trich_dan_snapshot).map((line) => <p key={line} className="mt-1 whitespace-pre-wrap text-muted-foreground">{line}</p>)}{consent.rut_at ? <p className="mt-1 text-muted-foreground">Đã rút đồng ý trích dẫn.</p> : canWithdraw ? <Button className="mt-2" variant="secondary" disabled={pending === consent.id} onClick={async () => { setPending(consent.id); try { await withdrawKhaoSatQuote(cohortId, consent.id); reload(); } finally { setPending(null); } }}>{pending === consent.id ? "Đang rút…" : "Rút đồng ý trích dẫn"}</Button> : null}</li>)}</ul>}</section>;
}
