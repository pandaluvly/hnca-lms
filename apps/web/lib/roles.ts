/**
 * NGUỒN DUY NHẤT tra `roles` — "vai nào thì vào màn staff nào", VÀ (từ D9,
 * review remediation B-T1-rem) "vai nào thì thấy nhóm mục học viên".
 *
 * Ba chỗ cần cùng một câu trả lời cho luật staff (`SPEC-web-ui-staff §4.1`):
 * nhánh `catch` của `/` (đường vào b), liên kết trên `AppShell` (đường vào c,
 * topbar — D9, trước đó là `AppHeader`), và cổng vai của `/quan-tri/*` (§5.2
 * mục 0, làm ở lát A4). Ba bản sao của cùng một luật là ba cơ hội để hai bản
 * đồng ý còn bản thứ ba lệch — và lệch ở đây nghĩa là header mời người ta vào
 * một màn mà màn đó lại đuổi họ ra.
 *
 * `lib/nav.ts::navItemsFor` (D9) thêm một chỗ tra vai thứ tư — nhóm mục "Tổng
 * quan · Lịch học · Bài tập" chỉ hiện khi có vai `student`. Bản đầu của
 * `nav.ts` đọc thẳng `roles.includes("student")` tại chỗ — hai nguồn tra vai
 * trong cùng một tính năng là đúng lỗ mà file này tồn tại để bịt (review
 * remediation B-T1-rem bắt). `laHocVien` dưới đây gom nó về lại MỘT chỗ.
 *
 * ⚠️ **KIỂM TẬP HỢP, KHÔNG ĐỌC PHẦN TỬ ĐẦU MẢNG.** `roles` là mảng, thứ tự do
 * server quyết và KHÔNG phải hợp đồng. Một cài đặt kiểu `roles[0] === "..."`
 * chạy đúng với `["super_admin","trainer"]` và sai với `["trainer","super_admin"]`
 * — cùng một tài khoản, khác nhau chỉ vì thứ tự dòng trong một câu SQL. Nghiệm
 * thu S-17d đo đúng chuyện này, với CẢ HAI thứ tự.
 */

/** Vai được vào `/quan-tri` — khớp `@Roles("academic_admin","super_admin")` của lệnh mở buổi. */
const VAI_QUAN_TRI = ["academic_admin", "super_admin"] as const;

/** Vai được vào `/giang-vien`. */
const VAI_GIANG_VIEN = ["trainer", "mentor"] as const;

/** Vai học viên — khớp `@Roles("student")` của R-02/R-03 (`me.controller.ts`). */
const VAI_HOC_VIEN = "student";

export interface StaffLanding {
  /** Đường dẫn màn staff tương ứng. */
  readonly href: "/quan-tri" | "/giang-vien";
  /** Nhãn hiện trên `AppShell` (liên kết staff ở topbar). */
  readonly label: string;
}

/** `true` khi tài khoản có vai quản trị — dùng cho cổng vai `/quan-tri/*` (§5.2 mục 0). */
export function laQuanTri(roles: readonly string[]): boolean {
  return roles.some((r) => (VAI_QUAN_TRI as readonly string[]).includes(r));
}

/** `true` khi tài khoản có vai giảng viên — xác định nav khu `/giang-vien`. */
export function laGiangVien(roles: readonly string[]): boolean {
  return roles.some((r) => (VAI_GIANG_VIEN as readonly string[]).includes(r));
}

/**
 * Màn staff của tài khoản này, hoặc `null` nếu không có vai staff nào.
 *
 * **Admin là tập trên**: có cả vai quản trị lẫn vai giảng viên thì ra ĐÚNG MỘT
 * liên kết, và là "Quản trị" (S-17c). Không hiện hai liên kết — người dùng không
 * cần chọn giữa hai cửa vào cùng một hệ thống.
 */
export function staffLanding(roles: readonly string[]): StaffLanding | null {
  if (laQuanTri(roles)) return { href: "/quan-tri", label: "Quản trị" };
  if (laGiangVien(roles))
    return { href: "/giang-vien", label: "Lớp tôi dạy" };
  return null;
}

/**
 * `true` khi tài khoản có vai học viên — dùng ở `AppShell`/`lib/nav.ts` (D9)
 * để quyết định có hiện nhóm mục "Tổng quan · Lịch học · Bài tập" không.
 */
export function laHocVien(roles: readonly string[]): boolean {
  return roles.includes(VAI_HOC_VIEN);
}
