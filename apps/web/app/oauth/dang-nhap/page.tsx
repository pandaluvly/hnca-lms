"use client";

/**
 * `/oauth/dang-nhap` — trang đăng nhập của luồng OAuth cho client MCP (`.ai/DR-programs-va-mcp.md`
 * D2). Máy chủ uỷ quyền chuyển người CHƯA đăng nhập tới đây kèm query đã ký (`sig`).
 *
 * Bấm nút ⇒ đăng nhập Google như `/dang-nhap`, nhưng gửi kèm `oauth_query` = nguyên query đã ký.
 * Plugin OAuth giữ query đó qua vòng Google; đăng nhập xong nó tự chạy tiếp `authorize` và đưa
 * người dùng tới `/oauth/dong-y`.
 */

import { useEffect, useState } from "react";
import { LogIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/brand/Logo";
import { ErrorState } from "@/components/ui/states";

export default function OAuthLoginPage() {
  // `undefined` = chưa đọc xong URL (đọc sau mount, tránh lệch hydration).
  const [oauthQuery, setOauthQuery] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const search = window.location.search.slice(1);
    setOauthQuery(new URLSearchParams(search).has("sig") ? search : null);
  }, []);

  async function signIn(query: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/sign-in/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "google", callbackURL: "/", oauth_query: query }),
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
    <main className="mx-auto flex min-h-dvh max-w-[var(--hnca-khung-dt)] flex-col justify-center p-6">
      <div className="mb-8 flex justify-center">
        <Logo />
      </div>

      <h1 className="mb-6 flex items-center justify-center gap-2 kieu-headline tracking-[-0.02em]">
        <LogIn className="size-5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
        <span>Đăng nhập để kết nối trợ lý AI</span>
      </h1>

      {oauthQuery === undefined ? null : oauthQuery === null ? (
        <ErrorState title="Yêu cầu không hợp lệ" message="Liên kết uỷ quyền không hợp lệ. Hãy bắt đầu kết nối lại từ ứng dụng AI của anh/chị." />
      ) : (
        <>
          <Button size="lg" onClick={() => void signIn(oauthQuery)} disabled={busy}>
            {busy ? "Đang chuyển tới Google…" : "Đăng nhập bằng Google"}
          </Button>
          <p className="mt-4 text-center kieu-body-admin text-muted-foreground">
            Dùng đúng email anh/chị đã đăng ký khoá học.
          </p>
        </>
      )}

      {error !== null ? (
        <div className="mt-6">
          <ErrorState message={error} />
        </div>
      ) : null}
    </main>
  );
}
