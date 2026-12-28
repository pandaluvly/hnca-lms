/**
 * Dynamic Primary Card — "việc cần làm lúc này".
 *
 * Component này **KHÔNG tính trạng thái**. Nó nhận `JitResult` từ engine
 * (`lib/jit-engine.ts`) và chỉ chọn hình dạng. Panda chốt 07/09: JIT logic
 * không nằm trong component.
 *
 * Chín nhánh, khớp đúng `JITState`, và `switch` VÉT CẠN THẬT.
 *
 * `assertNever` ở nhánh mặc định giữ `switch` vét cạn: thêm trạng thái mà chưa
 * có card sẽ làm TypeScript báo lỗi thay vì trả card rỗng.
 */


import { useContext } from "react";
import { Lock, Video } from "lucide-react";
import { SESSION_RELEASE_LEAD_MINUTES } from "@hnca/shared";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { SessionLocationInfo } from "@/components/course/SessionLocation";
import { ZoomJoinActions } from "@/components/course/ZoomJoinActions";
import { assignmentHref, type JitResult } from "@/lib/jit-engine";
import { danhXungTuMe, danhXungVietHoaTuMe } from "@/lib/cach-goi";
import { ShellSessionContext } from "@/lib/shell-session";
import { formatFullDate, formatMinutes, formatSessionDay, formatTime, formatTimeRange, providerSuffix, timezoneLabel } from "@/lib/format";

/** Bằng chứng biên dịch rằng mọi nhánh đã được xử lý. */
function assertNever(x: never): never {
  throw new Error(`Trạng thái JIT chưa xử lý: ${String(x)}`);
}

function formatDeadlineRemaining(minutes: number): string {
  return minutes < 60 ? `${minutes} phút` : `${Math.ceil(minutes / 60)} giờ`;
}

interface Props {
  readonly jit: JitResult;
  readonly timeZone: string;
  readonly lessonsCompleted: number;
  readonly lessonsTotal: number;
  readonly cohortId?: number;
  /** Đồng hồ của màn, để biết khi nào thêm năm vào ngày. Không truyền ⇒ đọc đồng hồ lúc vẽ. */
  readonly now?: Date;
  /**
   * Nói múi giờ ngay dưới ngày buổi học. Màn đã có thẻ lịch với câu "Tất cả giờ theo …" ở chân thẻ thì
   * tắt (`SPEC-giao-dien-phase1 §2.2`: một lần mỗi màn); màn không có thẻ lịch (lớp tự học) giữ bật.
   */
  readonly showTimezone?: boolean;
}

/** Khung chung của chín trạng thái: Card Nổi bật + đầu thẻ (eyebrow primary trên tiêu đề). */
function JitCard({ eyebrow, title, children }: { eyebrow: React.ReactNode; title?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <Card variant="noi-bat">
      <CardBody>
        <CardHeader eyebrow={eyebrow} title={title} />
        {children}
      </CardBody>
    </Card>
  );
}

/**
 * Khối hành động vào lớp.
 *
 * ĐÂY LÀ CHỖ DỄ SAI NHẤT TRONG CẢ APP. `SPEC-web-ui §4.2.2`:
 * `is_released = false` là **trạng thái mặc định trên prod hôm nay** (9/9 buổi),
 * không phải ca hiếm. Khi đó `meeting_url` là `null`.
 *
 * CẤM render `<a href={meeting_url}>` — link `null` cho ra nút bấm được nhưng
 * không đi đâu, tệ hơn hẳn nút tắt có lời giải thích. Nên:
 *  - có link  → `ButtonLink` thật;
 *  - chưa mở  → `<button disabled>` + CÂU GIẢI THÍCH (BB-2: mờ đi là màu, không
 *    phải tin). Dùng `<button disabled>` chứ không phải `<a>` làm mờ bằng CSS —
 *    thẻ `a` không có `disabled`, vẫn bấm và focus được.
 */
