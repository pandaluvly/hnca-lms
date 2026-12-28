"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Checkbox, Radio, RadioGroup } from "@/components/ui/choice";
import { Dialog } from "@/components/ui/dialog";
import { Dropdown } from "@/components/ui/dropdown";
import { Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, assignZoomIntervals, getDiemDanhBoard, overrideAttendance, unassignZoomIntervals } from "@/lib/api";
import { cungNgayTheoMuiGio, formatMinutes, formatSessionDay, formatTime } from "@/lib/format";
import type { DiemDanhBoard, DiemDanhHocVien } from "@/lib/schemas";
import { diemDanhBadge, diemDanhBuoiBadge } from "@/lib/status";
import { useAsync } from "@/lib/use-async";

/** Số dòng hiện trước khi bấm "Xem cả …". */
const SO_HOC_VIEN_HIEN = 4;
const SO_KHOANG_HIEN = 3;
/** Nhịp tải lại khi buổi đang được tính lại (`attendance_status = 'pending'`). */
const NHIP_TAI_LAI_MS = 15_000;

type LuaChon = "present" | "late" | "absent" | "excused" | "tra_ve";
const LUA_CHON: ReadonlyArray<{ value: Exclude<LuaChon, "tra_ve">; label: string }> = [
  { value: "present", label: "Có mặt" },
  { value: "late", label: "Muộn" },
  { value: "absent", label: "Vắng" },
  { value: "excused", label: "Có phép" },
];

interface KetQua {
  tone: "success" | "danger";
  text: string;
}

/** Thao tác vừa làm trong phiên trang làm buổi chuyển sang `pending`; chỉ nằm ở client, mất khi tải lại trang. */
interface ThaoTacNho {
  loai: "gan" | "bo_gan" | "tra_ve" | "tinh_lai";
  enrollmentId: string;
  hoTen: string;
  soKhoang: number;
}

/** Câu ngữ cảnh của alert "Đang tính lại" (Figma 248:74). */
function cauNguCanh(t: ThaoTacNho): string {
  switch (t.loai) {
    case "gan":
      return `Vừa gán ${t.soKhoang} khoảng cho ${t.hoTen}`;
    case "bo_gan":
      return `Vừa bỏ gán khoảng của ${t.hoTen}`;
    case "tra_ve":
      return `Vừa trả ${t.hoTen} về theo Zoom`;
    case "tinh_lai":
      return "Vừa đưa buổi về tính lại theo Zoom";
  }
}

type TrangThaiHienThi = NonNullable<DiemDanhHocVien["status"]>;

/**
 * Câu thân thẻ của buổi chưa kết thúc (Figma 248:943): chỉ một câu, nói khi nào có điểm danh. Giờ và ngày theo múi giờ lớp;
 * cùng ngày với lúc xem thì "hôm nay", khác ngày thì ngày của buổi học ("T6, 30/10", thêm năm khi khác năm).
 */
function cauChuaKetThuc(buoi: DiemDanhBoard["buoi"], tz: string, now: Date): string {
  const gio = formatTime(buoi.ket_thuc_luc, tz);
  const ngay = cungNgayTheoMuiGio(buoi.ket_thuc_luc, now.toISOString(), tz) ? " hôm nay" : `, ${formatSessionDay(buoi.ket_thuc_luc, tz, now)}`;
  return buoi.hoc_qua_zoom
    ? `Buổi chưa kết thúc. Điểm danh có sau ${gio}${ngay}, khi Zoom gửi báo cáo; lúc đó mới gán khoảng hoặc sửa được.`
    : `Buổi chưa kết thúc. Điểm danh có sau ${gio}${ngay}; lúc đó mới sửa được.`;
}

/**
 * Trạng thái để VẼ. Buổi tại chỗ đã kết thúc mà học viên không có dòng check-in nào thì vẽ "Vắng · Không check-in" (Figma 248:805;
 * chứng nhận cũng coi buổi thiếu dòng là thiếu điểm danh). Chưa có dòng ở buổi Zoom, hoặc buổi chưa kết thúc, thì chưa rõ.
 */
function trangThaiHienThi(hv: DiemDanhHocVien, buoi: DiemDanhBoard["buoi"]): TrangThaiHienThi | null {
  if (hv.status === null && !buoi.co_zoom && buoi.da_ket_thuc) return "absent";
  return hv.status === null ? "unknown" : hv.status;
}

