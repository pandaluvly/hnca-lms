import type { BotActorContext } from "../apiClient.js";
import { createGetLichHocTool } from "./lichHoc.js";
import { createGhiNhanNopBaiTool } from "./nopBai.js";
import { createEscalateMentorTool } from "./escalate.js";
import { createTraCuuKienThucTool } from "./ragQuery.js";

/**
 * Đổi từ export tĩnh sang FACTORY (PLAN §3.2) — route mới cần 4 header actor
 * KHÁC NHAU cho mỗi Telegram Update, không thể nhét vào object tĩnh dùng
 * chung cho mọi update như trước. Chỉ gọi trong chat RIÊNG (`bot.ts` không
 * gọi hàm này cho tin nhắn nhóm — PLAN §4.1/§4.5 mục 5, nhóm giữ nguyên hành
 * vi im lặng, để dành phase sau).
 *
 * Thêm tool mới (Practice Coach, Tutor...) sau này: viết 1 file trong
 * `tools/`, export factory + thêm 1 dòng ở đây — `agent.ts` không cần sửa gì.
 */
export function createTools(actorCtx: BotActorContext) {
  return {
    get_lich_hoc: createGetLichHocTool(actorCtx),
    ghi_nhan_nop_bai: createGhiNhanNopBaiTool(actorCtx),
    escalate_mentor: createEscalateMentorTool(actorCtx),
    tra_cuu_kien_thuc: createTraCuuKienThucTool(actorCtx),
  };
}
