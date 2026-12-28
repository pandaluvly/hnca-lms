import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import type { EnvConfig } from "../../common/config/env.schema";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { generateMa, normalizeMa } from "./chung-nhan.code";
import { chungNhanEventId } from "./chung-nhan.event-id";
import { loadCohortState, type CohortState, type LearnerRow } from "./chung-nhan.state";
import { renderChungNhanPdf, type ChungNhanNguoiKy, type ChungNhanTaiSan } from "./chung-nhan.pdf";
import { ChungNhanTaiSanService } from "./chung-nhan-tai-san";

const MA_RETRY_LIMIT = 3;
/**
 * Transaction cấp ghi mỗi học viên một PDF ~1,3 MB (nền ảnh + font nhúng đầy đủ). Đo trên DB test: 30 PDF qua `pg`
 * thuần mất ~2,5 s, qua Prisma chậm hơn ⇒ timeout mặc định 5 s của Prisma không đủ cho một lớp đông.
 */
const ISSUE_TX_TIMEOUT_MS = 60_000;

const isoToVn = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

function isMaCollision(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  const meta = error.meta as { target?: unknown; constraint?: unknown } | undefined;
  const text = JSON.stringify(meta ?? {});
  return (error.code === "P2002" || error.code === "P2010") && (text.includes("chung_nhan_ma_key") || text.includes("Key (ma)="));
}

function notFound(): HncaException {
  return new HncaException({ code: "NOT_FOUND", message: "Certificate not found." });
}

