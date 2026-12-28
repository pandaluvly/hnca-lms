"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { QrCode, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState, LoadingState } from "@/components/ui/states";
import {
  ApiError,
  getStaffCheckinAttendees,
  getStaffCheckinCode,
  openStaffCheckin,
} from "@/lib/api";
import {
  STAFF_CHECKIN_CODE_EXPIRED,
  STAFF_CHECKIN_FORBIDDEN,
  STAFF_CHECKIN_GENERIC_ERROR,
  STAFF_CHECKIN_NOT_FOUND,
  STAFF_CHECKIN_RETRYING,
  staffCheckinErrorMessage,
} from "@/lib/messages";
import type { StaffCohortSession } from "@/lib/schemas";

/** DR §7 D17 nguyên văn: "hỏi server mã hiện tại mỗi ~25 giây" — ngắn hơn cửa sổ 30 giây của mã
 * (`CHECKIN_WINDOW_SECONDS`, `cohorts.types.ts:750`) để màn hình staff không bao giờ đứng mã hết
 * hạn giữa hai lượt tải TRONG ĐIỀU KIỆN BÌNH THƯỜNG. Hằng số đặt tên (không phải số trần trong lời
 * gọi `setInterval`) — cùng kỷ luật `CLOCK_TICK_MS` (`StaffSessionsScreen.tsx`), tránh V-6
 * (`verify-design.sh`). */
const CHECKIN_REFRESH_MS = 25_000;

/**
 * Seam THUẦN cho hẹn giờ ẨN QR (remediation vòng 3) — KHÔNG gọi thẳng `Date.now()`/`setTimeout`/
 * `clearTimeout` toàn cục trong effect, mà qua object này.
 *
 * VÌ SAO CẦN MỘT LỚP GIÁN TIẾP Ở ĐÂY, KHÁC MỌI CHỖ KHÁC TRONG REPO CHỈ DÙNG THẲNG `setInterval`/
 * `new Date()`: đã ĐO ĐƯỢC lúc soạn test remediation vòng 3 — `node:test`'s `mock.timers` giả
 * `globalThis.setTimeout` để test kiểm được đúng khoảnh khắc hết hạn, NHƯNG React (`act()`/bộ lập
 * lịch effect của chính React) TỰ DÙNG `setTimeout` cho việc lập lịch nội bộ trong môi trường
 * jsdom/`node:test` này. Giả `setTimeout` TOÀN CỤC làm `userEvent.click` treo VÔ HẠN (đo được:
 * `act(async () => userEvent.click(...))` không bao giờ resolve) — không phải lỗi test, là xung đột
 * thật giữa `mock.timers` và chính bộ máy render của React. `checkinClock` cho spec một chỗ để thay
 * `now`/`setTimeout`/`clearTimeout` CỦA RIÊNG hẹn giờ hết hạn (một object độc lập, tự quản việc bắn
 * hẹn giờ) mà KHÔNG đụng `globalThis.setTimeout` — React vẫn luôn dùng bản THẬT.
 */
export const checkinClock = {
  now: (): number => Date.now(),
  setTimeout: (fn: () => void, ms: number): ReturnType<typeof globalThis.setTimeout> =>
    globalThis.setTimeout(fn, ms),
  clearTimeout: (id: ReturnType<typeof globalThis.setTimeout>): void => globalThis.clearTimeout(id),
};

type ReadyState = {
  kind: "ready";
  qrDataUrl: string;
  expiresAt: string;
  count: number;
  names: string[];
  /** Remediation `c39b542`: `true` khi lượt tải GẦN NHẤT lỗi THOÁNG QUA (mạng/5xx) nhưng mã đang
   * chiếu vẫn còn hạn — giữ nguyên QR/danh sách cũ, chỉ thêm một dòng phụ. `false` ngay khi một lượt
   * tải kế tiếp thành công. */
  dangThuLai: boolean;
};

type PanelState = { kind: "opening" } | { kind: "error"; message: string; canRetry: boolean } | ReadyState;

