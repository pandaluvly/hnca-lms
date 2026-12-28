"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { giayRaGioPhutGiay } from "@hnca/shared";
import { InlineAlert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ApiError, duyetVideoCat, getRecordingSrt, getVideoCat } from "@/lib/api";
import { formatMocDayDu, formatThoiLuongGiay } from "@/lib/format";
import type { VideoCat } from "@/lib/schemas";
import { videoCatBadge } from "@/lib/status";
import { chuLoiCat, chuLoiDuyet, docMoc, khungDangXem, kiemMoc, srtRaVtt } from "@/lib/video-cat";

/** Mỗi lần bấm "Sớm"/"Muộn" dời mốc chừng này giây; "Nghe" phát từ mốc trừ tới mốc cộng chừng này giây. */
const BUOC_GIAY = 5;
/** URL nghe thử còn sống ít hơn chừng này thì xin URL mới trước khi phát. */
const DEM_HET_HAN_MS = 15_000;

type Dau = "dau" | "cuoi";
type DangGui = "moc" | "nguyen_ban" | null;
/** `false` = lệnh bị từ chối, thẻ đã hiện lý do. */
type Gui = (kieu: Exclude<DangGui, null>, dauGiay: number | null, cuoiGiay: number | null) => Promise<boolean>;
type LayUrl = (dau: Dau) => Promise<string | null>;
/** Chữ WebVTT của phụ đề bản gốc, cho phần chứa đầu `dau`. */
type LayPhuDe = (dau: Dau) => Promise<string>;

function Doan({ children }: { children: ReactNode }) {
  return <p className="kieu-body-admin text-text-secondary">{children}</p>;
}

function GhiChu({ children }: { children: ReactNode }) {
  return <p className="kieu-caption text-text-tertiary">{children}</p>;
}

/**
 * Thẻ "Video cho học viên" của trang buổi quản trị (`.ai/DR-cat-dau-cuoi-video-buoi-hoc.md` §5.3; chữ theo
 * `.ai/figma-video-cat/SPEC-chu-va-component.md`): xem và duyệt mốc cắt đầu/cuối video. Buổi không có hồ sơ cắt (`404`)
 * hoặc `bo_qua` thì không có thẻ.
 */
