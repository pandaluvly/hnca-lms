"use client";

/**
 * Khối "Ghi hình buổi học" (T8): bản ghi cloud Zoom đã chép sang R2 phát bằng `<video>`; không có bản R2 thì hiện đúng
 * thứ `resolveRecordingDisplay` đã chọn (link giảng viên dán tay, hoặc câu chờ).
 *
 * URL R2 là URL ký sống ~300 giây. Phát dở mà hết hạn thì `<video>` bắn `error`: xin URL mới, thay `src`, tua về giây
 * đang xem. Quá `MAX_LIEN_TIEP_LOI_PHAT` lần liên tiếp không phát nổi thì dừng và báo lỗi — không xin URL vô hạn.
 * "Phát nổi" nghĩa là thời điểm phát đã đi qua mốc lúc lỗi gần nhất ít nhất `PHAT_TIEN_TOI_THIEU_GIAY`; nạp xong
 * metadata hay tua được thôi chưa đủ (URL có thể tải được metadata mà vẫn lỗi khi phát), nên bộ đếm không về 0 ở đó.
 *
 * Phụ đề (T9b): mỗi phần tải WebVTT của phần đó; có chữ thì gắn `<track>` vào `<video>` và hiện khung chữ chạy theo video
 * bên dưới. Chưa có chữ (404), không đủ quyền (403) hay lỗi tải thì không gắn track, không hiện khung, không báo lỗi.
 *
 * Chương (T12): chương đã duyệt hiện thành hàng nút dưới video khi đang xem phần 1 (giây của chương tính từ đầu phần 1);
 * bấm thì tua tới đó và phát. Chương đang phát được tô nổi.
 *
 * Trình phát: Plyr bọc chính `<video>` này (`PlyrPlayer.tsx`); chữ chìm nằm trong `div.plyr` để còn hiện khi Plyr
 * toàn màn hình. Plyr chưa nạp được thì `<video controls>` gốc vẫn dùng được.
 */

import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { TabList, TabPanel } from "@/components/ui/tabs";
import { ApiError, getSessionRecording, getSessionTranscript, sessionTranscriptPath } from "@/lib/api";
import {
  GHI_HINH_CHUA_XEM_DUOC,
  GHI_HINH_DANG_CHUAN_BI,
  GHI_HINH_DANG_TAI,
  GHI_HINH_LOI_PHAT,
  PHU_DE_TRACK_LABEL,
} from "@/lib/messages";
import type { SessionRecording, VideoChapter } from "@/lib/schemas";
import { resolveRecordingSource, type SessionMediaDisplay } from "@/lib/session-media";
import { useAsync } from "@/lib/use-async";
import { chuongDangPhat } from "@/lib/video-chapters";
import { activeCueIndex, formatCueTime, parseVtt, type VttCue } from "@/lib/vtt";
import { napPlyr, useDoubleTapSeek, usePlyr, type LoadPlyr } from "./PlyrPlayer";
import { SessionTranscriptPanel } from "./SessionTranscript";
import { SessionWatermark } from "./SessionWatermark";

/** Số lần `error` liên tiếp (chưa lần nào phát lại được) trước khi ngừng xin URL mới. */
export const MAX_LIEN_TIEP_LOI_PHAT = 3;

/** Phải phát qua mốc lúc lỗi gần nhất tối thiểu bấy nhiêu giây thì mới coi là đã phát nổi và đặt lại bộ đếm lỗi. */
export const PHAT_TIEN_TOI_THIEU_GIAY = 1;

