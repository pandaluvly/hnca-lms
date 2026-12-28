"use client";

import { useEffect, useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Dropdown } from "@/components/ui/dropdown";
import { EmptyState } from "@/components/ui/states";
import { SectionCard } from "@/components/ui/section-card";
import {
  addCohortStaff,
  ApiError,
  applyCohortStaffDefaults,
  getCohortStaffCandidates,
  getCohortStaffDefaults,
  removeCohortStaff,
  setCohortStaffDefaults,
} from "@/lib/api";
import { formatSessionDay } from "@/lib/format";
import type { CohortStaffCandidate, CohortStaffDefaults, CohortStaffRoster, StaffCohortSession } from "@/lib/schemas";
import { buoiChuaHuy, tieuDeBuoi } from "@/lib/staff-session";
import { staffRoleLabel } from "@/lib/status";
import { cn } from "@/lib/utils";
import { SessionStaffingForm } from "./SessionStaffingForm";

const VAI_TRO_THEM = [
  { value: "trainer", label: "Giảng viên" },
  { value: "mentor", label: "Mentor" },
];

function loi(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.status === 409 && error.code === "STAFF_HAS_OPEN_ESCALATIONS") {
    return "Chưa thể gỡ vì người này còn ticket hỗ trợ đang mở trong lớp này. Hãy chuyển ticket trước.";
  }
  if (error instanceof ApiError && error.status === 422) {
    return "Nhân sự được chọn không còn thuộc lớp. Tải lại danh sách nhân sự rồi thử lại.";
  }
  return fallback;
}

/** Số buổi hiện sẵn ở "Bước 2"; phần còn lại mở bằng "Xem thêm". */
const SO_BUOI_HIEN_SAN = 4;

/**
 * Câu nút chính của Bước 1. N là số buổi mà lệnh áp mặc định sẽ xét: đúng tập `findNonCancelledSessionIds` của API
 * (mọi buổi chưa huỷ), vì lệnh chỉ điền vị trí còn trống của từng buổi trong tập đó. Chưa biết danh sách buổi, hoặc
 * không có buổi nào, thì không nêu số.
 */
function nhanLuuVaAp(sessions: readonly StaffCohortSession[] | undefined): string {
  const n = sessions === undefined ? 0 : buoiChuaHuy(sessions).length;
  return n > 0 ? `Lưu và áp cho ${n} buổi` : "Lưu và áp cho các buổi";
}

/** "Giảng viên chính: A · Trợ giảng: B", hoặc "Chưa phân công" khi buổi chưa có ai. */
function tomTatNhanSu(session: StaffCohortSession): string {
  const nguoi: string[] = [];
  if (session.staffing.lead !== null) nguoi.push(`Giảng viên chính: ${session.staffing.lead.ho_ten}`);
  if (session.staffing.assistant !== null) nguoi.push(`Trợ giảng: ${session.staffing.assistant.ho_ten}`);
  if (session.staffing.technician !== null) nguoi.push(`Kỹ thuật: ${session.staffing.technician.ho_ten}`);
  return nguoi.length === 0 ? "Chưa phân công" : nguoi.join(" · ");
}

/**
 * Tab "Nhân sự" của lớp (`SPEC-giao-dien-phase1 §7.3`): "Bước 1 · Nhân sự mặc định của lớp", danh sách nhân sự lớp
 * kèm "Thêm người vào lớp", rồi "Bước 2 · Tuỳ chọn · Phân công riêng từng buổi".
 *
 * Nút chính của Bước 1 là MỘT hành động hai lệnh tuần tự — `PUT staffing-defaults` rồi `POST staffing-defaults/apply`.
 * Lưu lỗi ⇒ không gọi áp. Lưu được mà áp lỗi ⇒ mặc định đã nằm trên server, nên báo đúng điều đó và chỉ cho thử lại
 * lệnh áp (không lưu lần nữa).
 *
 * `sessions`/`timeZone`/`now` chỉ cần cho Bước 2 và nhãn nút; không truyền ⇒ không có Bước 2.
 */
