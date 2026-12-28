"use client";

/**
 * Bản ghi Zoom (R2) trên trang buổi của staff: trình phát `<video>` gốc KHÔNG có lớp chữ chìm, chọn phần nếu buổi có
 * nhiều phần, chương đã duyệt bấm để tua (giây tính từ đầu phần 1). Dưới trình phát là hàng nút tải MP4 · VTT · SRT · M4A
 * của phần đang xem; file chưa có thì nút tắt kèm lý do. Hàng nút chỉ hiện với người tải được (admin, giảng viên được gán
 * lớp); mentor / staff chỉ được gán buổi xem được nhưng không thấy hàng nút.
 *
 * Cuối hàng nút là khối "File khác của buổi" (chỉ nhân sự): bản MP4 tách khung của phần đang xem, tiếng riêng từng người
 * (3 dòng đầu, nhân sự trước, "Xem thêm" mở hết) và file riêng khác (timeline, chat, tóm tắt). API trả 403 hoặc không có
 * gì để tải thì không hiện khối.
 *
 * URL phát là URL ký sống ~300 giây: `<video>` báo lỗi thì xin URL mới và tua về giây đang xem, tối đa
 * `MAX_XIN_LAI_URL` lần liên tiếp. Không có bản R2 (`none`) hay không xem được (403) thì không hiện gì: form dán link
 * YouTube bên dưới vẫn dùng như cũ.
 */

import { useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { TabList, TabPanel } from "@/components/ui/tabs";
import {
  ApiError,
  getRecordingDownloads,
  getRecordingRieng,
  getStaffSessionRecording,
  recordingDownloadPath,
  recordingRiengDownloadPath,
  type RecordingDownloadKind,
} from "@/lib/api";
import { formatDungLuong, formatTimeRange } from "@/lib/format";
import type { RecordingDownloadPart, RecordingRiengFile, SessionRecording } from "@/lib/schemas";
import { useAsync } from "@/lib/use-async";
import { chuongDangPhat } from "@/lib/video-chapters";
import { formatCueTime } from "@/lib/vtt";

const MAX_XIN_LAI_URL = 3;

const NUT_TAI: ReadonlyArray<{ kind: RecordingDownloadKind; nhan: string; thieu: string }> = [
  { kind: "mp4", nhan: "Tải video (MP4)", thieu: "Chưa có video" },
  { kind: "vtt", nhan: "Phụ đề VTT", thieu: "Phụ đề chưa xong" },
  { kind: "srt", nhan: "Phụ đề SRT", thieu: "Phụ đề chưa xong" },
  { kind: "m4a", nhan: "Âm thanh (M4A)", thieu: "Chưa có âm thanh" },
];

const NHAN_VIDEO_TACH: Readonly<Record<string, string>> = {
  shared_screen: "Video chỉ màn hình chia sẻ (MP4)",
  active_speaker: "Video chỉ người nói (MP4)",
};
const NHAN_VIDEO_KHAC = "Video khác (MP4)";

/** Thứ tự và nhãn nút của nhóm "Khác"; loại ngoài bảng này xếp sau cùng với nhãn chung. */
const NHAN_FILE_KHAC: ReadonlyArray<{ loai: string; nhan: string }> = [
  { loai: "timeline", nhan: "Ai nói lúc nào (JSON)" },
  { loai: "chat", nhan: "Chat của buổi (TXT)" },
  { loai: "summary", nhan: "Tóm tắt AI (JSON)" },
  { loai: "summary_buoc_tiep", nhan: "Việc cần làm tiếp (JSON)" },
];
const NHAN_FILE_LA = "File khác (tải về)";
const LOAI_TIENG_RIENG = "tieng_rieng";
const SO_DONG_TIENG_RIENG_BAN_DAU = 3;

type KetQuaXem = { kind: "co"; data: SessionRecording } | { kind: "khong_xem_duoc" };

export function StaffSessionRecording({
  sessionId,
  fetchRecording = getStaffSessionRecording,
  fetchDownloads = getRecordingDownloads,
  fetchRieng = getRecordingRieng,
  timeZone,
}: {
  readonly sessionId: number;
  /** Múi giờ của lớp: giờ bắt đầu/kết thúc của từng file tiếng riêng. */
  readonly timeZone: string;
  readonly fetchRecording?: (sessionId: number) => Promise<SessionRecording>;
  /** Ném `ApiError` `forbidden` khi người xem không được tải: hàng nút tải bị ẩn. */
  readonly fetchDownloads?: (sessionId: number) => Promise<RecordingDownloadPart[]>;
  /** Ném `ApiError` `forbidden` khi người xem không được tải: khối "File khác của buổi" bị ẩn. */
  readonly fetchRieng?: (sessionId: number) => Promise<RecordingRiengFile[]>;
}) {
  const xem = useAsync<KetQuaXem>(`staff-recording:${sessionId}`, async () => {
    try {
      return { kind: "co", data: await fetchRecording(sessionId) };
    } catch (error) {
      if (error instanceof ApiError && (error.kind === "forbidden" || error.kind === "not_found")) return { kind: "khong_xem_duoc" };
      throw error;
    }
  });
  const tai = useAsync<RecordingDownloadPart[] | null>(`staff-recording-downloads:${sessionId}`, async () => {
    try {
      return await fetchDownloads(sessionId);
    } catch (error) {
      if (error instanceof ApiError && error.kind === "forbidden") return null;
      throw error;
    }
  });

  const rieng = useAsync<RecordingRiengFile[] | null>(`staff-recording-rieng:${sessionId}`, async () => {
    try {
      return await fetchRieng(sessionId);
    } catch (error) {
      if (error instanceof ApiError && error.kind === "forbidden") return null;
      throw error;
    }
  });

  if (xem.status === "loading") return <p className="kieu-body-admin text-muted-foreground">Đang tải bản ghi…</p>;
  if (xem.status === "error") {
    return <p className="kieu-body-admin text-muted-foreground">Không tải được bản ghi Zoom. Hãy tải lại trang.</p>;
  }
  if (xem.data.kind === "khong_xem_duoc") return null;
  const recording = xem.data.data;
  if (recording.status === "processing") {
    return <p className="kieu-body-admin text-muted-foreground">Đang xử lý bản ghi Zoom, thường xong trong vài giờ sau buổi học.</p>;
  }
  if (recording.status === "none" || recording.parts.length === 0) return null;
  return (
    <TrinhPhat
      sessionId={sessionId}
      recording={recording}
      fetchRecording={fetchRecording}
      downloads={tai.status === "ready" ? tai.data : null}
      downloadsError={tai.status === "error"}
      rieng={rieng.status === "ready" ? rieng.data : null}
      riengError={rieng.status === "error"}
      timeZone={timeZone}
    />
  );
}

function TrinhPhat({
  sessionId,
  recording,
  fetchRecording,
  downloads,
  downloadsError,
  rieng,
  riengError,
  timeZone,
}: {
  readonly sessionId: number;
  readonly recording: SessionRecording;
  readonly fetchRecording: (sessionId: number) => Promise<SessionRecording>;
  readonly downloads: RecordingDownloadPart[] | null;
  readonly downloadsError: boolean;
  readonly rieng: RecordingRiengFile[] | null;
  readonly riengError: boolean;
  readonly timeZone: string;
}) {
  const [urls, setUrls] = useState<Readonly<Record<number, string>>>(() =>
    Object.fromEntries(recording.parts.map((p) => [p.part, p.url])),
  );
  const phanDau = recording.parts[0]!.part;
  const [dangXem, setDangXem] = useState(phanDau);
  const [loi, setLoi] = useState(false);
  const tabsId = useId();
  const [chuongDang, setChuongDang] = useState(-1);
  const videoRef = useRef<HTMLVideoElement>(null);
  const tuaToiRef = useRef<number | null>(null);
  const lanXinLaiRef = useRef(0);
  const chuongHien = dangXem === phanDau ? recording.chapters ?? [] : [];

  async function xinUrlMoi(): Promise<void> {
    lanXinLaiRef.current += 1;
    if (lanXinLaiRef.current > MAX_XIN_LAI_URL) {
      setLoi(true);
      return;
    }
    tuaToiRef.current = videoRef.current?.currentTime ?? 0;
    try {
      const moi = await fetchRecording(sessionId);
      if (moi.status !== "ready" || !moi.parts.some((p) => p.part === dangXem)) {
        setLoi(true);
        return;
      }
      setUrls(Object.fromEntries(moi.parts.map((p) => [p.part, p.url])));
    } catch {
      setLoi(true);
    }
  }

  function tuaToi(giay: number): void {
    const v = videoRef.current;
    if (v === null) return;
    v.currentTime = giay;
    void Promise.resolve(v.play()).catch(() => undefined);
  }

  function doiPhan(part: number): void {
    tuaToiRef.current = null;
    lanXinLaiRef.current = 0;
    setLoi(false);
    setChuongDang(-1);
    setDangXem(part);
  }

  return (
    <div className="flex flex-col gap-3">
      {recording.parts.length > 1 ? (
        <TabList
          items={recording.parts.map((p) => ({ key: String(p.part), label: `Phần ${p.part}` }))}
          value={String(dangXem)}
          onChange={(key) => doiPhan(Number(key))}
          baseId={tabsId}
          label="Các phần của bản ghi"
          shared
        />
      ) : null}
      <TabPanel baseId={tabsId} tabKey={String(dangXem)} shared active={recording.parts.length > 1}>
        {loi ? (
          <p className="kieu-body-admin text-muted-foreground">Không phát được bản ghi này. Hãy tải lại trang.</p>
        ) : (
          <div className="aspect-video w-full overflow-hidden rounded-[var(--radius-lg)] bg-black">
            {/* eslint-disable-next-line jsx-a11y/media-has-caption -- bản xem lại của giảng viên, không có bản chép lời để gắn `<track>` */}
            <video
              key={dangXem}
              ref={videoRef}
              src={urls[dangXem]}
              controls
              playsInline
              preload="metadata"
              className="h-full w-full"
              onLoadedMetadata={(e) => {
                const toi = tuaToiRef.current;
                tuaToiRef.current = null;
                if (toi !== null && toi > 0) e.currentTarget.currentTime = toi;
              }}
              onPlaying={() => {
                lanXinLaiRef.current = 0;
              }}
              onTimeUpdate={(e) => setChuongDang(chuongDangPhat(chuongHien, e.currentTarget.currentTime))}
              onError={() => void xinUrlMoi()}
            />
          </div>
        )}
      </TabPanel>
      {chuongHien.length > 0 ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Chương của bản ghi">
          {chuongHien.map((chuong, i) => (
            <Button
              key={chuong.start_sec}
              variant={i === chuongDang ? "primary" : "secondary"}
              size="sm"
              aria-current={i === chuongDang ? "true" : undefined}
              onClick={() => tuaToi(chuong.start_sec)}
            >
              <span className="tabular-nums">{formatCueTime(chuong.start_sec)}</span>
              <span>{chuong.title}</span>
            </Button>
          ))}
        </div>
      ) : null}
      <HangNutTai
        sessionId={sessionId}
        part={dangXem}
        downloads={downloads}
        error={downloadsError}
        rieng={rieng}
        riengError={riengError}
        timeZone={timeZone}
      />
    </div>
  );
}

