import { SetMetadata } from "@nestjs/common";

export const ROLES_KEY = "hnca:roles";

/**
 * RBAC — role hợp lệ theo CHECK constraint `he_thong.user_roles.role`
 * (db/migrations/001, dòng 64-67). Giữ union ở đây để RolesGuard và mọi nơi
 * dùng @Roles(...) được ép compile-time, không tự đặt role mới.
 */
export const HNCA_ROLES = [
  "student",
  "trainer",
  "mentor",
  "academic_admin",
  "finance_admin",
  "super_admin",
] as const;

export type HncaRole = (typeof HNCA_ROLES)[number];

/** Gắn metadata role yêu cầu cho route — RolesGuard đọc lại bằng ROLES_KEY. */
export const Roles = (...roles: HncaRole[]) => SetMetadata(ROLES_KEY, roles);
