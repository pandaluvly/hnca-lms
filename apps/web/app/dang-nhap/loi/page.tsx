import type { Metadata } from "next";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Logo } from "@/components/brand/Logo";
import { thongDiepLoiDangNhap } from "./thong-diep-loi";

export const metadata: Metadata = {
  title: "Chưa đăng nhập được — Hưng Nghiệp Cùng AI",
};

/**
 * `/dang-nhap/loi` — nơi Better Auth chuyển người dùng tới khi đăng nhập Google lỗi
 * (`onAPIError.errorURL`), kèm `?error=<mã>`. Chỉ mã có trong `thong-diep-loi.ts` mới đổi thành
 * lời riêng; chuỗi lỗi gốc không bao giờ lên màn hình.
 *
 * Không đọc `?next=`: nút "Đăng nhập lại" về `/dang-nhap` trống, người dùng chọn lại từ đầu.
 */
export default async function DangNhapLoiPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { error } = await searchParams;

  return (
    <main className="mx-auto flex min-h-dvh w-full flex-col items-center justify-center px-4 pb-12 pt-6">
      <Card className="w-full max-w-[358px]">
        <CardBody className="p-6">
          <div className="mb-8 flex justify-center">
            <Logo />
          </div>

          <h1 className="kieu-headline text-center">Chưa đăng nhập được</h1>
          <p className="kieu-than mt-2 text-center text-muted-foreground">{thongDiepLoiDangNhap(error)}</p>
          <ButtonLink href="/dang-nhap" size="lg" className="mt-6">
            Đăng nhập lại
          </ButtonLink>
          <p className="kieu-body-admin mt-3 text-center text-muted-foreground">Vẫn lỗi? Nhắn đội ngũ HNCA.</p>
        </CardBody>
      </Card>
    </main>
  );
}