/**
 * Nút "Mở check-in" + màn QR toàn màn hình phía staff (DR D17, Plan F Task 5) — hiện trên CẢ HAI
 * màn staff, cùng luật quyền D4/D16: AA/SA mở được mọi lớp; trainer/mentor CHỈ lớp mình được gán.
 *
 * ── LUỒNG BA LỆNH, ĐÚNG THỨ TỰ ──
 *
 * 1. `openStaffCheckin` — sinh `checkin_secret` NẾU CHƯA CÓ (idempotent, D17: "sinh nếu chưa có"),
 *    ghi đè `checkin_opened_at`. Gọi lại an toàn mỗi lần bấm "Mở check-in", kể cả buổi đã mở từ
 *    trước — KHÔNG làm mã đang chiếu trên một tab khác đột nhiên đổi.
 * 2. `getStaffCheckinCode` + `getStaffCheckinAttendees` — SONG SONG, lặp lại mỗi
 *    `CHECKIN_REFRESH_MS`. Mã dựng thành URL `<origin>/check-in/<sessionId>?t=<code>` (ĐÚNG URL
 *    `CheckInScreen` phía học viên đọc, `components/checkin/CheckInScreen.tsx`), rồi vẽ QR bằng
 *    `qrcode` (Panda duyệt 11/09 thêm dependency mới — MIT, xem handoff).
 * 3. Vẽ `{count, names}` NGAY CẠNH QR — D17: "màn staff hiện số người đã check-in + danh sách tên
 *    ngay cạnh QR để staff so với số người trong phòng" (mã QR xoay 30s KHÔNG chặn được gửi ảnh
 *    trực tiếp cho bạn trong cùng cửa sổ, giới hạn đã nói ở DR).
 *
 * ── BA LOẠI LỖI TRONG LÚC ĐANG POLL, BA HÀNH VI KHÁC NHAU (remediation `c39b542`) ──
 *
 * Bản trước NUỐT MỌI lỗi polling một khi đã có QR đang chiếu — kể cả 401/403. Ba nhánh đúng:
 *
 *   1. `401` — LUÔN thắng, kể cả đang có QR đang chiếu: phiên đã hết hạn, tiếp tục hiện QR/danh
 *      sách là hiện dữ liệu của một phiên không còn xác thực được nữa. Điều hướng `/dang-nhap` NGAY,
 *      không cần biết `readyRef`.
 *   2. `403`/`404` — LUÔN thắng, kể cả đang có QR đang chiếu: quyền vừa bị thu hồi, hoặc buổi vừa
 *      biến mất. Gỡ QR, hiện đúng lý do — tiếp tục hiện QR/danh sách của một buổi/quyền không còn
 *      là hỏng âm thầm loại tệ nhất (staff tưởng vẫn đang mở check-in, thật ra không còn).
 *   3. Mọi lỗi khác (mạng đứt, 5xx, shape lạ) — CHỈ nuốt (giữ QR cũ) khi ĐÃ có QR đang chiếu
 *      (`readyRef.current`); bật cờ `dangThuLai` để hiện một dòng phụ, KHÔNG dựng lại cả màn. Lượt
 *      ĐẦU TIÊN (chưa từng có QR) hỏng vì lý do này vẫn phải ra `ErrorState` — không có gì để giữ.
 *
 * ── MÃ HẾT HẠN PHẢI TỰ ẨN ĐÚNG THỜI ĐIỂM, KHÔNG PHẢI "TRONG VÒNG MỘT GIÂY" (remediation vòng 3) ──
 *
 * Bản remediation TRƯỚC (`828ccea`) canh hạn dùng bằng cách tick lại mỗi 1 giây rồi so `expiresAt`
 * với giờ lúc tick — review độc lập bắt ĐÚNG: "kiểm mỗi giây" không phải "không bao giờ hiện mã hết
 * hạn". Một mã hết hạn ở `t = 2.5s` mà đồng hồ chỉ tick ở `t = 1s, 2s, 3s` thì vẫn hiện QR đã hết
 * hạn tới GẦN MỘT GIÂY (tới lúc tick `t = 3s` mới phát hiện) — sai lệch giữa "1 giây" (chu kỳ tick)
 * và "0 giây" (yêu cầu D17 "chưa bao giờ hiện mã hết hạn") không nhỏ với một mã chỉ sống 30 giây.
 *
 * Sửa: KHÔNG tick định kỳ nữa — lên lịch ĐÚNG MỘT `setTimeout` (qua seam `checkinClock`, xem
 * docstring của nó — KHÔNG gọi thẳng `setTimeout`/`Date.now()` toàn cục) cho đúng khoảnh khắc hết
 * hạn (`expires_at − now`, kẹp ở 0 nếu server trả một mã đã hết hạn sẵn), mỗi khi có mã MỚI về
 * (`expiryTimerRef`, huỷ hẹn giờ CŨ trước khi đặt hẹn giờ mới — không được chồng hai hẹn giờ cho
 * hai mã khác nhau). Huỷ luôn ở cleanup (đóng màn/unmount/bấm Thử lại) — cùng kỷ luật `timer`
 * (interval polling) ngay bên dưới, không để hẹn giờ của một lượt phiên cũ bắn `setExpired(true)`
 * sau khi màn đã đóng hoặc đã có mã mới thay thế.
 *
 * `qrcode` nạp bằng `import()` ĐỘNG bên trong effect — Control notes plan F: "keep bundle impact
 * small ... e.g. dynamic import". Chỉ màn QR này cần thư viện; mọi màn khác không tải nó.
 */