@Injectable()
export class ChungNhanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterService,
    private readonly outbox: OutboxWriterService,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly taiSan: ChungNhanTaiSanService,
  ) {}

  /** Điểm tiêm của test: sinh mã chứng nhận mới cho mỗi lần dựng PDF. */
  protected newMa(): string {
    return generateMa();
  }

  private loadState(tx: PrismaTransactionClient, cohortId: bigint): Promise<CohortState | null> {
    return loadCohortState(tx, cohortId);
  }

  private isEligible(state: CohortState, learner: LearnerRow): boolean {
    return state.facts.gate.open && learner.chungNhan === null && learner.reasons.length === 0;
  }

  async list(cohortId: bigint) {
    const state = await this.prisma.$transaction((tx) => this.loadState(tx, cohortId));
    if (!state) throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
    const eligible = state.learners.filter((learner) => this.isEligible(state, learner));
    return {
      cohort: { ten_khoa: state.facts.tenKhoa, ten_lop: state.facts.tenLop, so_buoi: state.facts.soBuoi },
      gate: state.facts.gate,
      so_du_dieu_kien: eligible.length,
      learners: state.learners.map((learner) => ({
        enrollment_id: learner.enrollmentId.toString(),
        ho_ten: learner.hoTen,
        email: learner.email,
        trang_thai_ghi_danh: learner.enrollmentStatus,
        du_dieu_kien: this.isEligible(state, learner),
        ly_do: learner.reasons,
        chung_nhan: learner.chungNhan && {
          id: learner.chungNhan.id.toString(),
          ma: learner.chungNhan.ma,
          trang_thai: learner.chungNhan.trangThai,
          ngay_cap: learner.chungNhan.ngayCap,
        },
      })),
    };
  }

  private async renderFor(state: CohortState, learner: LearnerRow, ma: string, taiSan: ChungNhanTaiSan): Promise<Uint8Array> {
    const { facts } = state;
    return renderChungNhanPdf(
      {
        ho_ten: learner.hoTen,
        ten_khoa: facts.tenKhoa,
        ten_lop: facts.tenLop,
        so_buoi: facts.soBuoi,
        ngay_bat_dau: isoToVn(facts.ngayBatDau!),
        ngay_ket_thuc: isoToVn(facts.ngayKetThuc!),
        ngay_cap: isoToVn(facts.ngayCap),
        ma,
        nguoi_ky: facts.nguoiKy.map((signer, index) => ({ ...signer, nguoi_dung_id: facts.nguoiKyIds[index] })),
      },
      { webBaseUrl: this.config.get("HNCA_WEB_BASE_URL", { infer: true }), taiSan },
    );
  }

  /** Khoá snapshot: nếu bất kỳ trường nào đổi giữa lúc render và lúc ghi, PDF đã render không còn đúng. */
  private snapshotKey(state: CohortState, learner: LearnerRow): string {
    const { facts } = state;
    return JSON.stringify([
      learner.hoTen, facts.tenKhoa, facts.tenLop, facts.soBuoi,
      facts.ngayBatDau, facts.ngayKetThuc, facts.ngayCap, facts.nguoiKy, facts.nguoiKyIds,
    ]);
  }

  async issue(cohortId: bigint, actorId: bigint, audit: AuditContext, correlationId?: string) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.issueOnce(cohortId, actorId, audit, correlationId);
      } catch (error) {
        if (!isMaCollision(error) || attempt >= MA_RETRY_LIMIT) throw error;
      }
    }
  }

  private async issueOnce(cohortId: bigint, actorId: bigint, audit: AuditContext, correlationId?: string) {
    const before = await this.prisma.$transaction((tx) => this.loadState(tx, cohortId));
    if (!before) throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });

    const rendered = new Map<string, { ma: string; pdf: Uint8Array; key: string }>();
    let taiSan: ChungNhanTaiSan | undefined;
    for (const learner of before.learners) {
      if (!this.isEligible(before, learner)) continue;
      const ma = this.newMa();
      taiSan ??= await this.taiSan.load();
      rendered.set(learner.enrollmentId.toString(), {
        ma,
        pdf: await this.renderFor(before, learner, ma, taiSan),
        key: this.snapshotKey(before, learner),
      });
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM lop_hoc.enrollments WHERE cohort_id = ${cohortId} ORDER BY id FOR UPDATE`;
      const state = await this.loadState(tx, cohortId);
      if (!state) throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });

      const issued: { enrollment_id: string; ma: string }[] = [];
      let skipped = state.learners.filter((learner) => learner.chungNhan !== null).length;
      for (const learner of state.learners) {
        if (!this.isEligible(state, learner)) continue;
        const prepared = rendered.get(learner.enrollmentId.toString());
        if (!prepared || prepared.key !== this.snapshotKey(state, learner)) continue;
        const { facts } = state;
        const inserted = await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO lop_hoc.chung_nhan
            (enrollment_id, ma, ho_ten, ten_khoa, ten_lop, so_buoi, ngay_bat_dau, ngay_ket_thuc, ngay_cap, nguoi_ky, pdf, cap_by)
          VALUES (${learner.enrollmentId}, ${prepared.ma}, ${learner.hoTen}, ${facts.tenKhoa}, ${facts.tenLop}, ${facts.soBuoi},
                  ${facts.ngayBatDau}::date, ${facts.ngayKetThuc}::date, ${facts.ngayCap}::date,
                  ${JSON.stringify(facts.nguoiKy)}::jsonb, ${Buffer.from(prepared.pdf)}, ${actorId})
          ON CONFLICT (enrollment_id) DO NOTHING
          RETURNING id`;
        const row = inserted[0];
        if (!row) {
          skipped += 1;
          continue;
        }
        issued.push({ enrollment_id: learner.enrollmentId.toString(), ma: prepared.ma });
        await this.outbox.emit(tx, {
          eventType: "chung_nhan.issued",
          aggregateId: row.id,
          eventId: chungNhanEventId(row.id),
          payload: {
            chung_nhan_id: row.id.toString(),
            cohort_id: cohortId.toString(),
            user_id: learner.userId.toString(),
          },
          correlationId,
        });
      }

      if (issued.length > 0) {
        await this.audit.write(tx, {
          actorId: audit.actorId,
          kenh: audit.kenh,
          action: "web.chung_nhan.issue",
          resourceType: "cohort",
          resourceId: cohortId,
          beforeState: null,
          afterState: { issued: issued.length, skipped_already_issued: skipped },
          ipAddress: audit.ipAddress,
          userAgent: audit.userAgent,
        });
      }
      return { issued, skipped_already_issued: skipped };
    }, { timeout: ISSUE_TX_TIMEOUT_MS });
  }

  async revoke(id: bigint, lyDo: string, actorId: bigint, audit: AuditContext) {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.$queryRaw<{ id: bigint; ma: string; thu_hoi_at: Date }[]>`
        UPDATE lop_hoc.chung_nhan
        SET trang_thai = 'da_thu_hoi', thu_hoi_at = now(), thu_hoi_by = ${actorId}, ly_do_thu_hoi = ${lyDo}
        WHERE id = ${id} AND trang_thai = 'hieu_luc'
        RETURNING id, ma, thu_hoi_at`;
      const row = updated[0];
      if (!row) {
        const exists = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM lop_hoc.chung_nhan WHERE id = ${id}`;
        if (exists.length === 0) throw new HncaException({ code: "NOT_FOUND", message: "Certificate not found." });
        throw new HncaException({ code: "INVALID_STATE_TRANSITION", message: "Certificate is already revoked." });
      }
      await this.audit.write(tx, {
        actorId: audit.actorId,
        kenh: audit.kenh,
        action: "web.chung_nhan.revoke",
        resourceType: "chung_nhan",
        resourceId: id,
        beforeState: { trang_thai: "hieu_luc" },
        afterState: { trang_thai: "da_thu_hoi" },
        reason: lyDo,
        ipAddress: audit.ipAddress,
        userAgent: audit.userAgent,
      });
      return { id: row.id.toString(), ma: row.ma, trang_thai: "da_thu_hoi" as const };
    });
  }

  /** Tra cứu công khai: mã sai dạng và mã không có đều ném cùng một NOT_FOUND. */
  async lookup(rawMa: string) {
    const ma = normalizeMa(rawMa);
    if (!ma) throw notFound();
    const rows = await this.prisma.$queryRaw<
      {
        ma: string; trang_thai: string; ho_ten: string; ten_khoa: string; ten_lop: string; so_buoi: number;
        ngay_bat_dau: string; ngay_ket_thuc: string; ngay_cap: string; nguoi_ky: ChungNhanNguoiKy[]; thu_hoi_ngay: string | null;
      }[]
    >`SELECT ma, trang_thai, ho_ten, ten_khoa, ten_lop, so_buoi,
             to_char(ngay_bat_dau, 'YYYY-MM-DD') AS ngay_bat_dau,
             to_char(ngay_ket_thuc, 'YYYY-MM-DD') AS ngay_ket_thuc,
             to_char(ngay_cap, 'YYYY-MM-DD') AS ngay_cap,
             nguoi_ky,
             to_char(thu_hoi_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') AS thu_hoi_ngay
      FROM lop_hoc.chung_nhan WHERE ma = ${ma}`;
    const row = rows[0];
    if (!row) throw notFound();
    if (row.trang_thai === "da_thu_hoi") {
      return { ma: row.ma, trang_thai: "da_thu_hoi" as const, thu_hoi_ngay: row.thu_hoi_ngay };
    }
    return {
      ma: row.ma,
      trang_thai: "hieu_luc" as const,
      ho_ten: row.ho_ten,
      ten_khoa: row.ten_khoa,
      ten_lop: row.ten_lop,
      so_buoi: row.so_buoi,
      ngay_bat_dau: row.ngay_bat_dau,
      ngay_ket_thuc: row.ngay_ket_thuc,
      ngay_cap: row.ngay_cap,
      nguoi_ky: row.nguoi_ky.map((signer) => ({ ho_ten: signer.ho_ten, chuc_danh: signer.chuc_danh })),
    };
  }

  async pdf(rawMa: string): Promise<{ ma: string; bytes: Buffer }> {
    const ma = normalizeMa(rawMa);
    if (!ma) throw notFound();
    const rows = await this.prisma.$queryRaw<{ ma: string; pdf: Buffer }[]>`
      SELECT ma, pdf FROM lop_hoc.chung_nhan WHERE ma = ${ma} AND trang_thai = 'hieu_luc'`;
    const row = rows[0];
    if (!row) throw notFound();
    return { ma: row.ma, bytes: Buffer.from(row.pdf) };
  }
}