function JoinAction({ jit, label }: { jit: JitResult; label: string }) {
  const url = jit.session?.meeting_url ?? null;
  // Nhãn nói TÊN NHÀ CUNG CẤP khi vào được (`SPEC-web-ui §4.4`) — học viên biết
  // mình sắp bị chuyển sang app nào trước khi bấm. Nhánh TẮT giữ nhãn ngắn: lúc
  // đó chưa biết sẽ vào bằng gì, nói tên nhà cung cấp là hứa thứ chưa chắc có.
  const joinText = `${label}${providerSuffix(jit.session?.meeting_provider ?? null)}`;

  if (jit.canJoin && url !== null) {
    return (
      <div className="mt-4">
        {/* `sm:w-auto` — DESIGN-TOKENS §1.1 mốc `sm`: "nút chính thôi full width".
            Đặt ở ĐÂY chứ không ở size `lg` của primitive: nút đăng nhập cũng là
            size `lg` nhưng nằm trong cột 430px ở mọi bề rộng, thôi full width thì
            nó co về mép trái một cột căn giữa. */}
        <ZoomJoinActions
          sessionId={jit.session?.id ?? 0}
          meetingUrl={url}
          meetingProvider={jit.session?.meeting_provider ?? null}
          appLabel={joinText}
          size="lg"
          className="sm:w-auto"
        />
        {jit.session?.meeting_passcode !== null && jit.session?.meeting_passcode !== undefined ? (
          <p className="kieu-body-admin mt-2 text-muted-foreground">
            Mật khẩu: <span className="tabular-nums font-medium">{jit.session.meeting_passcode}</span>
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="mt-4">
      {/* `aria-disabled`: nút vẫn nhận focus để trình đọc màn hình đọc được lý do ngay dưới; bấm không làm gì. */}
      <Button size="lg" aria-disabled="true" aria-describedby={`vao-lop-ly-do-${jit.session?.id ?? 0}`} className="sm:w-auto">
        <Lock aria-hidden="true" />
        {label}
      </Button>
      <p id={`vao-lop-ly-do-${jit.session?.id ?? 0}`} className="kieu-body-admin mt-2 text-muted-foreground">
        Lớp chưa mở phòng học cho buổi này. Link sẽ hiện ngay khi lớp mở.
      </p>
    </div>
  );
}

/**
 * Khối "vào lớp" của Dynamic Primary Card — D16 (Plan F Task 4): buổi có `location` (offline/hybrid)
 * đổi khối này, KHÔNG qua cổng release (`location` bỏ qua gate `canJoin`/`meeting_url`, đúng luật
 * D16 "hiện ngay khi ghi danh").
 *
 * Ba ca, đúng nguyên văn Behaviour "buổi tại chỗ hiện 'Đến lớp: …' + 'Mở bản đồ' THAY CHO nút vào
 * phòng; hybrid hiện CẢ HAI":
 *  - thuần offline (`location` có, `meeting_url` KHÔNG có) — THAY hẳn `JoinAction` bằng địa điểm,
 *    không còn nút "vào phòng"/nút khoá nào (không có gì để vào — buổi không có phần online);
 *  - hybrid (CẢ HAI có) — giữ `JoinAction` (vào phòng online) VÀ thêm địa điểm bên dưới;
 *  - thuần online (`location` không có) — hành vi GỐC, không đổi.
 */
function JoinArea({ jit, label }: { jit: JitResult; label: string }) {
  const location = jit.session?.location ?? null;
  const hasMeetingUrl = (jit.session?.meeting_url ?? null) !== null;

  if (location !== null && !hasMeetingUrl) {
    return (
      <div className="mt-4">
        <SessionLocationInfo location={location} />
      </div>
    );
  }

  return (
    <>
      <JoinAction jit={jit} label={label} />
      {location !== null ? (
        <div className="mt-4">
          <SessionLocationInfo location={location} />
        </div>
      ) : null}
    </>
  );
}

/** Giờ bậc Số chính, ngày dòng dưới (`T6, 30/10`); tiêu đề buổi nằm ở đầu thẻ. */
function SessionHeadline({ jit, timeZone, now, showTimezone }: { jit: JitResult; timeZone: string; now: Date; showTimezone: boolean }) {
  const s = jit.session;
  if (s === null) return null;
  return (
    <>
      <p className="kieu-display tabular-nums text-foreground">{formatTimeRange(s.session_date, s.end_time, timeZone)}</p>
      <p className="kieu-body-admin mt-1 text-muted-foreground">
        {formatSessionDay(s.session_date, timeZone, now)}
        {showTimezone ? ` · ${timezoneLabel(timeZone)}` : ""}
      </p>
    </>
  );
}

export function DynamicPrimaryCard({ jit, timeZone, lessonsCompleted, lessonsTotal, cohortId = 0, now: nowProp, showTimezone = true }: Props) {
  const me = useContext(ShellSessionContext)?.me ?? null;
  const xung = danhXungTuMe(me);
  const Xung = danhXungVietHoaTuMe(me);
  const now = nowProp ?? new Date();
  const baiHref = jit.assignment === null ? null : assignmentHref(jit.assignment.cohort_id, jit.assignment);
  switch (jit.state) {
    case "class-live":
      return (
        <JitCard eyebrow="Đang diễn ra" title={jit.session?.lesson.title}>
          <SessionHeadline jit={jit} timeZone={timeZone} now={now} showTimezone={showTimezone} />
          <JoinArea jit={jit} label="Vào lớp ngay" />
        </JitCard>
      );

    case "class-starting":
      return (
        // Đếm theo PHÚT, không theo giây — DESIGN-TOKENS §6 (reduced-motion).
        <JitCard eyebrow={`Bắt đầu sau ${formatMinutes(jit.minutesUntilStart ?? 0)}`} title={jit.session?.lesson.title}>
          <SessionHeadline jit={jit} timeZone={timeZone} now={now} showTimezone={showTimezone} />
          <JoinArea jit={jit} label="Vào phòng học" />
        </JitCard>
      );

    case "deadline":
      return (
        <JitCard eyebrow="Sắp đến hạn" title={jit.assignment?.title}>
          {jit.assignment?.deadline === null || jit.assignment?.deadline === undefined ? null : (
            <p className="kieu-body-admin text-muted-foreground">
              Hạn nộp: {formatFullDate(jit.assignment.deadline, timeZone)} · {formatTime(jit.assignment.deadline, timeZone)} · còn {formatDeadlineRemaining(jit.minutesUntilDeadline ?? 0)}
            </p>
          )}
          {baiHref === null ? null : (
            <ButtonLink href={baiHref} size="lg" className="mt-4 w-full sm:w-auto">
              Mở bài cần nộp
            </ButtonLink>
          )}
        </JitCard>
      );

    case "feedback":
      return (
        <JitCard eyebrow="Cần sửa bài" title={jit.assignment?.title}>
          <p className="kieu-body-admin text-muted-foreground">{Xung} có phản hồi cần xem và nộp lại.</p>
          {baiHref === null ? null : (
            <ButtonLink href={baiHref} size="lg" className="mt-4 w-full sm:w-auto">
              Xem bài cần sửa
            </ButtonLink>
          )}
        </JitCard>
      );

    case "assignment":
      return (
        <JitCard eyebrow="Bài tập tiếp theo" title={jit.assignment?.title}>
          {jit.assignment?.deadline === null || jit.assignment?.deadline === undefined ? (
            <p className="kieu-body-admin text-muted-foreground">Bắt đầu khi {xung} sẵn sàng.</p>
          ) : (
            <p className={`kieu-body-admin ${jit.assignment.is_overdue ? "text-danger-ink" : "text-muted-foreground"}`}>
              {jit.assignment.is_overdue ? "Đã quá hạn nộp" : "Hạn nộp"}: {formatFullDate(jit.assignment.deadline, timeZone)} · {formatTime(jit.assignment.deadline, timeZone)}
            </p>
          )}
          {baiHref === null ? null : (
            <ButtonLink href={baiHref} size="lg" className="mt-4 w-full sm:w-auto">
              Xem bài tập
            </ButtonLink>
          )}
        </JitCard>
      );

    case "new-material":
      return (
        <JitCard eyebrow="Nội dung mới" title={jit.session?.lesson.title}>
          {/* Buổi đã học: không dùng khối giờ to của buổi sắp tới, chỉ ghi rõ là đã học và ngày học. */}
          {jit.session === null ? null : (
            <>
              <p className="kieu-body-admin text-muted-foreground">
                Đã học · {formatFullDate(jit.session.session_date, timeZone)} · Đã có ghi hình
              </p>
              <ButtonLink href={`/lop-cua-toi/${cohortId}/buoi/${jit.session.id}`} size="lg" className="mt-4 w-full sm:w-auto">
                Xem lại nội dung
              </ButtonLink>
            </>
          )}
        </JitCard>
      );

    case "continue-lesson":
      return (
        <JitCard eyebrow="Bài học tiếp theo" title={jit.lesson?.lesson.title}>
          <p className="kieu-body-admin text-muted-foreground">Tiếp tục theo nhịp học của {xung}.</p>
          <ButtonLink href={`/lop-cua-toi/${cohortId}/buoi/${jit.lesson?.id}`} size="lg" className="mt-4 w-full sm:w-auto">
            Tiếp tục bài học
          </ButtonLink>
        </JitCard>
      );

    case "next-session":
      return (
        <JitCard eyebrow="Buổi học tiếp theo" title={jit.session?.lesson.title}>
          <SessionHeadline jit={jit} timeZone={timeZone} now={now} showTimezone={showTimezone} />
          {/* D16 — chưa tới lúc "vào lớp" (không có `JoinAction` ở trạng thái này, GIỮ NGUYÊN),
              nhưng địa điểm KHÔNG qua cổng release/thời gian: người phải đi lại cần biết CÀNG SỚM
              CÀNG TỐT, không đợi tới lúc buổi sắp bắt đầu. */}
          {jit.session !== null && jit.session.location !== null ? (
            <div className="mt-4">
              <SessionLocationInfo location={jit.session.location} />
            </div>
          ) : null}
          {/* Link phòng học chỉ có sau khi buổi được mở — trước đó API che cả `meeting_url` lẫn
              `meeting_provider`, nên chỉ buổi KHÔNG có địa điểm mới chắc chắn là online. Buổi có địa
              điểm (tại chỗ hoặc hybrid) không báo, tránh hứa link cho buổi không có phần online. */}
          {jit.session !== null && jit.session.location === null ? (
            <p className="kieu-body-admin mt-4 flex items-center gap-2 text-muted-foreground">
              <Video className="size-4 shrink-0" aria-hidden="true" />
              Link vào lớp sẽ hiện ở đây khi lớp mở, khoảng {SESSION_RELEASE_LEAD_MINUTES} phút trước giờ học.
            </p>
          ) : null}
        </JitCard>
      );

    case "idle":
      return (
        <JitCard
          eyebrow="Tiến độ khoá học"
          title={<span className="kieu-display tabular-nums">{lessonsCompleted}/{lessonsTotal} buổi</span>}
        >
          <p className="kieu-body-admin text-muted-foreground">
            Không còn buổi học nào phía trước. {Xung} có thể xem lại lịch học của khoá.
          </p>
        </JitCard>
      );

    default:
      return assertNever(jit.state);
  }
}