/** Một phần bản ghi trong `<video>`: giữ URL hiện tại, xin lại khi `error`, khôi phục thời điểm đang xem. */
function SessionRecordingVideo({
  sessionId,
  initialParts,
  chapters,
  title,
  watermarkText,
  fetchRecording,
  fetchTranscript,
  loadPlyr,
}: {
  readonly sessionId: number;
  readonly initialParts: readonly { readonly part: number; readonly url: string }[];
  /** Chương đã duyệt, xếp theo giây, tính từ đầu phần 1. */
  readonly chapters: readonly VideoChapter[];
  readonly title: string;
  readonly watermarkText: string;
  readonly fetchRecording: (sessionId: number) => Promise<SessionRecording>;
  readonly fetchTranscript: (sessionId: number, part: number) => Promise<string>;
  readonly loadPlyr: LoadPlyr;
}) {
  const [urls, setUrls] = useState<Readonly<Record<number, string>>>(() =>
    Object.fromEntries(initialParts.map((p) => [p.part, p.url])),
  );
  const [dangXem, setDangXem] = useState(initialParts[0]?.part ?? 1);
  const [loi, setLoi] = useState(false);
  const tabsId = useId();
  const videoRef = useRef<HTMLVideoElement>(null);
  /** Thời điểm cần tua tới khi `src` mới nạp xong metadata; `null` = không có gì chờ khôi phục. */
  const tuaToiRef = useRef<number | null>(null);
  const lienTiepLoiRef = useRef(0);
  /** Thời điểm đang xem lúc lỗi gần nhất; phát vượt mốc này mới tính là tiến triển thật. */
  const mocLoiRef = useRef(0);
  const dangXinLaiRef = useRef(false);

  const [dongDangPhat, setDongDangPhat] = useState(-1);
  const [chuongDang, setChuongDang] = useState(-1);

  const vungPlyr = usePlyr(videoRef, loadPlyr, `${dangXem}:${loi}`);
  const onPointerUp = useDoubleTapSeek(videoRef);

  const soPhan = initialParts.length;
  const phanDau = initialParts[0]?.part ?? 1;
  const chuongHien = dangXem === phanDau ? chapters : [];

  const src = urls[dangXem];

  // Mọi lỗi (404 chưa có chữ, 403, mạng) đều thành "không có chữ": phụ đề là phần thêm, không được làm hỏng việc xem video.
  const transcript = useAsync(`session-transcript:${sessionId}:${dangXem}`, () => fetchTranscript(sessionId, dangXem));
  const cues = useMemo<readonly VttCue[]>(
    () => (transcript.status === "ready" ? parseVtt(transcript.data) : []),
    [transcript],
  );
  const coChu = cues.length > 0;

  function tuaToiDong(cue: VttCue): void {
    tuaToiGiay(cue.start);
  }

  function tuaToiGiay(giay: number): void {
    const v = videoRef.current;
    if (v === null) return;
    v.currentTime = giay;
    // Trình duyệt từ chối tự phát (chưa có thao tác người dùng, tab nền) thì chỉ tua, không báo lỗi.
    void Promise.resolve(v.play()).catch(() => undefined);
  }

  async function xinUrlMoi(): Promise<void> {
    if (dangXinLaiRef.current) return;
    dangXinLaiRef.current = true;
    try {
      lienTiepLoiRef.current += 1;
      if (lienTiepLoiRef.current > MAX_LIEN_TIEP_LOI_PHAT) {
        setLoi(true);
        return;
      }
      tuaToiRef.current = videoRef.current?.currentTime ?? 0;
      mocLoiRef.current = tuaToiRef.current;
      const moi = await fetchRecording(sessionId);
      const phanDangXem = moi.parts.find((p) => p.part === dangXem);
      if (moi.status !== "ready" || phanDangXem === undefined) {
        setLoi(true);
        return;
      }
      setUrls(Object.fromEntries(moi.parts.map((p) => [p.part, p.url])));
    } catch {
      setLoi(true);
    } finally {
      dangXinLaiRef.current = false;
    }
  }

  function doiPhan(part: number): void {
    if (part === dangXem) return;
    tuaToiRef.current = null;
    lienTiepLoiRef.current = 0;
    mocLoiRef.current = 0;
    setLoi(false);
    setDongDangPhat(-1);
    setChuongDang(-1);
    setDangXem(part);
  }

  if (loi) return <p className="kieu-body-admin text-muted-foreground">{GHI_HINH_LOI_PHAT}</p>;

  return (
    <div className="space-y-2">
      {soPhan > 1 ? (
        <TabList
          items={initialParts.map((p) => ({ key: String(p.part), label: `Phần ${p.part}` }))}
          value={String(dangXem)}
          onChange={(key) => doiPhan(Number(key))}
          baseId={tabsId}
          label="Các phần của ghi hình"
          shared
        />
      ) : null}
      <TabPanel baseId={tabsId} tabKey={String(dangXem)} shared active={soPhan > 1}>
        <div className="relative aspect-video w-full overflow-hidden rounded-[var(--radius-lg)] bg-black" onPointerUp={onPointerUp}>
          {/* Phần tử bọc có `key`: Plyr dời `<video>` vào `div.plyr` nên React phải gỡ nguyên khối bọc, không gỡ riêng `<video>`.
              `data-phu-de` cho CSS ẩn nút phụ đề khi phần này không có `<track>` (Plyr vẫn vẽ nút đó). */}
          <div key={dangXem} className="hn-plyr absolute inset-0" data-phu-de={coChu ? "co" : "khong"}>
            {/* Không `crossOrigin`: trình phát chỉ cần tải và phát, không đọc điểm ảnh/âm thanh — thêm vào là đòi CORS trên bucket. */}
            {/* eslint-disable-next-line jsx-a11y/media-has-caption -- `<track>` phụ đề chỉ có ở phần đã có bản chép lời (`coChu`), phần khác không có gì để gắn */}
            <video
              ref={videoRef}
              src={src}
              title={title}
              controls
              playsInline
              preload="metadata"
              className="h-full w-full"
              onLoadedMetadata={(e) => {
                const toi = tuaToiRef.current;
                tuaToiRef.current = null;
                if (toi !== null && toi > 0) e.currentTarget.currentTime = toi;
              }}
              onTimeUpdate={(e) => {
                const t = e.currentTarget.currentTime;
                if (lienTiepLoiRef.current > 0 && t >= mocLoiRef.current + PHAT_TIEN_TOI_THIEU_GIAY) {
                  lienTiepLoiRef.current = 0;
                }
                setDongDangPhat(activeCueIndex(cues, t));
                setChuongDang(chuongDangPhat(chuongHien, t));
              }}
              onError={() => void xinUrlMoi()}
            >
              {coChu ? (
                <track kind="subtitles" srcLang="vi" label={PHU_DE_TRACK_LABEL} src={sessionTranscriptPath(sessionId, dangXem)} default />
              ) : null}
            </video>
          </div>
          {vungPlyr === null ? <SessionWatermark text={watermarkText} /> : createPortal(<SessionWatermark text={watermarkText} />, vungPlyr)}
        </div>
      </TabPanel>
      {chuongHien.length > 0 ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Chương của ghi hình">
          {chuongHien.map((chuong, i) => (
            <button
              key={chuong.start_sec}
              type="button"
              aria-current={i === chuongDang ? "true" : undefined}
              onClick={() => tuaToiGiay(chuong.start_sec)}
              className={`inline-flex min-h-11 items-center gap-2 rounded-[var(--radius)] border px-3 kieu-body-admin ${
                i === chuongDang ? "border-primary bg-primary/10 font-medium text-primary" : "border-border text-foreground hover:bg-muted"
              }`}
            >
              <span className="tabular-nums text-muted-foreground">{formatCueTime(chuong.start_sec)}</span>
              <span>{chuong.title}</span>
            </button>
          ))}
        </div>
      ) : null}
      {coChu ? <SessionTranscriptPanel key={dangXem} cues={cues} activeIndex={dongDangPhat} onSeek={tuaToiDong} /> : null}
    </div>
  );
}