/** Nguồn của dòng điểm danh, nói bằng chữ người dùng hiểu: ai/đâu đã đặt trạng thái này. */
/** Đuôi chữ nguồn của dòng không sửa tay mà người đó đã có chứng nhận và nay không còn đủ điều kiện (Figma 248:488). */
const DUOI_MAT_DIEU_KIEN = "đã có chứng nhận, nay không đủ điều kiện";

function dongNguon(hv: DiemDanhHocVien, buoi: DiemDanhBoard["buoi"], tz: string, dangTinhLai: boolean): string {
  // Người trong thao tác vừa làm đang chờ tính lại: kết quả hiện trên dòng chưa phải kết quả mới.
  if (dangTinhLai) return "Theo Zoom · đang tính lại";
  switch (hv.source) {
    case "manual":
      return ["Sửa tay", hv.sua_tay?.boi ?? "quản trị", ...(hv.sua_tay?.ly_do != null ? [`“${hv.sua_tay.ly_do}”`] : [])].join(" · ");
    case "zoom_webhook": {
      if (hv.chung_nhan.khong_con_du_dieu_kien) return `Theo Zoom · ${DUOI_MAT_DIEU_KIEN}`;
      // Một chi tiết cho mỗi dòng, như Figma: muộn thì nói giờ vào, có thời lượng thì nói thời lượng, không có gì thì nói không khớp khoảng nào.
      if (hv.status === "late" && hv.vao_luc !== null) return `Theo Zoom · vào lúc ${formatTime(hv.vao_luc, tz)}`;
      if (hv.attendance_minutes !== null && hv.attendance_minutes > 0) return `Theo Zoom · ${formatMinutes(hv.attendance_minutes)}`;
      return "Theo Zoom · không có khoảng nào khớp";
    }
    case "self_checkin": {
      const nhan = hv.checkin_luc === null ? "Check-in" : `Check-in lúc ${formatTime(hv.checkin_luc, tz)}`;
      return hv.chung_nhan.khong_con_du_dieu_kien ? `${nhan} · ${DUOI_MAT_DIEU_KIEN}` : nhan;
    }
    case "csv_import":
      return hv.chung_nhan.khong_con_du_dieu_kien ? `Nhập từ tệp · ${DUOI_MAT_DIEU_KIEN}` : "Nhập từ tệp";
    case null:
      if (buoi.co_zoom) return "Chưa có dữ liệu Zoom";
      return buoi.da_ket_thuc ? "Không check-in" : "Chưa check-in";
  }
}

/**
 * Lựa chọn cuối của hộp sửa (Figma 249:836, 267:3725), có ở MỌI dòng của buổi có Zoom; cả hai nhánh gửi `{ tra_ve_zoom: true }`:
 * - `tra_ve`: dòng không còn là kết quả thuần của Zoom (sửa tay, nhập tệp, check-in, hoặc `excused`) ⇒ bỏ giá trị đó, trả cho Zoom.
 * - `tinh_lai`: dòng chưa có, hoặc đang là `zoom_webhook` không `excused` ⇒ không đổi dòng nào, chỉ đưa buổi về tính lại.
 */
function kieuLuaChonZoom(hv: DiemDanhHocVien, buoi: DiemDanhBoard["buoi"]): "tra_ve" | "tinh_lai" | null {
  if (!buoi.co_zoom) return null;
  return hv.source === null || (hv.source === "zoom_webhook" && hv.status !== "excused") ? "tinh_lai" : "tra_ve";
}

/** Nguồn nói ngắn cho dòng mô tả hộp thoại sửa: "Hiện tại: Vắng, theo Zoom." (Figma 249:836). */
function nguonNgan(hv: DiemDanhHocVien, buoi: DiemDanhBoard["buoi"]): string {
  switch (hv.source) {
    case "manual":
      return "sửa tay";
    case "zoom_webhook":
      return "theo Zoom";
    case "self_checkin":
      return "check-in";
    case "csv_import":
      return "nhập từ tệp";
    case null:
      return buoi.co_zoom ? "chưa có dữ liệu Zoom" : "không check-in";
  }
}

function khoangGio(joinAt: string, leaveAt: string | null, tz: string): string {
  return `${formatTime(joinAt, tz)} – ${leaveAt === null ? "chưa ra" : formatTime(leaveAt, tz)}`;
}

function tenKhoang(displayName: string | null): string {
  return displayName ?? "Không rõ tên";
}

function loiGhiDiemDanh(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "SESSION_NOT_ENDED") return "Buổi chưa kết thúc nên chưa sửa được điểm danh.";
    if (err.code === "GHI_DANH_KHONG_THUOC_LOP") return "Học viên này không còn thuộc lớp. Tải lại trang rồi thử lại.";
    if (err.code === "BUOI_KHONG_CO_ZOOM") return "Buổi này không có dữ liệu Zoom để tính lại.";
  }
  return "Chưa lưu được. Thử lại.";
}

