// Job cắt đầu/cuối video buổi học (`.ai/DR-cat-dau-cuoi-video-buoi-hoc.md` §5.1).
//
//   1. mở hồ sơ cho buổi mới có MP4 · 2. buổi đã đủ file sang tìm mốc · 3. tìm mốc cho MỘT buổi (Gemini) ·
//   4. cắt MỘT buổi (ffmpeg `-c copy`) · 5. báo chuông buổi cắt lỗi.
//
// Mọi lỗi giữ video lại (không bao giờ mở bản gốc vì lỗi). Log chỉ chứa mã, số và id; không bao giờ chứa lời thoại, câu AI
// trả về, URL ký hay khoá R2.

import { randomUUID } from "node:crypto";
import { mkdtemp, rm, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CUA_SO_LOI_THOAI_GIAY,
  chuTronCue,
  loiThoaiTrongKhung,
  parseVttCues,
  recordingPartKeyResolver,
  selectRecordingParts,
  xetMocRo,
  type LyDoKhongRo,
  type MocDeXuat,
  type RecordingPart,
  type VttCue,
} from "@hnca/shared";
import type { Pool } from "pg";
import type { Logger } from "pino";
import type { VideoCatJobConfig } from "../../config/constants.js";
import { withTransaction } from "../../db/tx.js";
import { findAlertRecipients, insertStaffNotification } from "../zoom-recording-copy/zoom-recording-copy.repository.js";
import { uuidFromString } from "../zoom-recording-copy/zoom-recording-copy.service.js";
import { AiError, type MocAi, type TimMocAi } from "./video-cat.ai.js";
import { MediaError, type MediaTools } from "./video-cat.media.js";
import {
  chuyenSangTimMoc,
  docFileBuoi,
  ghiDaMo,
  ghiFileCat,
  ghiKetQuaTimMoc,
  ghiLoiCat,
  gianhCat,
  gianhLoiCatChuaBao,
  gianhTimMoc,
  moHoSo,
  type BuoiCat,
  type BuoiTimMoc,
  type FileBuoi,
  type KetQuaTimMoc,
} from "./video-cat.repository.js";
import type { VideoCatStore } from "./video-cat.store.js";

export interface VideoCatDeps {
  readonly pool: Pool;
  readonly store: VideoCatStore;
  readonly media: MediaTools;
  /** `undefined` = không có khoá AI: mọi buổi vào hàng chờ duyệt với lý do `ai_loi`. */
  readonly timMocAi: TimMocAi | undefined;
  readonly logger: Logger;
  readonly config: VideoCatJobConfig;
  readonly tuMo: boolean;
  /** Thư mục tạm; mặc định `os.tmpdir()`. */
  readonly tmpRoot?: string;
  /** Byte trống của thư mục tạm; mặc định đọc `statfs`. Tiêm được CHỈ để test. */
  readonly freeBytes?: (dir: string) => Promise<number>;
}

/** Lùi mốc đầu chừng này giây trước câu mở lớp, và giữ thêm chừng này giây sau câu chào cuối, để không cụt chữ. */
export const DEM_DAU_GIAY = 2;
export const DEM_CUOI_GIAY = 3;
/** Câu tại mốc lưu tối đa chừng này ký tự (CHECK 081 cho phép 300). */
const CAU_TOI_DA = 300;
/** VTT lớn hơn chừng này byte thì không đọc (VTT 3 giờ thật ~300 KB). */
const VTT_TOI_DA_BYTE = 5 * 1024 * 1024;
/** URL ký cho ffprobe đo độ dài sống chừng này giây. */
const PROBE_URL_TTL_GIAY = 600;
/** Đĩa trống tối thiểu = chừng này lần kích thước file gốc (file gốc + file ra + faststart). */
const HE_SO_DIA = 2.5;

export interface TomTatNhip {
  moHoSo: number;
  sangTimMoc: number;
  daTimMoc: number;
  daCat: number;
  catLoi: number;
  baoChuong: number;
}