export function SessionVideoCat({ sessionId, timeZone }: { sessionId: number; timeZone: string }) {
  const headingId = useId();
  const theRef = useRef<HTMLElement>(null);
  const [video, setVideo] = useState<VideoCat | null>(null);
  const [loiTai, setLoiTai] = useState(false);
  const [loiGui, setLoiGui] = useState<string | null>(null);
  const [dangGui, setDangGui] = useState<DangGui>(null);
  const [suaMoc, setSuaMoc] = useState(false);

  const tai = useCallback(() => {
    setLoiTai(false);
    getVideoCat(sessionId)
      .then(setVideo)
      .catch((err: unknown) => {
        // 404: buổi không có hồ sơ cắt. 401/403: trang đã lo phiên và cổng vai.
        if (err instanceof ApiError && (err.kind === "not_found" || err.kind === "unauthorized" || err.kind === "forbidden")) return;
        setLoiTai(true);
      });
  }, [sessionId]);
  useEffect(() => { tai(); }, [tai]);

  const badge = video === null ? null : videoCatBadge(video.trang_thai);
  const coThe = badge !== null;

  // Link trong tin Zalo trỏ `#video`, mà thẻ chỉ có sau khi tải xong nên trình duyệt không tự cuộn tới.
  useEffect(() => {
    if (coThe && window.location.hash === "#video") theRef.current?.scrollIntoView?.();
  }, [coThe]);

  const gui: Gui = async (kieu, dauGiay, cuoiGiay) => {
    setLoiGui(null);
    setDangGui(kieu);
    try {
      setVideo(await duyetVideoCat(sessionId, dauGiay, cuoiGiay));
      setSuaMoc(false);
      return true;
    } catch (err) {
      setLoiGui(chuLoiDuyet(err));
      return false;
    } finally {
      setDangGui(null);
    }
  };

  const layUrl: LayUrl = async (dau) => {
    let nguon = video;
    if (nguon !== null && Date.parse(nguon.nghe_thu.expires_at) - Date.now() < DEM_HET_HAN_MS) {
      try {
        nguon = await getVideoCat(sessionId);
        setVideo(nguon);
      } catch {
        setLoiGui("Chưa tải được bản ghi để nghe. Thử lại.");
        return null;
      }
    }
    return (dau === "dau" ? nguon?.nghe_thu.dau_url : nguon?.nghe_thu.cuoi_url) ?? null;
  };

  // Mỗi phần chỉ xin phụ đề một lần trong đời thẻ (API ghi nhật ký mỗi lần xin); xin hỏng thì lần nghe sau xin lại.
  const phuDeRef = useRef(new Map<number, Promise<string>>());
  const layPhuDe: LayPhuDe = (dau) => {
    const phan = dau === "dau" ? 1 : (video?.so_doan_ghi ?? 1);
    let cho = phuDeRef.current.get(phan);
    if (cho === undefined) {
      cho = getRecordingSrt(sessionId, phan).then(srtRaVtt);
      phuDeRef.current.set(phan, cho);
      cho.catch(() => phuDeRef.current.delete(phan));
    }
    return cho;
  };

  if (loiTai) {
    return (
      <Card as="section" id="video" aria-labelledby={headingId}>
        <CardBody className="flex flex-col items-start gap-3">
          <h2 id={headingId} className="kieu-title-sm text-foreground">Video cho học viên</h2>
          <InlineAlert tone="danger" className="self-stretch">Không tải được trạng thái video.</InlineAlert>
          <Button variant="secondary" onClick={tai}>Thử lại</Button>
        </CardBody>
      </Card>
    );
  }

  if (video === null || badge === null) return null;

  const mocForm = (
    <MocForm key={video.trang_thai} video={video} dangGui={dangGui} gui={gui} layUrl={layUrl} layPhuDe={layPhuDe} />
  );

  let than: ReactNode;
  switch (video.trang_thai) {
    case "cho_duyet":
      than = (
        <>
          <Doan>Học viên chưa xem được video này. {cauDeXuat(video)}</Doan>
          {video.de_xuat.dau_giay !== null && video.de_xuat.cuoi_giay !== null && video.ly_do.length > 0 ? (
            <Doan>Cần anh duyệt vì {video.ly_do.map((l) => l.chu).join(", ")}.</Doan>
          ) : null}
          {mocForm}
        </>
      );
      break;
    case "cho_cat":
    case "dang_cat":
      than = <DangCat video={video} timeZone={timeZone} />;
      break;
    case "da_mo":
      than = (
        <>
          <DaMo video={video} timeZone={timeZone} />
          {suaMoc ? mocForm : (
            <div>
              <Button variant="secondary" onClick={() => setSuaMoc(true)}>Sửa mốc</Button>
            </div>
          )}
        </>
      );
      break;
    case "loi_cat":
      than = (
        <>
          <Doan>Cắt lỗi {video.attempts} lần nên video vẫn đang giữ, học viên chưa xem được.</Doan>
          <Doan>Lần cuối: {chuLoiCat(video.last_error_code)}. Đã nhắn Zalo và báo trên chuông.</Doan>
          {mocForm}
        </>
      );
      break;
    default:
      than = (
        <>
          <Doan>Học viên chưa xem được video này. Hệ thống đang đọc lời thoại để tìm câu mở lớp và câu chào cuối buổi, thường xong vài phút sau khi chép video.</Doan>
          <Doan>Xong sẽ nhắn Zalo cho anh.</Doan>
        </>
      );
  }

  return (
    <Card as="section" id="video" ref={theRef} aria-labelledby={headingId}>
      <CardBody className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <h2 id={headingId} className="kieu-title-sm min-w-0 text-foreground">Video cho học viên</h2>
          <Badge badge={badge} className="shrink-0" />
        </div>
        {loiGui !== null ? <LoiDauThe>{loiGui}</LoiDauThe> : null}
        {than}
      </CardBody>
    </Card>
  );
}