function TieuMuc({ children }: { children: string }) {
  return <h3 className="kieu-label-sm uppercase pt-3 text-text-tertiary">{children}</h3>;
}

/**
 * Thẻ "Điểm danh" của trang buổi quản trị (`.ai/DC-sua-tay-diem-danh.md` T5; Figma "Thẻ · Điểm danh"): xem điểm danh từng học viên,
 * sửa tay kèm lý do, gán/bỏ gán các khoảng Zoom chưa khớp. Buổi đã huỷ (`huy`) chỉ có một câu, không chip, không gọi API
 * điểm danh (Figma 267:4198).
 */
export function SessionDiemDanh({ huy = false, ...props }: SessionDiemDanhProps & { huy?: boolean }) {
  return huy ? <TheDiemDanhBuoiHuy /> : <TheDiemDanhBang {...props} />;
}

function TheDiemDanhBuoiHuy() {
  const headingId = useId();
  return (
    <Card as="section" aria-labelledby={headingId}>
      <CardBody className="flex flex-col gap-3">
        <h2 id={headingId} className="kieu-title-sm text-foreground">
          Điểm danh
        </h2>
        <p className="kieu-body-admin text-text-secondary">Buổi đã huỷ nên không có điểm danh.</p>
      </CardBody>
    </Card>
  );
}

interface SessionDiemDanhProps {
  sessionId: string;
  cohortCode?: string;
  timeZone: string;
  /** Chỉ để test rút ngắn nhịp tải lại; trang thật dùng mặc định 15 giây. */
  nhipTaiLaiMs?: number;
  /** Chỉ để test cố định "hôm nay"; trang thật đọc đồng hồ lúc vẽ. */
  now?: Date;
}

/**
 * Dữ liệu là MỘT lần tải `GET …/diem-danh`; sau mỗi lệnh ghi thì tải lại từ server, không tự lật trạng thái ở client.
 * Buổi `pending` (vừa gán/bỏ gán/trả về/tính lại Zoom) thì tự tải lại mỗi 15 giây.
 */