export async function chayNhip(deps: VideoCatDeps): Promise<TomTatNhip> {
  const tom: TomTatNhip = { moHoSo: 0, sangTimMoc: 0, daTimMoc: 0, daCat: 0, catLoi: 0, baoChuong: 0 };
  tom.moHoSo = await withTransaction(deps.pool, (client) => moHoSo(client));
  tom.sangTimMoc = await withTransaction(deps.pool, (client) => chuyenSangTimMoc(client, deps.config.choLoiThoaiMs));
  const buoiTim = await withTransaction(deps.pool, (client) => gianhTimMoc(client, deps.config.timReclaimAfterMs));
  if (buoiTim) {
    await timMocMotBuoi(deps, buoiTim);
    tom.daTimMoc = 1;
  }
  const buoiCat = await withTransaction(deps.pool, (client) => gianhCat(client, deps.config.catReclaimAfterMs));
  if (buoiCat) {
    if (await catMotBuoi(deps, buoiCat)) tom.daCat = 1;
    else tom.catLoi = 1;
  }
  tom.baoChuong = await baoChuongLoiCat(deps.pool);
  return tom;
}

// ---------------------------------------------------------------------------------------------------------------------
// Tìm mốc
// ---------------------------------------------------------------------------------------------------------------------

/** Phần MP4 của buổi (một bản mỗi đoạn ghi) và VTT Zoom (TRANSCRIPT, không có thì CC) của phần đầu và phần cuối. */
export function chonPhanVaLoiThoai(files: readonly FileBuoi[]): {
  parts: RecordingPart[];
  fileIdByKey: Map<string, string>;
  vttDau: FileBuoi | undefined;
  vttCuoi: FileBuoi | undefined;
} {
  const mp4 = files.filter((f) => f.fileType === "MP4");
  const parts = selectRecordingParts(
    mp4.map((f) => ({ id: f.id, meetingUuid: f.meetingUuid, recordingType: f.recordingType, recordingStart: f.recordingStart, r2Key: f.r2Key })),
  );
  const fileIdByKey = new Map(mp4.map((f) => [f.r2Key, f.id] as const));
  const keyOf = recordingPartKeyResolver(files.filter((f) => f.fileType === "MP4" || f.fileType === "TRANSCRIPT" || f.fileType === "CC"));
  const vttOf = (part: RecordingPart | undefined): FileBuoi | undefined => {
    if (!part) return undefined;
    const cungPhan = files.filter((f) => (f.fileType === "TRANSCRIPT" || f.fileType === "CC") && keyOf(f.meetingUuid, f.recordingStart) === part.partKey);
    return cungPhan.find((f) => f.fileType === "TRANSCRIPT") ?? cungPhan.find((f) => f.fileType === "CC");
  };
  return { parts, fileIdByKey, vttDau: vttOf(parts[0]), vttCuoi: vttOf(parts[parts.length - 1]) };
}

/** Mốc AI trả phải trùng giây bắt đầu (làm tròn xuống) của một cue trong khung đã gửi; không thì coi như không thấy. */
export function cueTaiMoc(cues: readonly VttCue[], moc: MocAi, tuGiay: number, denGiay: number): VttCue | undefined {
  if (moc.giay === null) return undefined;
  return cues.find((cue) => Math.floor(cue.startSec) === moc.giay && cue.endSec > tuGiay && cue.startSec < denGiay);
}

function catCau(cue: VttCue | undefined): string | null {
  if (!cue) return null;
  const text = chuTronCue(cue);
  if (text === "") return null;
  return text.length > CAU_TOI_DA ? `${text.slice(0, CAU_TOI_DA - 1)}…` : text;
}

async function docCues(deps: VideoCatDeps, file: FileBuoi | undefined): Promise<VttCue[] | null> {
  if (!file) return null;
  return parseVttCues(await deps.store.getText(file.r2Key, VTT_TOI_DA_BYTE));
}

async function doThoiLuong(deps: VideoCatDeps, r2Key: string, signal: AbortSignal): Promise<number> {
  return deps.media.probeDuration(await deps.store.signedGetUrl(r2Key, PROBE_URL_TTL_GIAY), signal);
}

async function timMocMotBuoi(deps: VideoCatDeps, buoi: BuoiTimMoc): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.config.aiTimeoutMs + 120_000);
  let kq: KetQuaTimMoc;
  try {
    kq = await tinhMoc(deps, buoi, controller.signal);
  } catch (error) {
    // Lỗi bất ngờ (đọc R2, đo độ dài…): vẫn đưa vào hàng chờ duyệt, video giữ nguyên.
    deps.logger.warn({ job: deps.config.name, sessionId: buoi.sessionId, errorCode: maLoi(error) }, "video cat: tìm mốc lỗi, chuyển chờ duyệt.");
    kq = {
      soDoanGhi: null,
      thoiLuongDauGiay: null,
      thoiLuongCuoiGiay: null,
      deXuatDauGiay: null,
      deXuatCuoiGiay: null,
      chacChanDau: null,
      chacChanCuoi: null,
      cauDau: null,
      cauCuoi: null,
      lyDo: ["ai_loi"],
      tuMo: false,
    };
  } finally {
    clearTimeout(timer);
  }
  const ghi = await withTransaction(deps.pool, (client) => ghiKetQuaTimMoc(client, buoi.sessionId, kq));
  deps.logger.info(
    {
      job: deps.config.name,
      sessionId: buoi.sessionId,
      ghi,
      tuMo: kq.tuMo,
      lyDo: kq.lyDo,
      soDoanGhi: kq.soDoanGhi,
      deXuatDauGiay: kq.deXuatDauGiay,
      deXuatCuoiGiay: kq.deXuatCuoiGiay,
    },
    "video cat: đã tìm mốc.",
  );
}

