"use client";

/**
 * `/tai-lieu/tac-gia/[id]` — trang một tác giả của mục Tài liệu (`.ai/DC-thu-vien-pr3-tuong-tac.md` W3; frame 458:3558, 470:4686): ảnh chữ cái,
 * tên, số người theo dõi, số bài, giới thiệu ngắn, nút Theo dõi (ẩn trên trang của chính mình), rồi danh sách bài đã đăng, mới nhất trước.
 */

import { use, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { AnhBia } from "@/components/tai-lieu/AnhBia";
import { AvatarChu } from "@/components/tai-lieu/AvatarChu";
import { NutTheoDoi } from "@/components/tai-lieu/NutTheoDoi";
import { SoTuongTac } from "@/components/tai-lieu/SoTuongTac";
import { DanhSachDangTai } from "@/components/tai-lieu/TrangThaiTaiLieu";
import { ThongBaoNoi, type NoiDungThongBao } from "@/components/tai-lieu/viet/ThongBaoNoi";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, ErrorState, ReadyMain } from "@/components/ui/states";
import { ApiError } from "@/lib/api";
import { KHUNG_TAI_LIEU_DOC } from "@/lib/page-width";
import { useShellSession } from "@/lib/shell-session";
import { ngayDang, nhomLabel } from "@/lib/tai-lieu";
import { getTacGiaTrang, soCoDauCham, type BaiCuaTacGia, type TacGiaTrang } from "@/lib/tai-lieu-tuong-tac";
import { useAsync } from "@/lib/use-async";

type KetQuaTai = { readonly loai: "co-tac-gia"; readonly trang: TacGiaTrang } | { readonly loai: "khong-thay" };

async function taiTacGia(id: string): Promise<KetQuaTai> {
  try {
    return { loai: "co-tac-gia", trang: await getTacGiaTrang(id) };
  } catch (err) {
    if (err instanceof ApiError && err.kind === "not_found") return { loai: "khong-thay" };
    throw err;
  }
}

const KHUNG = `${KHUNG_TAI_LIEU_DOC} py-4 pb-10`;
const COT = "flex w-full max-w-[var(--size-content-text)] min-w-0 flex-col gap-5";
const LIEN_KET_QUAY_LAI = "inline-flex min-h-11 items-center gap-1 self-start kieu-body-admin text-primary no-underline hover:underline";

function DongBaiTacGia({ bai }: { readonly bai: BaiCuaTacGia }) {
  const nhom = nhomLabel(bai.nhom);
  return (
    <li className="list-none border-b border-border-separator last:border-b-0">
      <Link href={`/tai-lieu/${bai.slug}`} className="flex gap-5 p-5 no-underline text-foreground">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {nhom === null ? null : <p className="m-0 kieu-caption uppercase text-text-secondary sm:hidden">{nhom}</p>}
          <h2 className="m-0 kieu-title-sm text-foreground">{bai.tieu_de}</h2>
          {bai.phu_de === null ? null : <p className="m-0 kieu-body text-text-secondary">{bai.phu_de}</p>}
          <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 kieu-caption text-text-tertiary">
            <time dateTime={bai.dang_luc}>{ngayDang(bai.dang_luc)}</time>
            <SoTuongTac soThich={bai.so_thich} soBinhLuan={bai.so_binh_luan} />
          </p>
        </div>
        <AnhBia url={bai.anh_bia_url} tieuDe={bai.tieu_de} nhom={bai.nhom} ma={bai.ma_bai} className="hidden shrink-0 self-start rounded-[var(--radius)] md:block md:w-[var(--hnca-anh-dong-tablet)] lg:w-[var(--hnca-anh-dong)]" />
      </Link>
    </li>
  );
}

