"use client";

/**
 * `/tai-lieu` — danh sách bài của mục Tài liệu (`.ai/DC-thu-vien-pr5a-web-doc.md` H2, H4; `.ai/DC-thu-vien-pr3-tuong-tac.md` W3).
 * Hai tab "Mới nhất" và "Đang theo dõi" (`?dang_theo_doi=1`: chỉ bài của tác giả người xem theo dõi, không lọc nhóm; có bài thì cột phải
 * "Gợi ý theo dõi thêm", dưới 1024px nằm dưới danh sách).
 * Lọc nhóm giữ trong URL (`?nhom=`); "Xem thêm" đi theo cursor của API.
 */

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { PenLine, UserPlus } from "lucide-react";
import { CotPhuDangTai, CotPhuTaiLieu } from "@/components/tai-lieu/CotPhuTaiLieu";
import { DongBai, BaiGhim } from "@/components/tai-lieu/DongBai";
import { hrefNhom, LocNhom } from "@/components/tai-lieu/LocNhom";
import { GoiYTheoDoiThem, GoiYTheoDoiTrong } from "@/components/tai-lieu/GoiYTheoDoi";
import { DanhSachDangTai } from "@/components/tai-lieu/TrangThaiTaiLieu";
import { ThongBaoNoi, type NoiDungThongBao } from "@/components/tai-lieu/viet/ThongBaoNoi";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, ErrorState, ReadyMain } from "@/components/ui/states";
import { tabPillClass } from "@/components/ui/tabs";
import { ApiError, getThuVienBaiPage, getThuVienTongQuan } from "@/lib/api";
import { KHUNG_TAI_LIEU } from "@/lib/page-width";
import type { ThuVienBaiItem, ThuVienTongQuan } from "@/lib/schemas";
import { useShellSession } from "@/lib/shell-session";
import { dongPhuDangTheoDoi, goiYTheoDoi, nhomHopLe } from "@/lib/tai-lieu";
import { useAsync } from "@/lib/use-async";

/** Các trang tải thêm của MỘT nhóm lọc; `nhom` đi cùng để kết quả của lần lọc cũ về muộn không chen vào danh sách mới. */
interface TrangThem {
  readonly khoa: string;
  readonly nhom: string | null;
  readonly items: readonly ThuVienBaiItem[];
  readonly nextCursor: string | null;
}

/**
 * Đầu trang (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H15): tiêu đề bên trái, bên phải "Bài của tôi" (Secondary) rồi "Viết bài" (Primary, icon bút),
 * canh giữa theo chiều dọc, cách 12. Dưới 640px hai nút không vừa cạnh tiêu đề nên xếp dưới tiêu đề và chỉ còn "Viết bài": "Bài của tôi"
 * đã có trong menu ☰.
 */
function DauTrang({ coLoiVao }: { readonly coLoiVao: boolean }) {
  return (
    <header className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-col gap-1 sm:flex-1">
        <h1 className="kieu-headline text-foreground">Tài liệu</h1>
        <p className="kieu-body text-text-secondary">Bài viết của đội, giảng viên và học viên Hưng Nghiệp Cùng AI.</p>
      </div>
      {coLoiVao ? (
        <div className="flex items-center gap-3 self-start sm:self-auto">
          <ButtonLink href="/tai-lieu/cua-toi" variant="secondary" className="hidden sm:inline-flex">Bài của tôi</ButtonLink>
          <ButtonLink href="/tai-lieu/viet" variant="primary">
            <PenLine aria-hidden="true" strokeWidth={1.8} />
            Viết bài
          </ButtonLink>
        </div>
      ) : null}
    </header>
  );
}

const HREF_THEO_DOI = "/tai-lieu?dang_theo_doi=1";

/** Hai tab của danh sách (frame 467:3958): liên kết có `aria-current`, tab đang chọn đậm hơn và đảo màu (không chỉ đổi màu). */
function TabDanhSach({ dangTheoDoi }: { readonly dangTheoDoi: boolean }) {
  return (
    <nav aria-label="Danh sách tài liệu">
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
        <li>
          <Link href="/tai-lieu" aria-current={dangTheoDoi ? undefined : "page"} className={`${tabPillClass(!dangTheoDoi)} inline-flex min-h-11 items-center no-underline`}>Mới nhất</Link>
        </li>
        <li>
          <Link href={HREF_THEO_DOI} aria-current={dangTheoDoi ? "page" : undefined} className={`${tabPillClass(dangTheoDoi)} inline-flex min-h-11 items-center no-underline`}>Đang theo dõi</Link>
        </li>
      </ul>
    </nav>
  );
}

