/** "Hỏi Bé Thông về bài này" ở trang đọc (`.ai/DC-thu-vien-pr5b-hoi-be-thong.md` H2, H3): câu điền sẵn và ngữ cảnh bài gửi kèm. */

/** Trần độ dài `message` của hai đường gửi `/v1/me/assistant/…/messages`. */
const TRAN_TIN_NHAN = 2000;
const MO_NGU_CANH = "[Đang đọc bài ";

export interface BaiDangHoi {
  readonly slug: string;
  readonly tieuDe: string;
}

/** Câu của ô cuối bài, cũng là câu điền sẵn vào ô hỏi: câu riêng của bài, không có thì câu chung. */
export function cauHoiVeBai(goiY: string | null | undefined, cachGoi: string): string {
  return goiY?.trim() || `Hỏi Bé Thông cách áp dụng bài này vào việc của ${cachGoi}.`;
}

/** Nối tiêu đề và slug của bài vào cuối câu hỏi để Bé Thông biết đang hỏi bài nào. */
export function kemNguCanhBai(cauHoi: string, bai: BaiDangHoi): string {
  return `${cauHoi}\n\n${MO_NGU_CANH}"${bai.tieuDe}" trong mục Tài liệu, mã bài ${bai.slug}]`;
}

/** Số ký tự câu hỏi được dài: trần của API trừ phần ngữ cảnh luôn đi kèm. */
export function tranCauHoi(bai: BaiDangHoi): number {
  return TRAN_TIN_NHAN - kemNguCanhBai("", bai).length;
}

/**
 * Chữ người dùng đã gõ, bỏ phần ngữ cảnh `kemNguCanhBai` nối vào — cho tin nhắn đọc lại từ lịch sử. Bản xem trước của danh
 * sách phiên đã gộp khoảng trắng và có thể cắt ngang phần ngữ cảnh bằng "…".
 */
export function boNguCanhBai(chu: string): string {
  const biCat = chu.endsWith("…");
  const i = chu.lastIndexOf(MO_NGU_CANH);
  if (i >= 0 && (biCat || chu.endsWith("]"))) return chu.slice(0, i).trimEnd();
  const j = chu.lastIndexOf("[");
  if (biCat && j >= 0 && MO_NGU_CANH.startsWith(chu.slice(j, -1))) return chu.slice(0, j).trimEnd();
  return chu;
}
