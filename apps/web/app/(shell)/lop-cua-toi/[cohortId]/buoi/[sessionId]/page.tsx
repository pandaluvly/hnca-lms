"use client";

/**
 * `/lop-cua-toi/[cohortId]/buoi/[sessionId]` — chi tiết một buổi (DR D2/D3, Plan B Task 2).
 *
 * Nguồn: **R-02** (`cohort.title`/`cohort.timezone` — `GET /v1/me/cohort-sessions/:id` KHÔNG trả
 * thông tin lớp, cùng lý do `lich-hoc/page.tsx` phải gọi R-02) + **`GET /v1/me/cohort-sessions/:id`**
 * (chi tiết buổi). `[cohortId]` trong URL chỉ dùng để tra `cohort.timezone`/tiêu đề và dựng liên
 * kết quay lại — bản thân route chi tiết tự suy cohort của buổi qua enrollment của actor
 * (`me.controller.ts::getCohortSessionDetail` docstring), không nhận `cohortId` làm tham số lọc.
 *
 * Chưa release: CHỈ giờ học + câu giải thích, KHÔNG đọc bất kỳ field nội dung nào (`description`,
 * `resources`, `video`, `recording`) — nhánh `!detail.is_released` return SỚM, tách hẳn khỏi nhánh
 * bên dưới. Đây là lý do cấu trúc, không phải quy ước bằng mắt: counterexample plan nêu đích danh
 * là `description ?? "Chưa có mô tả"` — cách viết đó CHỈ xảy ra được nếu nhánh chưa-release và nhánh
 * đã-release dùng CHUNG một đoạn JSX, nên ở đây cố tình KHÔNG dùng chung.
 *
 * `404 NOT_FOUND` của `GET .../cohort-sessions/:id` (buổi không tồn tại, hoặc thuộc lớp actor không
 * còn enrollment `active` — server gộp hai ca này, §8b.2 nguyên tắc 2) là MỘT KẾT CỤC HỢP LỆ của
 * route này, không phải lỗi hệ thống — review độc lập B-T2 bắt bản đầu để nó rơi thẳng xuống
 * `ErrorState` chung (không lối ra, nút "Thử lại" vô nghĩa vì bấm lại vẫn 404).
 * Bắt riêng trong fetcher, gộp chung với ca "cohortId trong URL không khớp lớp nào" — cả hai cùng
 * đi tới MỘT `EmptyState` bên trong shell.
 */

import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { SESSION_RELEASE_LEAD_MINUTES } from "@hnca/shared";
import { ChuaVaoDuocLop, khongVaoDuocLop } from "@/components/course/ChuaVaoDuocLop";
import { SessionJoinCard } from "@/components/course/SessionJoinCard";
import { SessionVideoEmbed } from "@/components/course/SessionMediaEmbed";
import { NEO_GHI_HINH } from "@/components/course/BuoiDaHocGanNhat";
import { SessionRecordingSection } from "@/components/course/SessionRecording";
import { SessionResourceList } from "@/components/course/SessionResourceList";
import { InlineAlert } from "@/components/ui/alert";
import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { BUOI_GIO_LOI, FORBIDDEN_HOC_VIEN } from "@/lib/messages";
import { ApiError, getCohortSessionDetail, getMyAssignments, getMyEnrollments, getMyHocBu } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { computeAssignmentDisplayStatus } from "@/lib/assignment-status";
import { assignmentStatusBadge, sessionBadge, sessionBadgeAt, type StatusBadge } from "@/lib/status";
import { LINK_CHINH_SACH_GHI_HINH } from "@/lib/chinh-sach";
import { tieuDeBuoi } from "@/lib/staff-session";
import type { CohortSessionDetail, MyAssignment } from "@/lib/schemas";
import { isSelfPaced } from "@/lib/delivery-mode";
import { formatFullDate, formatSessionWhen, formatTime, timezoneLabel } from "@/lib/format";
import { resolveRecordingDisplay, resolveVideoDisplay, type SessionMediaDisplay } from "@/lib/session-media";
import { MeFailed } from "@/components/shell/MeFailed";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { useReportCohortDeliveryMode, useShellSession } from "@/lib/shell-session";
import { danhXungTuMe } from "@/lib/cach-goi";
import { useAsync } from "@/lib/use-async";
import { cn } from "@/lib/utils";
import { buildWatermarkText } from "@/lib/watermark-text";
import { KHUNG_HEP } from "@/lib/page-width";