/** Nút gửi nằm cuối thẻ dài: cuộn tới câu từ chối để nó không nằm ngoài tầm nhìn. */
function LoiDauThe({ children }: { children: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.scrollIntoView?.({ block: "nearest" }); }, [children]);
  return <InlineAlert ref={ref} tone="danger">{children}</InlineAlert>;
}

/** Câu mở đầu của `cho_duyet`: thiếu mốc nào thì bảo nhập mốc đó, đủ thì nói bỏ bao nhiêu ở mỗi đầu. */
function cauDeXuat(video: VideoCat): string {
  const { dau_giay: dau, cuoi_giay: cuoi } = video.de_xuat;
  if (dau === null && cuoi === null) {
    return "Hệ thống chưa tìm thấy câu mở lớp và câu chào cuối buổi, anh nghe thử rồi nhập mốc bắt đầu học và mốc kết thúc.";
  }
  if (dau === null) return "Hệ thống chưa tìm thấy câu mở lớp, anh nghe thử rồi nhập mốc bắt đầu học.";
  if (cuoi === null) return "Hệ thống chưa tìm thấy câu chào cuối buổi, anh nghe thử rồi nhập mốc kết thúc.";
  const boCuoi = video.thoi_luong_cuoi_giay === null ? 0 : Math.floor(video.thoi_luong_cuoi_giay) - Math.floor(cuoi);
  const doan = [
    Math.floor(dau) > 0 ? `${formatThoiLuongGiay(dau)} đầu` : null,
    boCuoi > 0 ? `${formatThoiLuongGiay(boCuoi)} cuối` : null,
  ].filter((d) => d !== null);
  return doan.length === 0 ? "Hệ thống đề xuất không cắt đầu và cuối." : `Hệ thống đề xuất bỏ ${doan.join(" và ")}.`;
}

function kenhDuyet(qua: string | null): string {
  return qua === "zalo" ? "Zalo" : "trang quản trị";
}

function DangCat({ video, timeZone }: { video: VideoCat; timeZone: string }) {
  const { dau_giay: dau, cuoi_giay: cuoi, tu_dong: tuDong, duyet_qua: qua, duyet_luc: luc } = video.duyet;
  const den = cuoi ?? video.thoi_luong_cuoi_giay;
  const khoang = `${giayRaGioPhutGiay(dau ?? 0)} – ${den === null ? "hết video" : giayRaGioPhutGiay(den)}`;
  let nguon = "";
  if (tuDong) nguon = ", tự cắt theo mốc rõ";
  else if (luc !== null) nguon = `, anh duyệt qua ${kenhDuyet(qua)} lúc ${formatMocDayDu(luc, timeZone)}`;
  return (
    <>
      <Doan>Học viên chưa xem được video này. Đang cắt theo mốc {khoang}{nguon}.</Doan>
      <Doan>Xong sẽ tự mở cho học viên, thường mất 5–10 phút.</Doan>
      <div>
        <Button loading>Đang cắt…</Button>
      </div>
    </>
  );
}

