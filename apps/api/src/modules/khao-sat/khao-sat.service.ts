import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { surveyFormForCourseSlug } from "@hnca/shared";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { buildKhaoSatCsv, khaoSatCsvFileName, type KhaoSatResponseDto, type KhaoSatResultsDto } from "./khao-sat-csv";
import type { SubmitKhaoSatBody } from "./khao-sat.dto";

type SurveyQuestion = { id: bigint; orderIndex: number; questionType: string; isRequired: boolean; label: string; optionsJson: Prisma.JsonValue | null };
const OTHER = "khác";
const CHOICE_TYPES = new Set(["single_choice", "multiple_choice"]);
const EXCLUSIVE = "Chưa hoàn thành kết quả nào (loại trừ các mục khác)";
const NO_NEXT = "Chưa có nhu cầu học tiếp";
const QUOTE_ALLOWED = new Set(["Được, ghi họ tên đầy đủ", "Được, chỉ ghi tên gọi (ví dụ \"anh Huy\")", "Được, không ghi tên"]);
const CONTACT_REQUESTED = new Set(["Có, tôi quan tâm khoá Nâng cao và muốn giữ mã ưu đãi giảm 20% học phí", "Có, vui lòng gửi trước thông tin về chương trình phù hợp", "Có, vui lòng liên hệ để trao đổi về tư vấn 1:1"]);

