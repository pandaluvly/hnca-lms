"use client";

/**
 * Trình soạn bài viết của mục Tài liệu (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H1–H9): tên bài, phụ đề, thân bài WYSIWYG, tự lưu,
 * giữ nháp trên máy khi mất mạng, kiểm theo quy chuẩn, gửi duyệt (học viên) hoặc đăng (giảng viên, quản trị).
 *
 * Luật chuyển trạng thái nằm ở API; ở đây chỉ chọn chữ nút theo vai và tắt vùng soạn khi bài không sửa được (chờ duyệt, đã gỡ, bài đội).
 * Mọi lần lưu đi qua một hàng đợi (`yeuCauLuu`): không bao giờ có hai lời gọi ghi song song.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type RefObject } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowLeft, Check, Ellipsis, Eye, FileText, Info, LoaderCircle, Pencil, WifiOff, type LucideIcon } from "lucide-react";
import { AnhBia } from "@/components/tai-lieu/AnhBia";
import { BaiMarkdown } from "@/components/tai-lieu/BaiMarkdown";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { ApiError } from "@/lib/api";
import {
  dieuChanGui,
  dieuNhacKhiGui,
  kiemQuyChuan,
  TIEU_DE_TOI_DA,
  TIEU_DE_TOI_THIEU,
  type DongKiem,
} from "@/lib/bai-viet-quy-chuan";
import { docNhap, ghiNhap, khoCucBo, xoaNhapCucBo, type NhapCucBo } from "@/lib/bai-viet-nhap";
import { nhanTrangThaiBai } from "@/lib/bai-cua-toi";
import { cungNgayTheoMuiGio, formatDate, formatTime, GIO_VIET_NAM } from "@/lib/format";
import { KHUNG_TAI_LIEU } from "@/lib/page-width";
import { laGiangVien, laQuanTri } from "@/lib/roles";
import { useShellSession } from "@/lib/shell-session";
import { urlAnhCuaBai } from "@/lib/tai-lieu";
import {
  getBanCuaToi,
  guiBai,
  loiNoiDungTuLoiApi,
  lyDoAnhKhongHopLe,
  suaBai,
  taiAnhLenBai,
  taoNhapBai,
  type BaiCuaToiDetail,
  type TruongBai,
} from "@/lib/tai-lieu-viet";
import { useAsync } from "@/lib/use-async";
import { useCaoPhanTu, useCaoTopbar } from "@/lib/use-cao-topbar";
import { useTuSm } from "@/lib/use-tu-sm";
import { BaiVietEditor, type TayCamEditor } from "./BaiVietEditor";
import { CotQuyChuan, DaiKiemNgan } from "./CotQuyChuan";
import { MenuThaoTac } from "./MenuThaoTac";
import { NganQuyChuan } from "./NganQuyChuan";
import { OAnhBia, type AnhBiaDat, type KetQuaDatAnhBia, type TuyChonDatAnhBia } from "./OAnhBia";
import { ThongBaoNoi, type NoiDungThongBao } from "./ThongBaoNoi";

/** Khoá `sessionStorage` mang câu "Đã gửi duyệt." sang trang Bài của tôi. */
export const KHOA_THONG_BAO_SAU_GUI = "hnca.baiviet.thongbao";

const TRE_TU_LUU_MS = 3000;
const TRE_GHI_MAY_MS = 400;
const TRE_KIEM_MS = 400;
const NHOM_MAC_DINH_HOC_VIEN = "chia-se";

interface GiaTri {
  readonly tieuDe: string;
  readonly phuDe: string;
  readonly nhom: string | null;
  readonly goiY: string;
  readonly markdown: string;
}

function bangNhau(a: GiaTri, b: GiaTri): boolean {
  return a.tieuDe === b.tieuDe && a.phuDe === b.phuDe && a.nhom === b.nhom && a.goiY === b.goiY && a.markdown === b.markdown;
}

/** Giá trị của bản đang soạn theo server: bài đã đăng có bản sửa thì soạn tiếp bản sửa. */
function giaTriTuServer(bai: BaiCuaToiDetail): GiaTri {
  const sua = bai.ban_sua;
  return {
    tieuDe: sua?.tieu_de ?? bai.tieu_de,
    phuDe: (sua === null ? bai.phu_de : sua.phu_de) ?? "",
    nhom: bai.nhom,
    goiY: bai.goi_y_hoi_be_thong ?? "",
    markdown: sua?.noi_dung_md ?? bai.noi_dung_md,
  };
}

function giaTriTuNhap(n: NhapCucBo): GiaTri {
  return { tieuDe: n.tieu_de, phuDe: n.phu_de, nhom: n.nhom, goiY: n.goi_y_hoi_be_thong, markdown: n.noi_dung_md };
}

function nhapTuGiaTri(g: GiaTri): NhapCucBo {
  return { tieu_de: g.tieuDe, phu_de: g.phuDe, noi_dung_md: g.markdown, nhom: g.nhom, goi_y_hoi_be_thong: g.goiY, luc: Date.now() };
}

