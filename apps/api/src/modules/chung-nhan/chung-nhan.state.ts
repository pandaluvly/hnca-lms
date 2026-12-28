import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { trangThaiHocBu } from "../hoc-bu/hoc-bu.state";
import { BAT_BUOC_NOP_BAI_SQL } from "./bat-buoc-nop-bai.sql";
import {
  evaluateGate,
  evaluateLearner,
  type CohortGate,
  type EligibilityReason,
  type HocBuBuoi,
  type LearnerEligibilityInput,
} from "./chung-nhan.eligibility";
import type { ChungNhanNguoiKy } from "./chung-nhan.pdf";

/**
 * Bộ đọc trạng thái chứng nhận của một lớp (khoá, người đủ điều kiện, lý do) dùng chung cho `ChungNhanService` và thẻ "Điểm danh"
 * của trang buổi quản trị. Là hàm thuần trên `tx`, không phải provider Nest: `CohortsModule` đọc được mà không import
 * `ChungNhanModule` (module này đã import `CohortsModule`).
 */
export const CHUC_DANH_KY = "Giảng viên";

export interface CohortFacts {
  tenKhoa: string;
  tenLop: string;
  gate: CohortGate;
  soBuoi: number;
  ngayBatDau: string | null;
  ngayKetThuc: string | null;
  ngayCap: string;
  nguoiKy: ChungNhanNguoiKy[];
  /** `nguoi_dung.id` cùng thứ tự `nguoiKy`; chỉ để tra ảnh chữ ký khi dựng PDF, không lưu vào snapshot. */
  nguoiKyIds: string[];
}

export interface LearnerRow {
  enrollmentId: bigint;
  userId: bigint;
  hoTen: string;
  email: string;
  enrollmentStatus: string;
  /** Đầu vào của `evaluateLearner` theo dữ liệu hiện tại; có cả với người đã có chứng nhận (`reasons` của họ luôn rỗng). */
  evalInput: LearnerEligibilityInput;
  reasons: EligibilityReason[];
  chungNhan: { id: bigint; ma: string; trangThai: string; ngayCap: string } | null;
}

export interface CohortState {
  facts: CohortFacts;
  learners: LearnerRow[];
  /** `cohort_sessions.id` (chuỗi) → số thứ tự buổi (1-based, buổi chưa huỷ theo ngày). */
  ordinalBySession: ReadonlyMap<string, number>;
}