/** Cùng nhịp với `CohortHomePage` — đủ để khối "đã kết thúc chưa" tự đổi mà không cần tải lại trang. */
const CLOCK_TICK_MS = 30_000;

const PAGE_WIDTH = `${KHUNG_HEP} py-4`;
const MISSING_COMPLETION_LABEL = {
  video: "xem hết video",
  submission: "nộp bài",
  passed: "bài nộp được chấm đạt",
  manual: "giảng viên xác nhận",
} as const;
/** Lớp `live` dùng khoá `video` của API cho điều kiện ĐIỂM DANH (`lesson-progress.rules.ts`), không phải xem video. */
const MISSING_VIDEO_LABEL_LIVE = "điểm danh buổi học";

const CHIP_CHUA: StatusBadge = { label: "Chưa", tone: "neutral" };
const CHIP_DA_XONG: StatusBadge = { label: "Đã xong", tone: "success" };

function hoaChuDau(text: string): string {
  return text.charAt(0).toLocaleUpperCase("vi-VN") + text.slice(1);
}

/**
 * Thẻ "Để hoàn thành buổi này". `lesson_progress` chỉ cho biết điều kiện CÒN THIẾU (`missing`) và trạng thái chung:
 * mỗi điều kiện thiếu là một hàng "Chưa"; buổi đã `completed` ⇒ một hàng "Đã xong" cho cả buổi (không có hàng nào theo
 * từng điều kiện vì API không nói chính sách hoàn thành đòi những gì). Buổi chưa xong mà `missing` rỗng ⇒ không vẽ thẻ.
 */
