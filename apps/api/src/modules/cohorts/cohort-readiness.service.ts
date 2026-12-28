import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { surveyFormForCourseSlug } from "@hnca/shared";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { BAT_BUOC_NHUNG_THIEU_BAI_SQL } from "../chung-nhan/bat-buoc-nop-bai.sql";
import type { CohortReadinessDto, ReadinessItemDto } from "./cohort-readiness.types";

interface CohortRow {
  status: string;
  zoom_auto: boolean;
  delivery_mode: string;
  zalo_group_invite_url: string | null;
  course_slug: string;
  course_id: bigint;
  co_giang_vien: boolean;
  co_tai_lieu: boolean;
}

interface SessionRow {
  thu_tu: number;
  da_toi_gio: boolean;
  co_phu_trach: boolean;
  co_phong: boolean;
  thieu_bai: boolean;
}

/**
 * Khung "Sẵn sàng khai giảng" của một lớp: chỉ đọc, mỗi mục là một phép kiểm trên dữ liệu có sẵn.
 *
 *  - phụ trách buổi = dòng `session_staff` vai `lead` (cùng nghĩa `missingLead` của phân công nhân sự và người làm host);
 *  - phòng Zoom = `meeting_url` không rỗng (cùng phép kiểm "thiếu địa điểm" của tổng quan quản trị); lớp `self_paced` không học qua Zoom nên mục này luôn đạt;
 *  - tài liệu trợ lý = tài liệu chưa xoá, đã nạp (`ingested`), của lớp hoặc của khoá (cùng phép kiểm "lớp chưa có tài liệu" của tổng quan);
 *  - khảo sát = học viên nộp được khảo sát cuối khoá, xem `khaoSatNopDuoc`;
 *  - bài tập = cùng biểu thức `BAT_BUOC_NHUNG_THIEU_BAI_SQL` với cổng chứng nhận.
 */
@Injectable()
export class CohortReadinessService {
  constructor(private readonly prisma: PrismaService) {}

  async getReadiness(cohortId: bigint): Promise<CohortReadinessDto> {
    return this.prisma.$transaction(async (tx) => {
      const cohorts = await tx.$queryRaw<CohortRow[]>`
        SELECT c.status, c.zoom_auto, c.delivery_mode, c.zalo_group_invite_url, c.course_id, co.slug AS course_slug,
               EXISTS (
                 SELECT 1 FROM lop_hoc.trainer_assignments t
                  WHERE t.cohort_id = c.id AND t.role = 'lead_trainer'
               ) AS co_giang_vien,
               EXISTS (
                 SELECT 1 FROM lop_hoc.knowledge_documents d
                  WHERE d.deleted_at IS NULL AND d.ingest_status = 'ingested'
                    AND ((d.scope = 'cohort' AND d.cohort_id = c.id) OR (d.scope = 'course' AND d.course_id = c.course_id))
               ) AS co_tai_lieu
          FROM lop_hoc.cohorts c
          JOIN lop_hoc.courses co ON co.id = c.course_id
         WHERE c.id = ${cohortId}`;
      const cohort = cohorts[0];
      if (!cohort) throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });

      const sessions = await tx.$queryRaw<SessionRow[]>`
        SELECT (ROW_NUMBER() OVER (ORDER BY s.session_date, s.id))::int AS thu_tu,
               (s.session_date <= now()) AS da_toi_gio,
               EXISTS (
                 SELECT 1 FROM lop_hoc.session_staff st WHERE st.cohort_session_id = s.id AND st.role = 'lead'
               ) AS co_phu_trach,
               (btrim(COALESCE(s.meeting_url, '')) <> '') AS co_phong,
               ${BAT_BUOC_NHUNG_THIEU_BAI_SQL} AS thieu_bai
          FROM lop_hoc.cohort_sessions s
          LEFT JOIN lop_hoc.assignments a ON a.lesson_id = s.lesson_id
         WHERE s.cohort_id = ${cohortId} AND s.status <> 'cancelled'
         ORDER BY s.session_date, s.id`;

      const formCode = surveyFormForCourseSlug(cohort.course_slug);
      const coKhaoSat = formCode !== null && (await khaoSatNopDuoc(tx, formCode, cohortId));

      return buildReadiness(cohort, sessions, coKhaoSat);
    });
  }
}

/**
 * Học viên lớp `cohortId` nộp được khảo sát của form `formCode` khi form có bản `v1` đã phát hành và lớp chưa bị đóng form
 * (`form_assignments.is_active = false` chặn nộp ở `KhaoSatService.submit`). Lớp chưa có dòng `form_assignments` vẫn nộp
 * được, vì `KhaoSatService` tự tạo dòng đó lần đầu có người mở.
 */
export async function khaoSatNopDuoc(tx: Prisma.TransactionClient, formCode: string, cohortId: bigint): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ da_phat_hanh: boolean; da_dong: boolean }>>`
    SELECT EXISTS (
             SELECT 1 FROM lop_hoc.form_versions v JOIN lop_hoc.forms f ON f.id = v.form_id
              WHERE f.code = ${formCode} AND v.version_code = 'v1' AND v.status = 'published'
           ) AS da_phat_hanh,
           EXISTS (
             SELECT 1 FROM lop_hoc.form_assignments fa
               JOIN lop_hoc.form_versions v ON v.id = fa.form_version_id
               JOIN lop_hoc.forms f ON f.id = v.form_id
              WHERE f.code = ${formCode} AND v.version_code = 'v1'
                AND fa.target_type = 'cohort' AND fa.target_id = ${cohortId}
                AND fa.response_mode = 'student_choice' AND NOT fa.is_active
           ) AS da_dong`;
  return rows[0]?.da_phat_hanh === true && rows[0].da_dong === false;
}

function buoiThieu(sessions: SessionRow[], thieu: (s: SessionRow) => boolean): number[] {
  return sessions.filter(thieu).map((s) => s.thu_tu);
}

function muc(ma: ReadinessItemDto["ma"], dat: boolean, extra: Partial<ReadinessItemDto> = {}, khiChuaDat: "thieu" | "luu_y" = "thieu"): ReadinessItemDto {
  return dat ? { ma, trang_thai: "dat" } : { ma, trang_thai: khiChuaDat, ...extra };
}

function buildReadiness(cohort: CohortRow, sessions: SessionRow[], coKhaoSat: boolean): CohortReadinessDto {
  const khongPhuTrach = buoiThieu(sessions, (s) => !s.co_phu_trach);
  const canPhong = cohort.delivery_mode === "live" && !cohort.zoom_auto;
  const khongPhong = canPhong ? buoiThieu(sessions, (s) => !s.co_phong) : [];
  const thieuBai = buoiThieu(sessions, (s) => s.thieu_bai);
  return {
    da_bat_dau: sessions[0]?.da_toi_gio === true,
    muc: [
      muc("mo_ghi_danh", cohort.status !== "draft"),
      muc("lich_buoi", sessions.length > 0),
      muc("giang_vien", cohort.co_giang_vien),
      muc("phu_trach_buoi", khongPhuTrach.length === 0, { so_luong: khongPhuTrach.length, buoi: khongPhuTrach }),
      muc("zoom", khongPhong.length === 0, { buoi: khongPhong }),
      muc("nhom_zalo", cohort.zalo_group_invite_url !== null && cohort.zalo_group_invite_url.trim() !== ""),
      muc("bai_tap", thieuBai.length === 0, { buoi: thieuBai }),
      muc("khao_sat", coKhaoSat),
      muc("tai_lieu_tro_ly", cohort.co_tai_lieu, {}, "luu_y"),
    ],
  };
}