function DaMo({ video, timeZone }: { video: VideoCat; timeZone: string }) {
  const khung = khungDangXem(video);
  const { tu_dong: tuDong, duyet_qua: qua, duyet_luc: duyetLuc, dau_giay: dau } = video.duyet;
  let dang = "Học viên đang xem bản gốc, không cắt.";
  if (khung !== null) {
    const lech = Math.floor(dau ?? 0) - Math.floor(khung.tu);
    const den = khung.den === null ? "hết video" : giayRaGioPhutGiay(khung.den);
    const ghiLech = lech > 0 ? ` (sớm hơn mốc ${lech} giây vì cắt theo khung hình)` : "";
    dang = `Học viên đang xem bản đã cắt: ${giayRaGioPhutGiay(khung.tu)} – ${den}${ghiLech}.`;
  }
  let nguon: string | null = null;
  if (tuDong) nguon = video.mo_luc === null ? null : `Tự cắt theo mốc rõ lúc ${formatMocDayDu(video.mo_luc, timeZone)}.`;
  else if (duyetLuc !== null) nguon = `Anh duyệt qua ${kenhDuyet(qua)} lúc ${formatMocDayDu(duyetLuc, timeZone)}.`;
  return (
    <>
      <Doan>{dang}</Doan>
      {nguon !== null ? <Doan>{khung === null ? nguon : `${nguon} Phụ đề và chương đã dời theo mốc mới.`}</Doan> : null}
    </>
  );
}

function mocBanDau(giay: number | null, macDinh: number | null): string {
  const s = giay ?? macDinh;
  return s === null ? "" : giayRaGioPhutGiay(s);
}

interface DangNghe {
  dau: Dau;
  url: string;
  tu: number;
  den: number;
  lan: number;
}

/**
 * Hai khối mốc và hàng nút. Giá trị ô mốc lấy một lần lúc dựng: `cho_duyet` từ đề xuất, còn lại từ mốc đã duyệt; lệnh bị
 * từ chối hay URL nghe thử được xin lại không đè chữ đang nhập. Không nằm trong `<form>`: Enter trong ô mốc không gửi.
 */
