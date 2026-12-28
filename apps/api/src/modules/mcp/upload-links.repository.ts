import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";

/** Một link còn dùng được, kèm tên bài và lớp để trang `/nop-file` hiện cho học viên. */
export interface UsableUploadLinkRecord {
  id: bigint;
  assignmentId: bigint;
  assignmentTitle: string;
  cohortId: bigint;
  cohortCode: string;
  cohortTitle: string;
  expiresAt: Date;
}

/**
 * Ghi/đọc `lop_hoc.submission_upload_links` (migration 043). Mọi câu đọc/đánh dấu đều lọc theo
 * cả băm token LẪN `user_id`: token của người khác không khớp dòng nào.
 */
@Injectable()
export class UploadLinksRepository {
  constructor(private readonly prisma: PrismaService) {}

  async insert(input: {
    tokenHash: string;
    userId: bigint;
    assignmentId: bigint;
    cohortId: bigint;
    expiresAt: Date;
  }): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO lop_hoc.submission_upload_links
        (token_hash, user_id, assignment_id, cohort_id, expires_at)
      VALUES (${input.tokenHash}, ${input.userId}, ${input.assignmentId}, ${input.cohortId},
              ${input.expiresAt})
    `;
  }

  /** Link của `userId` chưa dùng và chưa hết hạn theo đồng hồ DB; khác ⇒ `null`. */
  async findUsable(tokenHash: string, userId: bigint): Promise<UsableUploadLinkRecord | null> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: bigint;
        assignment_id: bigint;
        assignment_title: string;
        cohort_id: bigint;
        cohort_code: string;
        cohort_title: string;
        expires_at: Date;
      }>
    >`
      SELECT l.id, l.assignment_id, a.title AS assignment_title,
             l.cohort_id, c.code AS cohort_code, c.title AS cohort_title, l.expires_at
        FROM lop_hoc.submission_upload_links l
        JOIN lop_hoc.assignments a ON a.id = l.assignment_id
        JOIN lop_hoc.cohorts c ON c.id = l.cohort_id
       WHERE l.token_hash = ${tokenHash}
         AND l.user_id = ${userId}
         AND l.used_at IS NULL
         AND l.expires_at > now()
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      assignmentId: row.assignment_id,
      assignmentTitle: row.assignment_title,
      cohortId: row.cohort_id,
      cohortCode: row.cohort_code,
      cohortTitle: row.cohort_title,
      expiresAt: row.expires_at,
    };
  }

  /**
   * Đánh dấu link đã dùng — một câu `UPDATE` có điều kiện (chưa dùng, còn hạn), nên hai lượt dùng
   * song song chỉ một lượt nhận `1`.
   */
  async markUsed(id: bigint, userId: bigint): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE lop_hoc.submission_upload_links
         SET used_at = now()
       WHERE id = ${id}
         AND user_id = ${userId}
         AND used_at IS NULL
         AND expires_at > now()
    `;
  }
}
