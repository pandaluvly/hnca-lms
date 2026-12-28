/**
 * Mục điều hướng dùng chung cho `AppShell` (D9) — thanh tab dưới mobile và
 * sidebar `lg`. MỘT nguồn duy nhất cho cả hai hình dạng, vì cả hai vẽ từ CÙNG
 * mảng `NavItem[]` (khác class CSS, không khác dữ liệu) — hai bảng liệt kê
 * riêng là hai cơ hội để lệch nhau.
 *
 * ⚠️ **KIỂM TẬP HỢP VAI, KHÔNG ĐỌC PHẦN TỬ ĐẦU MẢNG** — cùng bất biến
 * `lib/roles.ts` đã ghi: `roles` là mảng, thứ tự do server quyết và KHÔNG phải
 * hợp đồng.
 */

import { laGiangVien, laHocVien, laQuanTri, staffLanding } from "./roles";

export type NavIcon = "home" | "calendar" | "clipboard-list" | "book-open" | "book-closed" | "graduation-cap" | "shield-check" | "user" | "users" | "settings" | "pen-line";

export interface NavItem {
  readonly key:
    | "tong-quan"
    | "lich-hoc"
    | "bai-tap"
    | "khoa-hoc"
    | "tai-lieu"
    | "bai-cua-toi"
    | "lop-cua-toi"
    | "bai-can-cham"
    | "lop-staff"
    | "hoc-vien"
    | "quan-tri"
    | "qt-tong-quan"
    | "qt-lop"
    | "qt-hoc-vien"
    | "qt-he-thong"
    | "ho-so";
  readonly label: string;
  readonly href: string;
  /** `null` = mục không vẽ icon, chỉ có chữ; hiện mọi mục đều có icon (DESIGN-TOKENS §5.1). */
  readonly icon: NavIcon | null;
  /** `true` khi mục hiện ở thanh tab dưới mobile (dưới 768). */
  readonly mobile?: boolean;
  /**
   * `true` khi mục hiện ở thanh tab dưới từ 768 tới dưới 1024 dù không ở thanh dưới mobile. Học viên (khu chung, không kiêm vai staff) có
   * đủ mục ở thanh dưới 768 và không còn ☰ (khung `531:8056`); vai và khu khác chưa có khung 768 nên không mục nào mang cờ này.
   */
  readonly tablet?: boolean;
}

export type Workspace = "giang-vien" | "quan-tri" | "khac";

/** Khu giảng viên là `/giang-vien` và mọi route con; khu quản trị là `/quan-tri` và mọi route con. */
export function workspaceFromPathname(pathname: string): Workspace {
  if (pathname === "/giang-vien" || pathname.startsWith("/giang-vien/")) return "giang-vien";
  if (pathname === "/quan-tri" || pathname.startsWith("/quan-tri/")) return "quan-tri";
  return "khac";
}

/**
 * Đoạn đầu sau `/quan-tri/` thuộc mục "Học viên" / "Hệ thống" của tab dưới quản trị. Mọi đoạn khác (kể cả `lop`
 * và id lớp) thuộc mục "Lớp" — nên mục nào cũng có đúng một mục đang đứng cho mọi đường dẫn dưới `/quan-tri`.
 */
const QT_DOAN_HOC_VIEN = ["hoc-vien", "don-website", "zalo"] as const;
const QT_DOAN_HE_THONG = ["he-thong", "nhom-zalo", "usage-agy"] as const;

