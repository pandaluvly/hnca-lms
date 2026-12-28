"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { getUnreadNotificationCount } from "@/lib/api";
import {
  bellAriaLabel,
  bellBadgeText,
  cohortIdFromPathname,
  khuVucCuaVai,
  khuVucDuocVao,
  khuVucTheoVai,
  type KhuVuc,
  menuTaiKhoanItems,
  navItemsFor,
  workspaceFromPathname,
} from "@/lib/nav";
import { onNotificationsMaybeChanged } from "@/lib/notification-bus";
import { laHocVien, staffLanding } from "@/lib/roles";
import { useSignOut } from "@/lib/use-sign-out";
import { MobileBottomNav } from "./MobileBottomNav";
import { SidebarNav } from "./SidebarNav";
import { TopBar } from "./TopBar";

/**
 * Khung dùng chung cho MỌI màn sau đăng nhập (D9): topbar, nav và vùng nội dung. Chỉ
 * `ShellLayout` (`app/(shell)/layout.tsx`) dựng nó, nên đổi trang không dựng lại topbar và nav;
 * nhánh loading/error/403 của từng màn nằm trong vùng nội dung của khung này.
 *
 * `roles` TUỲ CHỌN, mặc định `[]`: prop mới không được làm vỡ chỗ gọi nào.
 *
 * `cohortDeliveryMode` TUỲ CHỌN, mặc định `null` (D15, Plan C task 6) — `ShellLayout` truyền
 * `delivery_mode` của cohort đang mở (do trang cohort báo lên) để mục nav "Lịch học" đổi thành
 * "Bài học" cho lớp `self_paced`; không có cohort thì giữ nhãn cũ.
 *
 * `coQuyenThuVien` TUỲ CHỌN, mặc định `false` — cờ quyền đọc mục Tài liệu từ `/v1/me`, chuyển cho `navItemsFor`.
 *
 * `soLopHocVien` TUỲ CHỌN, mặc định `0` — số lớp của học viên do trang lớp báo lên, chuyển thẳng
 * cho `navItemsFor` (mục "Lớp của tôi").
 *
 * Vùng nội dung có `key` theo đường dẫn nên dựng lại mỗi lần đổi trang; topbar và nav nằm ngoài
 * `key`. Hiệu ứng vào không nằm ở đây mà ở nhánh có dữ liệu của từng trang (`ReadyMain`), để nội
 * dung mờ vào đúng lúc dữ liệu về chứ không phải lúc đổi route (khi đó chỉ có skeleton trễ).
 */
