"use client";

/**
 * `/check-in/[sessionId]?t=<mã>` — học viên tự check-in bằng mã QR xoay vòng (DR D17, Plan F
 * Task 4). Toàn bộ trạng thái/logic sống Ở ĐÂY, KHÔNG trong `app/check-in/[sessionId]/page.tsx` —
 * spec KHÔNG thể nằm cùng thư mục `[sessionId]` (`node:test`/`tsx --test` diễn giải `[...]` trong
 * ĐƯỜNG DẪN FILE SPEC làm glob, chạy 0 test ÂM THẦM — cùng bẫy đã ghi ở
 * `app/lop-cua-toi/touch-targets.spec.tsx` và `app/lop-cua-toi/lop-cua-toi.spec.tsx`).
 *
 * ── Vì sao KHÔNG dùng `useAsync` (`lib/use-async.ts`) ──
 *
 * `useAsync` không mang `ApiError.code` ra ngoài (`AsyncState` chỉ có `unauthorized`/`forbidden`).
 * Behaviour Task 4 đòi "báo kết quả bằng lời tiếng Việt TỪNG MÃ LỖI" — năm mã 400/409/404 khác
 * nhau từ `CohortsService.selfCheckIn` (`lib/messages.ts::checkInErrorMessage`) — nên cần đọc được
 * `err.code` tại chỗ bắt lỗi, đúng khuôn `AssignmentSection`/`SessionRecordingForm` (async cục bộ +
 * `try/catch` phân loại theo `ApiError`), không đúng khuôn của các trang chỉ GET dữ liệu.
 *
 * ── `t` đọc từ `window.location.search`, KHÔNG từ `useSearchParams` ──
 *
 * `useSearchParams` (next/navigation) đòi bọc `<Suspense>` để không chặn static rendering — thêm
 * một tầng chỉ để đọc một query string. Đọc thẳng `window.location` bên trong `useEffect` (SAU
 * mount, cùng khuôn `now` ở `CohortHomePage`/`SessionDetailPage`: tránh lệch hydration SSR/client)
 * là đủ, và đúng luật "token không bao giờ vào localStorage" — nó chỉ sống trong bộ nhớ component
 * trong suốt vòng đời trang, đọc lại từ URL mỗi khi cần (kể cả lúc "Thử lại"), không được ai cất.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { QrCode } from "lucide-react";
import { Logo } from "@/components/brand/Logo";
import { ErrorState, LoadingState, SuccessState } from "@/components/ui/states";
import { ButtonLink } from "@/components/ui/button";
import { ApiError, checkInToSession, getCohortSessionDetail } from "@/lib/api";
import {
  CHECKIN_FORBIDDEN,
  CHECKIN_GENERIC_ERROR,
  CHECKIN_INVALID_CODE_MESSAGE,
  CHECKIN_INVALID_CODE_TITLE,
  CHECKIN_MISSING_TOKEN,
  CHECKIN_MISSING_TOKEN_TITLE,
  checkInErrorMessage,
} from "@/lib/messages";
import type { CohortSessionDetail } from "@/lib/schemas";

type CheckInResult =
  | { readonly kind: "missing_token" }
  | { readonly kind: "success"; readonly status: string; readonly checkedInAt: string }
  | { readonly kind: "error"; readonly title?: string; readonly message: string };

/** "present"/"late" — CÙNG kỷ luật W-13 (`lib/status.ts`): giá trị lạ hiện NGUYÊN VĂN, không tự vỡ. */
function attendanceLabel(status: string): string {
  if (status === "present") return "Có mặt đúng giờ";
  if (status === "late") return "Đến muộn";
  return status;
}

/** Lối ra chung của mọi trạng thái trang check-in (thành công lẫn lỗi). */
function QuayVeKhoaHoc() {
  return (
    <div className="mt-3 flex justify-center">
      <Link href="/lop-cua-toi" className="inline-flex min-h-11 min-w-11 items-center justify-center kieu-body-admin font-medium text-primary underline">
        Quay về khoá học
      </Link>
    </div>
  );
}

/**
 * Tên buổi và lớp vừa điểm danh, từ MỘT lời gọi chi tiết buổi: `cohort` là lớp của ghi danh mà quyền xem buổi đi
 * theo (lớp GỐC khi học viên vào qua lịch học bù), nên khớp link trang buổi `/lop-cua-toi/{cohort.id}/buoi/{buổi}`.
 * Tải lỗi ⇒ cả tên buổi lẫn lớp ẩn, màn vẫn báo điểm danh thành công.
 */
function useBuoiVuaDiemDanh(sessionId: number): {
  readonly tenBuoi: string | null;
  readonly lop: CohortSessionDetail["cohort"] | null;
} {
  const [info, setInfo] = useState<{ readonly tenBuoi: string | null; readonly lop: CohortSessionDetail["cohort"] | null }>({
    tenBuoi: null,
    lop: null,
  });
  useEffect(() => {
    let huy = false;
    getCohortSessionDetail(sessionId)
      .then((buoi) => {
        if (!huy) setInfo({ tenBuoi: buoi.lesson.title, lop: buoi.cohort });
      })
      .catch(() => undefined);
    return () => {
      huy = true;
    };
  }, [sessionId]);
  return info;
}