export default function TacGiaPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { me } = useShellSession();
  const state = useAsync(`tai-lieu-tac-gia:${id}`, () => taiTacGia(id));
  const [them, setThem] = useState<{ readonly bai: readonly BaiCuaTacGia[]; readonly nextCursor: string | null } | null>(null);
  const [dangTaiThem, setDangTaiThem] = useState(false);
  const [loiTaiThem, setLoiTaiThem] = useState(false);
  const [soTheoDoi, setSoTheoDoi] = useState<number | null>(null);
  const [thongBao, setThongBao] = useState<NoiDungThongBao | null>(null);

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  if (state.status === "loading") return <main className={KHUNG}><div className={COT}><DanhSachDangTai /></div></main>;
  if (state.status === "error") {
    return (
      <main className={KHUNG}>
        <div className={COT}>
          <Link href="/tai-lieu" className={LIEN_KET_QUAY_LAI}><ArrowLeft aria-hidden="true" strokeWidth={1.8} className="size-4" />Tài liệu</Link>
          {state.forbidden ? (
            <Card className="p-5">
              <p className="m-0 kieu-body-strong text-foreground">Mục Tài liệu dành cho học viên đã ghi danh.</p>
              <p className="mt-2 kieu-body text-text-secondary">Anh/chị ghi danh một khoá để đọc bài viết của đội.</p>
              <ButtonLink href="/khoa-hoc" variant="primary" className="mt-3">Xem khoá học</ButtonLink>
            </Card>
          ) : (
            <ErrorState title="Chưa tải được trang tác giả" message="Kết nối bị gián đoạn. Anh/chị thử lại sau ít phút." onRetry={state.reload} />
          )}
        </div>
      </main>
    );
  }
  if (state.data.loai === "khong-thay") {
    return (
      <ReadyMain className={KHUNG}>
        <div className={COT}>
          <Card className="p-5">
            <h1 className="m-0 kieu-title-sm text-foreground">Không tìm thấy tác giả</h1>
            <p className="mt-2 kieu-body text-text-secondary">Tác giả này chưa có bài đăng hoặc đường dẫn chưa đúng.</p>
            <ButtonLink href="/tai-lieu" variant="primary" className="mt-3">Về danh sách tài liệu</ButtonLink>
          </Card>
        </div>
      </ReadyMain>
    );
  }

  const trang = state.data.trang;
  const tacGia = trang.tac_gia;
  const bai = [...trang.bai, ...(them?.bai ?? [])];
  const nextCursor = them === null ? trang.nextCursor : them.nextCursor;
  const laChinhMinh = me === null || String(me.id) === tacGia.id;
  const soNguoiTheoDoi = soTheoDoi ?? trang.so_nguoi_theo_doi;
  // API không trả tổng số bài; chỉ ghi số bài khi đã có đủ (không còn trang sau).
  const soBai = nextCursor === null ? `${soCoDauCham(bai.length)} bài · ` : "";

  async function xemThem() {
    if (nextCursor === null || dangTaiThem) return;
    setDangTaiThem(true);
    setLoiTaiThem(false);
    try {
      const tiep = await getTacGiaTrang(id, nextCursor);
      setThem((hienTai) => ({ bai: [...(hienTai?.bai ?? []), ...tiep.bai], nextCursor: tiep.nextCursor }));
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") router.replace("/dang-nhap");
      setLoiTaiThem(true);
    } finally {
      setDangTaiThem(false);
    }
  }

  return (
    <ReadyMain className={KHUNG}>
      <div className={COT}>
        <Link href="/tai-lieu" className={LIEN_KET_QUAY_LAI}><ArrowLeft aria-hidden="true" strokeWidth={1.8} className="size-4" />Tài liệu</Link>
        <Card className="flex flex-col gap-4 p-5">
          <div className="flex flex-wrap items-center gap-4">
            <AvatarChu hoTen={tacGia.ho_ten} kichCo="md" className="size-16 kieu-title-sm sm:size-20" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <h1 className="m-0 kieu-headline text-foreground">{tacGia.ho_ten}</h1>
              <p className="m-0 kieu-caption text-text-secondary">{soBai}{soCoDauCham(soNguoiTheoDoi)} người theo dõi</p>
            </div>
            {laChinhMinh ? null : (
              // Điện thoại: nút đứng riêng một hàng, kéo hết bề ngang (frame 470:4686); từ sm nằm cùng hàng tên.
              <div className="w-full sm:w-auto [&>button]:w-full sm:[&>button]:w-auto">
              <NutTheoDoi
                tacGiaId={tacGia.id}
                tenTacGia={tacGia.ho_ten}
                daTheoDoiBanDau={trang.da_theo_doi}
                onDoi={(ketQua) => setSoTheoDoi(ketQua.so_nguoi_theo_doi)}
                onThongBao={setThongBao}
                onChuaDangNhap={() => router.replace("/dang-nhap")}
              />
              </div>
            )}
          </div>
          {tacGia.gioi_thieu_ngan === null ? null : <p className="m-0 whitespace-pre-line break-words kieu-body text-foreground">{tacGia.gioi_thieu_ngan}</p>}
        </Card>
        <h2 className="m-0 kieu-body-strong text-foreground">Bài đã đăng</h2>
        {bai.length === 0 ? (
          <EmptyState title="Chưa có bài đăng." description="Bài đăng xong sẽ hiện ở đây." />
        ) : (
          <ul className="m-0 flex list-none flex-col p-0 md:rounded-[var(--radius-lg)] md:border md:border-border md:bg-card">
            {bai.map((b) => <DongBaiTacGia key={b.slug} bai={b} />)}
          </ul>
        )}
        {loiTaiThem ? <ErrorState title="Chưa tải thêm được" message="Kết nối bị gián đoạn." onRetry={() => void xemThem()} /> : null}
        {nextCursor !== null && !loiTaiThem ? (
          <div className="flex justify-center">
            <Button variant="secondary" loading={dangTaiThem} loadingText="Đang tải…" onClick={() => void xemThem()}>Xem thêm</Button>
          </div>
        ) : null}
      </div>
      <ThongBaoNoi thongBao={thongBao} onDong={() => setThongBao(null)} />
    </ReadyMain>
  );
}
