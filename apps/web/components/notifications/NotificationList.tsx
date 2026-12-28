"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/states";
import { formatShortDate, formatTime, GIO_VIET_NAM } from "@/lib/format";
import { ApiError, getMyNotifications, markAllNotificationsRead, markNotificationRead } from "@/lib/api";
import { notifyNotificationsMaybeChanged } from "@/lib/notification-bus";
import { nhanLienKetThongBao, notificationTargetPath } from "@/lib/notification-target";
import { nhanThongBaoThuVien } from "@/lib/bai-cua-toi";
import type { MyNotification } from "@/lib/schemas";
import { cn } from "@/lib/utils";

/**
 * `/thong-bao` — thân trang: đầu trang (số chưa đọc + "Đánh dấu tất cả đã đọc"), danh sách, "Xem
 * thêm", rỗng (DR D7, Plan B Task 5 + review remediation B-T5-rem).
 *
 * `unread_count` đến từ SERVER (cùng route R-08, không đếm lại `notifications.filter(read_at ===
 * null)` ở đây) — hai nguồn đếm song song là hai cơ hội để lệch nhau, đúng lý do
 * `NotificationsService.listMyNotifications` tính `unreadCount` ĐỘC LẬP với trang hiện tại
 * (`me.controller.ts` docstring R-08).
 *
 * Thông báo KHÔNG có `cohort.timezone` riêng (một thông báo có thể thuộc về BẤT KỲ lớp nào, hoặc
 * không lớp nào — `escalation_*`) — khác mọi giờ buổi học/hạn nộp trong app này (§5.1 `SPEC-web-ui`
 * CẤM fallback timezone vì SAI GIỜ HỌC làm học viên tới lớp sai giờ, một lỗi có hậu quả thật). Ở
 * đây rủi ro đó không áp dụng: "khi nào thông báo này được tạo" không phải mốc học viên phải HÀNH
 * ĐỘNG đúng giờ theo nó — hiện theo giờ Việt Nam (múi vận hành của HNCA) là lựa chọn sản phẩm có chủ
 * đích, không phải quên đọc §5.1.
 */
