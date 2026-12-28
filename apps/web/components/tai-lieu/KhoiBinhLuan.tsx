"use client";

/**
 * Khối bình luận cuối trang đọc (`id="binh-luan"`, frame 494:5077, 456:3632, 570:6584): "Bình luận (n)", ô viết mới, luồng một tầng
 * (gốc + trả lời), "Xem thêm bình luận" theo cursor của API (50 gốc mỗi trang).
 *
 * Xoá luôn hỏi bằng hộp "Xoá bình luận?" vì API không khôi phục: focus ban đầu ở "Giữ lại", Enter không xoá, đang gửi thì khoá cả hai nút,
 * Escape và bấm ngoài; xoá xong focus về tiêu đề khối nếu nút đã mở hộp không còn. Người duyệt xoá bình luận của người khác thì tiêu đề hộp có tên người viết.
 * Mỗi lúc chỉ một ô trả lời hoặc ô sửa mở.
 */

import { useEffect, useRef, useState } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/states";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import {
  getBinhLuanTrang,
  goBinhLuan,
  suaBinhLuan,
  taoBinhLuan,
  thayBinhLuan,
  themBinhLuan,
  timBinhLuan,
  xoaBinhLuan,
  type BinhLuan,
  type BinhLuanGoc,
} from "@/lib/tai-lieu-tuong-tac";
import { BinhLuanMuc } from "./BinhLuanMuc";
import { OVietBinhLuan } from "./OVietBinhLuan";

type DangMo = { readonly loai: "tra-loi" | "sua"; readonly id: string } | null;
type Tai = { readonly status: "dang-tai" } | { readonly status: "loi" } | { readonly status: "xong"; readonly items: readonly BinhLuanGoc[]; readonly nextCursor: string | null };

