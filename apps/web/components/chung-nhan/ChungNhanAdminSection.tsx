"use client";

/**
 * Tab "Chứng nhận" của một lớp (`/quan-tri/[cohortId]`): điều kiện từng học viên, nút cấp hàng loạt
 * cho người đủ điều kiện chưa có chứng nhận, và thu hồi (bắt buộc lý do). Điều kiện do API tính,
 * màn này chỉ hiển thị.
 */

import { useRef, useState } from "react";
import { ApiError, getCohortChungNhan, issueCohortChungNhan, revokeChungNhan } from "@/lib/api";
import { formatFullDate, formatShortDate, formatTime, GIO_VIET_NAM } from "@/lib/format";
import { useAsync } from "@/lib/use-async";
import type { ChungNhanAdmin, ChungNhanLyDo } from "@/lib/schemas";
import {
  CHUNG_NHAN_GATE_LY_DO,
  CHUNG_NHAN_ISSUE_ERROR,
  CHUNG_NHAN_REVOKE_ERROR,
  CHUNG_NHAN_REVOKE_NEED_REASON,
} from "@/lib/messages";

const ATTENDANCE_LABEL: Record<string, string> = {
  absent: "vắng",
  excused: "vắng có phép",
  unknown: "chưa rõ",
  chua_ghi: "chưa ghi điểm danh",
};

const ENROLLMENT_LABEL: Record<string, string> = {
  pending: "chờ xác nhận",
  suspended: "tạm dừng",
  withdrawn: "đã rút",
  deferred: "bảo lưu",
  transferred: "đã chuyển lớp",
  refunded: "đã hoàn tiền",
};

/** Giờ buổi bù theo múi giờ của lớp chứa buổi bù. */
function gioNgay(iso: string, timeZone: string): string {
  return `${formatTime(iso, timeZone)} ${formatFullDate(iso, timeZone)}`;
}

type ThieuDiemDanh = Extract<ChungNhanLyDo, { code: "thieu_diem_danh" }>;

function hocBuGhiChu(reason: ThieuDiemDanh): string | null {
  const buoi = reason.hoc_bu_buoi;
  switch (reason.hoc_bu) {
    case "chua_xep":
      return "chưa xếp học bù";
    case "da_xep":
      return buoi === null ? "đã xếp học bù" : `đã xếp học bù cùng lớp ${buoi.ten_lop}, ${gioNgay(buoi.thoi_diem, buoi.timezone)}`;
    case "vang_buoi_bu":
      return buoi === null ? "vắng ở buổi bù" : `vắng ở buổi bù lớp ${buoi.ten_lop}, ${gioNgay(buoi.thoi_diem, buoi.timezone)}`;
    case "buoi_bu_bi_huy":
      return "buổi học bù đã bị huỷ";
    case "da_hoc":
      return null;
  }
}

function lyDoText(reason: ChungNhanLyDo): string {
  if (reason.code === "thieu_diem_danh") {
    const hocBu = hocBuGhiChu(reason);
    const ten = reason.ten_buoi === "" ? "" : ` (${reason.ten_buoi})`;
    return `Buổi ${reason.buoi}${ten}: ${ATTENDANCE_LABEL[reason.trang_thai] ?? reason.trang_thai}${hocBu === null ? "" : ` — ${hocBu}`}`;
  }
  if (reason.code === "chua_nop_bai") return `Chưa nộp bài buổi ${reason.buoi}`;
  return `Ghi danh không hợp lệ: ${ENROLLMENT_LABEL[reason.trang_thai] ?? reason.trang_thai}`;
}

type Learner = ChungNhanAdmin["learners"][number];