function CompletionCard({ progress, selfPaced }: { readonly progress: CohortSessionDetail["lesson_progress"]; readonly selfPaced: boolean }) {
  const rows: { readonly key: string; readonly label: string; readonly chip: StatusBadge }[] =
    progress.status === "completed"
      ? [{ key: "completed", label: "Hoàn thành buổi học", chip: CHIP_DA_XONG }]
      : progress.missing.map((item) => ({
          key: item,
          label: hoaChuDau(item === "video" && !selfPaced ? MISSING_VIDEO_LABEL_LIVE : MISSING_COMPLETION_LABEL[item]),
          chip: CHIP_CHUA,
        }));
  if (rows.length === 0) return null;
  return (
    <SectionCard title="Để hoàn thành buổi này">
      <ul className="divide-y divide-border">
        {rows.map((row) => (
          <li key={row.key} className="kieu-than flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
            <span className="min-w-0">{row.label}</span>
            <Badge badge={row.chip} className="shrink-0" />
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

/**
 * Đưa neo `#<id>` của URL vào khung nhìn khi khối mang neo đó vừa render. Trang tải dữ liệu phía client nên trình duyệt
 * chạy việc cuộn theo hash trước khi khối tồn tại; effect chỉ chạy lúc khối mount nên chỉ cuộn một lần, không giật
 * người đọc về lại mỗi nhịp đồng hồ.
 */
function CuonToiNeo({ neo }: { readonly neo: string }) {
  useEffect(() => {
    if (window.location.hash !== `#${neo}`) return;
    document.getElementById(neo)?.scrollIntoView({ block: "start" });
  }, [neo]);
  return null;
}

/** Bằng chứng biên dịch rằng mọi nhánh `SessionMediaDisplay` đã được xử lý (cùng khuôn `DynamicPrimaryCard`). */
function assertNever(x: never): never {
  throw new Error(`Trạng thái media chưa xử lý: ${String(x)}`);
}

/**
 * Thân của một khối media (`video` hoặc `recording`) — DÙNG CHUNG cho cả hai, vì cả hai đọc CÙNG
 * kiểu `SessionMediaDisplay` (`lib/session-media.ts`). Chỉ gọi khi `display.kind !== "none"` (chỗ
 * gọi tự lọc — xem hai chỗ dùng bên dưới), nên nhánh `"none"` ở đây chỉ là NGỪA, không phải đường đi
 * thật.
 */
function MediaBody({
  display,
  title,
  watermarkText,
  cohortId,
  lessonId,
  hocTaiCho = false,
}: {
  display: SessionMediaDisplay;
  title: string;
  watermarkText: string;
  cohortId: number;
  lessonId: number;
  /** Buổi chỉ học tại chỗ (có địa điểm, không có phòng online): có thể không ghi hình, nên không hứa trước. */
  hocTaiCho?: boolean;
}) {
  switch (display.kind) {
    case "embed":
      return <SessionVideoEmbed media={display.media} title={title} watermarkText={watermarkText} cohortId={cohortId} lessonId={lessonId} />;
    case "cloudflare_stream_pending":
      // DR D3: v1 chưa phát được, nói thẳng, không giả vờ.
      return <p className="kieu-body-admin text-muted-foreground">Video sẽ có ở bản sau.</p>;
    case "unplayable":
      // Review độc lập B-T2: `video_id` sai hình dạng (hoặc provider lạ) → trạng thái AN TOÀN,
      // không cố dựng iframe từ dữ liệu không tin được.
      return <p className="kieu-body-admin text-muted-foreground">Không phát được video này.</p>;
    case "awaiting_recording":
      // Chỉ `recording` mới trả kind này — buổi đã kết thúc mà chưa có recording: PHẢI nói ra
      // (Behaviour Task 2), không được ẩn cả khối.
      return hocTaiCho ? (
        <p className="kieu-body-admin text-muted-foreground">Buổi học tại lớp này chưa có ghi hình.</p>
      ) : (
        <p className="kieu-body-admin text-muted-foreground">Ghi hình buổi học sẽ có sau khi giảng viên cập nhật.</p>
      );
    case "none":
      return null;
    default:
      return assertNever(display);
  }
}

/**
 * Brief §16.1/§42 — trang buổi chỉ tóm tắt bài tập (tên, hạn, trạng thái, số lượt); đề, ô soạn và
 * lịch sử nộp nằm ở trang nộp bài riêng (`/lop-cua-toi/[cohortId]/bai-tap/[assignmentId]`).
 *
 * Trạng thái và số lượt đọc từ R-05 (`summary`). R-05 lỗi (khác 401) ⇒ `summary === null`: thẻ vẫn
 * hiện tên, hạn và nút mở trang nộp bài, không hiện trạng thái.
 */
function SessionAssignmentCard({
  assignment,
  summary,
  cohortId,
  timezone,
}: {
  readonly assignment: NonNullable<CohortSessionDetail["assignment"]>;
  readonly summary: MyAssignment | null;
  readonly cohortId: number;
  readonly timezone: string;
}) {
  const deadline = summary?.deadline ?? assignment.deadline;
  const badge =
    summary !== null
      ? assignmentStatusBadge(
          computeAssignmentDisplayStatus({
            latestStatus: summary.latest_submission?.status ?? null,
            isOverdue: summary.is_overdue,
          }),
        )
      : null;
  const daNop = summary !== null && summary.attempts_used > 0;
  return (
    <SectionCard title="Bài về nhà">
      <div data-testid="session-assignment-card" className="rounded-[var(--radius)] border p-3">
        <div className="flex items-start justify-between gap-3">
          <p className="kieu-than min-w-0 font-medium">{assignment.title}</p>
          {badge !== null ? <Badge badge={badge} className="shrink-0" /> : null}
        </div>
        <p className="kieu-caption mt-1 tabular-nums text-muted-foreground">
          {deadline !== null ? (
            <>
              Hạn nộp: {formatTime(deadline, timezone)} · {formatFullDate(deadline, timezone)}
            </>
          ) : (
            "Không có hạn nộp cố định"
          )}
        </p>
        {summary !== null && summary.latest_submission?.status !== "passed" ? (
          <p className="kieu-caption mt-1 text-muted-foreground">
            Còn {summary.attempts_remaining}/{summary.max_attempts} lượt nộp
          </p>
        ) : null}
        <Link
          href={`/lop-cua-toi/${cohortId}/bai-tap/${assignment.id}`}
          className="kieu-label mt-3 inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius)] bg-primary px-4 text-primary-foreground hover:bg-primary-ink"
        >
          {daNop ? "Xem bài nộp" : "Làm bài"}
        </Link>
      </div>
    </SectionCard>
  );
}

/**
 * R-05 của lớp, lọc đúng bài của buổi. Lỗi khác 401 không làm hỏng trang buổi — thẻ bài tập tự
 * thu về dạng không có trạng thái.
 */
async function loadAssignmentSummary(cohortId: number, assignmentId: number): Promise<MyAssignment | null> {
  try {
    const all = await getMyAssignments(cohortId);
    return all.find((a) => a.assignment_id === assignmentId && a.cohort_id === cohortId) ?? null;
  } catch (err) {
    if (err instanceof ApiError && err.kind === "unauthorized") throw err;
    return null;
  }
}

/**
 * Múi giờ của lớp chứa buổi khi buổi này là buổi học bù đang hiệu lực của học viên ở lớp `cohortId`.
 * `timeZone = null` chỉ khi lịch học bù tải được và KHÔNG có buổi này (chắc chắn không phải buổi học bù,
 * trang dùng múi giờ lớp của học viên). Không tải được lịch học bù ⇒ `loi`: chưa biết buổi có phải học bù
 * hay không nên không được đoán múi giờ.
 */
type HocBuZone = { readonly status: "ok"; readonly timeZone: string | null } | { readonly status: "loi" };

async function loadHocBuTimeZone(cohortId: number, sessionId: number): Promise<HocBuZone> {
  try {
    const items = await getMyHocBu(cohortId);
    return { status: "ok", timeZone: items.find((item) => item.buoi_bu.id === sessionId)?.buoi_bu.timezone ?? null };
  } catch (err) {
    if (err instanceof ApiError && err.kind === "unauthorized") throw err;
    return { status: "loi" };
  }
}

export default function SessionDetailPage({
  params,
}: {
  params: Promise<{ cohortId: string; sessionId: string }>;
}) {
  const { cohortId, sessionId } = use(params);
  const router = useRouter();
  const cid = Number(cohortId);
  const sid = Number(sessionId);

  const { me } = useShellSession();
  const state = useAsync(`session-detail:${cid}:${sid}`, async () => {
    const enrollments = await getMyEnrollments();
    const enrollment = enrollments.find((e) => e.cohort.id === cid) ?? null;
    // Không có enrollment cho cohort trong URL ⇒ xử như không tìm thấy, KHÔNG gọi chi tiết buổi —
    // cùng kỷ luật `CohortHomePage`: server đã lọc theo actor, hỏi thêm chỉ tạo tiếng ồn (và có thể
    // trả về một buổi thuộc cohort KHÁC nếu `sessionId` đoán trúng id của lớp khác).
    if (enrollment === null) return { enrollment: null, detail: null, summary: null, hocBuZone: null, soLop: enrollments.length };
    if (khongVaoDuocLop(enrollment)) return { enrollment, detail: null, summary: null, hocBuZone: null, soLop: enrollments.length };
    try {
      const detail = await getCohortSessionDetail(sid);
      const summary = detail.assignment !== null ? await loadAssignmentSummary(cid, detail.assignment.id) : null;
      const hocBuZone = await loadHocBuTimeZone(cid, sid);
      return { enrollment, detail, summary, hocBuZone, soLop: enrollments.length };
    } catch (err) {
      // 404 là kết cục HỢP LỆ (xem docstring đầu file) — gộp vào cùng hình dạng "không tìm thấy"
      // với ca `enrollment === null`, để render CÙNG một `EmptyState` bên trong shell. Mọi lỗi
      // khác (403/5xx/mất mạng) NÉM TIẾP để `useAsync` xử như lỗi thật (§6.3 — có `[Thử lại]`); 401
      // đã có `useEffect` riêng bên dưới đưa về `/dang-nhap`.
      if (err instanceof ApiError && err.kind === "not_found") {
        return { enrollment, detail: null, summary: null, hocBuZone: null, soLop: enrollments.length };
      }
      throw err;
    }
  });

  // Đồng hồ cho khối "ghi hình" tự đổi trạng thái (chưa kết thúc → đã kết thúc) mà không cần F5.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date()); // đặt SAU mount — tránh lệch hydration (cùng `CohortHomePage`).
    const t = setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
    return () => clearInterval(t);
  }, []);

  useReportCohortDeliveryMode(cohortId, state.status === "ready" ? state.data.enrollment?.cohort.delivery_mode ?? null : null, state.status === "ready" ? state.data.soLop : null);

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  // Video có chữ chìm là tên + 4 số cuối SĐT người xem, nên không dựng trang khi chưa có `me`.
  if (me === null) return <MeFailed />;
  const watermarkText = buildWatermarkText(me);

  if (state.status === "loading") {
    return (
      <main className={PAGE_WIDTH}>
        <LoadingState />
      </main>
    );
  }

  if (state.status === "error") {
    return (
      <main className={PAGE_WIDTH}>
        <Card>
          <CardBody>
            {state.forbidden ? (
              <ForbiddenState message={FORBIDDEN_HOC_VIEN} />
            ) : (
              <ErrorState message={state.message} onRetry={state.reload} />
            )}
          </CardBody>
        </Card>
      </main>
    );
  }

  const { enrollment, detail, summary, hocBuZone } = state.data;

  if (enrollment !== null && khongVaoDuocLop(enrollment)) return <ChuaVaoDuocLop enrollment={enrollment} className={PAGE_WIDTH} />;

  if (enrollment === null || detail === null) {
    return (
      <main className={PAGE_WIDTH}>
        <Card>
          <CardBody>
            <EmptyState
              title="Không tìm thấy buổi học này"
              description={`Buổi không tồn tại, hoặc ${danhXungTuMe(me)} không có tên trong lớp này. Nếu nghĩ đây là nhầm lẫn, hãy liên hệ đội ngũ giảng viên HNCA.`}
              action={
                // Biết ĐƯỢC lớp nào (ca 404 thật của buổi, `enrollment !== null`) ⇒ đưa thẳng về Lịch
                // học của LỚP ĐÓ — cụ thể hơn "về danh sách lớp". Không biết lớp nào (ca cohortId
                // trong URL không khớp enrollment nào) ⇒ chỉ còn danh sách lớp để chọn lại.
                // Review remediation B-int-rem (finding "touch target") — đo thật 85×20, cả hai nhánh
                // của EmptyState này thiếu vùng chạm ≥44×44 (DESIGN-TOKENS §5). Cùng khuôn
                // `ErrorState`/`ForbiddenState`: chữ/màu GIỮ NGUYÊN, chỉ thêm
                // `inline-flex min-h-11 min-w-11 items-center justify-center`.
                enrollment !== null ? (
                  <Breadcrumb
                    href={`/lop-cua-toi/${enrollment.cohort.id}/lich-hoc`}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center"
                  >
                    Về lịch học
                  </Breadcrumb>
                ) : (
                  <Link
                    href="/lop-cua-toi"
                    className="inline-flex min-h-11 min-w-11 items-center justify-center kieu-body-admin font-medium text-primary underline"
                  >
                    Về danh sách lớp
                  </Link>
                )
              }
            />
          </CardBody>
        </Card>
      </main>
    );
  }

  // Buổi học bù giờ theo múi giờ của lớp chứa buổi bù, không theo lớp gốc của học viên.
  // Giờ của buổi chờ múi giờ lớp chứa buổi; hạn nộp và thẻ bài tập luôn theo múi giờ lớp ghi danh.
  const tz = hocBuZone === null || hocBuZone.status === "loi" ? null : (hocBuZone.timeZone ?? enrollment.cohort.timezone);
  // D15 (DR §7, Plan C task 6) — lớp thường trực (tự học) không có giờ học/phòng họp/recording cố
  // định: mọi buổi mở cùng lúc, không lịch, video chọn theo bài (không phải "ghi hình lại buổi
  // học"). Ẩn BA khối đó, giữ nguyên `video` — xem `lib/delivery-mode.ts`.
  const selfPaced = isSelfPaced(enrollment.cohort);
  /*
   * Review C-T6-split (regression từ C-T6-rem finding 3): NGUỒN của dòng hạn KHÁC NHAU theo
   * `delivery_mode`, không phải MỘT nguồn chung.
   *
   * `live` (DR D2, hành vi GỐC từ Plan B Task 2, GIỮ NGUYÊN) — đọc `detail.assignment_deadline`
   * (top-level, `cohort_sessions`/`EFFECTIVE_ASSIGNMENT_DEADLINE_SQL`, thông tin LỊCH của buổi).
   * `detail.assignment` (nested) bị GATE bởi `gate.is_released` ở chính JOIN tạo ra nó
   * (`cohorts.repository.ts::findStudentSessionDetail`, dòng JOIN `assignments a ON
   * a.lesson_id = gate.lesson_id AND gate.is_released`) — buổi CHƯA release thì `assignment`
   * LUÔN `null` dù lesson CÓ assignment thật. Đọc qua `assignment?.deadline` cho lớp `live` sẽ ẩn
   * mất hạn của MỌI buổi chưa mở — đúng ca C-T6-rem đã lỡ làm hồi quy (9/9 buổi chưa mở là trạng
   * thái MẶC ĐỊNH trên prod, không phải ca hiếm — `DynamicPrimaryCard.tsx` docstring cũ đã ghi).
   *
   * `self_paced` (D15, Plan C task 6) — đọc `detail.assignment?.deadline` (per-learner, đúng cổng
   * C-T6-rem finding 3 đã sửa: buổi self_paced có thể có `assignment_deadline` tính SẴN dù lesson
   * KHÔNG có `assignments` — top-level "nói dối" có hạn bài tập trong khi không có bài. Lớp
   * self_paced KHÔNG có khái niệm "chưa release" theo lịch (mọi buổi mở ngay, D15) nên gate
   * `is_released` của JOIN không xoá oan hạn thật như ca `live`.
   */
  const assignmentDeadlineIso = selfPaced ? (detail.assignment?.deadline ?? null) : detail.assignment_deadline;
  const videoDisplay = detail.is_released ? resolveVideoDisplay(detail.video) : null;
  const recordingDisplay =
    !selfPaced && detail.is_released && now !== null
      ? resolveRecordingDisplay({ recording: detail.recording, endTimeIso: detail.end_time, now })
      : null;

  // Câu múi giờ ghi MỘT lần cho cả màn (SPEC §2.2): ở thẻ đầu trang khi có giờ buổi; không thì ở thẻ hạn nộp.
  const gioBuoiTrongDau = !selfPaced && tz !== null;
  const cauMuiGio = (zone: string) => (
    <p className="kieu-caption mt-3 text-text-tertiary">Tất cả giờ theo {timezoneLabel(zone)}.</p>
  );
  const nowRender = now ?? new Date();
  const chip: StatusBadge | null = selfPaced
    ? null
    : now === null
      ? sessionBadge({ status: detail.status, isReleased: detail.is_released })
      : sessionBadgeAt(
          { status: detail.status, isReleased: detail.is_released, startTime: detail.session_date, endTime: detail.end_time },
          now,
        );
  const hocTaiCho = detail.location !== null && detail.meeting_url === null;
  const daQuaHoacHuy = detail.status === "cancelled" || (now !== null && new Date(detail.end_time).getTime() <= now.getTime());
  const coOnline = !selfPaced && !hocTaiCho;

  const ghiHinh =
    recordingDisplay !== null && recordingDisplay.kind !== "none" ? (
      <SectionCard id={NEO_GHI_HINH} title="Ghi hình buổi học">
        <CuonToiNeo neo={NEO_GHI_HINH} />
        <SessionRecordingSection
          sessionId={detail.id}
          legacyDisplay={recordingDisplay}
          renderLegacy={(display) => (
            <MediaBody
              display={display}
              title={`Ghi hình — ${detail.lesson.title}`}
              watermarkText={watermarkText}
              cohortId={cid}
              lessonId={detail.lesson.id}
              hocTaiCho={hocTaiCho}
            />
          )}
          title={`Ghi hình — ${detail.lesson.title}`}
          watermarkText={watermarkText}
        />
      </SectionCard>
    ) : null;
  // Buổi đã kết thúc (không phải buổi huỷ): ghi hình là thứ học viên vào xem, nên nằm ngay dưới đầu trang, trước nội dung và học liệu.
  const ghiHinhDaKetThuc = detail.is_released && daQuaHoacHuy && detail.status !== "cancelled";

  return (
    <ReadyMain className={cn(PAGE_WIDTH, "flex flex-col gap-5 pb-10")}>
      <PageHeader
        back={{ href: `/lop-cua-toi/${enrollment.cohort.id}/lich-hoc`, label: selfPaced ? "Bài học" : "Lịch học" }}
        eyebrow={enrollment.cohort.title}
        title={tieuDeBuoi(selfPaced ? "Bài" : "Buổi", detail.lesson.order_index, detail.lesson.title)}
        subtitle={gioBuoiTrongDau ? formatSessionWhen(detail.session_date, detail.end_time, tz, nowRender) : undefined}
        chip={chip === null ? undefined : <Badge badge={chip} />}
      >
        {!selfPaced && tz === null ? (
          <InlineAlert tone="danger">
            <p>{BUOI_GIO_LOI}</p>
            <button type="button" onClick={state.reload} className="mt-1 inline-flex min-h-11 min-w-11 items-center font-semibold underline">
              Tải lại giờ buổi học
            </button>
          </InlineAlert>
        ) : null}
        {gioBuoiTrongDau ? cauMuiGio(tz) : null}
      </PageHeader>

      {coOnline || detail.location !== null ? (
        <SessionJoinCard
          sessionId={detail.id}
          isReleased={detail.is_released}
          meetingUrl={detail.meeting_url}
          meetingProvider={detail.meeting_provider}
          meetingPasscode={detail.meeting_passcode}
          location={detail.location}
          ended={daQuaHoacHuy}
          online={coOnline}
          leadMinutes={SESSION_RELEASE_LEAD_MINUTES}
        />
      ) : null}

      {ghiHinhDaKetThuc ? ghiHinh : null}

      <CompletionCard progress={detail.lesson_progress} selfPaced={selfPaced} />

      <SectionCard title="Nội dung buổi">
        {detail.is_released ? (
          // `whitespace-pre-wrap` — Behaviour Task 2: "chữ thô giữ xuống dòng", KHÔNG markdown (ngoài phạm vi §5 của plan).
          <p className="kieu-than whitespace-pre-wrap leading-relaxed">
            {detail.lesson.description ?? "Chưa có mô tả cho buổi này."}
          </p>
        ) : (
          <EmptyState title="Nội dung chưa mở" description="Nội dung buổi học sẽ hiện khi lớp mở buổi này." />
        )}
      </SectionCard>

      {/* Buổi chỉ học tại chỗ không qua Zoom nên không có câu báo ghi hình; lớp tự học không có buổi trực tuyến. */}
      {coOnline ? (
        <SectionCard title="Ghi hình và phụ đề">
          <p className="kieu-body-admin text-muted-foreground">
            Buổi học trực tuyến được ghi hình để học viên xem lại. Tiếng trong buổi được chuyển thành chữ làm phụ đề, có
            dùng dịch vụ AI bên ngoài.
          </p>
          <Link
            href={LINK_CHINH_SACH_GHI_HINH}
            className="kieu-label mt-3 inline-flex min-h-11 items-center text-primary"
          >
            Xem Chính sách quyền riêng tư →
          </Link>
        </SectionCard>
      ) : null}

      {detail.is_released ? (
        <>
          <SectionCard title="Học liệu">
            <SessionResourceList resources={detail.resources} />
          </SectionCard>

          {videoDisplay !== null && videoDisplay.kind !== "none" ? (
            <SectionCard title="Video bài học">
              <MediaBody
                display={videoDisplay}
                title={`Video — ${detail.lesson.title}`}
                watermarkText={watermarkText}
                cohortId={cid}
                lessonId={detail.lesson.id}
              />
            </SectionCard>
          ) : null}

          {ghiHinhDaKetThuc ? null : ghiHinh}

          {detail.assignment !== null ? (
            <SessionAssignmentCard
              assignment={detail.assignment}
              summary={summary}
              cohortId={cid}
              timezone={enrollment.cohort.timezone}
            />
          ) : null}
        </>
      ) : null}

      {assignmentDeadlineIso !== null ? (
        // Lớp `live`: hạn nộp bài LUÔN hiện, kể cả buổi chưa release — học viên cần biết để sắp
        // xếp thời gian (`me.controller.ts` docstring, DR D2). Lớp tự học: `assignment.deadline` là hạn mềm
        // theo nhịp (D15/Task 3), CHỮ đổi thành "Hạn gợi ý" — không khoá nộp bài (quá hạn vẫn nộp được, chỉ
        // đánh dấu `is_late`). Nguồn field khác nhau theo `delivery_mode` — xem `assignmentDeadlineIso`.
        <SectionCard title={selfPaced ? "Hạn gợi ý" : "Hạn nộp bài"}>
          <p
            className={`kieu-than tabular-nums ${summary?.latest_submission?.status === "passed" ? "text-muted-foreground" : "text-warning-ink"}`}
          >
            {selfPaced ? "Hạn gợi ý" : "Hạn nộp bài"}: {formatTime(assignmentDeadlineIso, enrollment.cohort.timezone)} ·{" "}
            {formatFullDate(assignmentDeadlineIso, enrollment.cohort.timezone)}
          </p>
          {gioBuoiTrongDau && tz === enrollment.cohort.timezone ? null : cauMuiGio(enrollment.cohort.timezone)}
        </SectionCard>
      ) : null}
    </ReadyMain>
  );
}
