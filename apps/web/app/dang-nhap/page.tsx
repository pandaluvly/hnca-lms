"use client";

import { useState } from "react";
import Link from "next/link";
import { LogIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { GoogleLogo } from "@/components/brand/GoogleLogo";
import { Logo } from "@/components/brand/Logo";
import { ErrorState } from "@/components/ui/states";
import { EMAIL_LIEN_HE, LINK_ZALO_LIEN_HE, SDT_LIEN_HE_HIEN_THI } from "@/lib/lien-he";
import { safeReturnPath } from "@/lib/return-path";
import { CHINH_SACH_CONG_BO } from "../chinh-sach-quyen-rieng-tu/cong-bo";

/**
 * `/dang-nhap` — `SPEC-web-ui §4.1`.
 *
 * Dòng "Dùng đúng email đã đăng ký khoá học" là BẮT BUỘC, không phải trang trí:
 * theo Account Claim Model (`SPEC-web §1`), tài khoản nhận qua email chuẩn hoá.
 * Đăng nhập bằng Google khác email ⇒ vào ĐƯỢC nhưng KHÔNG có lớp nào — người
 * dùng sẽ tưởng mất lớp.
 *
 * `?next=` — đường quay lại sau đăng nhập (trang trong shell khi chưa đăng nhập, `/check-in/[sessionId]?t=…`,
 * `/nop-file?t=…`). Chỉ nhận đường dẫn tương đối cùng origin (`safeReturnPath`, `lib/return-path.ts`);
 * giá trị khác rơi về `"/"`, KHÔNG chặn cả trang đăng nhập vì một query lạ.
 */
export default function LoginPage() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function signIn() {
    setBusy(true);
    setError(null);
    try {
      // Đọc `next` NGAY LÚC BẤM (trong handler, không trong thân render) — trang này không có gì
      // đọc trước đó phụ thuộc `window`, nên không cần né hydration bằng `useEffect` như `now` ở
      // `CohortHomePage`/token ở `CheckInScreen`.
      const nextUrl = safeReturnPath(new URLSearchParams(window.location.search).get("next")) ?? "/";
      const res = await fetch("/api/auth/sign-in/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "google", callbackURL: nextUrl }),
      });
      if (!res.ok) throw new Error(`Máy chủ trả ${res.status}.`);
      const body: unknown = await res.json();
      const url = typeof body === "object" && body !== null && "url" in body ? (body as { url?: unknown }).url : null;
      if (typeof url !== "string") throw new Error("Máy chủ không trả về địa chỉ đăng nhập.");
      window.location.href = url;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full flex-col items-center justify-center px-4 pb-12 pt-6">
      <Card className="w-full max-w-[358px]">
        <CardBody className="p-6">
          <div className="mb-8 flex justify-center">
            <Logo />
          </div>

          <h1 className="kieu-headline flex items-center justify-center gap-2">
            <LogIn className="size-5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
            <span>Đăng nhập</span>
          </h1>

          <p className="kieu-than mt-2 text-center text-muted-foreground">
            Học viên, giảng viên và quản trị dùng chung trang này.
          </p>

          <Button className="mt-6 w-full" variant="google" size="lg" onClick={() => void signIn()} disabled={busy}>
            <GoogleLogo />
            {busy ? "Đang chuyển tới Google…" : "Tiếp tục bằng Google"}
          </Button>

          <p className="kieu-body-admin mt-3 text-center text-muted-foreground">
            Dùng đúng email đã đăng ký chương trình.
          </p>

          <div className="mt-5 rounded-[var(--radius)] bg-background p-4">
            <p className="kieu-than-strong">Không vào được?</p>
            <p className="kieu-body-admin mt-1 text-muted-foreground">
              {LINK_ZALO_LIEN_HE === null ? "Viết thư tới" : "Nhắn Zalo"}{" "}
              {LINK_ZALO_LIEN_HE === null ? (
                <a href={`mailto:${EMAIL_LIEN_HE}`} className="font-medium text-primary underline">
                  {EMAIL_LIEN_HE}
                </a>
              ) : (
                <a
                  href={LINK_ZALO_LIEN_HE}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-primary underline"
                >
                  {SDT_LIEN_HE_HIEN_THI}
                </a>
              )}
              , gửi kèm email đã đăng ký để được kiểm tra.
            </p>
          </div>

          {error !== null ? (
            <div className="mt-5">
              <ErrorState message={error} />
            </div>
          ) : null}

          {CHINH_SACH_CONG_BO ? (
            <p className="mt-4 text-center">
              <Link href="/chinh-sach-quyen-rieng-tu" className="kieu-body-admin inline-flex min-h-11 items-center text-muted-foreground underline">
                Chính sách quyền riêng tư
              </Link>
            </p>
          ) : null}
        </CardBody>
      </Card>
    </main>
  );
}
