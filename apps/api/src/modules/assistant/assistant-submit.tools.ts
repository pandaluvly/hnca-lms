import { Logger } from "@nestjs/common";
import { tool, type ToolSet } from "ai";
import {
  ZALO_SUBMIT_TOOL_DESCRIPTIONS,
  ZALO_SUBMIT_TOOL_NAMES,
  baiTapDangMoParameters,
  nopBaiBangAnhParameters,
  nopBaiBangLinkParameters,
} from "@hnca/assistant";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { SubmissionsService } from "../submissions/submissions.service";
import { kiemTraLinkNopBai, type LinkCheckResult } from "../submissions/link-check";
import { describeErrorSafely } from "./assistant.logging";
import { buildSubmitLink, formatVietnamTime } from "./assistant.tools";
import type { AssistantZaloSubmitActor, AssistantZaloSubmitToolFactory } from "./assistant.types";
import type { AssistantTurnsRepository } from "./assistant-turns.repository";

const logger = new Logger("AssistantSubmitTools");

/** Ảnh gửi quá khoảng này không được nộp qua Bé Thông (`.ai/DC-nop-bai-qua-zalo.md` §2 A2). */
export const NOP_BAI_ANH_MAX_AGE_MS = 30 * 60 * 1000;
const BAI_TAP_TOI_DA = 3;
const ANH_GAN_DAY_TOI_DA = 10;
const SUBMITTABLE_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

/** Lý do từ chối trả cho model — câu cố định, không lặp lại dữ liệu người dùng. */
const LOI = {
  ANH_KHONG_HOP_LE: "Có ảnh không nằm trong cuộc trò chuyện riêng của anh/chị với em nên em không nộp được.",
  ANH_QUA_HAN: "Ảnh đã gửi quá 30 phút nên em không nộp được. Anh/chị gửi lại ảnh rồi em nộp giúp.",
  KHONG_PHAI_ANH: "Em chỉ nộp được ảnh. Tệp khác anh/chị nộp trên trang bài tập của lớp.",
  BAI_KHONG_MO: "Bài này hiện không mở nộp cho anh/chị.",
  HET_LUOT: "Anh/chị đã dùng hết lượt nộp của bài này.",
  DA_DAT: "Bài này anh/chị đã đạt rồi nên không cần nộp thêm nữa ạ.",
  DOI_CUNG_LUC: "Bài này vừa có thay đổi cùng lúc, anh/chị chờ một lát rồi nhắn em nộp lại nhé.",
  DANG_XU_LY: "Lượt nộp này đang được xử lý, anh/chị chờ một lát rồi hỏi lại em.",
  THIEU_WEB_URL: "Trang bài tập chưa sẵn sàng (lỗi cấu hình hệ thống).",
  HA_TANG: "Em chưa nộp được lúc này do lỗi hệ thống, anh/chị thử lại sau ít phút.",
  BAI_TAP_HA_TANG: "Không lấy được danh sách bài tập lúc này, thử lại sau.",
  LINK_RIENG_TU: "Link đang để riêng tư. Anh/chị mở chia sẻ → 'Bất kỳ ai có đường liên kết' rồi gửi lại ạ.",
  LINK_KHONG_NHAN: "Em chỉ nhận link https của Google Drive, Google Docs, Canva hoặc YouTube. Tệp khác anh/chị nộp trên trang bài tập của lớp.",
} as const;

/** Câu báo kèm kết quả nộp khi bản mới thay bản đang chờ chấm. */
export const GHI_CHU_THAY_BAN_CHO_CHAM = "Bản mới đã thay bản đang chờ chấm, không tính thêm lượt nộp.";
/** Câu báo kèm kết quả nộp khi nội dung trùng đúng bản đang chờ chấm (không ghi gì mới). */
export const GHI_CHU_TRUNG_BAN_CHO_CHAM = "Link này anh/chị đã nộp rồi và đang chờ chấm, em giữ nguyên bản đó, không tính thêm lượt nộp.";