export function AppShell({
  hoTen,
  roles = [],
  cohortDeliveryMode = null,
  soLopHocVien = 0,
  coQuyenThuVien = false,
  children,
}: {
  hoTen: string | null;
  roles?: readonly string[];
  cohortDeliveryMode?: string | null;
  soLopHocVien?: number;
  /** Cờ `co_quyen_thu_vien` của `/v1/me`: `true` ⇒ nav có mục "Tài liệu". */
  coQuyenThuVien?: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? "/";
  const cohortId = cohortIdFromPathname(pathname);
  const workspace = workspaceFromPathname(pathname);
  const staff = staffLanding(roles);
  // Nhãn khu chỉ mang khu tài khoản có vai vào. Trang dùng chung (`/thong-bao`, `/ho-so`) và trang
  // khu không có vai (học viên mở `/giang-vien`) giữ khu vừa đứng; mở thẳng thì theo vai cao nhất.
  const khuCuaTrang = khuVucDuocVao(pathname, roles);
  const [khuVuaDung, setKhuVuaDung] = useState<KhuVuc | null>(null);
  useEffect(() => {
    if (khuCuaTrang !== null) setKhuVuaDung(khuCuaTrang);
  }, [khuCuaTrang]);
  const khuVuc = khuCuaTrang ?? khuVuaDung ?? khuVucTheoVai(roles);
  // Tài khoản không có vai học viên đang ở khu Giảng viên thì trang dùng chung giữ nav giảng viên;
  // có vai học viên thì trang dùng chung giữ nav gộp, để không mất nhóm mục học viên.
  const navGiangVien = workspace === "giang-vien" || (khuVuc === "giang-vien" && !laHocVien(roles));
  // Khu quản trị cũng vậy: tài khoản không có vai học viên giữ nav quản trị (bốn tab) ở trang dùng chung;
  // có vai học viên thì trang dùng chung giữ nav gộp.
  const navQuanTri = workspace === "quan-tri" || (khuVuc === "quan-tri" && !laHocVien(roles));
  const items = navItemsFor(
    roles,
    cohortId,
    cohortDeliveryMode,
    navGiangVien ? "giang-vien" : navQuanTri ? "quan-tri" : "khac",
    soLopHocVien,
    coQuyenThuVien,
  );
  // Liên kết staff trên topbar chỉ còn "Lớp tôi dạy" ngoài khu giảng viên. Lối vào `/quan-tri` luôn
  // nằm trong nav: mục "Lớp" ở khu khác, mục "Quản trị" ở khu giảng viên (`navItemsFor`).
  const staffLink = staff !== null && staff.href === "/giang-vien" && workspace !== "giang-vien" ? staff : null;
  // Thanh dưới đủ mọi mục từ 768 (mục nào cũng ở thanh dưới 390 hoặc mang cờ `tablet`): ở 768 topbar ghi tên +
  // Đăng xuất thay cho ☰. Còn một mục không lên thanh dưới (vd "Lớp của tôi" của học viên nhiều lớp) thì ☰ ở lại
  // tới 1024, nơi sidebar bắt đầu hiện, để mục đó vẫn tới được.
  const thanhDuoiDayDuTuMd =
    items.some((item) => item.tablet === true) && items.every((item) => item.mobile === true || item.tablet === true);
  const { signOutNow, pending, error } = useSignOut();

  // Số chưa đọc cho chuông (D7, D9). Tự tải — KHÔNG nhận qua prop, để mọi chỗ
  // gọi `AppShell` không phải nhớ truyền thêm gì (cùng bài học "sót một chỗ
  // gọi" mà `AppHeader.roles` đã trả giá).
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    // `notifyNotificationsMaybeChanged` có thể bắn nhiều lượt gọi gần nhau (vd bấm đọc hai thông
    // báo liên tiếp) — hai request `/v1/me/notifications?limit=1` chồng lên nhau KHÔNG đảm bảo
    // xong theo ĐÚNG thứ tự đã gọi (mạng có thể trả lượt SAU trước lượt TRƯỚC). `seq` đánh số lượt
    // gọi mới nhất; một response chỉ được ghi vào state khi nó vẫn còn là lượt MỚI NHẤT tại thời
    // điểm ĐÃ GỌI (không phải thời điểm xong) — review remediation B-T5-rem, finding "Important":
    // bản đầu không canh, response TRỄ của một lượt gọi CŨ có thể ghi ĐÈ số của lượt MỚI đã xong
    // trước đó, làm chuông hiện lại một số đã lỗi thời.
    let seq = 0;
    function taiLai() {
      const luotNay = ++seq;
      void getUnreadNotificationCount()
        .then((n) => {
          if (!cancelled && luotNay === seq) setUnreadCount(n);
        })
        .catch(() => {
          // Chuông là một góc nhỏ của header — lỗi ở đây KHÔNG được làm hỏng cả
          // màn. Giữ `null` (ẩn badge) thay vì dựng `ErrorState` cho một con số.
        });
    }
    taiLai();
    // Task 5 (D7): trang `/thong-bao` đánh dấu đọc trong khi CHUÔNG này vẫn đứng yên trên màn — nó
    // sống trong `AppShell`, cây BỌC trang đó, không phải con của nó, nên không có `reload()` nào
    // của trang con chạm tới được state ở đây. `onNotificationsMaybeChanged` (`lib/notification-bus.ts`)
    // là cầu nối: trang con phát tín hiệu SAU khi đánh dấu đọc thành công, chuông nghe và tải lại.
    // Thiếu dòng này là ĐÚNG counterexample Acceptance Task 5: "Tải lại danh sách nhưng không tải
    // lại số chuông".
    const huyDangKy = onNotificationsMaybeChanged(taiLai);
    return () => {
      cancelled = true;
      huyDangKy();
    };
  }, []);

  const badgeText = bellBadgeText(unreadCount);
  const bellLabel = bellAriaLabel(unreadCount);

  return (
    <div data-khu={khuVuc} className="flex min-h-screen flex-col">
      <TopBar
        khuVuc={khuVuc}
        khuChuyenDuoc={khuVucCuaVai(roles)}
        hoTen={hoTen}
        staff={staffLink}
        studentWorkspaceHref={workspace === "giang-vien" && laHocVien(roles) ? "/lop-cua-toi" : null}
        menuItems={menuTaiKhoanItems(items)}
        thanhDuoiDayDuTuMd={thanhDuoiDayDuTuMd}
        badgeText={badgeText}
        bellLabel={bellLabel}
        signOutNow={signOutNow}
        pending={pending}
        error={error}
      />

      <div className="flex flex-1 lg:flex-row">
        <SidebarNav items={items} pathname={pathname} cohortId={cohortId} />
        {/* Chừa chỗ cho tab dưới và vùng safe-area mobile; desktop chỉ có sidebar. Ngăn Bé Thông (`data-be-thong`) từ 1280
            nằm cạnh nội dung chứ không đè lên, nên khung chừa lề phải bằng bề rộng ngăn. */}
        <div className="min-w-0 flex-1 pb-[calc(var(--bottom-nav-height)+env(safe-area-inset-bottom)+24px)] lg:pb-0 xl:has-[[data-be-thong]]:pr-[var(--hnca-ngan-be-thong)]">
          {/* `key` nằm trên khung nội dung: đổi đường dẫn thì chỉ khung này dựng lại;
              topbar và hai nav nằm ngoài nên giữ nguyên. */}
          <div key={pathname} data-page-content className="mx-auto w-full max-w-[var(--hnca-khung-trang)] px-4 sm:px-6 lg:px-8 xl:px-10">
            {children}
          </div>
        </div>
        <MobileBottomNav items={items.filter((item) => item.mobile === true || item.tablet === true)} pathname={pathname} cohortId={cohortId} />
      </div>
    </div>
  );
}