function TheDiemDanhBang({ sessionId, cohortCode, timeZone, nhipTaiLaiMs = NHIP_TAI_LAI_MS, now: nowProp }: SessionDiemDanhProps) {
  const headingId = useId();
  const state = useAsync(`diem-danh:${sessionId}`, () => getDiemDanhBoard(sessionId));
  const [ketQua, setKetQua] = useState<KetQua | null>(null);
  const [xemHetHocVien, setXemHetHocVien] = useState(false);
  const [xemHetKhoang, setXemHetKhoang] = useState(false);
  const [chon, setChon] = useState<ReadonlySet<string>>(new Set());
  const [boGanKhoang, setBoGanKhoang] = useState<DiemDanhBoard["khoang_da_khop"][number] | null>(null);
  const [dangBoGan, setDangBoGan] = useState(false);
  const [loiBoGan, setLoiBoGan] = useState<"khoang_da_doi" | "khac" | null>(null);

  const [moGan, setMoGan] = useState(false);
  /** Các khoảng đã chọn lúc mở hộp gán: giữ nguyên để tiêu đề và danh sách không đổi khi bảng tải lại (409). */
  const [khoangDangGan, setKhoangDangGan] = useState<DiemDanhBoard["khoang_chua_khop"]>([]);
  const [dich, setDich] = useState("");
  const [dangGan, setDangGan] = useState(false);
  const [loiGan, setLoiGan] = useState<"khoang_da_doi" | "khac" | null>(null);

  const [dangSua, setDangSua] = useState<DiemDanhHocVien | null>(null);
  const [luaChon, setLuaChon] = useState<LuaChon | "">("");
  const [lyDo, setLyDo] = useState("");
  const [dangLuu, setDangLuu] = useState(false);
  const [loiSua, setLoiSua] = useState<string | null>(null);
  const [loiLyDo, setLoiLyDo] = useState<string | null>(null);
  const [loiChon, setLoiChon] = useState<string | null>(null);
  const luaChonDauRef = useRef<HTMLInputElement>(null);
  const lyDoRef = useRef<HTMLTextAreaElement>(null);

  const [thaoTac, setThaoTac] = useState<ThaoTacNho | null>(null);
  const [daThayPending, setDaThayPending] = useState(false);

  const data = state.status === "ready" ? state.data : null;
  const pending = data?.buoi.attendance_status === "pending";
  // Hết `pending` thì quên thao tác đã nhớ (kẻo lần tính lại do người khác bắt đầu lại hiện ngữ cảnh cũ).
  if (data !== null && pending && !daThayPending) setDaThayPending(true);
  if (data !== null && !pending && daThayPending) {
    setDaThayPending(false);
    setThaoTac(null);
  }
  const { reload } = state;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(reload, nhipTaiLaiMs);
    return () => clearInterval(timer);
  }, [pending, reload, nhipTaiLaiMs]);

  const khoangHopLe = useCallback(
    (board: DiemDanhBoard) => board.khoang_chua_khop.filter((k) => chon.has(k.id)),
    [chon],
  );

  const bangChinh = (() => {
    if (state.status === "loading")
      return (
        <div className="hn-hien-tre flex flex-col gap-4" aria-busy="true" aria-live="polite">
          <span className="sr-only">Đang tải điểm danh…</span>
          <Skeleton className="h-3.5 w-[200px]" />
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex items-center justify-between gap-3">
              <div className="flex flex-col gap-1.5">
                <Skeleton className="h-3.5 w-[260px] max-w-full" />
                <Skeleton className="h-3 w-[140px]" />
              </div>
              <Skeleton className="h-6 w-11 shrink-0" />
            </div>
          ))}
        </div>
      );
    if (state.status === "error")
      return (
        <InlineAlert tone="danger" title="Không tải được điểm danh">
          <p>Kiểm tra kết nối rồi thử lại. Các thẻ khác của buổi vẫn dùng được.</p>
          <Button className="mt-3" variant="secondary" onClick={state.reload}>
            Thử lại
          </Button>
        </InlineAlert>
      );
    return null;
  })();

  const batDauGan = (khoangDaChon: DiemDanhBoard["khoang_chua_khop"]) => {
    setKetQua(null);
    setKhoangDangGan(khoangDaChon);
    setDich("");
    setLoiGan(null);
    setMoGan(true);
  };

  const xacNhanGan = async (board: DiemDanhBoard) => {
    const khoang = khoangDangGan;
    const hocVien = board.hoc_vien.find((h) => h.enrollment_id === dich);
    if (hocVien === undefined || khoang.length === 0) return;
    setDangGan(true);
    setLoiGan(null);
    try {
      await assignZoomIntervals(sessionId, khoang.map((k) => k.id), dich);
      setMoGan(false);
      setChon(new Set());
      setThaoTac({ loai: "gan", enrollmentId: hocVien.enrollment_id, hoTen: hocVien.ho_ten, soKhoang: khoang.length });
      reload();
    } catch (err) {
      if (err instanceof ApiError && err.code === "KHOANG_DA_DOI") {
        setLoiGan("khoang_da_doi");
        reload();
      } else {
        setLoiGan("khac");
      }
    } finally {
      setDangGan(false);
    }
  };

  const batDauBoGan = (khoang: DiemDanhBoard["khoang_da_khop"][number]) => {
    setKetQua(null);
    setLoiBoGan(null);
    setBoGanKhoang(khoang);
  };

  const xacNhanBoGan = async () => {
    if (boGanKhoang === null) return;
    setDangBoGan(true);
    setLoiBoGan(null);
    try {
      await unassignZoomIntervals(sessionId, [boGanKhoang.id]);
      setBoGanKhoang(null);
      setThaoTac({ loai: "bo_gan", enrollmentId: boGanKhoang.enrollment_id, hoTen: boGanKhoang.ho_ten, soKhoang: 1 });
      reload();
    } catch (err) {
      if (err instanceof ApiError && err.code === "KHOANG_DA_DOI") {
        setLoiBoGan("khoang_da_doi");
        reload();
      } else {
        setLoiBoGan("khac");
      }
    } finally {
      setDangBoGan(false);
    }
  };

  const batDauSua = (hv: DiemDanhHocVien) => {
    setKetQua(null);
    setLuaChon("");
    setLyDo("");
    setLoiSua(null);
    setLoiLyDo(null);
    setLoiChon(null);
    setDangSua(hv);
  };

  const luuSua = async (board: DiemDanhBoard) => {
    if (dangSua === null) return;
    // Thiếu gì báo ngay dưới ô đó khi bấm Lưu (Figma 249:836), không gửi gì lên server; focus về lỗi đầu.
    const thieuChon = luaChon === "";
    const thieuLyDo = luaChon !== "tra_ve" && lyDo.trim() === "";
    if (thieuChon || thieuLyDo) {
      if (thieuChon) setLoiChon("Chọn trạng thái mới.");
      if (thieuLyDo) setLoiLyDo("Cần ghi lý do để sửa điểm danh.");
      (thieuChon ? luaChonDauRef : lyDoRef).current?.focus();
      return;
    }
    setDangLuu(true);
    setLoiSua(null);
    try {
      if (luaChon === "tra_ve") {
        const loai = kieuLuaChonZoom(dangSua, board.buoi) === "tinh_lai" ? "tinh_lai" : "tra_ve";
        await overrideAttendance(sessionId, dangSua.enrollment_id, { tra_ve_zoom: true });
        setThaoTac({ loai, enrollmentId: dangSua.enrollment_id, hoTen: dangSua.ho_ten, soKhoang: 0 });
      } else {
        await overrideAttendance(sessionId, dangSua.enrollment_id, { status: luaChon, ly_do: lyDo.trim() });
        const nhan = LUA_CHON.find((o) => o.value === luaChon)?.label ?? "";
        setKetQua({ tone: "success", text: `Đã lưu điểm danh của ${dangSua.ho_ten}: ${nhan}.` });
      }
      setDangSua(null);
      reload();
    } catch (err) {
      setLoiSua(loiGhiDiemDanh(err));
    } finally {
      setDangLuu(false);
    }
  };

  const batToggle = (id: string, bat: boolean) =>
    setChon((truoc) => {
      const moi = new Set(truoc);
      if (bat) moi.add(id);
      else moi.delete(id);
      return moi;
    });

  const phanSau = data === null ? null : renderBang(data);

  function renderBang(board: DiemDanhBoard) {
    const now = nowProp ?? new Date();
    // Buổi chưa kết thúc: thân thẻ chỉ một câu (Figma 248:943), không tóm tắt, danh sách hay khoảng Zoom.
    if (!board.buoi.da_ket_thuc) {
      return <p className="kieu-body-admin text-text-secondary">{cauChuaKetThuc(board.buoi, timeZone, now)}</p>;
    }
    const dangTinhLai = board.buoi.attendance_status === "pending";
    const dem = (st: TrangThaiHienThi) => board.hoc_vien.filter((h) => trangThaiHienThi(h, board.buoi) === st).length;
    const chuaRo = dem("unknown");
    const tomTat = dangTinhLai
      ? `${board.tong_hop.so_hoc_vien} học viên · kết quả bên dưới là lần tính trước`
      : [
          `${board.tong_hop.so_hoc_vien} học viên`,
          `${dem("present")} có mặt`,
          `${dem("late")} muộn`,
          `${dem("absent")} vắng`,
          `${dem("excused")} có phép`,
          ...(chuaRo > 0 ? [`${chuaRo} chưa rõ`] : []),
        ].join(" · ");
    const matChungNhan = board.hoc_vien.filter((h) => h.chung_nhan.khong_con_du_dieu_kien);
    const nhieuNguoiMatChungNhan = matChungNhan.length > 1;
    const hocVienHien = xemHetHocVien ? board.hoc_vien : board.hoc_vien.slice(0, SO_HOC_VIEN_HIEN);
    const khoangDaKhopHien = xemHetKhoang ? board.khoang_da_khop : board.khoang_da_khop.slice(0, SO_KHOANG_HIEN);
    const khoangChon = khoangHopLe(board);
    const nguCanh = dangTinhLai && thaoTac !== null ? `${cauNguCanh(thaoTac)}. ` : "";
    const traVe = luaChon === "tra_ve";
    const kieuZoom = dangSua === null ? null : kieuLuaChonZoom(dangSua, board.buoi);
    const nhanZoom = kieuZoom === "tinh_lai" ? "Tính lại theo Zoom" : "Trả về theo Zoom";

    return (
      <div className="flex flex-col gap-3">
        <p className="kieu-than text-text-secondary tabular-nums">{tomTat}</p>
        {dangTinhLai ? (
          <InlineAlert tone="info" title="Đang tính lại điểm danh">
            {nguCanh}Kết quả mới hiện sau khoảng một phút; trang tự cập nhật.
          </InlineAlert>
        ) : null}
        {matChungNhan.length > 0 ? (
          <InlineAlert tone="warning" title={`${matChungNhan.length} học viên đã có chứng nhận nay không đủ điều kiện`}>
            {matChungNhan.map((h) => h.ho_ten).join(", ")} {nhieuNguoiMatChungNhan ? "đều đã được" : "đã được"} cấp chứng nhận nhưng sau lần
            tính lại không còn đủ điều kiện. Chứng nhận đã cấp vẫn giữ nguyên; thu hồi là việc riêng.
          </InlineAlert>
        ) : null}
        {board.buoi.co_zoom ? null : (
          <p className="kieu-body-admin text-muted-foreground">
            Buổi học tại chỗ, không có phòng Zoom. Điểm danh lấy từ check-in; quản trị sửa từng học viên khi cần.
          </p>
        )}

        <div className="flex flex-col gap-3">
          <TieuMuc>HỌC VIÊN</TieuMuc>
          <ul className="divide-y divide-border">
            {hocVienHien.map((hv) => (
              <li key={hv.enrollment_id} className="flex min-h-11 items-center justify-between gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="kieu-than break-words font-medium">{hv.ho_ten}</p>
                  <div className="kieu-caption mt-1 flex items-center gap-2 text-text-tertiary">
                    <Badge badge={diemDanhBadge(trangThaiHienThi(hv, board.buoi))} />
                    <span className="min-w-0 flex-1 break-words">
                      {dongNguon(hv, board.buoi, timeZone, dangTinhLai && thaoTac?.enrollmentId === hv.enrollment_id)}
                    </span>
                  </div>
                </div>
                <Button className="shrink-0" variant="ghost" size="sm" aria-label={`Sửa điểm danh của ${hv.ho_ten}`} onClick={() => batDauSua(hv)}>
                  Sửa
                </Button>
              </li>
            ))}
          </ul>
          {board.hoc_vien.length > SO_HOC_VIEN_HIEN ? (
            <div>
              <Button className="justify-start px-0" variant="ghost" size="sm" onClick={() => setXemHetHocVien((v) => !v)}>
                {xemHetHocVien ? "Thu gọn" : `Xem cả ${board.hoc_vien.length} học viên`}
              </Button>
            </div>
          ) : null}
        </div>

        {board.buoi.co_zoom ? (
          <>
            <div className="flex flex-col gap-3">
              <TieuMuc>KHOẢNG ZOOM CHƯA KHỚP</TieuMuc>
              <p className="kieu-body-admin text-text-secondary">
                {board.khoang_chua_khop.length === 0
                  ? "Không còn khoảng Zoom nào chưa khớp. Mọi người vào Zoom đều đã tính cho một học viên."
                  : "Người vào Zoom bằng tên khác hoặc không qua link đăng ký riêng. Chọn các khoảng của cùng một người rồi gán cho học viên của lớp."}
              </p>
              {board.khoang_chua_khop.length === 0 ? null : (
                <>
                  <ul className="divide-y divide-border">
                    {board.khoang_chua_khop.map((k) => {
                      const gio = khoangGio(k.join_at, k.leave_at, timeZone);
                      return (
                        <li key={k.id} className="flex items-center justify-between gap-3 py-2.5">
                          <Checkbox
                            className="min-w-0 flex-1"
                            aria-label={`${tenKhoang(k.display_name)} ${gio}`}
                            checked={chon.has(k.id)}
                            onChange={(e) => batToggle(k.id, e.target.checked)}
                            label={<span className="break-words">{tenKhoang(k.display_name)}</span>}
                          />
                          <span aria-hidden="true" className="kieu-caption shrink-0 tabular-nums text-text-tertiary">
                            {gio}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                  <Button
                    size="lg"
                    variant={khoangChon.length === 0 ? "secondary" : "primary"}
                    className="sm:w-auto"
                    disabled={khoangChon.length === 0}
                    onClick={() => batDauGan(khoangChon)}
                  >
                    {khoangChon.length === 0 ? "Gán cho học viên" : `Gán ${khoangChon.length} khoảng cho học viên`}
                  </Button>
                </>
              )}
            </div>

            {board.khoang_da_khop.length > 0 ? (
              <div className="flex flex-col gap-3">
                <TieuMuc>KHOẢNG ZOOM ĐÃ KHỚP</TieuMuc>
                <ul className="divide-y divide-border">
                  {khoangDaKhopHien.map((k) => (
                    <li key={k.id} className="flex min-h-11 items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="kieu-than break-words">
                          {tenKhoang(k.display_name)} → <span className="font-medium">{k.ho_ten}</span>
                        </p>
                        <p className="kieu-caption tabular-nums text-text-tertiary">
                          {khoangGio(k.join_at, k.leave_at, timeZone)}
                          {k.gan_tay !== null ? ` · gán tay bởi ${k.gan_tay.boi}` : " · khớp qua link đăng ký"}
                        </p>
                      </div>
                      {k.gan_tay !== null ? (
                        <Button
                          className="shrink-0"
                          variant="ghost"
                          size="sm"
                          aria-label={`Bỏ gán khoảng của ${k.ho_ten}`}
                          onClick={() => batDauBoGan(k)}
                        >
                          Bỏ gán
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {board.khoang_da_khop.length > SO_KHOANG_HIEN ? (
                  <div>
                    <Button className="justify-start px-0" variant="ghost" size="sm" onClick={() => setXemHetKhoang((v) => !v)}>
                      {xemHetKhoang ? "Thu gọn" : `Xem cả ${board.khoang_da_khop.length} khoảng đã khớp`}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}

        <Dialog
          open={moGan}
          onClose={() => setMoGan(false)}
          busy={dangGan}
          cancelLabel={loiGan === "khoang_da_doi" ? "Đóng" : "Để sau"}
          title={`Gán ${khoangDangGan.length} khoảng Zoom cho học viên?`}
          description="Sau khi gán, buổi được tính lại; kết quả mới hiện sau khoảng một phút."
          confirm={
            loiGan === "khoang_da_doi"
              ? { label: "Chọn lại khoảng", onClick: () => { setMoGan(false); setChon(new Set()); } }
              : { label: "Gán cho học viên", onClick: () => void xacNhanGan(board), disabled: dich === "" || khoangDangGan.length === 0, loading: dangGan, loadingText: "Đang gán…" }
          }
        >
          <div className="flex flex-col gap-3 py-2">
            {loiGan === "khoang_da_doi" ? (
              <InlineAlert tone="danger" title="Khoảng Zoom đã thay đổi">
                Một khoảng vừa được gán hoặc tính lại trước khi lưu, nên chưa có gì thay đổi. Danh sách đã tải lại; hãy chọn lại khoảng cần
                gán.
              </InlineAlert>
            ) : null}
            <ul className="kieu-body-admin rounded-[var(--radius)] bg-muted px-3 py-2.5 text-text-secondary">
              {khoangDangGan.map((k) => (
                <li key={k.id} className="tabular-nums">
                  {tenKhoang(k.display_name)} · {khoangGio(k.join_at, k.leave_at, timeZone)}
                </li>
              ))}
            </ul>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${headingId}-dich`} className="kieu-body-admin-strong text-foreground">
                Học viên của lớp
              </label>
              <Dropdown
                portal
                id={`${headingId}-dich`}
                value={dich}
                onChange={setDich}
                disabled={dangGan || loiGan === "khoang_da_doi"}
                placeholder="Chọn học viên"
                options={board.hoc_vien.map((h) => ({ value: h.enrollment_id, label: h.ho_ten }))}
              />
              <p className="kieu-caption text-text-tertiary">
                {`Chỉ có học viên đang học hoặc đã học xong của lớp${cohortCode !== undefined ? ` ${cohortCode}` : ""}.`}
              </p>
            </div>
            {loiGan === "khac" ? <InlineAlert tone="danger">Chưa gán được. Thử lại.</InlineAlert> : null}
          </div>
        </Dialog>

        <Dialog
          open={dangSua !== null}
          onClose={() => setDangSua(null)}
          busy={dangLuu}
          cancelLabel="Để sau"
          title={`Sửa điểm danh của ${dangSua?.ho_ten ?? ""}?`}
          description={
            dangSua === null
              ? undefined
              : dangSua.source === "manual"
                ? `Hiện tại: ${diemDanhBadge(trangThaiHienThi(dangSua, board.buoi)).label}, sửa tay bởi ${dangSua.sua_tay?.boi ?? "quản trị"}.`
                : `Hiện tại: ${diemDanhBadge(trangThaiHienThi(dangSua, board.buoi)).label}, ${nguonNgan(dangSua, board.buoi)}. Điểm danh sửa tay giữ nguyên khi buổi được tính lại.`
          }
          confirm={{
            label: traVe ? nhanZoom : "Lưu điểm danh",
            onClick: () => void luuSua(board),
            loading: dangLuu,
            loadingText: "Đang lưu…",
          }}
        >
          {dangSua === null ? null : (
            <div className="flex flex-col gap-3 py-2">
              <RadioGroup legend="Trạng thái mới" legendTone="quiet" error={loiChon ?? undefined}>
                {LUA_CHON.map((o, i) => (
                  <Radio
                    key={o.value}
                    ref={i === 0 ? luaChonDauRef : undefined}
                    name={`${headingId}-trang-thai`}
                    value={o.value}
                    label={o.label}
                    checked={luaChon === o.value}
                    disabled={dangLuu}
                    onChange={() => {
                      setLuaChon(o.value);
                      setLoiChon(null);
                    }}
                  />
                ))}
                {kieuZoom !== null ? (
                  <div className="mt-1 border-t border-border pt-1">
                    <Radio
                      name={`${headingId}-trang-thai`}
                      value="tra_ve"
                      label={nhanZoom}
                      checked={traVe}
                      disabled={dangLuu}
                      onChange={() => {
                        setLuaChon("tra_ve");
                        setLoiChon(null);
                      }}
                    />
                    <p className="kieu-caption text-text-tertiary">
                      {kieuZoom === "tinh_lai" ? "Hệ thống lấy lại số liệu Zoom và tính lại cả buổi." : "Bỏ sửa tay; hệ thống tính lại từ dữ liệu Zoom."}
                    </p>
                  </div>
                ) : null}
              </RadioGroup>
              {traVe ? (
                <p className="kieu-caption text-text-tertiary">Buổi sẽ được tính lại; kết quả mới hiện sau khoảng một phút.</p>
              ) : null}
              {dangSua.chung_nhan.da_cap && luaChon !== "" && !traVe && dangSua.chung_nhan.mat_dieu_kien_neu.includes(luaChon) ? (
                <InlineAlert tone="warning" title="Học viên đã có chứng nhận">
                  Sau thay đổi này, {dangSua.ho_ten} không còn đủ điều kiện chứng nhận. Chứng nhận đã cấp vẫn giữ nguyên; thu hồi là việc
                  riêng.
                </InlineAlert>
              ) : null}
              {!traVe ? (
                <Textarea
                  ref={lyDoRef}
                  label="Lý do (bắt buộc)"
                  hint="Lý do được lưu vào nhật ký thao tác."
                  error={loiLyDo ?? undefined}
                  placeholder="VD: Học viên vào bằng máy người nhà, giảng viên xác nhận"
                  value={lyDo}
                  maxLength={500}
                  disabled={dangLuu}
                  onChange={(e) => {
                    setLyDo(e.target.value);
                    setLoiLyDo(null);
                  }}
                />
              ) : null}
              {loiSua !== null ? <InlineAlert tone="danger">{loiSua}</InlineAlert> : null}
            </div>
          )}
        </Dialog>

        <Dialog
          open={boGanKhoang !== null}
          onClose={() => setBoGanKhoang(null)}
          busy={dangBoGan}
          tone="risk"
          cancelLabel={loiBoGan === "khoang_da_doi" ? "Đóng" : "Giữ lại"}
          title="Bỏ gán khoảng Zoom này?"
          description={
            boGanKhoang === null
              ? undefined
              : `Khoảng “${tenKhoang(boGanKhoang.display_name)} · ${khoangGio(boGanKhoang.join_at, boGanKhoang.leave_at, timeZone)}” sẽ không còn tính cho ${boGanKhoang.ho_ten}. Buổi được tính lại sau khoảng một phút; trạng thái của học viên có thể đổi thành Vắng.`
          }
          confirm={
            loiBoGan === "khoang_da_doi"
              ? undefined
              : { label: "Bỏ gán", onClick: () => void xacNhanBoGan(), loading: dangBoGan, loadingText: "Đang bỏ gán…" }
          }
        >
          {loiBoGan === "khoang_da_doi" ? (
            <InlineAlert tone="danger" title="Khoảng Zoom đã thay đổi">
              Có người vừa gán hoặc đổi khoảng này. Danh sách đã được tải lại; kiểm tra rồi bỏ gán lại nếu cần.
            </InlineAlert>
          ) : null}
          {loiBoGan === "khac" ? <InlineAlert tone="danger">Chưa bỏ gán được khoảng Zoom. Thử lại.</InlineAlert> : null}
        </Dialog>
      </div>
    );
  }

  // Buổi tại chỗ không có chip đầu thẻ (Figma 243:47); buổi Zoom chưa kết thúc là "Chưa có" (Figma 248:943).
  const chipBuoi = data === null || !data.buoi.hoc_qua_zoom ? null : diemDanhBuoiBadge(data.buoi.attendance_status, data.buoi.da_ket_thuc);
  return (
    <>
      {ketQua === null ? null : <InlineAlert tone={ketQua.tone}>{ketQua.text}</InlineAlert>}
      <Card as="section" aria-labelledby={headingId}>
        <CardBody className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <h2 id={headingId} className="kieu-title-sm text-foreground">
              Điểm danh
            </h2>
            {chipBuoi === null ? null : <Badge badge={chipBuoi} />}
          </div>
          {bangChinh}
          {phanSau}
        </CardBody>
      </Card>
    </>
  );
}