function RevokeRow({ certificateId, onDone }: { certificateId: string; onDone: () => void }) {
  const [lyDo, setLyDo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  async function submit() {
    const trimmed = lyDo.trim();
    if (trimmed === "") {
      setError(CHUNG_NHAN_REVOKE_NEED_REASON);
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await revokeChungNhan(certificateId, trimmed);
      onDone();
    } catch {
      setError(CHUNG_NHAN_REVOKE_ERROR);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 rounded border border-border p-2">
      <label className="block kieu-body-admin font-medium" htmlFor={`thu-hoi-${certificateId}`}>Lý do thu hồi</label>
      <textarea
        id={`thu-hoi-${certificateId}`}
        value={lyDo}
        onChange={(event) => setLyDo(event.target.value)}
        maxLength={500}
        rows={2}
        className="mt-1 w-full rounded border border-border p-2 kieu-body-admin"
      />
      {error === null ? null : <p role="alert" className="mt-1 kieu-caption text-destructive">{error}</p>}
      <button
        type="button"
        onClick={() => void submit()}
        disabled={busy}
        className="mt-2 min-h-11 rounded bg-destructive px-4 kieu-body-admin font-medium text-destructive-foreground disabled:cursor-not-allowed disabled:bg-surface-disabled disabled:text-text-on-disabled"
      >
        {busy ? "Đang thu hồi…" : "Xác nhận thu hồi"}
      </button>
    </div>
  );
}

function LearnerStatus({ learner }: { learner: Learner }) {
  const cert = learner.chung_nhan;
  if (cert !== null) {
    return (
      <span>
        <a href={`/chung-nhan/${encodeURIComponent(cert.ma)}`} className="font-medium text-primary underline">{cert.ma}</a>
        {" · "}
        {cert.trang_thai === "hieu_luc" ? "Hiệu lực" : "Đã thu hồi"}
        {" · "}
        {formatShortDate(cert.ngay_cap, GIO_VIET_NAM)}
      </span>
    );
  }
  if (learner.du_dieu_kien) return <span>Đủ điều kiện</span>;
  return (
    <ul className="list-disc pl-4">
      {learner.ly_do.map((reason, index) => (
        <li key={index}>{lyDoText(reason)}</li>
      ))}
    </ul>
  );
}

/** `lanTai` tăng thì bảng tải lại (nơi chứa đổi dữ liệu mà điều kiện chứng nhận dựa vào, vd học bù). */
export function ChungNhanAdminSection({ cohortId, lanTai = 0 }: { cohortId: string; lanTai?: number }) {
  const state = useAsync(`chung-nhan:${cohortId}:${lanTai}`, () => getCohortChungNhan(cohortId));
  const [issuing, setIssuing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const inFlight = useRef(false);

  async function issue() {
    if (inFlight.current) return;
    inFlight.current = true;
    setIssuing(true);
    setMessage(null);
    try {
      const result = await issueCohortChungNhan(cohortId);
      setMessage(`Đã cấp ${result.issued.length} chứng nhận.`);
      setConfirming(false);
      state.reload();
    } catch (error) {
      setMessage(error instanceof ApiError && error.status === 403 ? "Tài khoản này không có quyền cấp chứng nhận." : CHUNG_NHAN_ISSUE_ERROR);
    } finally {
      inFlight.current = false;
      setIssuing(false);
    }
  }

  if (state.status === "loading") {
    return <section aria-labelledby="chung-nhan-heading" className="mt-4"><h2 id="chung-nhan-heading" className="kieu-than-strong">Chứng nhận …</h2></section>;
  }
  if (state.status === "error") {
    return (
      <section aria-labelledby="chung-nhan-heading" className="mt-4">
        <h2 id="chung-nhan-heading" className="kieu-than-strong">Chứng nhận</h2>
        <p role="alert" className="mt-2 kieu-caption text-destructive">Chưa tải được danh sách chứng nhận của lớp.</p>
        <button type="button" onClick={state.reload} className="mt-2 min-h-11 rounded border border-border px-3 kieu-body-admin">Tải lại danh sách</button>
      </section>
    );
  }

  const { data } = state;
  const count = data.so_du_dieu_kien;
  return (
    <section aria-labelledby="chung-nhan-heading" className="mt-4 rounded-lg border border-border p-3">
      <h2 id="chung-nhan-heading" className="kieu-than-strong">Chứng nhận hoàn thành — {data.cohort.ten_khoa}</h2>
      {data.gate.open ? null : (
        <div role="status" className="mt-2 kieu-body-admin">
          <p>Chưa cấp được chứng nhận cho lớp này:</p>
          <ul className="list-disc pl-5">
            {data.gate.ly_do.map((code) => (
              <li key={code}>{CHUNG_NHAN_GATE_LY_DO[code] ?? code}</li>
            ))}
          </ul>
        </div>
      )}
      {confirming ? (
        <div className="mt-3 rounded border border-border p-2">
          <p className="kieu-body-admin">
            Cấp chứng nhận cho {count} học viên đủ điều kiện? Mỗi học viên sẽ nhận một email kèm chứng nhận PDF.
          </p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={() => void issue()} disabled={issuing} className="min-h-11 rounded bg-primary px-4 kieu-body-admin font-medium text-primary-foreground disabled:cursor-not-allowed disabled:bg-surface-disabled disabled:text-text-on-disabled">
              {issuing ? "Đang cấp…" : "Xác nhận cấp"}
            </button>
            <button type="button" onClick={() => setConfirming(false)} disabled={issuing} className="min-h-11 rounded border border-border px-4 kieu-body-admin disabled:cursor-not-allowed disabled:border-border-disabled disabled:bg-surface-disabled disabled:text-text-on-disabled">Huỷ</button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => { setMessage(null); setConfirming(true); }}
          disabled={!data.gate.open || count === 0}
          className="mt-3 min-h-11 rounded bg-primary px-4 kieu-body-admin font-medium text-primary-foreground disabled:cursor-not-allowed disabled:bg-surface-disabled disabled:text-text-on-disabled"
        >
          {`Cấp chứng nhận cho ${count} học viên đủ điều kiện`}
        </button>
      )}
      {message === null ? null : <p role="status" className="mt-2 kieu-caption">{message}</p>}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-left kieu-body-admin">
          <thead>
            <tr className="text-muted-foreground">
              <th scope="col" className="py-1 pr-3 font-medium">Học viên</th>
              <th scope="col" className="py-1 pr-3 font-medium">Tình trạng</th>
              <th scope="col" className="py-1 font-medium">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {data.learners.map((learner) => {
              const cert = learner.chung_nhan;
              return (
                <tr key={learner.enrollment_id} className="border-t border-border align-top">
                  <td className="py-1.5 pr-3">{learner.ho_ten}</td>
                  <td className="py-1.5 pr-3"><LearnerStatus learner={learner} /></td>
                  <td className="py-1.5">
                    {cert !== null && cert.trang_thai === "hieu_luc" ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setRevokingId(revokingId === cert.id ? null : cert.id)}
                          className="min-h-11 rounded border border-border px-3 kieu-body-admin"
                        >
                          Thu hồi {learner.ho_ten}
                        </button>
                        {revokingId === cert.id ? (
                          <RevokeRow
                            certificateId={cert.id}
                            onDone={() => {
                              setRevokingId(null);
                              state.reload();
                            }}
                          />
                        ) : null}
                      </>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
