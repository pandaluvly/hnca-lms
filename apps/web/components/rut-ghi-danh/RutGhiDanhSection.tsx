"use client";

/**
 * Thẻ "Rút học viên khỏi lớp" ở tab "Chứng nhận" của `/quan-tri/[cohortId]`: mỗi học viên có ghi danh `active` hoặc
 * `suspended` có một nút mở hộp xác nhận (tên học viên, lý do bắt buộc 1–500 ký tự sau khi bỏ khoảng trắng hai đầu).
 * Rút xong thì danh sách tải lại — API tiến độ không trả ghi danh `withdrawn` nên học viên biến mất khỏi danh sách.
 */

import { useEffect, useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { SectionCard } from "@/components/ui/section-card";
import { ApiError, getStaffCohortProgress, withdrawEnrollment } from "@/lib/api";
import { FORBIDDEN_QUAN_TRI, RUT_GHI_DANH_CONFLICT, RUT_GHI_DANH_ERROR, RUT_GHI_DANH_LOAD_ERROR } from "@/lib/messages";
import type { StaffCohortProgress } from "@/lib/schemas";
import { enrollmentStatusBadge } from "@/lib/status";
import { useAsync } from "@/lib/use-async";

const LY_DO_TOI_DA = 500;
const RUT_DUOC = new Set(["active", "suspended"]);

type HocVien = StaffCohortProgress["students"][number];

function loiRut(e: unknown): string {
  if (e instanceof ApiError && e.status === 409) return RUT_GHI_DANH_CONFLICT;
  if (e instanceof ApiError && e.status === 403) return FORBIDDEN_QUAN_TRI;
  return RUT_GHI_DANH_ERROR;
}

function RutDialog({ student, onDone, onClose }: { student: HocVien; onDone: () => void; onClose: () => void }) {
  const [lyDo, setLyDo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lyDoRef = useRef<HTMLTextAreaElement>(null);
  const lyDoId = useId();
  const demId = useId();
  const lyDoTatId = useId();

  const daCat = lyDo.trim();
  const hopLe = daCat.length >= 1 && daCat.length <= LY_DO_TOI_DA;
  const lyDoTat = daCat.length === 0 ? "Nhập lý do rút để xác nhận." : daCat.length > LY_DO_TOI_DA ? `Lý do dài hơn ${LY_DO_TOI_DA} ký tự — rút gọn lại để xác nhận.` : null;

  // Gửi lại được sau lỗi thì focus về ô lý do (lúc đang gửi ô bị khoá nên focus đã rời đi).
  useEffect(() => {
    if (!busy && error !== null) lyDoRef.current?.focus();
  }, [busy, error]);

  async function submit() {
    if (!hopLe) return;
    setBusy(true);
    setError(null);
    try {
      await withdrawEnrollment(student.enrollment_id, daCat);
      onDone();
    } catch (e) {
      setError(loiRut(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      tone="risk"
      busy={busy}
      onClose={onClose}
      title={`Rút ${student.ho_ten} khỏi lớp?`}
      description="Học viên sẽ không vào lớp được nữa và được gửi email báo đã rút. Mở lại bằng Gán lớp."
      cancelLabel="Giữ lại"
      confirm={{ label: "Xác nhận rút", onClick: () => void submit(), disabled: !hopLe, disabledReasonId: lyDoTatId, loading: busy, loadingText: "Đang rút…" }}
      initialFocusRef={lyDoRef}
    >
      <div className="flex flex-col gap-1">
        <Textarea
          id={lyDoId}
          ref={lyDoRef}
          label="Lý do"
          value={lyDo}
          onChange={(event) => setLyDo(event.target.value)}
          disabled={busy}
          rows={3}
          aria-describedby={demId}
        />
        <p id={demId} className={`kieu-caption ${daCat.length > LY_DO_TOI_DA ? "text-destructive" : "text-muted-foreground"}`}>
          {`${daCat.length}/${LY_DO_TOI_DA} ký tự`}
        </p>
        {lyDoTat === null ? null : <p id={lyDoTatId} className="kieu-body-admin text-muted-foreground">{lyDoTat}</p>}
      </div>
      {error === null ? null : <InlineAlert tone="danger">{error}</InlineAlert>}
    </Dialog>
  );
}

export function RutGhiDanhSection({ cohortId }: { cohortId: string }) {
  const state = useAsync(`rut-ghi-danh:${cohortId}`, () => getStaffCohortProgress(cohortId));
  const [dangRut, setDangRut] = useState<{ student: HocVien; luot: number } | null>(null);
  const [thongBao, setThongBao] = useState<string | null>(null);
  // Mỗi lần mở hoặc đóng hộp tăng một số; lượt gửi xong muộn của hộp đã đóng/bị thay không đụng được hộp hiện tại.
  const luotRef = useRef(0);
  const thongBaoRef = useRef<HTMLDivElement>(null);

  function dong() {
    luotRef.current += 1;
    setDangRut(null);
  }

  function xong(student: HocVien, luot: number) {
    // Ghi danh đã rút ở server thì danh sách phải tải lại dù hộp đó không còn là hộp hiện tại.
    state.reload();
    if (luot !== luotRef.current) return;
    setDangRut(null);
    setThongBao(`Đã rút ${student.ho_ten} khỏi lớp.`);
  }

  // Nút vừa bấm biến mất cùng dòng của nó, nên focus về thông báo thay vì về nút.
  useEffect(() => {
    if (thongBao !== null) thongBaoRef.current?.focus();
  }, [thongBao]);

  let noiDung;
  if (state.status === "loading") {
    noiDung = <p className="kieu-body-admin">Đang tải danh sách học viên…</p>;
  } else if (state.status === "error") {
    noiDung = (
      <>
        <InlineAlert tone="danger">{RUT_GHI_DANH_LOAD_ERROR}</InlineAlert>
        <Button type="button" variant="secondary" size="sm" onClick={state.reload} className="mt-2">Tải lại danh sách</Button>
      </>
    );
  } else {
    const rows = state.data.students.filter((s) => RUT_DUOC.has(s.enrollment_status));
    noiDung = rows.length === 0 ? (
      <p className="kieu-body-admin">Lớp chưa có học viên nào đang học hoặc tạm dừng.</p>
    ) : (
      <ul className="divide-y divide-border">
        {rows.map((s) => (
          <li key={s.enrollment_id} className="flex items-center justify-between gap-3 py-2 kieu-body-admin">
            <span className="flex min-w-0 items-center gap-2">
              <span className="break-words">{s.ho_ten}</span>
              {s.enrollment_status === "suspended" ? <Badge badge={enrollmentStatusBadge(s.enrollment_status)} /> : null}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              aria-label={`Rút khỏi lớp ${s.ho_ten}`}
              onClick={() => { luotRef.current += 1; setThongBao(null); setDangRut({ student: s, luot: luotRef.current }); }}
            >
              Rút khỏi lớp
            </Button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <SectionCard title="Rút học viên khỏi lớp" className="mt-4">
      {thongBao === null ? null : (
        <InlineAlert ref={thongBaoRef} tone="success" tabIndex={-1} className="mb-2">{thongBao}</InlineAlert>
      )}
      {noiDung}
      {dangRut === null ? null : <RutDialog key={dangRut.student.enrollment_id} student={dangRut.student} onDone={() => xong(dangRut.student, dangRut.luot)} onClose={dong} />}
    </SectionCard>
  );
}
