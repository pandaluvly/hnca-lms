"use client";

/**
 * Khối nộp bài của trang nộp bài riêng `/lop-cua-toi/[cohortId]/bai-tap/[assignmentId]` (DR D5/D6,
 * brief §17) — đề (`prompt_markdown`), hạn nộp, số lần còn lại, lịch sử các lần nộp kèm điểm/nhận xét
 * (R-06), và form nộp bài (chữ, link, file). Trang gọi chỉ dựng khối này khi bài đã mở
 * (`detail.assignment !== null`) — component KHÔNG tự kiểm điều kiện đó (gate ở chỗ gọi, component
 * nhận dữ liệu đã qua gate).
 *
 * Tự fetch R-06 (`getAssignmentSubmissions`) thay vì nhận qua prop — route này KHÔNG nằm trong
 * `GET /v1/me/cohort-sessions/:id`, và tách fetch ra đây giữ trang gọi không phải biết gì về vòng
 * đời "nộp bài xong thì tải lại lịch sử" của riêng khối này.
 *
 * DR D27, Plan H task H3 — nháp bài nộp lưu SERVER: tải CÙNG lượt với R-06 (`Promise.all`, cùng gate
 * truy cập D27), nạp vào ô soạn + ô link lúc mở trang; gõ ⇒ tự lưu 2 giây sau lần gõ cuối (không mỗi
 * phím); nút "Lưu nháp" lưu ngay; lưu lỗi KHÔNG chặn nộp bài (`nutTat` không phụ thuộc `savingState`).
 */

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { Upload } from "lucide-react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { FormattedText } from "@/components/ui/formatted-text";
import { ErrorState, LoadingState } from "@/components/ui/states";
import {
  ApiError,
  createAssignmentUploadIntent,
  getAssignmentDraft,
  getAssignmentSubmissions,
  isAbortError,
  putAssignmentDraft,
  submitAssignment,
} from "@/lib/api";
import { putFileToR2, submitAssignmentFlow, UPLOAD_FILE_ACCEPT, UploadFailedError, UploadRejectedError } from "@/lib/submit-flow";
import {
  DRAFT_STALE_ELSEWHERE_MESSAGE,
  SUBMIT_ASSIGNMENT_GENERIC_ERROR,
  SUBMIT_ASSIGNMENT_UPLOAD_FAILED,
  submitAssignmentErrorMessage,
  ASSIGNMENT_ENROLLMENT_NOT_ACTIVE,
} from "@/lib/messages";
import { submissionStatusBadge } from "@/lib/status";
import { formatFullDate, formatScore, formatTime } from "@/lib/format";
import { useAsync } from "@/lib/use-async";
import type { AssignmentDraft, SubmissionHistoryItem } from "@/lib/schemas";
import type { CohortSessionDetail } from "@/lib/schemas";

type AssignmentInfo = NonNullable<CohortSessionDetail["assignment"]>;

/**
 * D26 "tách gói (chỉ tải ở form nộp bài)" — `next/dynamic({ ssr: false })` đưa toàn bộ
 * `@tiptap/*` vào một chunk RIÊNG, chỉ tải khi `AssignmentSection` thật sự render (buổi đã release
 * VÀ có assignment). `ssr: false` vì TipTap tự thao tác DOM (ProseMirror view) — không cần/không
 * nên dựng ở server.
 *
 * ⚠️ KHAI Ở CẤP MODULE, KHÔNG TRONG THÂN COMPONENT: gọi `dynamic()` trong thân `AssignmentSection`
 * sẽ tạo một component LAZY MỚI mỗi lần render (mỗi lần gõ vào ô soạn ⇒ `AssignmentSection` re-render
 * ⇒ React coi đây là MỘT KIỂU COMPONENT KHÁC ⇒ gỡ + dựng lại `SubmissionEditor` mỗi phím — mất con
 * trỏ, mất focus, mất luôn nội dung đang gõ dở giữa hai lần render).
 */
const SubmissionEditor = dynamic(
  () => import("./SubmissionEditor").then((m) => m.SubmissionEditor),
  {
    ssr: false,
    loading: () => (
      <div
        aria-hidden="true"
        className="min-h-24 w-full animate-pulse rounded-[var(--radius)] border border-input bg-card"
      />
    ),
  },
);

/** D27 "2 giây sau lần gõ cuối". Export để test đọc CÙNG một nguồn, không đoán số (remediation
 * finding 3 — khoá đúng 2000ms, không phải "một lúc sau"). */
export const DRAFT_AUTOSAVE_DELAY_MS = 2000;

/**
 * Đồng hồ debounce tự lưu nháp — SEAM cho test, CÙNG KHUÔN `checkinClock`
 * (`components/staff/SessionCheckin.tsx`): test thay TRỰC TIẾP `setTimeout`/`clearTimeout` của đối
 * tượng này (KHÔNG đụng `globalThis.setTimeout`) để tránh làm treo bộ lập lịch effect của React khi
 * giả timer toàn cục — đã đo ở `SessionCheckin.spec.tsx` (giả `globalThis.setTimeout` khiến chính
 * React "bộ lập lịch effect bên trong `act()`" treo vô hạn ngay ở bước `userEvent.click`). Code sản
 * xuất chạy với timer THẬT theo mặc định dưới đây.
 */
export const draftAutosaveClock = {
  setTimeout: (fn: () => void, ms: number): ReturnType<typeof globalThis.setTimeout> => globalThis.setTimeout(fn, ms),
  clearTimeout: (id: ReturnType<typeof globalThis.setTimeout>): void => globalThis.clearTimeout(id),
};

/** D30 (`.ai/DR-web-hoc-vien-v1.md` §10) "nộp bài không chờ quá 3 giây" — trần chờ một `PUT` nháp
 * đang bay trước khi HUỶ nó (`AbortController`) và gửi `POST` nộp bài ngay, không đợi thêm. */
export const SUBMIT_WAIT_TIMEOUT_MS = 3000;

/**
 * Đồng hồ đếm trần chờ nộp bài — SEAM RIÊNG cho test, KHÔNG dùng chung với `draftAutosaveClock` dù
 * cùng khuôn: test cần khoá được HAI mốc thời gian ĐỘC LẬP (debounce tự lưu 2s, trần chờ nộp bài 3s)
 * mà không mốc nào lẫn vào mốc kia khi giả một trong hai (giả CHUNG một đồng hồ thì `advance()` cho
 * mốc này vô tình bắn luôn hẹn giờ của mốc kia nếu cả hai đang treo cùng lúc). Code sản xuất chạy
 * với timer THẬT theo mặc định dưới đây.
 */
export const submitWaitClock = {
  setTimeout: (fn: () => void, ms: number): ReturnType<typeof globalThis.setTimeout> => globalThis.setTimeout(fn, ms),
  clearTimeout: (id: ReturnType<typeof globalThis.setTimeout>): void => globalThis.clearTimeout(id),
};

