"use client";

/**
 * Khối "Đã nhắn Bé Thông x/y" của một lớp (R-46): học viên đang học đã liên kết Zalo với Bé Thông
 * hay chưa. Dùng ở `/quan-tri/[cohortId]` và `/giang-vien/[cohortId]`; lỗi tải chỉ hiện trong khối,
 * không làm hỏng màn lịch buổi. `canSendReminders` (chỉ trang quản trị) bật nút gửi email nhắc.
 */

import { useState } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "@/components/ui/table";
import { ApiError, getCohortZaloLinkStatus, sendZaloLinkReminders } from "@/lib/api";
import { formatShortDate, GIO_VIET_NAM } from "@/lib/format";
import { useAsync } from "@/lib/use-async";
import { useTuLg } from "@/lib/use-tu-lg";

function reminderErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.code === "TOO_MANY_REQUESTS") return "Lớp này vừa được gửi nhắc trong vòng 1 giờ. Hãy thử lại sau.";
  if (error instanceof ApiError && error.code === "COHORT_MISSING_ZALO_GROUP") return "Lớp chưa có link nhóm Zalo. Hãy nhập link nhóm trước khi gửi nhắc.";
  return "Chưa gửi được email nhắc. Hãy thử lại.";
}

type HocVienZalo = { linked: boolean; linked_at: string | null; last_reminder_sent_at: string | null };

function daNhan(student: HocVienZalo): string {
  return student.linked && student.linked_at !== null ? `✓ ${formatShortDate(student.linked_at, GIO_VIET_NAM)}` : "—";
}

function nhacGanNhat(student: HocVienZalo): string {
  return student.last_reminder_sent_at === null ? "—" : formatShortDate(student.last_reminder_sent_at, GIO_VIET_NAM);
}

function ReminderButton({ cohortId, unlinkedCount, reload }: { cohortId: string; unlinkedCount: number; reload: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    if (sending) return;
    setSending(true);
    setMessage(null);
    setError(null);
    try {
      const result = await sendZaloLinkReminders(cohortId);
      setMessage(
        result.skipped_recent > 0
          ? `Đã xếp hàng ${result.queued} email nhắc. Bỏ qua ${result.skipped_recent} học viên đã được nhắc hôm nay.`
          : `Đã xếp hàng ${result.queued} email nhắc.`,
      );
      setConfirming(false);
      reload();
    } catch (loi) {
      setError(reminderErrorMessage(loi));
    } finally {
      setSending(false);
    }
  }

  if (unlinkedCount === 0) return null;
  return (
    <div className="mt-3">
      <button type="button" onClick={() => { setMessage(null); setError(null); setConfirming(true); }} className="min-h-11 rounded border border-border px-3 kieu-body-admin font-medium">
        Gửi lại email nhắc liên kết
      </button>
      <Dialog
        open={confirming}
        busy={sending}
        onClose={() => { setConfirming(false); setError(null); }}
        title={`Gửi email nhắc cho ${unlinkedCount} học viên chưa nhắn Bé Thông?`}
        confirm={{ label: "Gửi email nhắc", onClick: () => void send(), loading: sending, loadingText: "Đang gửi…" }}
      >
        {error === null ? null : <InlineAlert tone="danger">{error}</InlineAlert>}
      </Dialog>
      {message === null ? null : <p role="status" className="mt-2 kieu-caption">{message}</p>}
    </div>
  );
}

export function ZaloLinkStatusSection({ cohortId, canSendReminders = false }: { cohortId: string; canSendReminders?: boolean }) {
  const state = useAsync(`zalo-link-status:${cohortId}`, () => getCohortZaloLinkStatus(cohortId));
  const tuLg = useTuLg();

  return (
    <section aria-labelledby="zalo-link-status-heading" className="mt-4 rounded-lg border border-border p-3">
      {state.status === "loading" ? (
        <h2 id="zalo-link-status-heading" className="kieu-than-strong">Đã nhắn Bé Thông …</h2>
      ) : state.status === "error" ? (
        <>
          <h2 id="zalo-link-status-heading" className="kieu-than-strong">Đã nhắn Bé Thông</h2>
          <InlineAlert tone="danger" className="mt-2">Chưa tải được danh sách học viên đã nhắn Bé Thông.</InlineAlert>
          <button type="button" onClick={state.reload} className="mt-2 min-h-11 rounded border border-border px-3 kieu-body-admin">Tải lại danh sách</button>
        </>
      ) : (
        <>
          <h2 id="zalo-link-status-heading" className="kieu-than-strong">
            Đã nhắn Bé Thông {state.data.linked_count}/{state.data.total}
          </h2>
          {canSendReminders ? (
            <ReminderButton cohortId={cohortId} unlinkedCount={state.data.total - state.data.linked_count} reload={state.reload} />
          ) : null}
          {state.data.total === 0 ? (
            <p className="mt-2 kieu-caption text-muted-foreground">Lớp chưa có học viên đang học.</p>
          ) : (
            <div className="mt-3">
              {tuLg ? (
                <Table caption="Học viên đã nhắn Bé Thông">
                  <TableHead>
                    <TableHeaderCell>Học viên</TableHeaderCell>
                    <TableHeaderCell>Đã nhắn Bé Thông</TableHeaderCell>
                    <TableHeaderCell>Nhắc gần nhất</TableHeaderCell>
                  </TableHead>
                  <TableBody>
                    {state.data.students.map((student) => (
                      <TableRow key={student.enrollment_id}>
                        <TableCell>{student.ho_ten}</TableCell>
                        <TableCell>{daNhan(student)}</TableCell>
                        <TableCell>{nhacGanNhat(student)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {state.data.students.map((student) => (
                    <li key={student.enrollment_id}>
                      <Card className="p-3">
                        <p className="kieu-body-admin font-medium">{student.ho_ten}</p>
                        <dl className="mt-2 grid grid-cols-2 gap-3 kieu-body-admin">
                          <div>
                            <dt className="text-text-secondary">Đã nhắn Bé Thông</dt>
                            <dd>{daNhan(student)}</dd>
                          </div>
                          <div>
                            <dt className="text-text-secondary">Nhắc gần nhất</dt>
                            <dd>{nhacGanNhat(student)}</dd>
                          </div>
                        </dl>
                      </Card>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
