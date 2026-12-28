export type DanhXung = "anh" | "chi" | null | undefined;

const TEN_GOI_MAX_LENGTH = 30;

/** Làm sạch tên gọi trước khi dùng trong câu hiển thị hoặc prompt. */
export function sanitizeTenGoi(tenGoi: string | null | undefined): string | null {
  if (tenGoi === null || tenGoi === undefined) return null;
  const cleaned = tenGoi
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cut = Array.from(cleaned).slice(0, TEN_GOI_MAX_LENGTH).join("").trim();
  return cut === "" ? null : cut;
}

/** Tên gọi là chữ cuối của họ tên sau khi bỏ ký tự điều khiển và định dạng. */
export function deriveTenGoi(hoTen: string | null | undefined): string | null {
  if (!hoTen) return null;
  const words = hoTen
    .replace(/[\t\n\v\f\r\p{Zl}\p{Zp}]/gu, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/\s+/gu, " ")
    .split(" ")
    .filter((word) => word !== "");
  const last = words.at(-1);
  return last === undefined ? null : sanitizeTenGoi(last);
}

/** Cách Bé Thông gọi một học viên từ danh xưng tự chọn và tên gọi đã làm sạch. */
export function cachGoi(danhXung: DanhXung | string, tenGoi: string | null | undefined): string {
  const tenDaLamSach = sanitizeTenGoi(tenGoi);
  const xung = danhXung === "anh" ? "anh" : danhXung === "chi" ? "chị" : "anh/chị";
  return tenDaLamSach === null ? xung : `${xung} ${tenDaLamSach}`;
}

/** Viết hoa chữ đầu của cách gọi khi nó đứng đầu câu. */
export function vietHoaCachGoi(cachGoiThuong: string): string {
  return cachGoiThuong.length === 0 ? cachGoiThuong : `${cachGoiThuong[0]!.toLocaleUpperCase("vi-VN")}${cachGoiThuong.slice(1)}`;
}

/** Số di động Việt Nam 10 chữ số ⇒ dạng đọc được `0900 000 000`; vắng hoặc sai dạng ⇒ `null`. */
export function dinhDangHotline(raw: string | null | undefined): string | null {
  const so = (raw ?? "").replace(/[\s.]/g, "");
  return /^0\d{9}$/.test(so) ? `${so.slice(0, 4)} ${so.slice(4, 7)} ${so.slice(7)}` : null;
}

/**
 * Hotline của trung tâm, đọc từ biến môi trường `SUPPORT_PHONE` lúc nạp module (các bot nạp `dotenv/config` trước).
 * `null` ⇒ mọi câu dùng `moiLienHe` chỉ mời liên hệ đội ngũ, không nêu số. `apps/web` không đọc hằng này: trình duyệt
 * không có biến môi trường, web truyền số của mình vào `buildAssistantErrorCopy`.
 */
export const HNCA_HOTLINE = dinhDangHotline(process.env.SUPPORT_PHONE);

/** Vế mời liên hệ: "gọi hotline 0900 000 000", hoặc "liên hệ đội ngũ hỗ trợ" khi chưa cấu hình số. */
export function moiLienHe(hotline: string | null, ten = "hotline"): string {
  return hotline === null ? "liên hệ đội ngũ hỗ trợ" : `gọi ${ten} ${hotline}`;
}

export type AssistantErrorCopyCode =
  | "ASSISTANT_USER_DAILY_LIMIT"
  | "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED"
  | "ASSISTANT_STEP_LIMIT"
  | "ASSISTANT_UPSTREAM_ERROR"
  | "ASSISTANT_ATTACHMENT_TOO_LARGE"
  | "ASSISTANT_ATTACHMENT_UNSUPPORTED";

/** Câu lỗi web và Zalo dùng chung, với cách gọi đã được tính từ hồ sơ người hỏi. */
export function buildAssistantErrorCopy(code: AssistantErrorCopyCode, cachGoi: string, hotline: string | null = HNCA_HOTLINE): string {
  switch (code) {
    case "ASSISTANT_USER_DAILY_LIMIT":
      return `Hôm nay ${cachGoi} đã hỏi em đủ số câu cho phép. Mai ${cachGoi} hỏi tiếp, em sẵn sàng trả lời nhé.`;
    case "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED":
      return `Hôm nay em tạm nghỉ tới hết ngày. Việc gấp ${cachGoi} ${moiLienHe(hotline)} nhé.`;
    case "ASSISTANT_STEP_LIMIT":
      return `Câu này hơi rối với em. ${vietHoaCachGoi(cachGoi)} hỏi ngắn gọn hơn, hoặc tách thành từng ý nhé.`;
    case "ASSISTANT_UPSTREAM_ERROR":
      return `Em chưa trả lời được, ${cachGoi} thử lại sau nhé.`;
    case "ASSISTANT_ATTACHMENT_TOO_LARGE":
      return `Tệp này hơi lớn, ${cachGoi} gửi ảnh tối đa 5 MB hoặc tài liệu tối đa 10 MB nhé.`;
    case "ASSISTANT_ATTACHMENT_UNSUPPORTED":
      return `Em chưa đọc được định dạng tệp này. ${vietHoaCachGoi(cachGoi)} gửi ảnh, PDF, Word, Excel, TXT hoặc CSV nhé.`;
  }
}

/** Lý do Bé Thông không trả lời một học viên (`.ai/DC-lop-tat-hoi-be-thong.md` §3 T1). */
export type AssistantDisabledReason = "lop_tat" | "het_khoa";

/**
 * Câu cố định, đúng một câu, không nối câu nhắc lịch (Panda chốt mục J 07/10). Web và Zalo dùng
 * chung.
 */
export const ASSISTANT_DISABLED_COPY: Record<AssistantDisabledReason, string> = {
  lop_tat: "Tính năng hỏi đáp với Bé Thông chỉ có ở khoá Nâng cao.",
  het_khoa: "Khoá học của anh/chị đã kết thúc nên Bé Thông tạm dừng hỏi đáp.",
};
