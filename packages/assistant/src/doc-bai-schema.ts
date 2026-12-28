// Khuôn "bản soi bài" của "AI đọc giúp" (`.ai/DC-ai-ho-tro-kiem-bai.md` §3). Một nguồn cho cả
// API (kiểm đầu ra của model, dựng response) lẫn web (kiểm response). File này không import gì
// của Node để web dùng được.
//
// Không có trường điểm, trạng thái hay kết quả chấm. Mọi object đều `.strict()`: model trả thêm
// khoá nào (vd `diem`, `status`, `score`) thì cả bản soi bị từ chối, không lọc bỏ rồi dùng tiếp.
import { z } from "zod";

export const AI_DOC_GIUP_NHAN_XET = ["co", "thieu", "chua_ro"] as const;

const y = z.string().trim().min(1).max(1000);

const doiChieuDeSchema = z
  .object({
    yeu_cau: y,
    nhan_xet: z.enum(AI_DOC_GIUP_NHAN_XET),
    dan_chung: z.string().trim().max(1000),
  })
  .strict();

/** Đầu ra model phải khớp đúng khuôn này. */
export const aiDocGiupModelOutputSchema = z
  .object({
    tom_tat: z.string().trim().min(1).max(2000),
    doi_chieu_de: z.array(doiChieuDeSchema).max(20),
    diem_manh: z.array(y).max(5),
    can_xem_lai: z.array(y).max(5),
    goi_y_nhan_xet: z.array(y).max(10),
    canh_bao: z.array(y).max(10),
  })
  .strict();

/** Số cảnh báo tối đa trong response: cảnh báo của server (tệp, cắt bớt, link ngoài) cộng cảnh báo của model. */
export const AI_DOC_GIUP_MAX_CANH_BAO = 30;

/** Response của `POST /v1/submissions/:id/ai-doc-giup` (`data`). */
export const aiDocGiupResultSchema = aiDocGiupModelOutputSchema.extend({
  canh_bao: z.array(y).max(AI_DOC_GIUP_MAX_CANH_BAO),
});

export type AiDocGiupModelOutput = z.infer<typeof aiDocGiupModelOutputSchema>;
export type AiDocGiupResult = z.infer<typeof aiDocGiupResultSchema>;