function HangNutTai({
  sessionId,
  part,
  downloads,
  error,
  rieng,
  riengError,
  timeZone,
}: {
  readonly sessionId: number;
  readonly part: number;
  readonly downloads: RecordingDownloadPart[] | null;
  readonly error: boolean;
  readonly rieng: RecordingRiengFile[] | null;
  readonly riengError: boolean;
  readonly timeZone: string;
}) {
  if (error) return <p className="kieu-body-admin text-muted-foreground">Không tải được danh sách file. Hãy tải lại trang.</p>;
  if (downloads === null) return null;
  const phan = downloads.find((p) => p.part === part);
  return (
    <section aria-label="Tải về" className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {NUT_TAI.map(({ kind, nhan, thieu }) =>
          phan?.[kind] ? (
            <ButtonLink key={kind} variant="secondary" size="sm" href={recordingDownloadPath(sessionId, part, kind)}>
              {nhan}
            </ButtonLink>
          ) : (
            <Button key={kind} variant="secondary" size="sm" disabled title={thieu}>
              {nhan} · {thieu}
            </Button>
          ),
        )}
      </div>
      <p className="kieu-body-admin text-muted-foreground">Mỗi lần bấm tạo link mới, sống 5 phút, và được ghi nhật ký.</p>
      <FileKhacCuaBuoi
        sessionId={sessionId}
        part={part}
        variants={phan?.mp4_variants ?? []}
        rieng={rieng}
        error={riengError}
        timeZone={timeZone}
      />
    </section>
  );
}

function NhomTieuDe({ children }: { readonly children: string }) {
  return <p className="kieu-label-sm uppercase text-text-tertiary">{children}</p>;
}

