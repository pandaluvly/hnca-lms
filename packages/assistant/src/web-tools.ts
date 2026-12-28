import { z } from "zod";

/**
 * Tên + schema tham số của 4 tool CHỈ ĐỌC cho endpoint trợ lý web (mục 4,
 * `.ai/DC-be-thong-web-muc-4.md` §2/§3) — nguồn khai báo DUY NHẤT, cùng nguyên tắc
 * `packages/assistant/src/prompt.ts`: `apps/api` tự viết `execute`, không tự khai lại tên/schema
 * ở chỗ khác. Mọi schema đều `.strict()` và KHÔNG tool nào có tham số định danh người dùng/cohort
 * (§3: "Không tool nào có tham số id người dùng hay cohort") — actor luôn lấy từ closure của
 * factory phía `apps/api` (`AssistantToolFactory`), không phải từ tham số LLM.
 */
export const WEB_TOOL_NAMES = {
  XEM_LICH_HOC: "xem_lich_hoc",
  XEM_BAI_TAP: "xem_bai_tap",
  TRA_CUU_TAI_LIEU: "tra_cuu_tai_lieu",
  XEM_BUOI_DA_HOC: "xem_buoi_da_hoc",
} as const;

export type WebToolName = (typeof WEB_TOOL_NAMES)[keyof typeof WEB_TOOL_NAMES];

export const STAFF_GROUP_TOOL_NAMES = {
  DANH_SACH_LOP: "danh_sach_lop",
  LICH_HOC_LOP: "lich_hoc_lop",
  BAI_TAP_LOP: "bai_tap_lop",
  HOC_VIEN_LOP: "hoc_vien_lop",
  TIM_HOC_VIEN: "tim_hoc_vien",
  TRA_CUU_TAI_LIEU: "tra_cuu_tai_lieu",
  DANH_BA_STAFF: "danh_ba_staff",
  BAI_CHO_CHAM: "bai_cho_cham",
} as const;

export type StaffGroupToolName = (typeof STAFF_GROUP_TOOL_NAMES)[keyof typeof STAFF_GROUP_TOOL_NAMES];

/** Tên tool staff trong Zalo riêng. Tool tra cứu tài liệu mang hậu tố lớp để đứng cạnh tool
 * học viên cùng chức năng mà không ghi đè toolset của người vừa staff vừa là học viên. */
export const ZALO_PRIVATE_STAFF_TOOL_NAMES = {
  ...STAFF_GROUP_TOOL_NAMES,
  TRA_CUU_TAI_LIEU: "tra_cuu_tai_lieu_lop",
} as const;

/** `xem_lich_hoc`/`xem_bai_tap`/`xem_buoi_da_hoc` — 0 tham số (Q1 = A: actor tự resolve mọi cohort active). */
export const xemLichHocParameters = z.object({}).strict();
export const xemBaiTapParameters = z.object({}).strict();
export const xemBuoiDaHocParameters = z.object({}).strict();

/** `tra_cuu_tai_lieu` — tham số duy nhất là câu hỏi, độ dài 2..500 ký tự (§3). */
export const traCuuTaiLieuParameters = z
  .object({
    cau_hoi: z
      .string()
      .min(2)
      .max(500)
      .describe("Câu hỏi của học viên về nội dung bài học, giữ nguyên ý chính"),
  })
  .strict();

const staffCohortReference = z.union([
  z.string().trim().min(1).max(200),
  z.number().int().positive().safe(),
]).transform((value) => value.toString());
const lopParameters = z.object({ lop: staffCohortReference }).strict();
export const lichHocLopParameters = lopParameters;
export const baiTapLopParameters = lopParameters;
export const hocVienLopParameters = lopParameters;
export const timHocVienParameters = z.object({ tu_khoa: z.string().trim().min(2).max(200) }).strict();
/** `danh_ba_staff` — từ khoá là tên người hoặc mã/tên lớp; bỏ trống để liệt kê cả đội ngũ. */
export const danhBaStaffParameters = z.object({ tu_khoa: z.string().trim().min(1).max(200).optional() }).strict();
export const traCuuTaiLieuStaffParameters = z.object({
  cau_hoi: z.string().trim().min(2).max(500),
  lop: staffCohortReference.optional(),
}).strict();