const LOI_THEO_MA: Partial<Record<string, string>> = {
  NOT_ENROLLED: LOI.BAI_KHONG_MO,
  ASSIGNMENT_NOT_FOUND: LOI.BAI_KHONG_MO,
  MAX_ATTEMPTS_REACHED: LOI.HET_LUOT,
  ALREADY_SUBMITTED: LOI.DA_DAT,
  SUBMISSION_PENDING_REVIEW: LOI.DOI_CUNG_LUC,
  CONCURRENT_REQUEST_IN_PROGRESS: LOI.DANG_XU_LY,
  INVALID_MIME_TYPE: LOI.KHONG_PHAI_ANH,
};

export interface AssistantSubmitToolsDeps {
  submissionsService: SubmissionsService;
  turns: AssistantTurnsRepository;
  now?: () => Date;
  /** Kiểm link trước khi nộp; mặc định `kiemTraLinkNopBai` (gọi mạng thật). */
  kiemTraLink?: (url: string) => Promise<LinkCheckResult>;
}

/** Trang nộp một bài cụ thể trên web (`/lop-cua-toi/<lớp>/bai-tap/<bài>`), dựng từ id của chính bài
 * đó trong kết quả `getOpenAssignments` — không từ tham số LLM. */
export function buildAssignmentLink(webBaseUrl: string, cohortId: number, assignmentId: number): string {
  const base = webBaseUrl.endsWith("/") ? webBaseUrl : `${webBaseUrl}/`;
  return new URL(`lop-cua-toi/${cohortId}/bai-tap/${assignmentId}`, base).toString();
}

/**
 * `bai_tap_dang_mo` (đọc) + `nop_bai_bang_anh`/`nop_bai_bang_link` (ghi) cho MỘT học viên Zalo riêng. Actor chỉ đến từ
 * closure; tham số LLM chỉ chọn bài và ảnh, mọi id đều được kiểm lại theo actor trước khi dùng.
 */
