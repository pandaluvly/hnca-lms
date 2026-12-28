"use client";

/**
 * `/thong-bao` — danh sách thông báo + đánh dấu đã đọc (DR D7, Plan B Task 5).
 *
 * Mở cho MỌI vai — R-08 (`GET /v1/me/notifications`) không mang `@Roles(...)` (`me.controller.ts`
 * docstring: "route DUY NHẤT trong controller này KHÔNG @Roles"), cùng route `lib/nav.ts` đã gắn
 * cho MỌI tổ hợp vai (mục "Thông báo" luôn có, không theo `laHocVien`/`staffLanding`).
 */

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { NotificationList } from "@/components/notifications/NotificationList";
import { Card, CardBody } from "@/components/ui/card";
import { SectionCard } from "@/components/ui/section-card";
import { ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { PageHeader } from "@/components/ui/page-header";
import { FORBIDDEN_THONG_BAO } from "@/lib/messages";
import { getMyNotifications } from "@/lib/api";
import { useAsync } from "@/lib/use-async";
import { KHUNG_HEP } from "@/lib/page-width";

export default function NotificationsPage() {
  const router = useRouter();

  const state = useAsync("thong-bao", () => getMyNotifications());

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  if (state.status === "loading") {
    return (
      <main className={`${KHUNG_HEP} py-4`}>
        <LoadingState />
      </main>
    );
  }
  if (state.status === "error") {
    return (
      <main className={`${KHUNG_HEP} py-4`}>
        <Card>
          <CardBody>
            {state.forbidden ? (
              <ForbiddenState message={FORBIDDEN_THONG_BAO} />
            ) : (
              <ErrorState message={state.message} onRetry={state.reload} />
            )}
          </CardBody>
        </Card>
      </main>
    );
  }

  const { notifications, unreadCount, nextCursor } = state.data;

  return (
    <ReadyMain className={`${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`}>
      <PageHeader title="Thông báo" />
      <SectionCard title="Tất cả thông báo">
        <NotificationList
          notifications={notifications}
          unreadCount={unreadCount}
          nextCursor={nextCursor}
          reload={state.reload}
        />
      </SectionCard>
    </ReadyMain>
  );
}