export function SessionCheckin({ session }: { session: StaffCohortSession }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<PanelState>({ kind: "opening" });
  const [expired, setExpired] = useState(false);
  const readyRef = useRef(false);
  /** Hẹn giờ ẨN QR ĐÚNG lúc hết hạn (remediation vòng 3) — sống NGOÀI effect polling vì phải huỷ
   * được hẹn giờ CŨ khi một mã MỚI về giữa lượt polling (mỗi lần `lamMoi()` chạy lại là một closure
   * MỚI của effect, nhưng phải thấy được hẹn giờ do lượt TRƯỚC đặt để huỷ nó). */
  const expiryTimerRef = useRef<ReturnType<typeof checkinClock.setTimeout> | null>(null);

  useEffect(() => {
    if (!open) return;

    let huy = false;
    readyRef.current = false;
    setState({ kind: "opening" });
    setExpired(false);

    /** Dùng cho: lỗi mở check-in, HOẶC lượt tải ĐẦU TIÊN (chưa từng có QR) hỏng — không có gì để
     * giữ, phải ra màn lỗi thay vì một dòng phụ. */
    function trangThaiLoiBanDau(err: unknown): PanelState | null {
      if (err instanceof ApiError && err.kind === "unauthorized") {
        router.replace("/dang-nhap");
        return null;
      }
      if (err instanceof ApiError && (err.kind === "forbidden" || err.kind === "not_found")) {
        return {
          kind: "error",
          message: err.kind === "forbidden" ? STAFF_CHECKIN_FORBIDDEN : STAFF_CHECKIN_NOT_FOUND,
          canRetry: false,
        };
      }
      if (err instanceof ApiError) {
        return { kind: "error", message: staffCheckinErrorMessage(err.code), canRetry: true };
      }
      return { kind: "error", message: STAFF_CHECKIN_GENERIC_ERROR, canRetry: true };
    }

    async function lamMoi() {
      try {
        const [code, attendees] = await Promise.all([
          getStaffCheckinCode(session.id),
          getStaffCheckinAttendees(session.id),
        ]);
        if (huy) return;
        const url = `${window.location.origin}/check-in/${session.id}?t=${encodeURIComponent(code.code)}`;
        // `import()` động — xem docstring trên. `.default` vì `qrcode` export CommonJS qua
        // `module.exports`, Node/webpack đều bọc lại thành `{ default: ... }` khi `import()`.
        const { default: QRCode } = await import("qrcode");
        const qrDataUrl = await QRCode.toDataURL(url);
        if (huy) return;
        readyRef.current = true;
        // Huỷ hẹn giờ của MÃ CŨ (nếu còn) trước khi đặt hẹn giờ mới — hai mã không được có hai hẹn
        // giờ cùng sống, kẻo hẹn giờ của mã cũ bắn `setExpired(true)` sai thời điểm cho mã mới.
        if (expiryTimerRef.current !== null) checkinClock.clearTimeout(expiryTimerRef.current);
        // Kẹp ở 0: server có thể trả một mã đã hết hạn sẵn (lệch đồng hồ, hoặc lượt tải chậm hơn
        // 30 giây) — `setTimeout` với số âm chạy gần như ngay, nhưng kẹp tường minh để không tuỳ
        // vào hành vi ngầm định đó.
        const conLaiMs = Math.max(0, new Date(code.expires_at).getTime() - checkinClock.now());
        expiryTimerRef.current = checkinClock.setTimeout(() => setExpired(true), conLaiMs);
        setExpired(false);
        setState({
          kind: "ready",
          qrDataUrl,
          expiresAt: code.expires_at,
          count: attendees.count,
          names: attendees.names,
          dangThuLai: false,
        });
      } catch (err) {
        if (huy) return;
        // Nhánh 1 (remediation `c39b542`) — 401 THẮNG MỌI NHÁNH KHÁC, kể cả khi đã có QR đang
        // chiếu (§5.4 mục 1). Đọc trước `readyRef` — bản trước đọc `readyRef` trước nên 401 lúc
        // đang chiếu QR bị NUỐT, đúng lỗi review độc lập bắt.
        if (err instanceof ApiError && err.kind === "unauthorized") {
          router.replace("/dang-nhap");
          return;
        }
        // Nhánh 2 — 403/404 THẮNG MỌI NHÁNH KHÁC, cùng lý do 401: quyền/buổi không còn, tiếp tục
        // hiện QR cũ là hỏng âm thầm loại tệ nhất (staff tưởng vẫn mở được, thật ra không).
        if (err instanceof ApiError && (err.kind === "forbidden" || err.kind === "not_found")) {
          readyRef.current = false;
          setState({
            kind: "error",
            message: err.kind === "forbidden" ? STAFF_CHECKIN_FORBIDDEN : STAFF_CHECKIN_NOT_FOUND,
            canRetry: false,
          });
          return;
        }
        // Nhánh 3 — chưa từng có QR nào để giữ ⇒ không có "giữ nguyên" nào để làm, phải ra màn lỗi.
        if (!readyRef.current) {
          setState(trangThaiLoiBanDau(err) ?? { kind: "opening" });
          return;
        }
        // Nhánh 3 tiếp — ĐÃ có QR đang chiếu, lỗi còn lại (mạng/5xx/shape) là THOÁNG QUA: GIỮ mã cũ
        // (hạn dùng được canh RIÊNG bằng `expiryTimerRef`/`setExpired`, không phải ở đây), chỉ bật
        // cờ `dangThuLai`. `prev.kind === "ready"` luôn đúng ở nhánh này (vừa kiểm `readyRef.current`),
        // viết tường minh thay vì ép kiểu để callback cập nhật state không giả định sai.
        setState((prev) => (prev.kind === "ready" ? { ...prev, dangThuLai: true } : prev));
      }
    }

    async function moRoiLamMoi() {
      try {
        await openStaffCheckin(session.id);
      } catch (err) {
        if (huy) return;
        const ke = trangThaiLoiBanDau(err);
        if (ke !== null) setState(ke);
        return;
      }
      if (huy) return;
      await lamMoi();
    }

    void moRoiLamMoi();
    const timer = setInterval(() => void lamMoi(), CHECKIN_REFRESH_MS);
    return () => {
      huy = true;
      clearInterval(timer);
      // Huỷ hẹn giờ hết hạn CỦA LƯỢT NÀY — đóng màn/unmount/bấm Thử lại không được để một hẹn giờ
      // mồ côi bắn `setExpired(true)` sau khi effect đã dọn (cùng lý do `clearInterval` ngay trên).
      if (expiryTimerRef.current !== null) {
        checkinClock.clearTimeout(expiryTimerRef.current);
        expiryTimerRef.current = null;
      }
    };
    // `attempt` có mặt trong deps CHỈ để ép effect chạy lại khi bấm "Thử lại" trong `ErrorState` —
    // giá trị của nó không được đọc ở đâu trong thân effect (cùng khuôn `CheckInScreen.tsx`, biến
    // `attempt` ở đó cũng vậy). Không có plugin `react-hooks` trong `eslint.config.mjs` của repo
    // này nên không cần `eslint-disable` cho quy tắc exhaustive-deps.
  }, [open, attempt, session.id, router]);

  function moCheckin() {
    setOpen(true);
  }

  function dong() {
    setOpen(false);
  }

  function thuLai() {
    setAttempt((n) => n + 1);
  }

  // Remediation vòng 3 — `expired` được đặt bởi ĐÚNG MỘT `setTimeout` hẹn giờ tại lúc hết hạn
  // (xem effect ở trên), không phải suy ra từ một đồng hồ tick định kỳ — nên không có cửa sổ trễ
  // nào giữa "đã hết hạn thật" và "màn phát hiện ra". `state.kind === "ready"` phòng vệ kiểu: `expired`
  // có thể còn `true` từ mã trước đó trong một khung hình quá độ trước khi state mới kịp cập nhật,
  // nhưng KHÔNG có ý nghĩa hiển thị ở nhánh `opening`/`error`.
  const daHetHan = state.kind === "ready" && expired;

  return (
    <div className="mt-2">
      <Button type="button" size="sm" variant="secondary" onClick={moCheckin}>
        <QrCode aria-hidden="true" className="size-3.5" />
        Mở check-in
      </Button>

      <Dialog open={open} onClose={dong} title="Check-in buổi học" size="lg" cancelLabel="Đóng">
        {state.kind === "opening" ? (
          <div className="mt-2">
            <LoadingState />
          </div>
        ) : state.kind === "error" ? (
          <div className="mt-2">
            <ErrorState message={state.message} onRetry={state.canRetry ? thuLai : undefined} />
          </div>
        ) : (
          <div className="mt-2 flex flex-col items-center gap-6 lg:flex-row lg:items-start lg:justify-center">
            <div className="flex flex-col items-center gap-3">
              {daHetHan ? (
                // KHÔNG dùng `ErrorState` — đây không phải sự cố, là trạng thái CHỜ bình
                // thường trong lúc lượt tải kế tiếp đang chạy. Giữ đúng kích thước khung QR để
                // không giật layout khi mã mới về.
                <div
                  role="status"
                  className="flex h-[min(70vw,320px)] w-[min(70vw,320px)] flex-col items-center justify-center gap-2 rounded-[var(--radius-lg)] border bg-card p-3 text-center"
                >
                  <p className="kieu-body-admin font-medium text-warning-ink">{STAFF_CHECKIN_CODE_EXPIRED}</p>
                </div>
              ) : (
                <>
                  <img
                    src={state.qrDataUrl}
                    alt="Mã QR check-in — học viên quét bằng điện thoại để tự check-in"
                    className="hn-hien-len h-[min(70vw,320px)] w-[min(70vw,320px)] rounded-[var(--radius-lg)] border bg-card p-3"
                  />
                  <p className="flex items-center gap-1.5 kieu-caption text-muted-foreground">
                    {/* `hn-pulse` — khối `prefers-reduced-motion` toàn cục ở `globals.css` tắt
                        nó (BB-4), cùng lý do `Skeleton` không cần thêm điều kiện JS riêng. */}
                    <span
                      aria-hidden="true"
                      className="size-2 rounded-full bg-primary [animation:hn-pulse_1.5s_ease-in-out_infinite]"
                    />
                    Mã tự làm mới mỗi ~25 giây
                  </p>
                  {state.dangThuLai ? (
                    <p role="status" className="kieu-caption text-warning-ink">
                      {STAFF_CHECKIN_RETRYING}
                    </p>
                  ) : null}
                </>
              )}
            </div>
            <div className="w-full max-w-[320px] rounded-[var(--radius)] border bg-card p-3">
              <p className="flex items-center gap-1.5 kieu-body-admin font-medium">
                <Users aria-hidden="true" className="size-4" />
                Đã check-in: <span className="tabular-nums">{state.count}</span>
              </p>
              {state.names.length === 0 ? (
                <p className="mt-2 kieu-caption text-muted-foreground">Chưa có ai check-in.</p>
              ) : (
                <ul className="mt-2 list-none space-y-1 p-0">
                  {state.names.map((ten, i) => (
                    <li key={`${i}-${ten}`} className="truncate kieu-body-admin">
                      {ten}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