export function NotificationList({
  notifications,
  unreadCount,
  nextCursor,
  reload,
}: {
  notifications: readonly MyNotification[];
  unreadCount: number;
  /** Cursor trang KẾ, `null` = hết (`lib/api.ts::getMyNotifications`). */
  nextCursor: string | null;
  reload: () => void;
}) {
  const router = useRouter();
  // Đúng MỘT dòng đang xử lý tại một thời điểm — khoá cả "Đánh dấu tất cả"/"Xem thêm" khi một dòng
  // đang chạy và ngược lại, cùng luật khoá kép của `SessionRecordingForm`/`AssignmentSection` (S-09:
  // hai lời gọi song song làm người dùng không đọc được kết quả nào là thật).
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [markAllPending, setMarkAllPending] = useState(false);
  const [rowErrors, setRowErrors] = useState<Readonly<Record<number, string>>>({});
  const [markAllError, setMarkAllError] = useState<string | null>(null);

  /**
   * Danh sách HIỆN TRÊN MÀN — bắt đầu bằng trang đầu do trang cha tải (`notifications`/`nextCursor`,
   * từ `useAsync` key "thong-bao"), rồi GỘP THÊM mỗi lần bấm "Xem thêm" (`taiThem`).
   *
   * ⚠️ SỬA Ở REVIEW REMEDIATION B-T5-rem (finding "Blocking" — bản đầu KHÔNG có "Xem thêm" nào,
   * `getMyNotifications()` không nhận `cursor`, nên lịch sử quá 50 dòng KHÔNG BAO GIỜ đọc được, và
   * `docs/spec/SPEC-web-ui.md` viết thẳng luôn là "không đòi xem hết lịch sử" — tự thu hẹp hợp đồng R-08
   * thay vì phục vụ nó đủ).
   *
   * ĐỒNG BỘ LẠI khi `notifications`/`nextCursor` (trang gốc) ĐỔI — nghĩa là trang cha vừa
   * `reload()` (sau khi đánh dấu đọc, cùng "server truth" mọi nơi khác trong app này): các trang đã
   * "Xem thêm" trước lượt reload đó bị BỎ, không giữ lại trộn với dữ liệu mới — trộn hai lượt tải
   * khác nhau mà không kiểm lại là dựng ra một danh sách không ai còn chắc đúng.
   */
  const [items, setItems] = useState<readonly MyNotification[]>(notifications);
  const [cursor, setCursor] = useState<string | null>(nextCursor);
  const [loadMorePending, setLoadMorePending] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  useEffect(() => {
    setItems(notifications);
    setCursor(nextCursor);
    setLoadMoreError(null);
  }, [notifications, nextCursor]);

  const dangXuLy = pendingId !== null || markAllPending || loadMorePending;

  function xoaLoiDong(id: number): void {
    setRowErrors((truoc) => Object.fromEntries(Object.entries(truoc).filter(([key]) => key !== String(id))));
  }

  /**
   * Bấm MỘT thông báo (Behaviour Task 5) — đánh dấu đọc, RỒI đi tới đích trong `data_json` NẾU CÓ
   * (`notificationTargetPath`, `null` = không điều hướng, kể cả với `type` đã biết mà thiếu dữ liệu
   * — xem docstring hàm đó). `await markNotificationRead` ĐỨNG TRƯỚC `router.push` — thứ tự này có
   * chủ đích (Acceptance "đọc rồi mới đi", canh ở `thong-bao.spec.tsx`): điều hướng trước khi biết
   * server đã ghi "đã đọc" sẽ để người dùng rời trang mà không chắc chuông có đúng hay không.
   *
   * ⚠️ KHÔNG lạc quan lật `read_at` ở client trước khi server xác nhận — Acceptance Task 5: "lỗi
   * đánh dấu đọc giữ nguyên trạng thái chưa đọc". `reload()` (đọc lại R-08 thật) CHỈ được gọi ở nhánh
   * THÀNH CÔNG; nhánh lỗi không đụng `items`/`unreadCount` — dấu "Chưa đọc" của dòng đó vẫn còn vì nó là
   * dữ liệu server tải trước đó, chưa ai sửa.
   *
   * ⚠️ SỬA Ở REVIEW REMEDIATION B-T5-rem (finding "Important", Control ruling): đánh dấu đọc THẤT
   * BẠI KHÔNG được là ngõ cụt — người dùng vẫn cần đi tới nội dung nếu có đích. Nhánh lỗi bên dưới
   * KHÔNG tự điều hướng (đó vẫn là hành vi đúng — đọc thất bại thì không giả vờ đã đọc), nhưng phần
   * render (bên dưới) tính SẴN `notificationTargetPath` cho MỌI dòng và hiện một liên kết TƯỜNG MINH
   * cạnh câu lỗi khi có đích — một cú bấm THẬT (điều hướng qua `<Link>`, không gọi lại API đang lỗi),
   * không phải một API thứ hai đang hỏng.
   */
  async function moThongBao(n: MyNotification): Promise<void> {
    if (dangXuLy) return;
    setPendingId(n.id);
    xoaLoiDong(n.id);
    try {
      await markNotificationRead(n.id);
      // Báo chuông ở `AppShell` tải lại (`lib/notification-bus.ts`) TRƯỚC KHI điều hướng — chuông
      // vẫn sống nếu `notificationTargetPath` trả về một đường dẫn và trang này bị gỡ ngay sau đó.
      notifyNotificationsMaybeChanged();
      reload();
      const target = notificationTargetPath(n.type, n.data_json);
      if (target !== null) router.push(target);
    } catch (err) {
      // §5.2 mục 1 / §6.3 — 401 THẮNG MỌI NHÁNH KHÁC, kể cả ở lệnh ghi (cùng `SessionRecordingForm`).
      if (err instanceof ApiError && err.kind === "unauthorized") {
        router.replace("/dang-nhap");
        return;
      }
      setRowErrors((truoc) => ({ ...truoc, [n.id]: "Chưa đánh dấu đã đọc được — thử lại." }));
    } finally {
      setPendingId(null);
    }
  }

  async function danhDauTatCa(): Promise<void> {
    if (dangXuLy) return;
    setMarkAllPending(true);
    setMarkAllError(null);
    try {
      await markAllNotificationsRead();
      notifyNotificationsMaybeChanged();
      reload();
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") {
        router.replace("/dang-nhap");
        return;
      }
      setMarkAllError("Chưa đánh dấu hết được — thử lại.");
    } finally {
      setMarkAllPending(false);
    }
  }

  /**
   * "Xem thêm" (review remediation B-T5-rem, finding "Blocking") — gọi lại `getMyNotifications`
   * với `cursor` hiện có, GỘP vào `items` đang hiện, DEDUPE THEO id trước khi gộp: keyset lẽ ra
   * không lặp giữa hai trang, nhưng `dangXuLy` chỉ chặn bấm khi ĐANG có một lượt chạy — nó không
   * chứng minh server không bao giờ trả lại một dòng đã thấy (vd một `reload()` xen giữa hai lượt
   * "Xem thêm" mà UI chưa kịp đồng bộ). Dedupe là lớp phòng RẺ, không hại gì khi hoá ra không cần.
   */
  async function taiThem(): Promise<void> {
    if (dangXuLy || cursor === null) return;
    setLoadMorePending(true);
    setLoadMoreError(null);
    try {
      const trang = await getMyNotifications(cursor);
      setItems((truoc) => {
        const daCo = new Set(truoc.map((x) => x.id));
        return [...truoc, ...trang.notifications.filter((x) => !daCo.has(x.id))];
      });
      setCursor(trang.nextCursor);
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") {
        router.replace("/dang-nhap");
        return;
      }
      setLoadMoreError("Chưa tải thêm được — thử lại.");
    } finally {
      setLoadMorePending(false);
    }
  }

  return (
    <div>
      {/* Danh sách trống thì khối rỗng đã nói đủ; thêm "Đã đọc hết" là hai câu cho cùng một ý. */}
      {items.length === 0 && unreadCount === 0 ? null : (
        <div className="flex items-center justify-between gap-3">
          <p className="kieu-body-admin text-muted-foreground">
            {unreadCount > 0 ? `${unreadCount} chưa đọc` : "Đã đọc hết"}
          </p>
          {unreadCount > 0 ? (
            <button
              type="button"
              onClick={() => void danhDauTatCa()}
              disabled={dangXuLy}
              className="inline-flex min-h-11 items-center justify-center kieu-body-admin font-medium text-primary underline disabled:text-text-on-disabled"
            >
              {markAllPending ? "Đang đánh dấu…" : "Đánh dấu tất cả đã đọc"}
            </button>
          ) : null}
        </div>
      )}
      {markAllError !== null ? (
        <p role="alert" className="mt-2 kieu-caption text-danger-ink">
          {markAllError}
        </p>
      ) : null}

      {items.length === 0 ? (
        <div className="mt-4">
          {/* DESIGN-TOKENS §5 (Loading & rỗng): chữ + một hành động ngầm định (không có gì để LÀM ở đây), không hình. */}
          <EmptyState title="Chưa có thông báo nào" description="Thông báo mới sẽ xuất hiện ở đây." />
        </div>
      ) : (
        <ul className="mt-3 list-none space-y-1 p-0">
          {items.map((n) => {
            // Tính SẴN cho MỌI dòng, không chỉ dòng đang lỗi — rẻ (hàm thuần), và cần ngay khi hiện
            // liên kết dự phòng lúc đánh dấu đọc thất bại (xem docstring `moThongBao`).
            const target = notificationTargetPath(n.type, n.data_json);
            const loi = rowErrors[n.id];
            const chip = nhanThongBaoThuVien(n.type);
            // Mọi dòng một khung (frame 571:6712): nền nhạt khi chưa đọc, viền khi đã đọc, nút đích bên phải; chip loại chỉ ở thông báo mục Tài liệu.
            return (
              <li key={n.id}>
                <div className={cn("flex flex-col gap-3 rounded-[var(--radius)] p-3 sm:flex-row sm:items-center", n.read_at === null ? "bg-primary-fill" : "border border-border")}>
                  <button
                    type="button"
                    onClick={() => void moThongBao(n)}
                    disabled={pendingId === n.id}
                    className="min-w-0 flex-1 rounded-[var(--radius)] text-left disabled:text-text-disabled"
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {chip === null ? null : <Badge badge={chip} />}
                      <p className="m-0 kieu-than font-medium">{n.title}</p>
                      {n.read_at === null ? (
                        <span className="flex shrink-0 items-center">
                          <span aria-hidden="true" data-unread-dot="" className="size-2 rounded-full bg-primary" />
                          <span className="sr-only">Chưa đọc</span>
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 mb-0 line-clamp-2 kieu-body text-text-secondary">{n.body}</p>
                    <p className="mt-1 mb-0 kieu-caption text-text-tertiary">
                      {formatTime(n.created_at, GIO_VIET_NAM)} · {formatShortDate(n.created_at, GIO_VIET_NAM)}
                    </p>
                  </button>
                  {target !== null && loi === undefined ? (
                    <ButtonLink
                      href={target}
                      variant="secondary"
                      onClick={(e) => {
                        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                        e.preventDefault();
                        void moThongBao(n);
                      }}
                      className="shrink-0 self-start sm:self-center"
                    >
                      {nhanLienKetThongBao(n.type)}
                    </ButtonLink>
                  ) : null}
                </div>
                {loi !== undefined ? (
                  <div className="mt-1 px-2">
                    <p role="alert" className="kieu-caption text-danger-ink">
                      {loi}
                    </p>
                    {target !== null ? (
                      <Link href={target} className="kieu-caption font-medium text-primary underline">
                        Đi tới nơi này
                      </Link>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {cursor !== null ? (
        <div className="mt-3 flex justify-center">
          <button
            type="button"
            onClick={() => void taiThem()}
            disabled={dangXuLy}
            className="inline-flex min-h-11 items-center justify-center kieu-body-admin font-medium text-primary underline disabled:text-text-on-disabled"
          >
            {loadMorePending ? "Đang tải…" : "Xem thêm"}
          </button>
        </div>
      ) : null}
      {loadMoreError !== null ? (
        <p role="alert" className="mt-2 text-center kieu-caption text-danger-ink">
          {loadMoreError}
        </p>
      ) : null}
    </div>
  );
}
