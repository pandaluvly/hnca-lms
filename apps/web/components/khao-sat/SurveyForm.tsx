"use client";

import { EMAIL_LIEN_HE, SDT_LIEN_HE_HIEN_THI } from "@/lib/lien-he";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox, Radio, RadioGroup } from "@/components/ui/choice";
import { Input, Textarea } from "@/components/ui/input";
import type { KhaoSat, KhaoSatQuestion } from "@/lib/schemas";
import type { SubmitKhaoSatBody } from "@/lib/api";

type AnswerValue = string | number | string[] | Record<string, number>;
type Answers = Record<string, AnswerValue | undefined>;
type OtherText = Record<string, string>;

const NO_NEXT = "Chưa có nhu cầu học tiếp";
const CONTACT_NOTE = <>Nếu anh/chị chọn một phương án bắt đầu bằng "Có", đội ngũ sẽ dùng họ tên và email của tài khoản để liên hệ về nhu cầu học tiếp, kể cả khi anh/chị chọn "Không kèm tên" ở trên. Các câu góp ý còn lại vẫn không kèm tên, trừ phần anh/chị đồng ý cho trích dẫn ở câu cuối. Anh/chị có thể rút lại sự đồng ý bất cứ lúc nào qua support@hungnghiepcungai.com. Xem <a href="/chinh-sach-quyen-rieng-tu" className="underline">Chính sách quyền riêng tư</a>.</>;
const QUOTE_NOTE = `Nếu đồng ý, đội ngũ sẽ thấy họ tên của anh/chị cạnh phần cảm nhận và bài học được trích, kể cả khi anh/chị chọn "Không kèm tên" ở trên. Đội ngũ có thể rút gọn câu chữ nhưng không làm thay đổi ý nghĩa. Anh/chị có thể rút lại sự đồng ý bất cứ lúc nào qua ${EMAIL_LIEN_HE}${SDT_LIEN_HE_HIEN_THI === null ? "" : ` hoặc Zalo ${SDT_LIEN_HE_HIEN_THI}`}; nội dung sẽ được gỡ trong vòng 7 ngày.`;
const EXCLUSIVE = "Chưa hoàn thành kết quả nào (loại trừ các mục khác)";

function options(question: KhaoSatQuestion): string[] {
  return Array.isArray(question.options) && question.options.every((option) => typeof option === "string")
    ? question.options as string[]
    : [];
}

function hasOther(value: string | string[]): boolean {
  return (Array.isArray(value) ? value : [value]).some((option) => /^(kết quả|chủ đề|cách) khác\b/i.test(option));
}

function hasOtherAnswer(value: AnswerValue): boolean {
  return (typeof value === "string" || Array.isArray(value)) && hasOther(value);
}

function isFilled(value: AnswerValue | undefined): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "number") return true;
  return value !== undefined && Object.keys(value).length > 0;
}

