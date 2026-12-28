"use client";

/**
 * Mục "Học bù" ở tab "Chứng nhận" của lớp gốc (`/quan-tri/[cohortId]`): mỗi dòng là một học viên ×
 * một buổi đã kết thúc mà chính họ chưa có mặt, kèm trạng thái học bù. Xếp học bù chọn buổi của lớp
 * khác cùng khoá (buổi cùng thứ tự và tên bài được chọn sẵn); xếp và huỷ đều hỏi xác nhận trước.
 */

import { useId, useRef, useState, type ReactNode } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dropdown } from "@/components/ui/dropdown";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "@/components/ui/table";
import { ApiError, getCohortHocBu, getHocBuUngVien, huyHocBu, xepHocBu } from "@/lib/api";
import { formatFullDate, formatTime } from "@/lib/format";
import {
  HOC_BU_ASSIGN_CONFLICT,
  HOC_BU_ASSIGN_ERROR,
  HOC_BU_CANCEL_ERROR,
  HOC_BU_LOAD_ERROR,
  HOC_BU_NO_CANDIDATES,
  HOC_BU_TRANG_THAI_LABEL,
} from "@/lib/messages";
import type { HocBuNo, HocBuUngVien } from "@/lib/schemas";
import { useAsync } from "@/lib/use-async";
import { useTuLg } from "@/lib/use-tu-lg";

/** Giờ buổi bù theo múi giờ của lớp chứa buổi bù. */
function gioNgay(iso: string, timeZone: string): string {
  return `${formatTime(iso, timeZone)} ${formatFullDate(iso, timeZone)}`;
}

function ungVienLabel(c: HocBuUngVien): string {
  return `${c.ten_lop} — Buổi ${c.so_thu_tu}: ${c.ten_buoi} — ${gioNgay(c.ngay, c.timezone)}`;
}

function XepPanel({ cohortId, row, onDone, onClose }: { cohortId: string; row: HocBuNo; onDone: () => void; onClose: () => void }) {
  const candidates = useAsync(`hoc-bu-ung-vien:${cohortId}:${row.buoi_goc.id}`, () => getHocBuUngVien(cohortId, row.buoi_goc.id));
  const [picked, setPicked] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const lyDoTatId = useId();

  if (candidates.status === "loading") return <p className="mt-2 kieu-caption">Đang tải các buổi có thể học bù…</p>;
  if (candidates.status === "error") return <InlineAlert tone="danger" className="mt-2">{HOC_BU_LOAD_ERROR}</InlineAlert>;
  const list = candidates.data;
  if (list.length === 0) return <InlineAlert tone="info" className="mt-2">{HOC_BU_NO_CANDIDATES}</InlineAlert>;

  const selectedId = picked ?? list.find((c) => c.goi_y)?.id ?? "";
  const selected = list.find((c) => c.id === selectedId);
  const selectId = `hoc-bu-chon-${row.enrollment_id}-${row.buoi_goc.id}`;

  async function submit() {
    if (inFlight.current || selected === undefined) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await xepHocBu(cohortId, { enrollment_id: row.enrollment_id, buoi_goc_id: row.buoi_goc.id, buoi_bu_id: selected.id });
      onDone();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? HOC_BU_ASSIGN_CONFLICT : HOC_BU_ASSIGN_ERROR);
      setConfirming(false);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 rounded border border-border p-2">
      <label className="block kieu-body-admin font-medium" htmlFor={selectId}>Buổi học bù</label>
      <Dropdown
        id={selectId}
        value={selectedId}
        options={list.map((c) => ({ value: c.id, label: `${c.goi_y ? "Gợi ý · " : ""}${ungVienLabel(c)}` }))}
        placeholder="Chọn buổi"
        onChange={(next) => { setPicked(next); setConfirming(false); }}
        disabled={busy}
        className="mt-1"
      />
      {error === null ? null : <InlineAlert tone="danger" className="mt-2">{error}</InlineAlert>}
      {confirming && selected !== undefined ? (
        <div className="mt-2">
          <p className="kieu-body-admin">
            {`Xếp ${row.ho_ten} học bù buổi ${row.buoi_goc.so_thu_tu} vào ${ungVienLabel(selected)}? Học viên sẽ nhận email báo lịch.`}
          </p>
          <div className="mt-2 flex gap-2">
            <Button type="button" onClick={() => void submit()} loading={busy} loadingText="Đang xếp…">
              Xác nhận xếp
            </Button>
            <Button type="button" variant="secondary" onClick={() => setConfirming(false)} disabled={busy}>Quay lại</Button>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex gap-2">
          <Button
            type="button"
            onClick={() => setConfirming(true)}
            aria-disabled={selected === undefined ? "true" : undefined}
            aria-describedby={selected === undefined ? lyDoTatId : undefined}
          >
            Xếp học bù
          </Button>
          <Button type="button" variant="secondary" onClick={onClose}>Đóng</Button>
        </div>
      )}
      {selected === undefined ? <p id={lyDoTatId} className="mt-1 kieu-body-admin text-muted-foreground">Chọn buổi học bù để xếp.</p> : null}
    </div>
  );
}