function MocForm({ video, dangGui, gui, layUrl, layPhuDe }: { video: VideoCat; dangGui: DangGui; gui: Gui; layUrl: LayUrl; layPhuDe: LayPhuDe }) {
  const nguonMoc = video.trang_thai === "cho_duyet" ? video.de_xuat : video.duyet;
  const [chuDau, setChuDau] = useState(() => mocBanDau(nguonMoc.dau_giay, 0));
  const [chuCuoi, setChuCuoi] = useState(() => mocBanDau(nguonMoc.cuoi_giay, video.thoi_luong_cuoi_giay));
  const [daThu, setDaThu] = useState(false);
  const [hoiNguyenBan, setHoiNguyenBan] = useState(false);
  const [nghe, setNghe] = useState<DangNghe | null>(null);
  const lanNghe = useRef(0);
  const huyRef = useRef<HTMLButtonElement>(null);

  const kq = kiemMoc(video, chuDau, chuCuoi);
  const thuLai = video.trang_thai === "loi_cat";
  const thieuDau = video.trang_thai === "cho_duyet" && video.de_xuat.dau_giay === null;
  const thieuCuoi = video.trang_thai === "cho_duyet" && video.de_xuat.cuoi_giay === null;

  async function phat(dau: Dau, moc: number) {
    const url = await layUrl(dau);
    if (url === null) return;
    lanNghe.current += 1;
    setNghe({ dau, url, tu: Math.max(0, moc - BUOC_GIAY), den: moc + BUOC_GIAY, lan: lanNghe.current });
  }

  function guiMoc() {
    setDaThu(true);
    if (kq.loiDau === null && kq.loiCuoi === null) void gui("moc", kq.dauGiay, kq.cuoiGiay);
  }

  async function moNguyenBan() {
    await gui("nguyen_ban", 0, null);
    setHoiNguyenBan(false);
  }

  const khoi = (dau: Dau) => {
    const laDau = dau === "dau";
    const doDai = laDau ? video.thoi_luong_dau_giay : video.thoi_luong_cuoi_giay;
    return (
      <KhoiMoc
        dau={dau}
        cau={laDau ? video.de_xuat.cau_dau : video.de_xuat.cau_cuoi}
        chacChan={video.trang_thai === "loi_cat" ? null : laDau ? video.de_xuat.chac_chan_dau : video.de_xuat.chac_chan_cuoi}
        khongThay={(laDau ? video.de_xuat.dau_giay : video.de_xuat.cuoi_giay) === null}
        chu={laDau ? chuDau : chuCuoi}
        doi={laDau ? setChuDau : setChuCuoi}
        doDai={doDai}
        loi={daThu ? (laDau ? kq.loiDau : kq.loiCuoi) : null}
        coBanGhi={(laDau ? video.nghe_thu.dau_url : video.nghe_thu.cuoi_url) !== null}
        phat={(moc) => void phat(dau, moc)}
        dangNghe={nghe?.dau === dau ? nghe : null}
        layPhuDe={() => layPhuDe(dau)}
      />
    );
  };

  return (
    <>
      {khoi("dau")}
      {khoi("cuoi")}
      {thuLai ? null : thieuDau || thieuCuoi ? (
        <>
          {thieuDau ? <GhiChu>Mốc bắt đầu 00:00:00 nghĩa là không cắt đầu.</GhiChu> : null}
          {thieuCuoi ? <GhiChu>Mốc kết thúc bằng độ dài video nghĩa là không cắt cuối.</GhiChu> : null}
        </>
      ) : (
        <GhiChu>
          {kq.giuLaiGiay !== null && kq.loiDau === null && kq.loiCuoi === null ? `Video giữ lại: ${formatThoiLuongGiay(kq.giuLaiGiay)}. ` : null}
          Bản gốc vẫn lưu, chỉ học viên thấy bản đã cắt. Cắt theo khung hình nên mốc thật có thể sớm hơn vài giây.
        </GhiChu>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="md" onClick={guiMoc} loading={dangGui === "moc"} disabled={dangGui !== null}>
          {thuLai ? "Thử cắt lại" : "Cắt và mở cho học viên"}
        </Button>
        {thuLai ? null : (
          <Button variant="ghost" onClick={() => setHoiNguyenBan(true)} disabled={dangGui !== null}>
            Mở nguyên bản, không cắt
          </Button>
        )}
      </div>
      <Dialog
        open={hoiNguyenBan}
        onClose={() => setHoiNguyenBan(false)}
        title="Mở nguyên bản, không cắt?"
        description="Học viên sẽ nghe cả đoạn trước và sau giờ học."
        busy={dangGui === "nguyen_ban"}
        cancelLabel="Để sau"
        cancelRef={huyRef}
        initialFocusRef={huyRef}
        confirm={{ label: "Mở nguyên bản", onClick: () => void moNguyenBan(), loading: dangGui === "nguyen_ban" }}
      />
    </>
  );
}

const MUC_CHAC_CHAN: Readonly<Record<string, string>> = { cao: "cao", trung_binh: "trung bình", thap: "thấp" };

function KhoiMoc({
  dau,
  cau,
  chacChan,
  khongThay,
  chu,
  doi,
  doDai,
  loi,
  coBanGhi,
  phat,
  dangNghe,
  layPhuDe,
}: {
  dau: Dau;
  cau: string | null;
  chacChan: string | null;
  khongThay: boolean;
  chu: string;
  doi: (chu: string) => void;
  doDai: number | null;
  loi: string | null;
  coBanGhi: boolean;
  phat: (moc: number) => void;
  dangNghe: DangNghe | null;
  layPhuDe: () => Promise<string>;
}) {
  const headingId = useId();
  const laDau = dau === "dau";
  const moc = docMoc(chu);

  function doiMoc(buoc: number) {
    if (moc === null) return;
    const toiDa = doDai === null ? Number.POSITIVE_INFINITY : Math.floor(doDai);
    doi(giayRaGioPhutGiay(Math.min(toiDa, Math.max(0, moc + buoc))));
  }

  return (
    <div role="group" aria-labelledby={headingId} className="flex flex-col gap-2 rounded-[var(--radius)] bg-[var(--color-surface-sunken)] p-3">
      <h3 id={headingId} className="kieu-caption font-medium uppercase text-text-tertiary">
        {laDau ? "Bắt đầu học" : "Kết thúc"}
      </h3>
      {khongThay ? (
        <Doan>{laDau ? "Chưa tìm thấy câu mở lớp trong 20 phút đầu." : "Chưa tìm thấy câu chào cuối buổi trong 20 phút cuối."}</Doan>
      ) : (
        <>
          {cau !== null ? <p className="kieu-body-admin break-words text-foreground">“{cau}”</p> : null}
          {chacChan !== null ? <GhiChu>AI chắc chắn: {MUC_CHAC_CHAN[chacChan] ?? chacChan}</GhiChu> : null}
        </>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <Input
          label="Mốc (giờ:phút:giây)"
          value={chu}
          onChange={(e) => doi(e.target.value)}
          error={loi}
          hint={!laDau && doDai !== null ? `Video dài ${giayRaGioPhutGiay(doDai)}` : undefined}
          autoComplete="off"
          controlClassName="tabular-nums"
        />
        <Button variant="secondary" onClick={() => doiMoc(-BUOC_GIAY)} disabled={moc === null}>Sớm 5 giây</Button>
        <Button variant="secondary" onClick={() => doiMoc(BUOC_GIAY)} disabled={moc === null}>Muộn 5 giây</Button>
      </div>
      {coBanGhi ? (
        <div>
          <Button variant="ghost" onClick={() => { if (moc !== null) phat(moc); }} disabled={moc === null}>
            Nghe 10 giây quanh mốc
          </Button>
        </div>
      ) : null}
      {dangNghe !== null ? (
        <NgheThu
          key={dangNghe.lan}
          nghe={dangNghe}
          ten={laDau ? "Nghe thử quanh mốc bắt đầu học" : "Nghe thử quanh mốc kết thúc"}
          layPhuDe={layPhuDe}
        />
      ) : null}
    </div>
  );
}

/**
 * Phát bản gốc từ `tu`, tự dừng một lần ở `den`; bấm phát tiếp trên trình phát thì không dừng nữa. Phụ đề là phụ đề bản
 * gốc; phần không có phụ đề thì phát không chữ.
 */
function NgheThu({ nghe, ten, layPhuDe }: { nghe: DangNghe; ten: string; layPhuDe: () => Promise<string> }) {
  const daDung = useRef(false);
  const [hong, setHong] = useState(false);
  const [phuDe, setPhuDe] = useState<string>();
  const layRef = useRef(layPhuDe);
  useEffect(() => {
    let bo = false;
    let url: string | undefined;
    layRef.current().then(
      (vtt) => {
        if (bo) return;
        url = URL.createObjectURL(new Blob([vtt], { type: "text/vtt" }));
        setPhuDe(url);
      },
      () => {},
    );
    return () => {
      bo = true;
      if (url !== undefined) URL.revokeObjectURL(url);
    };
  }, []);
  if (hong) return <InlineAlert tone="danger">Không phát được bản ghi. Bấm nghe lại để thử.</InlineAlert>;
  return (
    <video
      controls
      playsInline
      src={nghe.url}
      aria-label={ten}
      className="aspect-video w-full rounded-[var(--radius)]"
      onError={() => setHong(true)}
      onLoadedMetadata={(e) => {
        e.currentTarget.currentTime = nghe.tu;
        // Trình duyệt chặn tự phát thì người dùng bấm nút phát của trình phát.
        void e.currentTarget.play()?.catch(() => {});
      }}
      onTimeUpdate={(e) => {
        if (daDung.current || e.currentTarget.currentTime < nghe.den) return;
        daDung.current = true;
        e.currentTarget.pause();
      }}
    >
      <track key={phuDe ?? "chua-co"} kind="captions" srcLang="vi" label="Tiếng Việt" src={phuDe} default />
    </video>
  );
}
