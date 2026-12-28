"use client";

/**
 * `/oauth/dong-y` — trang đồng ý của luồng OAuth cho client MCP (`.ai/DR-programs-va-mcp.md` D2).
 * Máy chủ uỷ quyền đưa người dùng ĐÃ đăng nhập tới đây kèm query đã ký (`sig`).
 *
 * Client nào cũng tự đăng ký được (DCR), nên tên client là do client tự khai. Trang hiện thêm
 * nơi sẽ nhận mã (`redirect_uri`) — thứ duy nhất ở đây người dùng kiểm được: host của nó, hoặc
 * scheme khi URI dùng scheme riêng của ứng dụng (`com.vi-du.app:/cb`, không có host).
 *
 * Không gọi gì lúc mount ngoài đọc tên client; đồng ý/từ chối chỉ gửi khi người dùng bấm.
 */

import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/brand/Logo";
import { ErrorState } from "@/components/ui/states";

type Request = {
  readonly query: string;
  readonly clientId: string;
  readonly destination: string;
  readonly scopes: readonly string[];
};

const MO_TA_SCOPE: Record<string, string> = {
  openid: "Biết anh/chị là ai",
  profile: "Xem tên hiển thị",
  email: "Xem email",
  offline_access: "Giữ kết nối khi anh/chị không mở ứng dụng",
};

function readRequest(search: string): Request | null {
  const params = new URLSearchParams(search);
  const clientId = params.get("client_id");
  const redirectUri = params.get("redirect_uri");
  if (!params.has("sig") || !clientId || !redirectUri) return null;
  let destination: string;
  try {
    const url = new URL(redirectUri);
    destination = url.host || url.protocol.replace(/:$/, "");
  } catch {
    return null;
  }
  const scopes = (params.get("scope") ?? "").split(" ").filter(Boolean);
  return { query: search, clientId, destination, scopes };
}

export default function OAuthConsentPage() {
  // `undefined` = chưa đọc xong URL (đọc sau mount, tránh lệch hydration).
  const [request, setRequest] = useState<Request | null | undefined>(undefined);
  const [clientName, setClientName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const parsed = readRequest(window.location.search.slice(1));
    setRequest(parsed);
    if (parsed === null) return;
    void fetch(`/api/auth/oauth2/public-client?client_id=${encodeURIComponent(parsed.clientId)}`)
      .then(async (res) => (res.ok ? ((await res.json()) as { client_name?: unknown }) : null))
      .then((body) => {
        if (typeof body?.client_name === "string" && body.client_name.trim() !== "") setClientName(body.client_name);
      })
      .catch(() => undefined);
  }, []);

  async function decide(accept: boolean) {
    if (!request) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accept, oauth_query: request.query }),
      });
      if (!res.ok) throw new Error(`Máy chủ trả ${res.status}.`);
      const body = (await res.json()) as { url?: unknown; redirect_uri?: unknown };
      const target = typeof body.url === "string" ? body.url : body.redirect_uri;
      if (typeof target !== "string") throw new Error("Máy chủ không trả về địa chỉ quay lại ứng dụng.");
      window.location.href = target;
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
        <ShieldCheck className="size-5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
        <span>Cho phép kết nối</span>
      </h1>

      {request === undefined ? null : request === null ? (
        <ErrorState title="Yêu cầu không hợp lệ" message="Yêu cầu kết nối không hợp lệ. Hãy bắt đầu kết nối lại từ ứng dụng AI của anh/chị." />
      ) : (
        <div className="flex flex-col gap-4">
          <p className="text-center kieu-than">
            <strong>{clientName ?? "Một ứng dụng"}</strong> muốn truy cập tài khoản Hưng nghiệp cùng AI của
            anh/chị.
          </p>
          <p className="text-center kieu-body-admin text-muted-foreground">
            Sau khi đồng ý, anh/chị được chuyển tới <strong>{request.destination}</strong>. Chỉ đồng ý nếu
            anh/chị vừa tự bấm kết nối từ ứng dụng đó.
          </p>
          {request.scopes.length > 0 ? (
            <ul className="list-disc space-y-1 pl-6 kieu-body-admin">
              {request.scopes.map((scope) => (
                <li key={scope}>{MO_TA_SCOPE[scope] ?? scope}</li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-col gap-2">
            <Button size="lg" onClick={() => void decide(true)} disabled={busy}>
              Đồng ý
            </Button>
            <Button size="lg" variant="secondary" onClick={() => void decide(false)} disabled={busy}>
              Từ chối
            </Button>
          </div>
        </div>
      )}

      {error !== null ? (
        <div className="mt-6">
          <ErrorState message={error} />
        </div>
      ) : null}
    </main>
  );
}