export function CohortStaffingSection({
  cohortId,
  roster,
  canEdit,
  onChanged,
  sessions,
  timeZone = "UTC",
  now,
}: {
  cohortId: string;
  roster: readonly CohortStaffRoster[] | null;
  canEdit: boolean;
  onChanged: () => void;
  sessions?: readonly StaffCohortSession[];
  timeZone?: string;
  now?: Date;
}) {
  const [defaults, setDefaults] = useState<CohortStaffDefaults | null>(null);
  const [candidates, setCandidates] = useState<readonly CohortStaffCandidate[] | null>(null);
  const [candidateId, setCandidateId] = useState("");
  const lyDoTatId = useId();
  const [candidateRole, setCandidateRole] = useState<"trainer" | "mentor">("trainer");
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<CohortStaffRoster | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [defaultsMessage, setDefaultsMessage] = useState<string | null>(null);
  /** Mặc định đã lưu nhưng lệnh áp lỗi — hiện nút "Thử áp lại". */
  const [chuaAp, setChuaAp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [moBuoi, setMoBuoi] = useState<ReadonlySet<number>>(new Set());
  const [xemHetBuoi, setXemHetBuoi] = useState(false);

  useEffect(() => {
    let live = true;
    void getCohortStaffDefaults(cohortId)
      .then((value) => { if (live) setDefaults(value); })
      .catch(() => { if (live) setDefaultsMessage("Chưa tải được mặc định nhân sự — hãy thử lại."); });
    return () => { live = false; };
  }, [cohortId]);

  const ap = async (): Promise<boolean> => {
    try {
      const applied = await applyCohortStaffDefaults(cohortId);
      setChuaAp(false);
      setDefaultsMessage(`Đã áp mặc định vào ${applied} vị trí còn trống.`);
      onChanged();
      return true;
    } catch {
      setChuaAp(true);
      setDefaultsMessage("Đã lưu mặc định, chưa áp được cho các buổi.");
      return false;
    }
  };

  const luuVaAp = async () => {
    if (defaults === null) return;
    setBusy(true); setDefaultsMessage(null); setChuaAp(false);
    try {
      await setCohortStaffDefaults(cohortId, defaults);
    } catch (error) {
      setDefaultsMessage(loi(error, "Chưa lưu được mặc định nhân sự — hãy thử lại."));
      setBusy(false);
      return;
    }
    await ap();
    setBusy(false);
  };

  const thuApLai = async () => {
    setBusy(true); setDefaultsMessage(null);
    await ap();
    setBusy(false);
  };

  const openAdd = async () => {
    setMessage(null);
    if (candidates !== null) { setAdding(true); return; }
    setBusy(true);
    try { setCandidates(await getCohortStaffCandidates(cohortId)); setAdding(true); }
    catch (error) { setMessage(loi(error, "Chưa tải được người có thể thêm vào lớp — hãy thử lại.")); }
    finally { setBusy(false); }
  };

  const add = async () => {
    if (candidateId === "") return;
    setBusy(true); setMessage(null);
    try {
      await addCohortStaff(cohortId, { trainer_id: candidateId, role: candidateRole });
      setAdding(false); setCandidateId(""); setCandidates(null);
      setMessage("Đã thêm nhân sự vào lớp."); onChanged();
    } catch (error) { setMessage(loi(error, "Chưa thêm được nhân sự vào lớp — hãy thử lại.")); }
    finally { setBusy(false); }
  };

  const remove = async () => {
    if (removing === null || busy) return;
    setBusy(true); setMessage(null); setRemoveError(null);
    try {
      await removeCohortStaff(cohortId, removing.user_id);
      setRemoving(null); setMessage("Đã gỡ nhân sự khỏi lớp."); onChanged();
    } catch (error) { setRemoveError(loi(error, "Chưa gỡ được nhân sự khỏi lớp — hãy thử lại.")); }
    finally { setBusy(false); }
  };

  const buoiHien = sessions === undefined ? [] : xemHetBuoi ? sessions : sessions.slice(0, SO_BUOI_HIEN_SAN);
  const soBuoiAn = sessions === undefined ? 0 : sessions.length - buoiHien.length;
  const moiHom = now ?? new Date();

  return (
    <>
      {canEdit ? (
        <SectionCard eyebrow="Bước 1" title="Nhân sự mặc định của lớp">
          {defaults === null ? (
            defaultsMessage === null ? <p className="kieu-body-admin text-muted-foreground">Đang tải mặc định.</p> : null
          ) : (
            <>
              <StaffSelect label="Giảng viên chính mặc định" value={defaults.lead_id} onChange={(lead_id) => setDefaults({ ...defaults, lead_id })} roster={roster ?? []} />
              <StaffSelect label="Trợ giảng mặc định" value={defaults.assistant_id} onChange={(assistant_id) => setDefaults({ ...defaults, assistant_id })} roster={roster ?? []} />
              <StaffSelect label="Kỹ thuật mặc định" value={defaults.technician_id} onChange={(technician_id) => setDefaults({ ...defaults, technician_id })} roster={roster ?? []} />
              <Button className="mt-4 sm:w-auto" size="lg" disabled={busy} onClick={() => void luuVaAp()}>{nhanLuuVaAp(sessions)}</Button>
              <p className="kieu-body-admin mt-3 text-muted-foreground">Chỉ áp cho buổi chưa phân công riêng. Buổi đã phân công riêng giữ nguyên.</p>
            </>
          )}
          {defaultsMessage === null ? null : <p aria-live="polite" className="kieu-body-admin mt-3 text-muted-foreground">{defaultsMessage}</p>}
          {chuaAp ? <Button className="mt-2" variant="secondary" size="sm" disabled={busy} onClick={() => void thuApLai()}>Thử áp lại</Button> : null}
        </SectionCard>
      ) : null}

      <SectionCard title="Nhân sự lớp">
        {roster === null ? <p className="kieu-body-admin text-muted-foreground">Đang tải danh sách nhân sự.</p> : roster.length === 0 ? <EmptyState title="Lớp này chưa có nhân sự" /> : (
          <ul className="m-0 list-none space-y-2 p-0">
            {roster.map((person) => <li key={person.user_id} className="flex flex-wrap items-center justify-between gap-2 kieu-body-admin">
              <span>{person.ho_ten} <span className="text-muted-foreground">· {staffRoleLabel(person.role)}</span></span>
              {canEdit ? <Button variant="ghost" size="sm" aria-label={`Gỡ ${person.ho_ten} khỏi lớp`} disabled={busy} onClick={() => { setRemoveError(null); setRemoving(person); }}>Gỡ khỏi lớp</Button> : null}
            </li>)}
          </ul>
        )}

        {canEdit ? (adding ? <div className="mt-4 border-t pt-4"><label className="block kieu-body-admin font-medium" htmlFor="cohort-staff-candidate">Người cần thêm</label><Dropdown id="cohort-staff-candidate" className="mt-1" value={candidateId} options={[{ value: "", label: "Chọn người" }, ...(candidates ?? []).map((candidate) => ({ value: candidate.user_id, label: candidate.ho_ten }))]} onChange={setCandidateId} /><label className="mt-3 block kieu-body-admin font-medium" htmlFor="cohort-staff-role">Vai trò trong lớp</label><Dropdown id="cohort-staff-role" className="mt-1" value={candidateRole} options={VAI_TRO_THEM} onChange={(next) => setCandidateRole(next as "trainer" | "mentor")} /><div className="mt-3 flex gap-2"><Button variant="secondary" size="sm" disabled={busy} aria-disabled={!busy && candidateId === "" ? "true" : undefined} aria-describedby={!busy && candidateId === "" ? lyDoTatId : undefined} onClick={add}>Thêm vào lớp</Button><Button variant="ghost" size="sm" disabled={busy} onClick={() => setAdding(false)}>Huỷ</Button></div>{!busy && candidateId === "" ? <p id={lyDoTatId} className="mt-1 kieu-body-admin text-muted-foreground">Chọn người cần thêm để thêm vào lớp.</p> : null}</div> : <Button className="mt-4" variant="secondary" size="sm" disabled={busy} onClick={openAdd}>Thêm người vào lớp</Button>) : null}

        <Dialog
          open={removing !== null}
          tone="risk"
          busy={busy}
          onClose={() => setRemoving(null)}
          title={removing === null ? "" : `Gỡ ${removing.ho_ten} khỏi lớp?`}
          description="Chỉ các buổi đã lên lịch trong tương lai sẽ mất người này; các buổi đã qua, đang diễn ra, đã hoàn tất hoặc đã huỷ được giữ nguyên. Mặc định của lớp đang trỏ tới người này sẽ được xoá. Không thể gỡ khi người này còn ticket hỗ trợ đang mở trong lớp này."
          confirm={{ label: "Xác nhận gỡ", onClick: () => void remove(), loading: busy, loadingText: "Đang gỡ…" }}
        >
          {removeError === null ? null : <InlineAlert tone="danger">{removeError}</InlineAlert>}
        </Dialog>
        {message === null ? null : <p aria-live="polite" className="kieu-body-admin mt-3 text-muted-foreground">{message}</p>}
      </SectionCard>

      {canEdit && sessions !== undefined && sessions.length > 0 ? (
        <SectionCard eyebrow="Bước 2 · Tuỳ chọn" title="Phân công riêng từng buổi">
          <ul className="m-0 list-none p-0">
            {buoiHien.map((session) => {
              const mo = moBuoi.has(session.id);
              const panelId = `phan-cong-buoi-${session.id}`;
              return (
                <li key={session.id} className="border-b border-border last:border-b-0">
                  <button
                    type="button"
                    aria-expanded={mo}
                    aria-controls={panelId}
                    onClick={() => setMoBuoi((cu) => { const moi = new Set(cu); if (mo) moi.delete(session.id); else moi.add(session.id); return moi; })}
                    className="flex min-h-11 w-full items-center justify-between gap-3 py-2 text-left"
                  >
                    <span className="min-w-0">
                      <span className="kieu-than-strong block text-foreground">{tieuDeBuoi("Buổi", session.lesson.order_index, session.lesson.title)}</span>
                      <span className="kieu-caption mt-0.5 block tabular-nums text-text-tertiary">
                        {formatSessionDay(session.session_date, timeZone, moiHom)} · {tomTatNhanSu(session)}
                      </span>
                    </span>
                    <ChevronRight aria-hidden="true" className={cn("size-5 shrink-0 text-text-tertiary transition-transform", mo && "rotate-90")} />
                  </button>
                  {mo ? (
                    <div id={panelId} className="pb-3">
                      <div className="mt-3 rounded-[var(--radius)] bg-muted p-3">
                        <SessionStaffingForm cohortId={cohortId} session={session} roster={roster} canEdit={canEdit} onChanged={onChanged} />
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {soBuoiAn > 0 ? (
            <button type="button" onClick={() => setXemHetBuoi(true)} className="kieu-label mt-2 inline-flex min-h-11 items-center text-primary">
              Xem thêm {soBuoiAn} buổi →
            </button>
          ) : null}
        </SectionCard>
      ) : null}
    </>
  );
}

function StaffSelect({ label, value, onChange, roster }: { label: string; value: string | null; onChange: (value: string | null) => void; roster: readonly CohortStaffRoster[] }) {
  const id = `staff-default-${label.replaceAll(" ", "-")}`;
  return <div className="mt-3 kieu-body-admin"><label className="block" htmlFor={id}>{label}</label><Dropdown id={id} className="mt-1" value={value ?? ""} options={[{ value: "", label: "Chưa phân công" }, ...roster.map((person) => ({ value: person.user_id, label: `${person.ho_ten} · ${staffRoleLabel(person.role)}` }))]} onChange={(next) => onChange(next === "" ? null : next)} /></div>;
}