/** Các trường khác bản đã lưu; học viên sửa bản đã đăng không được gửi `nhom`, `goi_y_hoi_be_thong` (API trả 400). */
function truongDaDoi(gt: GiaTri, daLuu: GiaTri, chiSuaBan: boolean): TruongBai {
  const ra: TruongBai = {};
  const tieuDe = gt.tieuDe.trim();
  if (tieuDe !== daLuu.tieuDe.trim() && Array.from(tieuDe).length >= TIEU_DE_TOI_THIEU) ra.tieu_de = tieuDe;
  if (gt.phuDe.trim() !== daLuu.phuDe.trim()) ra.phu_de = gt.phuDe.trim() === "" ? null : gt.phuDe.trim();
  if (gt.markdown !== daLuu.markdown) ra.noi_dung_md = gt.markdown;
  if (!chiSuaBan) {
    if (gt.nhom !== daLuu.nhom) ra.nhom = gt.nhom;
    if (gt.goiY.trim() !== daLuu.goiY.trim()) ra.goi_y_hoi_be_thong = gt.goiY.trim() === "" ? null : gt.goiY.trim();
  }
  return ra;
}

function useDebounced<T>(giaTri: T, ms: number): T {
  const [v, setV] = useState(giaTri);
  useEffect(() => {
    const hen = window.setTimeout(() => setV(giaTri), ms);
    return () => window.clearTimeout(hen);
  }, [giaTri, ms]);
  return v;
}

type TrangThaiLuu = "yen" | "dang-luu" | "da-luu" | "loi";

interface LoiLuu {
  readonly chu: string;
  readonly chiTiet: readonly string[];
}

/** Câu dự phòng khi API không kèm thông điệp cho `THU_VIEN_QUA_SO_LAN_GUI`. */
const CHU_QUA_SO_LAN_GUI = "Hôm nay anh/chị đã gửi đủ số lần. Mai gửi tiếp nhé.";

/** `VALIDATION_FAILED` kèm danh sách chỗ sai ⇒ liệt kê từng dòng; còn lại dùng câu mặc định. */
function loiTuApi(err: unknown, macDinh: string): LoiLuu {
  const loiNoiDung = loiNoiDungTuLoiApi(err);
  if (loiNoiDung.length > 0) return { chu: "Nội dung bài có chỗ không hợp lệ.", chiTiet: loiNoiDung.map((l) => `Dòng ${l.dong} ${l.mo_ta}.`) };
  if (err instanceof ApiError && err.code === "THU_VIEN_QUA_SO_LAN_GUI") return { chu: err.apiMessage ?? CHU_QUA_SO_LAN_GUI, chiTiet: [] };
  return { chu: macDinh, chiTiet: [] };
}

/**
 * Ô chữ một đoạn của "trang giấy" (tên bài, phụ đề): không viền, cao theo chữ nên tên dài xuống dòng thay vì bị cắt; Enter không
 * xuống dòng.
 */
function OTuGian({ ref, className, value, ...props }: ComponentProps<"textarea"> & { readonly value: string }) {
  const oRef = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const o = oRef.current;
    if (o === null) return;
    o.style.height = "auto";
    o.style.height = `${o.scrollHeight}px`;
  });
  return (
    <textarea
      {...props}
      ref={(o) => {
        oRef.current = o;
        if (typeof ref === "function") ref(o);
        else if (ref) ref.current = o;
      }}
      rows={1}
      value={value}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.preventDefault();
        props.onKeyDown?.(e);
      }}
      className={`block w-full resize-none overflow-hidden border-0 bg-transparent p-0 ${className ?? ""}`}
    />
  );
}

/** "19:42" nếu lưu trong hôm nay (giờ Việt Nam), không thì "19:42, 30/11/2026". */
function gioDaLuu(iso: string): string {
  const gio = formatTime(iso, GIO_VIET_NAM);
  return cungNgayTheoMuiGio(iso, new Date().toISOString(), GIO_VIET_NAM) ? gio : `${gio}, ${formatDate(iso, GIO_VIET_NAM)}`;
}

/** Nút "Thêm" ở đầu trang trình soạn dưới `sm`: menu có "Xem trước" (hoặc "Sửa tiếp") và "Quy chuẩn viết bài". */
function MenuThemDauTrang({
  nutRef,
  nhanXemTruoc,
  onXemTruoc,
  onQuyChuan,
}: {
  readonly nutRef: RefObject<HTMLButtonElement | null>;
  readonly nhanXemTruoc: string;
  readonly onXemTruoc: () => void;
  readonly onQuyChuan: () => void;
}) {
  return (
    <MenuThaoTac
      nutRef={nutRef}
      nhanNut="Thêm thao tác"
      nhanMenu="Thao tác"
      bieuTuongNut={<Ellipsis aria-hidden="true" strokeWidth={1.8} className="size-5" />}
      lopBeRongMenu="min-w-56"
      muc={[
        { nhan: nhanXemTruoc, icon: nhanXemTruoc === "Sửa tiếp" ? Pencil : Eye, onChon: onXemTruoc },
        { nhan: "Quy chuẩn viết bài", icon: FileText, onChon: onQuyChuan },
      ]}
    />
  );
}

