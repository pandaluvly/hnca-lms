import { Injectable } from "@nestjs/common";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { PrismaService } from "../../common/database/prisma.service";
import { AuditWriterService } from "../audit/audit-writer.service";

interface PrismaRawError {
  code?: unknown;
  meta?: { code?: unknown };
}

function isZaloGroupAssignmentConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, meta } = error as PrismaRawError;
  return code === "P2010" && (meta?.code === "23505" || meta?.code === "P0001");
}

export interface SeenZaloGroup {
  chatId: string;
  lastSeen: Date;
  recentSenderNames: string[];
  cohortTitle: string | null;
  isStaffGroup: boolean;
}

@Injectable()
export class ZaloStaffGroupsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditWriterService) {}

  async list(): Promise<SeenZaloGroup[]> {
    return this.prisma.$queryRaw<SeenZaloGroup[]>`
      SELECT seen.chat_id AS "chatId", seen.last_seen AS "lastSeen", seen.recent_sender_names AS "recentSenderNames",
             cohort.title AS "cohortTitle", (staff.zalo_chat_id IS NOT NULL AND staff.removed_at IS NULL) AS "isStaffGroup"
      FROM he_thong.v_zalo_seen_groups seen
      LEFT JOIN he_thong.zalo_staff_groups staff ON staff.zalo_chat_id = seen.chat_id
      LEFT JOIN he_thong.zalo_group_cohorts binding ON binding.zalo_chat_id = seen.chat_id
      LEFT JOIN lop_hoc.cohorts cohort ON cohort.id = binding.cohort_id
      ORDER BY seen.last_seen DESC
    `;
  }

  async add(chatId: string, actorId: bigint): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${chatId}), hashtext('zalo-group-assignment'))`;
        const classRows = await tx.$queryRaw<Array<{ cohort_id: bigint }>>`
          SELECT cohort_id FROM he_thong.zalo_group_cohorts WHERE zalo_chat_id = ${chatId}
        `;
        if (classRows.length > 0) {
          throw new HncaException({ code: "ZALO_GROUP_ASSIGNMENT_CONFLICT", message: "Nhóm này đang là nhóm lớp." });
        }
        const before = await tx.$queryRaw<Array<{ id: bigint; zalo_chat_id: string; removed_at: Date | null }>>`
          SELECT id, zalo_chat_id, removed_at FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = ${chatId} FOR UPDATE
        `;
        const rows = await tx.$queryRaw<Array<{ id: bigint }>>`
          INSERT INTO he_thong.zalo_staff_groups (zalo_chat_id, created_at, created_by, removed_at, removed_by)
          VALUES (${chatId}, now(), ${actorId}, NULL, NULL)
          ON CONFLICT (zalo_chat_id) DO UPDATE
            SET created_at = EXCLUDED.created_at, created_by = EXCLUDED.created_by, removed_at = NULL, removed_by = NULL
          RETURNING id
        `;
        await this.audit.write(tx, {
          actorId,
          kenh: "web",
          action: "web.zalo_staff_group.add",
          resourceType: "zalo_staff_group",
          resourceId: rows[0].id,
          beforeState: before[0] ? { zalo_chat_id: before[0].zalo_chat_id, removed_at: before[0].removed_at?.toISOString() ?? null } : null,
          afterState: { zalo_chat_id: chatId, removed_at: null },
          ipAddress: null,
          userAgent: null,
        });
      });
    } catch (error) {
      if (isZaloGroupAssignmentConflict(error)) {
        throw new HncaException({ code: "ZALO_GROUP_ASSIGNMENT_CONFLICT", message: "Nhóm này đang được gắn theo một phạm vi khác." });
      }
      throw error;
    }
  }

  async remove(chatId: string, actorId: bigint): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${chatId}), hashtext('zalo-group-assignment'))`;
      const before = await tx.$queryRaw<Array<{ id: bigint; zalo_chat_id: string; removed_at: Date | null }>>`
        SELECT id, zalo_chat_id, removed_at FROM he_thong.zalo_staff_groups
        WHERE zalo_chat_id = ${chatId} AND removed_at IS NULL FOR UPDATE
      `;
      if (before.length === 0) {
        throw new HncaException({ code: "NOT_FOUND", message: "Không tìm thấy nhóm nội bộ đang hoạt động." });
      }
      const after = await tx.$queryRaw<Array<{ removed_at: Date }>>`
        UPDATE he_thong.zalo_staff_groups SET removed_at = now(), removed_by = ${actorId}
        WHERE zalo_chat_id = ${chatId} AND removed_at IS NULL
        RETURNING removed_at
      `;
      await this.audit.write(tx, {
        actorId,
        kenh: "web",
        action: "web.zalo_staff_group.remove",
        resourceType: "zalo_staff_group",
        resourceId: before[0].id,
        beforeState: { zalo_chat_id: chatId, removed_at: before[0].removed_at?.toISOString() ?? null },
        afterState: { zalo_chat_id: chatId, removed_at: after[0].removed_at.toISOString() },
        ipAddress: null,
        userAgent: null,
      });
    });
  }
}
