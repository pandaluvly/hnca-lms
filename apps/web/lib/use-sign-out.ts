"use client";

/**
 * Đường đăng xuất DÙNG CHUNG cho mọi nút "Đăng xuất".
 *
 * VÌ SAO LÀ HOOK CHỨ KHÔNG PHẢI CHÉP HAI CHỖ: có đúng hai nút đăng xuất
 * (`AppShell` — D9, trước đó là `AppHeader` — và `ForbiddenState`), và cả hai
 * bản đầu đều viết
 * `void signOut().then(() => router.replace(...))`. Dạng đó sai ba lần cùng lúc:
 *   1. `signOut()` reject -> unhandled rejection, người dùng **kẹt tại chỗ** mà
 *      màn hình không nói gì. Với `ForbiddenState` thì đó là hỏng nặng nhất
 *      có thể — nút đó CHÍNH LÀ lối thoát duy nhất của màn 403;
 *   2. bấm nhiều lần -> nhiều request song song;
 *   3. điều hướng nằm trong `.then()` nhưng lỗi thì không nhánh nào xử lý.
 * Gom vào một chỗ để sửa một lần, và để hai nút cư xử giống nhau.
 *
 * Điều hướng CHỈ khi `signOut()` thành công — `lib/api.ts` đã ném lỗi cho cả
 * mạng hỏng lẫn HTTP non-2xx, nên "thành công" ở đây là thật.
 */

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { signOut } from "./api";

/**
 * Phần QUYẾT ĐỊNH của luồng đăng xuất, tách khỏi React có chủ đích.
 *
 * Review độc lập vòng 2 (2026-09-08) chỉ đúng chỗ: ba test chỉ khoá `signOut()`,
 * còn thứ dễ hỏng nhất lại là *thứ tự* — "điều hướng CHỈ khi thành công" và
 * "mở khoá nút DÙ THẾ NÀO". Hai điều đó nằm trong hook, mà repo này không có
 * hạ tầng render React trong test, nên mutation bỏ `.catch` hoặc dời điều hướng
 * vào `finally` vẫn xanh — tức cổng không canh gì.
 *
 * Nên logic ra đây, nhận callback thay vì tự gọi `router`/`setState`. Hook bên
 * dưới chỉ còn là dây nối. Test khoá được cả ba nhánh mà không cần DOM.
 */
export async function signOutFlow(deps: {
  signOut: () => Promise<void>;
  /** Điều hướng. CHỈ được gọi khi đăng xuất thành công thật. */
  onSuccess: () => void;
  onFailure: (message: string) => void;
  /** Mở khoá nút. LUÔN chạy — kể cả khi thành công, xem ghi chú ở hook. */
  onSettled: () => void;
}): Promise<void> {
  try {
    await deps.signOut();
    deps.onSuccess();
  } catch (err) {
    deps.onFailure(err instanceof Error ? err.message : String(err));
  } finally {
    deps.onSettled();
  }
}

export function useSignOut(): {
  signOutNow: () => void;
  pending: boolean;
  error: string | null;
} {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signOutNow = useCallback(() => {
    if (pending) return;
    setPending(true);
    setError(null);
    void signOutFlow({
      signOut,
      onSuccess: () => router.replace("/dang-nhap"),
      onFailure: setError,
      // Mở khoá KỂ CẢ khi thành công. Bản trước cố ý không mở, lý luận là
      // "component sắp unmount nên setState là vô nghĩa" — review vòng 2 bác
      // đúng: `router.replace()` KHÔNG bảo đảm unmount (điều hướng bị chặn,
      // route trùng, hoặc màn 403 nằm trong layout không thay). Khi đó nút khoá
      // VĨNH VIỄN và người dùng mất luôn lối thoát duy nhất. Đánh đổi nhận
      // ra: nút có thể sáng lại một nhịp trước khi chuyển trang — thà vậy còn
      // hơn kẹt cứng. (setState sau unmount ở React 18+ không cảnh báo nữa.)
      onSettled: () => setPending(false),
    });
  }, [pending, router]);

  return { signOutNow, pending, error };
}