function HuyPanel({ row, onDone, onClose }: { row: HocBuNo; onDone: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  async function submit() {
    if (inFlight.current || row.hoc_bu === null) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await huyHocBu(row.hoc_bu.id);
      onDone();
    } catch {
      setError(HOC_BU_CANCEL_ERROR);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 rounded border border-border p-2">
      <p className="kieu-body-admin">{`Huỷ lịch học bù buổi ${row.buoi_goc.so_thu_tu} của ${row.ho_ten}? Học viên sẽ nhận email báo huỷ.`}</p>
      {error === null ? null : <InlineAlert tone="danger" className="mt-2">{error}</InlineAlert>}
      <div className="mt-2 flex gap-2">
        <Button type="button" variant="danger" onClick={() => void submit()} loading={busy} loadingText="Đang huỷ…">
          Xác nhận huỷ
        </Button>
        <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Giữ lịch</Button>
      </div>
    </div>
  );
}

/** Nhãn nút hành động và hai panel xếp/huỷ của một dòng nợ buổi; trạng thái mở panel sống ở đây nên chỉ vẽ MỘT bản mỗi dòng. */
function OwedActions({ cohortId, row, onChanged }: { cohortId: string; row: HocBuNo; onChanged: () => void }) {
  const [mode, setMode] = useState<"xep" | "huy" | null>(null);
  const done = () => { setMode(null); onChanged(); };
  const nhan = `${row.ho_ten} — buổi ${row.buoi_goc.so_thu_tu}`;
  if (row.trang_thai === "da_hoc") return null;
  return (
    <>
      {row.hoc_bu === null ? (
        <Button type="button" variant="secondary" size="sm" onClick={() => setMode(mode === "xep" ? null : "xep")}>
          {`Xếp học bù ${nhan}`}
        </Button>
      ) : (
        <Button type="button" variant="secondary" size="sm" onClick={() => setMode(mode === "huy" ? null : "huy")}>
          {`Huỷ học bù ${nhan}`}
        </Button>
      )}
      {mode === "xep" ? <XepPanel cohortId={cohortId} row={row} onDone={done} onClose={() => setMode(null)} /> : null}
      {mode === "huy" ? <HuyPanel row={row} onDone={done} onClose={() => setMode(null)} /> : null}
    </>
  );
}

function trangThaiHocBu(row: HocBuNo): ReactNode {
  return (
    <>
      {HOC_BU_TRANG_THAI_LABEL[row.trang_thai] ?? row.trang_thai}
      {row.hoc_bu === null ? null : <span className="block text-text-secondary">{`${row.hoc_bu.ten_lop} · ${gioNgay(row.hoc_bu.ngay, row.hoc_bu.timezone)}`}</span>}
    </>
  );
}

function OwedTableRow({ cohortId, row, onChanged }: { cohortId: string; row: HocBuNo; onChanged: () => void }) {
  return (
    <TableRow>
      <TableCell>{row.ho_ten}</TableCell>
      <TableCell>{`Buổi ${row.buoi_goc.so_thu_tu}: ${row.buoi_goc.ten_buoi}`}</TableCell>
      <TableCell>{trangThaiHocBu(row)}</TableCell>
      <TableCell><OwedActions cohortId={cohortId} row={row} onChanged={onChanged} /></TableCell>
    </TableRow>
  );
}

function OwedCard({ cohortId, row, onChanged }: { cohortId: string; row: HocBuNo; onChanged: () => void }) {
  return (
    <li>
      <Card className="p-4">
        <p className="kieu-than-strong">{row.ho_ten}</p>
        <dl className="mt-2 flex flex-col gap-2 kieu-body-admin">
          <div>
            <dt className="text-text-secondary">Buổi nợ</dt>
            <dd>{`Buổi ${row.buoi_goc.so_thu_tu}: ${row.buoi_goc.ten_buoi}`}</dd>
          </div>
          <div>
            <dt className="text-text-secondary">Học bù</dt>
            <dd>{trangThaiHocBu(row)}</dd>
          </div>
        </dl>
        {row.trang_thai === "da_hoc" ? null : (
          <div className="mt-3">
            <OwedActions cohortId={cohortId} row={row} onChanged={onChanged} />
          </div>
        )}
      </Card>
    </li>
  );
}

/** `onChanged` báo cho nơi chứa khi xếp/huỷ thành công, để mục khác dựa vào học bù (bảng chứng nhận) tải lại. */
export function HocBuSection({ cohortId, onChanged }: { cohortId: string; onChanged?: () => void }) {
  const state = useAsync(`hoc-bu:${cohortId}`, () => getCohortHocBu(cohortId));
  const tuLg = useTuLg();
  if (state.status === "loading") {
    return <section aria-labelledby="hoc-bu-heading" className="mt-4"><h2 id="hoc-bu-heading" className="kieu-than-strong">Học bù …</h2></section>;
  }
  if (state.status === "error") {
    return (
      <section aria-labelledby="hoc-bu-heading" className="mt-4">
        <h2 id="hoc-bu-heading" className="kieu-than-strong">Học bù</h2>
        <InlineAlert tone="danger" className="mt-2">{HOC_BU_LOAD_ERROR}</InlineAlert>
        <Button type="button" variant="secondary" size="sm" onClick={state.reload} className="mt-2">Tải lại danh sách</Button>
      </section>
    );
  }
  const rows = state.data;
  const lamMoi = () => { state.reload(); onChanged?.(); };
  return (
    <section aria-labelledby="hoc-bu-heading" className="mt-4 rounded-lg border border-border p-3">
      <h2 id="hoc-bu-heading" className="kieu-than-strong">Học bù</h2>
      {rows.length === 0 ? (
        <p className="mt-2 kieu-body-admin">Chưa có học viên nào nợ buổi.</p>
      ) : (
        <div className="mt-3">
          {tuLg ? (
            <Table caption="Học viên nợ buổi và lịch học bù">
              <TableHead>
                <TableHeaderCell>Học viên</TableHeaderCell>
                <TableHeaderCell>Buổi nợ</TableHeaderCell>
                <TableHeaderCell>Học bù</TableHeaderCell>
                <TableHeaderCell>Thao tác</TableHeaderCell>
              </TableHead>
              <TableBody>
                {rows.map((row) => (
                  <OwedTableRow key={`${row.enrollment_id}:${row.buoi_goc.id}`} cohortId={cohortId} row={row} onChanged={lamMoi} />
                ))}
              </TableBody>
            </Table>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
              {rows.map((row) => (
                <OwedCard key={`${row.enrollment_id}:${row.buoi_goc.id}`} cohortId={cohortId} row={row} onChanged={lamMoi} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
