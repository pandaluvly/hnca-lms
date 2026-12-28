"use client";

/**
 * `/tai-lieu/[slug]` — trang đọc một bài (`.ai/DC-thu-vien-pr5a-web-doc.md` H3, H4; `.ai/DC-thu-vien-pr3-tuong-tac.md` W1): tiêu đề lớn,
 * dòng tác giả (tên là liên kết sang trang tác giả, kèm nút Theo dõi trừ bài của chính mình), thân bài rộng `grid/text` (720),
 * mục lục từ 1280, cuối bài thích, bình luận, chép link. Mở bằng link ngắn theo mã bài (`/tai-lieu/n1`, Bé Thông trích nguồn) ⇒
 * thay địa chỉ sang slug của bài.
 */

import { use, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AvatarChu } from "@/components/tai-lieu/AvatarChu";
import { BaiMarkdown } from "@/components/tai-lieu/BaiMarkdown";
import { MucLucBai } from "@/components/tai-lieu/MucLucBai";
import { NutTheoDoi } from "@/components/tai-lieu/NutTheoDoi";
import { TuongTacBai } from "@/components/tai-lieu/TuongTacBai";
import { ThongBaoNoi, type NoiDungThongBao } from "@/components/tai-lieu/viet/ThongBaoNoi";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ErrorState, LoadingState, ReadyMain } from "@/components/ui/states";
import { ApiError, getThuVienBai } from "@/lib/api";
import type { ThuVienBaiDetail } from "@/lib/schemas";
import { KHUNG_TAI_LIEU_DOC } from "@/lib/page-width";
import { mucLucTuMarkdown, ngayDang, nhomLabel, soPhutDoc } from "@/lib/tai-lieu";
import { useShellSession } from "@/lib/shell-session";
import { useAsync } from "@/lib/use-async";

type KetQuaTai = { readonly loai: "co-bai"; readonly bai: ThuVienBaiDetail } | { readonly loai: "khong-thay" };

async function taiBai(slug: string): Promise<KetQuaTai> {
  try {
    return { loai: "co-bai", bai: await getThuVienBai(slug) };
  } catch (err) {
    if (err instanceof ApiError && err.kind === "not_found") return { loai: "khong-thay" };
    throw err;
  }
}

const KHUNG_DOC = `${KHUNG_TAI_LIEU_DOC} py-4 pb-10`;
const LIEN_KET_QUAY_LAI = "inline-flex min-h-11 items-center kieu-body-admin text-primary no-underline hover:underline";

export default function BaiTaiLieuPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const router = useRouter();
  const { me } = useShellSession();
  const [thongBao, setThongBao] = useState<NoiDungThongBao | null>(null);
  const state = useAsync(`tai-lieu-bai-viet:${slug}`, () => taiBai(slug));

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  const bai = state.status === "ready" && state.data.loai === "co-bai" ? state.data.bai : null;
  const muc = useMemo(() => (bai === null ? [] : mucLucTuMarkdown(bai.noi_dung_md)), [bai]);

  useEffect(() => {
    if (bai !== null && bai.slug !== slug) router.replace(`/tai-lieu/${bai.slug}`);
  }, [bai, slug, router]);

  if (state.status === "loading") return <main className={KHUNG_DOC}><div className="w-full max-w-[var(--size-content-text)]"><LoadingState /></div></main>;
  if (state.status === "error") {
    return (
      <main className={KHUNG_DOC}>
        <div className="flex w-full max-w-[var(--size-content-text)] flex-col gap-3">
          <Link href="/tai-lieu" className={LIEN_KET_QUAY_LAI}>Tài liệu</Link>
          {state.forbidden ? (
            <Card className="p-5">
              <p className="kieu-body-strong text-foreground">Mục Tài liệu dành cho học viên đã ghi danh.</p>
              <p className="mt-2 kieu-body text-text-secondary">Anh/chị ghi danh một khoá để đọc bài viết của đội.</p>
              <ButtonLink href="/khoa-hoc" variant="primary" className="mt-3">Xem khoá học</ButtonLink>
            </Card>
          ) : (
            <ErrorState title="Chưa tải được bài" message="Kết nối bị gián đoạn. Anh/chị thử lại sau ít phút." onRetry={state.reload} />
          )}
        </div>
      </main>
    );
  }
  if (bai === null) {
    return (
      <ReadyMain className={KHUNG_DOC}>
        <div className="flex w-full max-w-[var(--size-content-text)] flex-col gap-3">
          <Card className="p-5">
            <h1 className="kieu-title-sm text-foreground">Không tìm thấy bài</h1>
            <p className="mt-2 kieu-body text-text-secondary">Bài này không còn hoặc đường dẫn chưa đúng.</p>
            <ButtonLink href="/tai-lieu" variant="primary" className="mt-3">Về danh sách tài liệu</ButtonLink>
          </Card>
        </div>
      </ReadyMain>
    );
  }

  const nhom = nhomLabel(bai.nhom);
  // Chưa biết người xem là ai (`me` hỏng) thì không hiện nút: không chắc đây có phải bài của họ.
  const laBaiCuaMinh = me === null || String(me.id) === bai.tac_gia.id;
  return (
    // Bé Thông thu xuống thanh nổi thì chừa thêm đệm dưới để thanh không che cuối trang.
    <ReadyMain className={`${KHUNG_DOC} group/doc max-xl:has-[[data-be-thong=thu]]:pb-[calc(var(--hnca-thanh-be-thong)+var(--space-6))]`}>
      <article className="flex w-full max-w-[var(--size-content-text)] min-w-0 flex-col">
        <Link href="/tai-lieu" className={`${LIEN_KET_QUAY_LAI} self-start`}>Tài liệu</Link>
        <header className="mt-2 flex flex-col gap-3">
          {nhom === null ? null : <p className="m-0 kieu-caption uppercase text-primary-ink">{nhom}</p>}
          <h1 className="m-0 kieu-reading-title text-foreground">{bai.tieu_de}</h1>
          {bai.phu_de === null ? null : <p className="m-0 kieu-body text-text-secondary">{bai.phu_de}</p>}
        </header>
        <div className="mt-5 flex items-center gap-3 py-1">
          <AvatarChu hoTen={bai.tac_gia.ho_ten} kichCo="md" />
          <div className="flex min-w-0 flex-1 flex-col">
            <p className="m-0 truncate kieu-body-strong text-foreground">
              <Link href={`/tai-lieu/tac-gia/${encodeURIComponent(bai.tac_gia.id)}`} className="text-foreground no-underline hover:underline">
                {bai.tac_gia.ho_ten}
              </Link>
            </p>
            <p className="m-0 kieu-caption text-text-secondary">
              <time dateTime={bai.dang_luc}>{ngayDang(bai.dang_luc)}</time> · Đọc khoảng {soPhutDoc(bai.noi_dung_md)} phút
            </p>
          </div>
          {laBaiCuaMinh ? null : (
            <NutTheoDoi
              tacGiaId={bai.tac_gia.id}
              tenTacGia={bai.tac_gia.ho_ten}
              daTheoDoiBanDau={bai.tac_gia.da_theo_doi}
              onThongBao={setThongBao}
              onChuaDangNhap={() => router.replace("/dang-nhap")}
            />
          )}
        </div>
        <div className="mt-5">
          <BaiMarkdown markdown={bai.noi_dung_md} anh={bai.anh} />
        </div>
        <TuongTacBai bai={bai} onThongBao={setThongBao} />
      </article>
      <MucLucBai muc={muc} />
      <ThongBaoNoi thongBao={thongBao} onDong={() => setThongBao(null)} />
    </ReadyMain>
  );
}