export function KhoiBinhLuan({
  baiId,
  soBinhLuan,
  onDoiSo,
  onChuaDangNhap,
}: {
  readonly baiId: string;
  readonly soBinhLuan: number;
  /** Báo độ lệch số bình luận của bài: +1 khi gửi, -1 khi xoá một bình luận còn sống. */
  readonly onDoiSo: (delta: number) => void;
  readonly onChuaDangNhap: () => void;
}) {
  const [tai, setTai] = useState<Tai>({ status: "dang-tai" });
  const [lanTai, setLanTai] = useState(0);
  const [dangMo, setDangMo] = useState<DangMo>(null);
  const [dangTaiThem, setDangTaiThem] = useState(false);
  const [loiTaiThem, setLoiTaiThem] = useState(false);
  const [canXoa, setCanXoa] = useState<{ readonly binhLuan: BinhLuan; readonly coTraLoi: boolean } | null>(null);
  const [dangXoa, setDangXoa] = useState(false);
  const [loiXoa, setLoiXoa] = useState(false);
  const tieuDeRef = useRef<HTMLHeadingElement>(null);
  const giuLaiRef = useRef<HTMLButtonElement>(null);
  const [lanDonFocus, setLanDonFocus] = useState(0);

  useEffect(() => {
    let huy = false;
    setTai({ status: "dang-tai" });
    getBinhLuanTrang(baiId).then(
      (trang) => {
        if (!huy) setTai({ status: "xong", items: trang.items, nextCursor: trang.nextCursor });
      },
      (err: unknown) => {
        if (huy) return;
        if (err instanceof ApiError && err.kind === "unauthorized") onChuaDangNhap();
        else setTai({ status: "loi" });
      },
    );
    return () => {
      huy = true;
    };
  }, [baiId, lanTai, onChuaDangNhap]);

  useEffect(() => {
    if (lanDonFocus > 0) tieuDeRef.current?.focus();
  }, [lanDonFocus]);

  // Vào trang bằng `#binh-luan` (bấm thông báo): khối chỉ có mặt sau khi bài tải xong nên trình duyệt không tự cuộn tới; cuộn một lần khi bình luận đã hiện.
  const daCuonTheoHash = useRef(false);
  useEffect(() => {
    if (tai.status !== "xong" || daCuonTheoHash.current) return;
    daCuonTheoHash.current = true;
    if (window.location.hash === "#binh-luan") document.getElementById("binh-luan")?.scrollIntoView?.();
  }, [tai.status]);

  function capNhat(f: (ds: readonly BinhLuanGoc[]) => BinhLuanGoc[]): void {
    setTai((hienTai) => (hienTai.status === "xong" ? { ...hienTai, items: f(hienTai.items) } : hienTai));
  }

  async function guiMoi(noiDung: string): Promise<void> {
    const moi = await taoBinhLuan(baiId, noiDung);
    capNhat((ds) => themBinhLuan(ds, moi));
    onDoiSo(1);
  }

  async function guiTraLoi(chaId: string, noiDung: string): Promise<void> {
    const moi = await taoBinhLuan(baiId, noiDung, chaId);
    capNhat((ds) => themBinhLuan(ds, moi));
    onDoiSo(1);
    setDangMo(null);
  }

  async function luuSua(id: string, noiDung: string): Promise<void> {
    const moi = await suaBinhLuan(id, noiDung);
    capNhat((ds) => thayBinhLuan(ds, moi));
    setDangMo(null);
  }

  async function xoa(): Promise<void> {
    if (canXoa === null || dangXoa) return;
    const { binhLuan } = canXoa;
    setDangXoa(true);
    setLoiXoa(false);
    try {
      await xoaBinhLuan(binhLuan.id);
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") {
        onChuaDangNhap();
        setDangXoa(false);
        return;
      }
      if (!(err instanceof ApiError && err.kind === "not_found")) {
        setLoiXoa(true);
        setDangXoa(false);
        return;
      }
    }
    capNhat((ds) => goBinhLuan(ds, binhLuan.id));
    if (!binhLuan.da_xoa) onDoiSo(-1);
    setCanXoa(null);
    setDangXoa(false);
    setLanDonFocus((n) => n + 1);
  }

  async function xemThem(): Promise<void> {
    if (tai.status !== "xong" || tai.nextCursor === null || dangTaiThem) return;
    setDangTaiThem(true);
    setLoiTaiThem(false);
    try {
      const trang = await getBinhLuanTrang(baiId, tai.nextCursor);
      setTai((hienTai) => {
        if (hienTai.status !== "xong") return hienTai;
        const daCo = new Set(hienTai.items.map((g) => g.id));
        return { status: "xong", items: [...hienTai.items, ...trang.items.filter((g) => !daCo.has(g.id))], nextCursor: trang.nextCursor };
      });
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") onChuaDangNhap();
      else setLoiTaiThem(true);
    } finally {
      setDangTaiThem(false);
    }
  }

  function oTraLoi(chaId: string) {
    if (dangMo?.loai !== "tra-loi" || dangMo.id !== chaId) return null;
    return (
      <div className="mt-2">
        <OVietBinhLuan
          nhan="Viết trả lời"
          nhanGui="Gửi trả lời"
          nhanLoiGui="Chưa gửi được bình luận"
          goiY="Anh/chị trả lời gì?"
          tuFocus
          onGui={(noiDung) => guiTraLoi(chaId, noiDung)}
          onHuy={() => setDangMo(null)}
          onChuaDangNhap={onChuaDangNhap}
        />
      </div>
    );
  }

  function muc(bl: BinhLuan, laTraLoi: boolean) {
    return (
      <BinhLuanMuc
        binhLuan={bl}
        laTraLoi={laTraLoi}
        dangSua={dangMo?.loai === "sua" && dangMo.id === bl.id}
        oTraLoi={oTraLoi(bl.id)}
        oSua={
          <OVietBinhLuan
            nhan="Sửa bình luận"
            nhanGui="Lưu"
            nhanLoiGui="Chưa lưu được bình luận"
            giaTriBanDau={bl.noi_dung ?? ""}
            tuFocus
            onGui={(noiDung) => luuSua(bl.id, noiDung)}
            onHuy={() => setDangMo(null)}
            onChuaDangNhap={onChuaDangNhap}
          />
        }
        onTraLoi={() => setDangMo({ loai: "tra-loi", id: bl.id })}
        onSua={() => setDangMo({ loai: "sua", id: bl.id })}
        onXoa={() => {
          setLoiXoa(false);
          setCanXoa(timBinhLuan(tai.status === "xong" ? tai.items : [], bl.id));
        }}
      />
    );
  }

  const nguoiBiXoa = canXoa?.binhLuan.nguoi_viet?.ho_ten ?? "";
  const cuaMinh = canXoa?.binhLuan.cua_toi === true;
  return (
    <section id="binh-luan" aria-labelledby="binh-luan-tieu-de" className="mt-6 flex scroll-mt-20 flex-col gap-4">
      <h2 id="binh-luan-tieu-de" ref={tieuDeRef} tabIndex={-1} className="m-0 kieu-body-strong text-foreground">
        Bình luận ({soBinhLuan})
      </h2>
      {tai.status === "dang-tai" ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <span className="sr-only">Đang tải bình luận…</span>
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-5 w-2/5" />
          <Skeleton className="h-5 w-3/5" />
        </div>
      ) : null}
      {tai.status === "loi" ? <ErrorState title="Chưa tải được bình luận" message="Kết nối bị gián đoạn. Anh/chị thử lại sau ít phút." onRetry={() => setLanTai((n) => n + 1)} /> : null}
      {tai.status === "xong" ? (
        <>
          <OVietBinhLuan nhan="Viết bình luận" nhanGui="Gửi bình luận" nhanLoiGui="Chưa gửi được bình luận" onGui={guiMoi} onChuaDangNhap={onChuaDangNhap} />
          {tai.items.length === 0 ? (
            <p className="m-0 kieu-body text-text-secondary">Chưa có bình luận. Anh/chị là người đầu tiên?</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-5 p-0">
              {tai.items.map((g) => (
                <li key={g.id} className="flex flex-col gap-4">
                  {muc(g, false)}
                  {g.tra_loi.length === 0 ? null : (
                    <ul className="m-0 ml-6 flex list-none flex-col gap-4 p-0 sm:ml-10">
                      {g.tra_loi.map((r) => (
                        <li key={r.id}>{muc(r, true)}</li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
          {loiTaiThem ? <ErrorState title="Chưa tải thêm được" message="Kết nối bị gián đoạn." onRetry={() => void xemThem()} /> : null}
          {tai.nextCursor !== null && !loiTaiThem ? (
            <div className="flex justify-center">
              <Button variant="secondary" loading={dangTaiThem} loadingText="Đang tải…" onClick={() => void xemThem()}>
                Xem thêm bình luận
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
      <Dialog
        open={canXoa !== null}
        onClose={() => setCanXoa(null)}
        tone="risk"
        title={cuaMinh ? "Xoá bình luận?" : `Xoá bình luận của ${nguoiBiXoa}?`}
        description={
          cuaMinh
            ? `Nội dung bình luận này mất hẳn, không hoàn tác được.${canXoa?.coTraLoi === true ? " Các trả lời bên dưới vẫn giữ." : ""}`
            : `Nội dung bình luận mất hẳn, không hoàn tác được. Hệ thống ghi lại ai xoá và lúc nào.${canXoa?.coTraLoi === true ? " Các trả lời bên dưới vẫn giữ." : ""}`
        }
        cancelLabel="Giữ lại"
        cancelRef={giuLaiRef}
        initialFocusRef={giuLaiRef}
        busy={dangXoa}
        confirm={{ label: "Xoá", onClick: () => void xoa(), loading: dangXoa, loadingText: "Đang xoá…" }}
      >
        {loiXoa ? <InlineAlert tone="danger">Chưa xoá được bình luận. Anh/chị thử lại.</InlineAlert> : null}
      </Dialog>
    </section>
  );
}
