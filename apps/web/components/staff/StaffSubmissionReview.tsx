"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FormattedText } from "@/components/ui/formatted-text";
import { Input, Textarea } from "@/components/ui/input";
import { AiDocGiupPanel } from "@/components/staff/AiDocGiupPanel";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { ApiError, getStaffSubmission, reviewSubmission } from "@/lib/api";
import { formatFullDate, formatTime, GIO_VIET_NAM } from "@/lib/format";
import { getStaffSubmissionQueue } from "@/lib/staff-submission-queue";
import { useAsync } from "@/lib/use-async";
import { KHUNG_MOT_COT, KHUNG_MOT_COT_XL } from "@/lib/page-width";

const DA_CHAM = "Đã chấm bài.";
const VUA_DUOC_CHAM = "Bài này vừa được chấm.";

function safeExternalUrl(value: string | null): URL | null {
  if (value === null) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

export function StaffSubmissionReview({ submissionId }: { submissionId: string }) {
  const router = useRouter();
  const state = useAsync(`staff-submission:${submissionId}`, () => getStaffSubmission(submissionId));
  const [status, setStatus] = useState<"passed" | "needs_revision" | null>(null);
  const [score, setScore] = useState("");
  const [feedbackText, setFeedbackText] = useState("");
  const [statusError, setStatusError] = useState<string | null>(null);
  const [scoreError, setScoreError] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [submitForbidden, setSubmitForbidden] = useState(false);
  const [nextSubmissionId, setNextSubmissionId] = useState<string | null>(null);
  const statusInputRef = useRef<HTMLFieldSetElement>(null);
  const scoreInputRef = useRef<HTMLInputElement>(null);
  const feedbackInputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [router, state]);

  if (state.status === "loading") return <main className={`${KHUNG_MOT_COT} py-4`}><LoadingState /></main>;
  if (state.status === "error") {
    if (state.forbidden || submitForbidden) return <main className={`${KHUNG_MOT_COT} py-4`}><ForbiddenState message="Anh/chị không có quyền chấm bài này." /></main>;
    return <main className={`${KHUNG_MOT_COT} py-4`}><ErrorState message="Không tải được bài nộp. Vui lòng thử lại." onRetry={state.reload} /></main>;
  }
  if (submitForbidden) return <main className={`${KHUNG_MOT_COT} py-4`}><ForbiddenState message="Anh/chị không có quyền chấm bài này." /></main>;

  const detail = state.data;
  const externalUrl = safeExternalUrl(detail.external_url);
  const maxScore = Number(detail.assignment.max_score);
  const formattedMaxScore = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 }).format(maxScore);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaveMessage(null);
    setNextSubmissionId(null);
    const trimmedFeedback = feedbackText.trim();
    const normalizedScore = score.trim();
    const validScore = normalizedScore === "" || (/^\d+(?:\.\d{1,2})?$/.test(normalizedScore) && Number(normalizedScore) >= 0 && Number(normalizedScore) <= maxScore);
    const nextStatusError = status === null ? "Chọn Đạt hoặc Cần nộp lại" : null;
    const nextFeedbackError = trimmedFeedback.length === 0 ? "Nhận xét là bắt buộc." : trimmedFeedback.length > 5000 ? "Nhận xét tối đa 5000 ký tự." : null;
    const nextScoreError = validScore ? null : `Điểm không được lớn hơn ${formattedMaxScore}.`;
    setStatusError(nextStatusError);
    setFeedbackError(nextFeedbackError);
    setScoreError(nextScoreError);
    if (nextStatusError !== null) statusInputRef.current?.focus();
    else if (nextScoreError !== null) scoreInputRef.current?.focus();
    else if (nextFeedbackError !== null) feedbackInputRef.current?.focus();
    if (nextStatusError !== null || nextFeedbackError !== null || nextScoreError !== null || status === null) return;
    setSaving(true);
    try {
      await reviewSubmission(detail.id, { status, feedbackText: trimmedFeedback, ...(normalizedScore === "" ? {} : { score: normalizedScore }) });
      setSaveMessage(DA_CHAM);
      try {
        const queue = await getStaffSubmissionQueue();
        setNextSubmissionId(queue.items.find((item) => item.submission.id !== detail.id)?.submission.id ?? null);
      } catch {
        setNextSubmissionId(null);
      }
    } catch (error) {
      if (error instanceof ApiError && error.kind === "forbidden") setSubmitForbidden(true);
      else if (error instanceof ApiError && error.code === "SUBMISSION_ALREADY_REVIEWED") {
        setSaveMessage(VUA_DUOC_CHAM);
        state.reload();
      } else setSaveMessage("Chưa lưu được, thử lại.");
    } finally { setSaving(false); }
  }

  return (
    <ReadyMain className={`${KHUNG_MOT_COT} py-4 pb-10${detail.can_review ? ` ${KHUNG_MOT_COT_XL}` : ""}`}>
      {/* Có quyền chấm: khung "AI đọc giúp" nằm cạnh bài và form ở màn rộng, dưới form ở màn hẹp. */}
      <div className={detail.can_review ? "xl:grid xl:grid-cols-[minmax(0,768px)_minmax(0,1fr)] xl:items-start xl:gap-6" : undefined}>
      <div className="flex min-w-0 flex-col gap-5">
      <PageHeader back={{ href: "/giang-vien/bai-can-cham", label: "Bài cần chấm" }} eyebrow={`${detail.student.ho_ten} · ${detail.cohort.code}`} title={detail.assignment.title} titleClassName="break-words" />
      <SectionCard title="Đề bài"><FormattedText text={detail.assignment.prompt_markdown} /></SectionCard>
      <SectionCard title="Bài nộp">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 kieu-body-admin">
          <dt className="text-muted-foreground">Nộp lúc</dt>
          <dd className="tabular-nums">{`${formatTime(detail.submitted_at, GIO_VIET_NAM)} · ${formatFullDate(detail.submitted_at, GIO_VIET_NAM)} (giờ Việt Nam)`}</dd>
          <dt className="text-muted-foreground">Lần nộp</dt>
          <dd className="tabular-nums">{`Lần ${detail.attempt_no}/${detail.assignment.max_attempts}`}</dd>
          <dt className="text-muted-foreground">Hạn nộp</dt>
          <dd className={detail.is_late ? "font-medium text-warning-ink" : undefined}>{detail.is_late ? "Nộp muộn" : "Đúng hạn"}</dd>
        </dl>
        {detail.submission_text !== null ? <p className="mt-2 whitespace-pre-wrap kieu-than">{detail.submission_text}</p> : null}
        {externalUrl !== null ? <div className="mt-3"><p className="kieu-body-admin text-muted-foreground">Bài nộp ngoài · <span className="font-medium text-foreground">{externalUrl.hostname}</span></p><a className="inline-flex min-h-11 items-center break-all kieu-than font-medium text-primary underline" href={externalUrl.href} target="_blank" rel="noopener noreferrer">{externalUrl.href}</a></div> : null}
        {externalUrl !== null && detail.link_access_unverified ? <p className="mt-1 kieu-body-admin text-muted-foreground">Link chưa kiểm được quyền truy cập</p> : null}
        {detail.files.length > 0 ? <ul className="mt-3 space-y-2">{detail.files.map((file) => <li key={file.download_url}><a className="inline-flex min-h-11 items-center kieu-than font-medium text-primary underline" href={file.download_url}>{file.file_name}</a></li>)}</ul> : null}
      </SectionCard>
      {detail.history.length > 0 ? <SectionCard title="Lịch sử nộp bài"><ul className="space-y-2">{detail.history.map((item) => <li key={item.id} className="rounded-[var(--radius)] border p-3"><p className="font-medium">Lần nộp {item.attempt_no}</p>{item.review !== null ? <p className="mt-1 kieu-than text-muted-foreground">{item.review.reviewer_ho_ten}: {item.review.feedback_text}</p> : null}</li>)}</ul></SectionCard> : null}
      {detail.can_review ? <SectionCard title="Chấm bài"><form onSubmit={submit}>
        <fieldset ref={statusInputRef} tabIndex={-1} aria-describedby={statusError === null ? undefined : "status-error"} aria-invalid={statusError !== null || undefined} className="grid grid-cols-2 gap-3"><legend className="sr-only">Kết quả</legend><label className="cursor-pointer"><input type="radio" name="review-status" value="passed" checked={status === "passed"} onChange={() => { setStatus("passed"); setStatusError(null); }} className="peer sr-only" /><span className="flex min-h-11 items-center justify-center rounded-[var(--radius)] border bg-card px-3 kieu-than font-medium peer-checked:border-primary peer-checked:bg-accent peer-checked:text-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring">Đạt</span></label><label className="cursor-pointer"><input type="radio" name="review-status" value="needs_revision" checked={status === "needs_revision"} onChange={() => { setStatus("needs_revision"); setStatusError(null); }} className="peer sr-only" /><span className="flex min-h-11 items-center justify-center rounded-[var(--radius)] border bg-card px-3 kieu-than font-medium peer-checked:border-primary peer-checked:bg-accent peer-checked:text-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring">Cần nộp lại</span></label></fieldset>
        {statusError !== null ? <p id="status-error" role="alert" className="mt-1 kieu-body-admin text-danger-ink">{statusError}</p> : null}
        <Input
          ref={scoreInputRef}
          id="score"
          label={`Điểm (tối đa ${formattedMaxScore})`}
          error={scoreError}
          value={score}
          onChange={(event) => setScore(event.target.value)}
          inputMode="decimal"
          className="mt-4"
        />
        <Textarea
          ref={feedbackInputRef}
          id="feedback"
          label="Nhận xét"
          error={feedbackError}
          value={feedbackText}
          onChange={(event) => setFeedbackText(event.target.value)}
          maxLength={5000}
          className="mt-4"
          controlClassName="min-h-28"
        />
        <Button type="submit" loading={saving} loadingText="Đang lưu…" className="mt-4">Lưu đánh giá</Button>
        {saveMessage !== null ? <InlineAlert tone={saveMessage === DA_CHAM ? "success" : saveMessage === VUA_DUOC_CHAM ? "warning" : "danger"} className="mt-3">{saveMessage}</InlineAlert> : null}
        {saveMessage === DA_CHAM ? nextSubmissionId === null ? <Link href="/giang-vien/bai-can-cham" className="mt-3 inline-flex min-h-11 items-center kieu-than font-medium text-primary underline">Về danh sách bài cần chấm</Link> : <Link href={`/giang-vien/bai-nop/${encodeURIComponent(nextSubmissionId)}`} className="mt-3 inline-flex min-h-11 items-center kieu-than font-medium text-primary underline">Bài tiếp theo</Link> : null}
      </form></SectionCard> : null}
      </div>
      {detail.can_review ? <aside className="mt-5 xl:sticky xl:top-4 xl:mt-0"><AiDocGiupPanel submissionId={detail.id} /></aside> : null}
      </div>
    </ReadyMain>
  );
}
