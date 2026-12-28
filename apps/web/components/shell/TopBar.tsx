import Link from "next/link";
import { Bell } from "lucide-react";
import { Logo } from "@/components/brand/Logo";
import { KHU_VUC_NHAN, type KhuVuc, type NavItem } from "@/lib/nav";
import type { StaffLanding } from "@/lib/roles";
import { cn } from "@/lib/utils";
import { AccountMenu } from "./AccountMenu";
import { KhuVucSwitcher } from "./KhuVucSwitcher";

/**
 * Chip vai (`SPEC-giao-dien-phase1 §3.4`) và vạch dưới topbar của từng khu, lấy từ token. Không dùng màu
 * trạng thái (warning…) cho vai: học viên primary, quản trị navy, giảng viên xám viền (`--color-border-control`) để
 * ba khu vẫn ba vạch khác nhau.
 */
const KHU_VUC_MAU: Readonly<Record<KhuVuc, { nhan: string; vach: string }>> = {
  "quan-tri": { nhan: "bg-surface-inverse text-white", vach: "border-b-border-brand" },
  "giang-vien": { nhan: "bg-muted text-text-brand", vach: "border-b-border-control" },
  "hoc-vien": { nhan: "bg-primary-fill text-primary", vach: "border-b-primary" },
};

const NHAN_KHU_VUC_CLASS = "kieu-label-sm uppercase inline-flex shrink-0 items-center rounded-[var(--hnca-radius-chip)] px-2 py-0.75";

export function TopBar({
  khuVuc = null,
  khuChuyenDuoc = [],
  hoTen,
  staff,
  studentWorkspaceHref,
  menuItems = [],
  thanhDuoiDayDuTuMd = false,
  badgeText,
  bellLabel,
  signOutNow,
  pending,
  error,
}: {
  /** Khu đang đứng: nhãn cạnh logo + vạch màu dưới topbar. `null` = trang dùng chung, viền thường. */
  khuVuc?: KhuVuc | null;
  /** Các khu tài khoản vào được; từ hai khu trở lên thì nhãn khu thành nút chuyển khu. */
  khuChuyenDuoc?: readonly KhuVuc[];
  hoTen: string | null;
  staff: StaffLanding | null;
  studentWorkspaceHref: "/lop-cua-toi" | null;
  /** Mục nav không có trên thanh tab dưới mobile — menu ☰ liệt kê để vẫn tới được ở màn hẹp. */
  menuItems?: readonly NavItem[];
  /** Thanh dưới có đủ mục từ 768: tên + Đăng xuất hiện từ 768 và ☰ ẩn từ 768 (thay vì từ 1024). */
  thanhDuoiDayDuTuMd?: boolean;
  badgeText: string | null;
  bellLabel: string;
  signOutNow: () => void;
  pending: boolean;
  error: string | null;
}) {
  return (
    <header
      data-khu-vuc={khuVuc ?? undefined}
      className={cn(
        "sticky top-0 z-[var(--z-sticky)] flex items-center justify-between bg-card px-4 py-1.5 md:py-3",
        khuVuc === null ? "border-b" : cn("border-b-[3px]", KHU_VUC_MAU[khuVuc].vach),
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Logo compactOnMobile />
        {khuVuc !== null && khuChuyenDuoc.length >= 2 ? (
          <KhuVucSwitcher
            khuVuc={khuVuc}
            khuChuyenDuoc={khuChuyenDuoc}
            nhanClassName={cn(NHAN_KHU_VUC_CLASS, KHU_VUC_MAU[khuVuc].nhan)}
          />
        ) : khuVuc !== null ? (
          <span data-testid="nhan-khu-vuc" className={cn(NHAN_KHU_VUC_CLASS, KHU_VUC_MAU[khuVuc].nhan)}>
            {KHU_VUC_NHAN[khuVuc]}
          </span>
        ) : null}
      </div>
      <div className="flex items-center gap-3">
        {staff !== null ? (
          <Link
            href={staff.href}
            className="hidden md:inline-flex min-h-11 min-w-11 items-center justify-center whitespace-nowrap kieu-body-admin font-medium text-primary underline"
          >
            {staff.label}
          </Link>
        ) : null}
        {studentWorkspaceHref !== null ? (
          <Link
            href={studentWorkspaceHref}
            className="hidden md:inline-flex min-h-11 min-w-11 items-center justify-center whitespace-nowrap kieu-body-admin font-medium text-primary underline"
          >
            Khu học viên
          </Link>
        ) : null}
        <Link
          href="/thong-bao"
          aria-label={bellLabel}
          className="relative inline-flex min-h-11 min-w-11 items-center justify-center text-muted-foreground"
        >
          <Bell aria-hidden="true" strokeWidth={1.8} className="size-4" />
          {badgeText !== null ? (
            <span className="absolute right-1 top-1 inline-flex min-w-[16px] -translate-y-1/2 translate-x-1/2 items-center justify-center rounded-[var(--radius-pill)] bg-danger-strong px-1 h-4 kieu-label-sm uppercase font-semibold text-white">
              {badgeText}
            </span>
          ) : null}
        </Link>
        <div className={cn("hidden items-center gap-3", thanhDuoiDayDuTuMd ? "md:flex" : "lg:flex")}>
          {hoTen !== null ? (
            <span className="kieu-body-admin max-w-[20rem] truncate text-muted-foreground lg:max-w-[40rem]">{hoTen}</span>
          ) : null}
          <button
            type="button"
            className="kieu-body-admin inline-flex min-h-11 min-w-11 items-center justify-center whitespace-nowrap font-medium text-primary underline disabled:text-text-on-disabled"
            onClick={signOutNow}
            disabled={pending}
            title={error ?? undefined}
            aria-describedby={error !== null ? "sign-out-error" : undefined}
          >
            {pending ? "Đang đăng xuất…" : "Đăng xuất"}
          </button>
          {error !== null ? (
            <span id="sign-out-error" role="alert" className="kieu-caption text-danger-ink">
              {error}
            </span>
          ) : null}
        </div>
        <AccountMenu hoTen={hoTen} navItems={menuItems} signOutNow={signOutNow} pending={pending} error={error} anTuMd={thanhDuoiDayDuTuMd} />
      </div>
    </header>
  );
}
