"use client";

/**
 * `/tai-lieu/cua-toi` — bài do chính mình viết (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H11–H14). Gọi API danh sách một lần (kèm số thích và bình luận của từng bài), lọc theo tab trên máy;
 * tab giữ trong URL (`?trang_thai=`). Dưới `sm` không có tab, theo khung 390.
 */

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { PenLine } from "lucide-react";
import { DongBaiCuaToi } from "@/components/tai-lieu/viet/DongBaiCuaToi";
import { KHOA_THONG_BAO_SAU_GUI } from "@/components/tai-lieu/viet/TrinhSoanBai";
import { ThongBaoNoi, type NoiDungThongBao } from "@/components/tai-lieu/viet/ThongBaoNoi";
import { InlineAlert } from "@/components/ui/alert";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState, ReadyMain } from "@/components/ui/states";
import { Skeleton } from "@/components/ui/skeleton";
import { sapXepBaiCuaToi, TAB_BAI_CUA_TOI, tabHopLe, thuocTab, demTheoTab, type KhoaTab } from "@/lib/bai-cua-toi";
import { KHUNG_TAI_LIEU } from "@/lib/page-width";
import { getBaiCuaToi, xoaNhapBai, type BaiCuaToiDong } from "@/lib/tai-lieu-viet";
import { ApiError } from "@/lib/api";
import { tabPillClass } from "@/components/ui/tabs";
import { useAsync } from "@/lib/use-async";

function hrefTab(khoa: KhoaTab): string {
  return khoa === "tat-ca" ? "/tai-lieu/cua-toi" : `/tai-lieu/cua-toi?trang_thai=${khoa}`;
}

function DangTai() {
  return (
    <div className="hn-hien-tre flex flex-col gap-0 rounded-[var(--radius-lg)] border border-border bg-card" aria-busy="true" aria-live="polite">
      <span className="sr-only">Đang tải bài của anh/chị…</span>
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex flex-col gap-3 border-b border-border-separator p-5 last:border-b-0">
          <Skeleton className="h-5 w-20" />
          <Skeleton className="h-5 w-3/5" />
          <Skeleton className="h-4 w-2/5" />
        </div>
      ))}
    </div>
  );
}

