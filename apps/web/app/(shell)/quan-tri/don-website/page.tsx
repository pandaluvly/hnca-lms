"use client";

/**
 * `/quan-tri/don-website` — đơn đã thanh toán từ website đối tác (`.ai/DR-website-orders-needs-review.md` §4).
 * Chỉ AA/SA. Đơn `needs_review` có hai lệnh: "Xử lý lại" (chạy lại ghi danh tự động trên đơn đã lưu) và
 * "Đánh dấu đã xử lý" (nhân viên đã xử lý ngoài hệ thống, bắt buộc ghi chú).
 */

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { MeFailed } from "@/components/shell/MeFailed";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { TabList, TabPanel } from "@/components/ui/tabs";
import { formatFullDate, formatTime, GIO_VIET_NAM } from "@/lib/format";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import {
  ApiError,
  getWebsiteOrder,
  getWebsiteOrders,
  reprocessWebsiteOrder,
  resolveWebsiteOrder,
  type WebsiteOrderFilter,
} from "@/lib/api";
import { FORBIDDEN_QUAN_TRI } from "@/lib/messages";
import { laQuanTri } from "@/lib/roles";
import type { WebsiteOrderDetail, WebsiteOrderListItem } from "@/lib/schemas";
import { useShellSession } from "@/lib/shell-session";
import { useAsync } from "@/lib/use-async";
import { KHUNG_HEP } from "@/lib/page-width";

const TABS: ReadonlyArray<{ key: WebsiteOrderFilter; label: string }> = [
  { key: "needs_review", label: "Cần xử lý" },
  { key: "da_xu_ly", label: "Đã xử lý" },
  { key: "all", label: "Tất cả" },
];

const REASON_LABELS: Record<NonNullable<WebsiteOrderListItem["ly_do_review"]>, string> = {
  cohort_not_found: "Không tìm thấy lớp theo mã lớp",
  cohort_not_enrollable: "Lớp không ở trạng thái nhận ghi danh",
  cohort_full: "Lớp đã đủ chỗ",
  phone_taken: "Số điện thoại đã thuộc tài khoản khác",
  already_enrolled: "Học viên đã ghi danh lớp này",
};

const STATUS_LABELS: Record<WebsiteOrderListItem["trang_thai"], string> = {
  received: "Đang nhận",
  processed: "Đã ghi danh",
  needs_review: "Cần xử lý",
  resolved: "Đã xử lý ngoài hệ thống",
};

/** "23:02 · Thứ Tư, 04/11/2026" — cùng dạng với hạn nộp bài. */
function formatDateTime(iso: string): string {
  return `${formatTime(iso, GIO_VIET_NAM)} · ${formatFullDate(iso, GIO_VIET_NAM)}`;
}

/** Nối các phần có giá trị bằng " · "; phần trống bỏ đi thay vì in "—". */
function noiCoGiaTri(parts: ReadonlyArray<string | null | undefined>): string {
  return parts.filter((part): part is string => part !== null && part !== undefined && part !== "").join(" · ");
}

function formatVnd(amount: number | null): string {
  return amount === null ? "—" : `${new Intl.NumberFormat("vi-VN").format(amount)} đ`;
}

function reasonLabel(reason: WebsiteOrderListItem["ly_do_review"]): string | null {
  return reason === null ? null : REASON_LABELS[reason];
}

function commandErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.code === "INVALID_STATE_TRANSITION") {
    return "Đơn này vừa được xử lý ở nơi khác — tải lại danh sách.";
  }
  if (err instanceof ApiError && err.code === "CONCURRENT_REQUEST_IN_PROGRESS") {
    return "Đơn này đang được hệ thống xử lý — thử lại sau vài giây.";
  }
  if (err instanceof ApiError && err.code === "UNPROCESSABLE_ENTITY") {
    return "Dữ liệu đơn đã lưu không còn hợp lệ nên không xử lý lại được. Hãy xử lý ngoài hệ thống rồi bấm \"Đánh dấu đã xử lý\".";
  }
  if (err instanceof ApiError && err.code === "VALIDATION_FAILED") return "Ghi chú phải có từ 1 đến 1000 ký tự.";
  return "Lỗi từ hệ thống, chưa lưu được — thử lại.";
}

function payloadValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  return typeof value === "string" ? value : JSON.stringify(value);
}

