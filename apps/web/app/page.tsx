"use client";

/**
 * `/` — điều hướng, KHÔNG có giao diện riêng (`SPEC-web-ui §4.0`).
 *
 * Rẽ nhánh theo SỐ LỚP VÀO ĐƯỢC: đúng 1 ghi danh nhóm "vào được" thì vào thẳng Home của lớp đó,
 * bỏ bước "Lớp của tôi" — màn đó lúc ấy là danh sách một dòng, bắt bấm thêm một lần để tới thứ họ
 * vào đây để xem. Ghi danh chờ/đã rời không có lớp để vào, nên không tính.
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ApiError, getMe, getMyEnrollments } from "@/lib/api";
import type { MeProfile } from "@/lib/schemas";
import { ErrorState, ForbiddenState, LoadingState } from "@/components/ui/states";
import { FORBIDDEN_HOC_VIEN } from "@/lib/messages";
import { staffLanding } from "@/lib/roles";
import { enrollmentAccess } from "@/lib/status";

export default function RootRedirect() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      // Khai NGOÀI `try` có chủ đích: nhánh `catch` bên dưới cần `roles` để rẽ
      // theo vai (§4.1b), mà `const` khai trong `try` thì `catch` không thấy.
      // `null` nghĩa là chính `getMe()` hỏng ⇒ không có vai nào để rẽ, rơi về
      // hành vi cũ — đúng, vì lúc đó ta chưa biết người này là ai.
      let me: MeProfile | null = null;
      try {
        me = await getMe();
        const enrollments = await getMyEnrollments();
        if (cancelled) return;

        // 0 lớp cũng đi `/lop-cua-toi` — để CHÍNH màn đó hiện "chưa thấy lớp
        // nào" (§6.2). Dựng màn rỗng thứ hai ở đây là hai chỗ phải sửa khi đổi lời.
        const vaoDuoc = enrollments.filter((item) => enrollmentAccess(item.status) === "vao_duoc");
        const only = vaoDuoc.length === 1 ? vaoDuoc[0] : undefined;
        router.replace(only ? `/lop-cua-toi/${only.cohort.id}` : "/lop-cua-toi");
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.kind === "unauthorized") {
          router.replace("/dang-nhap");
          return;
        }
        // 403 KHÔNG đẩy về `/dang-nhap`: người ta ĐANG đăng nhập, đá về trang
        // đăng nhập là nói sai lý do và tạo vòng lặp (đăng nhập lại vẫn 403).
        if (err instanceof ApiError && err.kind === "forbidden") {
          // ── §4.1(b): RẼ THEO VAI TRƯỚC KHI KẾT LUẬN "không vào được" ──
          //
          // Đây là ngõ cụt CÓ SẴN mà lát A gỡ luôn, không phải tính năng mới.
          // `/v1/me/enrollments` là `@Roles("student")`, nên admin/giảng viên
          // KHÔNG có vai `student` ăn 403 ngay ở `/` và rơi vào `ForbiddenState`
          // — không header, không một lối nào tới `/quan-tri`. Ca thật đã gặp:
          // `super_admin` mở web, `/v1/me` trả 200 mà `/v1/me/enrollments` 403.
          //
          // `roles` đã NẰM SẴN TRONG TAY từ `getMe()` ở trên — không gọi thêm
          // lượt mạng nào. Học viên bình thường không đi qua nhánh này (họ không
          // 403), nên S-16 không đổi một bước nào.
          const staff = staffLanding(me?.roles ?? []);
          if (staff !== null) {
            router.replace(staff.href);
            return;
          }
          // Không vai staff nào ⇒ giữ nguyên hành vi cũ.
          // Câu chữ do MÀN HÌNH chọn, không lấy `err.message` (`api.ts` nay chỉ
          // nói sự việc — §6.2). Giữ nguyên văn chuỗi đang chạy prod, S-16.
          setForbidden(FORBIDDEN_HOC_VIEN);
          return;
        }
        // KHÔNG mặc định coi lỗi là "chưa đăng nhập": đẩy người đang đăng nhập
        // về trang đăng nhập lúc API sự cố vừa gây hoang mang vừa che sự cố thật.
        setError(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [router]);

  return (
    <main className="mx-auto max-w-[var(--hnca-khung-dt)] p-4">
      {forbidden !== null ? (
        <ForbiddenState message={forbidden} />
      ) : error === null ? (
        <LoadingState />
      ) : (
        <ErrorState message={error} onRetry={() => location.reload()} />
      )}
    </main>
  );
}