/** Đoạn đầu sau `/quan-tri`, hoặc `null` khi đứng đúng `/quan-tri`. */
function doanDauQuanTri(pathname: string): string | null {
  const m = /^\/quan-tri\/([^/?#]+)/.exec(pathname);
  return m?.[1] ?? null;
}

/** Khu vực đang đứng — topbar gắn nhãn + vạch màu theo khu. */
export type KhuVuc = "quan-tri" | "giang-vien" | "hoc-vien";

export const KHU_VUC_NHAN: Readonly<Record<KhuVuc, string>> = {
  "quan-tri": "Quản trị",
  "giang-vien": "Giảng viên",
  "hoc-vien": "Học viên",
};

function trongNhanh(pathname: string, goc: string): boolean {
  return pathname === goc || pathname.startsWith(`${goc}/`);
}

/** `null` cho trang dùng chung mọi vai (`/thong-bao`, `/ho-so`): trang đó tự không thuộc khu nào. */
function khuVucFromPathname(pathname: string): KhuVuc | null {
  if (trongNhanh(pathname, "/quan-tri")) return "quan-tri";
  if (trongNhanh(pathname, "/giang-vien")) return "giang-vien";
  if (trongNhanh(pathname, "/lop-cua-toi") || trongNhanh(pathname, "/khoa-hoc")) return "hoc-vien";
  return null;
}

/** Trang vào của từng khu — đích của nút "Chuyển khu" trên topbar. */
export const KHU_VUC_HREF: Readonly<Record<KhuVuc, "/quan-tri" | "/giang-vien" | "/lop-cua-toi">> = {
  "quan-tri": "/quan-tri",
  "giang-vien": "/giang-vien",
  "hoc-vien": "/lop-cua-toi",
};

/** Mọi khu tài khoản vào được, luôn theo thứ tự Quản trị · Giảng viên · Học viên. */
export function khuVucCuaVai(roles: readonly string[]): KhuVuc[] {
  const khu: KhuVuc[] = [];
  if (laQuanTri(roles)) khu.push("quan-tri");
  if (laGiangVien(roles)) khu.push("giang-vien");
  if (laHocVien(roles)) khu.push("hoc-vien");
  return khu;
}

/** Khu của đường dẫn khi tài khoản có vai vào khu đó; trang dùng chung hoặc khu không có vai ⇒ `null`. */
export function khuVucDuocVao(pathname: string, roles: readonly string[]): KhuVuc | null {
  const khu = khuVucFromPathname(pathname);
  return khu !== null && khuVucCuaVai(roles).includes(khu) ? khu : null;
}

/** Khu theo vai cao nhất — dùng khi mở thẳng một trang dùng chung, chưa đứng ở khu nào. */
export function khuVucTheoVai(roles: readonly string[]): KhuVuc | null {
  if (laQuanTri(roles)) return "quan-tri";
  if (laGiangVien(roles)) return "giang-vien";
  if (laHocVien(roles)) return "hoc-vien";
  return null;
}

/**
 * `cohortId` từ pathname dạng `/lop-cua-toi/<id>...`. `null` khi không khớp —
 * dùng để mục học viên rơi về `/lop-cua-toi` (danh sách) thay vì trỏ vào một
 * lớp không xác định được (không có mục nào trỏ vào nơi không tồn tại).
 */
export function cohortIdFromPathname(pathname: string): string | null {
  const m = /^\/lop-cua-toi\/([^/]+)(?:\/|$)/.exec(pathname);
  return m?.[1] ?? null;
}

/**
 * Ba tab dưới của nhóm học viên: "Tổng quan · Lịch học · Bài tập".
 *
 * `deliveryMode` mới ở D15 (Plan C task 6) — lớp `self_paced` (khoá có sẵn) đổi nhãn mục "Lịch
 * học" thành "Bài học" (không có lịch cố định để nói tới). `null`/`undefined`/khác `"self_paced"`
 * ĐỀU giữ nhãn cũ — cùng kỷ luật W-13: chỉ ĐÚNG một giá trị mới đổi hành vi, giá trị lạ/chưa biết
 * rơi về nhánh AN TOÀN (nhãn quen thuộc), không tự đoán.
 */
/** Mục "Tài liệu" (DC `.ai/DC-thu-vien-pr5a-web-doc.md` H1): không ở thanh dưới 390, nằm trong menu ☰; từ 768 hiện ở thanh dưới (cờ `tablet`, đặt ở `navItemsFor`). */
const MUC_TAI_LIEU: NavItem = { key: "tai-lieu", label: "Tài liệu", href: "/tai-lieu", icon: "book-closed", mobile: false };

/**
 * Mục "Bài của tôi" (DC `.ai/DC-thu-vien-pr5c-web-viet-bai.md` H15): chỉ ở menu ☰ ngay dưới "Tài liệu", không ở sidebar hay thanh dưới
 * (lối vào chính từ 768 là nút "Bài của tôi" ở đầu `/tai-lieu`). Chỉ do `menuTaiKhoanItems` thêm vào.
 */
const MUC_BAI_CUA_TOI: NavItem = { key: "bai-cua-toi", label: "Bài của tôi", href: "/tai-lieu/cua-toi", icon: "pen-line", mobile: false };

/**
 * Các mục của menu ☰: mọi mục không ở thanh dưới mobile, và nếu có "Tài liệu" (cùng cờ quyền thư viện) thì "Bài của tôi" nằm liền sau nó.
 * Không có "Tài liệu" trong `items` ⇒ không có "Bài của tôi".
 */
export function menuTaiKhoanItems(items: readonly NavItem[]): NavItem[] {
  return items
    .filter((item) => item.mobile === false)
    .flatMap((item) => (item.key === "tai-lieu" ? [item, MUC_BAI_CUA_TOI] : [item]));
}

function hocVienItems(cohortId: string | null, deliveryMode: string | null, soLop: number, coQuyenThuVien: boolean): NavItem[] {
  const home = cohortId !== null ? `/lop-cua-toi/${cohortId}` : "/lop-cua-toi";
  // Chưa chọn lớp (đang ở `/lop-cua-toi` hoặc lỡ vào từ một chỗ không mang
  // cohortId) ⇒ Lịch học/Bài tập rơi về danh sách lớp, KHÔNG trỏ vào
  // `undefined/lich-hoc` — không mục nào được phép dẫn tới một trang không tồn tại.
  const lichHoc = cohortId !== null ? `${home}/lich-hoc` : "/lop-cua-toi";
  const baiTap = cohortId !== null ? `${home}/bai-tap` : "/lop-cua-toi";
  return [
    { key: "tong-quan", label: "Tổng quan", href: home, icon: "home", mobile: true },
    {
      key: "lich-hoc",
      label: deliveryMode === "self_paced" ? "Bài học" : "Lịch học",
      href: lichHoc,
      icon: "calendar",
      mobile: true,
    },
    { key: "bai-tap", label: "Bài tập", href: baiTap, icon: "clipboard-list", mobile: true },
    { key: "khoa-hoc", label: "Khoá học", href: "/khoa-hoc", icon: "graduation-cap", mobile: false },
    ...(coQuyenThuVien ? [MUC_TAI_LIEU] : []),
    // Học viên nhiều lớp đang ở trong một lớp: lối về danh sách lớp để đổi lớp, nằm ở sidebar và ☰
    // (không thêm tab dưới).
    ...(cohortId !== null && soLop >= 2
      ? [{ key: "lop-cua-toi", label: "Lớp của tôi", href: "/lop-cua-toi", icon: "book-open", mobile: false } as const]
      : []),
  ];
}

/**
 * Mục điều hướng đầy đủ theo VAI. Học viên có ba tab dưới; staff ngoài khu
 * giảng viên và khu quản trị có hai tab dưới (lối vào khu — "Lớp" với giảng viên, "Quản trị" với quản trị — và Hồ sơ). Khu quản trị (có vai quản trị) có bốn tab dưới
 * Tổng quan · Lớp · Học viên · Hệ thống, Hồ sơ vào ☰. Có cả hai vai → **cả hai nhóm cộng
 * lại** ở sidebar và ☰, còn tab dưới giữ ba mục học viên —
 * "Liên kết staff là THÊM, không thay thế" —
 * cùng luật `AppHeader` cũ đã áp cho liên kết staff ở topbar).
 *
 * `cohortDeliveryMode` TUỲ CHỌN, mặc định `null` (D15, Plan C task 6) — chỉ trang biết
 * `delivery_mode` của cohort đang đứng (đã gọi R-02) mới báo lên; shell bọc MỌI màn kể cả
 * những màn không có cohort, nên tham số này không được BẮT BUỘC (cùng lý do `roles` của
 * `AppShell` tuỳ chọn).
 *
 * `soLopHocVien` TUỲ CHỌN, mặc định `0`: số lớp của học viên do trang lớp báo lên; từ 2 lớp trở lên
 * thì nhóm học viên có thêm mục "Lớp của tôi".
 *
 * `coQuyenThuVien` TUỲ CHỌN, mặc định `false`: cờ `co_quyen_thu_vien` của `/v1/me` (API tính bằng cổng quyền đọc, web
 * không lặp luật). `false` ⇒ không hiện mục "Tài liệu" ở bất kỳ khu nào.
 */
export function navItemsFor(
  roles: readonly string[],
  cohortId: string | null,
  cohortDeliveryMode: string | null = null,
  workspace: Workspace = "khac",
  soLopHocVien = 0,
  coQuyenThuVien = false,
): NavItem[] {
  if (workspace === "giang-vien" && laGiangVien(roles)) {
    return [
      { key: "tong-quan", label: "Tổng quan", href: "/giang-vien", icon: "home", mobile: true },
      { key: "bai-can-cham", label: "Bài cần chấm", href: "/giang-vien/bai-can-cham", icon: "clipboard-list", mobile: true },
      { key: "lop-staff", label: "Lớp dạy", href: "/giang-vien/lop", icon: "book-open", mobile: true },
      { key: "hoc-vien", label: "Học viên", href: "/giang-vien/hoc-vien", icon: "users", mobile: false },
      ...(coQuyenThuVien ? [MUC_TAI_LIEU] : []),
      // Quản trị kiêm giảng viên: lối vào `/quan-tri` từ khu giảng viên nằm ở sidebar và ☰, không ở
      // thanh tab dưới (cố định ba tab). Topbar không mang liên kết "Quản trị".
      ...(laQuanTri(roles)
        ? [{ key: "quan-tri", label: "Quản trị", href: "/quan-tri", icon: "shield-check", mobile: false } as const]
        : []),
      { key: "ho-so", label: "Hồ sơ", href: "/ho-so", icon: "user", mobile: false },
    ];
  }

  if (workspace === "quan-tri" && laQuanTri(roles)) {
    return [
      { key: "qt-tong-quan", label: "Tổng quan", href: "/quan-tri", icon: "home", mobile: true },
      { key: "qt-lop", label: "Lớp", href: "/quan-tri/lop", icon: "book-open", mobile: true },
      { key: "qt-hoc-vien", label: "Học viên", href: "/quan-tri/hoc-vien", icon: "users", mobile: true },
      { key: "qt-he-thong", label: "Hệ thống", href: "/quan-tri/he-thong", icon: "settings", mobile: true },
      ...(coQuyenThuVien ? [MUC_TAI_LIEU] : []),
      { key: "ho-so", label: "Hồ sơ", href: "/ho-so", icon: "user", mobile: false },
    ];
  }

  const items: NavItem[] = [];
  // Kiểm qua `lib/roles.ts` — NGUỒN DUY NHẤT tra vai (review remediation
  // B-T1-rem: bản đầu đọc thẳng `roles.includes("student")` ở đây, một nguồn
  // tra vai thứ hai song song với `staffLanding` bên dưới).
  const coVaiHocVien = laHocVien(roles);
  if (coVaiHocVien) items.push(...hocVienItems(cohortId, cohortDeliveryMode, soLopHocVien, coQuyenThuVien));

  const staff = staffLanding(roles);
  if (staff !== null) {
    // Lối vào khu quản trị dẫn tới Tổng quan (`/quan-tri`), không phải danh sách lớp ⇒ mang tên khu.
    // Lối vào khu quản trị mang icon khiên như mục "Quản trị" ở khu giảng viên: cùng đích, cùng hình.
    const vaoQuanTri = staff.href === "/quan-tri";
    const label = vaoQuanTri ? "Quản trị" : "Lớp";
    items.push({ key: "lop-staff", label, href: staff.href, icon: vaoQuanTri ? "shield-check" : "book-open", mobile: !coVaiHocVien });
  }

  if (!coVaiHocVien && coQuyenThuVien) items.push(MUC_TAI_LIEU);
  items.push({ key: "ho-so", label: "Hồ sơ", href: "/ho-so", icon: "user", mobile: staff !== null && !coVaiHocVien });
  // Học viên thuần (không kiêm vai staff): các mục lên thanh dưới từ 768, khung `531:8056` (sáu mục). "Lớp của tôi"
  // (học viên nhiều lớp, đang ở trong một lớp) ở lại sidebar và ☰, không lên thanh dưới.
  return coVaiHocVien && staff === null ? items.map((item) => (item.key === "lop-cua-toi" ? item : { ...item, tablet: true })) : items;
}

/**
 * `true` khi `item` là mục đang đứng — dùng cho `aria-current="page"`.
 *
 * TỪNG KHOÁ MỘT, không so `pathname === item.href` chung một dòng: khi chưa
 * chọn lớp (`cohortId === null`), cả ba mục học viên cùng rơi về
 * `/lop-cua-toi` (xem `hocVienItems`) — so sánh chung sẽ đánh dấu CẢ BA cùng
 * "đang đứng", sai với đúng-một-mục-hiện-tại mà `aria-current` đòi hỏi.
 */
export function isNavItemActive(item: NavItem, pathname: string, cohortId: string | null): boolean {
  switch (item.key) {
    case "tong-quan":
      if (item.href === "/giang-vien") return pathname === "/giang-vien";
      // Chưa chọn lớp ⇒ trang danh sách lớp `/lop-cua-toi` là "Tổng quan" của học viên. Lịch học và
      // Bài tập cũng rơi về `/lop-cua-toi` nhưng không sáng: chỉ đúng một mục mang `aria-current`.
      if (cohortId === null) return pathname === "/lop-cua-toi";
      return pathname === `/lop-cua-toi/${cohortId}`;
    case "lich-hoc":
      // Trang chi tiết buổi (`/buoi/[sessionId]`, D2/Task 2) là con của luồng
      // lịch học — bấm vào từ Lịch học thì tab đó phải GIỮ NGUYÊN trạng thái
      // "đang đứng", không tụt về không-mục-nào.
      return (
        cohortId !== null &&
        (pathname.startsWith(`/lop-cua-toi/${cohortId}/lich-hoc`) ||
          pathname.startsWith(`/lop-cua-toi/${cohortId}/buoi/`))
      );
    case "bai-tap":
      return cohortId !== null && pathname.startsWith(`/lop-cua-toi/${cohortId}/bai-tap`);
    case "khoa-hoc":
      return pathname === "/khoa-hoc" || pathname.startsWith("/khoa-hoc/");
    case "tai-lieu":
      return trongNhanh(pathname, "/tai-lieu");
    case "bai-cua-toi":
      return trongNhanh(pathname, "/tai-lieu/cua-toi");
    case "lop-cua-toi":
      return pathname === "/lop-cua-toi";
    case "bai-can-cham":
      return pathname.startsWith("/giang-vien/bai-can-cham") || pathname.startsWith("/giang-vien/bai-nop/");
    case "hoc-vien":
      return pathname.startsWith("/giang-vien/hoc-vien") || /^\/giang-vien\/[^/]+\/hoc-vien(?:\/|$)/.test(pathname);
    case "quan-tri":
      return trongNhanh(pathname, "/quan-tri");
    case "qt-tong-quan":
      return pathname === "/quan-tri";
    case "qt-lop": {
      const doan = doanDauQuanTri(pathname);
      return doan !== null && !(QT_DOAN_HOC_VIEN as readonly string[]).includes(doan) && !(QT_DOAN_HE_THONG as readonly string[]).includes(doan);
    }
    case "qt-hoc-vien": {
      const doan = doanDauQuanTri(pathname);
      return doan !== null && (QT_DOAN_HOC_VIEN as readonly string[]).includes(doan);
    }
    case "qt-he-thong": {
      const doan = doanDauQuanTri(pathname);
      return doan !== null && (QT_DOAN_HE_THONG as readonly string[]).includes(doan);
    }
    case "ho-so":
      return pathname.startsWith("/ho-so");
    case "lop-staff":
      if (item.href === "/giang-vien/lop") {
        return pathname.startsWith("/giang-vien/lop") || (
          /^\/giang-vien\/(?!bai-can-cham(?:\/|$)|bai-nop(?:\/|$)|hoc-vien(?:\/|$))[^/]+(?:\/|$)/.test(pathname) &&
          !/^\/giang-vien\/[^/]+\/hoc-vien(?:\/|$)/.test(pathname)
        );
      }
      return pathname.startsWith(item.href);
    default:
      return false;
  }
}

/**
 * Chữ hiện trong badge chuông — HÀM THUẦN, tách khỏi `AppShell` để canh được
 * bằng test đồng bộ (không phụ thuộc thời điểm `fetch` xong). `null` = badge
 * ẨN (BB-2: badge chỉ hiện khi có SỐ để nói, không hiện "0" thừa).
 *
 * Counterexample thật: `unreadCount !== null` (thiếu `> 0`) sẽ hiện "0" khi
 * mọi thứ đã đọc hết — badge sai còn TỆ HƠN không có badge, vì nó nói dối là
 * "vẫn còn một cái gì đó" trong khi hòm thư đã sạch.
 */
export function bellBadgeText(unreadCount: number | null): string | null {
  return unreadCount !== null && unreadCount > 0 ? String(unreadCount) : null;
}

/** `aria-label` của chuông — cùng luật `bellBadgeText`, nói CHỮ chứ không chỉ để badge tự nói. */
export function bellAriaLabel(unreadCount: number | null): string {
  return unreadCount !== null && unreadCount > 0 ? `Thông báo — ${unreadCount} chưa đọc` : "Thông báo";
}
