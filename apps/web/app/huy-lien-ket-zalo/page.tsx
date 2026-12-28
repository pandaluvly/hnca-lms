"use client";

/**
 * `/huy-lien-ket-zalo?t=<token>` — DC-zalo-T1b Task 2, trang CÔNG KHAI (KHÔNG cần đăng nhập,
 * người bấm nút trong email có thể chưa từng đăng nhập trên trình duyệt này).
 *
 * `t` đọc từ `window.location.search` trong `useEffect` (SAU mount, tránh lệch hydration
 * SSR/client) — cùng lý do `CheckInScreen.tsx`.
 *
 * ── KHÁC `CheckInScreen.tsx`: KHÔNG tự gọi API lúc mount ──
 *
 * DC §"Quyết định thiết kế" mục 5: "Nút hủy không được là GET có tác dụng phụ" — máy quét link tự
 * động của hộp thư (mở mọi GET trong email để quét virus/preview) sẽ mở trang này, và nếu trang tự
 * POST ngay khi tải thì máy quét đó gỡ nhầm liên kết thay người dùng. Trang chỉ HIỆN một nút; POST
 * chỉ chạy khi người dùng THẬT bấm.
 */

import { useEffect, useState } from "react";
import { Link2Off } from "lucide-react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/states";
import { Logo } from "@/components/brand/Logo";
import { ApiError, unlinkZaloLinkByToken } from "@/lib/api";
import { ZALO_UNLINK_GENERIC_ERROR, ZALO_UNLINK_INVALID_OR_EXPIRED, ZALO_UNLINK_MISSING_TOKEN } from "@/lib/messages";

type Screen =
  | { readonly kind: "idle"; readonly token: string }
  | { readonly kind: "missing_token" }
  | { readonly kind: "loading"; readonly token: string }
  | { readonly kind: "success" }
  | { readonly kind: "error"; readonly token: string; readonly message: string };

export default function HuyLienKetZaloPage() {
  // `undefined` = chưa đọc xong URL — chưa quyết định được `missing_token` hay `idle`.
  const [screen, setScreen] = useState<Screen | undefined>(undefined);

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("t");
    setScreen(token === null || token.trim() === "" ? { kind: "missing_token" } : { kind: "idle", token });
  }, []);

  async function huyLienKet() {
    if (screen?.kind !== "idle" && screen?.kind !== "error") return;
    const token = screen.token;
    setScreen({ kind: "loading", token });
    try {
      await unlinkZaloLinkByToken(token);
      setScreen({ kind: "success" });
    } catch (err) {
      if (err instanceof ApiError && err.code === "INVALID_OR_EXPIRED_TOKEN") {
        setScreen({ kind: "error", token, message: ZALO_UNLINK_INVALID_OR_EXPIRED });
        return;
      }
      // Lỗi chung/mất mạng — có thể là tạm thời (server 5xx, mất mạng một chốc), KHÔNG giống
      // token sai/hết hạn (không bao giờ tự hết lỗi) — nút phải bấm lại được, không khoá vĩnh
      // viễn tới khi người dùng tải lại trang.
      setScreen({ kind: "error", token, message: ZALO_UNLINK_GENERIC_ERROR });
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-[var(--hnca-khung-dt)] flex-col justify-center p-6">
      <div className="mb-8 flex justify-center">
        <Logo />
      </div>

      <h1 className="mb-4 flex items-center justify-center gap-2 kieu-headline tracking-[-0.02em]">
        <Link2Off className="size-5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
        <span>Huỷ liên kết Zalo</span>
      </h1>

      {screen === undefined ? null : screen.kind === "missing_token" ? (
        <ErrorState title="Không tìm thấy mã huỷ liên kết" message={ZALO_UNLINK_MISSING_TOKEN} />
      ) : screen.kind === "success" ? (
        <InlineAlert tone="success" className="hn-hien-len">
          Đã huỷ liên kết Zalo. Tài khoản Zalo này không còn dùng chung với tài khoản của anh/chị nữa.
        </InlineAlert>
      ) : (
        <div className="flex flex-col items-center gap-3">
          <p className="text-center kieu-body-admin text-muted-foreground">
            Nếu anh/chị không thực hiện việc liên kết tài khoản Zalo này, bấm nút dưới đây để huỷ ngay.
          </p>
          <Button onClick={() => void huyLienKet()} loading={screen.kind === "loading"} loadingText="Đang huỷ…">
            Không phải tôi — huỷ liên kết
          </Button>
          {screen.kind === "error" ? (
            <div className="w-full">
              <ErrorState title="Chưa huỷ được liên kết" message={screen.message} />
            </div>
          ) : null}
        </div>
      )}
    </main>
  );
}
