export interface UserWithRoles {
  id: bigint;
  authUserId: string | null;
  email: string;
  hoTen: string;
  isActive: boolean;
  roles: string[];
}

export type ZaloActorResolution =
  | { status: "not_linked" }
  | { status: "ok"; actor: { userId: string; roles: string[]; hoTen: string; danhXung: string | null } };

export type ZaloGroupActorResolution =
  | { status: "not_member" }
  | { status: "ok"; actor: { userId: string; roles: string[]; hoTen: string; danhXung: string | null } };

/** `he_thong.telegram_link_tokens` row — migration 007 §A2. */
export interface TelegramLinkTokenRecord {
  id: bigint;
  userId: bigint;
  expiresAt: Date;
  usedAt: Date | null;
  usedByTelegramId: bigint | null;
}

/** API-BOT-01 (`POST /v1/bot/telegram/link`) — SPEC-api §13.2. */
export interface LinkTelegramAccountInput {
  linkToken: string;
  telegramUserId: bigint;
  telegramUsername: string | null;
}

/** Kết quả thô của phần Users-domain (token + telegram_accounts). Caller (`BotGatewayIngressService`) lắp thêm `allowed_contexts` trước khi trả response cho client. */
export interface LinkTelegramAccountResult {
  userId: bigint;
  hoTen: string;
  email: string;
}

/**
 * Hình dạng R-01 `GET /v1/me` (`SPEC-web §8b.4`).
 *
 * `telegramLinked` là boolean **dẫn xuất** từ `EXISTS(telegram_accounts)` — SPEC nói rõ
 * KHÔNG trả `telegram_user_id`: client không cần, và đó là định danh của nền tảng khác.
 */
export type DanhXung = "anh" | "chi";

export interface MeProfile {
  id: bigint;
  email: string;
  hoTen: string;
  avatarUrl: string | null;
  sdt: string | null;
  /** Cách học viên tự chọn để được gọi; `null` = chưa chọn. Không suy ra từ họ tên. */
  danhXung: DanhXung | null;
  /** Câu giới thiệu ngắn hiện ở trang tác giả mục Tài liệu; `null` = chưa đặt. */
  gioiThieuNgan: string | null;
  roles: string[];
  telegramLinked: boolean;
  telegramUsername: string | null;
}

/**
 * Học viên do `POST /v1/enrollments` (lệnh 7, SPEC-web §8 v4.11) tìm-hoặc-tạo.
 * `created` cho Service gọi biết row là mới hay đã có — dùng cho log/response,
 * KHÔNG dùng để rẽ nhánh nghiệp vụ (cả hai nhánh đều phải cấp role `student`).
 */
export interface ProvisionedStudent {
  id: bigint;
  email: string;
  hoTen: string;
  // v4.12 — trả về GIÁ TRỊ ĐÃ NẰM TRONG DB, không phải giá trị caller gửi lên.
  // Với học viên đã tồn tại, `provisionStudent` cố ý KHÔNG ghi đè `sdt`, nên
  // hai thứ đó khác nhau; payload `enrollment.created` phải nói đúng cái DB có.
  sdt: string | null;
  created: boolean;
}

export interface ProvisionStudentInput {
  email: string;
  hoTen: string;
  sdt: string | null;
}

/** Vai staff: được hỏi Bé Thông bất kể cờ lớp (`.ai/DC-lop-tat-hoi-be-thong.md` H1, H6). */
export const STAFF_ROLES = ["trainer", "mentor", "academic_admin", "finance_admin", "super_admin"] as const;

/**
 * Kết quả xét quyền hỏi Bé Thông. `lop_tat`: không còn lớp nào bật cờ; `het_khoa`: lớp bật cờ
 * đều đã kết thúc.
 */
export type QuyenHoiBeThong = "duoc_hoi" | "lop_tat" | "het_khoa";

export type KenhBaoTatHoi = "zalo_1_1" | "zalo_nhom";
