interface PrismaRawErrorMeta {
  code?: unknown;
  message?: unknown;
}

interface PrismaRawError {
  code?: unknown;
  meta?: PrismaRawErrorMeta;
}

export type ZaloLinkConflictColumn = "user_id" | "zalo_user_id";

/**
 * Phân biệt HAI ràng buộc unique khác nhau trên `he_thong.zalo_links` từ cùng một lỗi Prisma
 * raw-query (`P2010`/`23505`) — cùng cơ chế `sdt-taken-error.ts`. `user_id` (migration 021) vi
 * phạm nghĩa là học viên đích vừa có Zalo khác trong lúc câu INSERT đang bay (ca "đã liên kết
 * Zalo khác", §Nghiệm thu DC-zalo-T1b). `zalo_user_id` (migration 019) vi phạm nghĩa là chính
 * `zalo_user_id` này vừa được ghép ở một request khác — trả về giống `already_linked`.
 */
export function zaloLinkConflictColumn(err: unknown): ZaloLinkConflictColumn | null {
  if (!err || typeof err !== "object") return null;

  const { code, meta } = err as PrismaRawError;
  if (code !== "P2010" || meta?.code !== "23505" || typeof meta.message !== "string") {
    return null;
  }
  if (meta.message.startsWith("Key (user_id)=")) return "user_id";
  if (meta.message.startsWith("Key (zalo_user_id)=")) return "zalo_user_id";
  return null;
}