/** Khối cuối thẻ Ghi hình, chỉ nhân sự. Không có gì để tải thì không render (cả khối, không chỉ nhóm). */
function FileKhacCuaBuoi({
  sessionId,
  part,
  variants,
  rieng,
  error,
  timeZone,
}: {
  readonly sessionId: number;
  readonly part: number;
  readonly variants: readonly string[];
  readonly rieng: RecordingRiengFile[] | null;
  readonly error: boolean;
  readonly timeZone: string;
}) {
  const [moHet, setMoHet] = useState(false);
  if (error) return <p className="kieu-body-admin text-muted-foreground">Không tải được danh sách file khác. Hãy tải lại trang.</p>;
  // 403 (không được tải) hoặc chưa tải xong: không có khối. Danh sách rỗng và không có bản tách khung: cũng không có khối.
  if (rieng === null) return null;
  const files = rieng;
  // Nhân sự trước, giữ nguyên thứ tự API trong từng nhóm.
  const tiengRieng = [...files.filter((f) => f.loai === LOAI_TIENG_RIENG)].sort((a, b) => Number(b.la_nhan_su) - Number(a.la_nhan_su));
  const khac = files.filter((f) => f.loai !== LOAI_TIENG_RIENG);
  const thuTu = (loai: string): number => {
    const i = NHAN_FILE_KHAC.findIndex((m) => m.loai === loai);
    return i === -1 ? NHAN_FILE_KHAC.length : i;
  };
  const khacXep = [...khac].sort((a, b) => thuTu(a.loai) - thuTu(b.loai));
  if (variants.length === 0 && tiengRieng.length === 0 && khacXep.length === 0) return null;

  const dangHien = moHet ? tiengRieng : tiengRieng.slice(0, SO_DONG_TIENG_RIENG_BAN_DAU);
  const conLai = tiengRieng.length - SO_DONG_TIENG_RIENG_BAN_DAU;
  return (
    <div aria-label="File khác của buổi" role="group" className="mt-2 flex flex-col gap-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="kieu-body-admin-strong text-text-primary">File khác của buổi</h3>
        <Badge badge={{ label: "Chỉ giảng viên lớp và quản trị", tone: "neutral" }} />
      </div>
      <p className="kieu-caption text-text-tertiary">
        Không hiện với học viên. Tiếng riêng và chat là dữ liệu cá nhân của người trong lớp: chỉ tải khi cần dựng clip hoặc soạn tài liệu.
      </p>

      {variants.length > 0 ? (
        <>
          <NhomTieuDe>Video tách khung</NhomTieuDe>
          <div className="flex flex-wrap gap-2">
            {variants.map((loai) => (
              <ButtonLink key={loai} variant="secondary" size="sm" href={recordingDownloadPath(sessionId, part, "mp4", loai)}>
                {NHAN_VIDEO_TACH[loai] ?? NHAN_VIDEO_KHAC}
              </ButtonLink>
            ))}
          </div>
        </>
      ) : null}

      {tiengRieng.length > 0 ? (
        <>
          <NhomTieuDe>{`Tiếng riêng từng người · ${tiengRieng.length} file`}</NhomTieuDe>
          <ul className="m-0 flex list-none flex-col p-0">
            {dangHien.map((file) => (
              <DongTiengRieng key={file.id} sessionId={sessionId} file={file} timeZone={timeZone} />
            ))}
          </ul>
          {conLai > 0 ? (
            <Button
              variant="secondary"
              size="sm"
              className="self-start"
              aria-expanded={moHet}
              onClick={() => setMoHet((truoc) => !truoc)}
            >
              {moHet ? "Thu gọn" : `Xem thêm ${conLai} người`}
            </Button>
          ) : null}
        </>
      ) : null}

      {khacXep.length > 0 ? (
        <>
          <NhomTieuDe>Khác</NhomTieuDe>
          <div className="flex flex-wrap gap-2">
            {khacXep.map((file) => (
              <ButtonLink key={file.id} variant="secondary" size="sm" href={recordingRiengDownloadPath(sessionId, file.id)}>
                {NHAN_FILE_KHAC.find((m) => m.loai === file.loai)?.nhan ?? NHAN_FILE_LA}
              </ButtonLink>
            ))}
          </div>
        </>
      ) : null}

      <p className="kieu-caption text-text-tertiary">Mỗi lần bấm tạo link mới, sống 5 phút, và được ghi nhật ký. Tên file tải về không có tên người.</p>
    </div>
  );
}

function DongTiengRieng({
  sessionId,
  file,
  timeZone,
}: {
  readonly sessionId: number;
  readonly file: RecordingRiengFile;
  readonly timeZone: string;
}) {
  const ten = file.ten_hien_thi ?? "Chưa rõ tên";
  const gio = file.bat_dau !== null && file.ket_thuc !== null ? formatTimeRange(file.bat_dau, file.ket_thuc, timeZone) : null;
  const dungLuong = file.dung_luong === null ? null : formatDungLuong(file.dung_luong);
  const thongTin = [gio, dungLuong].filter((phan): phan is string => phan !== null && phan !== "").join(" · ");
  return (
    <li className="flex flex-wrap items-center gap-3 border-b border-border py-2 last:border-b-0">
      <span className="kieu-body-admin-strong text-text-secondary">{ten}</span>
      {file.la_nhan_su ? <Badge badge={{ label: "Người đứng lớp", tone: "success" }} /> : null}
      <span className="flex-1" />
      {thongTin === "" ? null : <span className="kieu-caption tabular-nums text-text-tertiary">{thongTin}</span>}
      <ButtonLink variant="secondary" size="sm" aria-label={`Tải tiếng riêng của ${ten}`} href={recordingRiengDownloadPath(sessionId, file.id)}>
        Tải
      </ButtonLink>
    </li>
  );
}
