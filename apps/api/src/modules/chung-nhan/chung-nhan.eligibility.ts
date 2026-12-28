export type CohortGateReason = "lop_da_luu_tru" | "khong_co_buoi_hoc" | "con_buoi_chua_ket_thuc" | "chua_co_giang_vien";

export interface CohortGateInput {
  cohortStatus: string;
  soBuoi: number;
  soBuoiChuaKetThuc: number;
  soGiangVien: number;
}

export interface CohortGate {
  open: boolean;
  ly_do: CohortGateReason[];
}

export function evaluateGate(input: CohortGateInput): CohortGate {
  const reasons: CohortGateReason[] = [];
  if (input.cohortStatus === "archived") reasons.push("lop_da_luu_tru");
  if (input.soBuoi === 0) reasons.push("khong_co_buoi_hoc");
  else if (input.soBuoiChuaKetThuc > 0) reasons.push("con_buoi_chua_ket_thuc");
  if (input.soGiangVien === 0) reasons.push("chua_co_giang_vien");
  return { open: reasons.length === 0, ly_do: reasons };
}

import type { TrangThaiHocBu } from "../hoc-bu/hoc-bu.state";

/** Buổi học bù đã xếp cho một buổi vắng: lớp chứa buổi bù, thời điểm (ISO) và timezone của lớp đó. */
export interface HocBuBuoi {
  lop_id: string;
  ten_lop: string;
  thoi_diem: string;
  timezone: string;
}

export type EligibilityReason =
  | { code: "thieu_diem_danh"; buoi: number; ten_buoi: string; trang_thai: string; hoc_bu: TrangThaiHocBu; hoc_bu_buoi: HocBuBuoi | null }
  | { code: "chua_nop_bai"; buoi: number }
  | { code: "ghi_danh_khong_hop_le"; trang_thai: string };

export interface LearnerEligibilityInput {
  enrollmentStatus: string;
  /** Số thứ tự buổi (1-based, theo ngày) của các buổi chưa huỷ. */
  sessions: number[];
  /** Trạng thái điểm danh theo số thứ tự buổi; buổi vắng khoá là chưa ghi. */
  attendanceBySession: ReadonlyMap<number, string>;
  /** Trạng thái học bù của từng buổi vắng đã có lịch; buổi `da_hoc` được tính là đã dự. */
  hocBuBySession: ReadonlyMap<number, TrangThaiHocBu>;
  /** Lớp và thời điểm của buổi học bù đã xếp theo số thứ tự buổi vắng. */
  hocBuBuoiBySession: ReadonlyMap<number, HocBuBuoi>;
  /** Tên buổi theo số thứ tự. */
  tenBuoiBySession: ReadonlyMap<number, string>;
  /** Số thứ tự các buổi bắt buộc nộp bài (buổi chưa huỷ, cờ bắt buộc bật, bài học có bài tập). */
  buoiBatBuocNopBai: number[];
  /** Số thứ tự các buổi mà học viên có bài nộp chưa bị thay thế. */
  buoiDaNopBai: ReadonlySet<number>;
}

const ATTENDED = new Set(["present", "late"]);
const ELIGIBLE_ENROLLMENT = new Set(["active", "completed"]);

/** Học viên chỉ đủ điều kiện khi `ly_do` rỗng; cổng lớp được xét riêng ở `evaluateGate`. */
export function evaluateLearner(input: LearnerEligibilityInput): EligibilityReason[] {
  if (!ELIGIBLE_ENROLLMENT.has(input.enrollmentStatus)) {
    return [{ code: "ghi_danh_khong_hop_le", trang_thai: input.enrollmentStatus }];
  }
  const reasons: EligibilityReason[] = [];
  for (const buoi of input.sessions) {
    const status = input.attendanceBySession.get(buoi);
    const hocBu = input.hocBuBySession.get(buoi) ?? "chua_xep";
    if ((status === undefined || !ATTENDED.has(status)) && hocBu !== "da_hoc") {
      reasons.push({
        code: "thieu_diem_danh",
        buoi,
        ten_buoi: input.tenBuoiBySession.get(buoi) ?? "",
        trang_thai: status ?? "chua_ghi",
        hoc_bu: hocBu,
        hoc_bu_buoi: input.hocBuBuoiBySession.get(buoi) ?? null,
      });
    }
  }
  for (const buoi of input.buoiBatBuocNopBai) {
    if (!input.buoiDaNopBai.has(buoi)) reasons.push({ code: "chua_nop_bai", buoi });
  }
  return reasons;
}
