"use client";

/**
 * `/buoi/[sessionId]` — link ngắn của thư và tin Zalo nhắc lịch cũ. Tìm lớp của buổi qua ghi danh của người đang
 * đăng nhập rồi chuyển tới `/lop-cua-toi/[cohortId]/buoi/[sessionId]`. Chưa đăng nhập thì shell đưa về `/dang-nhap`
 * kèm đường quay lại đúng link này. Không có ghi danh học viên cho buổi: người đứng lớp hoặc quản trị chuyển về màn
 * staff của họ, người khác thấy câu "không tìm thấy".
 */

import { use, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, CardBody } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState, ReadyMain } from "@/components/ui/states";
import { timDichBuoi } from "@/lib/buoi-chuyen-huong";
import { KHUNG_HEP } from "@/lib/page-width";
import { loginHref } from "@/lib/return-path";
import { staffLanding } from "@/lib/roles";
import { useShellSession } from "@/lib/shell-session";
import { useAsync } from "@/lib/use-async";

const PAGE_WIDTH = `${KHUNG_HEP} py-4`;

export default function BuoiChuyenHuongPage({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = use(params);
  const router = useRouter();
  const { me } = useShellSession();
  const state = useAsync(`buoi-chuyen-huong:${sessionId}`, () => timDichBuoi(sessionId));
  const staff = me === null ? null : staffLanding(me.roles);

  const href = state.status === "ready" ? (state.data.kind === "chuyen-toi" ? state.data.href : (staff?.href ?? null)) : null;
  useEffect(() => {
    if (href !== null) router.replace(href);
  }, [href, router]);
  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace(loginHref(`/buoi/${sessionId}`));
  }, [state, router, sessionId]);

  if (state.status === "loading" || href !== null || (state.status === "error" && state.unauthorized)) {
    return (
      <main className={PAGE_WIDTH}>
        <LoadingState />
      </main>
    );
  }

  if (state.status === "error") {
    return (
      <main className={PAGE_WIDTH}>
        <Card>
          <CardBody>
            <ErrorState message={state.message} onRetry={state.reload} />
          </CardBody>
        </Card>
      </main>
    );
  }

  return (
    <ReadyMain className={PAGE_WIDTH}>
      <Card>
        <CardBody>
          <EmptyState
            title="Không tìm thấy buổi học này"
            description="Buổi không tồn tại, hoặc tài khoản đang đăng nhập không có tên trong lớp của buổi này. Nếu anh/chị dùng nhầm tài khoản, đăng xuất rồi đăng nhập lại bằng tài khoản đã đăng ký học."
            action={
              <Link href="/lop-cua-toi" className="inline-flex min-h-11 items-center kieu-than font-medium text-primary underline">
                Về lớp của tôi
              </Link>
            }
          />
        </CardBody>
      </Card>
    </ReadyMain>
  );
}