export async function loadCohortState(tx: PrismaTransactionClient, cohortId: bigint): Promise<CohortState | null> {
  const cohortRows = await tx.$queryRaw<
    { status: string; ten_lop: string; ten_khoa: string; ngay_cap: string }[]
  >`SELECT c.status, c.title AS ten_lop, co.title AS ten_khoa,
           to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') AS ngay_cap
    FROM lop_hoc.cohorts c JOIN lop_hoc.courses co ON co.id = c.course_id
    WHERE c.id = ${cohortId}`;
  const cohort = cohortRows[0];
  if (!cohort) return null;

  const sessions = await tx.$queryRaw<
    { id: bigint; chua_ket_thuc: boolean; ngay: string; bat_buoc_nop_bai: boolean; ten_buoi: string }[]
  >`SELECT s.id, l.title AS ten_buoi,
           ${BAT_BUOC_NOP_BAI_SQL} AS bat_buoc_nop_bai,
           (s.session_date + make_interval(mins => s.duration_minutes) > now()) AS chua_ket_thuc,
           to_char(s.session_date AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') AS ngay
    FROM lop_hoc.cohort_sessions s
    JOIN lop_hoc.lessons l ON l.id = s.lesson_id
    LEFT JOIN lop_hoc.assignments a ON a.lesson_id = s.lesson_id
    WHERE s.cohort_id = ${cohortId} AND s.status <> 'cancelled'
    ORDER BY s.session_date, s.id`;
  const signers = await tx.$queryRaw<{ id: bigint; ho_ten: string }[]>`SELECT u.id, u.ho_ten
    FROM lop_hoc.trainer_assignments t JOIN he_thong.nguoi_dung u ON u.id = t.trainer_id
    WHERE t.cohort_id = ${cohortId} AND t.role = 'lead_trainer'
    ORDER BY t.assigned_at, t.id`;

  const gate = evaluateGate({
    cohortStatus: cohort.status,
    soBuoi: sessions.length,
    soBuoiChuaKetThuc: sessions.filter((session) => session.chua_ket_thuc).length,
    soGiangVien: signers.length,
  });

  const enrollments = await tx.$queryRaw<
    {
      id: bigint; user_id: bigint; ho_ten: string; email: string; status: string;
      cn_id: bigint | null; cn_ma: string | null; cn_trang_thai: string | null; cn_ngay_cap: string | null;
    }[]
  >`SELECT e.id, e.user_id, u.ho_ten, u.email, e.status,
           cn.id AS cn_id, cn.ma AS cn_ma, cn.trang_thai AS cn_trang_thai,
           to_char(cn.ngay_cap, 'YYYY-MM-DD') AS cn_ngay_cap
    FROM lop_hoc.enrollments e
    JOIN he_thong.nguoi_dung u ON u.id = e.user_id
    LEFT JOIN lop_hoc.chung_nhan cn ON cn.enrollment_id = e.id
    WHERE e.cohort_id = ${cohortId}
    ORDER BY u.ho_ten, e.id`;

  const sessionIds = sessions.map((session) => session.id);
  const attendance = await tx.$queryRaw<{ enrollment_id: bigint; cohort_session_id: bigint; status: string }[]>`
    SELECT a.enrollment_id, a.cohort_session_id, a.status
    FROM lop_hoc.attendance_records a
    JOIN lop_hoc.enrollments e ON e.id = a.enrollment_id
    WHERE e.cohort_id = ${cohortId} AND a.cohort_session_id = ANY(${sessionIds}::bigint[])`;
  const attendanceByEnrollment = new Map<string, Map<number, string>>();
  const ordinalBySession = new Map(sessionIds.map((id, index) => [id.toString(), index + 1]));
  for (const record of attendance) {
    const ordinal = ordinalBySession.get(record.cohort_session_id.toString());
    if (ordinal === undefined) continue;
    const key = record.enrollment_id.toString();
    const bySession = attendanceByEnrollment.get(key) ?? new Map<number, string>();
    bySession.set(ordinal, record.status);
    attendanceByEnrollment.set(key, bySession);
  }

  const submitted = await tx.$queryRaw<{ enrollment_id: bigint; cohort_session_id: bigint }[]>`
    SELECT DISTINCT sub.enrollment_id, s.id AS cohort_session_id
    FROM lop_hoc.assignment_submissions sub
    JOIN lop_hoc.enrollments e ON e.id = sub.enrollment_id
    JOIN lop_hoc.assignments a ON a.id = sub.assignment_id
    JOIN lop_hoc.cohort_sessions s ON s.lesson_id = a.lesson_id AND s.cohort_id = e.cohort_id
    WHERE e.cohort_id = ${cohortId} AND sub.status <> 'superseded' AND s.status <> 'cancelled'`;
  const submittedByEnrollment = new Map<string, Set<number>>();
  for (const record of submitted) {
    const ordinal = ordinalBySession.get(record.cohort_session_id.toString());
    if (ordinal === undefined) continue;
    const key = record.enrollment_id.toString();
    const bySession = submittedByEnrollment.get(key) ?? new Set<number>();
    bySession.add(ordinal);
    submittedByEnrollment.set(key, bySession);
  }

  const hocBuRows = await tx.$queryRaw<
    {
      hoc_bu_id: bigint; enrollment_id: bigint; buoi_goc_id: bigint; bu_huy: boolean; bu_da_ket_thuc: boolean; bu_diem_danh: string | null;
      lop_id: bigint; ten_lop: string; thoi_diem: Date; timezone: string;
    }[]
  >`
    SELECT hb.id AS hoc_bu_id, hb.enrollment_id, hb.buoi_goc_id, (bs.status = 'cancelled') AS bu_huy,
           bs.cohort_id AS lop_id, bc.title AS ten_lop, bs.session_date AS thoi_diem, bc.timezone,
           (bs.session_date + make_interval(mins => bs.duration_minutes) <= now()) AS bu_da_ket_thuc,
           ar.status AS bu_diem_danh
    FROM lop_hoc.hoc_bu hb
    JOIN lop_hoc.enrollments e ON e.id = hb.enrollment_id
    JOIN lop_hoc.cohort_sessions bs ON bs.id = hb.buoi_bu_id
    JOIN lop_hoc.cohorts bc ON bc.id = bs.cohort_id
    LEFT JOIN lop_hoc.attendance_records ar ON ar.enrollment_id = hb.enrollment_id AND ar.cohort_session_id = hb.buoi_bu_id
    WHERE e.cohort_id = ${cohortId} AND hb.trang_thai = 'da_xep'`;
  const hocBuByEnrollment = new Map<string, Map<number, ReturnType<typeof trangThaiHocBu>>>();
  const hocBuBuoiByEnrollment = new Map<string, Map<number, HocBuBuoi>>();
  for (const record of hocBuRows) {
    const ordinal = ordinalBySession.get(record.buoi_goc_id.toString());
    if (ordinal === undefined) continue;
    const key = record.enrollment_id.toString();
    const bySession = hocBuByEnrollment.get(key) ?? new Map();
    bySession.set(ordinal, trangThaiHocBu(record));
    hocBuByEnrollment.set(key, bySession);
    const buoiBySession = hocBuBuoiByEnrollment.get(key) ?? new Map<number, HocBuBuoi>();
    buoiBySession.set(ordinal, { lop_id: record.lop_id.toString(), ten_lop: record.ten_lop, thoi_diem: record.thoi_diem.toISOString(), timezone: record.timezone });
    hocBuBuoiByEnrollment.set(key, buoiBySession);
  }
  const tenBuoiByOrdinal = new Map(sessions.map((session, index) => [index + 1, session.ten_buoi]));

  const ordinals = sessionIds.map((_, index) => index + 1);
  const buoiBatBuocNopBai = sessions.flatMap((session, index) => (session.bat_buoc_nop_bai ? [index + 1] : []));
  const learners: LearnerRow[] = enrollments.map((row) => {
    const evalInput: LearnerEligibilityInput = {
      enrollmentStatus: row.status,
      sessions: ordinals,
      attendanceBySession: attendanceByEnrollment.get(row.id.toString()) ?? new Map(),
      hocBuBySession: hocBuByEnrollment.get(row.id.toString()) ?? new Map(),
      hocBuBuoiBySession: hocBuBuoiByEnrollment.get(row.id.toString()) ?? new Map(),
      tenBuoiBySession: tenBuoiByOrdinal,
      buoiBatBuocNopBai,
      buoiDaNopBai: submittedByEnrollment.get(row.id.toString()) ?? new Set(),
    };
    return {
      enrollmentId: row.id,
      userId: row.user_id,
      hoTen: row.ho_ten,
      email: row.email,
      enrollmentStatus: row.status,
      evalInput,
      reasons: row.cn_id !== null ? [] : evaluateLearner(evalInput),
      chungNhan: row.cn_id !== null
        ? { id: row.cn_id, ma: row.cn_ma!, trangThai: row.cn_trang_thai!, ngayCap: row.cn_ngay_cap! }
        : null,
    };
  });

  return {
    facts: {
      tenKhoa: cohort.ten_khoa,
      tenLop: cohort.ten_lop,
      gate,
      soBuoi: sessions.length,
      ngayBatDau: sessions[0]?.ngay ?? null,
      ngayKetThuc: sessions.at(-1)?.ngay ?? null,
      ngayCap: cohort.ngay_cap,
      nguoiKy: signers.map((signer) => ({ ho_ten: signer.ho_ten, chuc_danh: CHUC_DANH_KY })),
      nguoiKyIds: signers.map((signer) => signer.id.toString()),
    },
    learners,
    ordinalBySession,
  };
}