@Injectable()
export class KhaoSatService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditWriterService) {}

  private async assignment(tx: Prisma.TransactionClient, cohortId: bigint) {
    const cohort = await tx.cohort.findUnique({ where: { id: cohortId }, select: { course: { select: { slug: true } } } });
    const formCode = cohort ? surveyFormForCourseSlug(cohort.course.slug) : null;
    if (formCode === null) throw new HncaException({ code: "NOT_FOUND", message: "No survey is available for this course." });
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${cohortId})`;
    const version = await tx.formVersion.findFirst({ where: { versionCode: "v1", status: "published", form: { code: formCode } }, select: { id: true, introText: true, thankYouText: true } });
    if (!version) throw new HncaException({ code: "FORM_CLOSED", message: "Survey form is unavailable." });
    let row = await tx.formAssignment.findFirst({ where: { formVersionId: version.id, targetType: "cohort", targetId: cohortId, responseMode: "student_choice" }, select: { id: true, formVersionId: true, isActive: true } });
    if (!row) row = await tx.formAssignment.create({ data: { formVersionId: version.id, targetType: "cohort", targetId: cohortId, responseMode: "student_choice", isActive: true }, select: { id: true, formVersionId: true, isActive: true } });
    return { ...row, introText: version.introText, thankYouText: version.thankYouText };
  }

  /**
   * Ngữ cảnh khảo sát của một học viên. Chỉ ghi danh `active` hoặc `completed` ở đúng lớp mới có
   * ngữ cảnh: `CohortResourceGuard` còn cho `suspended` qua để xem tiến độ, nên khảo sát tự kiểm
   * lại trong transaction của chính nó và trả `FORBIDDEN` cho mọi trạng thái khác.
   */
  private async context(tx: Prisma.TransactionClient, cohortId: bigint, userId: bigint) {
    const [cohort, user, enrolled] = await Promise.all([
      tx.cohort.findUnique({ where: { id: cohortId }, select: { code: true, course: { select: { title: true } } } }),
      tx.nguoiDung.findUnique({ where: { id: userId }, select: { danhXung: true, hoTen: true } }),
      tx.enrollment.count({ where: { userId, cohortId, status: { in: ["active", "completed"] } } }),
    ]);
    if (!cohort || !user) throw new HncaException({ code: "NOT_ENROLLED", message: "No eligible survey context found." });
    if (enrolled === 0) throw new HncaException({ code: "FORBIDDEN", message: "Actor không được phép truy cập lớp học này." });
    const last = await tx.cohortSession.findFirst({ where: { cohortId, status: { not: "cancelled" } }, orderBy: { sessionDate: "desc" }, select: { sessionDate: true, durationMinutes: true } });
    const open = !!last && new Date(last.sessionDate.getTime() + last.durationMinutes * 60_000) <= new Date();
    return { cohort, user, open };
  }

  private label(text: string, danhXung: string | null): string {
    const salutation = danhXung === "anh" ? "anh" : danhXung === "chi" ? "chị" : "anh/chị";
    return text.replaceAll("Anh/chị", salutation === "anh/chị" ? "Anh/chị" : salutation[0]!.toUpperCase() + salutation.slice(1)).replaceAll("anh/chị", salutation);
  }

  async get(cohortId: bigint, userId: bigint) {
    return this.prisma.$transaction(async (tx) => {
      const [assignment, ctx] = await Promise.all([this.assignment(tx, cohortId), this.context(tx, cohortId, userId)]);
      if (!ctx.open) throw new HncaException({ code: "SURVEY_NOT_OPEN", message: "Survey is not open yet." });
      const [questions, sessions, participation] = await Promise.all([
        tx.formQuestion.findMany({ where: { formVersionId: assignment.formVersionId }, orderBy: { orderIndex: "asc" }, select: { id: true, orderIndex: true, questionType: true, isRequired: true, label: true, optionsJson: true } }),
        tx.cohortSession.findMany({ where: { cohortId, status: { not: "cancelled" } }, orderBy: { sessionDate: "asc" }, select: { id: true, sessionDate: true } }),
        tx.formParticipation.findFirst({ where: { formAssignmentId: assignment.id, userId }, select: { id: true } }),
      ]);
      return { assignment_id: assignment.id.toString(), open: ctx.open, submitted: !!participation, intro: this.label(assignment.introText ?? "", ctx.user.danhXung), thank_you: this.label(assignment.thankYouText ?? "", ctx.user.danhXung), questions: questions.map((q) => ({ id: q.id.toString(), order_index: q.orderIndex, question_type: q.questionType, required: q.isRequired, label: this.label(q.label, ctx.user.danhXung), options: q.optionsJson })), sessions: sessions.map((s) => ({ id: s.id.toString(), session_date: s.sessionDate.toISOString() })) };
    });
  }

  private invalid(message: string): never { throw new HncaException({ code: "VALIDATION_FAILED", message }); }
  private options(question: SurveyQuestion): string[] { return Array.isArray(question.optionsJson) && question.optionsJson.every((v) => typeof v === "string") ? question.optionsJson as string[] : []; }

  async submit(cohortId: bigint, userId: bigint, body: SubmitKhaoSatBody) {
    return this.prisma.$transaction(async (tx) => {
      const assignment = await this.assignment(tx, cohortId);
      const ctx = await this.context(tx, cohortId, userId);
      if (!assignment.isActive) throw new HncaException({ code: "FORM_CLOSED", message: "Survey form is closed." });
      if (!ctx.open) throw new HncaException({ code: "SURVEY_NOT_OPEN", message: "Survey is not open yet." });
      const questions = await tx.formQuestion.findMany({ where: { formVersionId: assignment.formVersionId }, orderBy: { orderIndex: "asc" }, select: { id: true, orderIndex: true, questionType: true, isRequired: true, label: true, optionsJson: true } }) as SurveyQuestion[];
      const byId = new Map(questions.map((q) => [q.id.toString(), q]));
      const byOrder = new Map(questions.map((q) => [q.orderIndex, q]));
      const answers = new Map<string, typeof body.answers[number]>();
      for (const answer of body.answers) { if (!byId.has(answer.questionId) || answers.has(answer.questionId)) this.invalid("Invalid or duplicate survey answer."); answers.set(answer.questionId, answer); }
      const q = (n: number) => byOrder.get(n)!;
      const nameQuestion = q(0);
      const suppliedNameChoice = answers.get(nameQuestion.id.toString());
      if (suppliedNameChoice && suppliedNameChoice.value !== body.nameChoice) this.invalid("Name choice must match question 0.");
      if (!suppliedNameChoice) answers.set(nameQuestion.id.toString(), { questionId: nameQuestion.id.toString(), value: body.nameChoice });
      const q8 = answers.get(q(80).id.toString());
      for (const question of questions) {
        if ([100, 120].includes(question.orderIndex)) continue;
        if (question.orderIndex === 90 && q8?.value === NO_NEXT) { if (answers.has(question.id.toString())) this.invalid("Question 9 must be hidden when no further study is wanted."); continue; }
        if (question.isRequired && !answers.has(question.id.toString())) this.invalid(`Missing required answer for question ${question.id}.`);
      }
      const normal: Array<{ questionId: bigint; numberValue: number | null; textValue: string | null; jsonValue: Prisma.InputJsonValue | null }> = [];
      for (const question of questions) {
        if ([100, 120].includes(question.orderIndex)) continue;
        const answer = answers.get(question.id.toString()); if (!answer) continue;
        const value = answer.value;
        if (question.questionType === "rating_5" || question.questionType === "nps_10") { const min = question.questionType === "rating_5" ? 1 : 0; const max = question.questionType === "rating_5" ? 5 : 10; if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) this.invalid("Rating is out of range."); normal.push({ questionId: question.id, numberValue: value, textValue: null, jsonValue: null }); continue; }
        if (question.questionType === "rating_5_per_session") { if (!value || typeof value !== "object" || Array.isArray(value)) this.invalid("Session ratings must be an object."); const sessions = await tx.cohortSession.findMany({ where: { cohortId, status: { not: "cancelled" } }, select: { id: true } }); const keys = new Set(sessions.map((s) => s.id.toString())); for (const [key, rating] of Object.entries(value as Record<string, unknown>)) if (!keys.has(key) || typeof rating !== "number" || !Number.isInteger(rating) || rating < 1 || rating > 5) this.invalid("Invalid session rating."); normal.push({ questionId: question.id, numberValue: null, textValue: null, jsonValue: value as Prisma.InputJsonValue }); continue; }
        if (question.questionType === "long_text" || question.questionType === "short_text") { if (typeof value !== "string" || !value.trim()) this.invalid("Text answer is required."); normal.push({ questionId: question.id, numberValue: null, textValue: value.trim(), jsonValue: null }); continue; }
        if (question.questionType === "single_choice") { if (typeof value !== "string" || !this.options(question).includes(value)) this.invalid("Invalid selected option."); if (value.toLocaleLowerCase().includes(OTHER) && !answer.otherText) this.invalid("Other option needs text."); normal.push({ questionId: question.id, numberValue: null, textValue: answer.otherText ?? null, jsonValue: value as Prisma.InputJsonValue }); continue; }
        if (!Array.isArray(value) || !value.length || !value.every((v) => typeof v === "string" && this.options(question).includes(v))) this.invalid("Invalid selected options."); if (value.includes(EXCLUSIVE) && value.length !== 1) this.invalid("The unfinished option is exclusive."); if (value.some((v) => v.toLocaleLowerCase().includes(OTHER)) && !answer.otherText) this.invalid("Other option needs text."); normal.push({ questionId: question.id, numberValue: null, textValue: answer.otherText ?? null, jsonValue: value as Prisma.InputJsonValue });
      }
      const tuVanOptions = this.options(q(100));
      const trichDanOptions = this.options(q(120));
      if (body.tuVan != null && !tuVanOptions.includes(body.tuVan)) this.invalid("Invalid consultation choice.");
      if (body.trichDan != null && !trichDanOptions.includes(body.trichDan)) this.invalid("Invalid quote choice.");
      if (body.trichDan && ![...answers.values()].some((a) => typeof a.value === "string" && a.value.trim() && [q(40).id.toString(), q(50).id.toString()].includes(a.questionId))) this.invalid("Quote consent needs answer 4 or 5.");
      try { await tx.formParticipation.create({ data: { formAssignmentId: assignment.id, userId } }); } catch (e) { if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new HncaException({ code: "ALREADY_SUBMITTED", message: "Survey was already submitted." }); throw e; }
      const anonymous = body.nameChoice === "Không kèm tên";
      const response = await tx.formResponse.create({ data: { formAssignmentId: assignment.id, userId: anonymous ? null : userId, anonymousToken: anonymous ? randomUUID() : null, submittedAt: anonymous ? new Date(new Date().toISOString().slice(0, 10)) : new Date() }, select: { id: true, submittedAt: true } });
      if (normal.length) await tx.formAnswer.createMany({ data: normal.map((a) => ({ responseId: response.id, questionId: a.questionId, numberValue: a.numberValue, textValue: a.textValue, jsonValue: a.jsonValue ?? undefined })) });
      if (body.tuVan || body.trichDan) { const snap = body.trichDan && QUOTE_ALLOWED.has(body.trichDan) ? Object.fromEntries([40, 50].map((o) => [String(o / 10), answers.get(q(o).id.toString())?.value ?? null])) : undefined; await tx.khaoSatLienHe.create({ data: { formAssignmentId: assignment.id, userId, tuVan: body.tuVan ?? null, trichDan: body.trichDan ?? null, trichDanSnapshot: snap as Prisma.InputJsonObject | undefined, copyVersion: "v1" } }); }
      return anonymous ? { acknowledged: true } : { response_id: response.id.toString(), submitted_at: response.submittedAt.toISOString() };
    });
  }

  async results(cohortId: bigint) {
    return this.prisma.$transaction((tx) => this.buildResults(tx, cohortId));
  }

  /**
   * CSV kết quả (mỗi bài nộp một dòng) cho staff tải về. Có họ tên học viên nên mỗi lần tải ghi audit
   * `web.khao_sat.export_csv` trong cùng transaction với lúc đọc dữ liệu.
   */
  async exportCsv(cohortId: bigint, audit: AuditContext): Promise<{ fileName: string; body: string }> {
    return this.prisma.$transaction(async (tx) => {
      const results = await this.buildResults(tx, cohortId);
      await this.audit.write(tx, { actorId: audit.actorId, kenh: audit.kenh, action: "web.khao_sat.export_csv", resourceType: "cohort", resourceId: cohortId, beforeState: null, afterState: { rows: results.responses.length }, ipAddress: audit.ipAddress, userAgent: audit.userAgent });
      return { fileName: khaoSatCsvFileName(results.cohort_code), body: buildKhaoSatCsv(results) };
    });
  }

  private async buildResults(tx: Prisma.TransactionClient, cohortId: bigint): Promise<KhaoSatResultsDto> {
    const assignment = await this.assignment(tx, cohortId);
    const [data, questions, cohort, enrolledCount] = await Promise.all([
      tx.formAssignment.findUniqueOrThrow({ where: { id: assignment.id }, select: { responses: { include: { user: { select: { hoTen: true } }, answers: { include: { question: { select: { orderIndex: true } } } } }, orderBy: { id: "asc" } }, khaoSatLienHe: { include: { user: { select: { hoTen: true } } }, orderBy: { id: "asc" } } } }),
      tx.formQuestion.findMany({ where: { formVersionId: assignment.formVersionId }, orderBy: { orderIndex: "asc" }, select: { id: true, orderIndex: true, questionType: true, isRequired: true, label: true, optionsJson: true } }) as Promise<SurveyQuestion[]>,
      tx.cohort.findUniqueOrThrow({ where: { id: cohortId }, select: { code: true } }),
      tx.enrollment.count({ where: { cohortId, status: { in: ["active", "completed"] } } }),
    ]);
    // Lựa chọn liên hệ/trích dẫn CHỈ gắn vào bài nộp có tên (khớp `user_id`). Bài ẩn danh không bao giờ được nối với
    // `khao_sat_lien_he`: nối vào là lộ ra ai đã nộp bài đó.
    const lienHeByUser = new Map(data.khaoSatLienHe.map((x) => [x.userId.toString(), x]));
    const orderedResponses = [...data.responses].sort((a, b) => {
      if (!!a.userId !== !!b.userId) return a.userId ? -1 : 1;
      if (!a.userId && !b.userId) return (a.anonymousToken ?? "").localeCompare(b.anonymousToken ?? "");
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    const publicRows: KhaoSatResponseDto[] = orderedResponses.map((r) => {
      const answers = r.answers.map((a) => ({ order_index: a.question.orderIndex, number: a.numberValue?.toString() ?? null, text: a.textValue, value: a.jsonValue }));
      if (!r.userId) return { anonymous: true, answers };
      const lienHe = lienHeByUser.get(r.userId.toString());
      return { id: r.id.toString(), submitted_at: r.submittedAt.toISOString(), name: r.user?.hoTen ?? null, anonymous: false, answers, lien_he: { tu_van: lienHe?.tuVan ?? null, trich_dan: lienHe && lienHe.rutAt === null ? lienHe.trichDan : null, trich_dan_rut: lienHe?.rutAt != null } };
    });
    const answerRows = data.responses.flatMap((r) => r.answers);
    const nps = answerRows.filter((a) => a.question.orderIndex === 1 && a.numberValue !== null).map((a) => Number(a.numberValue)).map((v) => v >= 9 ? 1 : v <= 6 ? -1 : 0);
    const ratings = answerRows.filter((a) => a.question.orderIndex === 20 && a.numberValue !== null).map((a) => Number(a.numberValue));
    const perSession: Record<string, number[]> = {};
    for (const a of answerRows.filter((x) => x.question.orderIndex === 21 && x.jsonValue && typeof x.jsonValue === "object" && !Array.isArray(x.jsonValue))) for (const [id, rating] of Object.entries(a.jsonValue as Record<string, unknown>)) if (typeof rating === "number") (perSession[id] ??= []).push(rating);
    const choiceOrders = new Set(questions.filter((q) => CHOICE_TYPES.has(q.questionType) && ![0, 100, 120].includes(q.orderIndex)).map((q) => q.orderIndex));
    const optionCounts: Record<string, Record<string, number>> = {};
    const bump = (order: number, value: string) => { const counts = optionCounts[String(order)] ??= {}; counts[value] = (counts[value] ?? 0) + 1; };
    for (const answer of answerRows.filter((x) => choiceOrders.has(x.question.orderIndex))) {
      for (const value of (Array.isArray(answer.jsonValue) ? answer.jsonValue : [answer.jsonValue])) if (typeof value === "string") bump(answer.question.orderIndex, value);
    }
    // Câu 10 (tư vấn) và câu 12 (trích dẫn) lưu ở `khao_sat_lien_he`: chỉ đếm, không gắn tên. Trích dẫn đã rút không tính.
    for (const x of data.khaoSatLienHe) {
      if (x.tuVan !== null) bump(100, x.tuVan);
      if (x.trichDan !== null && x.rutAt === null) bump(120, x.trichDan);
    }
    const contact = (x: typeof data.khaoSatLienHe[number]) => ({ id: x.id.toString(), name: x.user.hoTen, tu_van: x.tuVan, trich_dan: x.trichDan, trich_dan_snapshot: x.trichDanSnapshot, rut_at: x.rutAt?.toISOString() ?? null });
    return {
      cohort_code: cohort.code,
      count: data.responses.length,
      enrolled_count: enrolledCount,
      nps: nps.length ? Math.round(nps.reduce<number>((a, b) => a + b, 0) * 100 / nps.length) : null,
      mean_rating: ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null,
      mean_per_session: Object.fromEntries(Object.entries(perSession).map(([id, values]) => [id, values.reduce((a, b) => a + b, 0) / values.length])),
      questions: questions.filter((q) => q.orderIndex !== 0).map((q) => ({ order_index: q.orderIndex, question_type: q.questionType, label: q.label, options: this.options(q) })),
      option_counts: optionCounts,
      responses: publicRows,
      contacts: data.khaoSatLienHe.filter((x) => x.tuVan !== null && CONTACT_REQUESTED.has(x.tuVan)).map(contact),
      quote_consents: data.khaoSatLienHe.filter((x) => x.trichDan !== null && QUOTE_ALLOWED.has(x.trichDan)).map(contact),
    };
  }

  async withdraw(cohortId: bigint, id: bigint, actorId: bigint, audit: AuditContext) {
    return this.prisma.$transaction(async (tx) => { const row = await tx.khaoSatLienHe.findFirst({ where: { id, formAssignment: { targetType: "cohort", targetId: cohortId, responseMode: "student_choice" } }, select: { id: true, rutAt: true } }); if (!row) throw new HncaException({ code: "NOT_FOUND", message: "Quote consent not found." }); const updated = await tx.khaoSatLienHe.update({ where: { id }, data: { rutAt: new Date(), rutBy: actorId } }); await this.audit.write(tx, { actorId, kenh: audit.kenh, action: "web.khao_sat_lien_he.withdraw_quote", resourceType: "khao_sat_lien_he", resourceId: id, beforeState: { rut_at: row.rutAt?.toISOString() ?? null }, afterState: { rut_at: updated.rutAt?.toISOString() ?? null }, ipAddress: audit.ipAddress, userAgent: audit.userAgent }); return { id: id.toString(), rut_at: updated.rutAt!.toISOString() }; });
  }
}
