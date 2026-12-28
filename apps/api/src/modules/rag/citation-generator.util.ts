import type { RagChunkSearchResult } from "./rag.types";

/** `MM:SS` — không cần giờ vì buổi học thực tế ~60-90 phút, dưới 100 phút. */
function formatMmSs(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/**
 * `docs/spec/07. SPEC-rag.md` §7 — `citation` trả về từ API-BOT-24 là STRING đã
 * format sẵn (KHÔNG phải object provenance rời), khớp NGUYÊN VĂN 2 template
 * đã freeze `SPEC-bot.md` §9.3. Client (bot/LLM) KHÔNG tự lắp ráp citation từ
 * field rời.
 *
 * Fallback thứ 3 (không timestamp lẫn page) là PROPOSED chưa được Panda xác
 * nhận (§7 SPEC-rag, §13 Q3 chỉ chốt "chuẩn hoá template_file về PDF" —
 * nghĩa là MỌI `template_file` sau chuẩn hoá đều có `page_number`, nên nhánh
 * fallback này về lý thuyết không còn xảy ra cho pipeline đã ingest đúng.
 * Giữ lại làm safety net cho dữ liệu ingest cũ/lỗi thay vì throw, tránh vỡ
 * route vì 1 chunk thiếu metadata).
 */
export function formatCitation(chunk: RagChunkSearchResult): string {
  if (chunk.videoTimestampSeconds != null) {
    return `[Bài ${chunk.sessionNumber}: ${chunk.lessonTitle} - Phút ${formatMmSs(chunk.videoTimestampSeconds)}]`;
  }
  if (chunk.pageNumber != null) {
    return `[Slide Bài ${chunk.sessionNumber}, Trang ${chunk.pageNumber}]`;
  }
  return `[Bài ${chunk.sessionNumber}: ${chunk.lessonTitle}]`;
}
