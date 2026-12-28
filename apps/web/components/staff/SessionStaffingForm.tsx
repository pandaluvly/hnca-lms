"use client";

import { useEffect, useState } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Dropdown } from "@/components/ui/dropdown";
import { ApiError, setSessionStaff } from "@/lib/api";
import type { CohortStaffRoster, StaffCohortSession } from "@/lib/schemas";

const roles = [
  { key: "lead", label: "Giảng viên chính" },
  { key: "assistant", label: "Trợ giảng" },
  { key: "technician", label: "Kỹ thuật" },
] as const;

export function SessionStaffingForm({ cohortId: _cohortId, session, roster, canEdit, onChanged }: { cohortId: string; session: StaffCohortSession; roster: readonly CohortStaffRoster[] | null; canEdit: boolean; onChanged: () => void }) {
  const [values, setValues] = useState({ lead: session.staffing.lead?.user_id ?? "", assistant: session.staffing.assistant?.user_id ?? "", technician: session.staffing.technician?.user_id ?? "" });
  const [busy, setBusy] = useState<"lead" | "assistant" | "technician" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => setValues({ lead: session.staffing.lead?.user_id ?? "", assistant: session.staffing.assistant?.user_id ?? "", technician: session.staffing.technician?.user_id ?? "" }), [session]);

  const change = async (role: "lead" | "assistant" | "technician", value: string) => {
    const previousValue = values[role];
    setValues((current) => ({ ...current, [role]: value })); setBusy(role); setMessage(null);
    try { await setSessionStaff(session.id, role, value === "" ? null : value); onChanged(); }
    catch (error) { setValues((current) => ({ ...current, [role]: previousValue })); setMessage(error instanceof ApiError && error.status === 409 && error.code === "SESSION_STAFF_CONFLICT" ? "Vị trí này đã có người, hoặc người này đã giữ vai khác trong buổi. Tải lại danh sách rồi thử lại." : error instanceof ApiError && error.status === 422 ? "Nhân sự được chọn không còn thuộc lớp. Tải lại danh sách nhân sự rồi thử lại." : "Chưa cập nhật được nhân sự buổi học — hãy thử lại."); }
    finally { setBusy(null); }
  };

  const warnings = [session.staffing.missingLead ? "Thiếu Giảng viên chính cho buổi này." : null, session.staffing.missingAssistant ? "Thiếu Trợ giảng cho buổi này." : null].filter((item): item is string => item !== null);
  return <section aria-label={`Nhân sự buổi ${session.lesson.order_index}`}><p className="kieu-body-admin font-medium">Nhân sự buổi</p>{warnings.map((warning) => <p key={warning} className="mt-1 kieu-caption text-warning-ink">{warning}</p>)}{canEdit ? roster === null ? <p className="mt-2 kieu-caption text-muted-foreground">Đang tải nhân sự lớp.</p> : roles.map(({ key, label }) => <div className="mt-3 kieu-caption" key={key}><label className="block" htmlFor={`session-${session.id}-${key}`}>{label} buổi {session.lesson.order_index}</label><Dropdown id={`session-${session.id}-${key}`} className="mt-1" controlClassName="min-h-[var(--hnca-control-md)]" disabled={busy !== null} value={values[key]} options={[{ value: "", label: "Chưa phân công" }, ...roster.map((person) => ({ value: person.user_id, label: person.ho_ten }))]} onChange={(next) => { void change(key, next); }} /></div>) : null}{message === null ? null : <InlineAlert tone="danger" className="mt-2">{message}</InlineAlert>}</section>;
}
