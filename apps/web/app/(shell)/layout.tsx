import type { ReactNode } from "react";
import { ShellLayout } from "@/components/shell/ShellLayout";

/** Mọi route có topbar và nav (học viên, giảng viên, quản trị, thông báo, hồ sơ) dùng chung một shell. */
export default function ShellRouteLayout({ children }: { children: ReactNode }) {
  return <ShellLayout>{children}</ShellLayout>;
}