function SuccessBlock({ sessionId, status, checkedInAt }: { sessionId: number; status: string; checkedInAt: string }) {
  const { tenBuoi, lop } = useBuoiVuaDiemDanh(sessionId);
  // Giờ check-in theo múi giờ TRÌNH DUYỆT của người vừa điểm danh: họ đang đứng tại lớp nên múi giờ máy là
  // múi giờ tại chỗ. Khác giờ học, vốn phải theo `cohort.timezone` (§5.1).
  const gio = new Date(checkedInAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
  return (
    <SuccessState
      title="Check-in thành công"
      description={
        <>
          {tenBuoi === null ? null : <p className="kieu-than-strong">{tenBuoi}</p>}
          {lop === null ? null : (
            <p>
              {lop.title} · Mã lớp: {lop.code}
            </p>
          )}
          <p className="mt-1">
            {attendanceLabel(status)} · {gio}
          </p>
        </>
      }
      action={
        <div className="flex flex-col items-start">
          {lop === null ? null : <ButtonLink href={`/lop-cua-toi/${lop.id}/buoi/${sessionId}`}>Vào trang buổi học</ButtonLink>}
          <QuayVeKhoaHoc />
        </div>
      }
    />
  );
}

export function CheckInScreen({ sessionId }: { readonly sessionId: number }) {
  const router = useRouter();

  // `undefined` = chưa đọc xong URL (tránh lệch hydration — xem docstring đầu file).
  const [urlState, setUrlState] = useState<{ readonly token: string | null; readonly path: string } | undefined>(
    undefined,
  );
  useEffect(() => {
    setUrlState({
      token: new URLSearchParams(window.location.search).get("t"),
      path: `${window.location.pathname}${window.location.search}`,
    });
  }, []);

  const [result, setResult] = useState<CheckInResult | null>(null);
  // Tăng mỗi lần bấm "Thử lại" — có mặt trong deps của effect gọi mạng bên dưới để effect chạy lại;
  // giá trị của nó không được ĐỌC ở đâu khác.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (urlState === undefined) return; // chưa đọc xong URL — chưa có gì để gọi

    const token = urlState.token;
    if (token === null || token.trim() === "") {
      setResult({ kind: "missing_token" });
      return;
    }

    let huy = false;
    setResult(null); // về trạng thái "đang tải" cho cả lượt đầu lẫn mỗi lần "Thử lại"

    void checkInToSession(sessionId, token)
      .then((res) => {
        if (huy) return;
        setResult({ kind: "success", status: res.status, checkedInAt: res.checked_in_at });
      })
      .catch((err: unknown) => {
        if (huy) return;
        // 401 THẮNG MỌI NHÁNH KHÁC (§6.3) — nhưng khác mọi trang khác trong app (đưa thẳng về
        // `/dang-nhap` KHÔNG kèm gì), ở đây đưa `?next=` mang nguyên `t` để đăng nhập xong quay lại
        // ĐÚNG URL này (Behaviour Task 4 — "chưa đăng nhập thì đưa qua đăng nhập rồi quay lại đúng
        // URL"). `urlState.path` đọc lại TỪ URL (không phải giữ token trong biến rồi build URL —
        // token không được "đi qua tay" biến số nào ngoài chính component này để gọi API).
        if (err instanceof ApiError && err.kind === "unauthorized") {
          router.replace(`/dang-nhap?next=${encodeURIComponent(urlState.path)}`);
          return;
        }
        if (err instanceof ApiError && err.kind === "forbidden") {
          setResult({ kind: "error", message: CHECKIN_FORBIDDEN });
          return;
        }
        if (err instanceof ApiError) {
          setResult(
            err.code === "INVALID_CHECKIN_CODE"
              ? { kind: "error", title: CHECKIN_INVALID_CODE_TITLE, message: CHECKIN_INVALID_CODE_MESSAGE }
              : { kind: "error", message: checkInErrorMessage(err.code) },
          );
          return;
        }
        setResult({ kind: "error", message: CHECKIN_GENERIC_ERROR });
      });

    return () => {
      huy = true;
    };
  }, [urlState, sessionId, attempt, router]);

  return (
    <main className="mx-auto flex min-h-dvh max-w-[var(--hnca-khung-dt)] flex-col justify-center p-6">
      <div className="mb-8 flex justify-center">
        <Logo />
      </div>

      <h1 className="mb-6 flex items-center justify-center gap-2 kieu-headline tracking-[-0.02em]">
        <QrCode className="size-5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
        <span>Check-in buổi học</span>
      </h1>

      {result === null ? (
        <LoadingState />
      ) : result.kind === "missing_token" ? (
        // KHÔNG có nút "Thử lại" — đọc lại URL không sửa được gì khi chính `?t=` đã vắng mặt; lối ra
        // đúng là quét lại QR, không phải bấm một nút vô nghĩa trên trang này.
        <>
          <ErrorState title={CHECKIN_MISSING_TOKEN_TITLE} message={CHECKIN_MISSING_TOKEN} />
          <QuayVeKhoaHoc />
        </>
      ) : result.kind === "error" ? (
        <>
          <ErrorState title={result.title} message={result.message} onRetry={() => setAttempt((n) => n + 1)} />
          <QuayVeKhoaHoc />
        </>
      ) : (
        <SuccessBlock sessionId={sessionId} status={result.status} checkedInAt={result.checkedInAt} />
      )}
    </main>
  );
}