function TrangSoan({ khoiTao, treTuLuuMs }: { readonly khoiTao: BaiCuaToiDetail | null; readonly treTuLuuMs: number }) {
  const router = useRouter();
  const { me } = useShellSession();
  const laStaff = me !== null && (laQuanTri(me.roles) || laGiangVien(me.roles));
  const chiSuaBan = !laStaff && khoiTao?.trang_thai === "da_dang";
  const khongSuaDuoc = khoiTao !== null && (khoiTao.trang_thai === "cho_duyet" || khoiTao.trang_thai === "go");

  const kho = useMemo(() => khoCucBo(), []);
  const [khoiDau] = useState(() => {
    const server: GiaTri =
      khoiTao === null
        ? { tieuDe: "", phuDe: "", nhom: laStaff ? null : NHOM_MAC_DINH_HOC_VIEN, goiY: "", markdown: "" }
        : giaTriTuServer(khoiTao);
    const nhap = docNhap(kho, khoiTao?.id ?? null);
    const moiHon = nhap !== null && (khoiTao === null || nhap.luc > Date.parse(khoiTao.sua_luc));
    if (nhap !== null && !moiHon) xoaNhapCucBo(kho, khoiTao?.id ?? null);
    return { server, giaTri: moiHon && !khongSuaDuoc ? giaTriTuNhap(nhap) : server, khoiPhuc: moiHon && !khongSuaDuoc };
  });

  const [giaTri, setGiaTriState] = useState<GiaTri>(khoiDau.giaTri);
  const giaTriRef = useRef(khoiDau.giaTri);
  const daLuuRef = useRef<GiaTri>(khoiTao === null ? { tieuDe: "", phuDe: "", nhom: null, goiY: "", markdown: "" } : khoiDau.server);
  const [daLuuSnap, setDaLuuSnap] = useState<GiaTri>(daLuuRef.current);
  const idRef = useRef<string | null>(khoiTao?.id ?? null);
  const [phienBan, setPhienBan] = useState(khoiDau.khoiPhuc ? 1 : 0);

  const [trangThaiLuu, setTrangThaiLuu] = useState<TrangThaiLuu>("yen");
  const [daLuuLuc, setDaLuuLuc] = useState<string | null>(khoiTao?.sua_luc ?? null);
  const [loiLuu, setLoiLuu] = useState<LoiLuu | null>(null);
  const [trucTuyen, setTrucTuyen] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  const trucTuyenRef = useRef(trucTuyen);

  const [xemTruoc, setXemTruoc] = useState(false);
  const [moQuyChuan, setMoQuyChuan] = useState(false);
  const nutQuyChuan = useRef<HTMLButtonElement>(null);
  const [daBamGui, setDaBamGui] = useState(false);
  const [dangGui, setDangGui] = useState(false);
  const [loiGui, setLoiGui] = useState<LoiLuu | null>(null);
  const [dieuNhac, setDieuNhac] = useState<readonly DongKiem[] | null>(null);
  const [thongBao, setThongBao] = useState<NoiDungThongBao | null>(null);
  const [loiAnh, setLoiAnh] = useState<string | null>(null);
  const [dangTaiAnh, setDangTaiAnh] = useState(false);
  const [anhBia, setAnhBia] = useState<AnhBiaDat | null>(khoiTao?.anh_bia ?? null);
  const anhRef = useRef<{ id: string; url: string }[]>(khoiTao?.anh ?? []);
  const [anhDaTai, setAnhDaTai] = useState<{ id: string; url: string }[]>(anhRef.current);
  const editorRef = useRef<TayCamEditor>(null);
  const oTieuDeRef = useRef<HTMLTextAreaElement>(null);
  const [noiThanhCongCu, setNoiThanhCongCu] = useState<HTMLDivElement | null>(null);
  const tuSm = useTuSm();
  const caoTopbar = useCaoTopbar();
  const [dauSoan, setDauSoan] = useState<HTMLDivElement | null>(null);
  const caoDauSoan = useCaoPhanTu(dauSoan);

  const datGiaTri = useCallback((rieng: Partial<GiaTri>) => {
    giaTriRef.current = { ...giaTriRef.current, ...rieng };
    setGiaTriState(giaTriRef.current);
    setPhienBan((v) => v + 1);
  }, []);

  // --- Lưu: một hàng đợi duy nhất ----------------------------------------------------------------
  const chuoiRef = useRef<Promise<unknown>>(Promise.resolve());

  const thucHienLuu = useCallback(async (): Promise<boolean> => {
    const gt = giaTriRef.current;
    const daLuu = daLuuRef.current;
    const idHienTai = idRef.current;
    if (bangNhau(gt, daLuu) && idHienTai !== null) return true;
    const tieuDe = gt.tieuDe.trim();
    if (idHienTai === null && Array.from(tieuDe).length < TIEU_DE_TOI_THIEU) return false;
    const truong = idHienTai === null ? null : truongDaDoi(gt, daLuu, chiSuaBan);
    if (truong !== null && Object.keys(truong).length === 0) {
      daLuuRef.current = gt;
      setDaLuuSnap(gt);
      return true;
    }
    setTrangThaiLuu("dang-luu");
    setLoiLuu(null);
    try {
      if (idHienTai === null) {
        const bai = await taoNhapBai({
          tieu_de: tieuDe,
          phu_de: gt.phuDe.trim() === "" ? null : gt.phuDe.trim(),
          nhom: gt.nhom,
          noi_dung_md: gt.markdown,
          goi_y_hoi_be_thong: gt.goiY.trim() === "" ? null : gt.goiY.trim(),
        });
        idRef.current = bai.id;
        // Chữ gõ trong lúc POST đang chờ chưa lên server: chép sang khoá của bài TRƯỚC khi xoá khoá `moi`.
        const hienTai = giaTriRef.current;
        if (!bangNhau(hienTai, gt)) ghiNhap(kho, bai.id, nhapTuGiaTri(hienTai));
        xoaNhapCucBo(kho, null);
        // `history.replaceState` (Next đồng bộ với router) thay vì `router.replace`: đổi tuyến sẽ dựng lại trang và làm mất con trỏ đang gõ.
        window.history.replaceState(window.history.state, "", `/tai-lieu/viet/${encodeURIComponent(bai.id)}`);
      } else {
        await suaBai(idHienTai, truong ?? {});
      }
      daLuuRef.current = gt;
      setDaLuuSnap(gt);
      setDaLuuLuc(new Date().toISOString());
      setTrangThaiLuu("da-luu");
      if (bangNhau(giaTriRef.current, gt)) xoaNhapCucBo(kho, idRef.current);
      // Bài vừa tạo mà chữ đã đổi trong lúc chờ: xếp ngay lần PATCH mang bản hiện tại.
      else if (idHienTai === null && trucTuyenRef.current) void luuRef.current();
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") {
        router.replace("/dang-nhap");
        return false;
      }
      setTrangThaiLuu("loi");
      setLoiLuu(loiTuApi(err, "Chưa lưu được."));
      return false;
    }
  }, [chiSuaBan, kho, router]);

  const xepHang = useCallback(<T,>(viec: () => Promise<T>): Promise<T> => {
    const p = chuoiRef.current.then(viec);
    chuoiRef.current = p.catch(() => undefined);
    return p;
  }, []);

  const yeuCauLuu = useCallback((): Promise<boolean> => xepHang(thucHienLuu), [xepHang, thucHienLuu]);
  const luuRef = useRef(yeuCauLuu);
  luuRef.current = yeuCauLuu;

  const chuaLuu = !bangNhau(giaTri, daLuuSnap);

  // Tự lưu 3 giây sau lần gõ cuối.
  useEffect(() => {
    if (phienBan === 0 || khongSuaDuoc) return;
    const hen = window.setTimeout(() => {
      if (trucTuyenRef.current) void luuRef.current();
    }, treTuLuuMs);
    return () => window.clearTimeout(hen);
  }, [phienBan, treTuLuuMs, khongSuaDuoc]);

  // Giữ bản chưa lưu trên máy.
  const ghiMay = useCallback(() => {
    if (bangNhau(giaTriRef.current, daLuuRef.current)) return;
    ghiNhap(kho, idRef.current, nhapTuGiaTri(giaTriRef.current));
  }, [kho]);
  useEffect(() => {
    if (phienBan === 0) return;
    // Mất mạng thì ghi ngay: không có lần lưu lên server nào sẽ đỡ bản này.
    const hen = window.setTimeout(ghiMay, trucTuyenRef.current ? TRE_GHI_MAY_MS : 0);
    return () => window.clearTimeout(hen);
  }, [phienBan, ghiMay]);

  useEffect(() => {
    const dongTrang = () => ghiMay();
    window.addEventListener("pagehide", dongTrang);
    return () => window.removeEventListener("pagehide", dongTrang);
  }, [ghiMay]);

  useEffect(() => {
    const mat = () => {
      ghiMay();
      trucTuyenRef.current = false;
      setTrucTuyen(false);
    };
    const co = () => {
      trucTuyenRef.current = true;
      setTrucTuyen(true);
      if (!bangNhau(giaTriRef.current, daLuuRef.current)) void luuRef.current();
    };
    window.addEventListener("offline", mat);
    window.addEventListener("online", co);
    return () => {
      window.removeEventListener("offline", mat);
      window.removeEventListener("online", co);
    };
  }, [ghiMay]);

  // Bản khôi phục từ máy (mới hơn server) tự lưu lên khi có mạng: đã được đặt lịch bởi `phienBan` khởi đầu.

  // --- Kiểm quy chuẩn ----------------------------------------------------------------------------
  const tieuDeKiem = useDebounced(giaTri.tieuDe, TRE_KIEM_MS);
  const markdownKiem = useDebounced(giaTri.markdown, TRE_KIEM_MS);
  const dongKiem = useMemo(() => kiemQuyChuan(tieuDeKiem, markdownKiem), [tieuDeKiem, markdownKiem]);

  // --- Ảnh ---------------------------------------------------------------------------------------
  const layUrlAnh = useCallback((src: string) => urlAnhCuaBai(src, anhRef.current), []);

  const taiAnh = useCallback(
    async (tep: File) => {
      const lyDo = lyDoAnhKhongHopLe(tep);
      if (lyDo !== null) {
        setLoiAnh(lyDo);
        return;
      }
      if (!trucTuyenRef.current) {
        setLoiAnh("Đang mất mạng nên chưa tải ảnh lên được.");
        return;
      }
      setLoiAnh(null);
      setDangTaiAnh(true);
      try {
        if (idRef.current === null) await luuRef.current();
        const id = idRef.current;
        if (id === null) {
          setLoiAnh(`Cần tên bài từ ${TIEU_DE_TOI_THIEU} ký tự để tải ảnh lên.`);
          return;
        }
        const anh = await taiAnhLenBai(id, tep);
        anhRef.current = [...anhRef.current.filter((a) => a.id !== anh.id), anh];
        setAnhDaTai(anhRef.current);
        editorRef.current?.chenAnh(anh);
      } catch (err) {
        if (err instanceof ApiError && err.kind === "unauthorized") router.replace("/dang-nhap");
        else if (err instanceof ApiError && err.kind === "server" && err.status >= 400 && err.status < 500) setLoiAnh("Ảnh không hợp lệ. Chỉ nhận JPG, PNG, WEBP, GIF, tối đa 5 MB.");
        else setLoiAnh("Chưa tải được ảnh. Anh/chị thử lại.");
      } finally {
        setDangTaiAnh(false);
      }
    },
    [router],
  );

  // Ảnh bìa không nằm trong `GiaTri` và không đi theo tự lưu: mỗi lần đặt hoặc bỏ là một PATCH riêng, xếp cùng hàng đợi với tự lưu.
  const datAnhBia = useCallback(
    async (tep: File, tuy: TuyChonDatAnhBia): Promise<KetQuaDatAnhBia> => {
      try {
        if (idRef.current === null) await luuRef.current();
        const id = idRef.current;
        if (id === null) return { loai: "chua-du-dieu-kien", chu: `Cần tên bài từ ${TIEU_DE_TOI_THIEU} ký tự để tải ảnh lên.` };
        const moi = await taiAnhLenBai(id, tep, tuy);
        const huy = () => new DOMException("Đã huỷ tải ảnh bìa.", "AbortError");
        if (tuy.signal.aborted) throw huy();
        // Hàng đợi có thể đang chờ tự lưu: kiểm Huỷ lần nữa ngay trước khi gửi PATCH.
        const bai = await xepHang(() => {
          if (tuy.signal.aborted) throw huy();
          return suaBai(id, { anh_bia_id: moi.id });
        });
        const anh = bai.anh_bia ?? moi;
        setAnhBia(anh);
        return { loai: "xong", anh };
      } catch (err) {
        if (err instanceof ApiError && err.kind === "unauthorized") router.replace("/dang-nhap");
        throw err;
      }
    },
    [router, xepHang],
  );

  const boAnhBia = useCallback(async () => {
    const id = idRef.current;
    if (id !== null) {
      try {
        await xepHang(() => suaBai(id, { anh_bia_id: null }));
      } catch (err) {
        if (err instanceof ApiError && err.kind === "unauthorized") router.replace("/dang-nhap");
        throw err;
      }
    }
    setAnhBia(null);
  }, [router, xepHang]);

  // --- Gửi ---------------------------------------------------------------------------------------
  const bamGuiRef = useRef<() => Promise<void>>(async () => {});
  const guiThat = useCallback(async () => {
    const id = idRef.current;
    if (id === null) return;
    setDangGui(true);
    setLoiGui(null);
    try {
      const bai = await guiBai(id);
      xoaNhapCucBo(kho, id);
      if (laStaff) {
        router.push(`/tai-lieu/${encodeURIComponent(bai.slug)}`);
      } else {
        try {
          window.sessionStorage.setItem(KHOA_THONG_BAO_SAU_GUI, "Đã gửi duyệt.");
        } catch {
          // Không có sessionStorage thì chỉ mất câu thông báo.
        }
        router.push("/tai-lieu/cua-toi");
      }
    } catch (err) {
      setDieuNhac(null);
      if (err instanceof ApiError && err.kind === "unauthorized") {
        router.replace("/dang-nhap");
      } else if (loiNoiDungTuLoiApi(err).length > 0) {
        setLoiGui(loiTuApi(err, "Chưa gửi được."));
      } else if (err instanceof ApiError && err.code === "THU_VIEN_QUA_SO_LAN_GUI") {
        setLoiGui(loiTuApi(err, "Chưa gửi được."));
      } else if (err instanceof ApiError && err.kind === "server" && err.status >= 400 && err.status < 500) {
        setLoiGui({ chu: err.status === 409 ? "Bài vừa đổi trạng thái. Tải lại trang rồi thử lại." : "Chưa gửi được bài này.", chiTiet: [] });
      } else {
        // Thử lại đi lại luồng Gửi đầy đủ: lưu nốt, kiểm chặn, hộp nhắc, rồi mới gửi.
        setThongBao({ kieu: "loi", chu: "Chưa gửi được. Kết nối bị gián đoạn.", thuLai: () => { setThongBao(null); void bamGuiRef.current(); } });
      }
    } finally {
      setDangGui(false);
    }
  }, [kho, laStaff, router]);

  const bamGui = useCallback(async () => {
    setDaBamGui(true);
    setLoiGui(null);
    setDangGui(true);
    const daLuu = await luuRef.current();
    setDangGui(false);
    if (!daLuu && idRef.current === null) {
      oTieuDeRef.current?.focus();
      return;
    }
    if (!daLuu) return;
    const gt = giaTriRef.current;
    const dong = kiemQuyChuan(gt.tieuDe, gt.markdown);
    if (Array.from(gt.tieuDe.trim()).length < TIEU_DE_TOI_THIEU) {
      oTieuDeRef.current?.focus();
      return;
    }
    if (gt.nhom === null) {
      document.getElementById("viet-nhom")?.focus();
      return;
    }
    if (dieuChanGui(dong).some((d) => d.id === "anh")) {
      editorRef.current?.focusAnhThieu();
      return;
    }
    const nhac = dieuNhacKhiGui(dong);
    if (nhac.length > 0) {
      setDieuNhac(nhac);
      return;
    }
    await guiThat();
  }, [guiThat]);
  bamGuiRef.current = bamGui;

  const xong = useCallback(async () => {
    setDangGui(true);
    const ok = await luuRef.current();
    setDangGui(false);
    if (!ok) return;
    xoaNhapCucBo(kho, idRef.current);
    router.push(laStaff && khoiTao !== null ? `/tai-lieu/${encodeURIComponent(khoiTao.slug)}` : "/tai-lieu/cua-toi");
  }, [kho, khoiTao, laStaff, router]);

  // --- Hiển thị ----------------------------------------------------------------------------------
  const tieuDeDo = Array.from(giaTri.tieuDe.trim()).length;
  const loiTieuDe = daBamGui && tieuDeDo < TIEU_DE_TOI_THIEU ? `Tên bài cần từ ${TIEU_DE_TOI_THIEU} ký tự.` : null;
  const loiNhom = daBamGui && giaTri.nhom === null ? "Chọn nhóm cho bài trước khi gửi." : null;
  const nhanGui = laStaff ? "Đăng" : "Gửi duyệt";

  let trangThaiHien: { readonly chu: string; readonly Icon: LucideIcon } | null = null;
  if (chuaLuu && !trucTuyen) trangThaiHien = { chu: "Chưa lưu · chờ có mạng", Icon: WifiOff };
  else if (tieuDeDo < TIEU_DE_TOI_THIEU && (idRef.current === null || chuaLuu)) trangThaiHien = { chu: `Cần tên bài từ ${TIEU_DE_TOI_THIEU} ký tự để lưu`, Icon: Info };
  else if (trangThaiLuu === "dang-luu") trangThaiHien = { chu: "Đang lưu…", Icon: LoaderCircle };
  else if (trangThaiLuu === "loi") trangThaiHien = { chu: "Chưa lưu được", Icon: AlertCircle };
  else if (daLuuLuc !== null && !chuaLuu) trangThaiHien = { chu: `Đã lưu lúc ${gioDaLuu(daLuuLuc)}`, Icon: Check };

  // Màn rộng: một dòng. Dưới `sm` cột chữ hẹp: tối đa hai dòng, không cắt chữ giữa chừng.
  const daiTrangThai = khongSuaDuoc ? null : (
    <div className="flex min-w-0 items-center gap-x-2">
      <p
        role="status"
        aria-live="polite"
        className={`m-0 flex min-w-0 gap-1 kieu-caption text-text-secondary ${tuSm ? "items-center whitespace-nowrap" : "items-start"}`}
      >
        {trangThaiHien === null ? null : (
          <>
            <trangThaiHien.Icon aria-hidden="true" strokeWidth={1.8} className={`size-3.5 shrink-0 ${tuSm ? "" : "mt-0.5"}`} />
            <span className={tuSm ? "truncate" : "line-clamp-2"}>{trangThaiHien.chu}</span>
          </>
        )}
      </p>
      {trangThaiLuu === "loi" && trucTuyen ? (
        <Button variant="ghost" onClick={() => void yeuCauLuu()}>Thử lại</Button>
      ) : null}
    </div>
  );

  const hienXemTruoc = xemTruoc || khongSuaDuoc;
  const soDieuNhac = dieuNhac?.length ?? 0;
  const nhanBai = nhanTrangThaiBai({ trang_thai: khoiTao?.trang_thai ?? "nhap", co_ban_sua: khoiTao?.co_ban_sua ?? false }).label;
  const nhanXemTruoc = xemTruoc ? "Sửa tiếp" : "Xem trước";
  const IconXemTruoc = xemTruoc ? Pencil : Eye;

  const nutGui = khongSuaDuoc ? null : khoiTao?.trang_thai === "da_dang" ? (
    <Button variant="primary" size={tuSm ? "md" : "sm"} loading={dangGui} loadingText="Đang lưu…" onClick={() => void xong()}>Xong</Button>
  ) : (
    <Button variant="primary" size={tuSm ? "md" : "sm"} loading={dangGui} loadingText="Đang gửi…" disabled={!trucTuyen} onClick={() => void bamGui()}>
      {nhanGui}
    </Button>
  );

  const dauTrangRong = (
    <div className="flex items-center gap-3 py-2">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 lg:flex-row lg:items-center lg:gap-3">
        <nav aria-label="Vị trí trang">
          <ol className="m-0 flex list-none items-center gap-2 p-0 kieu-body-admin">
            <li>
              <Link href="/tai-lieu/cua-toi" className="text-primary no-underline hover:underline">Bài của tôi</Link>
            </li>
            <li aria-hidden="true" className="text-text-secondary">/</li>
            <li aria-current="page" className="font-semibold text-foreground">{nhanBai}</li>
          </ol>
        </nav>
        {daiTrangThai}
      </div>
      {khongSuaDuoc ? null : (
        <>
          <Button ref={nutQuyChuan} variant="ghost" aria-haspopup="dialog" onClick={() => setMoQuyChuan(true)}>
            <FileText aria-hidden="true" strokeWidth={1.8} />
            <span>{"Quy chuẩn "}<span className="max-lg:sr-only">viết bài</span></span>
          </Button>
          <Button variant="secondary" aria-pressed={xemTruoc} onClick={() => setXemTruoc((v) => !v)}>
            <IconXemTruoc aria-hidden="true" strokeWidth={1.8} />
            {nhanXemTruoc}
          </Button>
          {nutGui}
        </>
      )}
    </div>
  );

  const dauTrangHep = (
    <div className="flex items-center gap-1 py-2">
      <Link
        href="/tai-lieu/cua-toi"
        aria-label="Bài của tôi"
        className="-ml-3 inline-flex size-11 shrink-0 items-center justify-center rounded-[var(--radius)] text-foreground hover:bg-accent"
      >
        <ArrowLeft aria-hidden="true" strokeWidth={1.8} className="size-5" />
      </Link>
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="m-0 truncate kieu-body-admin font-semibold text-foreground">{nhanBai}</p>
        {daiTrangThai}
      </div>
      {khongSuaDuoc ? null : (
        <>
          <MenuThemDauTrang
            nutRef={nutQuyChuan}
            nhanXemTruoc={nhanXemTruoc}
            onXemTruoc={() => setXemTruoc((v) => !v)}
            onQuyChuan={() => setMoQuyChuan(true)}
          />
          {nutGui}
        </>
      )}
    </div>
  );

  return (
    <div className="flex flex-col max-sm:pb-14" style={{ "--hnca-topbar-cao": `${caoTopbar}px`, "--hnca-dau-soan-cao": `${caoDauSoan}px` } as CSSProperties}>
      <div
        ref={setDauSoan}
        data-dau-soan=""
        className="sticky top-[var(--hnca-topbar-cao)] z-[var(--z-sticky)] -mx-4 border-b border-border bg-card sm:-mx-6 lg:-mx-8 xl:-mx-10"
      >
        <div className="px-4 sm:px-6 lg:px-8 xl:px-10">{tuSm ? dauTrangRong : dauTrangHep}</div>
        {!trucTuyen ? (
          <div role="status" className="flex items-center gap-2 bg-warning-fill px-4 py-2 text-warning-ink sm:px-6 lg:px-8 xl:px-10">
            <WifiOff aria-hidden="true" strokeWidth={1.8} className="size-4 shrink-0" />
            <p className="m-0 kieu-body-admin">Mất mạng. Chữ anh/chị gõ vẫn giữ trên máy này và tự lưu khi có mạng lại. Tạm thời chưa gửi duyệt được.</p>
          </div>
        ) : null}
        {tuSm && !khongSuaDuoc ? (
          <div ref={setNoiThanhCongCu} hidden={hienXemTruoc} className="border-t border-border px-4 py-1 sm:px-6 lg:px-8 xl:px-10" />
        ) : null}
      </div>

      <div className={`${KHUNG_TAI_LIEU} flex w-full flex-col gap-4 pt-4 sm:pt-6`}>
        {khongSuaDuoc ? (
          <InlineAlert tone="info" title={khoiTao?.trang_thai === "go" ? "Bài đã gỡ" : "Bài đang chờ duyệt"}>
            {khoiTao?.trang_thai === "go" ? (khoiTao.ly_do_go ?? "Bài này đã được gỡ khỏi mục Tài liệu.") : "Bài chưa sửa được trong lúc chờ duyệt. Có kết quả, anh/chị thấy ở Bài của tôi."}
          </InlineAlert>
        ) : null}
        {loiLuu !== null ? (
          <InlineAlert tone="danger" title={loiLuu.chu}>
            {loiLuu.chiTiet.length === 0 ? null : <ul className="m-0 list-disc pl-5">{loiLuu.chiTiet.map((c) => <li key={c}>{c}</li>)}</ul>}
          </InlineAlert>
        ) : null}
        {loiGui !== null ? (
          <InlineAlert tone="danger" title={loiGui.chu}>
            {loiGui.chiTiet.length === 0 ? null : <ul className="m-0 list-disc pl-5">{loiGui.chiTiet.map((c) => <li key={c}>{c}</li>)}</ul>}
          </InlineAlert>
        ) : null}
        {daBamGui && dieuChanGui(dongKiem).some((d) => d.id === "anh") ? (
          <InlineAlert tone="danger" title="Còn ảnh chưa có chú thích">Viết chú thích ngay dưới ảnh rồi gửi lại.</InlineAlert>
        ) : null}

        {khongSuaDuoc ? null : <DaiKiemNgan dong={dongKiem} />}

        <div className="grid gap-8 xl:grid-cols-[minmax(0,var(--size-content-text))_var(--hnca-cot-phu)] xl:justify-center">
          <div className="flex min-w-0 flex-col gap-3">
            {hienXemTruoc ? null : (
              <>
                <h1 className="sr-only">{khoiTao === null ? "Viết bài mới" : "Sửa bài"}</h1>
                <div className="mb-2">
                  <OAnhBia anh={anhBia} khoa={chiSuaBan} trucTuyen={trucTuyen} taiLen={datAnhBia} bo={boAnhBia} />
                </div>
                <OTuGian
                  ref={oTieuDeRef}
                  aria-label="Tên bài"
                  placeholder="Tên bài"
                  value={giaTri.tieuDe}
                  maxLength={TIEU_DE_TOI_DA}
                  aria-invalid={loiTieuDe === null ? undefined : true}
                  aria-describedby={loiTieuDe === null ? undefined : "viet-loi-tieu-de"}
                  onChange={(e) => datGiaTri({ tieuDe: e.target.value.replace(/\n/g, " ") })}
                  className="kieu-headline text-foreground placeholder:text-text-tertiary"
                />
                {loiTieuDe === null ? null : <p id="viet-loi-tieu-de" className="m-0 kieu-body-admin text-danger-ink">{loiTieuDe}</p>}
                <OTuGian
                  aria-label="Phụ đề (không bắt buộc)"
                  placeholder="Phụ đề: một câu nói bài giúp ai làm gì (không bắt buộc)"
                  value={giaTri.phuDe}
                  maxLength={300}
                  onChange={(e) => datGiaTri({ phuDe: e.target.value.replace(/\n/g, " ") })}
                  className="kieu-body text-text-secondary placeholder:text-text-tertiary"
                />
                <hr className="m-0 mt-2 border-0 border-t border-border-separator" />
              </>
            )}
            {hienXemTruoc ? (
              <article data-slot="xem-truoc" className="flex min-w-0 flex-col">
                {anhBia === null ? null : <AnhBia url={anhBia.url} tieuDe={giaTri.tieuDe} nhom={giaTri.nhom} className="mb-5 rounded-[var(--radius-lg)]" />}
                <h1 className="m-0 kieu-reading-title text-foreground">{giaTri.tieuDe.trim() === "" ? "Chưa có tên bài" : giaTri.tieuDe}</h1>
                {giaTri.phuDe.trim() === "" ? null : <p className="mt-3 kieu-body text-text-secondary">{giaTri.phuDe}</p>}
                <div className="mt-5">
                  <BaiMarkdown markdown={giaTri.markdown} anh={anhDaTai} />
                </div>
              </article>
            ) : null}
            {khongSuaDuoc ? null : (
              <div hidden={hienXemTruoc}>
                <BaiVietEditor
                  ref={editorRef}
                  noiThanhCongCu={noiThanhCongCu}
                  markdownBanDau={khoiDau.giaTri.markdown}
                  chiDoc={xemTruoc || dangGui}
                  layUrlAnh={layUrlAnh}
                  onDoiMarkdown={(markdown) => datGiaTri({ markdown })}
                  onChonAnh={(tep) => void taiAnh(tep)}
                />
                {dangTaiAnh ? <p role="status" className="mt-2 kieu-body-admin text-text-secondary">Đang tải ảnh lên…</p> : null}
                {loiAnh === null ? null : <p role="alert" className="mt-2 kieu-body-admin text-danger-ink">{loiAnh}</p>}
              </div>
            )}
          </div>
          {khongSuaDuoc ? null : (
            <CotQuyChuan
              nhom={giaTri.nhom}
              onNhom={(nhom) => datGiaTri({ nhom })}
              nhomKhoa={chiSuaBan}
              loiNhom={loiNhom}
              goiY={giaTri.goiY}
              onGoiY={(goiY) => datGiaTri({ goiY })}
              goiYKhoa={chiSuaBan}
              dong={dongKiem}
              laStaff={laStaff}
              chiSua={chiSuaBan}
            />
          )}
        </div>
      </div>

      <Dialog
        open={dieuNhac !== null}
        onClose={() => setDieuNhac(null)}
        title={`Gửi khi còn ${soDieuNhac} điều cần xem?`}
        description="Những điều dưới đây không chặn việc gửi. Anh/chị có thể gửi luôn hoặc sửa tiếp."
        cancelLabel="Sửa tiếp"
        busy={dangGui}
        confirm={{ label: "Vẫn gửi", onClick: () => void guiThat(), loading: dangGui, loadingText: "Đang gửi…" }}
      >
        <ul className="m-0 flex list-disc flex-col gap-2 pl-5 kieu-body-admin text-foreground">
          {(dieuNhac ?? []).map((d) => <li key={d.id}>{d.chu}</li>)}
        </ul>
      </Dialog>
      <NganQuyChuan open={moQuyChuan} onClose={() => setMoQuyChuan(false)} nutMo={nutQuyChuan} />
      <ThongBaoNoi thongBao={thongBao} onDong={() => setThongBao(null)} />
    </div>
  );
}