export function createZaloSubmitToolFactory(deps: AssistantSubmitToolsDeps): AssistantZaloSubmitToolFactory {
  const now = deps.now ?? (() => new Date());
  const kiemTraLink = deps.kiemTraLink ?? ((url: string) => kiemTraLinkNopBai(url));
  return (actor: AssistantZaloSubmitActor): ToolSet => ({
    [ZALO_SUBMIT_TOOL_NAMES.BAI_TAP_DANG_MO]: tool({
      description: ZALO_SUBMIT_TOOL_DESCRIPTIONS[ZALO_SUBMIT_TOOL_NAMES.BAI_TAP_DANG_MO],
      inputSchema: baiTapDangMoParameters,
      execute: async () => {
        try {
          const webBaseUrl = process.env.HNCA_WEB_BASE_URL;
          const assignments = await deps.submissionsService.getOpenAssignments(actor.userId, null);
          const images = await deps.turns.findPrivateAttachments(actor.userId, {
            since: new Date(now().getTime() - NOP_BAI_ANH_MAX_AGE_MS),
            take: ANH_GAN_DAY_TOI_DA,
          });
          return {
            bai_tap: assignments
              .filter((a) => coTheNop(a))
              .slice(0, BAI_TAP_TOI_DA)
              .map((a) => ({
                assignment_id: a.assignment_id,
                cohort_id: a.cohort_id,
                ten_bai: a.title,
                han_nop: a.deadline === null ? null : formatVietnamTime(a.deadline),
                qua_han: a.is_overdue,
                luot_con_lai: Math.max(0, a.max_attempts - a.current_attempts),
                dang_cho_cham: a.status === "submitted",
                link_nop_tep: webBaseUrl ? buildAssignmentLink(webBaseUrl, a.cohort_id, a.assignment_id) : null,
              })),
            anh_gan_day: images
              .filter((image) => SUBMITTABLE_IMAGE_MIMES.has(image.tepMime))
              .map((image) => ({
                attachment_id: Number(image.id),
                gui_luc: formatVietnamTime(image.createdAt.toISOString()),
              })),
          };
        } catch (err) {
          if (err instanceof HncaException && err.code === "NOT_ENROLLED") return { bai_tap: [], anh_gan_day: [] };
          logInfra(ZALO_SUBMIT_TOOL_NAMES.BAI_TAP_DANG_MO, err);
          return { error: LOI.BAI_TAP_HA_TANG };
        }
      },
    }),

    [ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH]: tool({
      description: ZALO_SUBMIT_TOOL_DESCRIPTIONS[ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH],
      inputSchema: nopBaiBangAnhParameters,
      execute: async ({ assignment_id, cohort_id, attachment_ids }) => {
        const ids = [...new Set(attachment_ids)].map((id) => BigInt(id)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        try {
          const webBaseUrl = process.env.HNCA_WEB_BASE_URL;
          if (!webBaseUrl) {
            logger.error(`${ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH}: thiếu biến môi trường HNCA_WEB_BASE_URL.`);
            return { error_code: "WEB_BASE_URL_MISSING", error: LOI.THIEU_WEB_URL };
          }

          const rows = await deps.turns.findPrivateAttachments(actor.userId, { ids });
          if (rows.length !== ids.length) return { error_code: "ATTACHMENT_FORBIDDEN", error: LOI.ANH_KHONG_HOP_LE };
          const cutoff = now().getTime() - NOP_BAI_ANH_MAX_AGE_MS;
          if (rows.some((row) => row.createdAt.getTime() <= cutoff)) {
            return { error_code: "ATTACHMENT_EXPIRED", error: LOI.ANH_QUA_HAN };
          }
          if (rows.some((row) => !SUBMITTABLE_IMAGE_MIMES.has(row.tepMime))) {
            return { error_code: "ATTACHMENT_NOT_IMAGE", error: LOI.KHONG_PHAI_ANH };
          }
          const byId = new Map(rows.map((row) => [row.id, row]));

          const open = await deps.submissionsService.getOpenAssignments(actor.userId, null);
          const target = open.find((a) => a.assignment_id === assignment_id && a.cohort_id === cohort_id);
          if (!target) return { error_code: "NOT_ENROLLED", error: LOI.BAI_KHONG_MO };

          const result = await deps.submissionsService.submitFromAssistantAttachments({
            actorUserId: actor.userId,
            confirmationTurn: actor.luotXacNhan,
            assignmentId: BigInt(assignment_id),
            cohortId: BigInt(cohort_id),
            images: ids.map((id) => {
              const row = byId.get(id)!;
              return { sourceKey: row.tepKey, mimeType: row.tepMime, fileName: row.tepTen };
            }),
          });
          return {
            da_nop: true,
            da_nop_truoc_do: result.replayed,
            ...(result.replacedPending ? { ghi_chu: GHI_CHU_THAY_BAN_CHO_CHAM } : {}),
            so_anh: ids.length,
            ten_bai: target.title,
            lan_nop: result.attemptNo,
            nop_muon: result.isLate,
            link: buildSubmitLink(webBaseUrl, cohort_id),
          };
        } catch (err) {
          if (err instanceof HncaException) {
            const known = LOI_THEO_MA[err.code];
            if (known) return { error_code: err.code, error: known };
          }
          logInfra(ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH, err);
          return { error_code: "INFRA", error: LOI.HA_TANG };
        }
      },
    }),

    [ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK]: tool({
      description: ZALO_SUBMIT_TOOL_DESCRIPTIONS[ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK],
      inputSchema: nopBaiBangLinkParameters,
      execute: async (input) => {
        try {
          return await nopLink(deps, kiemTraLink, actor, input);
        } catch (err) {
          if (err instanceof HncaException) {
            const known = LOI_THEO_MA[err.code];
            if (known) return { error_code: err.code, error: known };
          }
          logInfra(ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, err);
          return { error_code: "INFRA", error: LOI.HA_TANG };
        }
      },
    }),
  });
}

function ghiChuChoCham(result: { replacedPending: boolean; identicalToPending: boolean }): string | null {
  if (result.identicalToPending) return GHI_CHU_TRUNG_BAN_CHO_CHAM;
  if (result.replacedPending) return GHI_CHU_THAY_BAN_CHO_CHAM;
  return null;
}

/** Bài còn nộp được: chưa đạt, và còn lượt hoặc đang có bản chờ chấm (nộp lại thay bản đó). */
function coTheNop(a: { status: string; current_attempts: number; max_attempts: number }): boolean {
  if (a.status === "passed") return false;
  return a.status === "submitted" || a.current_attempts < a.max_attempts;
}

/** `nop_bai_bang_link`: phát lại nếu cùng lượt đã nộp xong; nếu chưa thì tìm bài đang mở theo
 * actor, kiểm link (gọi mạng, không giữ khoá nào), rồi nộp. */
async function nopLink(
  deps: AssistantSubmitToolsDeps,
  kiemTraLink: (url: string) => Promise<LinkCheckResult>,
  actor: AssistantZaloSubmitActor,
  input: { assignment_id: number; cohort_id: number; url: string },
): Promise<Record<string, unknown>> {
  const webBaseUrl = process.env.HNCA_WEB_BASE_URL;
  if (!webBaseUrl) {
    logger.error(`${ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK}: thiếu biến môi trường HNCA_WEB_BASE_URL.`);
    return { error_code: "WEB_BASE_URL_MISSING", error: LOI.THIEU_WEB_URL };
  }
  const url = input.url.trim();
  const key = {
    actorUserId: actor.userId,
    confirmationTurn: actor.luotXacNhan,
    assignmentId: BigInt(input.assignment_id),
    cohortId: BigInt(input.cohort_id),
    externalUrl: url,
  };
  const replay = await deps.submissionsService.findAssistantLinkSubmitReplay(key);
  if (replay) {
    return {
      da_nop: true,
      da_nop_truoc_do: true,
      lan_nop: replay.attemptNo,
      nop_muon: replay.isLate,
      chua_kiem_duoc_link: replay.linkAccessUnverified,
      link: buildAssignmentLink(webBaseUrl, input.cohort_id, input.assignment_id),
    };
  }

  const open = await deps.submissionsService.getOpenAssignments(actor.userId, null);
  const target = open.find((a) => a.assignment_id === input.assignment_id && a.cohort_id === input.cohort_id);
  if (!target) return { error_code: "NOT_ENROLLED", error: LOI.BAI_KHONG_MO };

  const ketQua = await kiemTraLink(url);
  if (ketQua === "not_allowed") return { error_code: "LINK_NOT_ALLOWED", error: LOI.LINK_KHONG_NHAN };
  if (ketQua === "private") return { error_code: "LINK_PRIVATE", error: LOI.LINK_RIENG_TU };

  const result = await deps.submissionsService.submitFromAssistantLink({ ...key, linkAccessUnverified: ketQua !== "ok" });
  const ghiChu = ghiChuChoCham(result);
  return {
    da_nop: true,
    da_nop_truoc_do: result.replayed,
    ten_bai: target.title,
    lan_nop: result.attemptNo,
    nop_muon: result.isLate,
    ...(ghiChu ? { ghi_chu: ghiChu } : {}),
    chua_kiem_duoc_link: result.linkAccessUnverified,
    link: buildAssignmentLink(webBaseUrl, input.cohort_id, input.assignment_id),
  };
}

function logInfra(toolName: string, err: unknown): void {
  const { errorName, httpStatus } = describeErrorSafely(err);
  logger.warn(`${toolName}: lỗi — ${errorName ?? "unknown"} (http ${httpStatus ?? "n/a"})`);
}
