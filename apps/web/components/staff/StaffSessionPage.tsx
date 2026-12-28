"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ChevronDown, Video } from "lucide-react";
import { InlineAlert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { EmptyState, ErrorState, ForbiddenState, ReadyMain, StaffSessionsLoadingState } from "@/components/ui/states";
import { formatSessionWhen, formatShortDate, formatTime, providerSuffix, timezoneLabel } from "@/lib/format";
import type { StaffCohortSession } from "@/lib/schemas";
import { useShellSession } from "@/lib/shell-session";
import { buoiDaKetThuc, taiLopStaff, useStaffNow } from "@/lib/staff-cohort-load";
import { autoOpenAt, tieuDeBuoi } from "@/lib/staff-session";
import { sessionBadge, sessionBadgeAt, type StatusBadge } from "@/lib/status";
import { useAsync } from "@/lib/use-async";
import { StartTeachingButton } from "@/components/giang-vien/StartTeachingButton";
import { SessionBaiTapBatBuoc } from "./SessionBaiTapBatBuoc";
import { SessionCheckin } from "./SessionCheckin";
import { SessionDeadlineForm } from "./SessionDeadlineForm";
import { SessionLocationForm } from "./SessionLocationForm";
import { SessionRecordingForm } from "./SessionRecordingForm";
import { SessionVideoChaptersForm } from "./SessionVideoChaptersForm";
import { StaffSessionRecording } from "./StaffSessionRecording";
import { KHUNG_HEP } from "@/lib/page-width";

const PAGE_WIDTH = `${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`;

const CHIP_CHUA_PHAN_CONG: StatusBadge = { label: "Chưa phân công", tone: "warning" };

/** Kết quả của lệnh mở buổi mà màn giữ (nhánh 200 và 409). */
type KetQuaLenh = { tone: "ok" | "trungTinh"; text: string };

/** Một dòng chỉ xem: nhãn bên trái, giá trị (chữ hoặc chip) bên phải. */
function DongChiXem({ nhan, children }: { nhan: string; children: ReactNode }) {
  return (
    <li className="kieu-than flex min-h-11 items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
      <span className="min-w-0">{nhan}</span>
      <span className="shrink-0 text-right">{children}</span>
    </li>
  );
}

/**
 * Thẻ Địa điểm: `<details>` luôn gập sẵn. Dòng tóm tắt là "Online" khi buổi chưa có địa điểm (buổi online),
 * "tên · địa chỉ" khi đã có. `<details>` không gỡ nội dung khi gập, nên chữ đang gõ dở trong form không mất.
 */
function TheDiaDiem({ session }: { session: StaffCohortSession }) {
  const headingId = useId();
  const diaDiem = session.location;
  return (
    <Card as="section" aria-labelledby={headingId} className="overflow-hidden">
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 p-5 [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            <h2 id={headingId} className="kieu-title-sm text-foreground">
              Địa điểm
            </h2>
            <span className="kieu-body-admin mt-1 block break-words text-muted-foreground">
              {diaDiem === null ? "Online" : `${diaDiem.name} · ${diaDiem.address}`}
            </span>
          </span>
          <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
        </summary>
        <div className="px-5 pb-5">
          <SessionLocationForm session={session} />
        </div>
      </details>
    </Card>
  );
}

/**
 * Trang một buổi của staff — khung dùng chung `/giang-vien/[cohortId]/buoi/[sessionId]` và
 * `/quan-tri/[cohortId]/buoi/[sessionId]`.
 *
 * Dữ liệu: cùng ba lời gọi và cùng thang ưu tiên lỗi với `StaffSessionsScreen` (`taiLopStaff`), rồi tìm buổi
 * theo `sessionId` trong danh sách R-39. Không có API riêng cho một buổi staff.
 *
 * Các phần riêng của quản trị vào qua prop; trang giảng viên KHÔNG truyền gì ⇒ "giảng viên không có nút Mở buổi /
 * ô nhân sự / gợi ý học bù" là sự thật CẤU TRÚC, không phải một cờ `if`:
 *
 * | Prop | Quản trị | Giảng viên (không truyền) |
 * |---|---|---|
 * | `adminGateMessage` | cổng vai: không phải quản trị ⇒ 403 | không có cổng |
 * | `renderAction` | nút Mở buổi ngay trong thẻ Phòng học (buổi chưa mở) | không có nút |
 * | `renderStaffing` | form chọn nhân sự | ba dòng chỉ xem |
 * | `renderBaiTap` | gợi ý học bù, dưới form hạn nộp + ô bắt buộc | không có |
 * | `renderVideoCat` | thẻ Video cho học viên (cắt đầu/cuối), ngay dưới thẻ đầu trang | không có |
 * | `renderDiemDanh` | thẻ Điểm danh (sửa tay, gán khoảng Zoom), trên thẻ Phòng học | không có |
 *
 * Buổi `cancelled` (`daHuy`, ở cả hai khu) chỉ còn đầu trang, Điểm danh (một câu), Nhân sự buổi và Bài tập; không có thẻ
 * Phòng học, Địa điểm, Check-in và Ghi hình (Figma 267:4198, ghi chú 279:1554).
 *
 * `ketQuaLenh` do trang giữ, không do nút giữ: nút Mở buổi bị gỡ khỏi cây khi `is_released` lật sang true sau
 * lượt tải lại, nên câu "Đã mở buổi…" nằm trong state của nút sẽ chết theo. Câu được vẽ ở cả ba nhánh
 * loading/error/ready để lượt tải lại hỏng cũng không làm nó mất.
 *
 * Địa điểm, check-in, ghi hình, form hạn nộp và ô bắt buộc hiện ở cả hai khu (API cho AA/SA mọi lớp, trainer/mentor
 * lớp mình được gán), trừ địa điểm, check-in và ghi hình ở buổi huỷ. Check-in ẩn khi buổi đã kết thúc; ghi hình chỉ có
 * form khi buổi đã kết thúc. "Đã kết thúc" theo đồng hồ của màn (`useStaffNow`).
 *
 * Lớp tự học ở khu giảng viên (`selfPacedLayout`) không có trang buổi: ra cùng màn "Không tìm thấy buổi học này".
 */
export function StaffSessionPage({
  cohortId,
  sessionId,
  basePath,
  selfPacedLayout = false,
  forbiddenMessage,
  forbiddenRoleMessage,
  adminGateMessage,
  renderAction,
  renderStaffing,
  renderBaiTap,
  renderDiemDanh,
  renderVideoCat,
}: {
  cohortId: string;
  sessionId: string;
  basePath: "/giang-vien" | "/quan-tri";
  selfPacedLayout?: boolean;
  /** 403 do R-39 — không được phân công lớp này. */
  forbiddenMessage: string;
  /** 403 do R-16 — tài khoản thiếu vai staff. */
  forbiddenRoleMessage: string;
  /** Cổng vai của nhánh `/quan-tri`, chạy trước bảng R-16/R-39. */
  adminGateMessage?: string;
  renderAction?: (args: {
    session: StaffCohortSession;
    cohortLabel: string;
    reload: () => void;
    baoKetQua: (kq: KetQuaLenh) => void;
  }) => ReactNode;
  renderStaffing?: (args: { session: StaffCohortSession; reload: () => void }) => ReactNode;
  renderBaiTap?: (args: { session: StaffCohortSession; reload: () => void }) => ReactNode;
  /** Thẻ Video cho học viên (chỉ quản trị): đặt NGAY DƯỚI thẻ đầu trang buổi. `timeZone` là múi giờ của lớp. */
  renderVideoCat?: (args: { session: StaffCohortSession; timeZone: string }) => ReactNode;
  /** Thẻ Điểm danh (chỉ quản trị): đặt trên thẻ Phòng học. `timeZone` là múi giờ của lớp. */
  renderDiemDanh?: (args: { session: StaffCohortSession; cohortCode: string | undefined; timeZone: string }) => ReactNode;
}) {
  const router = useRouter();
  const [ketQuaLenh, setKetQuaLenh] = useState<KetQuaLenh | null>(null);
  const shell = useShellSession();
  // Khoá theo việc đã có `me` hay chưa: `/v1/me` hỏng rồi tải lại được thì màn tự tải lại.
  const state = useAsync(`staff-session:${basePath}:${cohortId}:${shell.me === null ? "chua-co-me" : "co-me"}`, () =>
    taiLopStaff(cohortId, shell, { phamVi: forbiddenMessage, vai: forbiddenRoleMessage, congVai: adminGateMessage }),
  );
  const now = useStaffNow();

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  // `/v1/me` hỏng ở màn có cổng vai: thử lại phải tải lại cả `me`.
  const retry = () => {
    if (shell.me === null) shell.reload();
    state.reload();
  };

  // Không có `hn-hien-len`: phần tử này được vẽ ở cả ba nhánh (ba cây khác nhau), đổi nhánh sẽ chạy animation lần hai.
  const bangKetQua =
    ketQuaLenh !== null ? (
      <InlineAlert tone={ketQuaLenh.tone === "ok" ? "success" : "info"}>{ketQuaLenh.text}</InlineAlert>
    ) : null;

  if (state.status === "loading")
    return (
      <main className={PAGE_WIDTH}>
        {bangKetQua}
        <StaffSessionsLoadingState />
      </main>
    );

  if (state.status === "error")
    return (
      <main className={PAGE_WIDTH}>
        {bangKetQua}
        {state.forbidden ? <ForbiddenState message={state.message} /> : <ErrorState message={state.message} onRetry={retry} />}
      </main>
    );

  const { cohort, sessions } = state.data;
  const session = sessions.find((s) => String(s.id) === sessionId) ?? null;
  const tenLop = cohort?.title ?? `Lớp #${cohortId}`;
  const trangLop = `${basePath}/${encodeURIComponent(cohortId)}`;

  if (session === null || (selfPacedLayout && cohort?.delivery_mode === "self_paced")) {
    return (
      <ReadyMain className={PAGE_WIDTH}>
        {bangKetQua}
        <Card className="p-5">
          <EmptyState
            title="Không tìm thấy buổi học này"
            action={
              <Link href={trangLop} className="kieu-label inline-flex min-h-11 min-w-11 items-center justify-center text-primary underline">
                Về trang lớp
              </Link>
            }
          />
        </Card>
      </ReadyMain>
    );
  }

  const tz = cohort?.timezone ?? "UTC";
  const mocGio = now ?? new Date();
  const daKetThuc = now !== null && buoiDaKetThuc(session, now);
  const badge =
    now === null
      ? sessionBadge({ status: session.status, isReleased: session.is_released })
      : sessionBadgeAt(
          { status: session.status, isReleased: session.is_released, startTime: session.session_date, endTime: session.end_time },
          now,
        );
  const cohortLabel = cohort !== null ? `${cohort.code} · ${cohort.title}` : `Lớp #${cohortId}`;

  // Thẻ Phòng học: "Tự mở lúc …" khi chưa mở; link phòng + mật khẩu khi chưa kết thúc; nút Mở buổi (quản trị).
  // Buổi chỉ học tại chỗ (có địa điểm, không link) không có câu "Chưa có link phòng học.".
  const tuMoLuc = !session.is_released ? (
    <p className="kieu-than tabular-nums">
      Tự mở lúc {formatTime(autoOpenAt(session.session_date), tz)} {formatShortDate(autoOpenAt(session.session_date), tz)}
    </p>
  ) : null;
  const phongHoc = daKetThuc ? null : session.meeting_url !== null ? (
    <div>
      <ButtonLink href={session.meeting_url} target="_blank" rel="noopener noreferrer" variant="secondary" size="lg" className="sm:w-auto">
        <Video aria-hidden="true" />
        Mở phòng học{providerSuffix(session.meeting_provider)}
      </ButtonLink>
      {session.meeting_passcode !== null ? (
        <p className="kieu-caption mt-2 text-text-tertiary">
          Mật khẩu: <span className="tabular-nums font-medium">{session.meeting_passcode}</span>
        </p>
      ) : null}
    </div>
  ) : session.location === null ? (
    // Buổi Zoom do LMS tạo không có `meeting_url` (link là của từng người vào): nút vào phòng đến từ API host-state, cùng
    // quyền với nút ở trang chủ giảng viên. Không có nút để hiện thì mới nói "Chưa có link phòng học.".
    <StartTeachingButton
      sessionId={session.id}
      now={mocGio}
      timeZone={tz}
      fallback={<p className="kieu-body-admin text-muted-foreground">Chưa có link phòng học.</p>}
    />
  ) : null;
  const nutMoBuoi = session.is_released
    ? null
    : (renderAction?.({ session, cohortLabel, reload: state.reload, baoKetQua: setKetQuaLenh }) ?? null);
  // Buổi đã huỷ không có phòng để mở (không link phòng, không "Tự mở lúc", không nút Mở buổi), không có nơi học để đặt,
  // không mở check-in và không có gì để ghi hình (Figma 267:4198, ghi chú 279:1554).
  const daHuy = session.status === "cancelled";
  const coThePhongHoc = !daHuy && (tuMoLuc !== null || phongHoc !== null || nutMoBuoi !== null);

  const staffing: ReadonlyArray<readonly [string, StaffCohortSession["staffing"]["lead"]]> = [
    ["Giảng viên chính", session.staffing.lead],
    ["Trợ giảng", session.staffing.assistant],
    ["Kỹ thuật", session.staffing.technician],
  ];

  return (
    <ReadyMain className={PAGE_WIDTH}>
      <PageHeader
        back={{ href: trangLop, label: tenLop }}
        eyebrow={cohort?.code}
        title={tieuDeBuoi("Buổi", session.lesson.order_index, session.lesson.title)}
        titleClassName="break-words"
        subtitle={formatSessionWhen(session.session_date, session.end_time, tz, mocGio)}
        chip={<Badge badge={badge} />}
      >
        {cohort === null ? (
          <p className="kieu-caption text-warning-ink">Không đọc được thông tin lớp. Giờ bên dưới hiển thị theo UTC.</p>
        ) : null}
        <p className="kieu-caption text-text-tertiary">Tất cả giờ theo {timezoneLabel(tz)}.</p>
      </PageHeader>

      {bangKetQua}

      {renderVideoCat?.({ session, timeZone: tz }) ?? null}

      {renderDiemDanh?.({ session, cohortCode: cohort?.code, timeZone: tz }) ?? null}

      {coThePhongHoc ? (
        <SectionCard title="Phòng học">
          <div className="flex flex-col gap-3">
            {tuMoLuc}
            {phongHoc}
            {nutMoBuoi}
          </div>
        </SectionCard>
      ) : null}

      <SectionCard title="Nhân sự buổi">
        {renderStaffing !== undefined ? (
          renderStaffing({ session, reload: state.reload })
        ) : (
          <ul className="divide-y divide-border">
            {staffing.map(([vai, nguoi]) => (
              <DongChiXem key={vai} nhan={vai}>
                {nguoi !== null ? <span className="font-medium">{nguoi.ho_ten}</span> : <Badge badge={CHIP_CHUA_PHAN_CONG} />}
              </DongChiXem>
            ))}
          </ul>
        )}
      </SectionCard>

      {daHuy ? null : <TheDiaDiem session={session} />}

      {daHuy || daKetThuc ? null : (
        <SectionCard title="Check-in">
          <SessionCheckin session={session} />
        </SectionCard>
      )}

      <SectionCard title="Bài tập">
        <div className="flex flex-col gap-3">
          <SessionDeadlineForm session={session} reload={state.reload} />
          <SessionBaiTapBatBuoc session={session} reload={state.reload} />
          {renderBaiTap?.({ session, reload: state.reload }) ?? null}
        </div>
      </SectionCard>

      {daHuy ? null : (
        <SectionCard title="Ghi hình">
          {daKetThuc ? (
            <StaffSessionRecording sessionId={session.id} timeZone={tz} />
          ) : (
            <p className="kieu-body-admin text-muted-foreground">Buổi này chưa kết thúc — chưa dán được recording.</p>
          )}
        </SectionCard>
      )}

      {daHuy || !daKetThuc ? null : (
        <SectionCard title="Chương của bản ghi">
          <div className="flex flex-col gap-4">
            <SessionVideoChaptersForm sessionId={session.id} />
            <SessionRecordingForm session={session} reload={state.reload} />
          </div>
        </SectionCard>
      )}
    </ReadyMain>
  );
}