function BaiDoi() {
  return (
    <div className={`${KHUNG_TAI_LIEU} flex flex-col gap-4 pt-4`}>
      <Card className="max-w-[var(--size-content-text)] p-5">
        <p className="m-0 kieu-body-strong text-foreground">Bài của đội do kho tài liệu quản lý, không sửa ở đây.</p>
        <Link href="/tai-lieu/cua-toi" className="mt-3 inline-flex min-h-11 items-center kieu-body-admin text-primary no-underline hover:underline">Về Bài của tôi</Link>
      </Card>
    </div>
  );
}

/**
 * `idBanDau` có ⇒ nạp bài từ `GET …/ban-cua-toi` rồi mới dựng trình soạn; không có ⇒ bài mới.
 * `treTuLuuMs` chỉ để test rút ngắn khoảng chờ tự lưu.
 */
export function TrinhSoanBai({ idBanDau, treTuLuuMs = TRE_TU_LUU_MS }: { readonly idBanDau: string | null; readonly treTuLuuMs?: number }) {
  const router = useRouter();
  const tai = useAsync(`bai-viet-soan:${idBanDau ?? "moi"}`, () => (idBanDau === null ? Promise.resolve(null) : getBanCuaToi(idBanDau)));

  useEffect(() => {
    if (tai.status === "error" && tai.unauthorized) router.replace("/dang-nhap");
  }, [tai, router]);

  if (tai.status === "loading") {
    return (
      <div className={`${KHUNG_TAI_LIEU} pt-4`}>
        <LoadingState />
      </div>
    );
  }
  if (tai.status === "error") {
    return (
      <div className={`${KHUNG_TAI_LIEU} flex flex-col gap-3 pt-4`}>
        {tai.forbidden ? (
          <Card className="max-w-[var(--size-content-text)] p-5">
            <p className="m-0 kieu-body-strong text-foreground">Mục Tài liệu dành cho học viên đã ghi danh.</p>
            <p className="mt-2 kieu-body text-text-secondary">Anh/chị ghi danh một khoá để viết bài.</p>
          </Card>
        ) : (
          <ErrorState title="Chưa tải được bài" message="Kết nối bị gián đoạn hoặc bài không còn. Anh/chị thử lại sau ít phút." onRetry={tai.reload} />
        )}
      </div>
    );
  }
  if (tai.data !== null && tai.data.la_bai_doi) return <BaiDoi />;
  return <TrangSoan key={idBanDau ?? "moi"} khoiTao={tai.data} treTuLuuMs={treTuLuuMs} />;
}