export const WEB_TOOL_DESCRIPTIONS: Record<WebToolName, string> = {
  [WEB_TOOL_NAMES.XEM_LICH_HOC]:
    "Lấy các buổi học sắp tới của chính học viên đang đăng nhập: mã lớp, số buổi, tiêu đề, thời " +
    "gian bắt đầu/kết thúc, link họp (nếu có). Không nhận tham số nào — actor luôn là học viên " +
    "đang đăng nhập, không tự đoán/bịa lịch nếu tool không trả buổi nào.",
  [WEB_TOOL_NAMES.XEM_BAI_TAP]:
    "Lấy bài tập đang mở của chính học viên đang đăng nhập, kèm link trang nộp bài. Không nhận " +
    "tham số nào — actor luôn là học viên đang đăng nhập, không tự đoán/bịa hạn nộp nếu tool " +
    "không trả bài nào.",
  [WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU]:
    "Tra cứu nội dung bài học/curriculum của chính học viên đang đăng nhập để trả lời câu hỏi " +
    "kiến thức (KHÔNG dùng cho câu hỏi về lịch học/bài tập — hai việc đó đã có tool riêng). Tool " +
    "tự tra trên MỌI khoá đang học của học viên, không cần và không nhận tham số cohort.",
  [WEB_TOOL_NAMES.XEM_BUOI_DA_HOC]:
    "Dùng khi học viên hỏi xem lại, bản ghi, record, video hoặc link của buổi ĐÃ HỌC (ví dụ \"link record " +
    "buổi 1\"). Trả các buổi đã diễn ra, buổi gần nhất trước: mã lớp, số buổi (buoi_so), tiêu đề, giờ bắt " +
    "đầu, ban_ghi (\"co\" | \"dang_xu_ly\" | \"chua_co\") và link trang buổi — trang đó có video xem lại. " +
    "Không nhận tham số nào. Khi ban_ghi là \"co\" thì đưa đúng link tool trả về, KHÔNG được nói là chưa có " +
    "bản ghi; \"dang_xu_ly\" là bản ghi đang được chép, nói sẽ có sau; chỉ khi \"chua_co\" mới nói chưa có. " +
    "Không dùng cho buổi sắp tới (đã có xem_lich_hoc).",
};

export const STAFF_GROUP_TOOL_DESCRIPTIONS: Record<StaffGroupToolName, string> = {
  [STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP]: "Liệt kê mọi lớp: mã, tên, trạng thái, ngày bắt đầu/kết thúc và sĩ số.",
  [STAFF_GROUP_TOOL_NAMES.LICH_HOC_LOP]: "Tra lịch các buổi của một lớp theo mã hoặc tên. Khi hỏi buổi tới, CHỈ dùng sap_toi và nói không có buổi tới nếu sap_toi trống; da_hoc_gan_day chỉ là lịch sử gần đây. Không trả link họp.",
  [STAFF_GROUP_TOOL_NAMES.BAI_TAP_LOP]: "Tra bài tập của một lớp, hạn nộp, số đã nộp/chưa nộp và tên học viên chưa nộp.",
  [STAFF_GROUP_TOOL_NAMES.HOC_VIEN_LOP]: "Tra học viên của một lớp, gồm họ tên, SĐT, email, trạng thái ghi danh và tiến độ.",
  [STAFF_GROUP_TOOL_NAMES.TIM_HOC_VIEN]: "Tìm học viên theo tên, SĐT hoặc email; trả liên hệ và các lớp đang học.",
  [STAFF_GROUP_TOOL_NAMES.TRA_CUU_TAI_LIEU]: "Tra tài liệu của một lớp theo mã/tên, hoặc tất cả lớp khi không nêu lớp.",
  [STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF]: "Danh bạ đội ngũ (giảng viên, mentor, quản trị): tìm theo tên người hoặc mã/tên lớp để biết người đó là ai, vai trò gì, phụ trách lớp nào, hoặc ai phụ trách một lớp. Chỉ trả tên, vai trò và lớp phụ trách — không có SĐT/email.",
  [STAFF_GROUP_TOOL_NAMES.BAI_CHO_CHAM]: "Liệt kê bài nộp đang chờ chấm theo lớp và bài tập: số bài chờ và thời điểm bài chờ lâu nhất. Không có nội dung bài nộp. Việc chấm làm ở trang Bài cần chấm.",
};