export function SurveyForm({
  survey,
  onSubmit,
}: {
  survey: KhaoSat;
  onSubmit: (body: SubmitKhaoSatBody) => Promise<void>;
}) {
  const [answers, setAnswers] = useState<Answers>({});
  const [otherText, setOtherText] = useState<OtherText>({});
  const [tuVan, setTuVan] = useState<string | null>(null);
  const [trichDan, setTrichDan] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const summaryRef = useRef<HTMLDivElement>(null);
  const byOrder = useMemo(() => new Map(survey.questions.map((question) => [question.order_index, question])), [survey.questions]);
  const q = (order: number) => byOrder.get(order);
  const nameQuestion = q(0);
  const q8 = q(80);
  const q4 = q(40);
  const q5 = q(50);
  const quoteVisible = isFilled(q4 === undefined ? undefined : answers[q4.id]) || isFilled(q5 === undefined ? undefined : answers[q5.id]);
  const q9Visible = q8 === undefined || answers[q8.id] !== NO_NEXT;

  function setAnswer(questionId: string, value: AnswerValue): void {
    setAnswers((current) => ({ ...current, [questionId]: value }));
    if (!hasOtherAnswer(value)) {
      setOtherText((current) => {
        if (current[questionId] === undefined) return current;
        const { [questionId]: _removed, ...remaining } = current;
        return remaining;
      });
    }
  }

  function setMultiple(question: KhaoSatQuestion, option: string, checked: boolean): void {
    const current = Array.isArray(answers[question.id]) ? answers[question.id] as string[] : [];
    const next = option === EXCLUSIVE
      ? checked ? [option] : []
      : checked ? [...current.filter((value) => value !== EXCLUSIVE), option] : current.filter((value) => value !== option);
    setAnswer(question.id, next);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const nextErrors: string[] = [];
    const nameChoice = nameQuestion === undefined ? undefined : answers[nameQuestion.id];
    if (nameChoice !== "Kèm họ tên" && nameChoice !== "Không kèm tên") nextErrors.push("Anh/chị cần chọn cách gửi góp ý.");
    for (const question of survey.questions) {
      if ([0, 100, 120].includes(question.order_index)) continue;
      if (question.order_index === 90 && !q9Visible) continue;
      const value = answers[question.id];
      if (question.required && !isFilled(value)) nextErrors.push(`Anh/chị cần trả lời: ${question.label}`);
      if (value !== undefined && (typeof value === "string" || Array.isArray(value)) && hasOther(value) && !otherText[question.id]?.trim()) {
        nextErrors.push(`Anh/chị cần ghi rõ nội dung khác ở: ${question.label}`);
      }
    }
    if (nextErrors.length > 0 || (nameChoice !== "Kèm họ tên" && nameChoice !== "Không kèm tên")) {
      setErrors(nextErrors);
      queueMicrotask(() => summaryRef.current?.focus());
      return;
    }
    const payloadAnswers = survey.questions
      .filter((question) => ![100, 120].includes(question.order_index) && !(question.order_index === 90 && !q9Visible))
      .flatMap((question) => {
        const value = answers[question.id];
        if (value === undefined) return [];
        const other = hasOtherAnswer(value) ? otherText[question.id]?.trim() : undefined;
        return [{ questionId: question.id, value, ...(other ? { otherText: other } : {}) }];
      });
    setErrors([]);
    setPending(true);
    try {
      await onSubmit({
        nameChoice,
        answers: payloadAnswers,
        ...(tuVan === null ? {} : { tuVan }),
        ...(trichDan === null ? {} : { trichDan }),
      });
    } catch (error) {
      setErrors([error instanceof Error ? error.message : "Không gửi được góp ý. Anh/chị hãy thử lại."]);
      queueMicrotask(() => summaryRef.current?.focus());
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-5 space-y-6" noValidate>
      {errors.length > 0 ? (
        <InlineAlert ref={summaryRef} tabIndex={-1} tone="danger" title="Anh/chị xem lại các mục sau:">
          <ul className="mt-1 list-disc pl-5">{errors.map((error) => <li key={error}>{error}</li>)}</ul>
        </InlineAlert>
      ) : null}
      {survey.questions.map((question) => {
        if ([100, 120].includes(question.order_index)) return null;
        if (question.order_index === 90 && !q9Visible) return null;
        const value = answers[question.id];
        const title = <>{question.label}{question.required ? <span aria-hidden="true"> *</span> : null}</>;
        const label = <legend className="kieu-title-sm font-medium">{title}</legend>;
        if (question.question_type === "long_text" || question.question_type === "short_text") {
          return <Textarea key={question.id} label={title} name={`question-${question.id}`} value={typeof value === "string" ? value : ""} onChange={(event) => setAnswer(question.id, event.target.value)} controlClassName="min-h-28" />;
        }
        if (question.question_type === "rating_5_per_session") {
          const ratings = typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, number> : {};
          return <fieldset key={question.id}>{label}<div className="mt-3 space-y-3">{survey.sessions.map((session, index) => <div key={session.id} className="rounded-[var(--radius)] border p-3"><p className="kieu-body-admin">Buổi {index + 1}</p><div className="mt-2 flex gap-2" role="group" aria-label={`Đánh giá buổi ${index + 1}`}>{[1, 2, 3, 4, 5].map((rating) => <label key={rating} className={scaleOptionClass(ratings[session.id] === rating)}><input type="radio" name={`session-${session.id}`} checked={ratings[session.id] === rating} onChange={() => setAnswer(question.id, { ...ratings, [session.id]: rating })} className="sr-only" /><span>{rating}</span></label>)}</div></div>)}</div></fieldset>;
        }
        if (question.question_type === "multiple_choice") {
          const selected = Array.isArray(value) ? value : [];
          return <RadioGroup key={question.id} legend={title}>{options(question).map((option) => <Checkbox key={option} label={option} checked={selected.includes(option)} onChange={(event) => setMultiple(question, option, event.target.checked)} />)}{hasOther(selected) ? <Input label={`Nội dung khác: ${question.label}`} value={otherText[question.id] ?? ""} onChange={(event) => setOtherText((current) => ({ ...current, [question.id]: event.target.value }))} className="mt-2" /> : null}</RadioGroup>;
        }
        const numeric = question.question_type === "nps_10" ? Array.from({ length: 11 }, (_, index) => index) : question.question_type === "rating_5" ? [1, 2, 3, 4, 5] : null;
        if (numeric !== null) {
          return <fieldset key={question.id}>{label}<div className="mt-3 flex flex-wrap gap-2">{numeric.map((option) => <label key={option} className={scaleOptionClass(value === option)}><input type="radio" name={`question-${question.id}`} value={option} checked={value === option} onChange={() => setAnswer(question.id, option)} className="sr-only" /><span>{option}</span></label>)}</div></fieldset>;
        }
        return <RadioGroup key={question.id} legend={title}>{options(question).map((option) => <Radio key={option} name={`question-${question.id}`} value={option} label={option} checked={value === option} onChange={() => setAnswer(question.id, option)} />)}{typeof value === "string" && hasOther(value) ? <Input label={`Nội dung khác: ${question.label}`} value={otherText[question.id] ?? ""} onChange={(event) => setOtherText((current) => ({ ...current, [question.id]: event.target.value }))} className="mt-2" /> : null}</RadioGroup>;
      })}
      {q(100) ? <ContactChoice question={q(100)!} value={tuVan} setValue={setTuVan} note={CONTACT_NOTE} /> : null}
      {quoteVisible && q(120) ? <ContactChoice question={q(120)!} value={trichDan} setValue={setTrichDan} note={QUOTE_NOTE} /> : null}
      <Button type="submit" size="lg" className="sm:w-auto" loading={pending} loadingText="Đang gửi góp ý…">Gửi góp ý</Button>
    </form>
  );
}

function scaleOptionClass(selected: boolean): string {
  return `inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded border kieu-body-admin-strong focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring ${selected ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted"}`;
}

function ContactChoice({ question, value, setValue, note }: { question: KhaoSatQuestion; value: string | null; setValue: (value: string | null) => void; note?: ReactNode }) {
  return <RadioGroup legend={question.label} hint={note}>{options(question).map((option) => <Radio key={option} name={`contact-${question.id}`} label={option} checked={value === option} onChange={() => setValue(option)} />)}</RadioGroup>;
}