function OrderDetail({ id }: { id: string }) {
  const state = useAsync(`quan-tri-don-website-chi-tiet:${id}`, () => getWebsiteOrder(id));
  if (state.status === "loading") return <p className="mt-2 kieu-caption text-muted-foreground">Đang tải chi tiết…</p>;
  if (state.status === "error") {
    return <InlineAlert tone="danger" className="mt-2">Chưa tải được chi tiết đơn — thử lại.</InlineAlert>;
  }
  const detail: WebsiteOrderDetail = state.data;
  return (
    <div className="mt-2 rounded-[var(--radius)] border bg-secondary p-3 kieu-caption">
      <p className="font-medium text-foreground">Dữ liệu website gửi sang</p>
      <dl className="mt-1 grid grid-cols-[minmax(0,10rem)_1fr] gap-x-3 gap-y-0.5">
        {Object.entries(detail.payload).map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="text-muted-foreground">{key}</dt>
            <dd className="break-words text-foreground">{payloadValue(value)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-muted-foreground">
        {detail.staff_notified_at === null ? "Chưa báo nhóm nội bộ." : `Đã báo nhóm nội bộ lúc ${formatDateTime(detail.staff_notified_at)}.`}
      </p>
      {detail.order_id !== null ? <p className="mt-1 text-muted-foreground">Mã đơn nội bộ: {detail.order_id}</p> : null}
      {detail.ghi_chu_xu_ly !== null ? (
        <p className="mt-1 text-foreground">
          Ghi chú xử lý: {detail.ghi_chu_xu_ly}
          {detail.resolved_by !== null ? ` — ${detail.resolved_by.ho_ten}` : ""}
          {detail.resolved_at !== null ? `, ${formatDateTime(detail.resolved_at)}` : ""}
        </p>
      ) : null}
    </div>
  );
}

function OrderItem({
  order,
  onChanged,
}: {
  order: WebsiteOrderListItem;
  onChanged: (notice: string) => void;
}) {
  const [showDetail, setShowDetail] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState<"reprocess" | "resolve" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const reason = reasonLabel(order.ly_do_review);

  async function reprocess(): Promise<void> {
    if (pending !== null) return;
    setPending("reprocess");
    setError(null);
    try {
      const result = await reprocessWebsiteOrder(order.id);
      onChanged(
        result.trang_thai === "processed"
          ? `Đơn ${order.ma_don_hang}: đã ghi danh học viên vào lớp.`
          : `Đơn ${order.ma_don_hang}: vẫn chưa ghi danh được — ${reasonLabel(result.ly_do_review) ?? "cần kiểm tra"}. Nhóm nội bộ sẽ được báo lại.`,
      );
    } catch (err) {
      setError(commandErrorMessage(err));
    } finally {
      setPending(null);
    }
  }

  async function resolve(): Promise<void> {
    if (pending !== null || note.trim() === "") return;
    setPending("resolve");
    setResolveError(null);
    try {
      await resolveWebsiteOrder(order.id, note.trim());
      setResolving(false);
      setNote("");
      onChanged(`Đơn ${order.ma_don_hang}: đã đánh dấu đã xử lý.`);
    } catch (err) {
      setResolveError(commandErrorMessage(err));
    } finally {
      setPending(null);
    }
  }

  return (
    <li>
     <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="kieu-body-admin font-medium text-foreground">Đơn {order.ma_don_hang}</p>
          <p className="mt-0.5 kieu-caption text-muted-foreground">
            {noiCoGiaTri([
              order.ma_lop === null ? null : `Lớp: ${order.ma_lop}`,
              order.so_tien_da_thanh_toan === null ? null : formatVnd(order.so_tien_da_thanh_toan),
              `nhận lúc ${formatDateTime(order.received_at)}`,
            ])}
          </p>
          <p className="mt-0.5 break-words kieu-caption text-muted-foreground">
            {noiCoGiaTri([order.ho_ten, order.email, order.sdt]) || "Đơn không có thông tin người mua."}
          </p>
          <p className="mt-1 kieu-body-admin text-foreground">
            Trạng thái: {STATUS_LABELS[order.trang_thai]}
            {reason !== null ? ` — ${reason}` : ""}
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => setShowDetail((v) => !v)} aria-expanded={showDetail}>
          {showDetail ? "Ẩn chi tiết" : "Xem chi tiết"}
        </Button>
      </div>
      {showDetail ? <OrderDetail id={order.id} /> : null}
      {order.trang_thai === "needs_review" ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void reprocess()} disabled={pending !== null} loading={pending === "reprocess"} loadingText="Đang xử lý lại…">
            Xử lý lại
          </Button>
          <Button size="sm" variant="secondary" onClick={() => { setResolveError(null); setResolving(true); }} disabled={pending !== null}>
            Đánh dấu đã xử lý
          </Button>
        </div>
      ) : null}
      <Dialog
        open={resolving && order.trang_thai === "needs_review"}
        busy={pending !== null}
        onClose={() => setResolving(false)}
        title={`Đánh dấu đơn ${order.ma_don_hang} đã xử lý?`}
        initialFocusRef={noteRef}
        confirm={{
          label: "Xác nhận đã xử lý",
          onClick: () => void resolve(),
          disabled: pending !== null || note.trim() === "",
          loading: pending === "resolve",
          loadingText: "Đang lưu…",
        }}
      >
        <Textarea
          ref={noteRef}
          id={`ghi-chu-${order.id}`}
          label="Ghi chú xử lý (bắt buộc) — đã làm gì với đơn này ngoài hệ thống?"
          rows={3}
          maxLength={1000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          disabled={pending !== null}
        />
        {resolveError !== null ? <InlineAlert tone="danger">{resolveError}</InlineAlert> : null}
      </Dialog>
      {error !== null ? <InlineAlert tone="danger" className="mt-2">{error}</InlineAlert> : null}
     </Card>
    </li>
  );
}

