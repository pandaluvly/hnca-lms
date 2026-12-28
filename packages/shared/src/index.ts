// Kiểu dữ liệu dùng chung giữa hnca-api và hnca-bot — sửa 1 chỗ, không lệch.

export { redactSensitiveFields, REDACT_KEYS, PARTIAL_REDACT_KEYS, normalizeKey } from "./redact.util";
export { redactSecretsInText } from "./redact-text.util";
export { SESSION_RELEASE_LEAD_MINUTES } from "./session-timing";
export {
  effectiveSessionStatus,
  effectiveCohortStatus,
  sessionTimeFlags,
  sessionHasEnded,
  type SessionTimeFlags,
  type CohortSessionCounts,
} from "./session-state";
export {
  ZOOM_HOST_OPEN_BEFORE_MINUTES,
  sessionStaffReminderParagraphs,
  sessionStaffReminderSubject,
  type SessionStaffReminderInput,
  type SessionStaffRole,
} from "./session-staff-reminder";
export { SURVEY_FORM_BY_COURSE_SLUG, surveyFormForCourseSlug, type SurveyFormCode } from "./survey-form";
export { COURSE_LANDING_URL_BY_SLUG, courseLandingUrl } from "./course-landing";
export { DUONG_DAN_CHINH_SACH_QUYEN_RIENG_TU, MUC_GHI_HINH_ID, LINK_CHINH_SACH_GHI_HINH } from "./chinh-sach";
export { PROTECTED_R2_KEY_PREFIXES, ProtectedR2KeyError, isProtectedR2Key, assertNoProtectedR2Keys } from "./protected-r2-keys";
export {
  LESSON_PROGRESS_STATUSES,
  LESSON_PROGRESS_MISSING,
  deriveLessonProgress,
  type LessonProgressStatus,
  type LessonProgressMissing,
  type LessonProgressSignals,
  type DerivedLessonProgress,
} from "./lesson-progress-rules";
export {
  MP4_RECORDING_TYPE_PRIORITY,
  normalizeRecordingType,
  RECORDING_SEGMENT_GAP_MS,
  recordingPartKey,
  recordingPartKeyResolver,
  selectRecordingParts,
  type RecordingFileCandidate,
  type RecordingPart,
} from "./zoom-recording-parts";
export {
  RIENG_LOAI,
  RIENG_KEY_SEGMENT,
  isRiengKey,
  isRiengLoai,
  riengContentType,
  riengExtension,
  riengFolderOf,
  riengLoaiOfFolder,
  riengLoaiOfRecordingFile,
  riengObjectKey,
  riengTenHienThi,
  RIENG_TEN_HIEN_THI_MAX,
  type RiengChu,
  type RiengLoai,
} from "./zoom-recording-rieng";

export {
  CAT_TOI_DA_MOI_DAU_GIAY,
  CUA_SO_LOI_THOAI_GIAY,
  LY_DO_KHONG_RO_CHU,
  THOI_LUONG_CON_LAI_TOI_THIEU_GIAY,
  chuTronCue,
  clipVtt,
  dichGiayChuong,
  formatVttTimestamp,
  giayRaGioPhutGiay,
  laLyDoKhongRo,
  loiThoaiTrongKhung,
  parseVttCues,
  parseVttTimestamp,
  xetMocRo,
  type KhungCat,
  type LyDoKhongRo,
  type MocDeXuat,
  type MucChacChan,
  type VttCue,
} from "./video-cat";

export interface HocVien {
  id: number;
  telegram_user_id: number;
  ho_ten: string | null;
  lop_id: number | null;
  ngay_tham_gia: string;
  buoi_hien_tai: number;
}

export interface NopBai {
  id: number;
  hoc_vien_id: number;
  buoi: string;
  trang_thai: "du" | "so_sai";
  tom_tat: string | null;
  thoi_gian_nop: string;
}

export interface CauHoi {
  id: number;
  hoc_vien_id: number | null;
  noi_dung: string;
  chu_de_goi_y: string | null;
  buoi_lien_quan: string | null;
  thoi_gian: string;
}

export interface ChuyenGiaoVien {
  id: number;
  hoc_vien_id: number;
  cau_hoi_goc: string;
  ly_do_chuyen: "cau_kho" | "tranh_chap" | "nhay_cam" | null;
  mentor_phu_trach: string | null;
  trang_thai: "cho_xu_ly" | "da_tra_loi";
  thoi_gian: string;
}

export interface NguoiDangKy {
  id: number;
  ho_ten: string;
  sdt: string;
  email: string;
  vai_tro: string | null;
  nguon: string | null;
  khoa_hoc: string;
  so_luong_ve: number;
  ma_giam_gia: string | null;
  utm: Record<string, string> | null;
  anon_id: string | null;
  sess_id: string | null;
  thoi_gian: string;
}