export const ATTENDANCE_STATUSES_SET_BY_STAFF = ["present", "late", "absent", "excused"] as const;
export type AttendanceStatusSetByStaff = (typeof ATTENDANCE_STATUSES_SET_BY_STAFF)[number];

export interface NguoiDaCapDanhGia {
  /** Có chứng nhận `hieu_luc`. */
  da_cap: boolean;
  /** Đã cấp, và theo dữ liệu hiện tại người này có lý do không đạt. */
  khong_con_du_dieu_kien: boolean;
  /**
   * Trạng thái mà nếu đặt cho buổi này thì người đã cấp bị thiếu điểm danh CỦA CHÍNH BUỔI NÀY (`thieu_diem_danh` đúng buổi này) mà hiện
   * chưa thiếu. Người chưa cấp, buổi đã huỷ, hoặc buổi đã được học bù: rỗng.
   */
  mat_dieu_kien_neu: AttendanceStatusSetByStaff[];
}

/**
 * Với mỗi ghi danh của lớp: đã có chứng nhận hiệu lực chưa, hiện còn đủ điều kiện không, và đặt trạng thái nào cho buổi `sessionId`
 * thì mất điều kiện. Chỉ đọc `state`; không đổi kết quả `list()`/`issue()` của `ChungNhanService`.
 */
export function danhGiaNguoiDaCap(state: CohortState, sessionId: bigint): Map<string, NguoiDaCapDanhGia> {
  const ordinal = state.ordinalBySession.get(sessionId.toString());
  const thieuBuoiNay = (reasons: EligibilityReason[]): boolean =>
    ordinal !== undefined && reasons.some((reason) => reason.code === "thieu_diem_danh" && reason.buoi === ordinal);

  const result = new Map<string, NguoiDaCapDanhGia>();
  for (const learner of state.learners) {
    const daCap = learner.chungNhan?.trangThai === "hieu_luc";
    if (!daCap) {
      result.set(learner.enrollmentId.toString(), { da_cap: false, khong_con_du_dieu_kien: false, mat_dieu_kien_neu: [] });
      continue;
    }
    const current = evaluateLearner(learner.evalInput);
    const matDieuKienNeu: AttendanceStatusSetByStaff[] = [];
    if (ordinal !== undefined && !thieuBuoiNay(current)) {
      for (const status of ATTENDANCE_STATUSES_SET_BY_STAFF) {
        const attendance = new Map(learner.evalInput.attendanceBySession);
        attendance.set(ordinal, status);
        if (thieuBuoiNay(evaluateLearner({ ...learner.evalInput, attendanceBySession: attendance }))) matDieuKienNeu.push(status);
      }
    }
    result.set(learner.enrollmentId.toString(), {
      da_cap: true,
      khong_con_du_dieu_kien: current.length > 0,
      mat_dieu_kien_neu: matDieuKienNeu,
    });
  }
  return result;
}
