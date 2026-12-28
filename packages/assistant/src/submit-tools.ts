import { z } from "zod";

/**
 * Tool nộp bài, chỉ cấp cho Zalo riêng của học viên đã liên kết (`.ai/DC-nop-bai-qua-zalo.md` §2).
 * `nop_bai_bang_anh` (A) và `nop_bai_bang_link` (C) là hai tool GHI duy nhất của trợ lý; danh sách
 * tool ghi được canh ở `tests/invariants/assistant-tools-read-only.test.mjs`.
 */
export const ZALO_SUBMIT_TOOL_NAMES = {
  BAI_TAP_DANG_MO: "bai_tap_dang_mo",
  NOP_BAI_BANG_ANH: "nop_bai_bang_anh",
  NOP_BAI_BANG_LINK: "nop_bai_bang_link",
} as const;

export type ZaloSubmitToolName = (typeof ZALO_SUBMIT_TOOL_NAMES)[keyof typeof ZALO_SUBMIT_TOOL_NAMES];

/** Số ảnh tối đa một lần nộp — bằng trần `uploadIds` của API nộp bài. */
export const NOP_BAI_MAX_ANH = 10;

export const baiTapDangMoParameters = z.object({}).strict();

const positiveId = z.number().int().positive().safe();

export const nopBaiBangAnhParameters = z
  .object({
    assignment_id: positiveId.describe("assignment_id lấy từ kết quả bai_tap_dang_mo"),
    cohort_id: positiveId.describe("cohort_id đi cùng bài đó trong kết quả bai_tap_dang_mo"),
    attachment_ids: z
      .array(positiveId)
      .min(1)
      .max(NOP_BAI_MAX_ANH)
      .describe("attachment_id của các ảnh học viên đã xác nhận, lấy từ anh_gan_day của bai_tap_dang_mo"),
  })
  .strict();

/** Trần độ dài link nộp bài. */
export const NOP_BAI_LINK_MAX_LENGTH = 2048;

export const nopBaiBangLinkParameters = z
  .object({
    assignment_id: positiveId.describe("assignment_id lấy từ kết quả bai_tap_dang_mo"),
    cohort_id: positiveId.describe("cohort_id đi cùng bài đó trong kết quả bai_tap_dang_mo"),
    url: z
      .string()
      .min(1)
      .max(NOP_BAI_LINK_MAX_LENGTH)
      .describe("Đường liên kết học viên đã gửi, chép nguyên văn"),
  })
  .strict();

export const ZALO_SUBMIT_TOOL_DESCRIPTIONS: Record<ZaloSubmitToolName, string> = {
  [ZALO_SUBMIT_TOOL_NAMES.BAI_TAP_DANG_MO]:
    "Lấy tối đa 3 bài tập đang mở nộp của chính học viên (kèm số lượt nộp còn lại và bài nào đang chờ chấm) " +
    "và các ảnh học viên đã gửi trong 30 phút gần nhất. Gọi trước khi hỏi học viên muốn nộp ảnh cho bài nào.",
  [ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH]:
    "Nộp ảnh học viên đã gửi làm bài nộp cho một bài tập. CHỈ gọi sau khi học viên đã trả lời xác nhận " +
    "rõ bài nào và ảnh nào trong một tin nhắn sau câu hỏi xác nhận của em. Bài đang chờ chấm thì bản mới " +
    "thay bản đó, không tính thêm lượt; bài khác thì mỗi lần nộp tính một lượt.",
  [ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK]:
    "Nộp đường liên kết (Google Drive/Docs, Canva, YouTube) học viên đã gửi làm bài nộp cho một bài tập. " +
    "CHỈ gọi sau khi học viên đã trả lời xác nhận rõ bài nào trong một tin nhắn sau câu hỏi xác nhận " +
    "của em. Hệ thống tự mở thử link; link riêng tư hoặc không thuộc trang được nhận sẽ bị từ chối. " +
    "Bài đang chờ chấm thì bản mới thay bản đó, không tính thêm lượt; bài khác thì mỗi lần nộp tính một lượt.",
};
