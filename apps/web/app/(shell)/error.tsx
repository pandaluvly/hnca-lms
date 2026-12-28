"use client";

import { ErrorState } from "@/components/ui/states";
import { KHUNG_HEP } from "@/lib/page-width";

export default function ShellError({ reset }: { readonly error: Error & { digest?: string }; readonly reset: () => void }) {
  return (
    <main className={`${KHUNG_HEP} py-4`}>
      <ErrorState
        title="Đã có lỗi xảy ra"
        message="Trang này gặp sự cố khi tải. Anh/chị vui lòng thử lại; nếu lỗi vẫn còn, hãy báo cho HNCA để được hỗ trợ."
        onRetry={reset}
      />
    </main>
  );
}