/** Kết quả lượt hỏi máy chủ: có trả lời, hoặc `404` (chưa có bản R2 nào để hỏi). */
type KetQuaHoi = { readonly kind: "co"; readonly data: SessionRecording } | { readonly kind: "khong_co" };

/**
 * Thân khối ghi hình. `fetchRecording` tiêm được để spec không đi qua mạng.
 *
 * Lượt hỏi máy chủ cho ba kiểu kết quả khác nhau, vì link giảng viên dán tay (`renderLegacy`) chỉ được hiện khi máy
 * chủ KHÔNG từ chối người xem:
 * - trả lời `200` ⇒ chọn nguồn như `resolveRecordingSource` (bản R2 thắng; `none` ⇒ hành vi cũ);
 * - `404` (chưa có bản R2) ⇒ hành vi cũ nguyên vẹn;
 * - `403` ⇒ API đã từ chối người này: không video, không link cũ, chỉ một câu trung tính;
 * - lỗi khác (mạng, 5xx, 401) ⇒ không biết quyền nên cũng không bung link cũ; báo lỗi để tải lại.
 */
export function SessionRecordingSection({
  sessionId,
  legacyDisplay,
  renderLegacy,
  title,
  watermarkText,
  fetchRecording = getSessionRecording,
  fetchTranscript = getSessionTranscript,
  loadPlyr = napPlyr,
}: {
  readonly sessionId: number;
  readonly legacyDisplay: SessionMediaDisplay;
  readonly renderLegacy: (display: SessionMediaDisplay) => ReactNode;
  readonly title: string;
  readonly watermarkText: string;
  readonly fetchRecording?: (sessionId: number) => Promise<SessionRecording>;
  readonly fetchTranscript?: (sessionId: number, part: number) => Promise<string>;
  /** Tiêm được để spec thay Plyr bằng lớp giả (Plyr không chạy được trong jsdom). */
  readonly loadPlyr?: LoadPlyr;
}) {
  const state = useAsync<KetQuaHoi>(`session-recording:${sessionId}`, async () => {
    try {
      return { kind: "co", data: await fetchRecording(sessionId) };
    } catch (error) {
      if (error instanceof ApiError && error.kind === "not_found") return { kind: "khong_co" };
      throw error;
    }
  });

  // Chờ lượt hỏi R2 xong rồi mới chọn nguồn: hiện link dán tay trước rồi đổi sang bản R2 sẽ làm trình phát nháy và đổi giữa chừng.
  if (state.status === "loading") return <p className="kieu-body-admin text-muted-foreground">{GHI_HINH_DANG_TAI}</p>;

  if (state.status === "error") {
    return <p className="kieu-body-admin text-muted-foreground">{state.forbidden ? GHI_HINH_CHUA_XEM_DUOC : GHI_HINH_LOI_PHAT}</p>;
  }

  const r2 = state.data.kind === "co" ? state.data.data : null;
  const source = resolveRecordingSource({ r2, legacy: legacyDisplay });
  switch (source.kind) {
    case "r2":
      return (
        <SessionRecordingVideo
          sessionId={sessionId}
          initialParts={source.parts}
          chapters={r2?.chapters ?? []}
          title={title}
          watermarkText={watermarkText}
          fetchRecording={fetchRecording}
          fetchTranscript={fetchTranscript}
          loadPlyr={loadPlyr}
        />
      );
    case "r2_processing":
      return <p className="kieu-body-admin text-muted-foreground">{GHI_HINH_DANG_CHUAN_BI}</p>;
    case "legacy":
      return <>{renderLegacy(source.display)}</>;
  }
}