/** Tab Đang theo dõi còn trống (frame 471:4830): một câu nói vì sao trống, kèm gợi ý theo dõi (từ các tác giả nổi bật, bỏ chính mình và người đã theo dõi). */
function TrongDangTheoDoi({ goiY, onThongBao, onChuaDangNhap }: {
  readonly goiY: ThuVienTongQuan["tac_gia_noi_bat"];
  readonly onThongBao: (thongBao: NoiDungThongBao) => void;
  readonly onChuaDangNhap: () => void;
}) {
  return (
    <div className="flex flex-col gap-5">
      <Card className="flex flex-col items-center gap-2 p-6 text-center">
        <UserPlus aria-hidden="true" strokeWidth={1.8} className="size-6 text-text-secondary" />
        <p className="m-0 kieu-body-strong text-foreground">Anh/chị chưa theo dõi ai</p>
        <p className="m-0 max-w-[42ch] kieu-body text-text-secondary">Theo dõi một tác giả thì bài mới của họ hiện ở tab này.</p>
      </Card>
      {goiY.length === 0 ? null : <GoiYTheoDoiTrong tacGia={goiY} onThongBao={onThongBao} onChuaDangNhap={onChuaDangNhap} />}
    </div>
  );
}

function DanhSachTaiLieu() {
  const router = useRouter();
  const params = useSearchParams();
  const { me } = useShellSession();
  const dangTheoDoi = params.get("dang_theo_doi") === "1";
  // Tab Đang theo dõi không lọc theo nhóm.
  const nhom = dangTheoDoi ? null : nhomHopLe(params.get("nhom"));
  const khoa = `${dangTheoDoi ? "theo-doi" : ""}:${nhom ?? ""}`;
  const boLoc = dangTheoDoi ? { dangTheoDoi: true } : nhom === null ? {} : { nhom };
  const dau = useAsync(`tai-lieu-bai:${khoa}`, () => getThuVienBaiPage(boLoc));
  const tongQuan = useAsync("tai-lieu-tong-quan", getThuVienTongQuan);
  const [thongBao, setThongBao] = useState<NoiDungThongBao | null>(null);
  const [them, setThem] = useState<TrangThem | null>(null);
  const [dangTaiThem, setDangTaiThem] = useState(false);
  const [loiTaiThem, setLoiTaiThem] = useState(false);

  useEffect(() => {
    if (dau.status === "error" && dau.unauthorized) router.replace("/dang-nhap");
  }, [dau, router]);

  const chonNhom = useCallback((n: string | null) => router.push(hrefNhom(n)), [router]);

  if (dau.status === "error" && dau.forbidden) {
    return (
      <ReadyMain className={`${KHUNG_TAI_LIEU} flex flex-col gap-5 py-4 pb-10`}>
        <DauTrang coLoiVao={false} />
        <Card className="max-w-[var(--size-content-text)] p-5">
          <p className="kieu-body-strong text-foreground">Mục Tài liệu dành cho học viên đã ghi danh.</p>
          <p className="mt-2 kieu-body text-text-secondary">Anh/chị ghi danh một khoá để đọc bài viết của đội.</p>
          <ButtonLink href="/khoa-hoc" variant="primary" className="mt-3">Xem khoá học</ButtonLink>
        </Card>
      </ReadyMain>
    );
  }

  const themHienTai = them !== null && them.khoa === khoa ? them : null;
  const items = dau.status === "ready" ? [...dau.data.items, ...(themHienTai?.items ?? [])] : [];
  const nextCursor = dau.status === "ready" ? (themHienTai === null ? dau.data.nextCursor : themHienTai.nextCursor) : null;

  async function xemThem() {
    if (nextCursor === null || dangTaiThem) return;
    setDangTaiThem(true);
    setLoiTaiThem(false);
    try {
      const trang = await getThuVienBaiPage({ ...boLoc, cursor: nextCursor });
      setThem((hienTai) => ({
        khoa,
        nhom,
        items: [...(hienTai !== null && hienTai.khoa === khoa ? hienTai.items : []), ...trang.items],
        nextCursor: trang.nextCursor,
      }));
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") router.replace("/dang-nhap");
      setLoiTaiThem(true);
    } finally {
      setDangTaiThem(false);
    }
  }

  // Tab Đang theo dõi xếp thuần theo thời gian, không ghim.
  const ghim = dangTheoDoi ? [] : items.filter((b) => b.ghim);
  const thuong = dangTheoDoi ? items : items.filter((b) => !b.ghim);
  const tatCaTrong = dau.status === "ready" && items.length === 0;
  const goiY = dangTheoDoi && tongQuan.status === "ready" ? goiYTheoDoi(tongQuan.data.tac_gia_noi_bat, me?.id ?? null) : [];
  const soDangTheoDoi = tongQuan.status === "ready" ? tongQuan.data.so_dang_theo_doi : 0;
  const coGoiYThem = dangTheoDoi && dau.status === "ready" && items.length > 0 && goiY.length > 0;

  return (
    <ReadyMain className={`${KHUNG_TAI_LIEU} flex flex-col gap-5 py-4 pb-10`}>
      <DauTrang coLoiVao />
      <div className={`grid gap-8 ${coGoiYThem ? "lg:grid-cols-[minmax(0,1fr)_var(--hnca-cot-phu)]" : "xl:grid-cols-[minmax(0,1fr)_var(--hnca-cot-phu)]"}`}>
        <div className="flex min-w-0 flex-col gap-5">
          <TabDanhSach dangTheoDoi={dangTheoDoi} />
          {dangTheoDoi ? null : <LocNhom nhom={nhom} onChon={chonNhom} />}
          {dangTheoDoi && items.length > 0 ? <p className="m-0 kieu-body-admin text-text-secondary">{dongPhuDangTheoDoi(soDangTheoDoi)}</p> : null}
          {dau.status === "loading" ? <DanhSachDangTai /> : null}
          {dau.status === "error" ? (
            <ErrorState title="Chưa tải được danh sách bài" message="Kết nối bị gián đoạn. Anh/chị thử lại sau ít phút." onRetry={dau.reload} />
          ) : null}
          {tatCaTrong && dangTheoDoi ? (
            <TrongDangTheoDoi goiY={goiY} onThongBao={setThongBao} onChuaDangNhap={() => router.replace("/dang-nhap")} />
          ) : null}
          {tatCaTrong && !dangTheoDoi ? (
            nhom === null ? (
              <EmptyState title="Chưa có bài nào." description="Đội đang soạn những bài đầu tiên, bài đăng xong sẽ hiện ở đây." />
            ) : (
              <EmptyState
                title="Nhóm này chưa có bài."
                action={<Button variant="secondary" onClick={() => router.push(hrefNhom(null))}>Xoá bộ lọc</Button>}
              />
            )
          ) : null}
          {ghim.length > 0 ? <ul className="m-0 flex list-none flex-col gap-5 p-0">{ghim.map((b) => <BaiGhim key={b.slug} bai={b} />)}</ul> : null}
          {thuong.length > 0 ? (
            <ul className="m-0 flex list-none flex-col p-0 md:rounded-[var(--radius-lg)] md:border md:border-border md:bg-card">
              {thuong.map((b) => <DongBai key={b.slug} bai={b} hienSo={dangTheoDoi} />)}
            </ul>
          ) : null}
          {loiTaiThem ? <ErrorState title="Chưa tải thêm được" message="Kết nối bị gián đoạn." onRetry={() => void xemThem()} /> : null}
          {nextCursor !== null && !loiTaiThem ? (
            <div className="flex justify-center">
              <Button variant="secondary" loading={dangTaiThem} loadingText="Đang tải…" onClick={() => void xemThem()}>Xem thêm</Button>
            </div>
          ) : null}
        </div>
        {coGoiYThem ? <GoiYTheoDoiThem tacGia={goiY} onThongBao={setThongBao} onChuaDangNhap={() => router.replace("/dang-nhap")} /> : null}
        {!dangTheoDoi && dau.status === "ready" && items.length > 0 && tongQuan.status === "ready" ? <CotPhuTaiLieu tongQuan={tongQuan.data} nhomDangChon={nhom} /> : null}
        {!dangTheoDoi && dau.status === "loading" ? <CotPhuDangTai /> : null}
      </div>
      <ThongBaoNoi thongBao={thongBao} onDong={() => setThongBao(null)} />
    </ReadyMain>
  );
}

export default function TaiLieuPage() {
  return (
    <Suspense fallback={<main className={`${KHUNG_TAI_LIEU} py-4`}><DanhSachDangTai /></main>}>
      <DanhSachTaiLieu />
    </Suspense>
  );
}