type SectionData = {
  submissions: SubmissionHistoryItem[];
  draft: AssignmentDraft | null;
  /**
   * Review remediation HINT (Important, tương tác H1×H3) — `true` khi `GET .../draft` bị từ chối
   * bằng `403`/`404` (xem docstring ở nơi gán). `AssignmentSection` vẫn hiển thị đề bài + lịch sử
   * bình thường trong trạng thái này, chỉ KHÔNG tự lưu nháp (viết cũng sẽ bị từ chối cùng lý do).
   */
  draftUnavailable: boolean;
};

/** Lịch sử nộp dạng gọn (brief §17.4) khi `compact`; không thì trả nguyên danh sách. */
function HistoryDisclosure({
  compact,
  count,
  children,
}: {
  readonly compact: boolean;
  readonly count: number;
  readonly children: ReactNode;
}) {
  if (!compact) return <>{children}</>;
  return (
    <details className="rounded-[var(--radius)] border px-3">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 kieu-body-admin">
        <span>{count} lần nộp</span>
        <span className="font-medium text-primary underline">Xem</span>
      </summary>
      <div className="pb-3">{children}</div>
    </details>
  );
}

export function AssignmentSection({
  assignment,
  timezone,
  cohortId,
  compactHistory = false,
  statusFirst = false,
}: {
  readonly assignment: AssignmentInfo;
  readonly timezone: string;
  /**
   * D20 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) — lớp học viên đang xem, LUÔN có sẵn trong
   * URL của trang gọi (`/lop-cua-toi/:cohortId/...`). Truyền xuống cả bốn lời gọi
   * (`getAssignmentDraft`/`getAssignmentSubmissions`/`createUploadIntent`/`submitAssignment`) để
   * server hết đoán lớp khi một học viên có hai enrollment active cùng giáo trình.
   */
  readonly cohortId: number;
  /**
   * Brief §17.4 — `true`: thu lịch sử nộp vào một `<details>` ("N lần nộp", bấm "Xem" mới mở chi
   * tiết). `false` (mặc định): danh sách mở sẵn.
   */
  readonly compactHistory?: boolean;
  /**
   * Brief §17.3 — `true`: trạng thái lần nộp mới nhất, hạn nộp và số lượt còn đứng TRƯỚC đề bài.
   * `false` (mặc định): đề bài trước, dòng hạn nộp sau.
   */
  readonly statusFirst?: boolean;
}) {
  const router = useRouter();
  const draftKey = `${assignment.id}:${cohortId}`;
  const state = useAsync<SectionData>(`assignment-submissions:${assignment.id}:${cohortId}`, async () => {
    // D27 "gate truy cập nháp = gate nộp bài" — cùng lượt tải, cùng key `useAsync`: một lỗi THẬT
    // (vd buổi chưa mở, lớp không đúng, 401, mạng, 5xx) của MỘT TRONG HAI vẫn làm CẢ SECTION rơi vào
    // `ErrorState`, đúng gate đã kiểm ở `page.tsx` (assignment chỉ hiện khi buổi đã release) cộng
    // gate riêng của từng route con.
    //
    // Review remediation HINT (Important, tương tác H1×H3, `.ai/DR-web-hoc-vien-v1.md` §9/§10) —
    // NGOẠI LỆ DUY NHẤT: `403`/`404` của RIÊNG `GET .../draft`. `getMyAssignmentDraft` (H1) gate bằng
    // `ACTIVE_ONLY_ENROLLMENT_STATUSES` (chỉ `active`, D27), CHẶT HƠN gate của R-06/R-40 (chấp nhận
    // cả `completed`/`suspended`, D11) — một học viên `completed` mở lại một buổi ĐÃ RELEASE trước
    // đây (hợp lệ theo D11) bị draft GET từ chối dù R-06 đọc lịch sử bình thường. Đo được: `Promise.all`
    // cũ để lỗi đó làm SẬP CẢ SECTION (mất luôn đề bài `prompt_markdown` LẪN lịch sử `submission_text`
    // đã nộp, "Thử lại" không bao giờ thành công vì lỗi không phải tạm thời) — vi phạm D25 "đề bài …
    // mọi chỗ đang in prompt_markdown" và "chữ đã nộp trong lịch sử nộp". Sửa: CHỈ R-06 gate phần ĐỌC
    // của khối này; draft GET bị từ chối bằng ĐÚNG hai mã "không có quyền/không thấy" (403/404) ⇒ coi
    // như CHƯA CÓ NHÁP (`draft: null`) và đánh dấu `draftUnavailable` (đọc ở `scheduleAutosave`/
    // `saveDraftNow` bên dưới — KHÔNG tự lưu nháp trong trạng thái này, ghi cũng sẽ bị từ chối cùng
    // lý do, không đáng thử mỗi 2 giây). Lỗi KHÁC của draft GET (401, mạng, shape, 5xx) vẫn làm sập
    // section như cũ — không phải MỌI lỗi của draft GET đều vô hại, chỉ đúng hai mã của GATE này.
    const submissionsPromise = getAssignmentSubmissions(assignment.id, cohortId);
    const draftPromise: Promise<{ draft: AssignmentDraft | null; draftUnavailable: boolean }> = getAssignmentDraft(
      assignment.id,
      cohortId,
    )
      .then((draft) => ({ draft, draftUnavailable: false }))
      .catch((err: unknown) => {
        if (err instanceof ApiError && (err.kind === "forbidden" || err.kind === "not_found")) {
          return { draft: null, draftUnavailable: true };
        }
        throw err;
      });
    const [submissions, draftResult] = await Promise.all([submissionsPromise, draftPromise]);
    return { submissions, draft: draftResult.draft, draftUnavailable: draftResult.draftUnavailable };
  });

  const [file, setFile] = useState<File | null>(null);
  /** Markdown ĐANG SOẠN — nguồn cho `submissionText` lúc nộp VÀ cho tự lưu nháp. Nạp một lần từ
   * nháp server qua effect hydrate bên dưới (không phải lúc `useState` khởi tạo — dữ liệu async
   * chưa có ở lượt render đầu). */
  const [currentMarkdown, setCurrentMarkdown] = useState("");
  const [link, setLink] = useState("");
  const [dangGui, setDangGui] = useState(false);
  const [loiGui, setLoiGui] = useState<string | null>(null);
  // Review remediation B-T3 (finding "sau submit chỉ reset state React, DOM `<input type=file>` vẫn
  // giữ tên file cũ"): `<input type="file">` không cho JS gán `.value` sang một đường dẫn khác
  // (giới hạn bảo mật của trình duyệt), và kể cả gán `""` cũng không đồng bộ NGAY với việc chọn lại
  // ĐÚNG file cũ (một số trình duyệt coi "chọn lại file trùng tên" là không đổi, không bắn `onChange`
  // nếu input chưa thật sự rỗng). Đổi `key` ép React GỠ hẳn phần tử `<input>` cũ và DỰNG MỚI — cách
  // DUY NHẤT chắc chắn xoá cả state React lẫn giá trị DOM cùng lúc.
  const [fileInputKey, setFileInputKey] = useState(0);
  /** Bump sau khi nộp bài THÀNH CÔNG — CÙNG KHUÔN `fileInputKey`: đổi `key` của `<SubmissionEditor>`
   * ép React gỡ hẳn editor cũ (state ProseMirror sống NGOÀI React, không có cách "reset" nào khác
   * chắc chắn bằng remount) và dựng editor MỚI với nội dung rỗng (D27 "nộp thành công ⇒ ô trống"). */
  const [editorResetCount, setEditorResetCount] = useState(0);

  const [savingState, setSavingState] = useState<"idle" | "saving" | "saved" | "error" | "stale">("idle");
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const lyDoNopId = useId();

  const hydratedKeyRef = useRef<string | null>(null);
  const autosaveTimerRef = useRef<ReturnType<typeof draftAutosaveClock.setTimeout> | null>(null);
  /** Review remediation (finding 1, "ghost draft") — promise của lượt `putAssignmentDraft` ĐANG BAY
   * gần nhất, nếu có. `guiBai` phải ĐỢI promise này xong TRƯỚC KHI gửi `POST .../submissions`: một
   * `PUT` đã gửi đi (nút "Lưu nháp" hoặc hẹn giờ vừa bắn) mà response về SAU khi POST nộp bài đã
   * chạy xong sẽ TẠO LẠI nháp trên server — server chỉ xoá nháp TRONG transaction ghi bài
   * (`writeSubmission`, H1), không biết gì về một `PUT` khác đang bay tới SAU thời điểm đó. Huỷ hẹn
   * giờ CHƯA bắn (như code cũ đã làm) không đủ — nó không chặn được một request ĐÃ RỜI TRÌNH DUYỆT.
   * D30: `guiBai` nay chỉ ĐỢI promise này TỐI ĐA 3 giây (`SUBMIT_WAIT_TIMEOUT_MS`) rồi huỷ bằng
   * `inFlightAbortRef` thay vì đợi vô hạn. */
  const inFlightSaveRef = useRef<Promise<void> | null>(null);
  /** D30 — bộ huỷ CỦA ĐÚNG lượt `putAssignmentDraft` mà `inFlightSaveRef` đang trỏ tới, để `guiBai`
   * huỷ được đúng request đang bay khi hết hạn 3 giây. Luôn đi ĐÔI với `inFlightSaveRef` (gán/xoá
   * cùng lúc trong `startPut`). */
  const inFlightAbortRef = useRef<AbortController | null>(null);
  /** D30 "một PUT tại một thời điểm — chữ gõ thêm chỉ giữ bản MỚI NHẤT": đã có PUT đang bay thì một
   * lượt lưu MỚI (hẹn giờ debounce bắn, hoặc bấm "Lưu nháp") không gửi thêm request — chỉ GHI ĐÈ giá
   * trị ở đây; PUT đang bay xong sẽ tự bắn tiếp ĐÚNG MỘT PUT với bản mới nhất này (`startPut`'s
   * `.finally`), không xếp hàng từng phím. */
  const pendingLatestRef = useRef<{ markdown: string; link: string } | null>(null);
  /** D30 — bật TRONG SUỐT một lượt `guiBai` (từ lúc bấm "Nộp bài" tới khi xong, kể cả lỗi), tắt lại
   * ở `finally`. Dùng để phân biệt HAI ca của `409 DRAFT_STALE` (xem `startPut`): PUT gửi TRƯỚC lúc
   * bấm nộp (đang được `guiBai` CHỜ) mà về `409` ⇒ server đã đúng, im lặng; PUT về `409` lúc KHÔNG có
   * lượt nộp nào đang chạy ⇒ nơi khác vừa nộp bài, phải báo. Dùng `ref` (không phải state `dangGui`)
   * vì đây là closure ĐỌC LẠI ở thời điểm response VỀ, có thể trễ hơn nhiều render so với lúc PUT
   * xuất phát — `state` React đọc trong closure cũ sẽ kẹt giá trị của LÚC ĐỊNH NGHĨA, không phải lúc
   * response về. */
  const submittingRef = useRef(false);
  /** D30 "nhận 409 DRAFT_STALE: dừng tự lưu cho form đó" — một khi bật, `saveDraftNow` không gửi
   * thêm PUT nào nữa (kể cả bấm tay) cho tới khi trang được TẢI LẠI (câu báo yêu cầu đúng vậy). */
  const draftStaleRef = useRef(false);
  /** POST đã thành công nhưng R-06 chưa trả lịch sử MỚI. Trong cửa sổ này `soDongLichSu` vẫn là số
   * cũ, nên bất kỳ PUT nào cũng chỉ có thể nhận `DRAFT_STALE` giả; chỉ mở lại sau khi chính reload
   * đó settle với một `SectionData` mới. Khác `submittingRef`: lượt submit đã có thể vào `finally`
   * trước khi reload mạng xong. */
  const draftingClosedRef = useRef(false);
  const lastReadySectionDataRef = useRef<SectionData | null>(null);
  const readySectionData = state.status === "ready" ? state.data : null;

  // Nạp nháp vào state của CHA (dùng để tính "có nội dung chưa" cho nút Nộp, và làm payload lúc nộp)
  // — chỉ MỘT LẦN cho mỗi `draftKey`, canh bằng ref (không phải mảng deps rỗng: `useAsync` có thể
  // đổi `key` bên trong nếu `assignment`/`cohortId` đổi mà component không remount). Chạy lại trên
  // một `reload()` CÙNG key (stale-while-revalidate) sẽ KHÔNG ghi đè state đang gõ dở, vì ref đã ghi
  // nhận key đó từ lượt trước.
  useEffect(() => {
    if (readySectionData === null) return;
    // `useAsync.reload()` giữ data cũ trên màn trong lúc request bay, nên chỉ identity `data` MỚI
    // chứng minh R-06 đã settle. Không mở lifecycle ở một render state khác do POST vừa thành công.
    if (draftingClosedRef.current && lastReadySectionDataRef.current !== null && lastReadySectionDataRef.current !== readySectionData) {
      draftingClosedRef.current = false;
    }
    lastReadySectionDataRef.current = readySectionData;
    if (hydratedKeyRef.current === draftKey) return;
    hydratedKeyRef.current = draftKey;
    setCurrentMarkdown(readySectionData.draft?.submission_text ?? "");
    setLink(readySectionData.draft?.external_url ?? "");
  }, [readySectionData, draftKey]);

  // §6.3 — 401 THẮNG MỌI NHÁNH KHÁC, kể cả ở giữa một khối con của trang. Cùng luật
  // các trang học viên và `SessionRecordingForm`: phiên hết hạn thì đưa NGAY về đăng nhập, không để
  // khối này kẹt ở màn lỗi chung trong khi phần còn lại của trang vẫn đọc được.
  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  // Huỷ hẹn giờ tự lưu còn treo khi rời trang — D27 chỉ hẹn TRONG lúc còn ở màn này, không phải một
  // job nền sống ngoài vòng đời component.
  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current !== null) draftAutosaveClock.clearTimeout(autosaveTimerRef.current);
    };
  }, []);

  if (state.status === "loading") return <LoadingState />;
  if (state.status === "error") {
    return <ErrorState message={state.message} onRetry={state.reload} />;
  }

  const { submissions: lichSu, draft, draftUnavailable } = state.data;
  // `attempts_seen` của D29 là SỐ DÒNG lịch sử (kể cả bản `superseded`) — cùng con số server so ở
  // `putMyAssignmentDraft` (`findAttemptsSummary.rowsCount`). R-06 trả MỌI dòng của actor cho
  // assignment này, không phân trang (`me.controller.ts` — `next_cursor` luôn `null`).
  const soDongLichSu = lichSu.length;
  // Lượt đã dùng không tính bản `superseded` — cùng `findAttemptsSummary.attemptsCount`.
  const soLuotDaDung = lichSu.filter((s) => s.status !== "superseded").length;
  const soLuotConLai = Math.max(0, assignment.max_attempts - soLuotDaDung);
  // "đang có bài chờ chấm" — CÙNG predicate `SubmissionsRepository.findAttemptsSummary`: chỉ
  // `status === "submitted"`. Chờ chấm ⇒ được "Nộp lại": bản mới thay bản đang chờ, không tính thêm
  // lượt, nên hết lượt không chặn.
  const dangChoChan = lichSu.some((s) => s.status === "submitted");
  const hetLuot = soLuotConLai <= 0 && !dangChoChan;
  // Đã có lượt `passed` ⇒ không nộp thêm — cùng `findAttemptsSummary.hasPassed`; chờ chấm vẫn ưu tiên.
  const daDat = !dangChoChan && lichSu.some((s) => s.status === "passed");
  const coNoiDung = file !== null || currentMarkdown.trim() !== "" || link.trim() !== "";
  const lyDoTat = daDat
    ? "Bài này đã đạt — không nộp thêm."
    : hetLuot
      ? `Đã dùng hết ${assignment.max_attempts} lượt nộp cho bài này.`
      : null;
  const ghiChuNopLai = dangChoChan ? "Bản mới sẽ thay bản đang chờ chấm, không tính thêm lượt." : null;
  const chanThaoTac = dangGui || hetLuot || daDat;
  // `savingState` CỐ Ý không góp vào đây — D27 "lưu lỗi không chặn nộp": tự lưu hỏng vẫn phải bấm
  // Nộp được, chỉ khi thiếu nội dung/hết lượt/đang gửi mới khoá.
  const nutTat = chanThaoTac || !coNoiDung;
  // Chỉ thiếu nội dung (không đang gửi, còn lượt, chưa đạt) ⇒ nút còn focus được để đọc câu lý do ngay dưới.
  const chuaCoNoiDung = !chanThaoTac && !coNoiDung;

  /** D27 — huỷ hẹn giờ đang treo (nếu có) rồi gọi `PUT` với đúng cặp giá trị TẠI THỜI ĐIỂM gọi (tham
   * số, không đọc lại state — tránh closure cũ khi hàm này chạy TRỄ, sau khi hẹn giờ debounce đã
   * trôi qua nhiều lượt gõ). Dùng cho CẢ nút "Lưu nháp" (gọi thẳng) LẪN hẹn giờ debounce hết hạn.
   *
   * D30 "MỘT PUT tại một thời điểm" — đã có PUT đang bay (`inFlightSaveRef.current !== null`) thì
   * KHÔNG gửi thêm request: chỉ GHI ĐÈ `pendingLatestRef` bằng bản mới nhất (không xếp hàng từng
   * phím), trả về CHÍNH promise đang bay đó — PUT đang bay xong sẽ tự bắn tiếp đúng một PUT với bản
   * mới nhất này (`startPut`'s `.finally`).
   *
   * Review remediation H5 (defense-in-depth, cùng finding Blocking đã sửa TẬN GỐC ở
   * `SubmissionEditor.tsx::setEditable(!disabled, false)`) — chặn THÊM Ở ĐÂY khi `submittingRef.current`
   * (đang giữa một lượt `guiBai`): `guiBai` đã huỷ hẹn giờ + xoá `pendingLatestRef` TRƯỚC khi chờ/huỷ
   * PUT đang bay (D30 "huỷ hẹn giờ tự lưu, bỏ bản chờ gửi") — một lượt lưu nào đó cố gắng chạy GIỮA
   * LÚC ĐÓ (dù nguồn gốc đã chặn) không được phép hồi sinh một PUT/một bản coalesce mới, kẻo nó chạy
   * ĐỘC LẬP với POST sắp gửi và tạo lại đúng hình dạng "nháp ma".
   */
  function saveDraftNow(markdownValue: string, linkValue: string): Promise<void> {
    if (autosaveTimerRef.current !== null) {
      draftAutosaveClock.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    // D30 "dừng tự lưu" sau 409 DRAFT_STALE — không còn nháp nào đáng lưu nữa (trang cần tải lại).
    if (draftStaleRef.current) return Promise.resolve();
    // POST đã thành công, nhưng R-06 chưa làm mới số lượt mà client đang thấy — tuyệt đối không gửi
    // `attempts_seen` cũ trong cửa sổ này.
    if (draftingClosedRef.current) return Promise.resolve();
    // Xem docstring hàm — chặn defense-in-depth trong lúc đang nộp bài.
    if (submittingRef.current) return Promise.resolve();
    // Review remediation HINT (Important) — `GET .../draft` đã bị từ chối bằng 403/404 lúc mở trang
    // (gate hẹp hơn R-06, xem docstring `useAsync`/`draftUnavailable`) ⇒ `PUT` cũng sẽ bị từ chối
    // CÙNG lý do đó — không gửi để dò lại mỗi 2 giây/mỗi lần bấm "Lưu nháp".
    if (draftUnavailable) return Promise.resolve();
    if (inFlightSaveRef.current !== null) {
      pendingLatestRef.current = { markdown: markdownValue, link: linkValue };
      return inFlightSaveRef.current;
    }
    return startPut(markdownValue, linkValue);
  }

  /**
   * Bắn ĐÚNG MỘT `PUT` nháp — tách khỏi `saveDraftNow` để phần "PUT đang bay xong tự bắn tiếp bản
   * coalesce" (`.finally` bên dưới) gọi LẠI CHÍNH NÓ mà không đụng lại logic huỷ hẹn giờ/single-flight
   * của `saveDraftNow` (hẹn giờ debounce đã bị huỷ từ lượt gọi gốc, không có gì để huỷ thêm ở đây).
   *
   * Review remediation (finding 1, giữ nguyên từ H3) — TỰ ĐĂNG KÝ promise của chính mình vào
   * `inFlightSaveRef` trong suốt thời gian chạy, để `guiBai` đợi được lượt lưu ĐANG BAY trước khi gửi
   * POST nộp bài (xem docstring `inFlightSaveRef`). Canh bằng so sánh THAM CHIẾU trước khi xoá — cùng
   * khuôn "lượt lạc hậu không được ghi" của `useAsync`, `lib/use-async.ts`.
   *
   * D30 — mang thêm `attempts_seen: soDongLichSu` (số dòng lịch sử R-06 ĐANG HIỂN THỊ, D29) và một
   * `AbortController` RIÊNG cho lượt này (`inFlightAbortRef`) để `guiBai` huỷ được đúng request khi
   * hết hạn chờ 3 giây.
   */
  function startPut(markdownValue: string, linkValue: string): Promise<void> {
    setSavingState("saving");
    const controller = new AbortController();
    const attempt: Promise<void> = (async () => {
      try {
        await putAssignmentDraft(
          assignment.id,
          {
            cohort_id: cohortId,
            submission_text: markdownValue.trim() === "" ? undefined : markdownValue,
            external_url: linkValue.trim() === "" ? undefined : linkValue,
            attempts_seen: soDongLichSu,
          },
          { signal: controller.signal },
        );
        setSavingState("saved");
        setSavedAt(new Date());
      } catch (err) {
        // 401 thắng mọi nhánh khác — cùng luật §6.3 phía trên, áp riêng cho lượt lưu nháp (không đợi
        // lượt tải lại kế tiếp mới phát hiện phiên đã hết hạn).
        if (err instanceof ApiError && err.kind === "unauthorized") {
          router.replace("/dang-nhap");
          return;
        }
        // D30 — `guiBai` huỷ lượt này vì đã chờ đủ 3 giây (`SUBMIT_WAIT_TIMEOUT_MS`). Đây là HUỶ CHỦ
        // Ý, KHÔNG PHẢI lỗi lưu nháp thật.
        if (isAbortError(err)) {
          // Review remediation H5 (Minor) — bản trước `return` TRẦN, để nguyên `savingState` ở
          // "saving": nếu `submitAssignmentFlow` NGAY SAU ĐÓ (`guiBai`) LẠI THẤT BẠI (dễ xảy ra vì
          // mạng đang chậm — cùng lý do PUT đã phải huỷ), dòng trạng thái kẹt mãi "Đang lưu…" dù
          // không còn request nào đang chạy, và nháp thật sự CHƯA được lưu mà người dùng không biết
          // (D27 "dòng trạng thái"). Nộp thành công thì `guiBai` tự ghi đè về "idle" ngay sau đó
          // (D27 "ô trống"), nên nhánh này không lộ ra trong ca thành công — chỉ có tác dụng đúng lúc
          // cần: khi POST sau đó KHÔNG thành công.
          setSavingState("error");
          return;
        }
        if (err instanceof ApiError && err.code === "DRAFT_STALE") {
          draftStaleRef.current = true;
          pendingLatestRef.current = null; // "dừng tự lưu" — không còn gì để gộp/gửi tiếp.
          // PUT này gửi TRƯỚC lúc bấm nộp của CHÍNH trang này (đang được `guiBai` chờ,
          // `submittingRef.current === true`) ⇒ server đã đúng, im lặng (D30). Ngược lại ⇒ nơi khác
          // vừa nộp bài trong lúc trang này không hề đang nộp — phải báo.
          setSavingState(submittingRef.current ? "idle" : "stale");
          return;
        }
        // D27 "lưu lỗi không chặn nộp bài" — lỗi bị NUỐT Ở ĐÂY (không rethrow), nên `guiBai` đợi
        // `inFlightSaveRef.current` xong không bao giờ nhận một promise bị reject.
        setSavingState("error");
      }
    })();
    inFlightSaveRef.current = attempt;
    inFlightAbortRef.current = controller;
    // `.finally` gắn SAU KHI `attempt` đã gán xong — tham chiếu `attempt` trong callback ở đây hợp
    // lệ (khác việc đọc nó NGAY TRONG chính IIFE đang gán cho nó, TypeScript từ chối vì "used before
    // being assigned" dù đúng lúc chạy thật). `void` — không cần đợi thêm, lỗi (nếu có) đã bị nuốt
    // ở khối `catch` trên, callback này không bao giờ ném.
    void attempt.finally(() => {
      if (inFlightSaveRef.current === attempt) inFlightSaveRef.current = null;
      if (inFlightAbortRef.current === controller) inFlightAbortRef.current = null;
      // D30 "khi PUT #1 về ⇒ đúng một PUT tiếp theo mang bản mới nhất" — coalesce: có bản chờ gửi
      // (gõ tiếp/bấm "Lưu nháp" trong lúc lượt này đang bay) thì bắn NGAY một lượt mới với bản đó.
      // Review remediation H5 (defense-in-depth, xem docstring `saveDraftNow`) — KHÔNG bắn tiếp nếu
      // đang giữa một lượt `guiBai` (`submittingRef.current`): PUT này lẽ ra không có cơ hội tồn tại
      // (nguồn phát sinh đã chặn tận gốc, và `saveDraftNow`/`scheduleAutosave` cũng chặn), nhưng nếu
      // BẰNG CÁCH NÀO ĐÓ `pendingLatestRef` vẫn khác `null` ở đây thì đúng lúc `guiBai` đang chờ/vừa
      // gửi POST — bắn nó ra lúc này chạy ĐỘC LẬP với POST, đúng hình dạng "nháp ma". Bỏ luôn, không
      // giữ lại chờ submit xong (D30 "bỏ bản chờ gửi").
      const next = pendingLatestRef.current;
      pendingLatestRef.current = null;
      if (next !== null && !submittingRef.current && !draftingClosedRef.current) {
        void startPut(next.markdown, next.link);
      }
    });
    return attempt;
  }

  /** D27 "gõ ⇒ PUT sau 2 giây không gõ (không mỗi phím)" — huỷ hẹn giờ CŨ (nếu có) rồi đặt hẹn giờ
   * MỚI; chỉ khi 2 giây trôi qua KHÔNG có lượt gõ nào khác mới thật sự bắn `PUT`. Gõ liên tục ⇒ hẹn
   * giờ bị huỷ-đặt lại mỗi phím ⇒ đúng MỘT `PUT` sau lần gõ CUỐI. */
  function scheduleAutosave(markdownValue: string, linkValue: string): void {
    // D30 "dừng tự lưu" sau 409 DRAFT_STALE — không đặt hẹn giờ mới nữa.
    if (draftStaleRef.current) return;
    if (draftingClosedRef.current) return;
    // Review remediation H5 (defense-in-depth, xem docstring `saveDraftNow`) — không đặt hẹn giờ tự
    // lưu MỚI trong lúc đang giữa một lượt "Nộp bài" (`guiBai` đã huỷ hẹn giờ cũ TRƯỚC khi chờ/huỷ
    // PUT đang bay, D30 "huỷ hẹn giờ tự lưu"); một hẹn giờ đặt lại ở đây có thể bắn PUT SAU khi POST
    // đã xong.
    if (submittingRef.current) return;
    // Review remediation HINT (Important) — xem docstring `saveDraftNow`: `draftUnavailable` nghĩa
    // là chính GET nháp đã bị từ chối (403/404) lúc mở trang, ghi cũng sẽ bị từ chối cùng lý do.
    if (draftUnavailable) return;
    if (autosaveTimerRef.current !== null) draftAutosaveClock.clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = draftAutosaveClock.setTimeout(() => {
      autosaveTimerRef.current = null;
      void saveDraftNow(markdownValue, linkValue);
    }, DRAFT_AUTOSAVE_DELAY_MS);
  }

  async function guiBai(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // Khoá NGAY trước `await`, cùng luật `ReleaseSessionButton`/`SessionRecordingForm` (S-09) —
    // bấm Enter khi nút đã disabled vẫn kích hoạt `onSubmit` của `<form>` ở một số trình duyệt.
    if (nutTat) return;
    setDangGui(true);
    setLoiGui(null);
    // D30 — bật CẢ LƯỢT `guiBai` này, dùng để phân biệt hai ca `409 DRAFT_STALE` ở `startPut` (xem
    // docstring `submittingRef`).
    submittingRef.current = true;
    // Review remediation (finding 1, "ghost draft") — huỷ hẹn giờ CHƯA bắn (chặn một PUT MỚI xuất
    // hiện), RỒI CHỜ một PUT ĐÃ RỜI TRÌNH DUYỆT (nút "Lưu nháp" hoặc hẹn giờ vừa bắn) — D30 SỬA LẠI
    // câu này: KHÔNG còn đợi nó xong HẲN vô thời hạn (bản H3 cũ làm vậy), mà chờ TỐI ĐA
    // `SUBMIT_WAIT_TIMEOUT_MS` rồi HUỶ bằng `AbortController` (khối `if (pendingPut !== null)` ngay
    // dưới) trước khi gửi POST nộp bài. Lý do phải chờ (dù có trần) trước khi tiếp tục: PUT đó có
    // thể hoàn tất SAU khi POST đã chạy xong (server xoá nháp trong transaction ghi bài, H1
    // `writeSubmission`), và ghi ĐÈ LẠI y hệt nháp đó lên server ngay sau khi vừa bị xoá — "nháp ma"
    // không bao giờ tự mất — nếu không chờ/huỷ nó trước.
    if (autosaveTimerRef.current !== null) {
      draftAutosaveClock.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    // D30 "bỏ bản chờ gửi" — một bản coalesce (`pendingLatestRef`, xem `saveDraftNow`) đang chờ PUT
    // hiện tại xong để tự bắn tiếp KHÔNG được phép bắn nữa: nó sẽ chạy ĐỘC LẬP với POST sắp gửi,
    // đúng hình dạng "nháp ma" mà D29/D30 chặn. Xoá trước khi bắt đầu chờ PUT hiện tại bên dưới.
    pendingLatestRef.current = null;
    const pendingPut = inFlightSaveRef.current;
    if (pendingPut !== null) {
      // D30 "chờ PUT đang chạy tối đa 3 giây (quá hạn thì huỷ bằng AbortController)" — đua giữa PUT
      // tự xong và hẹn giờ `SUBMIT_WAIT_TIMEOUT_MS`; bên nào tới trước thắng, `resolve()` gọi hai lần
      // là vô hại (Promise chỉ settle một lần). `saveDraftNow`/`startPut` tự nuốt lỗi của chính nó
      // (D27 "lưu lỗi không chặn nộp", D30 nhánh `AbortError`) nên KHÔNG CẦN bắt lỗi ở đây.
      const aborter = inFlightAbortRef.current;
      await new Promise<void>((resolve) => {
        const timer = submitWaitClock.setTimeout(() => {
          aborter?.abort();
          resolve();
        }, SUBMIT_WAIT_TIMEOUT_MS);
        void pendingPut.finally(() => {
          submitWaitClock.clearTimeout(timer);
          resolve();
        });
      });
    }
    try {
      await submitAssignmentFlow(
        {
          file,
          submissionText: currentMarkdown.trim() === "" ? null : currentMarkdown.trim(),
          externalUrl: link.trim() === "" ? null : link.trim(),
          cohortId,
        },
        {
          createUploadIntent: (meta) => createAssignmentUploadIntent(assignment.id, meta),
          putFile: putFileToR2,
          submitAssignment: (body) => submitAssignment(assignment.id, body),
        },
      );
      // Đóng trước mọi state update/re-render hay `reload()`: editor có thể mở khoá rất nhanh,
      // trong khi R-06 vẫn đang trả danh sách cũ. Latch mở lại duy nhất ở effect khi data reload mới
      // đã tới, không theo `guiBai` finally.
      draftingClosedRef.current = true;
      // D27 "nộp thành công ⇒ ô trống (server đã xoá nháp)" — LỚP PHÒNG THỨ HAI, không phải chốt
      // chính (chốt chính là huỷ hẹn giờ + chờ/huỷ PUT đang bay Ở ĐẦU `guiBai`, xem comment trên):
      // nếu một hẹn giờ MỚI lỡ được đặt trong khoảng `submitAssignmentFlow` đang chạy (vd network
      // chậm cho một file lớn), huỷ nốt ở đây trước khi xoá state, tránh nó bắn sau khi ô đã trống.
      if (autosaveTimerRef.current !== null) {
        draftAutosaveClock.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      // D30 "sau khi nộp thành công: không gửi PUT nào nữa cho lượt soạn đó" — bỏ nốt một bản
      // coalesce có thể đã được ghi đè bởi một lượt gõ/PUT rơi vào giữa lúc `submitAssignmentFlow`
      // đang chạy (cùng lý do huỷ hẹn giờ ở trên). Editor sắp remount (đổi `key` ngay dưới) với
      // `initialMarkdown=""` — KHÔNG cần một cờ "nuốt lượt onChangeMarkdown đầu tiên" nữa (bản trước
      // có `suppressNextAutosaveRef`, ĐÃ BỎ): nguồn phát sinh sự kiện `onChangeMarkdown` giả lúc
      // remount là `SubmissionEditor.tsx::useEffect` gọi `editor.setEditable(disabled)` phát `update`
      // — đã chặn TẬN GỐC ở đó (`setEditable(!disabled, false)`, review remediation H5 Blocking),
      // không phải một sự kiện "tự sinh khi vừa dựng lại" như cờ cũ giả định sai.
      pendingLatestRef.current = null;
      draftStaleRef.current = false;
      setFile(null);
      setCurrentMarkdown("");
      setLink("");
      setSavingState("idle");
      setSavedAt(null);
      setEditorResetCount((k) => k + 1);
      // Đổi key ⇒ React remount `<input type="file">` — xoá SẠCH giá trị DOM (xem khai báo state ở
      // trên), không chỉ state React. Nếu không, người dùng chọn LẠI đúng file cũ có thể không kích
      // `onChange` (trình duyệt coi "không đổi"), và tên file cũ vẫn hiện dù đã nộp xong.
      setFileInputKey((k) => k + 1);
      // Cùng luật D4/§5.3 bước 3 — KHÔNG tự vẽ lịch sử mới ở client, tải lại R-06 từ server
      // (Focused verification Task 3: "gửi thành công ⇒ lịch sử tải lại").
      state.reload();
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") {
        router.replace("/dang-nhap");
        return;
      }
      // Review remediation B-T3 — hai loại lỗi upload cần phân biệt: `UploadRejectedError` (client
      // CHẶN TRƯỚC khi gọi mạng — MIME/dung lượng, tái dùng ĐÚNG câu server dùng cho cùng lý do qua
      // `submitAssignmentErrorMessage`) và `UploadFailedError` (PUT lên kho lưu trữ hỏng THẬT SỰ,
      // dù non-2xx hay mất mạng — câu "chưa nộp bài" riêng, không lẫn với câu MIME/dung lượng).
      if (err instanceof UploadRejectedError) {
        setLoiGui(submitAssignmentErrorMessage(err.code));
        return;
      }
      if (err instanceof UploadFailedError) {
        setLoiGui(SUBMIT_ASSIGNMENT_UPLOAD_FAILED);
        return;
      }
      if (err instanceof ApiError) {
        setLoiGui(submitAssignmentErrorMessage(err.code));
        return;
      }
      // Lỗi khác không đọc được kiểu gì (không `ApiError`, không phải hai lỗi upload ở trên) — vẫn
      // phải nói một câu, không để màn hình im lặng.
      setLoiGui(SUBMIT_ASSIGNMENT_GENERIC_ERROR);
    } finally {
      setDangGui(false);
      submittingRef.current = false;
    }
  }

  // `>=`: bản thay mang cùng `attempt_no` với bản `superseded` và API xếp nó đứng sau (`attempt_no`, `id` tăng dần).
  const latestSubmission = lichSu.reduce<(typeof lichSu)[number] | null>(
    (latest, s) => (latest === null || s.attempt_no >= latest.attempt_no ? s : latest),
    null,
  );
  // Lần nộp mới nhất ĐÃ CÓ nhận xét — có thể khác `latestSubmission` khi bản mới hơn đang chờ chấm.
  const latestReviewed = lichSu.reduce<(typeof lichSu)[number] | null>(
    (latest, s) => (s.review !== null && (latest === null || s.attempt_no > latest.attempt_no) ? s : latest),
    null,
  );
  const deadlineLine = (
    <p className={`tabular-nums kieu-caption text-muted-foreground ${statusFirst ? "" : "mt-2"}`}>
      {assignment.deadline !== null ? (
        <>
          Hạn nộp: {formatTime(assignment.deadline, timezone)} · {formatFullDate(assignment.deadline, timezone)}
        </>
      ) : (
        "Không có hạn nộp cố định."
      )}
      {daDat ? null : <>{" · "}Còn {soLuotConLai}/{assignment.max_attempts} lượt nộp</>}
    </p>
  );

  return (
    <div className="hn-vao-khoi space-y-4">
      <div>
        {/* DR D24/D25 (`.ai/DR-web-hoc-vien-v1.md` §9) — đề bài giờ hiển thị ĐỊNH DẠNG (đậm/nghiêng/
            danh sách/link), qua bộ hiển thị Markdown an toàn dùng chung `FormattedText`, thay
            `whitespace-pre-wrap` chữ thô cũ. */}
        {statusFirst ? (
          <div data-testid="assignment-status" className="mb-3 flex flex-wrap items-center gap-2">
            {latestSubmission !== null ? (
              <Badge badge={submissionStatusBadge(latestSubmission.status)} />
            ) : (
              <span className="kieu-caption font-medium">Chưa nộp</span>
            )}
            {deadlineLine}
          </div>
        ) : null}
        {statusFirst && latestReviewed?.review ? (
          // Kết quả chấm đứng ngay đầu, ngoài lịch sử thu gọn. `feedback_text` giữ chữ thô (D25).
          <div data-testid="latest-review" className="mb-3 rounded-[var(--radius)] border bg-card p-3">
            <p className="kieu-caption font-semibold text-muted-foreground">
              Nhận xét của giảng viên · Lần {latestReviewed.attempt_no}
            </p>
            {latestReviewed.review.score !== null ? (
              <p className="mt-1 tabular-nums kieu-than font-bold">Điểm: {formatScore(latestReviewed.review.score)}</p>
            ) : null}
            <p className="mt-1 whitespace-pre-line kieu-body-admin">{latestReviewed.review.feedback_text}</p>
            <p className="mt-1.5 tabular-nums kieu-caption text-muted-foreground">
              {latestReviewed.review.reviewer.ho_ten} · {formatTime(latestReviewed.review.reviewed_at, timezone)} ·{" "}
              {formatFullDate(latestReviewed.review.reviewed_at, timezone)}
            </p>
          </div>
        ) : null}
        <FormattedText text={assignment.prompt_markdown} />
        {statusFirst ? null : deadlineLine}
      </div>

      <div>
        <h3 className="mb-2 kieu-caption font-semibold text-muted-foreground">Lịch sử nộp bài</h3>
        {lichSu.length === 0 ? (
          <p className="kieu-body-admin text-muted-foreground">Chưa nộp lần nào.</p>
        ) : (
          <HistoryDisclosure compact={compactHistory} count={lichSu.length}>
          <ul className="list-none space-y-2 p-0">
            {lichSu.map((s) => {
              const badge = submissionStatusBadge(s.status);
              return (
                <li key={s.id} className="rounded-[var(--radius)] border p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="kieu-body-admin font-medium">Lần {s.attempt_no}</span>
                    <Badge badge={badge} />
                  </div>
                  <p className="mt-1 tabular-nums kieu-caption text-muted-foreground">
                    Nộp lúc {formatTime(s.submitted_at, timezone)} · {formatFullDate(s.submitted_at, timezone)}
                    {s.is_late ? " · Nộp muộn" : ""}
                  </p>
                  {/* DR D25 — "chữ đã nộp" (`submission_text`, R-06) qua CÙNG bộ hiển thị Markdown an
                      toàn với đề bài, KHÔNG dùng cho `feedback_text` bên dưới (giữ chữ thô, D25).
                      `null` khi lần nộp không có chữ (chỉ file/link) — không dựng khối rỗng. */}
                  {s.submission_text !== null ? <FormattedText text={s.submission_text} className="mt-1.5" /> : null}
                  {s.review !== null ? (
                    <p className="mt-1.5 kieu-caption">
                      {s.review.score !== null ? `Điểm: ${formatScore(s.review.score)} · ` : ""}
                      {s.review.feedback_text}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          </HistoryDisclosure>
        )}
      </div>

      {daDat ? (
        // Đã đạt thì không còn gì để nộp — trạng thái thay chỗ cả form, không dựng form bị khoá.
        <div data-testid="assignment-passed" className="rounded-[var(--radius)] border bg-card p-3">
          <p className="kieu-body-admin font-medium">{lyDoTat}</p>
        </div>
      ) : draftUnavailable ? (
        // Ghi danh đã kết thúc: server từ chối cả lưu nháp lẫn nộp bài, nên thay cả form như khối đã đạt.
        <div data-testid="assignment-not-active" className="rounded-[var(--radius)] border bg-card p-3">
          <p className="kieu-body-admin font-medium">{ASSIGNMENT_ENROLLMENT_NOT_ACTIVE}</p>
        </div>
      ) : (
        <form onSubmit={(e) => void guiBai(e)} className="space-y-2">
          <h3 className="kieu-caption font-semibold text-muted-foreground">Nộp bài</h3>
          {/* DR D26 — ô soạn thảo kiểu Word thay `<textarea>` chữ thô cũ, xuất Markdown tập con D24.
              `key={editorResetCount}` — CÙNG khuôn `fileInputKey`: đổi key ép remount để có ô TRỐNG
              đúng nghĩa sau khi nộp thành công (D27), không phải trông cậy vào một API "clear" nào của
              TipTap (state ProseMirror sống ngoài React). Nạp nội dung nháp CHỈ Ở LẦN MOUNT ĐẦU
              (`editorResetCount === 0`) — sau khi remount vì vừa nộp xong, ô phải rỗng, không phải nạp
              lại nháp cũ (server đã xoá nó trong `writeSubmission`). */}
          <SubmissionEditor
            key={editorResetCount}
            initialMarkdown={editorResetCount === 0 ? (draft?.submission_text ?? "") : ""}
            disabled={chanThaoTac}
            onChangeMarkdown={(markdown) => {
              setCurrentMarkdown(markdown);
              scheduleAutosave(markdown, link);
            }}
          />
          <Input
            type="url"
            label="Link bài làm"
            value={link}
            onChange={(e) => {
              const next = e.target.value;
              setLink(next);
              scheduleAutosave(currentMarkdown, next);
            }}
            disabled={chanThaoTac}
            placeholder="Hoặc dán link bài làm…"
          />
          {/*
           * Review remediation B-int-rem (finding "touch target") — trình chọn file NGUYÊN SINH đo
           * được 358×19, không có cách nào chỉnh chiều cao của chính nó bằng CSS (mỗi trình duyệt vẽ
           * nút "Choose File"/khung tên file khác nhau, và không cái nào theo `min-h-*`). Cách ĐÚNG,
           * không phải "cố ép chiều cao input": ẩn input THẬT (vẫn focus được — `sr-only`, KHÔNG
           * `hidden`/`display:none`, khác nhau đúng ở chỗ đó), bọc trong một `<label>` đóng vai nút
           * phụ ≥44×44 thật sự kiểm soát được bằng token. Nhãn nằm TRONG input mặc định click/Enter/
           * Space đều mở được hộp thoại chọn file (hành vi gốc của `<label>`+`<input type=file>`,
           * không cần JS thêm) — bàn phím vẫn tới được, không mất chức năng cũ.
           *
           * `focus-within:outline...` — global `:focus-visible { outline: 2px solid var(--ring);
           * outline-offset: 2px }` (`globals.css`) VẪN áp cho chính input, nhưng `sr-only` cắt nó ra
           * khỏi vùng nhìn thấy (`overflow:hidden`) nên vòng đó vô hình. Vẽ lại ĐÚNG giá trị đó
           * (2px, `--ring`, offset 2px) trên chính `<label>` khi input bên trong có focus bàn phím —
           * không bịa số mới, chỉ chuyển chỗ vẽ.
           *
           * `has-disabled:` — DESIGN-TOKENS §5: nền/viền/chữ tắt (cùng `button.tsx`), không có nút
           * `disabled` riêng ở đây (control là `<label>`, không nhận `disabled`) — dùng biến thể
           * `:has()` để đọc trạng thái CỦA INPUT BÊN TRONG.
           */}
          <label className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-[var(--radius)] border border-input bg-secondary px-3 kieu-body-admin font-medium text-secondary-foreground hover:bg-accent focus-within:outline focus-within:outline-2 focus-within:outline-ring focus-within:outline-offset-2 has-disabled:cursor-not-allowed has-disabled:border-border-disabled has-disabled:bg-surface-disabled has-disabled:text-text-on-disabled has-disabled:hover:bg-surface-disabled">
            <Upload aria-hidden="true" className="size-4" />
            Chọn file
            <input
              key={fileInputKey}
              type="file"
              accept={UPLOAD_FILE_ACCEPT}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              disabled={chanThaoTac}
              aria-label="Chọn file bài làm"
              className="sr-only"
            />
          </label>
          {/* Tên file đã chọn — trình duyệt vốn tự vẽ chữ này TRONG khung input nguyên sinh; ẩn input
              đi thì phải tự nói lại, không được để người dùng đoán đã chọn được file hay chưa. */}
          <p className="kieu-caption text-muted-foreground">{file !== null ? file.name : "Chưa chọn file"}</p>
          {/* Review remediation B-T3 — plan chỉ nhận MỘT file; nói rõ để không ai tưởng chọn nhiều
              file (input không có thuộc tính `multiple`) mà mất phần chọn thêm không lời giải thích. */}
          <p className="kieu-caption text-muted-foreground">Chỉ chọn được một file cho mỗi lần nộp.</p>
          {lyDoTat !== null ? <p className="kieu-caption text-muted-foreground">{lyDoTat}</p> : null}
          {ghiChuNopLai !== null ? <p className="kieu-caption text-muted-foreground">{ghiChuNopLai}</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={chanThaoTac}
              onClick={() => void saveDraftNow(currentMarkdown, link)}
            >
              Lưu nháp
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={chanThaoTac}
              aria-disabled={chuaCoNoiDung ? "true" : undefined}
              aria-describedby={chuaCoNoiDung ? lyDoNopId : undefined}
              loading={dangGui}
              loadingText="Đang nộp…"
            >
              <Upload aria-hidden="true" />
              {dangChoChan ? "Nộp lại" : "Nộp bài"}
            </Button>
            {/* D27 — dòng trạng thái tự lưu, đúng ba câu chốt trong DR. `role="status"` (vùng thông
                báo động, không cần focus). */}
            {savingState === "saving" ? (
              <span role="status" className="kieu-caption text-muted-foreground">
                Đang lưu…
              </span>
            ) : savingState === "saved" && savedAt !== null ? (
              <span role="status" className="tabular-nums kieu-caption text-muted-foreground">
                Đã lưu nháp lúc {formatTime(savedAt.toISOString(), timezone)}
              </span>
            ) : savingState === "error" ? (
              // D27 — lưu lỗi KHÔNG chặn nộp bài (`nutTat` không đọc `savingState`, xem khai báo ở trên).
              <span role="status" className="kieu-caption text-danger-ink">
                Chưa lưu được — thử lại.
              </span>
            ) : savingState === "stale" ? (
              // D30 — 409 DRAFT_STALE mà KHÔNG PHẢI PUT gửi trước lúc bấm nộp của chính trang này
              // (xem `startPut`) ⇒ nơi khác vừa nộp bài trong lúc đang gõ dở ở đây.
              <span role="status" className="kieu-caption text-danger-ink">
                {DRAFT_STALE_ELSEWHERE_MESSAGE}
              </span>
            ) : null}
          </div>
          {chuaCoNoiDung ? (
            <p id={lyDoNopId} className="kieu-body-admin text-muted-foreground">
              Anh/chị viết bài, dán link hoặc chọn file để nộp.
            </p>
          ) : null}
          {loiGui !== null ? <InlineAlert tone="danger">{loiGui}</InlineAlert> : null}
        </form>
      )}
    </div>
  );
}
