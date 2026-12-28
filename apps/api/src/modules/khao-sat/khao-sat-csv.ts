import type { Prisma } from "@prisma/client";

export interface KhaoSatAnswerDto {
  order_index: number;
  number: string | null;
  text: string | null;
  value: Prisma.JsonValue | null;
}

/** Lựa chọn ở câu tư vấn (10) và trích dẫn (12) của bài nộp có tên. `trich_dan` là `null` khi đã rút. */
export interface KhaoSatLienHeDto {
  tu_van: string | null;
  trich_dan: string | null;
  trich_dan_rut: boolean;
}

/** Bài ẩn danh chỉ có `anonymous` và `answers`: không id, không giờ nộp, không tên, không lựa chọn liên hệ. */
export type KhaoSatResponseDto =
  | { anonymous: true; answers: KhaoSatAnswerDto[] }
  | { id: string; submitted_at: string; name: string | null; anonymous: false; answers: KhaoSatAnswerDto[]; lien_he: KhaoSatLienHeDto };

export interface KhaoSatQuestionDto {
  order_index: number;
  question_type: string;
  label: string;
  options: string[];
}

export interface KhaoSatResultsDto {
  cohort_code: string;
  count: number;
  enrolled_count: number;
  nps: number | null;
  mean_rating: number | null;
  mean_per_session: Record<string, number>;
  questions: KhaoSatQuestionDto[];
  option_counts: Record<string, Record<string, number>>;
  responses: KhaoSatResponseDto[];
  contacts: unknown[];
  quote_consents: unknown[];
}

/** Câu 10 và 12 có cột riêng (lấy từ `khao_sat_lien_he`), câu 0 (cách gửi) thể hiện ở cột họ tên. */
const OWN_COLUMN_ORDERS = new Set([0, 100, 120]);

/** Số câu hiển thị: `order_index` 1 là câu 1, còn lại `order_index / 10` (30 ⇒ câu 3). */
export function questionNumber(orderIndex: number): string {
  return String(orderIndex < 10 ? orderIndex : orderIndex / 10);
}

export function khaoSatCsvFileName(cohortCode: string): string {
  const safe = cohortCode.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "lop";
  return `khao-sat-${safe}.csv`;
}

/** Ô CSV: luôn trong ngoặc kép; giá trị mở đầu bằng `= + - @`, tab, CR bị thêm `'` để Excel không chạy như công thức. */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

function vietnamTime(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")} ${get("hour")}:${get("minute")}`;
}

export function answerToText(answer: KhaoSatAnswerDto | undefined): string {
  if (answer === undefined) return "";
  if (answer.number !== null) return String(Number(answer.number));
  const value = answer.value;
  let chosen = "";
  if (Array.isArray(value)) chosen = value.filter((v): v is string => typeof v === "string").join(" · ");
  else if (typeof value === "string") chosen = value;
  else if (value !== null && typeof value === "object") {
    chosen = Object.entries(value).map(([sessionId, rating]) => `Buổi #${sessionId}: ${String(rating)}`).join("; ");
  }
  if (answer.text === null) return chosen;
  return chosen === "" ? answer.text : `${chosen} — Khác: ${answer.text}`;
}

/**
 * Mỗi bài nộp một dòng: Thời điểm (giờ Việt Nam) · Họ tên hoặc "Ẩn danh" · một cột mỗi câu · Tư vấn · Trích dẫn.
 * Bài ẩn danh để trống thời điểm, tư vấn và trích dẫn. Mở đầu bằng BOM UTF-8 để Excel đọc đúng tiếng Việt; xuống dòng CRLF.
 */
export function buildKhaoSatCsv(results: Pick<KhaoSatResultsDto, "questions" | "responses">): string {
  const columns = results.questions.filter((question) => !OWN_COLUMN_ORDERS.has(question.order_index));
  const header = ["Thời điểm", "Họ tên", ...columns.map((q) => `Câu ${questionNumber(q.order_index)}. ${q.label}`), "Tư vấn", "Trích dẫn"];
  const rows = results.responses.map((response) => {
    const byOrder = new Map(response.answers.map((answer) => [answer.order_index, answer]));
    const answers = columns.map((question) => answerToText(byOrder.get(question.order_index)));
    if (response.anonymous) return ["", "Ẩn danh", ...answers, "", ""];
    const trichDan = response.lien_he.trich_dan_rut ? "Đã rút" : response.lien_he.trich_dan ?? "";
    return [vietnamTime(response.submitted_at), response.name ?? "", ...answers, response.lien_he.tu_van ?? "", trichDan];
  });
  return `\uFEFF${[header, ...rows].map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;
}