export async function tinhMoc(deps: VideoCatDeps, buoi: BuoiTimMoc, signal: AbortSignal): Promise<KetQuaTimMoc> {
  const files = await withTransaction(deps.pool, (client) => docFileBuoi(client, buoi.sessionId));
  const { parts, vttDau, vttCuoi } = chonPhanVaLoiThoai(files);
  const dauPart = parts[0];
  const cuoiPart = parts[parts.length - 1];
  if (!dauPart || !cuoiPart) throw new Error("no_parts");
  const thoiLuongDauGiay = await doThoiLuong(deps, dauPart.r2Key, signal);
  const thoiLuongCuoiGiay = cuoiPart === dauPart ? thoiLuongDauGiay : await doThoiLuong(deps, cuoiPart.r2Key, signal);

  const cuesDau = await docCues(deps, vttDau);
  const cuesCuoi = vttCuoi === vttDau ? cuesDau : await docCues(deps, vttCuoi);
  const khungDau = { tu: 0, den: Math.min(CUA_SO_LOI_THOAI_GIAY, thoiLuongDauGiay) };
  const khungCuoi = { tu: Math.max(0, thoiLuongCuoiGiay - CUA_SO_LOI_THOAI_GIAY), den: thoiLuongCuoiGiay };

  const coLoiThoai = (cuesDau?.length ?? 0) > 0 || (cuesCuoi?.length ?? 0) > 0;
  const base = { soDoanGhi: parts.length, thoiLuongDauGiay, thoiLuongCuoiGiay };
  const khongMoc = (lyDo: LyDoKhongRo[]): KetQuaTimMoc => ({
    ...base,
    deXuatDauGiay: null,
    deXuatCuoiGiay: null,
    chacChanDau: null,
    chacChanCuoi: null,
    cauDau: null,
    cauCuoi: null,
    lyDo: parts.length !== 1 ? ["nhieu_doan_ghi", ...lyDo] : lyDo,
    tuMo: false,
  });
  if (!coLoiThoai) return khongMoc(["khong_co_loi_thoai"]);
  if (!deps.timMocAi) return khongMoc(["ai_loi"]);

  // Giờ lớp dự kiến so với lúc bắt đầu ghi phần đầu.
  const batDauGhi = files.find((f) => f.r2Key === dauPart.r2Key)?.recordingStart ?? null;
  const gioBatDauDuKienGiay = batDauGhi === null ? null : (buoi.sessionDate.getTime() - batDauGhi.getTime()) / 1000;

  const aiController = new AbortController();
  const onAbort = (): void => aiController.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  const aiTimer = setTimeout(() => aiController.abort(), deps.config.aiTimeoutMs);
  let ai;
  try {
    ai = await deps.timMocAi(
      {
        loiThoaiDau: loiThoaiTrongKhung(cuesDau ?? [], khungDau.tu, khungDau.den),
        loiThoaiCuoi: loiThoaiTrongKhung(cuesCuoi ?? [], khungCuoi.tu, khungCuoi.den),
        gioBatDauDuKienGiay,
        thoiLuongDuKienPhut: buoi.durationMinutes,
      },
      aiController.signal,
    );
  } catch (error) {
    deps.logger.warn({ job: deps.config.name, sessionId: buoi.sessionId, errorCode: maLoi(error) }, "video cat: AI tìm mốc lỗi.");
    return khongMoc(["ai_loi"]);
  } finally {
    clearTimeout(aiTimer);
    signal.removeEventListener("abort", onAbort);
  }

  const cueDau = cueTaiMoc(cuesDau ?? [], ai.dau, khungDau.tu, khungDau.den);
  const cueCuoi = cueTaiMoc(cuesCuoi ?? [], ai.cuoi, khungCuoi.tu, khungCuoi.den);
  const deXuatDauGiay = cueDau ? Math.max(0, Math.floor(cueDau.startSec) - DEM_DAU_GIAY) : null;
  const deXuatCuoiGiay = cueCuoi ? Math.min(thoiLuongCuoiGiay, Math.ceil(cueCuoi.endSec) + DEM_CUOI_GIAY) : null;
  const dau: MocDeXuat = { giay: deXuatDauGiay, chacChan: ai.dau.chacChan };
  const cuoi: MocDeXuat = { giay: deXuatCuoiGiay, chacChan: ai.cuoi.chacChan };
  // Một đoạn ghi: thời lượng còn lại tính trên cùng file. Nhiều đoạn: lý do `nhieu_doan_ghi` đã đủ để xin duyệt.
  const lyDo = xetMocRo({ soDoanGhi: parts.length, thoiLuongGiay: thoiLuongCuoiGiay, dau, cuoi });
  const ro = lyDo.length === 0;
  if (ro && !deps.tuMo) lyDo.push("che_do_luon_hoi");
  return {
    ...base,
    deXuatDauGiay,
    deXuatCuoiGiay,
    chacChanDau: cueDau ? ai.dau.chacChan : null,
    chacChanCuoi: cueCuoi ? ai.cuoi.chacChan : null,
    cauDau: catCau(cueDau),
    cauCuoi: catCau(cueCuoi),
    lyDo,
    tuMo: ro && deps.tuMo,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Cắt
// ---------------------------------------------------------------------------------------------------------------------

export interface ViecCat {
  readonly recordingFileId: string;
  readonly r2Key: string;
  readonly tuGiay: number;
  readonly denGiay: number | null;
}

/**
 * Những file phải cắt theo mốc đã duyệt: mốc đầu (> 0) trên phần đầu, mốc cuối (khác null) trên phần cuối. Một đoạn ghi:
 * một file, cắt cả hai đầu. Rỗng = không cắt gì (duyệt mở nguyên bản).
 */
export function lapViecCat(parts: readonly RecordingPart[], fileIdByKey: ReadonlyMap<string, string>, buoi: Pick<BuoiCat, "duyetDauGiay" | "duyetCuoiGiay">): ViecCat[] {
  const dau = parts[0];
  const cuoi = parts[parts.length - 1];
  if (!dau || !cuoi) return [];
  const catDau = buoi.duyetDauGiay !== null && buoi.duyetDauGiay > 0 ? buoi.duyetDauGiay : null;
  const catCuoi = buoi.duyetCuoiGiay;
  const viec: ViecCat[] = [];
  const them = (part: RecordingPart, tuGiay: number, denGiay: number | null): void => {
    const id = fileIdByKey.get(part.r2Key);
    if (id === undefined) throw new Error("part_file_missing");
    viec.push({ recordingFileId: id, r2Key: part.r2Key, tuGiay, denGiay });
  };
  if (dau === cuoi) {
    if (catDau !== null || catCuoi !== null) them(dau, catDau ?? 0, catCuoi);
    return viec;
  }
  if (catDau !== null) them(dau, catDau, null);
  if (catCuoi !== null) them(cuoi, 0, catCuoi);
  return viec;
}

/** Khoá R2 của bản cắt: cạnh file gốc, đuôi ghi khung yêu cầu (mili giây) để mỗi lần duyệt khác mốc ra khoá khác. */
export function khoaBanCat(goc: string, viec: Pick<ViecCat, "tuGiay" | "denGiay">): string {
  const base = goc.replace(/\.mp4$/i, "");
  const den = viec.denGiay === null ? "het" : String(Math.round(viec.denGiay * 1000));
  return `${base}.cat-${Math.round(viec.tuGiay * 1000)}-${den}.mp4`;
}

async function catMotFile(deps: VideoCatDeps, buoi: BuoiCat, viec: ViecCat, signal: AbortSignal): Promise<void> {
  const size = await deps.store.headSize(viec.r2Key);
  if (size === null) throw new CatError("r2_goc_missing");
  const dir = await mkdtemp(join(deps.tmpRoot ?? tmpdir(), `video-cat-${buoi.sessionId}-`));
  try {
    const free = await (deps.freeBytes ?? docDiaTrong)(dir);
    if (free < size * HE_SO_DIA) throw new CatError("disk_low");
    const input = join(dir, `goc-${randomUUID()}.mp4`);
    const output = join(dir, `cat-${randomUUID()}.mp4`);
    await deps.store.downloadToFile(viec.r2Key, input, signal);
    const ra = await deps.media.cut(input, output, { tuGiay: viec.tuGiay, denGiay: viec.denGiay }, signal);
    const key = khoaBanCat(viec.r2Key, viec);
    await deps.store.uploadFile(key, output, { contentType: "video/mp4", signal });
    if ((await deps.store.headSize(key)) === null) throw new CatError("r2_upload_missing");
    // Khung THỰC TẾ của file ra: bắt đầu ở keyframe ffmpeg chọn, kết thúc = bắt đầu + độ dài đo lại.
    const denGiay = viec.denGiay === null ? null : ra.tuGiay + ra.thoiLuongGiay;
    await withTransaction(deps.pool, (client) =>
      ghiFileCat(client, { recordingFileId: viec.recordingFileId, sessionId: buoi.sessionId, r2Key: key, tuGiay: ra.tuGiay, denGiay }),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function docDiaTrong(dir: string): Promise<number> {
  const stats = await statfs(dir);
  return Number(stats.bavail) * Number(stats.bsize);
}

class CatError extends Error {
  constructor(readonly code: string) {
    super(`video cat: ${code}`);
    this.name = "CatError";
  }
}

export function maLoi(error: unknown): string {
  if (error instanceof CatError || error instanceof MediaError || error instanceof AiError) return error.code;
  const status = (error as { $metadata?: { httpStatusCode?: unknown } } | null)?.$metadata?.httpStatusCode;
  if (typeof status === "number") return `r2:http_${status}`;
  if (error instanceof Error && /^[a-z_]{1,40}$/.test(error.message)) return error.message;
  if (error instanceof Error && error.name === "AbortError") return "timeout";
  return "unexpected";
}

/** Cắt một buổi đã giành. Trả `true` khi đã mở cho học viên. */
async function catMotBuoi(deps: VideoCatDeps, buoi: BuoiCat): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.config.catTimeoutMs);
  try {
    const files = await withTransaction(deps.pool, (client) => docFileBuoi(client, buoi.sessionId));
    const { parts, fileIdByKey } = chonPhanVaLoiThoai(files);
    if (parts.length === 0) throw new CatError("no_parts");
    for (const viec of lapViecCat(parts, fileIdByKey, buoi)) await catMotFile(deps, buoi, viec, controller.signal);
    const ok = await withTransaction(deps.pool, (client) => ghiDaMo(client, buoi.sessionId));
    deps.logger.info({ job: deps.config.name, sessionId: buoi.sessionId, ghi: ok }, "video cat: đã cắt và mở cho học viên.");
    return ok;
  } catch (error) {
    const errorCode = controller.signal.aborted ? "cat_timeout" : maLoi(error);
    const trangThai = await withTransaction(deps.pool, (client) =>
      ghiLoiCat(client, buoi.sessionId, { errorCode, maxAttempts: deps.config.catMaxAttempts, retryAfterMs: deps.config.catRetryAfterMs }),
    );
    deps.logger.warn({ job: deps.config.name, sessionId: buoi.sessionId, errorCode, attempts: buoi.attempts + 1, trangThai }, "video cat: cắt lỗi, video vẫn giữ.");
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Báo chuông
// ---------------------------------------------------------------------------------------------------------------------

/** Báo chuông admin học vụ mỗi buổi vừa vào `loi_cat` (mỗi lần một thông báo). Chưa có người nhận ⇒ không đánh dấu. */
async function baoChuongLoiCat(pool: Pool): Promise<number> {
  return withTransaction(pool, async (client) => {
    const recipients = await findAlertRecipients(client);
    if (recipients.length === 0) return 0;
    const buoiLoi = await gianhLoiCatChuaBao(client);
    for (const buoi of buoiLoi) {
      const sourceEventId = uuidFromString(`video-cat-loi:${buoi.sessionId}:${Date.now()}`);
      const when = buoi.sessionDate.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", dateStyle: "short", timeStyle: "short" });
      for (const userId of recipients) {
        await insertStaffNotification(client, {
          userId,
          sourceEventId,
          type: "zoom.video_cat_failed",
          title: "Cắt video buổi học lỗi, học viên chưa xem được",
          body: `Video buổi ${when} của lớp "${buoi.cohortTitle ?? ""}" cắt lỗi nhiều lần nên vẫn đang giữ. Mở trang buổi để thử cắt lại.`,
          data: { cohort_id: Number(buoi.cohortId), cohort_session_id: Number(buoi.sessionId) },
        });
      }
    }
    return buoiLoi.length;
  });
}