interface ExtraPages {
  key: string;
  rows: WebsiteOrderListItem[];
  nextCursor: string | null;
}

export default function QuanTriDonWebsitePage() {
  const router = useRouter();
  const session = useShellSession();
  const { me } = session;
  const [tab, setTab] = useState<WebsiteOrderFilter>("needs_review");
  const [notice, setNotice] = useState<string | null>(null);
  const [extra, setExtra] = useState<ExtraPages | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const key = `quan-tri-don-website:${tab}:${me === null ? "chua-co-me" : "co-me"}`;
  const tabsId = useId();

  const state = useAsync(key, async () => {
    if (me === null) throw session.error ?? new Error("Không tải được thông tin tài khoản.");
    if (!laQuanTri(me.roles)) throw new ApiError(403, "forbidden", FORBIDDEN_QUAN_TRI);
    try {
      return await getWebsiteOrders(tab);
    } catch (err) {
      if (err instanceof ApiError && (err.kind === "unauthorized" || err.kind === "forbidden")) throw err;
      throw new ApiError(err instanceof ApiError ? err.status : 0, "server", "Lỗi từ hệ thống, chưa tải được danh sách đơn — thử lại.");
    }
  });

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  if (me === null) return <MeFailed />;

  const header = (
    <PageHeader
      back={{ href: "/quan-tri/hoc-vien", label: "Học viên" }}
      eyebrow="Quản trị"
      title="Đơn website"
      subtitle={'Đơn đã thanh toán trên website đối tác. Đơn "Cần xử lý" chưa được ghi danh tự động: sửa nguyên nhân rồi bấm "Xử lý lại", hoặc xử lý ngoài hệ thống rồi đánh dấu đã xử lý.'}
    >
      <TabList
        items={TABS}
        value={tab}
        baseId={tabsId}
        label="Lọc đơn website"
        shared
        onChange={(key) => {
          const next = TABS.find((t) => t.key === key);
          if (next === undefined) return;
          setTab(next.key);
          setNotice(null);
        }}
      />
    </PageHeader>
  );

  if (state.status === "loading") {
    // Giữ hàng thẻ trong lúc tải để đổi thẻ bằng mũi tên không làm mất focus.
    return (
      <ReadyMain className={`${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`}>
        {header}
        <TabPanel baseId={tabsId} tabKey={tab} shared><LoadingState /></TabPanel>
      </ReadyMain>
    );
  }
  if (state.status === "error") {
    return (
      <main className={`${KHUNG_HEP} py-4`}>
        {state.forbidden ? <ForbiddenState message={state.message} /> : <ErrorState message={state.message} onRetry={state.reload} />}
      </main>
    );
  }

  const more = extra?.key === key ? extra : null;
  const rows = [...state.data.rows, ...(more?.rows ?? [])];
  const nextCursor = more !== null ? more.nextCursor : state.data.nextCursor;

  function changed(message: string): void {
    setNotice(message);
    setExtra(null);
    state.reload();
  }

  async function loadMore(): Promise<void> {
    if (nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await getWebsiteOrders(tab, nextCursor);
      setExtra({ key, rows: [...(more?.rows ?? []), ...page.rows], nextCursor: page.nextCursor });
    } catch {
      setMoreError("Chưa tải thêm được — thử lại.");
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <ReadyMain className={`${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`}>
      {header}
      {notice !== null ? <InlineAlert tone="info">{notice}</InlineAlert> : null}
      <TabPanel baseId={tabsId} tabKey={tab} shared className="flex flex-col gap-5">
        {rows.length === 0 ? (
          <Card className="p-5">
            <EmptyState title={tab === "needs_review" ? "Không có đơn nào cần xử lý." : "Chưa có đơn nào."} />
          </Card>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-5 p-0">
            {rows.map((order) => <OrderItem key={order.id} order={order} onChanged={changed} />)}
          </ul>
        )}
        {nextCursor !== null ? (
          <Card className="p-5">
            <Button size="sm" variant="secondary" onClick={() => void loadMore()} loading={loadingMore} loadingText="Đang tải…">
              Tải thêm
            </Button>
            {moreError !== null ? <InlineAlert tone="danger" className="mt-2">{moreError}</InlineAlert> : null}
          </Card>
        ) : null}
      </TabPanel>
    </ReadyMain>
  );
}