function BaiCuaToi() {
  const router = useRouter();
  const params = useSearchParams();
  const tab = tabHopLe(params.get("trang_thai"));
  const tai = useAsync("tai-lieu-cua-toi", getBaiCuaToi);
  const [daXoa, setDaXoa] = useState<ReadonlySet<string>>(new Set());
  const [canXoa, setCanXoa] = useState<BaiCuaToiDong | null>(null);
  const [dangXoa, setDangXoa] = useState(false);
  const [loiXoa, setLoiXoa] = useState<string | null>(null);
  const [thongBao, setThongBao] = useState<NoiDungThongBao | null>(null);

  useEffect(() => {
    if (tai.status === "error" && tai.unauthorized) router.replace("/dang-nhap");
  }, [tai, router]);

  useEffect(() => {
    try {
      const chu = window.sessionStorage.getItem(KHOA_THONG_BAO_SAU_GUI);
      if (chu === null) return;
      window.sessionStorage.removeItem(KHOA_THONG_BAO_SAU_GUI);
      setThongBao({ kieu: "thanh-cong", chu });
    } catch {
      // Không có sessionStorage thì không có câu thông báo.
    }
  }, []);

  // Focus ban đầu của hộp xoá ở "Giữ lại" (nút an toàn), kể cả khi xếp dọc ở điện thoại.
  useEffect(() => {
    if (canXoa === null) return;
    const hen = window.setTimeout(() => {
      const nut = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((b) => b.textContent?.trim() === "Giữ lại");
      nut?.focus();
    }, 0);
    return () => window.clearTimeout(hen);
  }, [canXoa]);

  const bai = useMemo(() => (tai.status === "ready" ? sapXepBaiCuaToi(tai.data.filter((b) => !daXoa.has(b.id))) : []), [tai, daXoa]);
  const dem = useMemo(() => demTheoTab(bai), [bai]);
  const hienThi = bai.filter((b) => thuocTab(b, tab));

  const xoaNhap = useCallback(async () => {
    if (canXoa === null) return;
    setDangXoa(true);
    setLoiXoa(null);
    try {
      await xoaNhapBai(canXoa.id);
      const id = canXoa.id;
      setDaXoa((s) => new Set(s).add(id));
      setCanXoa(null);
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") router.replace("/dang-nhap");
      else if (err instanceof ApiError && err.kind === "not_found") {
        const id = canXoa.id;
        setDaXoa((s) => new Set(s).add(id));
        setCanXoa(null);
      } else setLoiXoa("Chưa xoá được nháp. Anh/chị thử lại.");
    } finally {
      setDangXoa(false);
    }
  }, [canXoa, router]);

  return (
    <ReadyMain className={`${KHUNG_TAI_LIEU} flex flex-col gap-5 py-4 pb-10`}>
      <header className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Link href="/tai-lieu" className="inline-flex min-h-11 items-center self-start kieu-body-admin text-primary no-underline hover:underline">Tài liệu</Link>
          <h1 className="m-0 kieu-headline text-foreground">Bài của tôi</h1>
          <p className="m-0 kieu-body text-text-secondary">Bài anh/chị đã viết cho mục Tài liệu, từ nháp tới bài đã đăng.</p>
        </div>
        <ButtonLink href="/tai-lieu/viet" variant="primary" size="md">
          <PenLine aria-hidden="true" strokeWidth={1.8} />
          Viết bài
        </ButtonLink>
      </header>

      {tai.status === "ready" && bai.length > 0 ? (
        <nav aria-label="Lọc theo trạng thái" className="hidden sm:block">
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
            {TAB_BAI_CUA_TOI.map((t) => (
              <li key={t.khoa}>
                <Link href={hrefTab(t.khoa)} aria-current={t.khoa === tab ? "page" : undefined} className={`${tabPillClass(t.khoa === tab)} inline-flex min-h-11 items-center no-underline`}>
                  {t.nhan} · {dem[t.khoa]}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      {tai.status === "loading" ? <DangTai /> : null}
      {tai.status === "error" ? (
        tai.forbidden ? (
          <Card className="max-w-[var(--size-content-text)] p-5">
            <p className="m-0 kieu-body-strong text-foreground">Mục Tài liệu dành cho học viên đã ghi danh.</p>
            <p className="mt-2 kieu-body text-text-secondary">Anh/chị ghi danh một khoá để viết và đọc bài.</p>
            <ButtonLink href="/khoa-hoc" variant="primary" className="mt-3">Xem khoá học</ButtonLink>
          </Card>
        ) : (
          <ErrorState title="Chưa tải được danh sách bài" message="Kết nối bị gián đoạn. Anh/chị thử lại sau ít phút." onRetry={tai.reload} />
        )
      ) : null}
      {tai.status === "ready" && bai.length === 0 ? (
        <EmptyState title="Anh/chị chưa có bài nào." description="Bài viết xong sẽ hiện ở đây, kèm trạng thái duyệt." action={<ButtonLink href="/tai-lieu/viet" variant="primary" size="md">Viết bài</ButtonLink>} />
      ) : null}
      {tai.status === "ready" && bai.length > 0 && hienThi.length === 0 ? (
        <EmptyState title="Chưa có bài ở mục này." action={<ButtonLink href={hrefTab("tat-ca")} variant="secondary">Xem tất cả</ButtonLink>} />
      ) : null}
      {hienThi.length > 0 ? (
        <ul className="m-0 flex list-none flex-col p-0 md:rounded-[var(--radius-lg)] md:border md:border-border md:bg-card">
          {hienThi.map((b) => <DongBaiCuaToi key={b.id} bai={b} onXoaNhap={setCanXoa} />)}
        </ul>
      ) : null}

      <Dialog
        open={canXoa !== null}
        onClose={() => setCanXoa(null)}
        tone="risk"
        title="Xoá nháp này?"
        description={canXoa === null ? undefined : `Nháp “${canXoa.tieu_de}” sẽ mất hẳn, không khôi phục được. Bài đã gửi hay đã đăng không bị ảnh hưởng.`}
        cancelLabel="Giữ lại"
        busy={dangXoa}
        confirm={{ label: "Xoá nháp", onClick: () => void xoaNhap(), loading: dangXoa, loadingText: "Đang xoá…" }}
      >
        {loiXoa === null ? null : <InlineAlert tone="danger">{loiXoa}</InlineAlert>}
      </Dialog>
      <ThongBaoNoi thongBao={thongBao} onDong={() => setThongBao(null)} />
    </ReadyMain>
  );
}

export default function BaiCuaToiPage() {
  return (
    <Suspense fallback={<main className={`${KHUNG_TAI_LIEU} py-4`}><DangTai /></main>}>
      <BaiCuaToi />
    </Suspense>
  );
}
